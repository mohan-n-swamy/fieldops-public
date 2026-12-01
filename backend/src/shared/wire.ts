// Wire types for the S1 attendance API. Created by C14 (rule 12 item 6); the shapes follow C09's routes (rule 9 item 9, rule 10 item 2, rule 11 item 5). C03, C09, C10 and C11 import these.
// Types only, no runtime code. Field names follow lld.md 8.2 with the R9 terms: no site, no shift (rule 9 item 11).
// State fields carry codes from backend/src/shared/state-codes.ts. None is declared here.
export type Uuid = string;
export type Instant = string;   // RFC 3339, UTC, ends in Z
export type LocalDate = string; // YYYY-MM-DD, local date in the branch time zone
export type ApiRole = 'owner' | 'ops_head' | 'supervisor' | 'field_worker';

export interface ErrorEnvelope { error: { code: string; message: string; details: Record<string, unknown> } }

/** Who a supervisor or client filter may see (rule 9 item 8, rule 11 item 5): post ids and branch ids. There is no site.
 *  C03, C10 and C11 import this type and declare no copy. A self-only caller (field worker) gets empty lists. */
export type Scope = { all: true } | { all: false; branch_refs: Uuid[]; post_refs: Uuid[] };
/** The caller as the modules see it (rule 11 item 5). C09 builds it from the session and C03's scope. */
export interface Principal { actor_id: Uuid; actor_role: ApiRole; scope: Scope }
/** Who a bearer token belongs to (C03 authenticate; C09 Ports.authenticate). device_ref is set for a phone session (field app). */
export interface Session { staff_ref: Uuid; role: ApiRole; device_ref: Uuid | null }

// ---- E05 GET /v1/me/today ----
/** The post fence, as stored in C01 post.lat_e6, post.lng_e6, post.geo_radius_m and read by C04 geo.ts:
 *  integer degrees x 1,000,000 (rule 11 item 5). */
export interface Fence { lat_e6: number; lng_e6: number; radius_m: number }
/** A break_start with no break_end yet (rule 10 item 3). started_at is C08 getPresence break_started_at. */
export interface OpenBreak { started_at: Instant }
/** Today's shift (rule 9 item 9, rule 10 item 2, rule 11 item 5). A shift is (schedule, work_date); there is no shift row. */
export interface TodayShift {
  branch: { branch_ref: Uuid; name: string };
  post: { post_ref: Uuid; name: string; fence: Fence };
  schedule_ref: Uuid;
  assignment_state: number;           // ASSIGNMENT_STATE
  assignment_ref: Uuid;               // the assignment row; the phone sends it with each punch
  work_date: LocalDate;
  planned_start: Instant; planned_end: Instant; // UTC: work_date + schedule start and end at branch.time_zone; the phone picks a shift by these
  open_break: OpenBreak | null;       // the open break in this shift's live interval, else null
}
export interface TodayResponse {
  server_now: Instant;
  staff: { staff_ref: Uuid; state: number; role_type: 1 | 2; role_ref: Uuid; face_required: boolean };
  /** setting geo_tolerance_m effective on the work date (C01 OPEN key). null while nobody has set it. */
  geo_tolerance_m: number | null;
  /** R10 (0010): seconds between two location fixes while on shift (setting location_capture_every_s, seeded 60); null with no shift today */
  location_capture_every_s?: number | null;
  shifts: TodayShift[];
  open_interval: { in_event_ref: Uuid; effective_at: Instant } | null;
  /** loop 4: on shift by the trail rule (the latest received, held or accepted punch decides). open_interval is null while a check-in is held; this is not. The phone starts and keeps its location recording on this. */
  duty_now?: 'on_duty' | 'on_break' | 'off';
  ack_through_seq: number;
  day?: TodayDay;   // breaks taken and time on shift today. Always sent since 0009; optional in the type so older fakes still compile
}

// ---- E07 PUT /v1/media/{media_id} ----
export interface MediaStored { media_id: Uuid; state: number /* MEDIA_ITEM_STATE */; stored_sha256: string; matches: boolean }

// ---- rows ----
export interface ProposedValue { effective_at?: Instant; post_ref?: Uuid; schedule_ref?: Uuid }
/** correction (C07 defines the table). */
export interface CorrectionRow {
  correction_id: Uuid; staff_ref: Uuid; target_event_ref: Uuid | null;
  kind: number /* CORRECTION_KIND */; proposed_value: ProposedValue | null;
  reason_code: number; reason_text: string; requested_by: Uuid; requested_at: Instant;
  decided_by: Uuid | null; decided_at: Instant | null; decision_note: string | null;
  resulting_event_ref: Uuid | null; inside_closed_day: boolean; state: number /* CORRECTION_STATE */;
}
/** One E16 item (rule 11 item 5): C01 exception_item columns. C11's queue returns it; the phone QueueItem is this type. */
export interface ExceptionItem {
  exception_id: Uuid; kind: number /* EXCEPTION_KIND */; severity: number /* EXCEPTION_SEVERITY */;
  staff_ref: Uuid | null; branch_ref: Uuid | null; post_ref: Uuid | null; schedule_ref: Uuid | null; source_ref: Uuid;
  raised_at: Instant; due_by: Instant | null; assigned_to: Uuid | null;
  resolution: number | null; state: number; // EXCEPTION_ITEM_STATE
  /** loop 4 (E16 list): DIRECTION of the punch behind a failed-check, sync-conflict or late-sync item: 1 check-in, 2 check-out, 3 break start, 4 break end. null for other kinds. Label "Check-in" only for 1. */
  direction?: 1 | 2 | 3 | 4 | null;
  /** R10 track round (E16 list and E17 detail): present on a kind 6 (geo_exit) item, read from the shift's stored points; null when the points are gone (retention, erase). Absent for other kinds. */
  exit?: GeoExit | null;
}
/** One exit from the post area. left_at: the first of the outside run. returned_at: the first of the inside run, or the start of the break, or the check-out; null while still_out. max_distance_m: farthest point from the post centre. */
export interface GeoExit { left_at: Instant; returned_at: Instant | null; still_out: boolean; max_distance_m: number }
/** exception_item with its resolution columns (day close lists). */
export interface ExceptionRow extends ExceptionItem { resolved_by: Uuid | null; resolved_at: Instant | null; resolution_note: string | null }
export interface DayCloseCounts { present: number; absent: number; leave: number; ot_flagged: number }
/** day_close (C07 defines the table). Day close is scoped to a branch (rule 9 item 11). */
export interface DayCloseRow {
  day_close_id: Uuid; date: LocalDate; branch_ref: Uuid; version: number;
  closed_at: Instant | null; closed_by: Uuid | null; counts_at_close: DayCloseCounts | null;
  open_exception_count: number | null; carried: Array<{ exception_ref: Uuid; reason: string }> | null;
  derivation_version: number; reopen_note: string | null; supersedes_day_close_ref: Uuid | null;
  state: number; // DAY_CLOSE_STATE
}
export interface EventRef { event_id: Uuid; state: number /* ATTENDANCE_EVENT_STATE */ }

// ---- E09 POST /v1/corrections ----
export interface CorrectionCreate {
  staff_ref: Uuid; kind: number /* CORRECTION_KIND 1, 2 or 3 */; target_event_ref: Uuid | null;
  proposed_value: { effective_at: Instant; post_ref?: Uuid; schedule_ref?: Uuid };
  reason_code: number; reason_text: string; apply: boolean;
  /** CORRECTION_REASON the worker picked on FA-03 (K15). With a pick other than 7 (other) reason_text may be empty: C07 uses the pick's word. */
  request_reason?: number;
}

// ---- E16, E17 (C11 queue) ----
export interface ExceptionQuery { kind?: number; state?: number; branch_ref?: Uuid; post_ref?: Uuid; cursor?: string }
/** E117: a person an exception may be handed to. */
export interface AssigneeRow { staff_ref: Uuid; display_name: string; employee_code: string }
export interface ExceptionList { items: ExceptionItem[]; next_cursor: string | null }
export interface ExceptionDetail {
  exception: ExceptionItem & { resolution_note: string | null };
  event: Record<string, unknown> | null; selfie_url: string | null; history: unknown[];
  /** 0009: the person behind the item (phone, device last seen, new-phone flag); null when the item names nobody or the card is out of scope. */
  staff_card: StaffCardView | null;
  /** Display name of the person the item is handed to (E18 reassign); null when nobody is. */
  assigned_to_name: string | null;
}

// ---- E18 (C11 queue) ----
export type ExceptionAction = 'approve_event' | 'decline_event' | 'apply_correction' | 'mark_coming'
  | 'mark_absent' | 'mark_excused' | 'dismiss' | 'escalate';
/** 0009: the two actions that keep the item open. Kept apart from ExceptionAction so a client that maps every ExceptionAction to a label still compiles. */
export type QueueAction = ExceptionAction | 'reassign' | 'record_cause';
/** The E18 body (rule 11 item 5). C11 takes the target event from the exception, so the body names none. */
export interface ResolveBody {
  action: QueueAction;
  reason_code?: number;               // accepted for the lld 8.2 shape; C11 derives the audit code from the action (A1)
  reason_text: string;                // required for every action
  request_reason?: number;            // CORRECTION_REASON picked on SUP-02 (K15); C09 passes it to C07 correct
  correction?: { kind: 1 | 2 | 3 | 5; proposed_value?: ProposedValue | null };
  assigned_to?: Uuid;                 // reassign: the staff member who now owns the item (0009)
  cause_text?: string; action_text?: string;   // record_cause: "record cause and action"; the server writes reason_text from them (0009)
}
export interface ResolveResponse {
  exception: { exception_id: Uuid; state: number; resolution: number | null };
  event?: EventRef; correction?: { correction_id: Uuid; state: number };
}

// ---- E19 ----
export interface CorrectionDecisionBody { decision: 'approve' | 'reject'; reason_text: string }
export interface CorrectionDecisionResponse { correction: CorrectionRow; event?: EventRef; day_close?: DayCloseRow }

// ---- E20, E21, E22 ----
/** period_exported: a live payroll export (C17 periodExported) covers this branch and date, so a late punch becomes an adjustment (lld 9.2 step 7). */
export interface DayClosePreview { date: LocalDate; branch_ref: Uuid; counts: DayCloseCounts; open_exceptions: ExceptionRow[]; day_close: DayCloseRow | null; period_exported: boolean }
export interface DayCloseBody { date: LocalDate; branch_ref: Uuid; carry: Array<{ exception_ref: Uuid; reason_text: string }> }
export interface DayCloseResponse { day_close: DayCloseRow; counts: DayCloseCounts }
export interface ReopenBody { reason_text: string }
// ---- E23 POST /v1/exports/attendance (lld 8.1): the payroll P/A export (C17 exportPayroll). The answer is C17 ReportRunView. ----
export interface AttendanceExportBody {
  branch_ref: Uuid; from: LocalDate; to: LocalDate; format?: 'csv';
  carry_open?: { reason_text: string } | null; supersede?: { reason_text: string } | null;
}
export interface ReopenResponse { previous: DayCloseRow; current: DayCloseRow }

// ---- E28 POST /v1/assignments and POST /v1/assignments/{id}/cancel (C08 assign, endAssignment; validated in C09 rules.ts) ----
export interface AssignBody {
  staff_ref: Uuid; post_ref: Uuid; schedule_ref: Uuid; role_ref: Uuid;
  valid_from: LocalDate; valid_to: LocalDate | null; source: number;
  replaces_assignment_ref: Uuid | null; ends_assignment_ref: Uuid | null; reason_text: string | null;
  propose?: boolean;   // store as proposed (state 1801); POST /assignments/{id}/confirm makes it live (1802)
}
export interface EndAssignmentBody { end_date: LocalDate; reason_code: number; reason_text: string }

// ---- E47 to E49: day-ledger reads (C07 correctionReasons, syncConflicts, dayMarksFor) ----
export interface CorrectionReason { code: number /* CORRECTION_REASON */; word: string }
export interface CorrectionReasonList { branch_ref: Uuid; reasons: CorrectionReason[] }
export interface SyncConflictRow { exception_id: Uuid; staff_ref: Uuid; state: number; kept_event_ref: Uuid; superseded_event_ref: Uuid | null; raised_at: Instant }
export interface SyncConflictList { branch_ref: Uuid; date: LocalDate; conflicts: SyncConflictRow[] }
export interface DayMarkRow { work_date: LocalDate; mark: number /* DAY_MARK */; stored: boolean; needs_correction: boolean; leave_request_ref: Uuid | null }
export interface DayMarkList { staff_ref: Uuid; branch_ref: Uuid; from: LocalDate; to: LocalDate; marks: DayMarkRow[] }

// ---- sign-in and sessions (C03; C09 E01, E31, E50, E51 with no session, E52 sign-out). Tokens travel in bodies and headers only. ----
export interface WebSignInBody { login_email: string; password: string }
export interface SetPasswordBody { link_token: string; password: string }
export interface DeviceInfo { device_id: Uuid; platform: number /* DEVICE_PLATFORM */; model: string | null; app_version: string; language: string | null }
/** E01 (lld 8.1): invite code, invited phone, the phone-derived PIN verifier, device info, attestation token. */
export interface ActivateBody { activation_code: string; phone: string; pin_verifier: string; device: DeviceInfo; attestation_token: string | null }
export interface PhoneUnlockBody { device_ref: Uuid; device_key: string; pin_verifier: string }
/** A minted session. The token is shown once; send it as `Authorization: Bearer <session_token>`. */
export interface SessionIssued { staff_ref: Uuid; session_token: string; expires_at: Instant }
/** What the phone needs from the server on E01 and E51 (owner default, phone contract): the values come from seeded settings, never from the app. null = the setting row is missing. */
export interface DeviceSettings { pin_length: number | null; sync_batch_max: number | null; sync_backoff: number[] | null; pin_max_failures: number | null }
/** The signed-in person as the phone shows them. role is the role_key (technician, sales, supervisor...). */
export interface StaffCard { staff_ref: Uuid; display_name: string; role: string | null; is_supervisor: boolean; preferred_language: string | null; branch_name: string | null }
/** E51 answer, and the base of E01's. */
export interface PhoneSessionIssued extends SessionIssued { device_settings: DeviceSettings; staff: StaffCard }
export interface ActivateResponse extends PhoneSessionIssued { device_ref: Uuid; device_key: string }

// ---- E33, E34, E53 to E58: phone reset and admin rows (C03 handlers). A secret in a response is null on an idempotent replay. ----
export interface ReasonBody { reason_text: string }
export interface ActivationIssued { staff_ref: Uuid; credential_id: Uuid; activation_code: string | null; expires_at: Instant; /** loop 4: 'first_issue' = the person never activated a PIN (label "Issue first activation code"); 'reset' = forgotten PIN or replaced phone */ kind: 'first_issue' | 'reset' }
export type AdminScope = { all: true } | { all: false; region_refs: Uuid[]; branch_refs: Uuid[]; post_refs: Uuid[] };
export interface AdminCreateBody { staff_ref: Uuid; login_email: string; display_name: string; role_ref: Uuid; scope: AdminScope; /** E53 answers 409 would_replace_field_role first, like E32 */ confirm_replaces_field_role?: boolean }
export interface AdminRoleBody { role_ref: Uuid; scope: AdminScope; reason_text: string }
export interface AdminScopeBody { scope: AdminScope; reason_text: string }

// ---- E38 GET /v1/coverage (C = Coverage from modules/coverage) ----
export interface CoverageReadResponse<C> { post_ref: Uuid; schedule_ref: Uuid; work_date: LocalDate; as_of: Instant; coverage: C }

// ---- E39 GET /v1/feed ----
/** One event_log row, as a nudge. The client re-reads E16 / E17 / E20 / E38 for the data. */
export interface FeedMessage {
  seq: number; kind: string; entity_type: number; entity_id: Uuid;
  staff_ref: Uuid | null; branch_ref: Uuid | null; post_ref: Uuid | null;
}

// ============================================================================================================================
// Pass 6 (server routes for the web screens). Every list answers Page<T> and takes ?limit= (1 to 200, default 50) and ?cursor=.
// Dates named *_date, valid_from/valid_to of an assignment, work_date, date, period_* are LocalDate text; every other time is an Instant.
// ============================================================================================================================
export interface Page<T> { items: T[]; next_cursor: string | null }

// ---- GET /v1/me (any signed-in caller; the web shell) ----
export interface MeResponse { staff_ref: Uuid; display_name: string; role_key: string; permission_keys: string[]; scope: Scope }

// ---- E08 GET /v1/me/hours?from=&to= (own worked time; FA-03) ----
export interface HoursInterval { interval_id: Uuid; work_date: LocalDate; start_at: Instant; end_at: Instant | null; worked_minutes: number | null; post_ref: Uuid; post_name: string;
  schedule_ref: Uuid | null; late_minutes: number | null; early_leave_minutes: number | null; state: number }
export interface HoursEvent { event_id: Uuid; direction: number; effective_at: Instant; post_ref: Uuid; state: number; offline: boolean }
export interface HoursResponse { staff_ref: Uuid; from: LocalDate; to: LocalDate; total_minutes: number; intervals: HoursInterval[]; events: HoursEvent[] }

// ---- E24 regions and branches (ADM-09) ----
export interface RegionBody { region_key: string; name: string; parent_region_ref?: Uuid | null; lead_supervisor_ref?: Uuid | null }
export interface RegionPatch { name?: string; parent_region_ref?: Uuid | null; lead_supervisor_ref?: Uuid | null; state?: number /* REGION_STATE */; reason_text?: string }
export interface RegionRow { region_id: Uuid; region_key: string; name: string; parent_region_ref: Uuid | null; lead_supervisor_ref: Uuid | null; state: number; branch_count: number }
export interface BranchBody { branch_code: string; name: string; region_ref?: Uuid | null; time_zone: string /* IANA, not editable later */; address?: string | null; notes?: string | null;
  client_label?: string | null; contract_label?: string | null; lat_e6?: number | null; lng_e6?: number | null; default_schedule_ref?: Uuid | null }
export interface BranchPatch { name?: string; region_ref?: Uuid | null; address?: string | null; notes?: string | null; state?: number /* BRANCH_STATE */; reason_text?: string;
  client_label?: string | null; contract_label?: string | null; lat_e6?: number | null; lng_e6?: number | null; default_schedule_ref?: Uuid | null }
export interface BranchRow { branch_id: Uuid; branch_code: string; name: string; region_ref: Uuid | null; region_name: string | null; time_zone: string; address: string | null; notes: string | null;
  state: number; total_posts: number; assigned_users: number;
  client_label: string | null; contract_label: string | null; lat_e6: number | null; lng_e6: number | null; default_schedule_ref: Uuid | null; default_schedule_name: string | null }
export interface BranchStrengthView { branch_ref: Uuid; as_of: Instant; work_date: LocalDate; required: number; sanctioned: number | null; assigned: number; gap: number; posts: number;
  posts_without_demand: number; not_applicable_roles: Uuid[] }
export interface BranchDetail extends BranchRow { posts: PostRow[]; strength: BranchStrengthView }

// ---- E25 posts and fences (ADM-10) ----
export interface PostBody { branch_ref: Uuid; name: string; description?: string | null; lat_e6: number; lng_e6: number; geo_radius_m?: number }   // radius omitted: the setting post_geo_radius_m
export interface PostPatch { name?: string; description?: string | null; lat_e6?: number; lng_e6?: number; geo_radius_m?: number; state?: number /* POST_STATE */; reason_text?: string }
export interface PostRow { post_id: Uuid; branch_ref: Uuid; branch_name: string; name: string; description: string | null; fence: Fence; state: number }

// ---- E26 schedules (ADM-06). An edit is a new row that supersedes the old (answer carries both ids). There is no shift row: a shift is (schedule, date). ----
export interface ScheduleBody { name: string; days: number[] /* 1 Mon to 7 Sun */; start_time: string /* HH:MM */; end_time: string; late_threshold_min?: number; early_window_min?: number | null; late_window_min?: number | null }
export interface ScheduleStateBody { state: number /* SCHEDULE_STATE 6201, 6202 or 6204 */; reason_text?: string }
export interface ScheduleRow { schedule_id: Uuid; name: string; days: number[]; start_time: string; end_time: string; crosses_midnight: boolean; late_threshold_min: number;
  early_window_min: number | null; late_window_min: number | null; supersedes_schedule_ref: Uuid | null; state: number; assigned_users: number }

// ---- E27 PUT /v1/posts/{post_id}/demand (ADM-07) and the read GET /v1/posts/{post_id}/plan ----
/** weekday_required: 7 values, Monday first; null element = the post does not run that day. draft: save as a draft (state 1901) that nothing reads until it is published by the same call without draft. */
export interface DemandBody { schedule_ref: Uuid; role_ref: Uuid; required: number; sanctioned: number | null; effective_from?: Instant; weekday_required?: Array<number | null> | null; draft?: boolean }
export interface DemandResult { changed: boolean; demand_id: Uuid; superseded_demand_id?: Uuid | null; state: number /* DEMAND_STATE 1901 draft or 1902 active */ }
export interface PlanRole { role_ref: Uuid; role_name: string; role_type: number | null; demand_id: Uuid | null; required: number | null; sanctioned: number | null; valid_from: Instant | null; assigned: number;
  weekday_required: Array<number | null> | null; draft: { demand_id: Uuid; required: number; sanctioned: number | null; weekday_required: Array<number | null> | null; valid_from: Instant } | null }
export interface PlanShift { schedule_ref: Uuid; name: string; days: number[]; start_time: string; end_time: string; crosses_midnight: boolean; state: number; roles: PlanRole[] }
export interface PostPlan { post_ref: Uuid; shifts: PlanShift[] }

// ---- GET /v1/assignments (ADM-05). Filters: branch_ref post_ref schedule_ref staff_ref role_ref state on from to live=false ----
export interface AssignmentListRow { assignment_ref: Uuid; staff_ref: Uuid; staff_name: string; employee_code: string; post_ref: Uuid; post_name: string; branch_ref: Uuid; schedule_ref: Uuid;
  schedule_name: string; role_ref: Uuid; role_name: string; valid_from: LocalDate; valid_to: LocalDate | null; source: number; state: number;
  replaces_assignment_ref: Uuid | null; replaces_staff_name: string | null }   // "Replaces" on ADM-05 (0009)

// ---- roles and admins (ADM-11) ----
export interface RoleRow { role_id: Uuid; role_key: string; name: string; role_type: 1 | 2 | null; permission_keys: string[]; face_required: boolean; geo_exit_alert: boolean; ot_model: 1 | 2 | null;
  version: number; state: number; holders: number }
export interface RoleBody { role_key: string; name: string; role_type: 1 | 2 | null; permission_keys: string[]; face_required: boolean; reason_text: string }
export interface AdminRow { admin_id: Uuid; staff_ref: Uuid; login_email: string; display_name: string; role_ref: Uuid; role_key: string; role_name: string; state: number; last_login_at: Instant | null;
  scope: { all: boolean; region_refs: Uuid[]; branch_refs: Uuid[]; post_refs: Uuid[] }; credential_state: number | null; failed_attempts: number | null; lock_until: Instant | null; link_expires_at: Instant | null; role_valid_from: Instant | null }

// ---- staff (ADM-03, ADM-04, S38) ----
export interface StaffListRow { staff_ref: Uuid; employee_code: string; display_name: string; phone: string; state: number; is_supervisor: boolean; onboarding_progress: number;
  home_branch_ref: Uuid | null; preferred_language: string | null; role_key: string | null; role_name: string | null;
  /** When the supervisor flag was last switched on (the last audit entry that set it, else the row's creation); null when the flag is off. ADM-04 reads it here, not one history call per row. */
  supervisor_since: Instant | null }
export interface StaffDetail {
  staff_ref: Uuid; employee_code: string; legal_name: string; display_name: string; phone: string; email: string | null; state: number; is_supervisor: boolean; onboarding_progress: number;
  home_branch_ref: Uuid | null; home_region_ref: Uuid | null; reporting_supervisor_ref: Uuid | null; preferred_language: string | null; join_date: LocalDate | null; exit_date: LocalDate | null;
  role: { role_ref: Uuid; role_key: string; name: string; role_type: number | null } | null;
  placement: { staff_ref: Uuid; basis: 'open_punch' | 'scheduled' | 'no_shift_today' | 'inactive'; current_branch_ref: Uuid | null; current_post_ref: Uuid | null; last_active_at: Instant | null } | null;
  face_template: { face_template_id: Uuid; state: number; quality_bp: number; enrolled_at: Instant; enrolled_via: number } | null;
  devices: Array<{ device_ref: Uuid; platform: number; model: string | null; app_version: string; integrity_result: number | null; last_seen_at: Instant | null; language: string | null; state: number }>;
  credentials: Array<{ credential_id: Uuid; kind: number /* 1 pin, 2 web */; state: number; failed_attempts: number; lock_until: Instant | null; set_at: Instant; last_used_at: Instant | null; expires_at: Instant | null }>;
  consents: Array<{ consent_id: Uuid; purpose: number; decision: number | null; state: number; language: string; decided_at: Instant | null; assisted: boolean }>;
  onboarding_case: { case_id: Uuid; state: number; submitted_at: Instant | null; reviewed_at: Instant | null } | null;
  assignments: Array<{ assignment_ref: Uuid; post_ref: Uuid; post_name: string; schedule_ref: Uuid; schedule_name: string; valid_from: LocalDate; valid_to: LocalDate | null; state: number }>;
}
export interface PhonePatchBody { phone: string; reason_text: string }
export interface SupervisorFlagBody { is_supervisor: boolean; reason_text: string }
export interface GrantRoleBody { role_ref: Uuid; valid_from?: Instant; valid_to?: Instant; reason_text: string }

// ---- onboarding review (ADM-14) ----
export interface EnrolmentListRow { /** loop 3: whether the PAN and bank numbers are typed and what the reviewer decided about the names (1 match, 2 override, null undecided); no number */ identifier_recorded: boolean; name_check_result: 1 | 2 | null; /** loop 3: the person's home branch, else the enroller's (ADM-14 filter and column) */ branch_ref: Uuid | null; branch_name: string | null; case_id: Uuid; staff_ref: Uuid; employee_code: string; display_name: string; state: number; enrolled_via: number; submitted_at: Instant | null;
  gate_result: { met: boolean; missing: string[]; at: Instant } | null; onboarding_progress: number; staff_state: number;
  enrolled_by_name: string | null; name_check_state: number | null /* KYC_CHECK_STATE of the newest check; null: none yet */;
  kyc_sources: Array<{ source: number /* KYC_SOURCE */; state: number; result: number | null; score: number | null }> }   // newest check per source (0009)
export interface EnrolmentDetail { identifier_recorded: boolean; name_check_result: 1 | 2 | null;
  case_id: Uuid; staff_ref: Uuid; employee_code: string; display_name: string; legal_name: string; phone: string; staff_state: number; onboarding_progress: number; state: number;
  enrolled_by: Uuid; enrolled_via: number; approved_role_ref: Uuid | null; gate_result: { met: boolean; missing: string[]; at: Instant } | null; submitted_at: Instant | null;
  reviewed_by: Uuid | null; reviewed_at: Instant | null; review_note: string | null;
  documents: Array<{ document_id: Uuid; kind: number; state: number; media_ref: Uuid; masked_identifier: string | null; captured_at: Instant; captured_via: number; expiry_date: LocalDate | null; file_url: string | null /* signed, short-lived */ }>;
  kyc_checks: Array<{ kyc_check_id: Uuid; source: number; state: number; result: number | null; score: number | null; masked: string | null; attempts: number; requested_at: Instant;
    checked_at: Instant | null; override_by: Uuid | null; override_reason: string | null; evidence_ref: Uuid }>;
  consent_identity: { state: number; decision: number | null; decided_at: Instant | null } | null;
  face_template: StaffDetail['face_template'];
  face_image_url: string | null;   // the enrolled selfie, signed and short-lived (0009)
}

// ---- day close and reports lists (ADM-16, REP-01) ----
export interface DayCloseListRow { day_close_id: Uuid; branch_ref: Uuid; branch_name: string; date: LocalDate; version: number; state: number; closed_at: Instant | null; closed_by: Uuid | null;
  counts_at_close: DayCloseCounts | null; open_exception_count: number | null; reopen_note: string | null }
export interface ReportRunListRow { run_id: Uuid; report_kind: number; scope_kind: number; scope_ref: Uuid | null; period_from: LocalDate; period_to: LocalDate; row_count: number | null;
  requested_by: Uuid; requested_at: Instant; generated_at: Instant | null; supersedes_run_ref: Uuid | null; trigger_kind: number; state: number }

// ---- E30 GET /v1/audit?entity_type=&entity_id=&from_seq=&limit=  (next_cursor is the last seq; pass it back as from_seq) ----
export interface AuditRow { seq: number; at: Instant; actor_id: Uuid; actor_role: string; via: string; reason_code: number; reason_text: string | null; from_state: number | null; to_state: number | null;
  changed_fields: Record<string, unknown> | null; request_id: Uuid | null }

// ---- E36, E37 settings (ADM-13, ADM-19). value is a number, boolean, string or array; the type of an existing key cannot change. ----
export interface SettingRow { /** loop 3: the display name behind created_by ("Proposed by" on ADM-13), null when it is not a staff row */ created_by_name: string | null; setting_id: Uuid; key: string; value: unknown; unit: string; scope_kind: 1 | 2; branch_ref: Uuid | null; provenance: 1 | 2 /* 1 reference_default, 2 owner set */;
  effective_from: Instant; effective_to: Instant | null; note: string | null; supersedes_setting_ref: Uuid | null; state: number; created_by: Uuid }
/** effective_from later than now = a proposed change: the row in force runs until then; one change may wait per key and scope (409 change_already_scheduled). */
export interface SettingPutBody { value: unknown; unit?: string; branch_ref?: Uuid | null; reason_text: string; effective_from?: Instant }
export interface SettingPutResult { setting_id: Uuid; superseded_ref: Uuid | null; effective_from: Instant }

// ---- consent notices (ADM-19). E02 reads the live one; these write drafts and take one live. ----
export interface NoticeBody { purpose: number; language: string; body_text: string; data_items: string[]; retention_statement: string; withdrawal_method: string; grievance_contact: string; counsel_reviewed: boolean }
export interface NoticeRow { notice_id: Uuid; purpose: number; language: string; version: number; body_text: string; data_items: string[]; retention_statement: string; withdrawal_method: string;
  grievance_contact: string; counsel_reviewed: boolean; effective_from: Instant | null; effective_to: Instant | null; created_at: Instant; state: number;
  accepted: number }   // staff whose latest decision on this version is granted (0009)

// ---- more pass 6 reads ----
export interface EnrolmentCounts { counts: Record<string, number> }                // key = onboarding case state code as text
export interface MyEnrolmentRow { case_id: Uuid; staff_ref: Uuid; employee_code: string; display_name: string; state: number; submitted_at: Instant | null; reviewed_at: Instant | null; review_note: string | null }
export interface CandidateRow { staff_ref: Uuid; employee_code: string; display_name: string; role_ref: Uuid; role_key: string; role_type: 1 | 2 }
export interface DayCloseChecks {
  branch_ref: Uuid; date: LocalDate;
  unpaired: Array<{ interval_id: Uuid; staff_ref: Uuid; staff_name: string; post_ref: Uuid; post_name: string; in_at: Instant }>;   // check-ins with no check-out
  devices: { total: number; last_sync_at: Instant | null; not_synced_after_day: number };                                             // phones that punched here that day
  overtime_waiting: number | null;                                                                                                       // null: overtime is S3
}

// ---- staff record edits (ADM-03) ----
export interface EmploymentBody { reason_text: string; employee_code?: string; email?: string | null; reporting_supervisor_ref?: Uuid | null; home_region_ref?: Uuid | null;
  home_branch_ref?: Uuid | null; join_date?: LocalDate | null; payroll_ref?: string | null }
/** to: 1104 reinstate (from suspended or long leave), 1105 long leave, 1106 suspend, 1107 exit (needs exit_date). */
export interface StaffStateBody { to: number /* STAFF_STATE */; reason_text: string; exit_date?: LocalDate }
export interface StaffStateResult { from: number; to: number }
export interface FaceStateBody { reason_text: string }
export interface FaceStateResult { face_template_id: Uuid; state: number /* FACE_TEMPLATE_STATE */ }

// ---- types of mounted pass 5 handlers, so no screen declares its own copy ----
export interface ConsentNoticeLive { notice_id: Uuid; purpose: number; language: string; version: number; body_text: string; data_items: string[]; retention_statement: string; withdrawal_method: string; grievance_contact: string }   // E02
export interface ConsentBody { staff_ref: Uuid; purpose: number /* CONSENT_PURPOSE */; notice_ref: Uuid | null; decision: number /* 1 granted 2 declined 3 withdrawn */; reason_text?: string; evidence_media_ref?: Uuid }   // E03
export interface ConsentRecord { consent_id: Uuid; staff_ref: Uuid; purpose: number; notice_ref: Uuid; language: string; decision: number; state: number }                                                             // E03 answer
export interface EnrolBody { employee_code: string; legal_name: string; phone: string; display_name?: string }                                                                                                       // E04
export interface EnrolResult { case_id: Uuid; staff_ref: Uuid }
export interface DocumentBody { case_id: Uuid; kind: number /* DOCUMENT_KIND 1 photo 2 id 3 bank_proof 4 pan */; media_ref: Uuid; masked_identifier?: string; expiry_date?: LocalDate }                            // E10
export interface DocumentResult { document_id: Uuid }
export interface SubmitResult { kyc_check_ids?: Uuid[] }                                                                                                                                                             // E11 (ids are not returned: the job runs the checks)
export interface FaceEnrolBody { selfie_media_ref: Uuid }                                                                                                                                                            // E12
export type FaceEnrolResult = { status: 'enrolled'; face_template_id: Uuid } | { status: 'retake'; reason: string } | { status: 'awaiting_reviewer'; face_template_id: Uuid } /* HTTP 202: the photo is stored, no template exists until a reviewer accepts it (E128) */;
/** E128 POST /enrolments/{case_id}/face-reference/accept */
export interface FaceReferenceAcceptResult { face_template_id: Uuid; state: number /* 2602 */; gate: { met: boolean; missing: string[] } }
export interface DecisionBody { decision: 'approve' | 'send_back' | 'reject'; reason_text: string; role_ref?: Uuid; documents?: Array<{ document_id: Uuid; verdict: 'accept' | 'reject' }> }                          // E14
export interface DecisionResult { case_state: number; staff_state: number; gate: { met: boolean; missing: string[] } }
export interface KycOverrideBody { decision: 'pass' | 'fail'; reason_text: string }                                                                                                                                  // E15
export interface KycOverrideResult { state: number }
export interface Placement { staff_ref: Uuid; basis: 'open_punch' | 'scheduled' | 'no_shift_today' | 'inactive'; current_branch_ref: Uuid | null; current_post_ref: Uuid | null; last_active_at: Instant | null }   // E35
export interface FlagHistory { is_supervisor: boolean; since: Instant; changed_by: Uuid; changes: Array<{ at: Instant; actor_id: Uuid; actor_role: string; old: boolean | null; new: boolean; reason_text: string | null }> }   // E63
export interface FaceTemplateStatus { face_template_id: Uuid; state: number; quality_bp: number; enrolled_at: Instant; enrolled_via: number }                                                                   // E64
export interface ReportRunView {                                                                                                                                                                                     // E23 answer, E29 answer (+ file_url)
  run_id: Uuid; report_kind: number; scope_kind: number; scope_ref: Uuid | null; period_from: LocalDate; period_to: LocalDate; filters: unknown; output_media_ref: Uuid | null; output_storage_ref: string | null;
  file_sha256: string | null; row_count: number | null; requested_by: Uuid; requested_at: Instant; generated_at: Instant | null; supersedes_run_ref: Uuid | null; state: number;
  file_url?: string | null;
  marked_sent_at?: Instant | null; marked_sent_by?: Uuid | null; destination_note?: string | null;   // mark as sent (0009)
}
/** E129 (loop 4): which settings are in force, which a screen may offer, and which block a go-live. */
export interface SettingReadinessRow { key: string; need: 'required' | 'owner_decision' | 'optional_off' | 'vendor' | 'not_built' | 'unread'; in_force: boolean;
  /** false: E37 refuses the key (refusal says why) or no rule reads it; the screen hides it or says so */ writable: boolean; refusal: 'vendor_only_key' | 'rule_not_built' | null; read_by_a_rule: boolean;
  /** what is wrong while a required or owner_decision key is not in force */ blocks: string | null; /** what an unset optional key means */ off_means: string | null }
export interface SettingReadiness { ready: boolean; missing_required: string[]; missing_owner_decision: string[]; keys: SettingReadinessRow[] }
export interface SettingKeyView { key: string; current: SettingRow | null; scheduled: SettingRow | null; history: SettingRow[] }                                                                                    // E36 by key

// ---- read models moved here from the C08 and C12 modules (loop 2): clients import these, never a module file ----
export interface Coverage {
  status: 'no_demand' | 'ok' | 'short' | 'not_applicable';
  required: number | null; onduty: number; expected: number; pending_approval: number;
  /** track round: how many of `onduty` have a check-in nobody has decided yet (received or held, not yet approved). They are counted as on duty: the person is at the post and a human decides. Always sent; optional in the type for older fixtures. */
  undecided?: number;
  short: number | null;
  by_role: Array<{ role_ref: Uuid; required: number; onduty: number; short: number }>;
  on_break: number;              // + staff on a live interval whose latest break event is break_start. Not on duty.
  not_applicable_roles: Uuid[];  // + mobile roles left out of required and short (Q7)
}


export interface LateEntry { assignment_ref: Uuid; staff_ref: Uuid; planned_start: Instant; late_minutes: number }
export type LateLists =
  | { status: 'ok'; yet_to_login: LateEntry[]; late: LateEntry[] }
  | { status: 'setting_missing'; missing: ['late_grace']; yet_to_login: []; late: [] };


/** Echoed in every reply so a view is never labelled as more than it holds. */
export interface ScopeLabel { region_ref: Uuid | null; branch_ref: Uuid | null; post_ref: Uuid | null; post_count: number; limited_by_caller: boolean }

export type PresenceCode = 7101 | 7102 | 7103 | 7104 | 7105 | 7106 | 7107; // LIVE_PRESENCE_STATE, shared/state-codes.ts (7106, 7107: schema request R9)
export type LiveCode = 7101 | 7102 | 7103 | 7104; // the four codes of a staff C08 reports live
export type TileId = 'total' | 'on_duty' | 'on_duty_offline' | 'out_of_location' | 'on_break' | 'yet_to_login' | 'todays_shift' | 'shortage' | 'ot';
/** ok: a real number. attention: a real number that needs a person. no_data: the inputs are empty, so the value is null (never a green zero).
 *  gap: the frozen schema has no source for this tile. setting_missing: a setting it needs is unset. */
export type TileStatus = 'ok' | 'attention' | 'no_data' | 'gap' | 'setting_missing';
export interface Tile { id: TileId; label: string; value: number | null; status: TileStatus; state_code: PresenceCode | null; source: string; note: string | null }
export interface Overview { as_of: Instant; scope: ScopeLabel; tiles: Tile[] }

export interface LivePoint { staff_ref: Uuid; post_ref: Uuid; state_code: LiveCode; last_event_ref: Uuid | null; last_punch_at: Instant | null; age_s: number | null; lat_e6: number; lng_e6: number; accuracy_m: number | null;
  /** R10 (0010): 'trail' = the newest location point of the shift (age_s counts from position_at); 'punch' = the last punch (no trail point yet, or no consent). */
  source: 'trail' | 'punch'; position_at: Instant | null;
  /** R10: on duty, not on break, and no point for location_stale_after_min. Shown as "location lost"; not an exception. */
  location_lost: boolean;
  /** track round: his latest check-in is received or held and nobody has decided it yet (he is shown and counted as on duty). A rejected check-in removes him at once. */
  check_in_undecided: boolean }
export interface LiveBoard {
  as_of: Instant; scope: ScopeLabel; kind: 'last_punch' | 'trail'; // 'trail' since 0010: a position is the newest trail point when there is one
  points: LivePoint[]; without_location: Array<{ staff_ref: Uuid; post_ref: Uuid; state_code: LiveCode; location_lost: boolean; check_in_undecided: boolean }>;
  counts: Record<'7101' | '7102' | '7103' | '7104', number>;
}

/** K10: the presence of one staff member for the users list (ADM-03). Current branch, current post and last active are C03 staffPlacement (C01 0008 section 4), not here. */
export interface StaffPresence { staff_ref: Uuid; staff_state: number; presence_code: PresenceCode }

/** K09: the staff day figures slice 1 data supports (SUP-04). A figure with no source is null and named in not_available, never a zero. */
export interface StaffDay {
  staff_ref: Uuid; work_date: string; as_of: Instant;
  login_at: Instant | null; logout_at: Instant | null; duration_min: number | null; on_shift: boolean;
  not_available: Array<{ figure: 'distance' | 'time_outside_post_area' | 'tasks_done'; why: string }>;
}

/** One event_log row, joined to the staff name for the feed line. word: the plain word the events log shows (C02 eventWord, K07). */
export interface ActivityRow {
  event_seq: number; at: Instant; kind: string; word: string; entity_type: number; entity_id: Uuid;
  staff_ref: Uuid | null; display_name: string | null; branch_ref: Uuid | null; post_ref: Uuid | null; payload: unknown;
}


// =====================================================================================================================
// Loop 2 (migration 0009): privacy, workforce plan, report centre, assignment lifecycle, batch reads, phone reads.
// =====================================================================================================================

// ---- ADM-19 privacy (E90 to E94). Categories are DATA_CATEGORY codes; kinds are DATA_REQUEST_KIND. ----
export interface PrivacyOverview { active_staff: number; open_requests: number; requests_total: number; on_every_live_notice: number; asked_again: number; on_hold_records: number; draft_notices: number }
export interface RetentionActionRow { retention_action_id: Uuid; run_ref: Uuid | null; data_request_ref: Uuid | null; category: number; period_days: number | null; cutoff_at: Instant | null;
  due_count: number; held_count: number; purged_count: number; run_at: Instant | null; outcome: string | null; state: number /* RETENTION_ACTION_STATE */ }
export interface RetentionRow {
  category: number; setting_key: string; period_days: number | null; period_state: 'none' | 'proposed' | 'in_force'; setting_id: Uuid | null; effective_from: Instant | null;
  purgeable: boolean; why_kept: string | null;   // purgeable false: only the attendance record (kept for payroll and audit); since 0010 the trail and the KYC numbers erase
  due_count: number | null; hold_count: number; last_run_at: Instant | null; last_run_state: number | null;
}
export interface RetentionRunRow { run_id: Uuid; mode: number /* 1 plan, 2 execute */; started_at: Instant; finished_at: Instant | null; run_by: Uuid; state: number /* RETENTION_RUN_STATE */; actions: RetentionActionRow[] }
export interface RetentionRunBody { mode: 1 | 2 }
export interface RetentionRunResult { run_id: Uuid; mode: number; state: number; actions: RetentionActionRow[]; skipped: Array<{ category: number; why: string }> }
export interface DataRequestRow { request_id: Uuid; request_no: number; staff_ref: Uuid; staff_name: string; employee_code: string; kind: number; categories: number[]; received_at: Instant;
  state: number /* DATA_REQUEST_STATE */; outcome_note: string | null; closed_at: Instant | null }
export interface DataRequestDetail extends DataRequestRow {
  logged_by: Uuid; actions: RetentionActionRow[];
  holds: Array<{ category: number; held: boolean; hold_id: Uuid | null }>;
  consents: Array<{ purpose: number; state: number; decided_at: Instant | null }>;
  record_counts: Array<{ category: number; records: number | null }>;   // selfies and face templates held for the person; null: not counted in slice 1
  file_url: string | null;   // a copy request's export, signed and short-lived
}
export interface LogRequestBody { staff_ref: Uuid; kind: number; categories: number[]; received_at?: Instant }
export interface ActRequestBody { categories?: number[]; outcome_note?: string }
export interface ActRequestResult { state: number; done: number[]; held: number[]; kept: Array<{ category: number; why: string }>; failed: number[]; file_url: string | null }
export interface LegalHoldRow { hold_id: Uuid; category: number; staff_ref: Uuid | null; staff_name: string | null; reason_text: string; hold_until: LocalDate | null; placed_by: Uuid; placed_at: Instant;
  record_count: number; state: number /* LEGAL_HOLD_STATE */; lifted_at: Instant | null; lift_reason: string | null }
export interface PlaceHoldBody { category: number; staff_ref?: Uuid | null; reason_text: string; hold_until?: LocalDate | null }
export interface LiftHoldBody { reason_text: string }
/** E94: approve or reject a proposed setting (a row with a later effective_from). Approve is an audit entry; reject withdraws the change. */
export interface SettingDecisionBody { decision: 'approve' | 'reject'; reason_text: string }
/** restored_ref (reject): the setting row in force again; null for approve, or when the key had no earlier row. */
export interface SettingDecisionResult { decision: 'approve' | 'reject'; restored_ref: Uuid | null }

// ---- ADM-07 workforce plan (E95 date changes, E96 whole-org grid) ----
export interface PlanChangeBody { schedule_ref: Uuid; work_date: LocalDate; change_kind: 1 | 2 /* 1 not running that date, 2 ends at end_time */; end_time?: string | null; reason_text: string }
export interface PlanChangeRow { plan_change_id: Uuid; post_ref: Uuid; post_name: string; branch_ref: Uuid; branch_name: string; schedule_ref: Uuid; schedule_name: string; work_date: LocalDate;
  change_kind: number; end_time: string | null; reason_text: string; created_by: Uuid; created_at: Instant; state: number /* PLAN_CHANGE_STATE */ }
export interface WorkforcePlanRow { post_ref: Uuid; post_name: string; branch_ref: Uuid; branch_name: string; schedule_ref: Uuid; schedule_name: string; role_ref: Uuid; role_name: string;
  state: number | null /* DEMAND_STATE: 1901 draft, 1902 active; null = no demand row yet */; demand_id: Uuid | null; draft_demand_id: Uuid | null;
  weekday_required: Array<number | null> | null; /* the shown plan: the draft when one exists, else the active row; null: not set */
  weekly_total: number | null; sanctioned: number | null }
export interface WorkforcePlanBranch { branch_ref: Uuid; branch_name: string; posts: number; rows: number; today_required: number; sanctioned: number | null; weekly_total: number }
export interface WorkforcePlan { rows: WorkforcePlanRow[]; branches: WorkforcePlanBranch[]; changes: PlanChangeRow[] }

// ---- assignment lifecycle (E28 propose, E99 confirm, E100 no-show) ----
export interface ConfirmResult { assignment_ref: Uuid; state: number }
export interface NoShowBody { work_date: LocalDate; reason_text: string }
export interface NoShowResult { no_show_ref: Uuid; tail_ref: Uuid | null; assignment_ref: Uuid }

// ---- REP-01 report centre (E97 schedules, E98 kinds and runs) ----
export interface ReportKindRow { report_kind: number; name: string; group: 'att' | 'ot' | 'ops' | 'pay'; what: string; formats: string[]; available: boolean;
  refusal: string | null /* needs_slice_3 | use_payroll_export | null */; last_run_at: Instant | null; last_run_state: number | null }
export interface ReportRunBody { report_kind: number; scope_kind: 1 | 2 | 3; scope_ref?: Uuid | null; period_from: LocalDate; period_to: LocalDate; rerun?: boolean }
export interface ReportSentBody { destination_note?: string | null }
export interface ReportScheduleBody { report_kind: number; scope_kind: 1 | 2 | 3; scope_ref?: Uuid | null; rhythm: 1 | 2 | 3 /* daily, weekly, monthly */; weekday?: number | null; at_time: string /* HH:MM local */ }
export interface ReportScheduleRow { report_schedule_id: Uuid; report_kind: number; scope_kind: number; scope_ref: Uuid | null; scope_name: string | null; rhythm: number; weekday: number | null;
  at_time: string; next_run_at: Instant; last_run_ref: Uuid | null; last_run_at: Instant | null; owner_staff_ref: Uuid; supersedes_ref: Uuid | null; state: number /* REPORT_SCHEDULE_STATE */ }

// ---- batch and aggregate reads (E101 to E108) ----
export interface BoardShift { post_ref: Uuid; post_name: string; branch_ref: Uuid; branch_name: string; schedule_ref: Uuid; schedule_name: string; work_date: LocalDate;
  planned_start: Instant; planned_end: Instant; phase: 'upcoming' | 'running' | 'ended'; coverage: Coverage; late: LateLists;
  /** Loop 3 (always sent, typed optional): login_at, logout_at (of the person's work date), role_name and work_date so SUP-03 reads one call; location_lost = on duty, a trail is expected and no point for location_stale_after_min (R10). */
  staff: Array<{ staff_ref: Uuid; assignment_ref: Uuid; status: 'on_duty' | 'on_break' | 'late' | 'yet_to_login' | 'done'; work_date?: LocalDate; login_at?: Instant | null; logout_at?: Instant | null; role_name?: string | null; location_lost?: boolean; check_in_undecided?: boolean }> }   // the four extras are always sent since loop 3; optional in the type so older fixtures still compile
export interface BoardPerson { staff_ref: Uuid; display_name: string; employee_code: string; phone: string | null }
/** One call for CC-01, SUP-01 and SUP-03: every shift of today (and one still running from yesterday) at the posts in scope, with the late people named. */
export interface CoverageBoard { as_of: Instant; shifts: BoardShift[]; people: Record<Uuid, BoardPerson> }
export interface LateRow { kind: 'late' | 'yet_to_login'; assignment_ref: Uuid; staff_ref: Uuid; display_name: string; employee_code: string; phone: string | null; late_minutes: number; planned_start: Instant;
  post_ref: Uuid; post_name: string; branch_ref: Uuid; schedule_ref: Uuid; schedule_name: string; work_date: LocalDate }
export interface LateBoard { as_of: Instant; items: LateRow[]; setting_missing: boolean }
export interface PlacementBatch { items: Placement[] }
export interface StaffPeriodRow { staff_ref: Uuid; employee_code: string; display_name: string; marks: Record<string, number> /* DAY_MARK word to days */; worked_minutes: number; role_name: string | null; needs_correction: boolean /* a correction of this person in the period is waiting (2201) */; days: Array<{ work_date: LocalDate; mark: string; worked_minutes: number }> }
export interface StaffPeriod { branch_ref: Uuid; from: LocalDate; to: LocalDate; closed_days: number; open_days: number; rows: StaffPeriodRow[] }
export interface ActivityPage { scope: ScopeLabel; items: ActivityRow[]; cursor: number | null; total: number }
export interface DayPositions { staff_ref: Uuid; work_date: LocalDate;
  points: Array<{ event_id: Uuid; at: Instant; direction: number; post_ref: Uuid; post_name: string; lat_e6: number | null; lng_e6: number | null; accuracy_m: number | null; inside: boolean | null; state: number }> }
/** What a supervisor in scope may read about a person (not the full StaffDetail: no credentials, no consents). */
export interface StaffCardView { staff_ref: Uuid; display_name: string; employee_code: string; phone: string; state: number; role_key: string | null; is_supervisor: boolean; placement: Placement | null;
  device: { last_seen_at: Instant | null; platform: number | null; model: string | null; bound_at: Instant | null; new_phone: boolean } | null;
  face: { enrolled: boolean; state: number | null; image_url: string | null } }
export interface FileLink { url: string | null; kind?: number; state?: number }
export interface CorrectionQueueRow { correction_id: Uuid; staff_ref: Uuid; staff_name: string; employee_code: string; kind: number; target_event_ref: Uuid | null; proposed_value: ProposedValue | null;
  reason_text: string; request_reason: number | null; requested_at: Instant; branch_ref: Uuid; post_ref: Uuid; post_name: string; work_date: LocalDate; inside_closed_day: boolean; state: number }
export interface PermissionKeyList { keys: string[] }
export interface AuditScopeRow extends AuditRow { entity_type: number; entity_id: Uuid }

// ---- phone reads (E109 to E114) ----
/** E05 additions. day: what the worker did today at the shifts the response lists. */
export interface TodayDay { work_date: LocalDate | null; breaks_taken: number; break_minutes: number; minutes_on_shift: number; on_shift_since: Instant | null }
export interface MobilePostRow { post_ref: Uuid; post_name: string; branch_ref: Uuid; branch_name: string; fence: Fence; schedule_refs: Uuid[] }
export interface MePosts { posts: MobilePostRow[]; schedules: Array<{ schedule_ref: Uuid; name: string; start_time: string; end_time: string; days: number[] }> }
export interface MeWeek { from: LocalDate; to: LocalDate; days: Array<{ work_date: LocalDate; mark: string | null; worked_minutes: number; first_in: Instant | null; last_out: Instant | null; late_minutes: number | null; closed: boolean }>; total_minutes: number }
export interface OwnCorrectionRow { correction_id: Uuid; kind: number; target_event_ref: Uuid | null; proposed_value: ProposedValue | null; reason_text: string; request_reason: number | null;
  requested_at: Instant; state: number /* CORRECTION_STATE */; decided_at: Instant | null; decision_note: string | null; work_date: LocalDate; post_name: string }
export interface MyEnrolmentDetail { case_id: Uuid; staff_ref: Uuid; employee_code: string; display_name: string; state: number; review_note: string | null; submitted_at: Instant | null;
  documents: Array<{ document_id: Uuid; kind: number; state: number; captured_at: Instant }>; consent_identity: { state: number; decision: number | null } | null; face_enrolled: boolean; /** loop 3: PAN and bank are typed and kept (E118); no number is sent */ identifier_recorded?: boolean }

// ---- loop 3 (0010): R10 location trail, R11 manual KYC, six-language notices ----
/** E122 body. recorded_at is the phone clock as taken (the resend key with device_ref); device_sent_at lets the server correct a skewed clock the way a punch does. At most 200 points. */
export interface LocationPointIn { recorded_at: Instant; lat_e6: number; lng_e6: number; accuracy_m?: number | null; mock_location?: boolean; source?: 1 | 2 | 3 /* 1 gps, 2 network or fused, 3 other */ }
export interface LocationBatchBody { device_sent_at?: Instant | null; points: LocationPointIn[] }
/** Why the server refused one point. Only these reasons: send the punches (E06) before the points; outside_shift and on_break are not worth resending, a point refused for consent_missing is not stored at all. */
export type LocationRefusal = 'consent_missing' | 'outside_shift' | 'on_break' | 'older_than_retention' | 'future_timestamp' | 'invalid_point' | 'rate_limited';
/** E122 answer. code: ok | retention_not_set (safety net: the org has no retention_location_trail_days row, an old database; nothing was stored, check-in is not affected) | consent_missing (no in-force consent for purpose 4). Never carries a coordinate. */
export interface LocationBatchResult { code: 'ok' | 'retention_not_set' | 'consent_missing'; stored: number; duplicate: number; refused: number; not_stored: number; refused_points: Array<{ recorded_at: Instant; reason: LocationRefusal }> }
/** inside_fence: true in the post area, false certainly outside, null not judged (a weak fix, or a mobile role). A row stored before the one rule (2026-11-13) keeps the value it was given then. */
export interface TrailPoint { effective_at: Instant; lat_e6: number; lng_e6: number; accuracy_m: number | null; mock_location: boolean; inside_fence: boolean | null; source: number }
/** E123 (supervisor in scope, ops head, owner; every read is an audit row). */
export interface LocationTrailDay { staff_ref: Uuid; work_date: LocalDate; count: number; points: TrailPoint[] }
/** event_log payload of `exception.created` and `exception.closed` for a geo_exit item (kind 6). live: the exit is still open and its newest point is not older than location_stale_after_min; show a banner only for live. A late batch about an old exit says live false. No coordinate. The `exception.created` row is the day ledger's, so its payload is `{from: null, to: 4201, kind: 6, live}`; `exception.closed` is `{kind: 6, live}`. */
export interface GeoExitFeedPayload { kind: 6; live: boolean }
/** E130 GET /v1/staff/{staff_ref}/movement?date=YYYY-MM-DD (supervisor in scope, ops head, owner; same scope, audit row (via location-movement) and retention cut as E123; no coordinate in it).
 *  The day is the branch-local date of the shift's check-in. Minutes are whole minutes. A gap is two points more than stale_after_min apart (or that long before the first point, or after the last up to check-out or now) while on duty and not on a break:
 *  it is minutes_no_location, never inside or outside, and no distance is added across it. A hop smaller than the two points' accuracy added together is not distance. minutes_unjudged: time on a weak fix (no stated accuracy, a poor fix, one that could be either side) and all the time of a mobile role, which has no fence. Inside, outside and weak are judged now from the stored coordinates by one rule (adapters/geo.ts classifyFix), the same as the exit episodes.
 *  Points older than retention_days are not served; with no retention window (retention_days null) the answer is empty. 422 setting_missing when location_stale_after_min is unset. */
export interface MovementSummary {
  staff_ref: Uuid; work_date: LocalDate; as_of: Instant; retention_days: number | null; stale_after_min: number;
  first_point_at: Instant | null; last_point_at: Instant | null; points: number;
  minutes_inside: number; minutes_outside: number; minutes_unjudged: number; minutes_no_location: number; distance_m: number;
  exits: Array<GeoExit & { points: number }>;   // oldest first; returned_at null and still_out true while out
  breaks: Array<{ start_at: Instant; end_at: Instant | null }>;
}
/** E124 (the worker's own view): count, first and last of today, the retention window, whether consent is in force and whether the server is recording at all. */
export interface OwnLocationToday { as_of: Instant; since: Instant; count: number; first_at: Instant | null; last_at: Instant | null; retention_days: number | null; consent: boolean; recording: boolean }

/** E118 body (PUT /enrolments/{case_id}/identifiers): normalised on the server (upper case, spaces dropped). Refusals: bad_pan, bad_ifsc, bad_bank_account, name_required (422, details.field), consent_required, case_not_open (409). */
export interface IdentifierBody { pan_number: string; pan_name: string; bank_account_number: string; ifsc: string; bank_holder_name: string }
/** E121 (ops head and owner; each read is an audit row). name_check_result: 1 the names match the record, 2 overridden with a reason, null undecided. */
export interface IdentifierView extends IdentifierBody { identifier_id: Uuid; case_id: Uuid; staff_ref: Uuid; legal_name: string; name_check_result: 1 | 2 | null; name_check_reason: string | null;
  checks: Array<{ kyc_check_id: Uuid; source: number /* 1 pan, 2 bank */; state: number }> }
export interface KycReviewBody { decision: 'checked' | 'failed'; reason_text?: string }   // E119: failed needs a reason
export interface NameCheckBody { decision: 'match' | 'override'; reason_text?: string }   // E120: override needs a reason

export type NoticeLang = 'en' | 'hi' | 'or' | 'kn' | 'bn' | 'te';
export interface NoticeSetStatusRow { purpose: number; languages: Array<{ language: NoticeLang; live_notice_id: Uuid | null; version: number | null; needs_native_review: boolean }>; same_version: boolean; complete: boolean }
/** E125. */
export interface NoticeSetStatus { items: NoticeSetStatusRow[]; languages: NoticeLang[] }
export interface NoticeTextIn { body_text: string; data_items: string[]; retention_statement: string; withdrawal_method: string; grievance_contact: string }
/** E127: all six languages in texts, or the ones left out named in missing (422 languages_missing otherwise, details.missing). One version number for the set. */
export interface NoticeSetBody { purpose: number; texts: Partial<Record<NoticeLang, NoticeTextIn>>; missing?: NoticeLang[]; needs_native_review?: NoticeLang[]; counsel_reviewed?: boolean; reason_text: string;
  /** add the languages not live yet at this existing version and leave the ones already live at it (nobody who consented to the English text is asked again) */ at_version?: number }
export interface NoticeSetPublished { version: number; published: NoticeLang[]; unchanged: NoticeLang[]; missing: NoticeLang[]; notice_ids: Partial<Record<NoticeLang, Uuid>> }
/** E126 and E02: what the phone shows. fallback true = the English text because that language has none yet. needs_native_review is never sent to the phone. */
export interface WorkerNotice { notice_id: Uuid; purpose: number; language: string; version: number; body_text: string; data_items: string[]; retention_statement: string; withdrawal_method: string; grievance_contact: string; requested_language: string; fallback: boolean }
export interface NoticesForLanguage { language: NoticeLang; items: Array<{ purpose: number; notice: WorkerNotice | null; served_language: string | null; fallback: boolean }>; any_fallback: boolean }
/** E03 additions: preferred_language sets staff.preferred_language; the consent row keeps the language of the notice the worker was shown. */
export interface ConsentBodyLoop3 { preferred_language?: NoticeLang }
/** E32 answers 409 would_replace_field_role first (details.current_role_key, current_role_name, send); send confirm_replaces_field_role: true to go on. */
export interface GrantRoleBodyLoop3 { confirm_replaces_field_role?: boolean }
/** E36 batch: GET /settings-history?keys=a,b (1 to 50 keys). */
export interface SettingHistoryBatch { items: Array<{ key: string; current: SettingRow | null; scheduled: SettingRow | null; history: SettingRow[] }> }
