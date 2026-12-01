// Pure rules of the exception queue (A1: code, no model, no clock, no I/O). lld 8.2 table. Codes come from C01 (rule 5).
import { actionAllowed, OPEN_EXCEPTION_STATES } from './actions';
import {
  ATTENDANCE_EVENT_STATE as EV, AUDIT_REASON, CORRECTION_KIND as CK, CORRECTION_REASON, EXCEPTION_ITEM_STATE as EXC, EXCEPTION_KIND as K,
  EXCEPTION_RESOLUTION as RES,
} from '../../../shared/state-codes';
import { reasonText } from '../rules';
import type { Fail, ProposedValue, QueueResolveBody, ResolveBody, Scope, Uuid } from './types';

export const fail = (status: number, code: string, message: string): Fail => ({ ok: false, status, code, message });
export const isOpen = (state: number) => (OPEN_EXCEPTION_STATES as readonly number[]).includes(state);

// Scope (rule 9 item 8): a row is in scope when its post or its branch is listed. A row with neither is visible to `all` only.
export function inScope(s: Scope, t: { branch_ref: Uuid | null; post_ref: Uuid | null }): boolean {
  if (s.all) return true;
  return (t.post_ref !== null && s.post_refs.includes(t.post_ref)) || (t.branch_ref !== null && s.branch_refs.includes(t.branch_ref));
}

export type Work = 'event_approve' | 'event_decline' | 'correction' | 'none';
export interface Plan {
  ok: true;
  exception_to: number;            // state after. Same as before for mark_coming from 4202.
  resolution: number | null;       // lld 8.2; decline_event names none, so null (open point 1)
  work: Work;
  extend_due: boolean;
  audit_reason: number;            // audit_entry.reason_code, derived from the action
  terminal: boolean;               // sets resolved_by / resolved_at
}

export function planResolve(kind: number, state: number, b: ResolveBody): Plan | Fail {
  if (!b.reason_text || b.reason_text.trim() === '') return fail(422, 'reason_required', 'reason_text is required for every action');
  if (!isOpen(state)) return fail(409, 'not_open', 'exception is already closed');
  if (!actionAllowed(b.action, kind)) return fail(422, 'action_not_valid_for_kind', `${b.action} does not apply to kind ${kind}`);
  const base = { ok: true as const, extend_due: false, terminal: false, work: 'none' as Work };
  switch (b.action) {
    case 'approve_event':
      return { ...base, work: 'event_approve', exception_to: EXC.resolved, resolution: RES.approved, audit_reason: AUDIT_REASON.manager_approve, terminal: true };
    case 'decline_event':
      return { ...base, work: 'event_decline', exception_to: EXC.resolved, resolution: null, audit_reason: AUDIT_REASON.manager_decline, terminal: true };
    case 'apply_correction': {
      if (!b.correction) return fail(422, 'correction_required', 'apply_correction needs a correction');
      // a missed punch adds an in or out; a failed or late-synced event is re-timed or voided
      // a late login has no punch yet: the worker did come, so the fix adds the missing check-in
      const ok: number[] = kind === K.missed_punch ? [CK.add_missed_in, CK.add_missed_out] : kind === K.late_login ? [CK.add_missed_in] : [CK.change_time, CK.void];
      if (!ok.includes(b.correction.kind)) return fail(422, 'correction_kind_not_allowed', `correction kind ${b.correction.kind} does not fit exception kind ${kind}`);
      return { ...base, work: 'correction', exception_to: EXC.resolved, resolution: RES.corrected, audit_reason: AUDIT_REASON.correction_applied, terminal: true };
    }
    case 'mark_coming':
      return { ...base, extend_due: true, exception_to: state === EXC.raised ? EXC.open : state, resolution: RES.marked_coming, audit_reason: AUDIT_REASON.other };
    case 'mark_absent':
      return { ...base, exception_to: EXC.resolved, resolution: RES.marked_absent, audit_reason: AUDIT_REASON.other, terminal: true };
    case 'mark_excused':
      return { ...base, exception_to: EXC.resolved, resolution: RES.marked_excused, audit_reason: AUDIT_REASON.other, terminal: true };
    case 'dismiss':
      return { ...base, exception_to: EXC.dismissed, resolution: RES.dismissed, audit_reason: AUDIT_REASON.other, terminal: true };
    case 'reassign':   // 0009: hand the item to another person; it stays open (raised becomes open)
      return { ...base, exception_to: state === EXC.raised ? EXC.open : state, resolution: null, audit_reason: AUDIT_REASON.other };
    case 'record_cause':   // 0009: "record cause and action": a note on the open item, no state change
      return { ...base, exception_to: state, resolution: null, audit_reason: AUDIT_REASON.other };
    case 'escalate':
      if (state === EXC.escalated) return fail(409, 'already_escalated', 'exception is already escalated');
      return { ...base, exception_to: EXC.escalated, resolution: RES.escalated, audit_reason: AUDIT_REASON.other };
    default:
      return fail(422, 'unknown_action', 'unknown action');
  }
}

/**
 * K15: the reason text of an E18 call. request_reason is a CORRECTION_REASON code and only goes with apply_correction. A pick other than
 * `other` with no typed text gives the pick's word (C07 reasonText, the same rule C07 correct applies), so a supervisor may pick and send.
 */
export function resolveReason(b: QueueResolveBody): { text: string; request_reason: number | null } | Fail {
  const pick = b.request_reason ?? null;
  if (pick !== null) {
    if (!(Object.values(CORRECTION_REASON) as number[]).includes(pick)) return fail(422, 'bad_request_reason', 'request_reason is not a correction reason');
    if (b.action !== 'apply_correction') return fail(422, 'request_reason_not_allowed', 'request_reason goes with apply_correction only');
  }
  return { text: reasonText(pick, b.reason_text ?? ''), request_reason: pick };
}

const isUtcInstant = (s: unknown): s is string => typeof s === 'string' && /Z$/.test(s) && !Number.isNaN(Date.parse(s));

// Shape check for a correction (lld 8.2 E09). Kind 4 comes only from approve_event.
export function validateCorrection(c: { kind: number; target_event_ref: string | null; proposed_value?: ProposedValue | null }): Fail | null {
  if (!(Object.values(CK) as number[]).includes(c.kind)) return fail(422, 'bad_kind', 'unknown correction kind');
  const add = c.kind === CK.add_missed_in || c.kind === CK.add_missed_out;
  if (!add && !c.target_event_ref) return fail(422, 'target_required', 'this kind needs target_event_ref');
  if ((add || c.kind === CK.change_time) && !isUtcInstant(c.proposed_value?.effective_at))
    return fail(422, 'effective_at_required', 'proposed_value.effective_at must be an RFC 3339 UTC instant');
  // attendance_event.post_ref and branch_ref are NOT NULL. Kinds 1 and 2 have no target to copy them from.
  if (add && !c.proposed_value?.post_ref) return fail(422, 'post_required', 'proposed_value.post_ref is required');
  return null;
}

// Which event state a correction kind may act on (lld 8.2 E19). Kinds 1 and 2 have no target.
export function targetStateOk(kind: number, state: number): boolean {
  if (kind === CK.change_time) return state === EV.accepted || state === EV.pending_approval;   // a held punch can be re-timed
  if (kind === CK.approve_failed_check) return state === EV.pending_approval;
  if (kind === CK.void) return state === EV.pending_approval || state === EV.accepted;
  return false;
}

// Audit reason for a correction kind (A1: derived, never taken from the client).
export const correctionReason = (kind: number): number =>
  kind === CK.approve_failed_check ? AUDIT_REASON.manager_approve : kind === CK.void ? AUDIT_REASON.void : AUDIT_REASON.correction_applied;

// New due time for mark_coming: later of (current due, now) plus the setting. Minutes are integers.
export function extendedDue(dueBy: string | null, now: string, minutes: number): string {
  const base = Math.max(dueBy ? Date.parse(dueBy) : 0, Date.parse(now));
  return new Date(base + minutes * 60_000).toISOString();
}

// K02: an open item escalates `after_min` past its due-by (ADM-13). With no due-by (exception_due_minutes unset) it counts from raised_at.
export function escalatesAt(row: { raised_at: string; due_by: string | null }, after_min: number): string {
  return new Date(Date.parse(row.due_by ?? row.raised_at) + after_min * 60_000).toISOString();
}
export const ESCALATION_ROLES: readonly string[] = ['ops_head', 'owner'];   // the ADM-13 options
/** Raw setting values to a rule. Anything else (unset, negative, a role outside ADM-13) is null: the item is not escalated. */
export function toEscalationRule(after: unknown, role: unknown): { after_min: number; to_role: 'ops_head' | 'owner' } | null {
  if (!Number.isInteger(after) || (after as number) < 0 || typeof role !== 'string' || !ESCALATION_ROLES.includes(role)) return null;
  return { after_min: after as number, to_role: role as 'ops_head' | 'owner' };
}
