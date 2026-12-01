import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import { connect, fixtures } from './helpers';
import { dutySegments, movementForDay, movementTotals, type MovePoint } from '../src/modules/attendance/trail';

// Movement summary (E130): the pure rule on fixed lists, then the day read against the real schema.
const MIN = 60_000, T0 = Date.parse('2026-11-12T04:00:00Z'), STALE = 10 * MIN;
const LAT = 12_000_000, LNG = 77_000_000, E6_PER_M = 1e6 / 111_195;   // 1 metre of latitude, in e6 degrees
const mp = (min: number, northM: number, o: Partial<MovePoint> = {}): MovePoint => ({ at: T0 + min * MIN, lat_e6: LAT + Math.round(northM * E6_PER_M), lng_e6: LNG, accuracy_m: 5, mock: false, inside: true, ...o });
const duty = (breaks: Array<{ start: number; end: number | null }> = [], check_out: number | null = null) => dutySegments(breaks, check_out, T0);
const OPEN = T0 + 8 * 60 * MIN;
const min = (ms: number) => Math.round(ms / MIN);

describe('movementTotals (pure)', () => {
  it('inside and outside minutes: the time up to the next point is credited to the earlier point\'s side', () => {
    const t = movementTotals([mp(0, 0), mp(5, 0), mp(10, 900, { inside: false }), mp(20, 900, { inside: false }), mp(25, 0)], duty([], T0 + 30 * MIN), STALE, OPEN);
    expect(min(t.ms_inside)).toBe(10 + 5);     // 0..10 inside, 25..30 inside (the tail up to check-out is the last point's side)
    expect(min(t.ms_outside)).toBe(15);        // 10..25 outside
    expect(t.ms_no_location).toBe(0);
  });
  it('gap: a stretch longer than location_stale_after_min is no location, and no distance is counted across it', () => {
    const t = movementTotals([mp(0, 0), mp(5, 100), mp(35, 5000), mp(40, 5100)], duty([], T0 + 45 * MIN), STALE, OPEN);
    expect(min(t.ms_no_location)).toBe(30);                       // 5 -> 35
    expect(t.distance_m).toBeGreaterThan(190); expect(t.distance_m).toBeLessThan(210);   // 100 m + 100 m, never the 4.9 km between 5 and 35
    expect(movementTotals([mp(0, 0), mp(11, 5000)], duty([], T0 + 12 * MIN), STALE, OPEN).distance_m).toBe(0);   // 11 minutes apart: a gap, so the 5 km is not walked
  });
  it('gap: a silent start and a silent end are gaps too; a shift with no point at all is all no location', () => {
    expect(min(movementTotals([mp(30, 0)], duty([], T0 + 60 * MIN), STALE, OPEN).ms_no_location)).toBe(30 + 30);
    expect(min(movementTotals([], duty([], T0 + 90 * MIN), STALE, OPEN).ms_no_location)).toBe(90);
    expect(min(movementTotals([], duty([], T0 + 5 * MIN), STALE, OPEN).ms_no_location)).toBe(0);   // 5 minutes without a point is not yet a gap
  });
  it('gap: a break is not a gap, and nothing is counted or walked across it', () => {
    const t = movementTotals([mp(0, 0), mp(5, 50), mp(40, 3000), mp(45, 3050)], duty([{ start: T0 + 10 * MIN, end: T0 + 35 * MIN }], T0 + 50 * MIN), STALE, OPEN);
    expect(t.ms_no_location).toBe(0);
    expect(t.distance_m).toBeGreaterThan(90); expect(t.distance_m).toBeLessThan(110);   // 50 m before the break, 50 m after it
  });
  it('jitter: hops smaller than the two accuracies together are not walking; real hops are', () => {
    const still = Array.from({ length: 10 }, (_, i) => mp(i, i % 2 ? 8 : 0, { accuracy_m: 10 }));   // 8 m back and forth with 10 m accuracy each
    expect(movementTotals(still, duty([], T0 + 10 * MIN), STALE, OPEN).distance_m).toBe(0);
    const walking = Array.from({ length: 5 }, (_, i) => mp(i, i * 40, { accuracy_m: 10 }));       // 40 m each minute
    const d = movementTotals(walking, duty([], T0 + 5 * MIN), STALE, OPEN).distance_m;
    expect(d).toBeGreaterThan(155); expect(d).toBeLessThan(165);
  });
  it('a mock fix is not a position: no time, no distance', () => {
    const t = movementTotals([mp(0, 0), mp(5, 20_000, { mock: true }), mp(10, 0)], duty([], T0 + 10 * MIN), STALE, OPEN);
    expect(t.distance_m).toBe(0); expect(min(t.ms_inside)).toBe(10);
  });
  it('a mobile role has no fence: its time is unjudged, not inside', () => {
    const t = movementTotals([mp(0, 0, { inside: null }), mp(5, 0, { inside: null })], duty([], T0 + 8 * MIN), STALE, OPEN);
    expect(min(t.ms_unjudged)).toBe(8); expect(t.ms_inside).toBe(0);
  });
  it('a shift still running is measured up to now, not past it', () => {
    expect(min(movementTotals([mp(0, 0)], duty(), STALE, T0 + 25 * MIN).ms_no_location)).toBe(25);
  });
});

let db: Client;
beforeAll(async () => { db = await connect(); });
afterAll(async () => { await db.end(); });
const inTx = (fn: () => Promise<void>) => async () => { await db.query('begin'); try { await fn(); } finally { await db.query('rollback'); } };

/** A shift that began `daysAgo` days before NOW, with points every 2 minutes for 20 minutes: the first 10 minutes at the post, then 900 m out (certainly outside). */
const NOW = Date.parse('2026-11-12T12:00:00Z');
async function shiftWithPoints(daysAgo: number) {
  const f = await fixtures(db), device = randomUUID(), ev = randomUUID(), start = NOW - daysAgo * 86_400_000 - 3 * 3_600_000;
  await db.query(`insert into device (device_id, staff_ref, platform, app_version, created_at, created_by, state) values ($1,$2,1,'1',now(),$2,4102)`, [device, f.staff]);
  const punch = (id: string, dir: number, at: number, seq: number) => db.query(`insert into attendance_event (event_id, schema_version, origin, staff_ref, created_by, device_ref, device_seq, direction, occurred_at, branch_ref, post_ref, method, offline, received_at, effective_at, role_ref, role_type, payload_hash, state)
    values ($1,1,1,$2,$2,$3,$4,$5,$6,$7,$8,1,false,$6,$6,$9,1,'\\x00',2004)`, [id, f.staff, device, seq, dir, new Date(at).toISOString(), f.branch, f.post, f.role]);
  await punch(ev, 1, start, 1); await punch(randomUUID(), 2, start + 60 * MIN, 2);
  for (let i = 0; i <= 10; i++) {
    const out = i >= 5, at = new Date(start + i * 2 * MIN).toISOString();
    await db.query(`insert into location_point (point_id, staff_ref, device_ref, shift_event_ref, post_ref, branch_ref, work_date, recorded_at, effective_at, received_at, lat_e6, lng_e6, accuracy_m, mock_location, source, inside_fence)
      values ($1,$2,$3,$4,$5,$6,($7::timestamptz at time zone 'UTC')::date,$7,$7,$7,$8,$9,10,false,1,$10)`, [randomUUID(), f.staff, device, ev, f.post, f.branch, at, out ? 12_008_100 : 12_000_000, 77_000_000, !out]);
  }
  return { f, start, date: new Date(start).toISOString().slice(0, 10) };
}
const run = (s: { f: { staff: string }; date: string }, o: Partial<Parameters<typeof movementForDay>[1]> = {}) =>
  movementForDay(db as never, { staff_ref: s.f.staff, work_date: s.date, now: new Date(NOW).toISOString(), retention_days: 90, stale_after_min: 10, out_points: 3, geo_tolerance_m: 0, visible: () => true, ...o });

describe('movementForDay against the real schema', () => {
  it('a day: first and last point, count, minutes inside and outside, distance, the exit with how far', inTx(async () => {
    const s = await shiftWithPoints(1);
    const r = await run(s);
    expect(r).toMatchObject({ points: 11, minutes_inside: 10, minutes_outside: 10, minutes_no_location: 40, first_point_at: new Date(s.start).toISOString(), last_point_at: new Date(s.start + 20 * MIN).toISOString() });
    expect(r.distance_m).toBeGreaterThan(890); expect(r.distance_m).toBeLessThan(910);   // one hop of 900 m
    // the last point is 20 minutes in, check-out at 60: the 40 silent minutes are a gap, not outside time
    expect(r.exits).toHaveLength(1); expect(r.exits[0]).toMatchObject({ left_at: new Date(s.start + 10 * MIN).toISOString(), returned_at: new Date(s.start + 60 * MIN).toISOString(), still_out: false, points: 6 });
    expect(r.exits[0]!.max_distance_m).toBeGreaterThan(890);
  }));
  it('retention: points older than the retention period are not served; with no retention window nothing is served', inTx(async () => {
    const old = await shiftWithPoints(100), recent = await shiftWithPoints(30);
    expect(await run(old)).toMatchObject({ points: 0, first_point_at: null, minutes_inside: 0, minutes_no_location: 0, distance_m: 0, exits: [] });
    expect((await run(recent)).points).toBe(11);
    expect((await run(recent, { retention_days: 20 })).points).toBe(0);
    expect(await run(recent, { retention_days: null })).toMatchObject({ points: 0, retention_days: null });
  }));
  it('scope: a shift outside the caller\'s scope is not part of the day', inTx(async () => {
    const s = await shiftWithPoints(1);
    expect((await run(s, { visible: () => false })).points).toBe(0);
  }));
});
