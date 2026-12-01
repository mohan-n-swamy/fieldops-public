import { describe, expect, it } from 'vitest';
import type { BoardShift, CoverageBoard } from '@backend/shared/wire';
import { coverageAnswer, coverageView } from './coverageModel';

const sh = (p: string, branch: string, phase: BoardShift['phase'], required: number, onduty: number, staff: BoardShift['staff'] = []): BoardShift => ({
  post_ref: p, post_name: p, branch_ref: branch, branch_name: branch, schedule_ref: 's', schedule_name: 'Day', work_date: '2026-11-11', planned_start: 'a', planned_end: 'b', phase,
  coverage: { status: required === 0 ? 'no_demand' : required > onduty ? 'short' : 'ok', required: required || null, onduty, expected: 0, pending_approval: 0, short: Math.max(0, required - onduty), by_role: [], on_break: 0, not_applicable_roles: [] },
  late: { status: 'ok', yet_to_login: [], late: [{ assignment_ref: 'x', staff_ref: 'w1', planned_start: 'a', late_minutes: 40 }] }, staff,
});
const board: CoverageBoard = { as_of: 'now', people: { w1: { staff_ref: 'w1', display_name: 'W1', employee_code: 'E', phone: '+91' } },
  shifts: [sh('P1', 'N', 'running', 10, 8, [{ staff_ref: 'w1', assignment_ref: 'x', status: 'late' }]), sh('P2', 'N', 'running', 10, 10), sh('P3', 'S', 'upcoming', 5, 0)] };

describe('SUP-01 coverage view', () => {
  it('counts only started shifts, short posts first, upcoming is no data', () => {
    const v = coverageView(board, null);
    expect(v.tiles).toMatchObject({ required: 20, onduty: 18, short: 2, short_posts: 1, late: 1, yet: 1 });
    expect(v.posts.map(p => [p.shift.post_name, p.state])).toEqual([['P1', 'short'], ['P2', 'full'], ['P3', 'nodata']]);
    expect(v.late[0]).toMatchObject({ late_minutes: 40 });
    expect(coverageAnswer(v)).toBe('1 post is short by 2 staff. 1 of the missing staff is late: call them first.');
  });
  it('the branch filter narrows every number', () => {
    expect(coverageView(board, 'S').tiles.required).toBe(0);
    expect(coverageAnswer(coverageView(board, 'S'))).toBe('No shift has started yet in my branches.');
  });
});
