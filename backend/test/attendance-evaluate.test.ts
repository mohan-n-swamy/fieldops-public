import { describe, it, expect } from 'vitest';
import { evaluatePunch } from '../src/modules/attendance/evaluatePunch';
import { stampClock } from '../src/modules/attendance/clock';
import type { EvalCtx, EventAB, Settings } from '../src/modules/attendance/types';

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
// Test-only thresholds, in C04's Settings shape. NOT production values.
const T: Record<string, number> = { geo_accuracy_max_m: 50, geo_fix_max_age_s: 30, geo_max_speed_mps: 100 };
const geoSettings: Settings = { num: k => T[k], list: () => undefined, str: () => undefined };
const fence = { geofence_ref: ID(3), kind: 'circle' as const, center_lat_e6: 0, center_lng_e6: 0, radius_m: 100, tolerance_m: 20 }; // C04 GeoFence
const ev: EventAB = {
  event_id: ID(1), origin: 1, staff_ref: ID(2), direction: 1, method: 2, fallback_reason: 0,
  branch_ref: ID(10), post_ref: ID(3), schedule_ref: ID(4), assignment_ref: ID(5), off_plan_reason: null,
  lat_e6: 500, lng_e6: 0, accuracy_m: 10, geo_fixed_at: '2026-11-12T12:00:00Z',
  mock_location: false, integrity: 1, selfie_media_ref: ID(6),
  effective_at: '2026-11-12T12:00:05Z', clock_skew: false, role_type: 1, role_ref: ID(7),
};
const ctx: EvalCtx = {
  staff: { state: 1104 }, role: { face_required: true }, device: { state: 4102 }, fence,
  template: { template_ref: ID(8) }, prev: null,
  assignments: [{ assignment_ref: ID(5), schedule_ref: ID(4), post_ref: ID(3), state: 1802 }],
  face: { pass: true, score: 9000, liveness: 'pass', reason: 'ok' }, geoSettings, allowAnySite: false,
};

describe('evaluatePunch', () => {
  it('clean site-bound face check-in passes and snapshots the radius and distance', () => {
    const r = evaluatePunch(ev, ctx);
    expect(r.check_result).toBe(1); expect(r.check_reasons).toEqual([]);
    expect(r).toMatchObject({ geo_inside: true, geo_trust: 1, face_score: 9000, geo_radius_m: 100, geo_distance_m: 56 });
  });
  it('a clean check-out passes the same way', () => expect(evaluatePunch({ ...ev, direction: 2 }, ctx).check_result).toBe(1));
  it('rule 1: staff not active gives 10 and still returns a result', () => {
    const r = evaluatePunch(ev, { ...ctx, staff: { state: 1106 } });
    expect(r.check_reasons).toEqual([10]); expect(r.check_result).toBe(2);
  });
  it('rule 2: flagged device gives 5', () => expect(evaluatePunch(ev, { ...ctx, device: { state: 4103 } }).check_reasons).toEqual([5]));
  it('rule 3: outside the fence gives 1', () => expect(evaluatePunch({ ...ev, lat_e6: 2000 }, ctx).check_reasons).toEqual([1]));
  it('rule 3: missing coordinates give 3, 4, 1 in that order', () => {
    expect(evaluatePunch({ ...ev, lat_e6: null }, ctx).check_reasons).toEqual([3, 4, 1]);
  });
  it('rule 3: low accuracy gives 2', () => expect(evaluatePunch({ ...ev, accuracy_m: 51 }, ctx).check_reasons).toEqual([2]));
  it('rule 3: a mobile role is never outside, its fence is ignored', () => {
    const r = evaluatePunch({ ...ev, role_type: 2, lat_e6: 2000, off_plan_reason: 'client asked' }, { ...ctx, role: { face_required: false } });
    expect(r.check_reasons).toEqual([]); expect(r.geo_inside).toBeNull(); expect(r.geo_radius_m).toBeNull();
  });
  it('rule 4: face below threshold gives 6', () => {
    const f = { pass: false, score: 100, liveness: 'pass' as const, reason: 'below_threshold' as const };
    expect(evaluatePunch(ev, { ...ctx, face: f }).check_reasons).toEqual([6]);
  });
  it('rule 4 (D-FACE): face unavailable gives 7 for every role, a role that was exempt included', () => {
    const f = { pass: false, score: null, liveness: 'not_run' as const, reason: 'unavailable' as const };
    expect(evaluatePunch(ev, { ...ctx, face: f }).check_reasons).toEqual([7]);
    expect(evaluatePunch(ev, { ...ctx, face: f, role: { face_required: false } }).check_reasons).toEqual([7]);   // the old per-role exemption is ignored
  });
  it('rule 4 (D-FACE): a pin punch is held whatever the fallback reason; only a failed face is 6', () => {
    const pin = { ...ev, method: 1 as const, selfie_media_ref: null };
    expect(evaluatePunch(pin, ctx).check_reasons).toEqual([7]);
    expect(evaluatePunch({ ...pin, fallback_reason: 3 }, ctx).check_reasons).toEqual([7]);   // consent declined used to pass; no longer
    expect(evaluatePunch({ ...pin, fallback_reason: 4 }, { ...ctx, role: { face_required: false } }).check_reasons).toEqual([7]);   // role_exempt: a role that was exempt is now held for face review
    expect(evaluatePunch({ ...pin, fallback_reason: 1 }, ctx).check_reasons).toEqual([6]);
    expect(evaluatePunch({ ...pin, direction: 3 }, ctx).check_reasons).toEqual([]);   // a break punch is not face-checked
  });
  it('rule 5: clock skew gives 8', () => expect(evaluatePunch({ ...ev, clock_skew: true }, ctx).check_reasons).toEqual([8]));
  it('rule 6: site-bound with no matching post and schedule gives 9', () => {
    expect(evaluatePunch({ ...ev, post_ref: ID(99) }, ctx).check_reasons).toContain(9);
    expect(evaluatePunch({ ...ev, schedule_ref: null }, ctx).check_reasons).toEqual([9]);
  });
  it('rule 6: mobile off plan needs a reason; with a reason no code', () => {
    const mob = { ...ev, role_type: 2 as const, post_ref: ID(30) };
    const c = { ...ctx, role: { face_required: false } };
    expect(evaluatePunch(mob, c).check_reasons).toEqual([9]);
    expect(evaluatePunch({ ...mob, off_plan_reason: 'client asked' }, c).check_reasons).toEqual([]);
  });
  it('rule 6: allow_any_site switches the off-plan code off', () => {
    expect(evaluatePunch({ ...ev, post_ref: ID(99) }, { ...ctx, allowAnySite: true }).check_reasons).toEqual([]);
  });
  it('a pending (1801) assignment does not count as confirmed', () => {
    const c = { ...ctx, assignments: [{ ...ctx.assignments[0], state: 1801 }] };
    expect(evaluatePunch(ev, c).check_reasons).toEqual([9]);
  });
  it('break punch: no outside code, no face rule, no off-plan rule; trust and skew still apply', () => {
    const away = { ...ev, direction: 3 as const, lat_e6: 2000, method: 1 as const, selfie_media_ref: null, post_ref: ID(99) };
    expect(evaluatePunch(away, ctx).check_reasons).toEqual([]);
    expect(evaluatePunch({ ...away, direction: 4, mock_location: true, clock_skew: true }, ctx).check_reasons).toEqual([3, 8]);
  });
});

describe('stampClock (lld 3.1)', () => {
  const base = { occurred_at: '2026-11-12T03:29:40.000Z', device_sent_at: '2026-11-12T03:30:01.000Z', tolerance_ms: 5000 };
  it('inside the tolerance: offset kept, no skew, effective_at = occurred_at', () => {
    expect(stampClock({ ...base, origin: 1, server_now: '2026-11-12T03:30:05.000Z' }))
      .toEqual({ clock_offset_ms: 4000, clock_skew: false, effective_at: base.occurred_at });
  });
  it('beyond the tolerance: skew, and effective_at moves by the offset (either sign)', () => {
    expect(stampClock({ ...base, origin: 1, server_now: '2026-11-12T03:40:01.000Z' }))
      .toEqual({ clock_offset_ms: 600000, clock_skew: true, effective_at: '2026-11-12T03:39:40.000Z' });
    expect(stampClock({ ...base, origin: 1, server_now: '2026-11-12T03:20:01.000Z' }))
      .toEqual({ clock_offset_ms: -600000, clock_skew: true, effective_at: '2026-11-12T03:19:40.000Z' });
  });
  it('exactly at the tolerance is not skew', () => {
    expect(stampClock({ ...base, origin: 1, server_now: '2026-11-12T03:30:06.000Z' }).clock_skew).toBe(false);
  });
  it('origin 2: no offset, no skew, effective_at = occurred_at', () => {
    expect(stampClock({ ...base, origin: 2, server_now: '2026-11-12T09:00:00.000Z' }))
      .toEqual({ clock_offset_ms: null, clock_skew: false, effective_at: base.occurred_at });
  });
});
