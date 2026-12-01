import { describe, expect, it } from 'vitest';
import {
  MOVES, SEVERITY, UNSTORED_MARKS, dayMark, diffIntervals, eventWorkDate, exceptionKey, isWeeklyOff, isoWeekday, localDate, reasonList, reasonText,
  validateCorrection, workedDay,
} from '../src/modules/dayledger/rules';
import type { Ev, PlanInstance, WorkedCtx } from '../src/modules/dayledger/types';
import * as S from '../src/shared/state-codes';

// Test inputs only. Real events come from attendance_event, real plans from assignment + schedule.
const B = 'b1', P = 'p1', P2 = 'p2';
let n = 0;
const ev = (direction: 1 | 2 | 3 | 4, at: string, o: Partial<Ev> = {}): Ev => ({
  event_id: `e${String(++n).padStart(3, '0')}`, direction, effective_at: at, device_seq: null,
  branch_ref: B, post_ref: P, schedule_ref: null, state: S.ATTENDANCE_EVENT_STATE.accepted, ...o,
});
const ctx = (o: Partial<WorkedCtx> = {}): WorkedCtx => ({ tz: 'Asia/Kolkata', plan: [], early_window_min: 180, late_window_min: 180, ...o });
const inst = (o: Partial<PlanInstance>): PlanInstance => ({
  assignment_ref: 'a1', schedule_ref: 'sc1', post_ref: P, branch_ref: B, work_date: '2026-11-12',
  planned_start: '2026-11-12T03:30:00Z', planned_end: '2026-11-12T11:30:00Z', early_window_min: null, late_window_min: null,
  state: S.ASSIGNMENT_STATE.confirmed, ...o,
});
const D = '2026-11-12';
const WI = S.WORK_INTERVAL_STATE;

describe('workedDay: in and out', () => {
  it('pairs one in and one out into a closed interval and floors the minutes', () => {
    const wd = workedDay([ev(1, '2026-11-12T03:30:00Z'), ev(2, '2026-11-12T11:59:59Z')], D, ctx());
    expect(wd.intervals.map(i => [i.state, i.worked_minutes])).toEqual([[WI.closed, 509]]);
    expect(wd.worked_minutes).toBe(509);
  });
  it('does not depend on arrival order and breaks ties by device_seq then event_id', () => {
    const a = ev(1, '2026-11-12T04:00:00Z', { device_seq: 2 }), b = ev(2, '2026-11-12T04:00:00Z', { device_seq: 3 }), c = ev(2, '2026-11-12T10:00:00Z', { device_seq: 4 });
    const one = workedDay([c, b, a], D, ctx());
    expect(one).toEqual(workedDay([a, b, c], D, ctx()));
    expect(one.intervals[0]!.worked_minutes).toBe(0);
    expect(one.unpaired.map(u => u.why)).toEqual(['orphan_out']);
  });
  it('an out with no open in is orphan_out and counts nothing', () => {
    const o = ev(2, '2026-11-12T10:00:00Z');
    const wd = workedDay([o], D, ctx());
    expect(wd.intervals).toHaveLength(0);
    expect(wd.unpaired).toEqual([{ event_ref: o.event_id, why: 'orphan_out', branch_ref: B, post_ref: P, schedule_ref: null, kept_event_ref: null }]);
  });
  it('a second in at the same post and local day is duplicate_in; the first stays', () => {
    const a = ev(1, '2026-11-12T03:30:00Z'), b = ev(1, '2026-11-12T03:40:00Z'), o = ev(2, '2026-11-12T11:30:00Z');
    const wd = workedDay([a, b, o], D, ctx());
    expect(wd.intervals.map(i => i.in_event_ref)).toEqual([a.event_id]);
    expect(wd.unpaired.map(u => [u.event_ref, u.why, u.kept_event_ref])).toEqual([[b.event_id, 'duplicate_in', a.event_id]]); // K16: a was kept
  });
  it('an in at another post closes the earlier in as missing_out', () => {
    const wd = workedDay([ev(1, '2026-11-12T03:30:00Z'), ev(1, '2026-11-12T06:00:00Z', { post_ref: P2 }), ev(2, '2026-11-12T09:00:00Z', { post_ref: P2 })], D, ctx());
    expect(wd.intervals.map(i => [i.state, i.worked_minutes])).toEqual([[WI.missing_out, null], [WI.closed, 180]]);
    expect(wd.worked_minutes).toBe(180);
  });
  it('an in with no out stays open and is not counted', () => {
    const wd = workedDay([ev(1, '2026-11-12T03:30:00Z')], D, ctx());
    expect(wd.intervals.map(i => [i.state, i.worked_minutes])).toEqual([[WI.open, null]]);
    expect(wd.worked_minutes).toBe(0);
  });
  it('drops events that are not accepted', () => {
    const wd = workedDay([ev(1, '2026-11-12T03:30:00Z', { state: 2003 }), ev(2, '2026-11-12T11:30:00Z', { state: 2005 })], D, ctx());
    expect(wd.intervals).toHaveLength(0);
    expect(wd.unpaired).toHaveLength(0);
  });
  it('localDate uses the zone, not UTC', () => {
    expect(localDate('2026-11-12T20:00:00Z', 'Asia/Kolkata')).toBe('2026-11-13');
    expect(localDate('2026-11-12T20:00:00Z', 'UTC')).toBe('2026-11-12');
  });
});

describe('workedDay: break_start (3) and break_end (4)', () => {
  it('a break does not close the interval and its time is not worked', () => {
    const wd = workedDay([ev(1, '2026-11-12T03:30:00Z'), ev(3, '2026-11-12T07:00:00Z'), ev(4, '2026-11-12T07:45:00Z'), ev(2, '2026-11-12T11:30:00Z')], D, ctx());
    expect(wd.intervals).toHaveLength(1);
    expect(wd.intervals[0]).toMatchObject({ state: WI.closed, worked_minutes: 480 - 45 });
    expect(wd.unpaired).toEqual([]);
  });
  it('two breaks are both subtracted', () => {
    const wd = workedDay([ev(1, '2026-11-12T03:30:00Z'), ev(3, '2026-11-12T05:00:00Z'), ev(4, '2026-11-12T05:15:00Z'),
      ev(3, '2026-11-12T08:00:00Z'), ev(4, '2026-11-12T08:30:00Z'), ev(2, '2026-11-12T11:30:00Z')], D, ctx());
    expect(wd.worked_minutes).toBe(480 - 45);
  });
  it('an out during a break ends both; the break counts up to the out and the break_start is orphan_break', () => {
    const bs = ev(3, '2026-11-12T10:30:00Z');
    const wd = workedDay([ev(1, '2026-11-12T03:30:00Z'), bs, ev(2, '2026-11-12T11:30:00Z')], D, ctx());
    expect(wd.intervals[0]).toMatchObject({ state: WI.closed, worked_minutes: 480 - 60 });
    expect(wd.unpaired.map(u => [u.event_ref, u.why])).toEqual([[bs.event_id, 'orphan_break']]);
  });
  it('break punches with no open interval, a break_end with no start, and a second break_start are orphan_break', () => {
    const lone = ev(3, '2026-11-12T02:00:00Z'), end = ev(4, '2026-11-12T05:00:00Z'), b1 = ev(3, '2026-11-12T06:00:00Z'), b2 = ev(3, '2026-11-12T06:10:00Z');
    const wd = workedDay([lone, ev(1, '2026-11-12T03:30:00Z'), end, b1, b2, ev(4, '2026-11-12T06:30:00Z'), ev(2, '2026-11-12T11:30:00Z')], D, ctx());
    expect(wd.unpaired.map(u => [u.event_ref, u.why])).toEqual([[lone.event_id, 'orphan_break'], [end.event_id, 'orphan_break'], [b2.event_id, 'orphan_break']]);
    expect(wd.intervals[0]).toMatchObject({ state: WI.closed, worked_minutes: 480 - 30 });
  });
  it('a running break at the end of the stream is not flagged (the worker is on break now)', () => {
    const wd = workedDay([ev(1, '2026-11-12T03:30:00Z'), ev(3, '2026-11-12T07:00:00Z')], D, ctx());
    expect(wd.intervals.map(i => i.state)).toEqual([WI.open]);
    expect(wd.unpaired).toEqual([]);
  });
  it('a break never becomes an orphan out (the old defect: non-1 treated as out)', () => {
    const wd = workedDay([ev(1, '2026-11-12T03:30:00Z'), ev(3, '2026-11-12T07:00:00Z'), ev(4, '2026-11-12T07:30:00Z')], D, ctx());
    expect(wd.unpaired.some(u => u.why === 'orphan_out')).toBe(false);
    expect(wd.intervals.map(i => i.state)).toEqual([WI.open]);
  });
});

describe('workedDay: schedule instances', () => {
  const night = inst({ work_date: '2026-11-12', planned_start: '2026-11-12T16:30:00Z', planned_end: '2026-11-13T00:30:00Z' });
  const nightPrev = inst({ work_date: '2026-11-11', planned_start: '2026-11-11T16:30:00Z', planned_end: '2026-11-12T00:30:00Z' });
  it('keeps a night shift on its start date', () => {
    const c = ctx({ plan: [nightPrev, night] });
    const es = [ev(1, '2026-11-12T16:30:00Z', { schedule_ref: 'sc1' }), ev(2, '2026-11-13T00:30:00Z', { schedule_ref: 'sc1' })];
    expect(workedDay(es, '2026-11-12', c).intervals.map(i => i.work_date)).toEqual(['2026-11-12']);
    expect(workedDay(es, '2026-11-13', c).intervals).toHaveLength(0);
    expect(eventWorkDate(es[1]!, c)).toBe('2026-11-12');
  });
  it('a punch inside the window takes the shift date; the schedule override wins over the setting', () => {
    const p = inst({ work_date: '2026-11-12', planned_start: '2026-11-12T00:30:00Z', planned_end: '2026-11-12T08:30:00Z' });
    const at = { effective_at: '2026-11-11T23:50:00Z', schedule_ref: 'sc1' };
    expect(eventWorkDate(at, ctx({ tz: 'UTC', plan: [p] }))).toBe('2026-11-12');                           // setting window 180 min
    expect(eventWorkDate(at, ctx({ tz: 'UTC', plan: [{ ...p, early_window_min: 10 }] }))).toBe('2026-11-11'); // override 10 min: local date
    expect(eventWorkDate({ ...at, schedule_ref: null }, ctx({ tz: 'UTC', plan: [p] }))).toBe('2026-11-11');   // no schedule: local date
  });
  it('late, early leave and roster delta come from the planned shift; none without one', () => {
    const c = ctx({ plan: [inst({})] });
    const wd = workedDay([ev(1, '2026-11-12T03:42:30Z', { schedule_ref: 'sc1' }), ev(2, '2026-11-12T11:00:00Z', { schedule_ref: 'sc1' })], D, c);
    expect(wd.intervals[0]).toMatchObject({ late_minutes: 12, early_leave_minutes: 30, worked_minutes: 437, roster_delta_minutes: 437 - 480 });
    const bare = workedDay([ev(1, '2026-11-12T03:30:00Z'), ev(2, '2026-11-12T04:30:00Z')], D, ctx());
    expect(bare.intervals[0]).toMatchObject({ late_minutes: null, early_leave_minutes: null, roster_delta_minutes: null });
  });
  it('a second in for the same planned shift at another post is still a duplicate', () => {
    const c = ctx({ plan: [inst({})] });
    const wd = workedDay([ev(1, '2026-11-12T03:30:00Z', { schedule_ref: 'sc1' }), ev(1, '2026-11-12T03:35:00Z', { schedule_ref: 'sc1', post_ref: P2 })], D, c);
    expect(wd.unpaired.map(u => u.why)).toEqual(['duplicate_in']);
  });
});

describe('diffIntervals', () => {
  const closed = workedDay([ev(1, '2026-11-12T03:30:00Z'), ev(2, '2026-11-12T11:30:00Z')], D, ctx()).intervals;
  const open = workedDay([ev(1, '2026-11-12T03:30:00Z')], D, ctx()).intervals;
  const row = (o: object) => ({ interval_id: 'i1', in_event_ref: closed[0]!.in_event_ref, out_event_ref: null, worked_minutes: null, state: WI.open, ...o });
  it('inserts when nothing is stored', () => expect(diffIntervals([], closed, false).map(o => o.op)).toEqual(['insert']));
  it('fills the same row when an open interval gets its out', () => expect(diffIntervals([row({})], closed, false).map(o => o.op)).toEqual(['fill']));
  it('supersedes, then inserts, when a correction closes a missing_out row', () => {
    const ops = diffIntervals([row({ state: WI.missing_out })], closed, false);
    expect(ops.map(o => o.op)).toEqual(['supersede', 'insert']);
    expect(ops[1]).toMatchObject({ supersedes: 'i1' });
  });
  it('supersedes a closed row whose worked minutes changed (a late break_end)', () => {
    const s = row({ out_event_ref: closed[0]!.out_event_ref, worked_minutes: 999, state: WI.closed });
    expect(diffIntervals([s], closed, false).map(o => o.op)).toEqual(['supersede', 'insert']);
  });
  it('changes nothing when equal, and leaves a day_closed row alone unless re-closing', () => {
    const o2 = { ...row({}), in_event_ref: open[0]!.in_event_ref };
    expect(diffIntervals([o2], open, false)).toEqual([]);
    const frozen = row({ out_event_ref: closed[0]!.out_event_ref, worked_minutes: 480, state: WI.day_closed });
    expect(diffIntervals([frozen], closed, true)).toEqual([]);
    const moved = row({ out_event_ref: 'other', worked_minutes: 480, state: WI.day_closed });
    expect(diffIntervals([moved], closed, false)).toEqual([]);
    expect(diffIntervals([moved], closed, true).map(o => o.op)).toEqual(['supersede', 'insert']);
  });
});

describe('dayMark returns C01 DAY_MARK codes', () => {
  const day = (states: number[]) => ({ work_date: D, unpaired: [], worked_minutes: 0, derivation_version: 1 as const, intervals: states.map(state => ({ state }) as any) });
  const AS = S.ASSIGNMENT_STATE;
  it('P with a closed interval; P needing correction with only an open or missing_out one', () => {
    expect(dayMark(day([WI.closed]), [], null, false)).toMatchObject({ mark: S.DAY_MARK.P, needs_correction: false });
    expect(dayMark(day([WI.open]), [], null, false)).toMatchObject({ mark: S.DAY_MARK.P, needs_correction: true });
    expect(dayMark(day([WI.missing_out]), [{ state: AS.confirmed }], null, false)).toMatchObject({ mark: S.DAY_MARK.P, needs_correction: true });
  });
  it('approved leave gives its own code, half day gives H, and links the request', () => {
    expect(dayMark(day([]), [{ state: AS.confirmed }], { leave_request_ref: 'l1', leave_type: S.LEAVE_TYPE.SL, half_day: false }, false))
      .toEqual({ mark: S.DAY_MARK.SL, needs_correction: false, excused: false, leave_request_ref: 'l1' });
    expect(dayMark(day([]), [], { leave_request_ref: 'l2', leave_type: S.LEAVE_TYPE.CL, half_day: true }, false).mark).toBe(S.DAY_MARK.H);
    expect(dayMark(day([]), [], { leave_request_ref: 'l3', leave_type: S.LEAVE_TYPE.HD, half_day: false }, false).mark).toBe(S.DAY_MARK.H);
  });
  it('HOL on a holiday, A for a planned day with no work, UA (no row) for nothing', () => {
    expect(dayMark(day([]), [{ state: AS.confirmed }], null, true).mark).toBe(S.DAY_MARK.HOL);
    expect(dayMark(day([]), [{ state: AS.no_show }], null, false).mark).toBe(S.DAY_MARK.A);
    expect(dayMark(day([]), [{ state: AS.cancelled }], null, false).mark).toBe(S.DAY_MARK.UA);
    expect(UNSTORED_MARKS).toEqual([S.DAY_MARK.WO, S.DAY_MARK.UA, S.DAY_MARK.FD]);
  });
  it('K11: weekly off, unassigned and future are not absent', () => {
    const off = { weekly_off: true, future: false }, future = { weekly_off: false, future: true };
    expect(dayMark(day([]), [], null, false, off).mark).toBe(S.DAY_MARK.WO);
    expect(dayMark(day([]), [], null, false).mark).toBe(S.DAY_MARK.UA);
    expect(dayMark(day([]), [{ state: AS.confirmed }], null, false, future).mark).toBe(S.DAY_MARK.FD);
  });
  it('K11 order: work on a weekly off is P, a holiday on a weekly off is HOL, a planned shift on a weekly off is A, a future holiday is HOL', () => {
    const off = { weekly_off: true, future: false };
    expect(dayMark(day([WI.closed]), [], null, false, off).mark).toBe(S.DAY_MARK.P);
    expect(dayMark(day([]), [], null, true, off).mark).toBe(S.DAY_MARK.HOL);
    expect(dayMark(day([]), [{ state: AS.confirmed }], null, false, off).mark).toBe(S.DAY_MARK.A);
    expect(dayMark(day([]), [], null, true, { weekly_off: false, future: true }).mark).toBe(S.DAY_MARK.HOL);
  });
  it('weekly off reads ISO weekdays from the setting; unset or malformed means none', () => {
    expect(isoWeekday('2026-11-15')).toBe(7);                      // a Sunday
    expect(isoWeekday('2026-11-16')).toBe(1);                      // a Monday
    expect(isWeeklyOff('2026-11-15', [7])).toBe(true);
    expect(isWeeklyOff('2026-11-16', [7])).toBe(false);
    expect(isWeeklyOff('2026-11-15', undefined)).toBe(false);
    expect(isWeeklyOff('2026-11-15', 'sunday')).toBe(false);
  });
});

describe('correction reasons (K15)', () => {
  const CR = S.CORRECTION_REASON;
  it('the pick list follows the setting order, drops unknown codes, and is the full list when unset', () => {
    expect(reasonList([CR.forgot_check_out, 99, CR.other])).toEqual([{ code: CR.forgot_check_out, word: 'Forgot to check out' }, { code: CR.other, word: 'Other' }]);
    expect(reasonList(undefined).map(r => r.code)).toEqual(Object.values(CR));
  });
  it('a pick other than other needs no typed text; other and no pick do', () => {
    expect(reasonText(CR.phone_problem, '  ')).toBe('App or phone problem');
    expect(reasonText(CR.phone_problem, 'battery died')).toBe('battery died');
    expect(reasonText(CR.other, ' ')).toBe('');
    expect(reasonText(undefined, '')).toBe('');
  });
});

describe('tables that must stay in step with state-codes.ts', () => {
  it('MOVES covers every code of the five places this module moves, and only those', () => {
    const codes = [S.WORK_INTERVAL_STATE, S.DAY_MARK_STATE, S.CORRECTION_STATE, S.EXCEPTION_ITEM_STATE, S.DAY_CLOSE_STATE].flatMap(o => Object.values(o));
    expect(Object.keys(MOVES).map(Number).sort()).toEqual([...codes].sort());
    for (const tos of Object.values(MOVES)) for (const to of tos) expect(codes).toContain(to);
  });
  it('SEVERITY covers every EXCEPTION_KIND', () => {
    expect(Object.keys(SEVERITY).map(Number).sort()).toEqual(Object.values(S.EXCEPTION_KIND).sort());
  });
  it('exceptionKey is the C01 format', () => expect(exceptionKey(3, 'e1', 1)).toBe('3:e1:1'));
});

describe('validateCorrection', () => {
  const base = { correction_id: 'c1', staff_ref: 'st', kind: S.CORRECTION_KIND.add_missed_out, reason_code: S.AUDIT_REASON.other,
    reason_text: 'forgot to tap out', proposed: { effective_at: '2026-11-12T13:02:00Z', post_ref: P, schedule_ref: null } };
  it('accepts kinds 1 and 2 only, needs a UTC instant and a reason', () => {
    expect(validateCorrection(base)).toBeNull();
    expect(validateCorrection({ ...base, kind: S.CORRECTION_KIND.change_time })).toBe('kind_not_supported');
    expect(validateCorrection({ ...base, reason_text: '  ' })).toBe('reason_required');
    expect(validateCorrection({ ...base, proposed: { ...base.proposed, effective_at: '2026-11-12T18:32:00+05:30' } })).toBe('bad_effective_at');
  });
  it('K15: a picked reason stands in for the text; an unknown pick is bad_reason', () => {
    expect(validateCorrection({ ...base, reason_text: '', request_reason: S.CORRECTION_REASON.forgot_check_out })).toBeNull();
    expect(validateCorrection({ ...base, reason_text: '', request_reason: S.CORRECTION_REASON.other })).toBe('reason_required');
    expect(validateCorrection({ ...base, request_reason: 42 })).toBe('bad_reason');
  });
});
