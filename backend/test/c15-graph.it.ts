// C15 graph test. Builds the whole server graph (buildApp) against the migrated database and sends one request per bound
// port through the real dispatcher. Every port reaches its real provider. `authenticate` is the real C03 session check (C09
// bindAuthenticate, as main.ts binds it) behind three fixed test tokens: 'Bearer worker', 'Bearer worker2' and 'Bearer ops' name
// staff whose phone and web sign-in this test does not walk; every other token goes to C03. The sessions step walks set password,
// sign-in, an authenticated call, expiry and sign-out for real. The BlobStore is test-side (the storage vendor is NEEDS_LIVE_WIRE);
// the test store writes real files to a temp folder. Needs DATABASE_URL: a disposable database with every C01 migration applied (it commits rows).
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bindAuthenticate, makeWithTx, type ApiReq, type Session } from '../src/api';
import { createAdmin, createStaff, moveStaff, seedBaseRoles, type By } from '../src/modules/identity';
import { AUDIT_REASON, ROLE_STATE, STAFF_STATE } from '../src/shared/state-codes';
import { setDemand } from '../src/modules/coverage';
import { appendAudit } from '../src/modules/platform';
import type { TodayResponse } from '../src/shared/wire';
import { LOGIN_MEMBER_OF, missingMemberships, withRole } from '../src/wiring/db';
import { buildApp } from '../src/wiring/app';
import { escalationJob, lateLoginJob, mediaArrivalJob } from '../src/wiring/jobs';
import { connect, fixtures, type Fx } from './helpers';

const NOW = '2026-11-09T10:00:00.000Z'; // a Monday; the fixture schedule runs Mon to Wed 09:00 to 17:00, branch time zone UTC
const LOGIN = 'c15_api_login';
let c: Client;
let f: Fx;
let OPS: string, DEV: string, W2: string, DEV2: string;
let app: Awaited<ReturnType<typeof buildApp>>;
let stopFeed: () => void = () => undefined;
let ADMIN = '';
let W2ASG = '';
let clock = NOW;   // the session check's clock only: the expiry step moves it
const dir = mkdtempSync(join(tmpdir(), 'c15-blobs-'));
const frames: string[] = [];

const TOKENS = (): Record<string, Session> => ({
  'Bearer worker': { staff_ref: f.staff, role: 'field_worker', device_ref: DEV },
  'Bearer ops': { staff_ref: OPS, role: 'ops_head', device_ref: null },
  'Bearer worker2': { staff_ref: W2, role: 'field_worker', device_ref: DEV2 },
});
async function call(method: string, path: string, o: { token: string; key?: string; body?: unknown; raw?: Buffer; query?: Record<string, string>; headers?: Record<string, string> }) {
  const buf = o.raw ?? (o.body === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(o.body)));
  const req: ApiReq = { method, path, query: new URLSearchParams(o.query), readBody: async () => buf,
    headers: { authorization: o.token, 'idempotency-key': o.key ?? randomUUID(), ...o.headers } };
  return (await app.dispatch(req)) as { status: number; body: any; stream?: (w: (s: string) => void) => () => void };
}
const setting = (key: string, value: unknown, unit: string) => c.query(
  `insert into setting (setting_id, org_ref, scope_kind, branch_ref, key, value, unit, provenance, effective_from, created_at, created_by, state)
   values ($1, $2, 1, null, $3, $4::jsonb, $5, 2, '2026-01-01T00:00:00Z', now(), $6, 6302)`, [randomUUID(), f.org, key, JSON.stringify(value), unit, f.actor]);
const ev = (seq: number, o: Record<string, unknown>) => ({
  event_id: randomUUID(), device_seq: seq, post_ref: f.post, schedule_ref: f.schedule, method: 1, fallback_reason: 4, pin_result: 1, offline: false,
  integrity: 1, mock_location: false, ...o });
const at = (hhmm: string) => `2026-11-09T${hhmm}:00Z`;
const inside = (t: string) => ({ lat_e6: 12000000, lng_e6: 77000000, accuracy_m: 10, fixed_at: t });

beforeAll(async () => {
  c = await connect();
  ADMIN = (await c.query('select session_user as u')).rows[0].u; // the migrating role; the test returns to it for test-input rows
  f = await fixtures(c); // committed rows: each request below runs its own transactions on this connection
  OPS = randomUUID(); DEV = randomUUID(); W2 = randomUUID(); DEV2 = randomUUID();
  for (const s of [OPS, W2]) await c.query(`insert into staff (staff_id, employee_code, legal_name, display_name, phone, is_supervisor, onboarding_progress, created_at, created_by, state)
                 values ($1, $2, 'o', 'o', $2, false, 100, now(), $3, 1104)`, [s, s.slice(0, 8), f.actor]);
  await c.query(`insert into onboarding_case (case_id, staff_ref, enrolled_by, enrolled_via, created_at, created_by, state) values ($1, $2, $3, 2, now(), $3, 4905)`,
    [randomUUID(), W2, f.actor]); // test input: a second worker who met the gate
  const opsRole = (await c.query(`select role_id from role where role_key = 'ops_head' and state = 1202`)).rows[0]?.role_id ?? randomUUID();
  await c.query(`insert into role (role_id, role_key, name, role_type, permission_keys, version, created_at, created_by, state)
                 values ($1, 'ops_head', 'ops head', null, '{day_close.reopen}', 1, now(), $2, 1202) on conflict do nothing`, [opsRole, f.actor]);
  for (const [s, r] of [[f.staff, f.role], [OPS, opsRole], [W2, f.role]]) await c.query(
    `insert into role_assignment (role_assignment_id, staff_ref, role_ref, valid_from, granted_by, reason, request_id, created_at, created_by, state)
     values ($1, $2, $3, '2026-01-01', $4, 'test input', $5, now(), $4, 4402)`, [randomUUID(), s, r, f.actor, randomUUID()]);
  // The C01 seed values for the windows (seed_org_defaults dates them from the org's created_at, after this test's Monday).
  await setting('early_window_min', 180, 'min'); await setting('late_window_min', 180, 'min');
  // Test input thresholds (not product values): the check refuses to run with an open geo key unset (C06 B3).
  await setting('geo_accuracy_max_m', 100, 'm'); await setting('geo_fix_max_age_s', 600, 's'); await setting('geo_max_speed_mps', 50, 'm');
  await setting('geo_tolerance_m', 0, 'm'); await setting('clock_skew_tolerance_ms', 60000, 'ms');
  // The login role: NOINHERIT, a member of each module group, so it can do nothing until a transaction sets a role (C09 decision 12).
  if ((await c.query(`select 1 from pg_roles where rolname = $1`, [LOGIN])).rows.length === 0) await c.query(`create role ${LOGIN} login noinherit`);
  for (const g of LOGIN_MEMBER_OF) await c.query(`grant ${g} to ${LOGIN}`);
  await c.query(`set session authorization ${LOGIN}`);
  c.on('notification', () => undefined);
  const pool = { connect: async () => ({ query: (s: string, p?: unknown[]) => c.query(s, p as any[]) as any, release: () => undefined }) };
  const sessions = bindAuthenticate({ withTx: makeWithTx(pool.connect), now: () => clock });
  app = await buildApp({
    pool, now: () => NOW, authenticate: async (h) => (h && TOKENS()[h]) || sessions(h),
    blobs: { put: async (id, bytes) => { const p = join(dir, id); writeFileSync(p, bytes); return `file://${p}`; } },
    limits: { json_bytes: 1_000_000, media_bytes: 1_000_000, heartbeat_s: 15 }, cc_tick_ms: 60_000, jobs: null,
    onError: (where, e) => { throw Object.assign(new Error(`${where}: ${String(e)}`), { cause: e }); },
  });
  await app.listen(c as any, () => undefined);
});
afterAll(async () => { stopFeed(); await c.query(`set session authorization ${ADMIN}`).catch(() => undefined); await c.end(); rmSync(dir, { recursive: true, force: true }); });

describe('C15 composition root: one request per bound port, real providers', () => {
  it('the login role is NOINHERIT: it reads nothing until a role is set, and holds every module group', async () => {
    expect((await c.query('select current_user as u')).rows[0].u).toBe(LOGIN);
    await expect(c.query('select 1 from staff limit 1')).rejects.toMatchObject({ code: '42501' });
    expect(await missingMemberships(c)).toEqual([]);
  });

  it('E39 feed.subscribe: the FeedHub that startFeed fills', async () => {
    const r = await call('GET', '/v1/feed', { token: 'Bearer ops' });
    r.stream!((s) => frames.push(s));
    expect(frames[0]).toBe(': connected\n\n');
  });

  it('E28 roster.assign: C05 deploy gate refuses with no onboarding case, then C08 inserts as fo_roster', async () => {
    const body = { staff_ref: f.staff, post_ref: f.post, schedule_ref: f.schedule, role_ref: f.role, valid_from: '2026-11-09' };
    const no = await call('POST', '/v1/assignments', { token: 'Bearer ops', body });
    expect(no.status).toBe(409);
    expect(no.body.error).toMatchObject({ code: 'not_deployable', details: { missing: ['no_case'] } });
    await c.query(`set session authorization ${ADMIN}`);
    await c.query(`insert into onboarding_case (case_id, staff_ref, enrolled_by, enrolled_via, created_at, created_by, state) values ($1, $2, $3, 2, now(), $3, 4905)`,
      [randomUUID(), f.staff, f.actor]); // test input: a case that met the gate
    await c.query(`set session authorization ${LOGIN}`);
    const ok = await call('POST', '/v1/assignments', { token: 'Bearer ops', body });
    expect(ok.status).toBe(201);
    const w2 = await call('POST', '/v1/assignments', { token: 'Bearer ops', body: { ...body, staff_ref: W2 } });
    expect(w2.status).toBe(201);
    W2ASG = w2.body.assignment_ref;
    const row = await call('POST', `/v1/assignments/${randomUUID()}/cancel`, { token: 'Bearer ops', body: { end_date: '2026-11-30', reason_text: 'x' } });
    expect(row.status).toBe(404); // roster.get reached C08 getAssignment and found nothing
  });

  it('E06 sync: C02 processBatch with C06 store, C04 geo, C07 closedDay, raise and recompute (rule 12 item 40)', async () => {
    const batch = (events: unknown[]) => ({ device_ref: DEV, device_sent_at: '2026-11-09T09:59:59Z', schema_version: 1, events });
    const selfie = randomUUID();
    const r = await call('POST', '/v1/sync', { token: 'Bearer worker', body: batch([
      ev(1, { direction: 1, occurred_at: at('09:00'), geo: inside(at('09:00')) }),
      ev(2, { direction: 3, occurred_at: at('09:40'), geo: inside(at('09:40')), method: 2, selfie_media_ref: selfie }),
      ev(3, { direction: 2, occurred_at: at('09:50'), geo: { lat_e6: 12100000, lng_e6: 77000000, accuracy_m: 10, fixed_at: at('09:50') } }),
    ]) });
    expect(r.status).toBe(200);
    // D-FACE: with the face vendor unwired every face punch is held for a supervisor. Both check-ins and the out-of-fence check-out are held; ops approves the two check-ins.
    expect(r.body.results.map((x: any) => x.status)).toEqual(['pending_approval', 'received_awaiting_media', 'pending_approval']);
    expect(r.body).toMatchObject({ ack_through_seq: 3, media_needed: [selfie] });
    const r2 = await call('POST', '/v1/sync', { token: 'Bearer worker2', body: { ...batch([ev(1, { direction: 1, occurred_at: at('09:05'), geo: inside(at('09:05')) })]), device_ref: DEV2 } });
    expect(r2.body.results.map((x: any) => x.status)).toEqual(['pending_approval']);
    await c.query(`set session authorization ${ADMIN}`);
    const exc = await c.query(`select kind, state from exception_item where staff_ref = $1 order by raised_at`, [f.staff]);
    await c.query(`set session authorization ${LOGIN}`);
    expect(exc.rows).toEqual([{ kind: 1, state: 4201 }, { kind: 1, state: 4201 }]);     // raiseException reached C07 raise: one per held punch
    for (const staff of [f.staff, W2]) {
      const list = await call('GET', '/v1/exceptions', { token: 'Bearer ops', query: { kind: '1' } });
      for (const x of list.body.items.filter((i: any) => i.staff_ref === staff && i.event_ref !== undefined ? true : i.staff_ref === staff).slice(0, 1))
        expect((await call('POST', `/v1/exceptions/${x.exception_id}/resolve`, { token: 'Bearer ops', body: { action: 'approve_event', reason_text: 'checked at the gate' } })).status).toBe(200);
    }
    await c.query(`set session authorization ${ADMIN}`);
    const wi = await c.query(`select state from work_interval where staff_ref = $1`, [f.staff]);
    await c.query(`set session authorization ${LOGIN}`);
    expect(wi.rows).toEqual([{ state: 2101 }]);              // recompute ran as fo_dayledger on the approval: C07 opened the interval
    await expect.poll(() => frames.some((s) => s.includes('attendance.needs_approval'))).toBe(true); // the feed trigger reached the hub

    // E07 media.store: C02 receiveMedia as fo_history; then the media-arrival job settles the waiting break punch.
    const bytes = Buffer.from('selfie bytes');
    const sha = createHash('sha256').update(bytes).digest('hex');
    const m = await call('PUT', `/v1/media/${selfie}`, { token: 'Bearer worker', raw: bytes, headers: { 'x-content-sha256': sha } });
    expect(m.body).toMatchObject({ media_id: selfie, state: 5002, matches: true });
    expect(readFileSync(join(dir, selfie)).equals(bytes)).toBe(true);
    await mediaArrivalJob({ connect: async () => ({ query: (s: string, p?: unknown[]) => c.query(s, p as any[]) as any, release: () => undefined }) }, () => NOW, 1).run();
    await c.query(`set session authorization ${ADMIN}`);
    const settled = (await c.query('select state from attendance_event where event_id = $1', [r.body.results[1].event_id])).rows[0].state;
    await c.query(`set session authorization ${LOGIN}`);
    expect(settled).not.toBe(2002); // the job ran C02 settleCheck on the break punch once its selfie was stored
  });

  it('E05 today: C08 todayFor with the open break, C03 staff block, C06 device seqs', async () => {
    const r = await call('GET', '/v1/me/today', { token: 'Bearer worker' });
    expect(r.status).toBe(200);
    const t = r.body as TodayResponse;
    expect(t).toMatchObject({ server_now: NOW, ack_through_seq: 3, geo_tolerance_m: 0, staff: { staff_ref: f.staff, role_type: 1 } });
    expect(t.shifts).toHaveLength(1);
    expect(t.shifts[0]).toMatchObject({ work_date: '2026-11-09', open_break: { started_at: '2026-11-09T09:40:00.000Z' } });
    expect(t.open_interval).not.toBeNull();
  });

  it('E41 command center (C12, mounted by C15): presence comes from C08 getPresence as fo_commandcenter', async () => {
    expect((await call('GET', '/v1/command-center/overview', { token: 'Bearer nobody' })).status).toBe(401);
    expect((await call('GET', '/v1/command-center/overview', { token: 'Bearer worker' })).status).toBe(403);
    const r = await call('GET', '/v1/command-center/overview', { token: 'Bearer ops', query: { branch_ref: f.branch } });
    expect(r.status).toBe(200);
    const tile = (id: string) => r.body.tiles.find((t: any) => t.id === id)?.value;
    expect([tile('on_break'), tile('on_duty')]).toEqual([1, 1]); // the worker on break since 09:40, the second worker on duty
  });

  it('E16 to E18 exceptions: C11 queue with C07 moveException and C06 moveEvent', async () => {
    const list = await call('GET', '/v1/exceptions', { token: 'Bearer ops' });
    expect(list.status).toBe(200);
    const item = list.body.items.find((x: any) => x.staff_ref === f.staff);
    expect((await call('GET', `/v1/exceptions/${item.exception_id}`, { token: 'Bearer ops' })).status).toBe(200);
    const res = await call('POST', `/v1/exceptions/${item.exception_id}/resolve`, { token: 'Bearer ops', body: { action: 'approve_event', reason_text: 'stepped out to the gate' } });
    expect(res.status).toBe(200);
    expect(res.body.event.state).toBe(2004);
  });

  it('E09 and E19 corrections: C07 requestCorrection, then decideCorrection applies through C06', async () => {
    const cr = await call('POST', '/v1/corrections', { token: 'Bearer worker', body: { staff_ref: f.staff, kind: 2,
      proposed_value: { effective_at: at('16:00'), post_ref: f.post, schedule_ref: f.schedule }, reason_text: 'forgot to tap out' } });
    expect(cr.status).toBe(201);
    expect(cr.body).toMatchObject({ staff_ref: f.staff, kind: 2, state: 2201 });
    const d = await call('POST', `/v1/corrections/${cr.body.correction_id}/decision`, { token: 'Bearer ops', body: { decision: 'approve', reason_text: 'seen on camera' } });
    expect(d.status).toBe(200);
    expect(d.body.correction.state).toBe(2202);
    expect(d.body.event).toMatchObject({ state: 2004 });
  });

  it('E38 coverage: C08 getCoverage', async () => {
    await c.query(`set session authorization ${ADMIN}`);
    await c.query('begin'); await c.query('set local role fo_roster');
    await setDemand(c, { audit: appendAudit, newId: randomUUID }, { post_ref: f.post, schedule_ref: f.schedule, role_ref: f.role, required: 2, sanctioned: null,
      effective_from: '2026-11-01T00:00:00Z', actor_id: f.actor, actor_role: 'ops_head' });
    await c.query('commit'); await c.query(`set session authorization ${LOGIN}`);
    const r = await call('GET', '/v1/coverage', { token: 'Bearer ops', query: { post_ref: f.post, schedule_ref: f.schedule, work_date: '2026-11-09' } });
    expect(r.body.coverage).toMatchObject({ required: 2, expected: 2 });
  });

  it('media wait budget: the job settles a punch whose selfie never came, once media_wait_budget_s has passed', async () => {
    const r = await call('POST', '/v1/sync', { token: 'Bearer worker', body: { device_ref: DEV, device_sent_at: '2026-11-09T09:59:59Z', schema_version: 1,
      events: [ev(4, { direction: 4, occurred_at: at('09:55'), geo: inside(at('09:55')), method: 2, selfie_media_ref: randomUUID() })] } });
    expect(r.body.results.map((x: any) => x.status)).toEqual(['received_awaiting_media']);
    const id = r.body.results[0].event_id;
    const state = async () => { await c.query(`set session authorization ${ADMIN}`); const s = (await c.query('select state from attendance_event where event_id = $1', [id])).rows[0].state;
      await c.query(`set session authorization ${LOGIN}`); return s; };
    const pool = { connect: async () => ({ query: (s: string, p?: unknown[]) => c.query(s, p as any[]) as any, release: () => undefined }) };
    await mediaArrivalJob(pool, () => '2026-11-09T10:30:00.000Z', 1).run();
    expect(await state()).toBe(2002);                                   // budget unset: keep waiting
    await c.query(`set session authorization ${ADMIN}`); await setting('media_wait_budget_s', 600, 's'); await c.query(`set session authorization ${LOGIN}`);
    await mediaArrivalJob(pool, () => '2026-11-09T10:01:00.000Z', 1).run();
    expect(await state()).toBe(2002);                                   // inside the budget
    await mediaArrivalJob(pool, () => '2026-11-09T10:30:00.000Z', 1).run();
    expect(await state()).not.toBe(2002);                               // past it: checked with the face unavailable
  });

  it('E20 to E22 day close: C07 closeDay and reopenDay; a refusal keeps the ids it names', async () => {
    const q = { date: '2026-11-09', branch_ref: f.branch };
    const p = await call('GET', '/v1/day-close', { token: 'Bearer ops', query: q });
    expect(p.status).toBe(200);
    let r = await call('POST', '/v1/day-close', { token: 'Bearer ops', body: { ...q, carry: [] } });
    // C07 raised unpaired-punch exceptions while it checked, and refused. The refusal committed them, so the retry can carry
    // exactly the ids it named. With a rolled-back refusal those ids would not exist and the retry would be refused again.
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('exceptions_not_carried');
    const before = new Set(p.body.open_exceptions.map((x: any) => x.exception_id));
    expect(r.body.error.details.open.some((x: any) => !before.has(x.exception_id) && x.staff_ref === W2)).toBe(true); // raised by this close
    const carry = r.body.error.details.open.map((x: any) => ({ exception_ref: x.exception_id, reason_text: 'carried to tomorrow' }));
    expect(carry.length).toBeGreaterThan(0);
    r = await call('POST', '/v1/day-close', { token: 'Bearer ops', body: { ...q, carry } });
    expect(r.status).toBe(200);
    expect(r.body.day_close).toMatchObject({ branch_ref: f.branch, date: '2026-11-09', state: 4303 });
    // E20 preview after the close reads the marks C07 wrote: the same present, absent and leave counts as the close.
    const p2 = await call('GET', '/v1/day-close', { token: 'Bearer ops', query: q });
    expect({ present: p2.body.counts.present, absent: p2.body.counts.absent, leave: p2.body.counts.leave })
      .toEqual({ present: r.body.counts.present, absent: r.body.counts.absent, leave: r.body.counts.leave });
    // SyncDeps.closedDay is C07 closedDay through the C15 adapter: a punch for the closed day is an adjustment and raises kind 5.
    const late = await call('POST', '/v1/sync', { token: 'Bearer worker2', body: { device_ref: DEV2, device_sent_at: at('09:59'), schema_version: 1,
      events: [ev(2, { direction: 2, occurred_at: at('09:59'), geo: inside(at('09:59')) })] } });
    expect(late.body.results.map((x: any) => x.status)).toEqual(['pending_approval']);
    await c.query(`set session authorization ${ADMIN}`);
    const k5 = (await c.query(`select count(*)::int as n from exception_item where staff_ref = $1 and kind = 5`, [W2])).rows[0].n;
    await c.query(`set session authorization ${LOGIN}`);
    expect(k5).toBe(1);
    const re = await call('POST', `/v1/day-close/${r.body.day_close.day_close_id}/reopen`, { token: 'Bearer ops', body: { reason_text: 'late punch' } });
    expect(re.status).toBe(200);
    expect([re.body.previous.state, re.body.current.state]).toEqual([4304, 4301]);
  });

  it('C05 identity port: a staff write from a fo_onboarding transaction runs as fo_identity and hands the role back', async () => {
    const pool = { connect: async () => ({ query: (s: string, p?: unknown[]) => c.query(s, p as any[]) as any, release: () => undefined }) };
    const seen: string[] = [];
    const r = await withRole(pool, 'fo_onboarding', async (tx) => {
      const out = await app.onboarding.identity.createStaff(tx, { actor_id: OPS, actor_role: 'ops_head', via: 'ADM-01', at: NOW },
        { employee_code: `c15-${randomUUID().slice(0, 8)}`, legal_name: 'n', display_name: 'n', phone: `+9198${String(Date.now()).slice(-8)}`, is_supervisor: false },
        { code: 11, text: 'enrolled at the gate' });
      seen.push((await tx.query('select current_user as u')).rows[0].u);
      return out;
    });
    expect(r).toEqual({ ok: true, staff_ref: expect.any(String) });
    expect(seen).toEqual(['fo_onboarding']);
  });

  it('C05 MediaPort and SystemActorPort are C02 isStored and systemActor', async () => {
    await c.query(`set session authorization ${ADMIN}`);
    const media = (await c.query('select media_id from media_item limit 1')).rows[0].media_id;  // the selfie E07 stored
    const actor = (await c.query(`select actor_id from system_actor where name = 'onboarding'`)).rows[0].actor_id;
    await c.query(`set session authorization ${LOGIN}`);
    const pool = { connect: async () => ({ query: (s: string, p?: unknown[]) => c.query(s, p as any[]) as any, release: () => undefined }) };
    const got = await withRole(pool, 'fo_onboarding', async (tx) => ({
      stored: await app.onboarding.media.isStored(tx, media), missing: await app.onboarding.media.isStored(tx, randomUUID()),
      sys: await app.onboarding.actors.systemActor(tx, 'onboarding') }));
    expect(got).toEqual({ stored: true, missing: false, sys: actor });
  });

  it('C11 escalation job: escalateOverdue as fo_dayledger moves an open item past its rule to 4203 through C07', async () => {
    await c.query(`set session authorization ${ADMIN}`);
    await setting('exception_escalate_after_min', 30, 'min'); await setting('exception_escalate_to_role', 'ops_head', 'text');
    const open = (await c.query(`select exception_id from exception_item where branch_ref = $1 and state in (4201, 4202) order by raised_at limit 1`, [f.branch])).rows[0];
    await c.query(`set session authorization ${LOGIN}`);
    expect(open).toBeDefined();
    const pool = { connect: async () => ({ query: (s: string, p?: unknown[]) => c.query(s, p as any[]) as any, release: () => undefined }) };
    await escalationJob(pool, () => new Date(Date.now() + 3 * 86_400_000).toISOString(), 1).run(); // days later than the real clock the items were raised at (a fixed date fails once the real clock passes it): every item is past due plus 30 minutes
    await c.query(`set session authorization ${ADMIN}`);
    const st = (await c.query(`select state from exception_item where exception_id = $1`, [open.exception_id])).rows[0].state;
    await c.query(`set session authorization ${LOGIN}`);
    expect(st).toBe(4203);
  });

  it('E28 roster.end: C08 endAssignment ends the second worker\'s row with the reason on its audit row', async () => {
    const r = await call('POST', `/v1/assignments/${W2ASG}/cancel`, { token: 'Bearer ops', body: { end_date: '2026-11-30', reason_text: 'moved to another branch' } });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ assignment_ref: W2ASG, state: 1802, valid_to: '2026-11-30' });
    await c.query(`set session authorization ${ADMIN}`);
    const au = (await c.query(`select reason_text from audit_entry where entity_type = 18 and entity_id = $1 order by seq desc limit 1`, [W2ASG])).rows[0];
    await c.query(`set session authorization ${LOGIN}`);
    expect(au.reason_text).toBe('moved to another branch');
  });

  it('sessions (C03 through C09 bindAuthenticate, as main.ts binds it): set password, sign in, an authenticated call, refused once expired and once signed out', async () => {
    const pool = { connect: async () => ({ query: (s: string, p?: unknown[]) => c.query(s, p as any[]) as any, release: () => undefined }) };
    const by: By = { actor_id: f.actor, actor_role: 'system', via: 'c15-graph', at: NOW };
    const email = `c15-ops-${randomUUID()}@example.test`;
    // The C01 seed values (0008 sections 5 and 10), dated before this test's Monday as the window settings above are.
    await c.query(`set session authorization ${ADMIN}`);
    await setting('web_sign_in_max_failures', 5, 'count'); await setting('web_sign_in_link_ttl_min', 1440, 'min');
    await setting('web_password_min_length', 12, 'count'); await setting('web_session_idle_min', 720, 'min');
    await c.query(`set session authorization ${LOGIN}`);
    const link = await withRole(pool, 'fo_identity', async (tx) => {
      await seedBaseRoles(tx, by);
      const s = await createStaff(tx, by, { employee_code: `C15-${randomUUID().slice(0, 8)}`, legal_name: 'Ops', display_name: 'Ops',
        phone: `+9171${String(Date.now()).slice(-8)}`, is_supervisor: false }, { code: AUDIT_REASON.system_rule, text: null });
      if (!s.ok) throw new Error(s.code);
      for (const to of [STAFF_STATE.pending_review, STAFF_STATE.approved_not_deployable, STAFF_STATE.active]) await moveStaff(tx, by, s.staff_ref, to, { code: AUDIT_REASON.other, text: 'test step' });
      const role_ref = (await tx.query<{ role_id: string }>(`select role_id from role where role_key = 'ops_head' and state = $1 order by version desc limit 1`, [ROLE_STATE.active])).rows[0]!.role_id;
      const a = await createAdmin(tx, by, { staff_ref: s.staff_ref, login_email: email, display_name: 'Ops', role_ref, scope: { all: true }, request_id: randomUUID() });
      if (!a.ok) throw new Error(a.code);
      return a.link_token;
    });
    expect((await call('POST', '/v1/auth/web/set-password', { token: '', body: { link_token: link, password: 'correct horse battery' } })).status).toBe(200);
    expect((await call('POST', '/v1/auth/web/sign-in', { token: '', body: { login_email: email, password: 'wrong password' } })).status).toBe(401);
    const s = await call('POST', '/v1/auth/web/sign-in', { token: '', body: { login_email: email, password: 'correct horse battery' } });
    expect(s.status).toBe(200);
    expect(s.body.session_token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const token = `Bearer ${s.body.session_token}`;
    const q = { date: '2026-11-09', branch_ref: f.branch };
    expect((await call('GET', '/v1/day-close', { token, query: q })).status).toBe(200);          // authenticated: C03 read the session row
    clock = '2026-11-09T22:01:00.000Z';                                                            // 12 h idle (web_session_idle_min 720) and a minute
    expect((await call('GET', '/v1/day-close', { token, query: q })).status).toBe(401);           // expired
    clock = NOW;
    expect((await call('GET', '/v1/day-close', { token, query: q })).status).toBe(200);
    expect((await call('POST', '/v1/auth/sign-out', { token })).status).toBe(200);
    expect((await call('GET', '/v1/day-close', { token, query: q })).status).toBe(401);           // signed out (7302)
    expect((await call('GET', '/v1/day-close', { token: 'Bearer not-a-session', query: q })).status).toBe(401);
  });

  it('E23 payroll export (C17 as fo_reporting): open days are refused, carried as provisional, the file reaches the BlobStore; E20 shows period_exported', async () => {
    const body = { branch_ref: f.branch, from: '2026-11-09', to: '2026-11-09' };
    const no = await call('POST', '/v1/exports/attendance', { token: 'Bearer ops', body });
    expect([no.status, no.body.error.code]).toEqual([409, 'open_days']);                          // the day was reopened above
    expect((await call('POST', '/v1/exports/attendance', { token: 'Bearer worker', body })).status).toBe(403);
    const key = randomUUID();
    const r = await call('POST', '/v1/exports/attendance', { token: 'Bearer ops', key, body: { ...body, carry_open: { reason_text: 'payroll cut-off' } } });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ report_kind: 7, scope_ref: f.branch, period_from: '2026-11-09', period_to: '2026-11-09', filters: { open_dates: ['2026-11-09'] } });
    expect(r.body.row_count).toBeGreaterThan(0);
    expect(readFileSync(join(dir, r.body.output_media_ref)).toString()).toContain('employee_code');
    const again = await call('POST', '/v1/exports/attendance', { token: 'Bearer ops', key, body: { ...body, carry_open: { reason_text: 'payroll cut-off' } } });
    expect([again.status, again.body.run_id]).toEqual([201, r.body.run_id]);                       // replay of the stored answer
    const p = await call('GET', '/v1/day-close', { token: 'Bearer ops', query: { date: '2026-11-09', branch_ref: f.branch } });
    expect(p.body.period_exported).toBe(false);                                                    // a provisional date is not exported (C17)
  });

  it('late login job (C07 raiseLateLogins as fo_dayledger): one kind 2 item per assignment and work date, never twice', async () => {
    const pool = { connect: async () => ({ query: (s: string, p?: unknown[]) => c.query(s, p as any[]) as any, release: () => undefined }) };
    const tue = '2026-11-10T12:00:00.000Z'; // nobody checked in on Tuesday; both workers hold a confirmed assignment
    // loop 4: a person put on a shift after its late threshold is not expected; this test runs the sweep at a past instant, so the fixture rows are dated before it
    await c.query(`set session authorization ${ADMIN}`);
    await c.query(`set session_replication_role = replica`);   // the history guards are off for this fixture back-dating only
    await c.query(`update assignment set created_at = '2026-11-01T00:00:00Z' where post_ref in (select post_id from post where branch_ref = $1)`, [f.branch]);
    await c.query(`update audit_entry set at = '2026-11-01T00:00:00Z' where entity_type = 18`);
    await c.query(`update role_assignment set valid_from = '2026-11-01T00:00:00Z' where valid_from > '2026-11-01T00:00:00Z'`);
    await c.query(`set session_replication_role = origin`);
    await c.query(`set session authorization ${LOGIN}`);
    await lateLoginJob(pool, () => tue, 1).run();
    const count = async () => { await c.query(`set session authorization ${ADMIN}`);
      const n = (await c.query(`select count(*)::int as n from exception_item where kind = 2 and work_date = '2026-11-10' and branch_ref = $1`, [f.branch])).rows[0].n;
      await c.query(`set session authorization ${LOGIN}`); return n as number; };
    const n = await count();
    expect(n).toBeGreaterThan(0);
    await lateLoginJob(pool, () => tue, 1).run();
    expect(await count()).toBe(n);
  });

  it('E44 command center stream (C12 startFeed): a new event_log row reaches the subscriber', async () => {
    // Started here, as the last step: PGlite runs every connection in one session, so a C12 read set off by a NOTIFY in the
    // middle of another request's transaction would share that transaction. On a real server each pool connection is its own session.
    stopFeed = await app.listenCommandCenter(c as any, () => undefined);
    const s = await call('GET', '/v1/command-center/stream', { token: 'Bearer ops' });
    const got: string[] = [];
    s.stream!((x) => got.push(x));
    expect(got[0]).toContain('event: hello');
    const r = await call('POST', '/v1/sync', { token: 'Bearer worker2', body: { device_ref: DEV2, device_sent_at: at('09:59'), schema_version: 1,
      events: [ev(3, { direction: 3, occurred_at: at('09:58'), geo: inside(at('09:58')) })] } });
    expect(r.body.results.map((x: any) => x.status)).toEqual(['accepted']); // a break start, no selfie (rule 12 item 8)
    await expect.poll(() => got.some((x) => x.includes('event: activity'))).toBe(true);
  });
});
