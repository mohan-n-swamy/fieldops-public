// Supervisor exception queue types. Columns are C01 schema.ts names (exception_item, attendance_event). No state code is declared here.
// Wire types are C09's (rule 11 item 5); the owner APIs are typed by their own exports (rule 11 items 1 and 2), so a drift fails tsc here.
import type { ExceptionAction, ExceptionItem, ProposedValue, ResolveBody, Scope } from '../../../shared/wire';
import type { CorrectArgs, isDayClosed, moveException } from '../index';
import type { moveEvent } from '../../attendance';

export type { ExceptionAction, ProposedValue, ResolveBody, Scope };
/** The E18 body C11 reads: wire ResolveBody plus K15 request_reason (a CORRECTION_REASON code, apply_correction only). The field is a
 *  hand-back to C14 wire.ts and C09 validation; the intersection still fits once ResolveBody carries it. */
export type QueueResolveBody = ResolveBody & { request_reason?: number | null };
export type ExceptionRow = ExceptionItem; // the E16 item, declared once in wire.ts
export type Uuid = string;
export type Instant = string; // RFC 3339 UTC (E4)

export interface Tx {
  query<T = any>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

// Roles that may call E16 to E18 (lld 8.3). A field worker never reaches this module.
export type ActorRole = 'owner' | 'ops_head' | 'supervisor';

// Built by C09 from the session. scope = branch ids and post ids (rule 9 item 8), or all for ops head and owner.
export interface Principal { actor_id: Uuid; actor_role: ActorRole; scope: Scope }
export interface Who { actor_id: Uuid; actor_role: ActorRole; via: string }

export interface Fail { ok: false; status: number; code: string; message: string }
export type Result<T> = { ok: true; body: T } | Fail;

export type CorrectionKind = 1 | 2 | 3 | 4 | 5; // C01 CORRECTION_KIND values

export interface EventRow {
  event_id: Uuid; staff_ref: Uuid; direction: 1 | 2 | 3 | 4; branch_ref: Uuid; post_ref: Uuid; schedule_ref: Uuid | null;
  effective_at: string; state: number;
}

// ---- Ports. C09 binds each to the owner module's API. C11 writes no row itself (rule 3, rule 8). ----

// C07 day-ledger API, exactly the rule 11 item 2 exports of modules/dayledger/index.ts. The only door to exception_item and correction.
// moveException: exception_item from `from` to `to` (to = from is a note: mark_coming) with a `state = from` guard, the audit row
// (entity 42, request_id) and the event_log row; false and nothing written when no row matched.
// correct: E09 with apply for kinds 1 to 5 (lld 8.2 E19): correction 2201 then 2202, the origin 2 event through C06 addCorrectionEvent,
// target moves through C06 moveEvent, intervals recomputed; ok:false only before its first write.
// isDayClosed: day close is per branch (rule 9 item 11); true when the branch's day holding `at` is in 4303.
// correct's refusal code is typed as a string here so a port stand-in may return any code; C07's CorrectFail union fits it.
export interface DayLedgerPort {
  moveException: typeof moveException;
  correct(tx: Tx, a: CorrectArgs): Promise<{ ok: true; correction_id: Uuid; state: number; resulting_event_ref: Uuid | null } | { ok: false; code: string }>;
  isDayClosed: typeof isDayClosed;
  /** C07 recomputeForEvent: derive the day again after an event changed state (a declined check-in must show its orphan break or check-out as a missed punch at once). Optional: a stand-in may omit it. */
  recompute?(tx: Tx, a: { staff_ref: Uuid; post_ref: Uuid; schedule_ref: Uuid | null; effective_at: string; who: Who }): Promise<unknown>;
}

// C06 attendance API, exactly the rule 11 item 1 export of modules/attendance/index.ts. Runs as fo_attendance; PunchError on a bad arrow.
export interface AttendancePort { moveEvent: typeof moveEvent }

export interface OvertimePort {
  // The overtime module (S3) is the only writer of overtime_record. C11 checks scope and self-action, then delegates.
  // overtime_record has no post column; the module derives branch and post from its interval_refs.
  peek(tx: Tx, ot_ref: Uuid): Promise<{ staff_ref: Uuid; branch_ref: Uuid; post_ref: Uuid } | null>;
  decide(tx: Tx, p: Principal, i: OtDecision): Promise<Result<unknown>>;
}
export interface OtDecision {
  ot_ref: Uuid; decision: 'approve' | 'partly_approve' | 'reject';
  approved_minutes?: number; reason_text: string; request_id: Uuid | null;
}

export interface Deps {
  now(): Date;
  dayledger: DayLedgerPort;                                                     // C07
  attendance: AttendancePort;                                                   // C06
  // setting row exception_due_minutes, effective at `at`, branch scope then org (rule 6). null = not set (open key).
  dueMinutes(tx: Tx, a: { branch_ref: Uuid | null; at: Instant }): Promise<number | null>;
  signSelfieUrl?: (media_ref: Uuid) => Promise<string | null>;                  // NEEDS_LIVE_WIRE: storage signer
  overtime?: OvertimePort;                                                      // S3. absent = not built
}

// ---- K02: escalation of an exception left open past its due-by (lld 7.5). Settings exception_escalate_after_min and
// exception_escalate_to_role (seeded owner defaults 30 and ops_head, schema request R8). A job calls escalateOverdue; C09 mounts nothing.
export type EscalationRole = 'ops_head' | 'owner';
export interface EscalationRule { after_min: number; to_role: EscalationRole }
export interface EscalationDeps {
  now(): Date;
  moveException: DayLedgerPort['moveException'];                                // C07, the only door to exception_item
  // the two settings in force at `at` (the item's raised_at: an open item keeps the rule it was raised under). null = unset or invalid.
  rule(tx: Tx, a: { branch_ref: Uuid | null; at: Instant }): Promise<EscalationRule | null>;   // production: repo readEscalationRule
  actor(tx: Tx): Promise<Uuid>;                                                 // production: C02 systemActor(tx, 'dayledger')
}
