import { describe, expect, it } from 'vitest';
import {
  anyInScope, inScope, isInstant, isLocalDate, isSelfAction, validateCorrectionCreate, validateCoverageQuery, validateDayClose,
  validateAttendanceExport, validateDecision, validateExceptionQuery, validateResolveBody,
} from '../src/api/rules';
import { AUDIT_REASON, CORRECTION_KIND, EXCEPTION_ITEM_STATE, EXCEPTION_KIND } from '../src/shared/state-codes';

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const goodCorrection = (o: Record<string, unknown> = {}) => ({
  staff_ref: U(1), kind: CORRECTION_KIND.add_missed_out, proposed_value: { effective_at: '2026-11-12T13:02:00Z' },
  reason_code: AUDIT_REASON.other, reason_text: 'forgot to tap out', ...o,
});

describe('formats', () => {
  it('isLocalDate accepts a real date and rejects 30 February', () => {
    expect(isLocalDate('2026-11-12')).toBe(true);
    expect(isLocalDate('2026-02-30')).toBe(false);
    expect(isLocalDate('2026-13-45')).toBe(false);   // toISOString() throws RangeError on an invalid Date: must be a clean false, not a 500
    expect(isLocalDate('0000-00-00')).toBe(false);
  });
  it('isInstant needs the Z', () => {
    expect(isInstant('2026-11-12T03:30:00Z')).toBe(true);
    expect(isInstant('2026-11-12T03:30:00+05:30')).toBe(false);
  });
});

describe('scope (branch and post) and self-action', () => {
  const s = { all: false as const, branch_refs: [U(10)], post_refs: [U(20)] };
  it('inScope: all, branch match, post match, and no target', () => {
    expect(inScope({ all: true }, {})).toBe(true);
    expect(inScope(s, { branch_ref: U(10) })).toBe(true);
    expect(inScope(s, { post_ref: U(20) })).toBe(true);
    expect(inScope(s, { branch_ref: U(11), post_ref: U(21) })).toBe(false);
    expect(inScope(s, {})).toBe(false);
  });
  it('anyInScope: one place of the staff member is enough', () => {
    expect(anyInScope(s, { branch_refs: [U(11)], post_refs: [U(20)] })).toBe(true);
    expect(anyInScope(s, { branch_refs: [U(11)], post_refs: [] })).toBe(false);
  });
  it('isSelfAction is false when the item has no staff', () => {
    expect(isSelfAction(U(1), U(1))).toBe(true);
    expect(isSelfAction(U(1), null)).toBe(false);
  });
});

describe('E09 validateCorrectionCreate', () => {
  it('refuses kinds 4 and 5', () => {
    expect(validateCorrectionCreate(goodCorrection({ kind: CORRECTION_KIND.approve_failed_check }))).toMatchObject({ ok: false, code: 'kind_not_allowed' });
    expect(validateCorrectionCreate(goodCorrection({ kind: CORRECTION_KIND.void }))).toMatchObject({ ok: false, code: 'kind_not_allowed' });
  });
  it('kind 3 needs a target', () => {
    expect(validateCorrectionCreate(goodCorrection({ kind: CORRECTION_KIND.change_time }))).toMatchObject({ ok: false, details: { field: 'target_event_ref' } });
  });
  it('missing reason_text is reason_required', () => {
    expect(validateCorrectionCreate(goodCorrection({ reason_text: '  ' }))).toMatchObject({ ok: false, code: 'reason_required' });
  });
  it('a good kind 2 request defaults apply to false and keeps only effective_at, post_ref and schedule_ref', () => {
    const r = validateCorrectionCreate(goodCorrection({ proposed_value: { effective_at: '2026-11-12T13:02:00Z', post_ref: U(20), other: U(9) } }));
    expect(r).toMatchObject({ ok: true, value: { kind: CORRECTION_KIND.add_missed_out, apply: false, target_event_ref: null } });
    expect(r.ok && r.value.proposed_value).toEqual({ effective_at: '2026-11-12T13:02:00Z', post_ref: U(20) });
  });
});

describe('E18 validateResolveBody (shape only; C11 checks action against kind)', () => {
  const body = (o: Record<string, unknown>) => ({ action: 'dismiss', reason_text: 'checked', ...o });
  it('an unknown action is refused', () => {
    expect(validateResolveBody(body({ action: 'approve_all' }))).toMatchObject({ ok: false, details: { field: 'action' } });
  });
  it('every action needs reason_text', () => {
    expect(validateResolveBody(body({ reason_text: '' }))).toMatchObject({ ok: false, code: 'reason_required' });
  });
  it('dismiss passes as is, with no reason_code invented', () => {
    expect(validateResolveBody(body({}))).toEqual({ ok: true, value: { action: 'dismiss', reason_text: 'checked' } });
  });
  it('apply_correction keeps kind and only the known proposed_value fields', () => {
    const r = validateResolveBody(body({ action: 'apply_correction', correction: { kind: CORRECTION_KIND.change_time, proposed_value: { effective_at: '2026-11-12T13:02:00Z', other: 1 } } }));
    expect(r).toEqual({ ok: true, value: { action: 'apply_correction', reason_text: 'checked', correction: { kind: CORRECTION_KIND.change_time, proposed_value: { effective_at: '2026-11-12T13:02:00Z' } } } });
  });
  it('correction kind 4 and a bad post_ref are refused', () => {
    expect(validateResolveBody(body({ action: 'apply_correction', correction: { kind: CORRECTION_KIND.approve_failed_check } }))).toMatchObject({ ok: false, details: { field: 'correction.kind' } });
    expect(validateResolveBody(body({ action: 'apply_correction', correction: { kind: 1, proposed_value: { post_ref: 'x' } } }))).toMatchObject({ ok: false, details: { field: 'correction.proposed_value.post_ref' } });
  });
});

describe('E19, E21, E16, E38 validators', () => {
  it('validateDecision rejects an unknown decision and a missing reason', () => {
    expect(validateDecision({ decision: 'maybe', reason_text: 'x' })).toMatchObject({ ok: false });
    expect(validateDecision({ decision: 'approve' })).toMatchObject({ ok: false, code: 'reason_required' });
  });
  it('validateDayClose takes branch_ref, defaults carry to [] and demands a reason on each carried item', () => {
    expect(validateDayClose({ date: '2026-11-12', branch_ref: U(10) })).toMatchObject({ ok: true, value: { carry: [] } });
    expect(validateDayClose({ date: '2026-11-12', scope_ref: U(10) })).toMatchObject({ ok: false, details: { field: 'branch_ref' } });
    expect(validateDayClose({ date: '2026-11-12', branch_ref: U(10), carry: [{ exception_ref: U(7) }] })).toMatchObject({ ok: false, code: 'reason_required' });
  });
  it('validateExceptionQuery reads the kind and state sets from state-codes', () => {
    const q = `kind=${EXCEPTION_KIND.post_short}&state=${EXCEPTION_ITEM_STATE.open}&post_ref=${U(20)}`;
    expect(validateExceptionQuery(new URLSearchParams(q))).toMatchObject({ ok: true, value: { kind: EXCEPTION_KIND.post_short, state: EXCEPTION_ITEM_STATE.open, post_ref: U(20) } });
    expect(validateExceptionQuery(new URLSearchParams('kind=9'))).toMatchObject({ ok: false });
  });
  it('validateCoverageQuery needs post_ref, schedule_ref and a work_date', () => {
    expect(validateCoverageQuery(new URLSearchParams(`post_ref=${U(20)}&schedule_ref=${U(30)}&work_date=2026-11-12`))).toMatchObject({ ok: true });
    expect(validateCoverageQuery(new URLSearchParams(`post_ref=${U(20)}&schedule_ref=${U(30)}`))).toMatchObject({ ok: false, details: { field: 'work_date' } });
  });

  it('validateAttendanceExport (E23): branch and dates required, csv only, a carry or supersede needs its reason', () => {
    const b = { branch_ref: U(10), from: '2026-11-01', to: '2026-11-30' };
    expect(validateAttendanceExport(b)).toEqual({ ok: true, value: { ...b, format: 'csv', carry_open: null, supersede: null } });
    expect(validateAttendanceExport({ ...b, from: '2026-11-31' })).toMatchObject({ ok: false, details: { field: 'from' } });
    expect(validateAttendanceExport({ ...b, format: 'xlsx' })).toMatchObject({ ok: false, code: 'bad_format' });
    expect(validateAttendanceExport({ ...b, carry_open: { reason_text: ' ' } })).toMatchObject({ ok: false, code: 'reason_required' });
    expect(validateAttendanceExport({ ...b, supersede: { reason_text: 'wrong file' } })).toMatchObject({ ok: true, value: { supersede: { reason_text: 'wrong file' } } });
  });
});
