import { describe, expect, it } from 'vitest';
import { classifyPresence, coverage, lateLists } from '../src/modules/coverage';
import type { CoverageIn } from '../src/modules/coverage';

const P = 'post-1', SC = 'sched-1', R1 = 'r1', R2 = 'r2', RM = 'rm';
const T0 = '2026-11-12T03:30:00Z';
const base: CoverageIn = { demand: [], assignments: [], intervals: [], breaks: [], pending: [], as_of: T0 };
const d = (role_ref: string, required: number, role_type: 1 | 2 = 1, post_ref = P, schedule_ref = SC) =>
  ({ post_ref, schedule_ref, role_ref, required, sanctioned: required, role_type });
const a = (staff_ref: string, role_ref: string, state = 1802, role_type: 1 | 2 = 1, post_ref = P, schedule_ref = SC) =>
  ({ post_ref, schedule_ref, staff_ref, role_ref, role_type, state });
const iv = (staff_ref: string, state = 2101, start_at = '2026-11-12T03:00:00Z', end_at: string | null = null, post_ref = P, schedule_ref: string | null = SC) =>
  ({ post_ref, schedule_ref, staff_ref, state, start_at, end_at });
const br = (staff_ref: string, direction: number, effective_at: string, state = 2004) => ({ staff_ref, direction, effective_at, state });
const cov = (i: Partial<CoverageIn>) => coverage(P, SC, { ...base, ...i });

describe('coverage keyed on post and schedule', () => {
  it('no demand rows is no_demand, never ok', () => {
    const c = cov({});
    expect(c.status).toBe('no_demand'); expect(c.required).toBeNull(); expect(c.short).toBeNull();
  });
  it('short when fewer on duty than required', () => {
    const c = cov({ demand: [d(R1, 3)], assignments: [a('a', R1), a('b', R1)], intervals: [iv('a')] });
    expect(c).toMatchObject({ status: 'short', required: 3, onduty: 1, expected: 2, short: 2, on_break: 0 });
    expect(c.by_role).toEqual([{ role_ref: R1, required: 3, onduty: 1, short: 2 }]);
  });
  it('ok when on duty meets required', () => {
    expect(cov({ demand: [d(R1, 1)], assignments: [a('a', R1)], intervals: [iv('a')] })).toMatchObject({ status: 'ok', short: 0 });
  });
  it('required 0 is ok, not no_demand', () => {
    expect(cov({ demand: [d(R1, 0)] }).status).toBe('ok');
  });
  it('rostered but not punched is not on duty', () => {
    expect(cov({ demand: [d(R1, 1)], assignments: [a('a', R1)] })).toMatchObject({ status: 'short', onduty: 0, expected: 1 });
  });
  it('shortage clears only by a replacement on duty, not by assigning', () => {
    expect(cov({ demand: [d(R1, 1)], assignments: [a('a', R1, 1805), a('b', R1, 1802)] }).short).toBe(1);
  });
  it('counts open and closed intervals live at as_of; ignores 2103, ended, future', () => {
    const c = cov({ demand: [d(R1, 9)], assignments: ['a', 'b', 'c', 'd', 'e'].map((s) => a(s, R1)),
      intervals: [iv('a', 2101), iv('b', 2102, '2026-11-12T01:00:00Z', '2026-11-12T05:00:00Z'), iv('c', 2103),
                  iv('d', 2102, '2026-11-12T01:00:00Z', '2026-11-12T02:00:00Z'), iv('e', 2101, '2026-11-12T04:00:00Z')] });
    expect(c.onduty).toBe(2);
  });
  it('same staff with two intervals counts once', () => {
    const c = cov({ demand: [d(R1, 1)], assignments: [a('a', R1)], intervals: [iv('a'), iv('a', 2102, '2026-11-12T01:00:00Z', '2026-11-12T05:00:00Z')] });
    expect(c.onduty).toBe(1);
  });
  it('pending staff are shown, not on duty, and not double counted', () => {
    const p = (s: string) => ({ post_ref: P, schedule_ref: SC, staff_ref: s });
    const c = cov({ demand: [d(R1, 2)], assignments: [a('a', R1), a('b', R1)], intervals: [iv('a')], pending: [p('a'), p('b'), p('b')] });
    expect(c).toMatchObject({ onduty: 1, pending_approval: 1, short: 1 });
  });
  it('sums short by role and merges duplicate demand rows', () => {
    const c = cov({ demand: [d(R2, 1), d(R1, 1), d(R1, 1)], assignments: [a('a', R1), a('b', R2)], intervals: [iv('b')] });
    expect(c.by_role).toEqual([{ role_ref: R1, required: 2, onduty: 0, short: 2 }, { role_ref: R2, required: 1, onduty: 1, short: 0 }]);
    expect(c).toMatchObject({ required: 3, short: 2, status: 'short' });
  });
  it('is deterministic and ignores input order', () => {
    const i = { demand: [d(R1, 2)], assignments: [a('a', R2), a('a', R1)], intervals: [iv('a')] };
    expect(cov(i)).toEqual(cov(i));
    expect(cov(i).by_role).toEqual([{ role_ref: R1, required: 2, onduty: 1, short: 1 }]);
    expect(cov({ ...i, assignments: [a('a', R1), a('a', R2)] })).toEqual(cov(i));
  });

  it('rows of another post or schedule are not counted', () => {
    const c = cov({
      demand: [d(R1, 2), d(R1, 9, 1, 'post-2'), d(R1, 9, 1, P, 'sched-2')],
      assignments: [a('a', R1), a('x', R1, 1802, 1, 'post-2'), a('y', R1, 1802, 1, P, 'sched-2')],
      intervals: [iv('a'), iv('x', 2101, undefined, null, 'post-2', SC), iv('y', 2101, undefined, null, P, 'sched-2'), iv('z', 2101, undefined, null, P, null)],
      pending: [{ post_ref: 'post-2', schedule_ref: SC, staff_ref: 'q' }] });
    expect(c).toMatchObject({ status: 'short', required: 2, onduty: 1, expected: 1, short: 1, pending_approval: 0 });
  });
  it('demand only at another post is no_demand here', () => {
    expect(cov({ demand: [d(R1, 3, 1, 'post-2')] }).status).toBe('no_demand');
  });
  it('an interval with no schedule is not on duty for any schedule', () => {
    expect(cov({ demand: [d(R1, 1)], assignments: [a('a', R1)], intervals: [iv('a', 2101, undefined, null, P, null)] })).toMatchObject({ onduty: 0, short: 1 });
  });

  it('mobile-only demand is not_applicable (Q7)', () => {
    const c = cov({ demand: [d(RM, 5, 2)], assignments: [a('m', RM, 1802, 2)], intervals: [iv('m')] });
    expect(c).toMatchObject({ status: 'not_applicable', required: null, short: null, by_role: [], onduty: 0, not_applicable_roles: [RM] });
  });
  it('mixed demand: mobile left out, site-bound still judged', () => {
    const c = cov({ demand: [d(R1, 1), d(RM, 5, 2)], assignments: [a('a', R1), a('m', RM, 1802, 2)], intervals: [iv('m')] });
    expect(c).toMatchObject({ status: 'short', required: 1, onduty: 0, expected: 1, short: 1, not_applicable_roles: [RM] });
  });

  describe('on-break is not on duty', () => {
    const one = { demand: [d(R1, 1)], assignments: [a('a', R1)], intervals: [iv('a')] };
    it('a break_start inside the live interval takes the person off duty', () => {
      const c = cov({ ...one, breaks: [br('a', 3, '2026-11-12T03:10:00Z')] });
      expect(c).toMatchObject({ status: 'short', onduty: 0, on_break: 1, short: 1 });
      expect(c.by_role).toEqual([{ role_ref: R1, required: 1, onduty: 0, short: 1 }]);
    });
    it('a later accepted break_end puts the person back on duty', () => {
      const c = cov({ ...one, breaks: [br('a', 3, '2026-11-12T03:10:00Z'), br('a', 4, '2026-11-12T03:20:00Z')] });
      expect(c).toMatchObject({ status: 'ok', onduty: 1, on_break: 0 });
    });
    it('a break_end that is only pending does not return the person to duty', () => {
      expect(cov({ ...one, breaks: [br('a', 3, '2026-11-12T03:10:00Z'), br('a', 4, '2026-11-12T03:20:00Z', 2003)] })).toMatchObject({ onduty: 0, on_break: 1 });
    });
    it('a break_start that is only pending already counts as on break', () => {
      expect(cov({ ...one, breaks: [br('a', 3, '2026-11-12T03:10:00Z', 2003)] })).toMatchObject({ onduty: 0, on_break: 1 });
    });
    it('declined and superseded break events are ignored', () => {
      expect(cov({ ...one, breaks: [br('a', 3, '2026-11-12T03:10:00Z', 2005), br('a', 3, '2026-11-12T03:11:00Z', 2006)] })).toMatchObject({ onduty: 1, on_break: 0 });
    });
    it('a break after as_of is not yet a break', () => {
      expect(cov({ ...one, breaks: [br('a', 3, '2026-11-12T03:40:00Z')] })).toMatchObject({ onduty: 1, on_break: 0 });
    });
    it('a break from before the live interval started is ignored', () => {
      expect(cov({ ...one, breaks: [br('a', 3, '2026-11-12T02:00:00Z')] })).toMatchObject({ onduty: 1, on_break: 0 });
    });
    it('break_start and break_end at the same instant: on break', () => {
      expect(cov({ ...one, breaks: [br('a', 4, '2026-11-12T03:10:00Z'), br('a', 3, '2026-11-12T03:10:00Z')] })).toMatchObject({ onduty: 0, on_break: 1 });
    });
    it('a break event of someone not on a live interval counts for nothing', () => {
      expect(cov({ ...one, breaks: [br('zz', 3, '2026-11-12T03:10:00Z')] })).toMatchObject({ onduty: 1, on_break: 0 });
    });
    it('classifyPresence takes no role: every live interval is on_duty or on_break', () => {
      const m = classifyPresence({ intervals: [iv('a'), iv('m')], breaks: [br('a', 3, '2026-11-12T03:10:00Z', 2003)], as_of: T0 });
      expect([...m].map(([s, v]) => [s, v.presence, v.break_started_at])).toEqual([['a', 'on_break', '2026-11-12T03:10:00Z'], ['m', 'on_duty', null]]);
    });
    it('on-break staff are not also pending', () => {
      const c = cov({ ...one, breaks: [br('a', 3, '2026-11-12T03:10:00Z')], pending: [{ post_ref: P, schedule_ref: SC, staff_ref: 'a' }] });
      expect(c).toMatchObject({ on_break: 1, pending_approval: 0 });
    });
  });
});

describe('lateLists', () => {
  const A = (n: string, start: string, state = 1802) => ({ assignment_ref: 'as-' + n, staff_ref: n, state, planned_start: start });
  const S = '2026-11-12T03:00:00Z';
  it('grace unset returns setting_missing with empty lists', () => {
    expect(lateLists({ assignments: [A('a', S)], punched: [], as_of: T0, late_grace_minutes: undefined }))
      .toEqual({ status: 'setting_missing', missing: ['late_grace'], yet_to_login: [], late: [] });
  });
  it('splits at start + grace; boundary is late', () => {
    const r = lateLists({ assignments: [A('a', S), A('b', S)], punched: [], as_of: '2026-11-12T03:15:00Z', late_grace_minutes: 15 });
    if (r.status !== 'ok') throw new Error('expected ok');
    expect(r.late.map((e) => e.staff_ref)).toEqual(['a', 'b']); expect(r.late[0].late_minutes).toBe(15); expect(r.yet_to_login).toEqual([]);
    const r2 = lateLists({ assignments: [A('a', S)], punched: [], as_of: '2026-11-12T03:14:59Z', late_grace_minutes: 15 });
    if (r2.status !== 'ok') throw new Error('expected ok');
    expect(r2.late).toEqual([]); expect(r2.yet_to_login[0].late_minutes).toBe(14);
  });
  it('before shift start: yet_to_login with late_minutes 0', () => {
    const r = lateLists({ assignments: [A('a', S)], punched: [], as_of: '2026-11-12T02:00:00Z', late_grace_minutes: 15 });
    if (r.status !== 'ok') throw new Error('expected ok');
    expect(r.yet_to_login[0].late_minutes).toBe(0);
  });
  it('punched staff and non-confirmed assignments are on neither list', () => {
    const r = lateLists({ assignments: [A('a', S), A('b', S), A('c', S, 1805), A('d', S, 1803)], punched: ['a'], as_of: T0, late_grace_minutes: 15 });
    if (r.status !== 'ok') throw new Error('expected ok');
    expect(r.late.map((e) => e.staff_ref)).toEqual(['b']);
  });
  it('lists sort by planned_start then staff_ref', () => {
    const r = lateLists({ assignments: [A('z', '2026-11-12T02:00:00Z'), A('b', S), A('a', S)], punched: [], as_of: T0, late_grace_minutes: 0 });
    if (r.status !== 'ok') throw new Error('expected ok');
    expect(r.late.map((e) => e.staff_ref)).toEqual(['z', 'a', 'b']);
  });
});
