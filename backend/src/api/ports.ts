// What the route layer needs from the modules. C09 writes no domain table. The integrator fills each slot with the owner's API.
import type { AssignOut, AssignmentRow, Coverage, Ended, ShiftAt } from '../modules/coverage';
import type { SyncBatch, SyncResponse } from '../modules/history/types';
import type { Tx } from '../modules/platform/audit';
import type { ReportRunView } from '../modules/reporting';
import type {
  ActivateBody, AttendanceExportBody, AdminCreateBody, AdminRoleBody, AdminScopeBody, ApiRole, CorrectionCreate, CorrectionDecisionResponse, CorrectionReason,
  CorrectionRow, DayCloseBody, DayCloseCounts, DayCloseResponse, DayCloseRow, DayMarkRow, ExceptionDetail, ExceptionList, ExceptionQuery,
  ExceptionRow, Instant, LocalDate, MediaStored, PhoneUnlockBody, Principal, ReasonBody, ReopenResponse, ResolveBody, ResolveResponse, Scope,
  Session, SetPasswordBody, SyncConflictRow, TodayResponse, Uuid, WebSignInBody,
} from '../shared/wire';

import type { AssignBody, EndAssignmentBody } from '../shared/wire';

export type { Tx };
/** The signed-in token (C14 wire.ts, C03 authenticate). The modules get a Principal (wire.ts) built from it and the scope. */
export type { Session };
/** A C11 queue answer: a refusal before any write, or the body. A refusal after a write is thrown, never returned. */
export type QueueResult<T> = { ok: true; body: T } | { ok: false; status: number; code: string; message: string };
/** Who acted, and through which call. via lands in audit_entry.via, request_id in audit_entry.request_id. */
export interface Act { actor: Uuid; actor_role: ApiRole; via: string; request_id: Uuid | null }

/** The owner role a route's transaction starts as (rule 3: one DB role per module; bind.ts TX_ROLE).
 *  'dayledger': fo_dayledger (E09, E18, E19, E21, E22 write C07 tables). 'roster': fo_roster (E28 writes `assignment` through C08).
 *  'identity': fo_identity (E01, E31, E33, E34, E50 to E58 write C03 tables, sessions included).
 *  'reporting': fo_reporting (E23 writes report_run through C17, 0008 section 12).
 *  All four are members of fo_appender, so the api_idempotency row commits in the same transaction as the write.
 *  'config': fo_config (org, region, branch, post, schedule, setting). 'onboarding': fo_onboarding (E04, E10 to E12, E14, E15).
 *  'read': fo_reader. A port of another owner switches role inside the same transaction (bind.ts asOwner). */
export type TxKind = 'dayledger' | 'roster' | 'identity' | 'reporting' | 'config' | 'onboarding' | 'attendance' | 'read';   // 'attendance': fo_attendance, the location trail (0010)

export interface Ports {
  now(): Instant;
  /** the blob provider's signer (a short-lived GET link for a stored file); absent: image links stay null */
  signUrl?: (media_ref: Uuid) => Promise<string | null>;
  // identity (C03)
  authenticate(authorization: string | undefined): Promise<Session | null>;
  scopeFor(s: Session): Promise<Scope>;                // C03 loadActor(...).scope, bound in bind.ts
  canReopen(tx: Tx, s: Session): Promise<boolean>;     // C03 canReopen(tx, actor), key day_close.reopen, bound in bind.ts
  places: {
    postBranch(tx: Tx, post_ref: Uuid): Promise<{ branch_ref: Uuid } | null>;                          // config read: post.branch_ref
    staffPlaces(tx: Tx, staff_ref: Uuid): Promise<{ branch_refs: Uuid[]; post_refs: Uuid[] } | null>; // identity read
  };
  /** Runs fn in one transaction as the TxKind's owner role (bind.ts makeWithTx). On any throw it rolls back and rethrows the same error. */
  withTx<T>(kind: TxKind, fn: (tx: Tx) => Promise<T>): Promise<T>;

  today(tx: Tx, who: { staff_ref: Uuid; device_ref: Uuid }): Promise<TodayResponse>;             // E05: bind.ts bindToday (C08 todayFor; device_ref for ack_through_seq)
  sync(auth: { device_ref: Uuid; staff_ref: Uuid }, batch: SyncBatch): Promise<SyncResponse>;   // E06: history processBatch (C02)
  media: { store(a: { media_id: Uuid; staff_ref: Uuid; sha256: string; bytes: Buffer }): Promise<MediaStored> }; // E07
  coverage(tx: Tx, k: ShiftAt): Promise<Coverage>;                                               // E38: coverage getCoverage (C08)
  // roster (C08, the only writer of `assignment`, rule 12 item 38). bind.ts bindRoster. Runs as fo_roster.
  roster: {
    get(tx: Tx, assignment_ref: Uuid): Promise<AssignmentRow | null>;                            // C08 getAssignment
    assign(tx: Tx, act: Act, b: AssignBody): Promise<AssignOut>;                                 // E28 POST /v1/assignments: C08 assign
    end(tx: Tx, act: Act, assignment_ref: Uuid, b: EndAssignmentBody): Promise<Ended>;          // E28 POST .../cancel: C08 endAssignment
  };

  // dayledger (C07). Each writes its own tables and audit rows on the tx it is given.
  corrections: {
    get(tx: Tx, id: Uuid): Promise<CorrectionRow | null>;
    create(tx: Tx, act: Act, c: CorrectionCreate): Promise<CorrectionRow>;
    decide(tx: Tx, act: Act, c: CorrectionRow, d: { decision: 'approve' | 'reject'; reason_text: string }): Promise<CorrectionDecisionResponse>;
  };
  // supervisor exception queue (C11 modules/dayledger/queue), bound in bind.ts bindQueue. C11 checks scope, self-action and kind.
  exceptions: {
    list(tx: Tx, p: Principal, q: ExceptionQuery): Promise<QueueResult<ExceptionList>>;
    detail(tx: Tx, p: Principal, id: Uuid): Promise<QueueResult<Omit<ExceptionDetail, 'staff_card' | 'assigned_to_name'>>>;
    resolve(tx: Tx, p: Principal, id: Uuid, b: ResolveBody, request_id: Uuid | null): Promise<QueueResult<ResolveResponse>>;
  };
  dayClose: {
    get(tx: Tx, id: Uuid): Promise<DayCloseRow | null>;
    preview(tx: Tx, q: { date: LocalDate; branch_ref: Uuid }): Promise<{ counts: DayCloseCounts; open_exceptions: ExceptionRow[]; day_close: DayCloseRow | null; period_exported: boolean }>;
    close(tx: Tx, act: Act, b: DayCloseBody): Promise<DayCloseResponse | { ok: false; code: string; open: ExceptionRow[] }>;
    reopen(tx: Tx, act: Act, d: DayCloseRow, reason_text: string): Promise<ReopenResponse>;
  };
  // reporting (C17). E23 runs as fo_reporting. A refusal is returned as its code; nothing is written then.
  reports: {
    exportAttendance(tx: Tx, act: Act, b: AttendanceExportBody): Promise<
      { ok: true; replay: boolean; run: ReportRunView } | { ok: false; code: string; details?: { open_dates: LocalDate[] } }>;
  };
  feed: { subscribe(scope: Scope, write: (chunk: string) => void): () => void };                // E39: the FeedHub below
}

/** A C03 handler's answer (identity routes.ts Res): an HTTP status and a JSON body, the C09 error envelope on a refusal. */
export interface HandlerRes { status: number; body: unknown }
/** The third argument of buildRoutes. bind.ts bindExtras gives the real owners, so C15's Ports needs no new member; tests pass fakes.
 *  identity: C03 sessions, sign-in, phone and admin handlers, each run on the request transaction (fo_identity).
 *  dayLedger: C07 reads for E47 to E49, run on the read transaction. rangeMax is C07 DAY_MARK_RANGE_MAX. */
export interface RouteExtras {
  identity: {
    signIn(tx: Tx, b: WebSignInBody): Promise<HandlerRes>;                                       // E31
    setPassword(tx: Tx, b: SetPasswordBody): Promise<HandlerRes>;                                // E50
    activate(tx: Tx, b: ActivateBody): Promise<HandlerRes>;                                      // E01
    unlock(tx: Tx, b: PhoneUnlockBody): Promise<HandlerRes>;                                     // E51
    signOut(tx: Tx, authorization: string | undefined): Promise<HandlerRes>;                    // E52
    pinReset(tx: Tx, s: Session, request_id: Uuid, staff_ref: Uuid, b: ReasonBody): Promise<HandlerRes>;     // E34
    deviceReset(tx: Tx, s: Session, request_id: Uuid, device_ref: Uuid, b: ReasonBody): Promise<HandlerRes>; // E33
    createAdmin(tx: Tx, s: Session, request_id: Uuid, b: AdminCreateBody): Promise<HandlerRes>;               // E53
    setAdminRole(tx: Tx, s: Session, request_id: Uuid, admin_id: Uuid, b: AdminRoleBody): Promise<HandlerRes>;   // E54
    setAdminScope(tx: Tx, s: Session, request_id: Uuid, admin_id: Uuid, b: AdminScopeBody): Promise<HandlerRes>; // E55
    endAdmin(tx: Tx, s: Session, request_id: Uuid, admin_id: Uuid, b: ReasonBody): Promise<HandlerRes>;          // E56
    resetWebSignIn(tx: Tx, s: Session, request_id: Uuid, admin_id: Uuid, b: ReasonBody): Promise<HandlerRes>;    // E57
    unlockWebSignIn(tx: Tx, s: Session, request_id: Uuid, admin_id: Uuid, b: ReasonBody): Promise<HandlerRes>;   // E58
  };
  dayLedger: {
    rangeMax: number;
    correctionReasons(tx: Tx, a: { branch_ref: Uuid; at: Instant }): Promise<CorrectionReason[]>;                     // E47
    syncConflicts(tx: Tx, a: { branch_ref: Uuid; date: LocalDate }): Promise<SyncConflictRow[]>;                    // E48
    dayMarksFor(tx: Tx, a: { staff_ref: Uuid; branch_ref: Uuid; from: LocalDate; to: LocalDate }): Promise<DayMarkRow[]>; // E49
  };
}
