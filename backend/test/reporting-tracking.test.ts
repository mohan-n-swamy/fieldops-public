// Track round B5: which report kinds already deliver, and the new ones (movement_summary 14, exceptions_summary 15, coverage_by_post 16) on one day of data, as fo_reporting.
import { trailSettings } from '../src/wiring/settings';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import { connect, fixtures, type Fx } from './helpers';
import { DATE, punch, seedDay, testDeps } from './dayledger-helpers';
import { recomputeDay } from '../src/modules/dayledger';
import { runReport, type Deps } from '../src/modules/reporting';
import { syncExits } from '../src/modules/attendance';
import { autoClear, raise } from '../src/modules/dayledger';
import * as S from '../src/shared/state-codes';

let db: Client; let f: Fx;
const files = new Map<string, Buffer>();
const deps = (): Deps => ({ now: () => new Date(`${DATE}T18:00:00Z`), newId: () => randomUUID(), ledger: testDeps(f), trailSettings, blobs: { put: async (id, bytes) => { files.set(id, bytes); return `test-store/${id}`; } } });
const who = () => ({ actor_id: f.actor, actor_role: 'ops_head' as const, via: 'REP-01' });
const at = (hm: string) => `${DATE}T${hm}:00Z`;
let device = '';

beforeEach(async () => {
  files.clear();
  db = await connect(); await db.query('begin'); f = await fixtures(db); await seedDay(db, f);
  device = randomUUID();
  await db.query(`insert into device (device_id, staff_ref, platform, app_version, created_at, created_by, state) values ($1,$2,1,'1',now(),$2,4102)`, [device, f.staff]);
  for (const [key, v, u] of [['retention_location_trail_days', '90', 'day'], ['location_stale_after_min', '10', 'min'], ['location_out_of_post_points', '3', 'count'], ['geo_tolerance_m', '0', 'm']] as const)
    await db.query(`insert into setting (setting_id, org_ref, scope_kind, key, value, unit, provenance, effective_from, created_at, created_by, state) values ($1,$2,1,$3,$4,$5,1,'2000-01-01T00:00:00Z',now(),$6,6301)`, [randomUUID(), f.org, key, v, u, f.actor]);
  const inn = await punch(db, f, 1, at('09:00'));
  await punch(db, f, 3, at('12:00')); await punch(db, f, 4, at('12:30'));
  // the check-out was held for a person and approved: the state is accepted again, check_result 2 stays on the row
  await db.query(`insert into attendance_event (event_id, schema_version, origin, staff_ref, created_by, device_ref, device_seq, direction, occurred_at, schedule_ref, branch_ref, post_ref, method, offline, received_at, effective_at, role_ref, role_type, payload_hash, geo_trust, check_result, check_reasons, settings_bound, state)
    values ($1,1,1,$2,$2,$3,99,2,$4,$5,$6,$7,1,false,$4,$4,$8,1,'\\x00',1,2,'{}','{}'::jsonb,2004)`, [randomUUID(), f.staff, f.actor, at('17:00'), f.schedule, f.branch, f.post, f.role]);
  // points every 2 minutes, 09:00 to 09:58 at the post, then 10:00 to 10:20 about 900 m out, then back until 11:00
  for (let m = 0; m <= 120; m += 2) {
    const t = new Date(Date.parse(at('09:00')) + m * 60_000).toISOString(), out = m >= 60 && m < 82;
    await db.query(`insert into location_point (point_id, staff_ref, device_ref, shift_event_ref, post_ref, branch_ref, work_date, recorded_at, effective_at, received_at, lat_e6, lng_e6, accuracy_m, mock_location, source, inside_fence)
      values ($1,$2,$3,$4,$5,$6,$7::date,$8,$8,$8,$9,$10,10,false,1,$11)`, [randomUUID(), f.staff, device, inn, f.post, f.branch, DATE, t, out ? 12_008_100 : 12_000_000, 77_000_000, !out]);
  }
  const ex = (kind: number, state: number, raised: string, resolved: string | null, res: number | null) => db.query(
    `insert into exception_item (exception_id, kind, severity, staff_ref, branch_ref, post_ref, source_ref, raised_at, resolution, resolved_at, resolved_by, idempotency_key, created_at, created_by, state)
     values ($1,$2,2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$7,$3,$12)`, [randomUUID(), kind, f.staff, f.branch, f.post, inn, raised, res, resolved, resolved ? f.actor : null, 'k' + randomUUID(), state]);
  await ex(1, 4204, at('09:01'), at('09:21'), 1);             // a failed check approved after 20 minutes
  await ex(1, 4201, at('09:05'), null, null);                 // one still open
  await db.query(`insert into demand (demand_id, post_ref, schedule_ref, role_ref, required, valid_from, set_by, created_at, created_by, state) values ($1,$2,$3,$4,2,'2026-01-01T00:00:00Z',$5,now(),$5,1902)`, [randomUUID(), f.post, f.schedule, f.role, f.actor]);
  // the exit (10:00 to 10:22) is raised and closed by the real path from the points above: the item carries the points' own times
  await syncExits(db as never, { shifts: [inn], now: at('18:00'), raise: true, settingsOf: async () => ({ out_points: 3, geo_tolerance_m: 0, stale_after_min: 10 }),
    close: (tx, id, when) => autoClear(tx as never, { ...testDeps(f), now: () => new Date(when) }, id, 'test'),
    open: (tx, a) => raise(tx as never, testDeps(f), { ...a, schedule_ref: null }) });
  await db.query('set local role fo_dayledger');
  await recomputeDay(db, testDeps(f), { staff_ref: f.staff, branch_ref: f.branch, date: DATE, who: { ...who(), actor_role: 'supervisor' }, reason: { code: S.AUDIT_REASON.system_rule } });
  await db.query('reset role');
  await db.query('set local role fo_reporting');
});
afterEach(async () => { await db.query('rollback'); await db.end(); });

async function csv(kind: number, scope_kind: number = S.REPORT_SCOPE.branch, scope_ref: string | null = f.branch): Promise<string[][]> {
  const r = await runReport(db, deps(), { kind, scope_kind, scope_ref, from: DATE, to: DATE, who: who() });
  if (!r.ok) throw new Error(`${kind}: ${r.code}`);
  const text = files.get(r.run.output_media_ref!)!.toString('utf8');
  if (process.env.SHOW_REPORTS) console.log(`kind ${kind}\n${text}`);
  return text.trim().split('\r\n').map((l) => l.split(','));
}

describe('report kinds on one day of data', () => {
  it('daily attendance is attendance_detail (8): in, out, hours, late, early, breaks, held and corrected punches', async () => {
    const [head, row] = await csv(S.REPORT_KIND.attendance_detail);
    expect(head).toEqual(['branch', 'employee_code', 'name', 'work_date', 'mark', 'first_in', 'last_out', 'worked_minutes', 'late_minutes', 'early_leave_minutes', 'breaks', 'break_minutes', 'held_punches', 'corrected_punches']);
    const r = Object.fromEntries(head!.map((h, i) => [h, row![i]]));
    expect(r).toMatchObject({ work_date: DATE, mark: 'P', first_in: at('09:00').replace('Z', '.000Z'), breaks: '1', break_minutes: '30', held_punches: '1', corrected_punches: '0' });
  });

  it('movement_summary (14): one row per person and day, one per exit; the numbers are the movement summary', async () => {
    const [head, ...rows] = await csv(S.REPORT_KIND.movement_summary);
    expect(head).toContain('minutes_no_location');
    const o = rows.map((r) => Object.fromEntries(head!.map((h, i) => [h, r[i]])));
    expect(o).toHaveLength(2);
    expect(o[0]).toMatchObject({ row: 'day', work_date: DATE, points: '61', exits: '1', minutes_outside: '22' });
    expect(Number(o[0]!.distance_m)).toBeGreaterThan(1790);   // out 900 m and back 900 m (jitter hops are ignored)
    expect(o[1]).toMatchObject({ row: 'exit', left_at: new Date(Date.parse(at('10:00'))).toISOString(), returned_at: new Date(Date.parse(at('10:22'))).toISOString(), exit_points: '11' });
    // a post scope, and the same day for a post that is not his: nothing
    expect((await csv(S.REPORT_KIND.movement_summary, S.REPORT_SCOPE.post, f.post)).length).toBe(3);
    expect((await csv(S.REPORT_KIND.movement_summary, S.REPORT_SCOPE.post, randomUUID())).length).toBe(1);
  });

  it('movement_summary (14) reads its settings the way the movement screen (E130) does: a branch-level row for the same key does not change the report', async () => {
    await db.query('reset role');   // test input is written as the table owner
    await db.query(`insert into setting (setting_id, org_ref, scope_kind, branch_ref, key, value, unit, provenance, effective_from, created_at, created_by, state) values ($1,$2,$3,$4,'location_out_of_post_points','50','count',1,'2000-01-01T00:00:00Z',now(),$5,6301)`,
      [randomUUID(), f.org, S.SETTING_SCOPE.branch, f.branch, f.actor]);
    await db.query('set local role fo_reporting');
    const [head, ...rows] = await csv(S.REPORT_KIND.movement_summary);
    expect(Object.fromEntries(head!.map((h, i) => [h, rows[0]![i]]))).toMatchObject({ row: 'day', exits: '1', minutes_outside: '22' });   // the screen reads the org's N of 3
  });

  it('movement_summary (14) at branch scope leaves out the same person\'s shift at another branch that day', async () => {
    const b2 = randomUUID(), p2 = randomUUID(), ev = randomUUID();
    await db.query('reset role');   // test input is written as the table owner
    await db.query(`insert into branch (branch_id, org_ref, branch_code, name, time_zone, created_at, created_by, state) values ($1,$2,'b2x','other','UTC',now(),$3,6001)`, [b2, f.org, f.actor]);
    await db.query(`insert into post (post_id, branch_ref, name, lat_e6, lng_e6, geo_radius_m, created_at, created_by, state) values ($1,$2,'other',12000000,77000000,300,now(),$3,6101)`, [p2, b2, f.actor]);
    await db.query(`insert into attendance_event (event_id, schema_version, origin, staff_ref, created_by, device_ref, device_seq, direction, occurred_at, branch_ref, post_ref, method, offline, received_at, effective_at, role_ref, role_type, payload_hash, state)
      values ($1,1,1,$2,$2,$3,98,1,$4,$5,$6,1,false,$4,$4,$7,1,'\\x00',2004)`, [ev, f.staff, device, at('20:00'), b2, p2, f.role]);
    await db.query(`insert into location_point (point_id, staff_ref, device_ref, shift_event_ref, post_ref, branch_ref, work_date, recorded_at, effective_at, received_at, lat_e6, lng_e6, accuracy_m, mock_location, source, inside_fence)
      values ($1,$2,$3,$4,$5,$6,$7::date,$8,$8,$8,12000000,77000000,10,false,1,true)`, [randomUUID(), f.staff, device, ev, p2, b2, DATE, at('20:02')]);
    await db.query('set local role fo_reporting');
    const day = (await csv(S.REPORT_KIND.movement_summary)).find((r) => r.includes('day'));
    expect(day![7]).toBe('61');   // points: his own branch only
  });

  it('exceptions_summary (15): counts by day, kind, post and person with the outcome and the minutes it took', async () => {
    const [head, ...rows] = await csv(S.REPORT_KIND.exceptions_summary);
    const o = rows.map((r) => Object.fromEntries(head!.map((h, i) => [h, r[i]])));
    expect(o.find((x) => x.kind === 'geo exit')).toMatchObject({ outcome: 'cleared by the system', count: '1', avg_minutes_to_close: '', max_minutes_to_close: '', avg_minutes_out: '22', max_minutes_out: '22' });
    expect(o.find((x) => x.outcome === 'resolved: approved')).toMatchObject({ kind: 'failed check', avg_minutes_to_close: '20' });
    expect(o.find((x) => x.outcome === 'open')).toMatchObject({ kind: 'failed check', avg_minutes_to_close: '' });
  });

  it('coverage_by_post (16): required against present per post and shift, and the person-minutes below strength (a break counts as absent)', async () => {
    const [head, row] = await csv(S.REPORT_KIND.coverage_by_post);
    const r = Object.fromEntries(head!.map((h, i) => [h, row![i]]));
    expect(r).toMatchObject({ work_date: DATE, required: '2', assigned: '1', present: '1', short_by: '1', short_minutes: String(480 + 30) });   // one short all 8 hours, and both short for the 30-minute break
  });

  it('the kinds that already exist still answer on this day (shift 6, understaffed 10, shortage 11, grid 1, late 13)', async () => {
    for (const k of [S.REPORT_KIND.shift, S.REPORT_KIND.understaffed, S.REPORT_KIND.shortage, S.REPORT_KIND.attendance_grid, S.REPORT_KIND.late]) expect((await csv(k))[0]!.length).toBeGreaterThan(3);
    expect((await csv(S.REPORT_KIND.understaffed))[1]).toEqual(['fx', 'fx', 'fx', DATE, '2', '1', '1']);
  });
});
