import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Client } from 'pg';
import { randomUUID } from 'node:crypto';
import { connect, fixtures, type Fx } from './helpers';
import { CoverageError, getCoverage, getLate, getPresence, getWorkforcePlan, setDemand, type Deps, type SetDemandIn, type Tx } from '../src/modules/coverage';

// Test-only audit writer with the shape of appendAudit (C02). It inserts a real audit_entry row on the caller's transaction.
const audit: Deps['audit'] = async (tx: Tx, a) => {
  const r = await tx.query<{ seq: number }>(
    `insert into audit_entry (entity_type, entity_id, seq, at, actor_id, actor_role, via, reason_code, reason_text, from_state, to_state, changed_fields, request_id)
     select $1, $2, coalesce(max(seq), 0) + 1, now(), $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11 from audit_entry where entity_type = $1 and entity_id = $2 returning seq`,
    [a.entity_type, a.entity_id, a.actor_id, a.actor_role, a.via, a.reason_code, a.reason_text ?? null, a.from_state ?? null, a.to_state ?? null,
     a.changed_fields ? JSON.stringify(a.changed_fields) : null, a.request_id ?? null]);
  return r.rows[0].seq;
};
const deps: Deps = { audit, newId: randomUUID };

const MON = '2026-11-09', THU = '2026-11-12'; // fixture schedule runs Mon to Wed, 09:00 UTC, late threshold 100 min, branch time zone UTC
const AT = (hhmm: string, day = MON) => `${day}T${hhmm}:00Z`;

let db: Client;
let f: Fx;
beforeAll(async () => { db = await connect(); });
afterAll(async () => { await db.end(); });
beforeEach(async () => { await db.query('begin'); f = await fixtures(db); });
afterEach(async () => { await db.query('rollback'); });

const staff = async (): Promise<string> => {
  const id = randomUUID();
  await db.query(`insert into staff (staff_id, employee_code, legal_name, display_name, phone, is_supervisor, onboarding_progress, created_at, created_by, state)
                  values ($1, $2, 'w', 'w', $2, false, 0, now(), $3, 1104)`, [id, id.slice(0, 8), f.actor]);
  return id;
};
// One live row per staff member and schedule. C01 refuses an overlapping live row (rule 11 item 8): a writer that replaces a
// live assignment ends the old one first, in the same transaction. These fixtures never replace one.
const assign = async (s: string, state = 1802, post = f.post) => {
  const id = randomUUID();
  await db.query(`insert into assignment (assignment_id, staff_ref, post_ref, schedule_ref, role_ref, valid_from, assigned_by, source, created_at, created_by, state)
                  values ($1, $2, $3, $4, $5, '2026-11-01', $6, 1, now(), $6, $7)`, [id, s, post, f.schedule, f.role, f.actor, state]);
  return id;
};
const ev = async (s: string, direction: number, at: string, state = 2004, post = f.post): Promise<string> => {
  const id = randomUUID();
  await db.query(
    `insert into attendance_event (event_id, schema_version, origin, staff_ref, created_by, device_ref, device_seq, direction, occurred_at, schedule_ref,
       branch_ref, post_ref, method, offline, received_at, effective_at, role_ref, role_type, payload_hash, state)
     values ($1, 1, 1, $2, $2, $3, 1, $4, $5, $6, $7, $8, 1, false, $5, $5, $9, 1, '\\x00', $10)`,
    [id, s, randomUUID(), direction, at, f.schedule, f.branch, post, f.role, state]);
  return id;
};
const interval = async (s: string, start: string, end: string | null = null, state = 2101, workDate = MON) => {
  const inEv = await ev(s, 1, start);
  await db.query(
    `insert into work_interval (interval_id, staff_ref, in_event_ref, start_at, end_at, branch_ref, post_ref, schedule_ref, work_date, derivation_version, settings_bound, created_at, created_by, state)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9::date, 1, '{}'::jsonb, now(), $10, $11)`, // settings_bound: test input, C07 writes the real ids
    [randomUUID(), s, inEv, start, end, f.branch, f.post, f.schedule, workDate, f.actor, state]);
};
const plan = (required: number, over: Partial<SetDemandIn> = {}): SetDemandIn => ({
  post_ref: f.post, schedule_ref: f.schedule, role_ref: f.role, required, sanctioned: required, effective_from: '2026-11-01T00:00:00Z',
  actor_id: f.actor, actor_role: 'ops_head', ...over });
const k = (asOf: string, work_date = MON) => ({ post_ref: f.post, schedule_ref: f.schedule, work_date, as_of: asOf });

describe('getPresence against the frozen schema', () => {
  it('reads on duty and on break by the work date; an interval open since an older day is not live', async () => {
    const [a, b, old] = [await staff(), await staff(), await staff()];
    await interval(a, AT('09:00')); await interval(b, AT('09:02')); await ev(b, 3, AT('09:30'));
    await interval(old, '2026-11-02T09:00:00Z', null, 2101, '2026-11-02'); // fixture schedule does not cross midnight
    const r = await getPresence(db, { post_refs: [f.post], as_of: AT('10:00') });
    expect(r.map((x) => [x.staff_ref, x.presence, x.break_started_at]).sort()).toEqual([[a, 'on_duty', null], [b, 'on_break', '2026-11-09T09:30:00.000Z']].sort());
  });
});

describe('getCoverage against the frozen schema', () => {
  it('no demand row is no_demand', async () => {
    expect((await getCoverage(db, k(AT('10:00')))).status).toBe('no_demand');
  });
  it('counts on duty, on break, expected and pending from real rows', async () => {
    await setDemand(db, deps, plan(3));
    const [a, b, c, p] = [await staff(), await staff(), await staff(), await staff()];
    for (const s of [a, b, c, p]) await assign(s);
    await interval(a, AT('09:00'));
    await interval(b, AT('09:02'));
    await interval(c, AT('09:05'));
    await ev(b, 3, AT('09:30'));                       // b is on break
    await ev(c, 3, AT('09:20')); await ev(c, 4, AT('09:40')); // c is back
    await ev(p, 1, AT('09:50'), 2003);                 // p waits for approval: counted on duty and shown as undecided (track round)
    const cv = await getCoverage(db, k(AT('10:00')));
    expect(cv).toMatchObject({ status: 'ok', required: 3, onduty: 3, undecided: 1, expected: 4, pending_approval: 0, on_break: 1, short: 0 });
    expect(cv.by_role).toEqual([{ role_ref: f.role, required: 3, onduty: 3, short: 0 }]);
  });
  it('another post is not counted', async () => {
    const other = randomUUID();
    await db.query(`insert into post (post_id, branch_ref, name, lat_e6, lng_e6, geo_radius_m, created_at, created_by, state) values ($1, $2, 'other', 1, 1, 300, now(), $3, 6101)`, [other, f.branch, f.actor]);
    await setDemand(db, deps, plan(1));
    await setDemand(db, deps, plan(5, { post_ref: other }));
    const s = await staff(); await assign(s, 1802, other);
    expect(await getCoverage(db, k(AT('10:00')))).toMatchObject({ required: 1, onduty: 0, expected: 0, short: 1 });
  });
  it('an old open interval from another work date is not on duty today', async () => {
    await setDemand(db, deps, plan(1));
    const s = await staff(); await assign(s);
    await interval(s, '2026-11-02T09:00:00Z', null, 2101, '2026-11-02');
    expect(await getCoverage(db, k(AT('10:00')))).toMatchObject({ onduty: 0, short: 1 });
  });
  it('a schedule that does not run on the date is no_demand', async () => {
    await setDemand(db, deps, plan(1));
    expect((await getCoverage(db, k(AT('10:00', THU), THU))).status).toBe('no_demand');
  });
  it('as_of before a plan change sees the old row (1903), after it the new row', async () => {
    await setDemand(db, deps, plan(2));
    await setDemand(db, deps, plan(5, { effective_from: AT('12:00') }));
    expect((await getCoverage(db, k(AT('11:00')))).required).toBe(2);
    expect((await getCoverage(db, k(AT('13:00')))).required).toBe(5);
  });
  it('a mobile role demand is not_applicable', async () => {
    const m = randomUUID();
    await db.query(`insert into role (role_id, role_key, name, role_type, permission_keys, version, created_at, created_by, state) values ($1, $2, 'mob', 2, '{E06}', 1, now(), $3, 1202)`, [m, 'mob_' + m.slice(0, 8), f.actor]);
    await setDemand(db, deps, plan(4, { role_ref: m }));
    expect(await getCoverage(db, k(AT('10:00')))).toMatchObject({ status: 'not_applicable', required: null, not_applicable_roles: [m] });
  });
});

describe('getLate against the frozen schema', () => {
  it('uses the schedule late threshold, and a punch removes the person from both lists', async () => {
    const [a, b, c] = [await staff(), await staff(), await staff()];
    const [aa, ab] = [await assign(a), await assign(b)];
    await assign(c, 1805);
    await ev(b, 1, AT('09:10'));
    const before = await getLate(db, k(AT('10:39')));   // 09:00 + 100 min = 10:40
    expect(before).toMatchObject({ status: 'ok', late: [] });
    if (before.status === 'ok') expect(before.yet_to_login).toEqual([{ assignment_ref: aa, staff_ref: a, planned_start: '2026-11-09T09:00:00.000Z', late_minutes: 99 }]);
    const after = await getLate(db, k(AT('10:40')));
    if (after.status !== 'ok') throw new Error('expected ok');
    expect(after.late.map((e) => e.assignment_ref)).toEqual([aa]); expect(after.yet_to_login).toEqual([]);
    expect(ab).not.toBe(aa);
  });
  it('a schedule that does not run on the date has empty lists', async () => {
    const a = await staff(); await assign(a);
    expect(await getLate(db, k(AT('12:00', THU), THU))).toEqual({ status: 'ok', yet_to_login: [], late: [] });
  });
  it('unknown post is not_found', async () => {
    await expect(getLate(db, { ...k(AT('10:00')), post_ref: randomUUID() })).rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('setDemand', () => {
  const code = async (run: () => Promise<unknown>) => { await db.query('savepoint sp'); try { await run(); return null; } catch (e) { await db.query('rollback to savepoint sp'); return e instanceof CoverageError ? e.code : String(e); } };
  it('creates the first row, with one audit row', async () => {
    const r = await setDemand(db, deps, plan(2));
    expect(r).toMatchObject({ changed: true, superseded_demand_id: null });
    const rows = await getWorkforcePlan(db, { post_ref: f.post, schedule_ref: f.schedule });
    expect(rows).toMatchObject([{ role_ref: f.role, role_type: 1, required: 2, sanctioned: 2, state: 1902, valid_to: null }]);
    const au = await db.query(`select seq, from_state, to_state from audit_entry where entity_type = 19 and entity_id = $1`, [r.demand_id]);
    expect(au.rows).toEqual([{ seq: 1, from_state: null, to_state: 1902 }]);
  });
  it('the same numbers again change nothing', async () => {
    const first = await setDemand(db, deps, plan(2));
    expect(await setDemand(db, deps, plan(2, { effective_from: '2026-11-05T00:00:00Z' }))).toEqual({ changed: false, demand_id: first.demand_id, state: 1902 });
    expect((await db.query('select count(*)::int as n from demand where post_ref = $1', [f.post])).rows[0].n).toBe(1);
  });
  it('a change supersedes the head: old row 1903 with valid_to, new row 1902, two audit rows, one active row', async () => {
    const first = await setDemand(db, deps, plan(2));
    const next = await setDemand(db, deps, plan(4, { effective_from: '2026-11-05T00:00:00Z' }));
    expect(next).toMatchObject({ changed: true, superseded_demand_id: first.demand_id });
    const d = await db.query(`select demand_id, required, state, valid_from, valid_to, supersedes_demand_ref from demand where post_ref = $1 order by valid_from`, [f.post]);
    expect(d.rows.map((x) => [x.required, x.state])).toEqual([[2, 1903], [4, 1902]]);
    expect(new Date(d.rows[0].valid_to).toISOString()).toBe('2026-11-05T00:00:00.000Z');
    expect(d.rows[1].supersedes_demand_ref).toBe(first.demand_id);
    const au = await db.query(`select entity_id, from_state, to_state from audit_entry where entity_type = 19 and entity_id = any($1::uuid[]) order by audit_id`, [[first.demand_id, next.demand_id]]);
    expect(au.rows.map((x) => [x.from_state, x.to_state])).toEqual([[null, 1902], [1902, 1903], [null, 1902]]);
  });
  it('rejects an effective time at or before the head', async () => {
    await setDemand(db, deps, plan(2, { effective_from: '2026-11-05T00:00:00Z' }));
    expect(await code(() => setDemand(db, deps, plan(3, { effective_from: '2026-11-05T00:00:00Z' })))).toBe('effective_not_after_current');
    expect(await code(() => setDemand(db, deps, plan(3, { effective_from: '2026-11-04T00:00:00Z' })))).toBe('effective_not_after_current');
  });
  it('rejects bad numbers and bad targets', async () => {
    expect(await code(() => setDemand(db, deps, plan(-1)))).toBe('bad_required');
    expect(await code(() => setDemand(db, deps, plan(1.5)))).toBe('bad_required');
    expect(await code(() => setDemand(db, deps, plan(1, { sanctioned: -2 })))).toBe('bad_sanctioned');
    expect(await code(() => setDemand(db, deps, plan(1, { effective_from: 'soon' })))).toBe('bad_instant');
    expect(await code(() => setDemand(db, deps, plan(1, { post_ref: randomUUID() })))).toBe('not_found');
    await db.query(`update post set state = 6102 where post_id = $1`, [f.post]);
    expect(await code(() => setDemand(db, deps, plan(1)))).toBe('post_not_active');
  });
  it('rejects a role with no role_type', async () => {
    const o = randomUUID();
    await db.query(`insert into role (role_id, role_key, name, role_type, permission_keys, version, created_at, created_by, state) values ($1, $2, 'own', null, '{E01}', 1, now(), $3, 1202)`, [o, 'own_' + o.slice(0, 8), f.actor]);
    expect(await code(() => setDemand(db, deps, plan(1, { role_ref: o })))).toBe('role_not_field');
  });
  it('required 0 is stored and reads as ok, not no_demand', async () => {
    await setDemand(db, deps, plan(0));
    expect((await getCoverage(db, k(AT('10:00')))).status).toBe('ok');
  });
  it('a failing audit rolls the demand rows back with it', async () => {
    const bad: Deps = { ...deps, audit: async () => { throw new Error('audit down'); } };
    expect(await code(() => setDemand(db, bad, plan(2)))).toContain('audit down');
    expect((await db.query('select count(*)::int as n from demand where post_ref = $1', [f.post])).rows[0].n).toBe(0);
  });
  it('works as the fo_roster database role, and that role cannot write other tables', async () => {
    await db.query('set local role fo_roster');
    try {
      await setDemand(db, deps, plan(2));
      await setDemand(db, deps, plan(3, { effective_from: '2026-11-06T00:00:00Z' }));
      expect(await getCoverage(db, k(AT('10:00')))).toMatchObject({ required: 3 });
      expect(await code(() => db.query(`update work_interval set state = 2102`))).toMatch(/permission denied/);
    } finally { await db.query('reset role'); }
  });
});
