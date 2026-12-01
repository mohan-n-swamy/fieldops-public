import { describe, expect, it } from 'vitest';
import type { HoursResponse, MeWeek } from '@backend/shared/wire';
import { CORRECTION_KIND } from '@backend/shared/state-codes';
import { atTime, kindsFor, periodRange, punchOptions, summarise } from './hoursModel';

const day = (work_date: string, o: Partial<MeWeek['days'][number]> = {}): MeWeek['days'][number] => ({ work_date, mark: null, worked_minutes: 0, first_in: null, last_out: null, late_minutes: null, closed: false, ...o });
const week: MeWeek = { from: '2026-11-09', to: '2026-11-15', total_minutes: 480, days: [
  day('2026-11-09', { mark: 'P', worked_minutes: 480, first_in: '2026-11-09T03:30:00Z', last_out: '2026-11-09T11:30:00Z', closed: true }),
  day('2026-11-10', { mark: 'P', first_in: '2026-11-10T03:30:00Z' }),
  day('2026-11-11', { mark: 'P', first_in: '2026-11-11T03:30:00Z' }), day('2026-11-12'), day('2026-11-15', { mark: 'WO' })] };

describe('FA-03 rules', () => {
  it('ranges: Monday to Sunday, last week, month to date', () => {
    expect(periodRange('this_week', '2026-11-11')).toEqual({ from: '2026-11-09', to: '2026-11-15' });
    expect(periodRange('last_week', '2026-11-11')).toEqual({ from: '2026-11-02', to: '2026-11-08' });
    expect(periodRange('month', '2026-11-11')).toEqual({ from: '2026-11-01', to: '2026-11-11' });
  });
  it('hours count only on closed days; an earlier day with no check-out is missing, today is open', () => {
    const s = summarise(week, '2026-11-11');
    expect(s.worked_min).toBe(480);
    expect(s.missing.map(d => d.work_date)).toEqual(['2026-11-10']);
    expect(s.open_today).toBe(true);
    expect(s.present).toBe(3);
  });
  it('which punch: the missing check-out adds, a real punch changes or removes', () => {
    const hours: HoursResponse = { staff_ref: 's', from: '', to: '', total_minutes: 0, intervals: [], events: [{ event_id: 'e1', direction: 1, effective_at: '2026-11-10T03:30:00Z', post_ref: 'p', state: 1, offline: false }] };
    const o = punchOptions(week, hours, '2026-11-11', (iso, d) => `${iso} ${d}`, d => d);
    expect(o.map(x => [x.label, x.target, x.missing])).toEqual([['2026-11-10, check-out (missing)', null, 'out'], ['2026-11-10T03:30:00Z 1', 'e1', null]]);
    expect(kindsFor(o[0]!).map(k => k.kind)).toEqual([CORRECTION_KIND.add_missed_out]);
    expect(kindsFor(o[1]!).map(k => [k.kind, k.send])).toEqual([[CORRECTION_KIND.change_time, false], [CORRECTION_KIND.void, false]]);
  });
  it('time: 24 hour hh:mm only', () => {
    expect(atTime('2026-11-10', '18:00')).not.toBeNull();
    expect(atTime('2026-11-10', '25:00')).toBeNull();
    expect(atTime('2026-11-10', '6pm')).toBeNull();
  });
});
