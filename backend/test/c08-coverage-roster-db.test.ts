import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Client } from 'pg';
import { randomUUID } from 'node:crypto';
import { connect, fixtures, type Fx } from './helpers';
import {
  assign, CoverageError, endAssignment, getBranchStrength, leaveCoverage, setDemand, todayFor, type AssignIn, type RosterDeps, type Tx,
} from '../src/modules/coverage';

// Test-only audit writer with the shape of appendAudit (C02), as in c08-coverage-db.test.ts. The deploy gate is a test input here:
// C15's graph test binds the real C05 isDeployable.
const audit: RosterDeps['audit'] = async (tx: Tx, a) => {
  const r = await tx.query<{ seq: number }>(
    `insert into audit_entry (entity_type, entity_id, seq, at, actor_id, actor_role, via, reason_code, reason_text, from_state, to_state, changed_fields, request_id)
     select $1, $2, coalesce(max(seq), 0) + 1, now(), $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11 from audit_entry where entity_type = $1 and entity_id = $2 returning seq`,
    [a.entity_type, a.entity_id, a.actor_id, a.actor_role, a.via, a.reason_code, a.reason_text ?? null, a.from_state ?? null, a.to_state ?? null,
     a.changed_fields ? JSON.stringify(a.changed_fields) : null, a.request_id ?? null]);
  return r.rows[0]!.seq;
};
const blocked = new Set<string>();
const deps: RosterDeps = { audit, newId: randomUUID, deployable: async (_tx, s) => (blocked.has(s) ? { ok: false, missing: ['face_template'] } : { ok: true, missing: [] }) };

const MON = '2026-11-09'; // fixture schedule: Mon to Wed 09:00 to 17:00, branch time zone UTC
const AT = (hhmm: string, day = MON) => `${day}T${hhmm}:00Z`;
let db: Client;
let f: Fx;
beforeAll(async () => { db = await connect(); });
afterAll(async () => { await db.end(); });
beforeEach(async () => { await db.query('begin'); f = await fixtures(db); blocked.clear(); });
afterEach(async () => { await db.query('rollback'); });

const staff = async (): Promise<string> => {
  const id = randomUUID();
  await db.query(`insert into staff (staff_id, employee_code, legal_name, display_name, phone, is_supervisor, onboarding_progress, created_at, created_by, state)
                  values ($1, $2, 'w', 'w', $2, false, 100, now(), $3, 1104)`, [id, id.slice(0, 8), f.actor]);
  return id;
};
const schedule = async (start: string, end: string, days = '{1,2,3}'): Promise<string> => {
  const id = randomUUID();
  await db.query(`insert into schedule (schedule_id, org_ref, name, days, start_time, end_time, crosses_midnight, late_threshold_min, created_at, created_by, state)
                  values ($1, $2, 'x', $3, $4, $5, $5::time <= $4::time, 100, now(), $6, 6201)`, [id, f.org, days, start, end, f.actor]);
  return id;
};
const inp = (staff_ref: string, o: Partial<AssignIn> = {}): AssignIn => ({
  staff_ref, post_ref: f.post, schedule_ref: f.schedule, role_ref: f.role, valid_from: MON, valid_to: null, source: 1,
  replaces_assignment_ref: null, ends_assignment_ref: null, as_of: AT('08:00'), actor_id: f.actor, actor_role: 'ops_head', reason_text: null, ...o });
const code = async (run: () => Promise<unknown>) => {
  await db.query('savepoint sp');
  try { await run(); await db.query('release savepoint sp'); return null; }
  catch (e) { await db.query('rollback to savepoint sp'); return e instanceof CoverageError ? { code: e.code, details: e.details } : String(e); }
};
const row = async (id: string) => (await db.query(`select state, valid_from::text as valid_from, valid_to::text as valid_to from assignment where assignment_id = $1`, [id])).rows[0];
const leave = async (s: string, from: string, to: string, state = 2803) => {
  const pol = randomUUID();
  await db.query(`insert into leave_policy (policy_id, org_ref, leave_type, name, provenance, valid_from, created_at, created_by, state)
                  values ($1, $2, 1, 'cl', 1, '2026-01-01', now(), $3, 2702) on conflict do nothing`, [pol, f.org, f.actor]);
  const p = (await db.query(`select policy_id from leave_policy where org_ref = $1 and state = 2702 limit 1`, [f.org])).rows[0].policy_id;
  await db.query(`insert into leave_request (leave_request_id, staff_ref, leave_type, policy_ref, from_date, to_date, half_day, request_key, created_at, created_by, state)
                  values ($1, $2, 1, $3, $4, $5, false, $6, now(), $2, $7)`, [randomUUID(), s, p, from, to, randomUUID(), state]);
};

describe('assign: the roster writer', () => {
  it('inserts a 1802 row with an audit row, as fo_roster', async () => {
    const s = await staff();
    await db.query('set local role fo_roster');
    const r = await assign(db, deps, inp(s));
    await db.query('reset role');
    expect(r).toMatchObject({ state: 1802, ended: [] });
    expect(await row(r.assignment_ref)).toEqual({ state: 1802, valid_from: MON, valid_to: null });
    const au = await db.query(`select to_state, via from audit_entry where entity_type = 18 and entity_id = $1`, [r.assignment_ref]);
    expect(au.rows).toEqual([{ to_state: 1802, via: 'E28' }]);
  });
  it('refuses a staff member who has not met the deploy gate, with the missing items', async () => {
    const s = await staff(); blocked.add(s);
    expect(await code(() => assign(db, deps, inp(s)))).toEqual({ code: 'not_deployable', details: { missing: ['face_template'] } });
  });
  it('refuses approved leave on a day the row covers; a rejected request does not block', async () => {
    const s = await staff();
    await leave(s, MON, MON);
    expect(await code(() => assign(db, deps, inp(s)))).toMatchObject({ code: 'on_approved_leave' });
    const t = await staff();
    await leave(t, MON, MON, 2804);
    expect(await code(() => assign(db, deps, inp(t)))).toBeNull();
  });
  it('refuses an overlapping live row with its id; ends it first when named, the day before the new one', async () => {
    const s = await staff();
    const first = await assign(db, deps, inp(s));
    expect(await code(() => assign(db, deps, inp(s, { valid_from: '2026-11-16' })))).toEqual({ code: 'overlap', details: { assignment_refs: [first.assignment_ref] } });
    const next = await assign(db, deps, inp(s, { valid_from: '2026-11-16', ends_assignment_ref: first.assignment_ref, reason_text: 'moved to nights' }));
    expect(next.ended).toEqual([{ assignment_ref: first.assignment_ref, state: 1802, valid_to: '2026-11-15' }]);
    expect(await row(first.assignment_ref)).toEqual({ state: 1802, valid_from: MON, valid_to: '2026-11-15' });
  });
  it('a row that has not started when its replacement starts moves to 1806', async () => {
    const s = await staff();
    const first = await assign(db, deps, inp(s, { valid_from: '2026-11-16' }));
    const next = await assign(db, deps, inp(s, { ends_assignment_ref: first.assignment_ref }));
    expect(next.ended).toEqual([{ assignment_ref: first.assignment_ref, state: 1806, valid_to: null }]);
  });
  it('another schedule refuses only when its weekly slot overlaps', async () => {
    const s = await staff();
    await assign(db, deps, inp(s));
    const evening = await schedule('17:00', '22:00');
    const midday = await schedule('12:00', '20:00');
    expect(await code(() => assign(db, deps, inp(s, { schedule_ref: evening })))).toBeNull();
    expect(await code(() => assign(db, deps, inp(s, { schedule_ref: midday })))).toMatchObject({ code: 'overlap' });
  });
  it('refuses a start before the branch date today, bad dates, and a replacement with no row named', async () => {
    const s = await staff();
    expect(await code(() => assign(db, deps, inp(s, { valid_from: '2026-11-08' })))).toMatchObject({ code: 'start_in_past' });
    expect(await code(() => assign(db, deps, inp(s, { valid_to: '2026-11-01' })))).toMatchObject({ code: 'bad_date' });
    expect(await code(() => assign(db, deps, inp(s, { source: 4 })))).toMatchObject({ code: 'bad_source' });
  });
});

describe('endAssignment (K06: a reason on every end)', () => {
  it('sets valid_to and writes the reason on the audit row', async () => {
    const s = await staff();
    const a = await assign(db, deps, inp(s));
    const r = await endAssignment(db, deps, { assignment_ref: a.assignment_ref, end_date: '2026-11-20', reason_code: 14, reason_text: 'contract ended',
      as_of: AT('08:00'), actor_id: f.actor, actor_role: 'supervisor' });
    expect(r).toEqual({ assignment_ref: a.assignment_ref, state: 1802, valid_to: '2026-11-20' });
    const au = await db.query(`select reason_code, reason_text from audit_entry where entity_type = 18 and entity_id = $1 order by seq desc limit 1`, [a.assignment_ref]);
    expect(au.rows[0]).toEqual({ reason_code: 14, reason_text: 'contract ended' });
  });
  it('an end before the row starts cancels it (1805); no reason, a past date or a second later end is refused', async () => {
    const s = await staff();
    const a = await assign(db, deps, inp(s, { valid_from: '2026-11-16' }));
    const end = (o: object) => endAssignment(db, deps, { assignment_ref: a.assignment_ref, end_date: MON, reason_code: 14, reason_text: 'x',
      as_of: AT('08:00'), actor_id: f.actor, actor_role: 'ops_head', ...o });
    expect(await code(() => end({ reason_text: ' ' }))).toMatchObject({ code: 'bad_reason' });
    expect(await code(() => end({ end_date: '2026-11-08' }))).toMatchObject({ code: 'end_in_past' });
    expect((await end({})).state).toBe(1805);
    expect(await code(() => end({}))).toMatchObject({ code: 'not_live' });
  });
});

describe('todayFor (E05)', () => {
  it('returns the shift with fence, planned times and no break; on a break it carries open_break', async () => {
    const s = await staff();
    const a = await assign(db, deps, inp(s));
    const [t] = await todayFor(db, { staff_ref: s, at: AT('10:00') });
    expect(t).toEqual({
      branch: { branch_ref: f.branch, name: 'fx' }, post: { post_ref: f.post, name: 'fx', fence: { lat_e6: 12000000, lng_e6: 77000000, radius_m: 300 } },
      schedule_ref: f.schedule, assignment_state: 1802, assignment_ref: a.assignment_ref, work_date: MON,
      planned_start: '2026-11-09T09:00:00.000Z', planned_end: '2026-11-09T17:00:00.000Z', open_break: null });
    const inEv = randomUUID();
    const ev = (id: string, direction: number, at: string) => db.query(
      `insert into attendance_event (event_id, schema_version, origin, staff_ref, created_by, device_ref, device_seq, direction, occurred_at, schedule_ref,
         branch_ref, post_ref, method, offline, received_at, effective_at, role_ref, role_type, payload_hash, state)
       values ($1, 1, 1, $2, $2, $3, $4, $5, $6, $7, $8, $9, 1, false, $6, $6, $10, 1, '\\x00', 2004)`,
      [id, s, randomUUID(), direction, direction, at, f.schedule, f.branch, f.post, f.role]);
    await ev(inEv, 1, AT('09:00'));
    await db.query(`insert into work_interval (interval_id, staff_ref, in_event_ref, start_at, branch_ref, post_ref, schedule_ref, work_date, derivation_version, settings_bound, created_at, created_by, state)
                    values ($1, $2, $3, $4, $5, $6, $7, $8::date, 1, '{}'::jsonb, now(), $9, 2101)`, [randomUUID(), s, inEv, AT('09:00'), f.branch, f.post, f.schedule, MON, f.actor]);
    await ev(randomUUID(), 3, AT('09:40'));
    expect((await todayFor(db, { staff_ref: s, at: AT('10:00') }))[0]!.open_break).toEqual({ started_at: '2026-11-09T09:40:00.000Z' });
  });
  it('a night shift from yesterday is listed while it runs, with planned_end on the next day', async () => {
    const s = await staff();
    const night = await schedule('22:00', '06:00', '{1}');
    await assign(db, deps, inp(s, { schedule_ref: night }));
    const tue = await todayFor(db, { staff_ref: s, at: '2026-11-10T03:00:00Z' });
    expect(tue.map((x) => [x.work_date, x.planned_start, x.planned_end])).toEqual([[MON, '2026-11-09T22:00:00.000Z', '2026-11-10T06:00:00.000Z']]);
    expect(await todayFor(db, { staff_ref: s, at: '2026-11-10T07:00:00Z' })).toEqual([]);
  });
});

describe('K24 and K13 reads', () => {
  it('branch strength sums demand in force and live assignments of the branch', async () => {
    await setDemand(db, deps, { post_ref: f.post, schedule_ref: f.schedule, role_ref: f.role, required: 3, sanctioned: 4, effective_from: '2026-11-01T00:00:00Z', actor_id: f.actor, actor_role: 'ops_head' });
    await assign(db, deps, inp(await staff()));
    expect(await getBranchStrength(db, { branch_ref: f.branch, as_of: AT('10:00') }))
      .toMatchObject({ required: 3, sanctioned: 4, assigned: 1, gap: 2, posts: 1, posts_without_demand: 0, work_date: MON });
  });
  it('leave coverage: short, then covered by spare once a second person is rostered, then by a named cover', async () => {
    await setDemand(db, deps, { post_ref: f.post, schedule_ref: f.schedule, role_ref: f.role, required: 1, sanctioned: null, effective_from: '2026-11-01T00:00:00Z', actor_id: f.actor, actor_role: 'ops_head' });
    const s = await staff();
    const mine = await assign(db, deps, inp(s));
    const r1 = await leaveCoverage(db, { staff_ref: s, from_date: MON, to_date: '2026-11-12' }); // Mon to Thu; the schedule runs Mon to Wed
    expect(r1.days.map((d) => [d.work_date, d.outcome])).toEqual([[MON, 'short'], ['2026-11-10', 'short'], ['2026-11-11', 'short']]);
    expect(r1).toMatchObject({ short_days: 3, short_total: 3 });
    await assign(db, deps, inp(await staff()));
    expect((await leaveCoverage(db, { staff_ref: s, from_date: MON, to_date: MON })).days[0]).toMatchObject({ outcome: 'covered_by_spare', spare: 0 });
    const cover = await staff();
    const c = await assign(db, deps, inp(cover, { schedule_ref: await schedule('18:00', '20:00'), source: 4, replaces_assignment_ref: mine.assignment_ref }));
    expect((await leaveCoverage(db, { staff_ref: s, from_date: MON, to_date: MON })).days[0])
      .toMatchObject({ outcome: 'covered_by_person', cover_staff_ref: cover, cover_assignment_ref: c.assignment_ref });
  });
});
