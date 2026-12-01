import { describe, expect, it } from 'vitest';
import { branchStrength, leaveDayOutcome, leaveTotals, slotsOverlap } from '../src/modules/coverage';
import type { LeaveCoverageDay } from '../src/modules/coverage';

const slot = (days: number[], start_time: string, end_time: string, crosses_midnight = false) => ({ days, start_time, end_time, crosses_midnight });

describe('slotsOverlap', () => {
  it('same day, overlapping hours clash; touching ends do not', () => {
    expect(slotsOverlap(slot([1], '09:00:00', '17:00:00'), slot([1], '16:00:00', '20:00:00'))).toBe(true);
    expect(slotsOverlap(slot([1], '09:00:00', '17:00:00'), slot([1], '17:00:00', '20:00:00'))).toBe(false);
  });
  it('same hours on different days do not clash', () => {
    expect(slotsOverlap(slot([1, 2], '09:00', '17:00'), slot([3, 4], '09:00', '17:00'))).toBe(false);
  });
  it('a night shift clashes with the next morning', () => {
    expect(slotsOverlap(slot([1], '22:00', '06:00', true), slot([2], '05:00', '09:00'))).toBe(true);
    expect(slotsOverlap(slot([1], '22:00', '06:00', true), slot([2], '06:00', '09:00'))).toBe(false);
  });
  it('Sunday night wraps into Monday morning', () => {
    expect(slotsOverlap(slot([7], '22:00', '06:00', true), slot([1], '05:00', '09:00'))).toBe(true);
    expect(slotsOverlap(slot([1], '05:00', '09:00'), slot([7], '22:00', '06:00', true))).toBe(true);
  });
});

describe('branchStrength (K24)', () => {
  const k = { branch_ref: 'b', as_of: '2026-11-09T10:00:00Z', work_date: '2026-11-09', post_refs: ['p1', 'p2', 'p3'] };
  const d = (post_ref: string, role_ref: string, required: number, role_type: 1 | 2 = 1, sanctioned: number | null = null) =>
    ({ post_ref, schedule_ref: 's', role_ref, role_type, required, sanctioned });
  const a = (post_ref: string, role_ref: string, staff_ref: string) => ({ post_ref, schedule_ref: 's', role_ref, staff_ref });
  it('a surplus at one post does not hide a shortage at another', () => {
    const r = branchStrength(k, [d('p1', 'r', 2), d('p2', 'r', 1)], [a('p1', 'r', 'x'), a('p2', 'r', 'y'), a('p2', 'r', 'z')]);
    expect(r).toMatchObject({ required: 3, assigned: 3, gap: 1, posts: 3, posts_without_demand: 1, sanctioned: null });
  });
  it('mobile demand is left out and listed; assignments with no demand row are not counted', () => {
    const r = branchStrength(k, [d('p1', 'r', 1, 1, 2), d('p1', 'm', 5, 2)], [a('p1', 'm', 'q'), a('p3', 'r', 'w')]);
    expect(r).toMatchObject({ required: 1, assigned: 0, gap: 1, sanctioned: 2, not_applicable_roles: ['m'] });
  });
  it('no demand at all is required 0 with every post listed as without demand', () => {
    expect(branchStrength(k, [], [])).toMatchObject({ required: 0, gap: 0, posts_without_demand: 3 });
  });
});

describe('leave coverage (K13)', () => {
  it('a named cover wins, then spare at the post, else short by the gap', () => {
    expect(leaveDayOutcome({ role_type: 1, required: 2, others: 0, cover: { staff_ref: 'c', assignment_ref: 'ca' } }))
      .toEqual({ outcome: 'covered_by_person', cover_staff_ref: 'c', cover_assignment_ref: 'ca' });
    expect(leaveDayOutcome({ role_type: 1, required: 2, others: 3, cover: null })).toEqual({ outcome: 'covered_by_spare', spare: 1 });
    expect(leaveDayOutcome({ role_type: 1, required: 2, others: 2, cover: null })).toEqual({ outcome: 'covered_by_spare', spare: 0 });
    expect(leaveDayOutcome({ role_type: 1, required: 3, others: 1, cover: null })).toEqual({ outcome: 'short', short_by: 2 });
  });
  it('no demand row is no_demand, never covered; a mobile role is not_applicable', () => {
    expect(leaveDayOutcome({ role_type: 1, required: null, others: 0, cover: null })).toEqual({ outcome: 'no_demand' });
    expect(leaveDayOutcome({ role_type: 2, required: 4, others: 0, cover: null })).toEqual({ outcome: 'not_applicable' });
  });
  it('totals count short days once and sum short_by', () => {
    const day = (work_date: string, o: object) => ({ work_date, assignment_ref: 'a', post_ref: 'p', schedule_ref: 's', role_ref: 'r', ...o }) as LeaveCoverageDay;
    expect(leaveTotals([day('d1', { outcome: 'short', short_by: 1 }), day('d1', { outcome: 'short', short_by: 2 }), day('d2', { outcome: 'covered_by_spare', spare: 0 })]))
      .toEqual({ short_days: 1, short_total: 3 });
  });
});
