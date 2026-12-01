// C12 against the real C01 schema. Every test runs in a transaction that is rolled back, as the SELECT-only role fo_commandcenter.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import type { Client } from 'pg';
import { randomUUID as id } from 'node:crypto';
import { connect } from './helpers';
import { getActivity, getLive, getOverview, getStaffDay, getStaffPresence } from '../src/modules/commandcenter/routes';
import { touchDevice } from '../src/modules/history/repo';
import { loadActivityAfter, maxEventSeq } from '../src/modules/commandcenter/repo';
import { getCoverage } from '../src/modules/coverage';
import type { Caller } from '../src/modules/commandcenter/types';
import type { Deps } from '../src/modules/commandcenter/routes';

let db: Client;
beforeAll(async () => { db = await connect(); });
afterAll(async () => { await db.end(); });
beforeEach(async () => { await db.query('begin'); });
afterEach(async () => { await db.query('rollback'); });

const AS_OF = '2026-11-12T10:00:00.000Z'; // a Thursday, 10:00 UTC; the fixture branch is UTC, the schedule runs 09:00 to 17:00
const owner: Caller = { staff_ref: id(), role: 'owner', post_scope: 'all' };
// The routes call pool.connect() and wrap the read in begin/commit. The test already holds one transaction, so those statements are skipped.
const pool = { connect: async () => ({ query: (s: string, p?: unknown[]) => (/^(begin|commit|rollback)/.test(s) ? Promise.resolve({ rows: [] }) : db.query(s, p)), release() {} }) };
const deps: Deps = { pool: pool as any, now: () => new Date(AS_OF) };

let seq = 0;
async function world(withEarlyWindow = true) {
  const actor = id(), org = id(), region = id(), branch = id(), post = id(), post2 = id(), sched = id(), role = id(), mobileRole = id();
  const code = org.slice(0, 8);
  await db.query(`insert into org (org_id, org_code, name, default_time_zone, created_at, created_by, state) values ($1,$2,'fx','UTC','2026-01-01T00:00:00Z',$3,6501)`, [org, code, actor]);
  await db.query(`insert into region (region_id, org_ref, region_key, name, created_at, created_by, state) values ($1,$2,$3,'fx',now(),$4,4601)`, [region, org, code, actor]);
  await db.query(`insert into branch (branch_id, org_ref, branch_code, name, region_ref, time_zone, created_at, created_by, state) values ($1,$2,$3,'fx',$4,'UTC',now(),$5,6001)`, [branch, org, code, region, actor]);
  for (const p of [post, post2]) await db.query(`insert into post (post_id, branch_ref, name, lat_e6, lng_e6, geo_radius_m, created_at, created_by, state) values ($1,$2,$4,12000000,77000000,300,now(),$3,6101)`, [p, branch, actor, p]);
  await db.query(`insert into schedule (schedule_id, org_ref, name, days, start_time, end_time, crosses_midnight, late_threshold_min, created_at, created_by, state) values ($1,$2,'day','{1,2,3,4,5,6,7}','09:00','17:00',false,100,now(),$3,6201)`, [sched, org, actor]);
  await db.query(`insert into role (role_id, role_key, name, role_type, permission_keys, version, created_at, created_by, state) values ($1,$2,'guard',1,'{E06}',1,now(),$3,1202),($4,$5,'patrol',2,'{E06}',1,now(),$3,1202)`, [role, 'g' + code, actor, mobileRole, 'm' + code]);
  if (withEarlyWindow) await db.query(`insert into setting (setting_id, org_ref, scope_kind, key, value, unit, provenance, effective_from, created_at, created_by, state) values ($1,$2,1,'early_window_min','180','min',1,'2026-01-01T00:00:00Z',now(),$3,6301)`, [id(), org, actor]); // 6301 on purpose: readers pick by dates, not state (rule 11 item 9). 180 is test input
  return { actor, org, region, branch, post, post2, sched, role, mobileRole };
}
type W = Awaited<ReturnType<typeof world>>;

async function staff(w: W, assigned = true, postRef = w.post): Promise<string> {
  const s = id(); const c = s.slice(0, 8);
  await db.query(`insert into staff (staff_id, employee_code, legal_name, display_name, phone, is_supervisor, onboarding_progress, created_at, created_by, state) values ($1,$2,'fx',$2,$2,false,0,now(),$3,1104)`, [s, c, w.actor]);
  if (assigned) await db.query(`insert into assignment (assignment_id, staff_ref, post_ref, schedule_ref, role_ref, valid_from, assigned_by, source, created_at, created_by, state) values ($1,$2,$3,$4,$5,'2026-11-01',$6,1,now(),$6,1802)`, [id(), s, postRef, w.sched, w.role, w.actor]);
  return s;
}
async function event(w: W, s: string, direction: number, at: string, o: { geo_inside?: boolean; lat?: number | null; state?: number; post?: string; role?: string; role_type?: number; sched?: string } = {}): Promise<string> {
  const e = id(); const lat = o.lat === undefined ? 12000000 : o.lat;
  await db.query(`insert into attendance_event (event_id, schema_version, origin, staff_ref, created_by, device_ref, device_seq, direction, occurred_at, branch_ref, post_ref, method, offline, received_at, effective_at,
      role_ref, role_type, payload_hash, geo_inside, lat_e6, lng_e6, accuracy_m, state, schedule_ref) values ($1,1,1,$2,$2,$3,$4,$5,$6,$7,$8,1,false,$6,$6,$9,$10,'\\x00',$11,$12,$13,15,$14,$15)`,
    [e, s, id(), ++seq, direction, at, w.branch, o.post ?? w.post, o.role ?? w.role, o.role_type ?? 1, o.geo_inside ?? true, lat, lat === null ? null : 77000000, o.state ?? 2004, o.sched ?? null]);
  return e;
}
async function onDuty(w: W, s: string, inAt = '2026-11-12T09:00:00Z', post = w.post, role = w.role, workDate = '2026-11-12'): Promise<string> {
  const e = await event(w, s, 1, inAt, { post, role, role_type: role === w.role ? 1 : 2 });
  // settings_bound: test input; C07 writes the real setting ids
  await db.query(`insert into work_interval (interval_id, staff_ref, in_event_ref, start_at, branch_ref, post_ref, schedule_ref, work_date, derivation_version, settings_bound, created_at, created_by, state) values ($1,$2,$3,$4,$5,$6,$7,$9::date,1,'{}'::jsonb,now(),$8,2101)`,
    [id(), s, e, inAt, w.branch, post, w.sched, w.actor, workDate]);
  return e;
}
async function asReader() { await db.query('set local role fo_commandcenter'); }
const tiles = async (q: Record<string, string> = {}) => { const r: any = await getOverview(deps, owner, q); expect(r.status).toBe(200); return Object.fromEntries(r.body.tiles.map((t: any) => [t.id, t])); };

describe('overview against the C01 schema', () => {
  it('shows each presence state once, excludes break from shortage, and reads as SELECT-only', async () => {
    const w = await world();
    const a = await staff(w); await onDuty(w, a);                                       // on duty
    const b = await staff(w); await onDuty(w, b); await event(w, b, 3, '2026-11-12T09:30:00Z'); // on break
    const c = await staff(w); await onDuty(w, c); await event(w, c, 1, '2026-11-12T09:40:00Z', { geo_inside: false }); // out of location (latest punch)
    await staff(w);                                                                     // rostered, shift started, no check-in: yet to login
    const e = await staff(w); await event(w, e, 1, '2026-11-12T09:05:00Z'); await event(w, e, 2, '2026-11-12T09:50:00Z'); // came and went: not yet-to-login
    const f = await staff(w);                                                           // on approved full-day leave: not expected
    const pol = id();
    await db.query(`insert into leave_policy (policy_id, org_ref, leave_type, name, provenance, valid_from, created_at, created_by, state) values ($1,$2,1,'Casual',1,'2026-01-01',now(),$3,2702)`, [pol, w.org, w.actor]);
    await db.query(`insert into leave_request (leave_request_id, staff_ref, leave_type, policy_ref, from_date, to_date, half_day, request_key, created_at, created_by, state) values ($1,$2,1,$3,'2026-11-12','2026-11-12',false,$4,now(),$2,2803)`, [id(), f, pol, id()]);
    await db.query(`insert into demand (demand_id, post_ref, schedule_ref, role_ref, required, valid_from, set_by, created_at, created_by, state) values ($1,$2,$3,$4,5,'2026-11-01T00:00:00Z',$5,now(),$5,1902)`, [id(), w.post, w.sched, w.role, w.actor]);
    await asReader();
    const t = await tiles();
    expect(t.total.value).toBe(6);                 // a b c d e f
    expect(t.on_duty.value).toBe(1); expect(t.on_break.value).toBe(1); expect(t.out_of_location.value).toBe(1);
    expect(t.on_duty.value + t.on_break.value + t.out_of_location.value).toBe(3); // partition of C08's three live staff
    expect(t.on_duty_offline).toMatchObject({ value: null, status: 'setting_missing' }); // world() seeds no offline_after_s
    expect(t.yet_to_login.value).toBe(1);          // d only
    expect(t.todays_shift.value).toBe(5);          // a b c d e (f is on leave)
    expect(t.shortage).toMatchObject({ value: 3, status: 'attention' }); // 5 required, a and c on duty, b on break
    expect(t.ot.value).toBe(0);
  });

  it('a break end puts the staff back on duty', async () => {
    const w = await world(); const a = await staff(w); await onDuty(w, a);
    await event(w, a, 3, '2026-11-12T09:30:00Z'); await event(w, a, 4, '2026-11-12T09:45:00Z');
    await asReader(); const t = await tiles();
    expect(t.on_break.value).toBe(0); expect(t.on_duty.value).toBe(1);
  });

  it('a pending (2003) break_start already counts as on break (the C08 rule)', async () => {
    const w = await world(); const a = await staff(w); await onDuty(w, a);
    await event(w, a, 3, '2026-11-12T09:30:00Z', { state: 2003 });
    await asReader(); const t = await tiles();
    expect(t.on_break.value).toBe(1); expect(t.on_duty.value).toBe(0);
  });

  it('an interval left open from an older work date is not on duty and not in total', async () => {
    const w = await world(); const s = await staff(w, false);
    await onDuty(w, s, '2026-11-10T09:00:00Z', w.post, w.role, '2026-11-10'); // nobody closed it; the day schedule does not cross midnight
    await asReader(); const t = await tiles();
    expect(t.on_duty.value).toBe(0); expect(t.total).toMatchObject({ value: null, status: 'no_data' });
  });

  it('a plan change dated next week: the 1903 row in force today still drives shortage', async () => {
    const w = await world(); const a = await staff(w); await onDuty(w, a);
    const old = id();
    await db.query(`insert into demand (demand_id, post_ref, schedule_ref, role_ref, required, valid_from, valid_to, set_by, created_at, created_by, state) values ($1,$2,$3,$4,5,'2026-11-01T00:00:00Z','2026-11-16T00:00:00Z',$5,now(),$5,1903)`, [old, w.post, w.sched, w.role, w.actor]);
    await db.query(`insert into demand (demand_id, post_ref, schedule_ref, role_ref, required, valid_from, supersedes_demand_ref, set_by, created_at, created_by, state) values ($1,$2,$3,$4,6,'2026-11-16T00:00:00Z',$6,$5,now(),$5,1902)`, [id(), w.post, w.sched, w.role, w.actor, old]);
    await asReader(); expect((await tiles()).shortage).toMatchObject({ value: 4, status: 'attention' }); // 5 in force today, a on duty
  });

  it('shortage is no_data with no demand, and a mobile role has no shortage', async () => {
    const w = await world(); const a = await staff(w); await onDuty(w, a);
    await asReader(); expect((await tiles()).shortage).toMatchObject({ value: null, status: 'no_data' });
    await db.query('reset role');
    await db.query(`insert into demand (demand_id, post_ref, schedule_ref, role_ref, required, valid_from, set_by, created_at, created_by, state) values ($1,$2,$3,$4,7,'2026-11-01T00:00:00Z',$5,now(),$5,1902)`, [id(), w.post, w.sched, w.mobileRole, w.actor]);
    await asReader(); expect((await tiles()).shortage.status).toBe('no_data');
  });

  it('yet to login is setting_missing when early_window_min is unset', async () => {
    const w = await world(false); await staff(w);
    await asReader(); const t = await tiles({ post_ref: w.post });
    expect(t.yet_to_login).toMatchObject({ value: null, status: 'setting_missing' });
  });

  it('filters by branch and by post, and a post outside the caller scope is 404', async () => {
    const w = await world(); const a = await staff(w); await onDuty(w, a);
    const b = await staff(w, true, w.post2); await onDuty(w, b, '2026-11-12T09:00:00Z', w.post2);
    await asReader();
    expect((await tiles()).on_duty.value).toBe(2);
    expect((await tiles({ post_ref: w.post })).on_duty.value).toBe(1);
    expect((await tiles({ branch_ref: w.branch })).on_duty.value).toBe(2);
    expect((await tiles({ region_ref: w.region })).on_duty.value).toBe(2);
    const sup: Caller = { staff_ref: id(), role: 'supervisor', post_scope: [w.post] };
    const own: any = await getOverview(deps, sup, {}); expect(own.body.tiles.find((x: any) => x.id === 'on_duty').value).toBe(1); expect(own.body.scope.limited_by_caller).toBe(true);
    expect(((await getOverview(deps, sup, { post_ref: w.post2 })) as any).status).toBe(404);
    expect(((await getOverview(deps, owner, { post_ref: id() })) as any).status).toBe(404);
  });

  it('an overnight shift still counts after midnight', async () => {
    const w = await world(); const night = id();
    await db.query(`insert into schedule (schedule_id, org_ref, name, days, start_time, end_time, crosses_midnight, late_threshold_min, created_at, created_by, state) values ($1,$2,'night','{1,2,3,4,5,6,7}','22:00','06:00',true,100,now(),$3,6201)`, [night, w.org, w.actor]);
    const s = await staff(w, false);
    await db.query(`insert into assignment (assignment_id, staff_ref, post_ref, schedule_ref, role_ref, valid_from, assigned_by, source, created_at, created_by, state) values ($1,$2,$3,$4,$5,'2026-11-01',$6,1,now(),$6,1802)`, [id(), s, w.post, night, w.role, w.actor]);
    const asOf = '2026-11-13T02:00:00Z';
    await asReader();
    const r: any = await getOverview({ ...deps, now: () => new Date(asOf) }, owner, {});
    const t = Object.fromEntries(r.body.tiles.map((x: any) => [x.id, x]));
    expect(t.todays_shift.value).toBe(1); expect(t.yet_to_login.value).toBe(1);
  });

  it('OT counts overtime_record staff for the local date through interval_refs, inside scope only', async () => {
    const w = await world(); const a = await staff(w); const e = await onDuty(w, a);
    const iv = (await db.query(`select interval_id from work_interval where in_event_ref = $1`, [e])).rows[0].interval_id;
    await db.query(`insert into overtime_record (ot_id, staff_ref, work_date, ot_model, flag_kind, version, interval_refs, worked_minutes, settings_bound, created_at, created_by, state) values ($1,$2,'2026-11-12',1,1,1,$3,60,'{}',now(),$2,3001)`, [id(), a, [iv]]);
    await asReader();
    expect((await tiles()).ot.value).toBe(1); expect((await tiles({ post_ref: w.post2 })).ot.value).toBe(0);
  });
});

describe('live board and activity against the C01 schema', () => {
  it('returns the last punch with coordinates and counts by state', async () => {
    const w = await world(); const a = await staff(w); await onDuty(w, a);
    const b = await staff(w); await onDuty(w, b); await event(w, b, 3, '2026-11-12T09:30:00Z', { lat: null });
    await asReader();
    const r: any = await getLive(deps, owner, {});
    expect(r.status).toBe(200); expect(r.body.kind).toBe('trail');
    expect(r.body.points.length).toBe(1); expect(r.body.points[0]).toMatchObject({ staff_ref: a, state_code: 7101, lat_e6: 12000000, age_s: 3600 });
    expect(r.body.without_location).toEqual([{ staff_ref: b, post_ref: w.post, state_code: 7104, location_lost: false, check_in_undecided: false }]);
    expect(r.body.counts).toEqual({ '7101': 1, '7102': 0, '7103': 0, '7104': 1 });
  });

  it('silent stop (track B3): on duty, not on break and no point for location_stale_after_min is location_lost, with the age of the last point; a recent point, a break, or no trail expected is not', async () => {
    const w = await world();
    const set = (key: string, value: string, unit: string) => db.query(`insert into setting (setting_id, org_ref, scope_kind, key, value, unit, provenance, effective_from, created_at, created_by, state) values ($1,$2,1,$3,$4,$5,1,'2026-01-01T00:00:00Z',now(),$6,6302)`, [id(), w.org, key, value, unit, w.actor]);
    await set('location_stale_after_min', '10', 'min'); await set('retention_location_trail_days', '90', 'day');
    const mk = async (lastPoint: string | null, o: { consent?: boolean; onBreak?: boolean } = {}) => {
      const s = await staff(w), e = await onDuty(w, s), d = id();
      await db.query(`insert into device (device_id, staff_ref, platform, app_version, created_at, created_by, state) values ($1,$2,1,'1',now(),$2,4102)`, [d, s]);
      if (o.consent !== false) await db.query(`insert into consent_record (consent_id, staff_ref, purpose, notice_ref, language, decision, decided_at, request_id, state, created_at, created_by) values ($1,$2,4,$3,'en',1,now(),$4,2302,now(),$2)`, [id(), s, id(), id()]);
      if (lastPoint) await db.query(`insert into location_point (point_id, staff_ref, device_ref, shift_event_ref, post_ref, branch_ref, work_date, recorded_at, effective_at, received_at, lat_e6, lng_e6, accuracy_m, mock_location, source)
        values ($1,$2,$3,$4,$5,$6,'2026-11-12',$7,$7,$7,12000000,77000000,10,false,1)`, [id(), s, d, e, w.post, w.branch, lastPoint]);
      if (o.onBreak) await event(w, s, 3, '2026-11-12T09:50:00Z');
      return s;
    };
    const fresh = await mk('2026-11-12T09:55:00Z');           // 5 minutes ago
    const stale = await mk('2026-11-12T09:30:00Z');           // 30 minutes ago
    const never = await mk(null);                              // on duty since 09:00, not one point
    const onBreak = await mk('2026-11-12T09:30:00Z', { onBreak: true });
    const noTrail = await mk(null, { consent: false });        // no consent: nothing is expected, so nothing is lost
    await asReader();
    const r: any = JSON.parse(JSON.stringify(await getLive(deps, owner, {})));   // as the wire sends it
    const at = (s: string) => r.body.points.find((p: any) => p.staff_ref === s) ?? r.body.without_location.find((p: any) => p.staff_ref === s);
    expect(at(fresh)).toMatchObject({ location_lost: false, position_at: '2026-11-12T09:55:00.000Z', source: 'trail' });
    expect(at(stale)).toMatchObject({ location_lost: true, position_at: '2026-11-12T09:30:00.000Z', age_s: 1800, source: 'trail' });
    expect(at(never)).toMatchObject({ location_lost: true });
    expect(at(onBreak)).toMatchObject({ location_lost: false, state_code: 7104 });
    expect(at(noTrail)).toMatchObject({ location_lost: false });
  });

  it('undecided check-ins (track round): a received or held check-in is on the board and the map, counted on duty and flagged; declined or checked out is not', async () => {
    const w = await world();
    const set = (key: string, value: string, unit: string) => db.query(`insert into setting (setting_id, org_ref, scope_kind, key, value, unit, provenance, effective_from, created_at, created_by, state) values ($1,$2,1,$3,$4,$5,1,'2026-01-01T00:00:00Z',now(),$6,6302)`, [id(), w.org, key, value, unit, w.actor]);
    await set('location_stale_after_min', '10', 'min'); await set('retention_location_trail_days', '90', 'day');
    const mk = async (state: number, o: { point?: string; far?: boolean; out?: boolean; held_break?: boolean } = {}) => {
      const s = await staff(w), e = await event(w, s, 1, '2026-11-12T09:00:00Z', { state, geo_inside: undefined, sched: w.sched }), d = id();
      await db.query(`insert into device (device_id, staff_ref, platform, app_version, created_at, created_by, state) values ($1,$2,1,'1',now(),$2,4102)`, [d, s]);
      await db.query(`insert into consent_record (consent_id, staff_ref, purpose, notice_ref, language, decision, decided_at, request_id, state, created_at, created_by) values ($1,$2,4,$3,'en',1,now(),$4,2302,now(),$2)`, [id(), s, id(), id()]);
      if (o.point) await db.query(`insert into location_point (point_id, staff_ref, device_ref, shift_event_ref, post_ref, branch_ref, work_date, recorded_at, effective_at, received_at, lat_e6, lng_e6, accuracy_m, mock_location, source, inside_fence)
        values ($1,$2,$3,$4,$5,$6,'2026-11-12',$7,$7,$7,$8,77000000,10,false,1,$9)`, [id(), s, d, e, w.post, w.branch, o.point, o.far ? 12020000 : 12000000, !o.far]);
      if (o.held_break) await event(w, s, 3, '2026-11-12T09:50:00Z', { state: 2003, sched: w.sched });
      if (o.out) await event(w, s, 2, '2026-11-12T09:40:00Z', { state: 2003 });
      return s;
    };
    const held = await mk(2003, { point: '2026-11-12T09:58:00Z', far: true });      // held, outside the fence
    const received = await mk(2002);                                                 // received, no point yet, on duty for an hour
    const heldIn = await mk(2003, { point: '2026-11-12T09:58:00Z' });               // held, inside
    const declined = await mk(2005, { point: '2026-11-12T09:58:00Z' });             // rejected: gone at once
    const gone = await mk(2003, { out: true });                                      // checked out (held): not on duty
    const onBreak = await mk(2003, { held_break: true });
    const decided = await mk(2004); await db.query(`insert into work_interval (interval_id, staff_ref, in_event_ref, start_at, branch_ref, post_ref, schedule_ref, work_date, derivation_version, settings_bound, created_at, created_by, state) select $1,$2,event_id,effective_at,branch_ref,post_ref,schedule_ref,'2026-11-12',1,'{}'::jsonb,now(),$2,2101 from attendance_event where staff_ref = $2 and direction = 1`, [id(), decided]);
    await asReader();
    const r: any = JSON.parse(JSON.stringify(await getLive(deps, owner, {})));
    const at = (x: string) => r.body.points.find((p: any) => p.staff_ref === x) ?? r.body.without_location.find((p: any) => p.staff_ref === x);
    expect(at(held)).toMatchObject({ check_in_undecided: true, state_code: 7103, source: 'trail', location_lost: false });
    expect(at(heldIn)).toMatchObject({ check_in_undecided: true, state_code: 7101, source: 'trail' });
    expect(at(received)).toMatchObject({ check_in_undecided: true, state_code: 7101, location_lost: true });   // no point for an hour
    expect(r.body.without_location.some((p: any) => p.staff_ref === received)).toBe(true);
    expect(at(onBreak)).toMatchObject({ check_in_undecided: true, state_code: 7104 });
    expect(at(declined)).toBeUndefined(); expect(at(gone)).toBeUndefined();
    expect(at(decided)).toMatchObject({ check_in_undecided: false });
    expect(r.body.counts).toEqual({ '7101': 3, '7102': 0, '7103': 1, '7104': 1 });
    const t = await tiles(); expect(t.on_duty.value).toBe(3); expect(t.out_of_location.value).toBe(1);
    // coverage: counted as on duty and shown as undecided
    const cov: any = await getCoverage(db as never, { post_ref: w.post, schedule_ref: w.sched, work_date: '2026-11-12', as_of: AS_OF });
    expect(cov).toMatchObject({ onduty: 4, undecided: 3, on_break: 1 });
  });

  it('activity is newest first, cut to scope, and `after` returns only newer rows', async () => {
    const w = await world(); const a = await staff(w);
    const log = (post: string | null) => db.query(`insert into event_log (at, kind, entity_type, entity_id, staff_ref, branch_ref, post_ref, actor_id, payload) values ($1,'attendance.accepted',20,$2,$3,$4,$5,$6,'{}')`, [AS_OF, id(), a, w.branch, post, w.actor]);
    await log(w.post); await log(w.post2); await log(null);
    await asReader();
    // cut to this world's branch: other test files commit event_log rows to the same database (C09 feed test)
    const all: any = await getActivity(deps, owner, { branch_ref: w.branch }); expect(all.body.items.length).toBe(3);
    expect(all.body.items.map((x: any) => x.event_seq)).toEqual([...all.body.items.map((x: any) => x.event_seq)].sort((p: number, q: number) => q - p));
    expect(all.body.items[0].display_name).toBeTruthy();
    expect(all.body.items.every((x: any) => x.word === 'Punch counted')).toBe(true); // C02 eventWord: payload '{}' has no direction
    const one: any = await getActivity(deps, owner, { post_ref: w.post }); expect(one.body.items.length).toBe(2); // the post's row and the branch-level row
    const newer: any = await getActivity(deps, owner, { branch_ref: w.branch, after: String(all.body.items[1].event_seq) }); expect(newer.body.items.length).toBe(1);
    expect(newer.body.cursor).toBe(all.body.cursor);
    const hubRows = await loadActivityAfter(db, all.body.items[2].event_seq, 10); expect(hubRows.map(x => x.event_seq)).toEqual([all.body.items[1].event_seq, all.body.items[0].event_seq]);
    expect(await maxEventSeq(db)).toBe(all.body.cursor);
  });

  it('on duty offline (rule 12 item 41): C02 touchDevice writes last_seen_at as fo_attendance; offline_after_s decides', async () => {
    const w = await world();
    await db.query(`insert into setting (setting_id, org_ref, scope_kind, key, value, unit, provenance, effective_from, created_at, created_by, state) values ($1,$2,1,'offline_after_s','600','s',1,'2026-01-01T00:00:00Z',now(),$3,6302)`, [id(), w.org, w.actor]); // 600: the seeded owner default
    const dev = async (s: string) => { const d = id(); await db.query(`insert into device (device_id, staff_ref, platform, app_version, created_at, created_by, state) values ($1,$2,1,'1.0',now(),$2,4102)`, [d, s]); return d; };
    const fresh = await staff(w); await onDuty(w, fresh); const df = await dev(fresh);
    const stale = await staff(w); await onDuty(w, stale); const ds = await dev(stale);
    const never = await staff(w); await onDuty(w, never); await dev(never);
    await db.query('set local role fo_attendance');
    expect(await touchDevice(db, df, '2026-11-12T09:58:00Z')).toBe(true);
    expect(await touchDevice(db, ds, '2026-11-12T09:40:00Z')).toBe(true);
    expect(await touchDevice(db, ds, '2026-11-12T09:30:00Z')).toBe(false);   // never moves back
    expect(await touchDevice(db, id(), '2026-11-12T09:58:00Z')).toBe(false); // unknown device: no-op
    await db.query('reset role'); await asReader();
    const t = await tiles();
    expect(t.on_duty_offline).toMatchObject({ value: 2, status: 'attention' }); expect(t.on_duty.value).toBe(1);
    const live: any = await getLive(deps, owner, {});
    expect(live.body.counts).toEqual({ '7101': 1, '7102': 2, '7103': 0, '7104': 0 });
  });

  it('staff presence (K10) and staff day (K09) against the schema', async () => {
    const w = await world();
    const live = await staff(w); await onDuty(w, live);
    const late = await staff(w);
    const gone = await staff(w); const i = await event(w, gone, 1, '2026-11-12T09:05:00Z'); const o = await event(w, gone, 2, '2026-11-12T09:50:00Z');
    await db.query(`insert into work_interval (interval_id, staff_ref, in_event_ref, out_event_ref, start_at, end_at, worked_minutes, branch_ref, post_ref, schedule_ref, work_date, derivation_version, settings_bound, created_at, created_by, state)
      values ($1,$2,$3,$4,'2026-11-12T09:05:00Z','2026-11-12T09:50:00Z',45,$5,$6,$7,'2026-11-12',1,'{}'::jsonb,now(),$8,2102)`, [id(), gone, i, o, w.branch, w.post, w.sched, w.actor]);
    const free = await staff(w, false);
    const out = await staff(w); await db.query(`update staff set state = 1106 where staff_id = $1`, [out]);
    await asReader();
    const r: any = await getStaffPresence(deps, owner, { staff_refs: [live, late, gone, free, out].join(',') });
    expect(r.status).toBe(200);
    expect(Object.fromEntries(r.body.items.map((x: any) => [x.staff_ref, x.presence_code])))
      .toEqual({ [live]: 7101, [late]: 7105, [gone]: 7107, [free]: 7106, [out]: 7106 });
    const day: any = await getStaffDay(deps, owner, { staff_ref: gone, work_date: '2026-11-12' });
    expect(day.body).toMatchObject({ login_at: '2026-11-12T09:05:00.000Z', logout_at: '2026-11-12T09:50:00.000Z', duration_min: 45, on_shift: false });
    const now: any = await getStaffDay(deps, owner, { staff_ref: live, work_date: '2026-11-12' });
    expect(now.body).toMatchObject({ login_at: '2026-11-12T09:00:00.000Z', logout_at: null, duration_min: 60, on_shift: true });
  });

  it('fo_commandcenter cannot write (the module is read only)', async () => {
    await asReader();
    await db.query('savepoint w');
    await expect(db.query(`insert into event_log (at, kind, entity_type, entity_id, actor_id, payload) values (now(),'a.b',20,$1,$1,'{}')`, [id()])).rejects.toMatchObject({ code: '42501' });
  });
});
