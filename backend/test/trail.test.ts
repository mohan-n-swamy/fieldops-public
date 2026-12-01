import { describe, expect, it } from 'vitest';
import { judgeShift, validPoint, type ShiftEvent } from '../src/modules/attendance/trail';

// R10 pure rules (A1). The database parts of the trail are proved in s1/routes.s1.ts and c19-0010.test.ts.
const E = (direction: number, at: string): ShiftEvent => ({ event_id: `e-${direction}-${at}`, direction, effective_at: at, post_ref: 'p', branch_ref: 'b', role_type: 1 });
const T = (s: string) => Date.parse(`2026-11-12T${s}Z`);
const day = [E(1, '2026-11-12T04:00:00Z'), E(3, '2026-11-12T06:00:00Z'), E(4, '2026-11-12T06:20:00Z'), E(2, '2026-11-12T09:00:00Z')];

describe('judgeShift: the latest punch at or before the point decides', () => {
  it('nothing before the point, or after check-out: outside a shift', () => {
    expect(judgeShift(day, T('03:59:59'))).toEqual({ ok: false, reason: 'outside_shift' });
    expect(judgeShift(day, T('09:00:00'))).toEqual({ ok: false, reason: 'outside_shift' });
    expect(judgeShift([], T('05:00:00'))).toEqual({ ok: false, reason: 'outside_shift' });
  });
  it('after check-in: on shift, and the shift is that check-in', () => {
    const r = judgeShift(day, T('05:00:00')); expect(r.ok && r.shift.direction).toBe(1);
  });
  it('during a break: refused as on_break; at the break end the shift is back, with the same check-in', () => {
    expect(judgeShift(day, T('06:10:00'))).toEqual({ ok: false, reason: 'on_break' });
    const r = judgeShift(day, T('06:20:00')); expect(r.ok && r.shift.event_id).toBe(day[0]!.event_id);
  });
  it('a second shift the same day is its own check-in', () => {
    const two = [...day, E(1, '2026-11-12T10:00:00Z')];
    const r = judgeShift(two, T('11:00:00')); expect(r.ok && r.shift.effective_at).toBe('2026-11-12T10:00:00Z');
  });
  it('a break punch with no check-in before it is not a shift', () => expect(judgeShift([E(4, '2026-11-12T06:20:00Z')], T('07:00:00'))).toEqual({ ok: false, reason: 'outside_shift' }));
});

describe('validPoint: shape at the boundary', () => {
  const ok = { recorded_at: '2026-11-12T04:01:00Z', lat_e6: 12_971_600, lng_e6: 77_594_600, accuracy_m: 10, mock_location: false, source: 1 };
  it('accepts a good point and refuses each bad field', () => {
    expect(validPoint(ok)).toBe(true);
    for (const bad of [{ recorded_at: '2026-11-12 04:01' }, { lat_e6: 90_000_001 }, { lng_e6: -180_000_001 }, { lat_e6: 12.5 }, { accuracy_m: -1 }, { accuracy_m: 3_000_000_000 }, { source: 4 }, { mock_location: 'no' }])
      expect(validPoint({ ...ok, ...bad } as never), JSON.stringify(bad)).toBe(false);
  });
});
