import { describe, expect, it } from 'vitest';
import { absenceRuns, rowTotals, totals } from './marks';
const m = (d: number, mark: number) => ({ work_date: `2026-11-${String(d).padStart(2, '0')}`, mark, stored: true, needs_correction: false, leave_request_ref: null });
describe('marks totals', () => {
  it('counts a row with a half day', () => {
    expect(rowTotals([m(1, 1), m(2, 11), m(3, 2), m(4, 3), m(5, 6)])).toEqual({ present: 2.5, leave: 1.5, absent: 1 });
  });
  it('adds the tile counts so every staff-day has one mark', () => {
    const t = totals([[m(1, 1), m(2, 3)], [m(1, 4), m(2, 2)]]);
    expect(t).toMatchObject({ staffDays: 4, present: 1, half: 1, absent: 1, holiday: 1, leave: 0 });
  });
  it('finds absence runs', () => {
    expect(absenceRuns([m(1, 3), m(2, 3), m(3, 1), m(4, 3), m(5, 1), m(6, 3)])).toEqual([2, 1, 1]);
  });
});
