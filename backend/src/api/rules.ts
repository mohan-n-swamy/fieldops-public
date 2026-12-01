// Pure rules for the S1 attendance API (A1). No database, no clock, no I/O.
// Sources: lld.md 4.2 (reason codes), 8 (self-action, scope), 8.2 (E09, E18, E19, E21, E22), 8.3 (permissions).
import {
  ASSIGNMENT_SOURCE, AUDIT_REASON, CORRECTION_KIND, CORRECTION_REASON, CORRECTION_STATE, DAY_CLOSE_STATE, DEVICE_PLATFORM, EXCEPTION_ITEM_STATE,
  EXCEPTION_KIND,
} from '../shared/state-codes';
import { REASON_TEXT_REQUIRED } from '../modules/platform/audit';
import type {
  ActivateBody, AdminCreateBody, AdminRoleBody, AdminScope, AdminScopeBody, ApiRole, AssignBody, AttendanceExportBody, CorrectionCreate, CorrectionDecisionBody,
  DayCloseBody, EndAssignmentBody, ExceptionQuery, QueueAction, LocalDate, PhoneUnlockBody, ReasonBody, ReopenBody, ResolveBody, Scope,
  SetPasswordBody, Uuid, WebSignInBody,
} from '../shared/wire';

export type Check<T> = { ok: true; value: T } | { ok: false; code: string; message: string; details: Record<string, unknown> };
export const ok = <T>(value: T): Check<T> => ({ ok: true, value });
export const bad = (field: string, message: string, code = 'validation_failed'): Check<never> =>
  ({ ok: false, code, message, details: { field } });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
export const isUuid = (v: unknown): v is Uuid => typeof v === 'string' && UUID.test(v);
export const isInstant = (v: unknown): v is string => typeof v === 'string' && INSTANT.test(v) && !Number.isNaN(Date.parse(v));
export const isLocalDate = (v: unknown): v is LocalDate =>
  typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
export const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
export const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
export const text = (v: unknown): string | null => (typeof v === 'string' && v.trim().length > 0 ? v.trim() : null);
export const oneOf = (set: Record<string, number>) => { const vals = new Set(Object.values(set)); return (n: number) => vals.has(n); };

// ---- who may call what (lld 8.3). Role names only: the permission-key names are C03's. ----
// E47 to E58 are new ids (lld 8.1 stops at E37, C09 has E38 and E39, C12 E41 to E46; E40 is left unused).
export type RouteId = 'E02' | 'E03' | 'E04' | 'E08' | 'E10' | 'E11' | 'E12' | 'E13' | 'E14' | 'E15' | 'E24' | 'E25' | 'E26' | 'E27' | 'E29' | 'E30' | 'E32' | 'E35' | 'E36' | 'E37'
  | 'E83' | 'E84' | 'E85' | 'E86' | 'E87' | 'E88' | 'E89' | 'E59' | 'E60' | 'E61' | 'E62' | 'E63' | 'E64' | 'E65' | 'E66' | 'E67' | 'E68' | 'E69' | 'E70' | 'E71' | 'E72' | 'E73' | 'E74' | 'E75' | 'E76' | 'E77' | 'E78' | 'E79' | 'E80' | 'E81' | 'E82'
  | 'E05' | 'E06' | 'E07' | 'E09' | 'E16' | 'E17' | 'E18' | 'E19' | 'E20' | 'E21' | 'E22' | 'E23' | 'E28' | 'E33' | 'E34' | 'E38' | 'E39'
  | 'E47' | 'E48' | 'E49' | 'E52' | 'E53' | 'E54' | 'E55' | 'E56' | 'E57' | 'E58'
  | 'E90' | 'E91' | 'E92' | 'E93' | 'E94' | 'E95' | 'E96' | 'E97' | 'E98' | 'E99' | 'E100' | 'E101' | 'E102' | 'E103' | 'E104' | 'E105' | 'E106' | 'E107' | 'E108'
  | 'E109' | 'E110' | 'E111' | 'E112' | 'E113' | 'E114' | 'E115' | 'E116' | 'E117'
  | 'E118' | 'E119' | 'E120' | 'E121' | 'E122' | 'E123' | 'E124' | 'E125' | 'E126' | 'E127' | 'E128' | 'E129' | 'E130';
/** Routes that run with no session (they mint one, or set the password a session needs): E01 activate, E31 web sign-in,
 *  E50 set password from a one-time link, E51 PIN unlock. No Idempotency-Key and no api_idempotency row: their bodies carry secrets. */
export type PublicRouteId = 'E01' | 'E31' | 'E50' | 'E51';
const ALL: ApiRole[] = ['field_worker', 'supervisor', 'ops_head', 'owner'];
const SUPERVISOR_UP: ApiRole[] = ['supervisor', 'ops_head', 'owner'];
const OPS_UP: ApiRole[] = ['ops_head', 'owner'];
export const ROUTE_ROLES: Record<RouteId, ApiRole[]> = {
  E05: ALL, E06: ALL, E07: ALL, E09: ALL,
  E16: SUPERVISOR_UP, E17: SUPERVISOR_UP, E18: SUPERVISOR_UP, E19: SUPERVISOR_UP,
  E20: OPS_UP, E21: OPS_UP, E22: OPS_UP,
  E23: OPS_UP, // lld 8.1: ops head and owner; C03 seeds the permission key E23 for both (C17 R-D7)
  E28: SUPERVISOR_UP, // lld 8.3: supervisor (own scope) and ops head; the owner holds every call
  E33: OPS_UP, E34: OPS_UP, // lld 8.3: ops head; C03 checks the permission keys E33 and E34
  E38: SUPERVISOR_UP, E39: SUPERVISOR_UP,
  E47: ALL, E48: OPS_UP, E49: ALL, // correction reasons (FA-03, SUP-02), sync conflicts (ADM-16 day close), day marks (FA-03 self, SUP-04, REP-02)
  // pass 6: mounted C03 and C05 handlers keep their own ALLOW/authorize checks; these are the outer role gates (lld 8.1 roles)
  E02: ALL, E03: ALL, E04: ALL, E10: ALL, E11: ALL, E12: ['field_worker', 'supervisor', 'ops_head', 'owner'], E13: OPS_UP, E14: OPS_UP, E15: OPS_UP,
  E08: ALL, E24: OPS_UP, E25: OPS_UP, E26: OPS_UP, E27: OPS_UP, E29: SUPERVISOR_UP, E30: SUPERVISOR_UP,
  E32: OPS_UP,                     // C03 authorize('E32') admits the owner only
  E35: SUPERVISOR_UP, E36: OPS_UP, E37: ['owner'],
  E59: OPS_UP, E60: OPS_UP, E61: OPS_UP, E62: OPS_UP, E63: OPS_UP, E64: ALL, // E64: a worker reads own template status only
  E65: SUPERVISOR_UP, E66: ALL, E67: SUPERVISOR_UP, E68: SUPERVISOR_UP, E69: SUPERVISOR_UP, E70: SUPERVISOR_UP, E71: SUPERVISOR_UP, E72: SUPERVISOR_UP,
  E83: OPS_UP, E84: OPS_UP, E85: OPS_UP, E86: SUPERVISOR_UP, E87: OPS_UP, E88: OPS_UP, E89: ALL,
  E73: OPS_UP, E74: OPS_UP, E75: OPS_UP, E76: OPS_UP, E77: SUPERVISOR_UP, E78: SUPERVISOR_UP, E79: OPS_UP, E80: OPS_UP, E81: ['owner'], E82: OPS_UP,
  E52: ALL,                        // sign-out
  // loop 2 (0009): privacy, plan, report centre, assignment lifecycle, batch and phone reads
  E90: OPS_UP, E91: OPS_UP, E92: OPS_UP, E93: OPS_UP, E94: ['owner'],
  E95: SUPERVISOR_UP, E96: OPS_UP, E97: OPS_UP, E98: SUPERVISOR_UP, E99: SUPERVISOR_UP, E100: SUPERVISOR_UP,
  E101: SUPERVISOR_UP, E102: SUPERVISOR_UP, E103: SUPERVISOR_UP, E104: SUPERVISOR_UP, E105: SUPERVISOR_UP, E106: SUPERVISOR_UP, E107: SUPERVISOR_UP, E108: OPS_UP,
  E109: SUPERVISOR_UP, E110: ALL, E111: ALL, E112: ALL, E113: ALL, E114: ALL, E115: OPS_UP, E116: OPS_UP, E117: SUPERVISOR_UP,
  // R10, R11 (0010): E118 to E121 manual KYC, E122 to E124 location trail, E125 to E127 notices in six languages
  E118: ALL, E119: OPS_UP, E120: OPS_UP, E121: OPS_UP, E122: ALL, E123: SUPERVISOR_UP, E124: ALL, E125: OPS_UP, E126: ALL, E127: OPS_UP, E128: OPS_UP, E129: OPS_UP, E130: SUPERVISOR_UP,   // track round: E130 movement summary of one person's day (same as E123). loop 4: E128 accept the enrolment photo as the face reference, E129 which required settings are not in force
  E53: OPS_UP, E54: OPS_UP, E55: OPS_UP, E56: OPS_UP, E57: OPS_UP, E58: OPS_UP, // ADM-11, S38: C03 also checks admin.manage and ops head limits
};

// ---- scope (rule 9 item 8: post ids and branch ids; lld 8: out-of-scope reads are 404) ----
export function inScope(s: Scope, t: { branch_ref?: Uuid | null; post_ref?: Uuid | null }): boolean {
  if (s.all) return true;
  return (!!t.branch_ref && s.branch_refs.includes(t.branch_ref)) || (!!t.post_ref && s.post_refs.includes(t.post_ref));
}
/** A report run or schedule is visible to a listed scope when it is a branch run (kind 2) in a scope branch or a post run (kind 3) at a scope post. */
export function reportInScope(s: Scope, r: { scope_kind: number; scope_ref: Uuid | null }): boolean {
  if (s.all) return true;
  return !!r.scope_ref && ((r.scope_kind === 2 && s.branch_refs.includes(r.scope_ref)) || (r.scope_kind === 3 && s.post_refs.includes(r.scope_ref)));
}
/** True when any of the places is in scope. Used for a staff member, who may sit at several posts. */
export const anyInScope = (s: Scope, p: { branch_refs: Uuid[]; post_refs: Uuid[] }): boolean =>
  s.all || p.branch_refs.some(b => inScope(s, { branch_ref: b })) || p.post_refs.some(x => inScope(s, { post_ref: x }));

// lld 8 "Self-action ban": the actor may not decide an item about themselves.
export const isSelfAction = (actor: Uuid, item_staff_ref: Uuid | null): boolean => item_staff_ref !== null && actor === item_staff_ref;

// ---- states this layer reads. Codes come from state-codes.ts; none is minted here. ----
export const CORRECTION_WAITING = CORRECTION_STATE.requested;
export const DAY_CLOSED = DAY_CLOSE_STATE.closed;

// ---- reasons (lld 4.2). The human-decision set is C02's REASON_TEXT_REQUIRED, the same set as the audit_entry CHECK. ----
function reason(b: Record<string, unknown>, fallback: number): Check<{ reason_code: number; reason_text: string }> {
  const reason_text = text(b.reason_text);
  if (!reason_text) return bad('reason_text', 'reason_text is required', 'reason_required');
  const reason_code = b.reason_code === undefined ? fallback : b.reason_code;
  if (!isInt(reason_code) || !REASON_TEXT_REQUIRED.has(reason_code)) return bad('reason_code', 'reason_code must be a human-decision code');
  return ok({ reason_code, reason_text });
}

// ---- E09 ----
const SELF_KINDS: readonly number[] = [CORRECTION_KIND.add_missed_in, CORRECTION_KIND.add_missed_out, CORRECTION_KIND.change_time];
export function validateCorrectionCreate(b: unknown): Check<CorrectionCreate> {
  if (!isObj(b)) return bad('body', 'body must be an object');
  if (!isUuid(b.staff_ref)) return bad('staff_ref', 'staff_ref must be a uuid');
  if (b.kind === CORRECTION_KIND.approve_failed_check || b.kind === CORRECTION_KIND.void) {
    return bad('kind', 'kinds 4 and 5 are made only by the exception resolve call', 'kind_not_allowed');
  }
  if (!isInt(b.kind) || !SELF_KINDS.includes(b.kind)) return bad('kind', 'kind must be 1, 2 or 3');
  const kind = b.kind;
  const target = b.target_event_ref ?? null;
  if (kind === CORRECTION_KIND.change_time && !isUuid(target)) return bad('target_event_ref', 'kind 3 needs target_event_ref');
  if (kind !== CORRECTION_KIND.change_time && target !== null) return bad('target_event_ref', 'kinds 1 and 2 take no target_event_ref');
  const pv = b.proposed_value;
  if (!isObj(pv) || !isInstant(pv.effective_at)) return bad('proposed_value.effective_at', 'effective_at must be an RFC 3339 UTC instant');
  if (pv.post_ref !== undefined && !isUuid(pv.post_ref)) return bad('proposed_value.post_ref', 'post_ref must be a uuid');
  if (pv.schedule_ref !== undefined && !isUuid(pv.schedule_ref)) return bad('proposed_value.schedule_ref', 'schedule_ref must be a uuid');
  // K15: the pick the worker made on FA-03. With a pick other than `other`, typed text may be empty (C07 reasonText uses the pick's word).
  const rr = b.request_reason;
  if (rr !== undefined && rr !== null && !(isInt(rr) && isCorrectionReason(rr))) return bad('request_reason', 'request_reason must be a CORRECTION_REASON code');
  const picked = isInt(rr) && rr !== CORRECTION_REASON.other;
  const r = picked && text(b.reason_text) === null ? ok({ reason_code: AUDIT_REASON.other, reason_text: '' }) : reason(b, AUDIT_REASON.other);
  if (!r.ok) return r;
  if (b.apply !== undefined && typeof b.apply !== 'boolean') return bad('apply', 'apply must be true or false');
  return ok({
    staff_ref: b.staff_ref, kind, target_event_ref: target as Uuid | null,
    proposed_value: {
      effective_at: pv.effective_at,
      ...(isUuid(pv.post_ref) ? { post_ref: pv.post_ref } : {}),
      ...(isUuid(pv.schedule_ref) ? { schedule_ref: pv.schedule_ref } : {}),
    },
    reason_code: r.value.reason_code, reason_text: r.value.reason_text, apply: b.apply === true,
    ...(isInt(rr) ? { request_reason: rr } : {}),
  });
}

// ---- E18: body shape only (trust boundary). C11 planResolve checks the action against the exception kind and state. ----
const isCorrectionReason = oneOf(CORRECTION_REASON);
const ACTIONS: readonly QueueAction[] = ['approve_event', 'decline_event', 'apply_correction', 'mark_coming', 'mark_absent', 'mark_excused', 'dismiss', 'escalate', 'reassign', 'record_cause'];
const RESOLVE_CORRECTION_KINDS: readonly number[] = [CORRECTION_KIND.add_missed_in, CORRECTION_KIND.add_missed_out, CORRECTION_KIND.change_time, CORRECTION_KIND.void];

export function validateResolveBody(b: unknown): Check<ResolveBody> {
  if (!isObj(b)) return bad('body', 'body must be an object');
  const action = b.action as QueueAction;
  if (typeof action !== 'string' || !ACTIONS.includes(action)) return bad('action', 'unknown action');
  if (b.reason_code !== undefined && !isInt(b.reason_code)) return bad('reason_code', 'reason_code must be an integer');
  // K15: the reason the supervisor picked on SUP-02, one of CORRECTION_REASON. C11 checks it goes with apply_correction and passes it to C07.
  if (b.request_reason !== undefined && b.request_reason !== null && !(isInt(b.request_reason) && isCorrectionReason(b.request_reason))) {
    return bad('request_reason', 'request_reason must be a CORRECTION_REASON code');
  }
  // Typed text is required, except with a pick other than `other`: C07 then uses the pick's word (C07 reasonText, C11 resolveReason).
  const picked = isInt(b.request_reason) && b.request_reason !== CORRECTION_REASON.other;
  let reason_text = text(b.reason_text) ?? (picked ? '' : null);
  if (action === 'record_cause') {   // the cause and the action taken are the reason
    const cause = text(b.cause_text), act = text(b.action_text);
    if (!cause) return bad('cause_text', 'cause_text is required', 'reason_required');
    if (!act) return bad('action_text', 'action_text is required', 'reason_required');
    reason_text = `cause: ${cause}. action: ${act}`;
  }
  if (reason_text === null) return bad('reason_text', 'reason_text is required', 'reason_required');
  if (action === 'reassign' && !isUuid(b.assigned_to)) return bad('assigned_to', 'assigned_to must be a staff uuid');
  const out: ResolveBody = {
    action, reason_text, ...(action === 'reassign' ? { assigned_to: b.assigned_to as string } : {}), ...(isInt(b.reason_code) ? { reason_code: b.reason_code } : {}), ...(isInt(b.request_reason) ? { request_reason: b.request_reason } : {}),
  };
  if (b.correction === undefined || b.correction === null) return ok(out);
  const c = b.correction;
  if (!isObj(c) || !isInt(c.kind) || !RESOLVE_CORRECTION_KINDS.includes(c.kind)) return bad('correction.kind', 'correction.kind must be 1, 2, 3 or 5');
  const pv = c.proposed_value;
  if (pv === undefined || pv === null) return ok({ ...out, correction: { kind: c.kind as 1 | 2 | 3 | 5, proposed_value: null } });
  if (!isObj(pv)) return bad('correction.proposed_value', 'proposed_value must be an object');
  if (pv.effective_at !== undefined && !isInstant(pv.effective_at)) return bad('correction.proposed_value.effective_at', 'effective_at must be an RFC 3339 UTC instant');
  if (pv.post_ref !== undefined && !isUuid(pv.post_ref)) return bad('correction.proposed_value.post_ref', 'post_ref must be a uuid');
  if (pv.schedule_ref !== undefined && !isUuid(pv.schedule_ref)) return bad('correction.proposed_value.schedule_ref', 'schedule_ref must be a uuid');
  return ok({ ...out, correction: { kind: c.kind as 1 | 2 | 3 | 5, proposed_value: {
    ...(isInstant(pv.effective_at) ? { effective_at: pv.effective_at } : {}),
    ...(isUuid(pv.post_ref) ? { post_ref: pv.post_ref } : {}),
    ...(isUuid(pv.schedule_ref) ? { schedule_ref: pv.schedule_ref } : {}),
  } } });
}

// ---- E19 ----
export function validateDecision(b: unknown): Check<CorrectionDecisionBody> {
  if (!isObj(b)) return bad('body', 'body must be an object');
  if (b.decision !== 'approve' && b.decision !== 'reject') return bad('decision', 'decision must be approve or reject');
  const reason_text = text(b.reason_text);
  if (!reason_text) return bad('reason_text', 'reason_text is required', 'reason_required');
  return ok({ decision: b.decision, reason_text });
}

// ---- E20, E21, E22 (day close is scoped to a branch, rule 9 item 11) ----
export function validateDayCloseQuery(q: URLSearchParams): Check<{ date: LocalDate; branch_ref: Uuid }> {
  const date = q.get('date'), branch_ref = q.get('branch_ref');
  if (!isLocalDate(date)) return bad('date', 'date must be YYYY-MM-DD');
  if (!isUuid(branch_ref)) return bad('branch_ref', 'branch_ref must be a uuid');
  return ok({ date, branch_ref });
}
export function validateDayClose(b: unknown): Check<DayCloseBody> {
  if (!isObj(b)) return bad('body', 'body must be an object');
  if (!isLocalDate(b.date)) return bad('date', 'date must be YYYY-MM-DD');
  if (!isUuid(b.branch_ref)) return bad('branch_ref', 'branch_ref must be a uuid');
  const raw = b.carry === undefined ? [] : b.carry;
  if (!Array.isArray(raw)) return bad('carry', 'carry must be a list');
  const carry: DayCloseBody['carry'] = [];
  for (const [i, c] of raw.entries()) {
    if (!isObj(c) || !isUuid(c.exception_ref)) return bad(`carry[${i}].exception_ref`, 'exception_ref must be a uuid');
    const reason_text = text(c.reason_text);
    if (!reason_text) return bad(`carry[${i}].reason_text`, 'reason_text is required', 'reason_required');
    carry.push({ exception_ref: c.exception_ref, reason_text });
  }
  return ok({ date: b.date, branch_ref: b.branch_ref, carry });
}
export function validateReopen(b: unknown): Check<ReopenBody> {
  if (!isObj(b)) return bad('body', 'body must be an object');
  const reason_text = text(b.reason_text);
  if (!reason_text) return bad('reason_text', 'reason_text is required', 'reason_required');
  return ok({ reason_text });
}

// ---- E16, E38 ----
const isExceptionKind = oneOf(EXCEPTION_KIND);
const isExceptionState = oneOf(EXCEPTION_ITEM_STATE);
export function validateExceptionQuery(q: URLSearchParams): Check<ExceptionQuery> {
  const out: ExceptionQuery = {};
  const kind = q.get('kind'), state = q.get('state'), branch = q.get('branch_ref'), post = q.get('post_ref'), cursor = q.get('cursor');
  if (kind !== null) { const n = Number(kind); if (!isExceptionKind(n)) return bad('kind', 'kind is not an exception kind'); out.kind = n; }
  if (state !== null) { const n = Number(state); if (!isExceptionState(n)) return bad('state', 'state is not an exception state'); out.state = n; }
  if (branch !== null) { if (!isUuid(branch)) return bad('branch_ref', 'branch_ref must be a uuid'); out.branch_ref = branch; }
  if (post !== null) { if (!isUuid(post)) return bad('post_ref', 'post_ref must be a uuid'); out.post_ref = post; }
  if (cursor !== null && cursor !== '') out.cursor = cursor;
  return ok(out);
}
export function validateCoverageQuery(q: URLSearchParams): Check<{ post_ref: Uuid; schedule_ref: Uuid; work_date: LocalDate }> {
  const post_ref = q.get('post_ref'), schedule_ref = q.get('schedule_ref'), work_date = q.get('work_date');
  if (!isUuid(post_ref)) return bad('post_ref', 'post_ref must be a uuid');
  if (!isUuid(schedule_ref)) return bad('schedule_ref', 'schedule_ref must be a uuid');
  if (!isLocalDate(work_date)) return bad('work_date', 'work_date must be YYYY-MM-DD');
  return ok({ post_ref, schedule_ref, work_date });
}

// ---- E28 roster (C08 assign and endAssignment). The body types are C14's (wire.ts, BACKEND-CONTRACT rule 13). ----
const isSource = oneOf(ASSIGNMENT_SOURCE);
const optUuid = (v: unknown): v is Uuid | null | undefined => v === undefined || v === null || isUuid(v);
export function validateAssign(b: unknown): Check<AssignBody> {
  if (!isObj(b)) return bad('body', 'body must be an object');
  for (const k of ['staff_ref', 'post_ref', 'schedule_ref', 'role_ref'] as const) if (!isUuid(b[k])) return bad(k, `${k} must be a uuid`);
  if (!isLocalDate(b.valid_from)) return bad('valid_from', 'valid_from must be YYYY-MM-DD');
  if (b.valid_to !== undefined && b.valid_to !== null && !isLocalDate(b.valid_to)) return bad('valid_to', 'valid_to must be YYYY-MM-DD or null');
  const source = b.source === undefined ? ASSIGNMENT_SOURCE.manual : b.source;
  if (!isInt(source) || !isSource(source)) return bad('source', 'source must be an assignment source');
  if (!optUuid(b.replaces_assignment_ref)) return bad('replaces_assignment_ref', 'replaces_assignment_ref must be a uuid');
  if (!optUuid(b.ends_assignment_ref)) return bad('ends_assignment_ref', 'ends_assignment_ref must be a uuid');
  if (b.reason_text !== undefined && b.reason_text !== null && typeof b.reason_text !== 'string') return bad('reason_text', 'reason_text must be text');
  if (b.propose !== undefined && typeof b.propose !== 'boolean') return bad('propose', 'propose must be true or false');
  return ok({
    ...(b.propose === true ? { propose: true } : {}),
    staff_ref: b.staff_ref as Uuid, post_ref: b.post_ref as Uuid, schedule_ref: b.schedule_ref as Uuid, role_ref: b.role_ref as Uuid,
    valid_from: b.valid_from, valid_to: (b.valid_to ?? null) as LocalDate | null, source,
    replaces_assignment_ref: (b.replaces_assignment_ref ?? null) as Uuid | null, ends_assignment_ref: (b.ends_assignment_ref ?? null) as Uuid | null,
    reason_text: text(b.reason_text),
  });
}
/** K06: an end always carries a human-decision reason code and text. */
export function validateEndAssignment(b: unknown): Check<EndAssignmentBody> {
  if (!isObj(b)) return bad('body', 'body must be an object');
  if (!isLocalDate(b.end_date)) return bad('end_date', 'end_date must be YYYY-MM-DD (the last day in force)');
  const r = reason(b, AUDIT_REASON.other);
  if (!r.ok) return r;
  return ok({ end_date: b.end_date, ...r.value });
}

// ---- E23: the payroll export (C17 checks the period rules: at most 62 days, csv only, reasons) ----
export function validateAttendanceExport(b: unknown): Check<AttendanceExportBody> {
  if (!isObj(b)) return bad('body', 'body must be an object');
  if (!isUuid(b.branch_ref)) return bad('branch_ref', 'branch_ref must be a uuid');
  if (!isLocalDate(b.from)) return bad('from', 'from must be YYYY-MM-DD');
  if (!isLocalDate(b.to)) return bad('to', 'to must be YYYY-MM-DD');
  if (b.format !== undefined && b.format !== 'csv') return bad('format', 'format must be csv', 'bad_format');
  const opt = (k: 'carry_open' | 'supersede'): Check<{ reason_text: string } | null> => {
    const v = b[k];
    if (v === undefined || v === null) return ok(null);
    const reason_text = isObj(v) ? text(v.reason_text) : null;
    return reason_text ? ok({ reason_text }) : bad(`${k}.reason_text`, 'reason_text is required', 'reason_required');
  };
  const carry_open = opt('carry_open'); if (!carry_open.ok) return carry_open;
  const supersede = opt('supersede'); if (!supersede.ok) return supersede;
  return ok({ branch_ref: b.branch_ref, from: b.from, to: b.to, format: 'csv', carry_open: carry_open.value, supersede: supersede.value });
}

// ---- E47 to E49: day-ledger reads ----
export function validateBranchQuery(q: URLSearchParams): Check<{ branch_ref: Uuid }> {
  const branch_ref = q.get('branch_ref');
  return isUuid(branch_ref) ? ok({ branch_ref }) : bad('branch_ref', 'branch_ref must be a uuid');
}
/** E49: one staff member, one branch (its time zone and settings), from and to inclusive, at most rangeMax days (C07 DAY_MARK_RANGE_MAX). */
export function validateDayMarksQuery(q: URLSearchParams, rangeMax: number): Check<{ staff_ref: Uuid; branch_ref: Uuid; from: LocalDate; to: LocalDate }> {
  const staff_ref = q.get('staff_ref'), branch_ref = q.get('branch_ref'), from = q.get('from'), to = q.get('to');
  if (!isUuid(staff_ref)) return bad('staff_ref', 'staff_ref must be a uuid');
  if (!isUuid(branch_ref)) return bad('branch_ref', 'branch_ref must be a uuid');
  if (!isLocalDate(from)) return bad('from', 'from must be YYYY-MM-DD');
  if (!isLocalDate(to)) return bad('to', 'to must be YYYY-MM-DD');
  if (to < from) return bad('to', 'to must not be before from');
  if ((Date.parse(to) - Date.parse(from)) / 86_400_000 + 1 > rangeMax) return bad('to', `at most ${rangeMax} days`, 'range_too_long');
  return ok({ staff_ref, branch_ref, from, to });
}

// ---- sign-in, activation and admin bodies (trust boundary; C03 checks the rules) ----
const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
const optStr = (v: unknown, max: number): v is string | null | undefined => v === undefined || v === null || str(v, max);
const isPlatform = oneOf(DEVICE_PLATFORM);
export function validateWebSignIn(b: unknown): Check<WebSignInBody> {
  if (!isObj(b)) return bad('body', 'body must be an object');
  if (!str(b.login_email, 320)) return bad('login_email', 'login_email is required');
  if (!str(b.password, 1024)) return bad('password', 'password is required');
  return ok({ login_email: b.login_email, password: b.password });
}
export function validateSetPassword(b: unknown): Check<SetPasswordBody> {
  if (!isObj(b)) return bad('body', 'body must be an object');
  if (!str(b.link_token, 128)) return bad('link_token', 'link_token is required');
  if (!str(b.password, 1024)) return bad('password', 'password is required');
  return ok({ link_token: b.link_token, password: b.password });
}
export function validateActivate(b: unknown): Check<ActivateBody> {
  if (!isObj(b)) return bad('body', 'body must be an object');
  if (!str(b.activation_code, 128)) return bad('activation_code', 'activation_code is required');
  if (!str(b.phone, 32)) return bad('phone', 'phone is required');
  if (!str(b.pin_verifier, 512)) return bad('pin_verifier', 'pin_verifier is required');
  const d = b.device;
  if (!isObj(d) || !isUuid(d.device_id)) return bad('device.device_id', 'device.device_id must be a uuid');
  if (!isInt(d.platform) || !isPlatform(d.platform)) return bad('device.platform', 'device.platform must be a DEVICE_PLATFORM code');
  if (!str(d.app_version, 64)) return bad('device.app_version', 'device.app_version is required');
  if (!optStr(d.model, 128)) return bad('device.model', 'device.model must be text or null');
  if (!optStr(d.language, 16)) return bad('device.language', 'device.language must be text or null');
  if (!optStr(b.attestation_token, 16_384)) return bad('attestation_token', 'attestation_token must be text or null');
  return ok({
    activation_code: b.activation_code, phone: b.phone, pin_verifier: b.pin_verifier, attestation_token: (b.attestation_token ?? null) as string | null,
    device: { device_id: d.device_id, platform: d.platform, app_version: d.app_version, model: (d.model ?? null) as string | null, language: (d.language ?? null) as string | null },
  });
}
export function validatePhoneUnlock(b: unknown): Check<PhoneUnlockBody> {
  if (!isObj(b)) return bad('body', 'body must be an object');
  if (!isUuid(b.device_ref)) return bad('device_ref', 'device_ref must be a uuid');
  if (!str(b.device_key, 128)) return bad('device_key', 'device_key is required');
  if (!str(b.pin_verifier, 512)) return bad('pin_verifier', 'pin_verifier is required');
  return ok({ device_ref: b.device_ref, device_key: b.device_key, pin_verifier: b.pin_verifier });
}
export function validateReasonBody(b: unknown): Check<ReasonBody> {
  if (!isObj(b)) return bad('body', 'body must be an object');
  const reason_text = text(b.reason_text);
  return reason_text ? ok({ reason_text }) : bad('reason_text', 'reason_text is required', 'reason_required');
}
const uuids = (v: unknown): v is Uuid[] => Array.isArray(v) && v.length <= 1_000 && v.every(isUuid);
function adminScope(v: unknown): AdminScope | null {
  if (!isObj(v)) return null;
  if (v.all === true) return { all: true };
  if (v.all !== false) return null;
  const r = v.region_refs ?? [], b = v.branch_refs ?? [], p = v.post_refs ?? [];
  return uuids(r) && uuids(b) && uuids(p) ? { all: false, region_refs: r, branch_refs: b, post_refs: p } : null;
}
export function validateAdminCreate(b: unknown): Check<AdminCreateBody> {
  if (!isObj(b)) return bad('body', 'body must be an object');
  if (!isUuid(b.staff_ref)) return bad('staff_ref', 'staff_ref must be a uuid');
  if (!isUuid(b.role_ref)) return bad('role_ref', 'role_ref must be a uuid');
  if (!str(b.login_email, 320)) return bad('login_email', 'login_email is required');
  if (!str(b.display_name, 200)) return bad('display_name', 'display_name is required');
  const scope = adminScope(b.scope);
  if (!scope) return bad('scope', 'scope must be {all: true} or {all: false, region_refs, branch_refs, post_refs}');
  if (b.confirm_replaces_field_role !== undefined && typeof b.confirm_replaces_field_role !== 'boolean') return bad('confirm_replaces_field_role', 'confirm_replaces_field_role must be true or false');
  return ok({ staff_ref: b.staff_ref, role_ref: b.role_ref, login_email: b.login_email, display_name: b.display_name, scope, ...(b.confirm_replaces_field_role === true ? { confirm_replaces_field_role: true } : {}) });
}
export function validateAdminRole(b: unknown): Check<AdminRoleBody> {
  if (!isObj(b)) return bad('body', 'body must be an object');
  if (!isUuid(b.role_ref)) return bad('role_ref', 'role_ref must be a uuid');
  const scope = adminScope(b.scope);
  if (!scope) return bad('scope', 'scope must be {all: true} or {all: false, region_refs, branch_refs, post_refs}');
  const r = validateReasonBody(b);
  return r.ok ? ok({ role_ref: b.role_ref, scope, reason_text: r.value.reason_text }) : r;
}
export function validateAdminScope(b: unknown): Check<AdminScopeBody> {
  if (!isObj(b)) return bad('body', 'body must be an object');
  const scope = adminScope(b.scope);
  if (!scope) return bad('scope', 'scope must be {all: true} or {all: false, region_refs, branch_refs, post_refs}');
  const r = validateReasonBody(b);
  return r.ok ? ok({ scope, reason_text: r.value.reason_text }) : r;
}

// ---- E06 / E07 ----
export function validateSyncShape(b: unknown): Check<{ device_ref: Uuid; device_sent_at: string; schema_version: number; events: unknown[] }> {
  if (!isObj(b)) return bad('body', 'body must be an object');
  if (!isUuid(b.device_ref)) return bad('device_ref', 'device_ref must be a uuid');
  if (!isInstant(b.device_sent_at)) return bad('device_sent_at', 'device_sent_at must be an RFC 3339 UTC instant');
  if (!isInt(b.schema_version) || b.schema_version < 1) return bad('schema_version', 'schema_version must be a positive integer');
  if (!Array.isArray(b.events)) return bad('events', 'events must be a list');
  return ok({ device_ref: b.device_ref, device_sent_at: b.device_sent_at, schema_version: b.schema_version, events: b.events });
}
export const isSha256Hex = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
