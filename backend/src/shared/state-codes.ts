// shared/state-codes.ts  (C01 owns it; no component re-declares a code).  E1 / E1a.
// A state code is an integer xxyy. xx = the place (one per entity), yy = the state in it. The code never changes number. The alias may be renamed.
// Places 11-57 are copied from ENTITY-MODEL section 4. Places 60-72 are the R9 additions (SCOPE-SYNC-R9). Place 20 code 2001 exists on the phone only.
// Do not put an enum value (section "Enum domains" below) in a state column.

export const STAFF_STATE = { enrolling: 1101, pending_review: 1102, approved_not_deployable: 1103, active: 1104, on_long_leave: 1105, suspended: 1106, exited: 1107, purged: 1108 } as const; // place 11
export const ROLE_STATE = { draft: 1201, active: 1202, closed_to_new: 1203, superseded: 1204, archived: 1205 } as const; // place 12
export const CLIENT_STATE = { setup: 1301, active: 1302, dormant: 1303, on_hold: 1304, closed: 1305, purged: 1306 } as const; // place 13
export const CONTRACT_STATE = { draft: 1401, active: 1402, pending_start: 1403, suspended: 1404, superseded: 1405, ended: 1406 } as const; // place 14
export const SITE_STATE = { setup: 1501, active: 1502, paused: 1503, blocked: 1504, closed: 1505 } as const; // place 15
export const GEO_FENCE_STATE = { draft: 1601, active: 1602, superseded: 1603, archived: 1604 } as const; // place 16
export const SHIFT_STATE = { draft: 1701, scheduled: 1702, in_progress: 1703, closed: 1704, cancelled: 1705, superseded: 1706, pattern_retired: 1707 } as const; // place 17
export const ASSIGNMENT_STATE = { proposed: 1801, confirmed: 1802, fulfilled: 1803, no_show: 1804, cancelled: 1805, superseded: 1806 } as const; // place 18
export const DEMAND_STATE = { draft: 1901, active: 1902, superseded: 1903, archived: 1904 } as const; // place 19
export const ATTENDANCE_EVENT_STATE = { queued: 2001, received: 2002, pending_approval: 2003, accepted: 2004, declined: 2005, superseded: 2006, media_purged: 2007 } as const; // place 20
export const WORK_INTERVAL_STATE = { open: 2101, closed: 2102, missing_out: 2103, superseded: 2104, day_closed: 2105 } as const; // place 21
export const CORRECTION_STATE = { requested: 2201, approved: 2202, rejected: 2203, withdrawn: 2204, superseded: 2205 } as const; // place 22
export const CONSENT_RECORD_STATE = { shown: 2301, granted: 2302, declined: 2303, withdrawn: 2304, superseded: 2305, purged: 2306 } as const; // place 23
export const DOCUMENT_STATE = { captured: 2401, accepted: 2402, rejected: 2403, superseded: 2404, expired: 2405, purged: 2406 } as const; // place 24
export const KYC_CHECK_STATE = { requested: 2501, passed: 2502, mismatch_review: 2503, overridden_pass: 2504, failed: 2505, superseded: 2506, purged: 2507 } as const; // place 25
export const FACE_TEMPLATE_STATE = { enrolling: 2601, active: 2602, suspended: 2603, superseded: 2604, purged: 2605 } as const; // place 26
export const LEAVE_POLICY_STATE = { draft: 2701, active: 2702, superseded: 2703, retired: 2704 } as const; // place 27
export const LEAVE_REQUEST_STATE = { draft: 2801, submitted: 2802, approved: 2803, rejected: 2804, cancelled: 2805, taken: 2806, superseded: 2807 } as const; // place 28
export const LEAVE_BALANCE_STATE = { open: 2901, frozen: 2902, rolled: 2903, closed: 2904 } as const; // place 29
export const OVERTIME_RECORD_STATE = { flagged: 3001, pending_approval: 3002, approved: 3003, partly_approved: 3004, rejected: 3005, payroll_cut: 3006, superseded: 3007 } as const; // place 30
export const TASK_STATE = { draft: 3101, pending: 3102, in_progress: 3103, done: 3104, blocked: 3105, cancelled: 3106, superseded: 3107 } as const; // place 31
export const VISIT_STATE = { planned: 3201, in_progress: 3202, completed: 3203, missed: 3204, cancelled: 3205, superseded: 3206 } as const; // place 32
export const INCIDENT_STATE = { reported: 3301, triaged: 3302, in_progress: 3303, resolved: 3304, escalated: 3305, dismissed: 3306, superseded: 3307 } as const; // place 33
export const ASSET_ITEM_STATE = { cataloguing: 3401, in_stock: 3402, issued: 3403, out_of_service: 3404, retired: 3405 } as const; // place 34
export const ASSET_TXN_STATE = { recorded: 3501, overdue: 3502, settled: 3503, reversed: 3504 } as const; // place 35
export const SCORECARD_STATE = { computing: 3601, current: 3602, superseded: 3603, published: 3604 } as const; // place 36
export const SLA_RECORD_STATE = { computed: 3701, confirmed: 3702, overridden: 3703, waived: 3704, frozen: 3705 } as const; // place 37
export const REPORT_RUN_STATE = { requested: 3801, generating: 3802, ready: 3803, sent: 3804, failed: 3805, superseded: 3806, file_purged: 3807 } as const; // place 38
export const AUDIT_ENTRY_STATE = { recorded: 3901, redacted: 3902 } as const; // place 39
export const CREDENTIAL_STATE = { issued: 4001, active: 4002, locked: 4003, superseded: 4004, revoked: 4005 } as const; // place 40
export const DEVICE_STATE = { registered: 4101, trusted: 4102, flagged: 4103, retired: 4104, removed: 4105 } as const; // place 41
export const EXCEPTION_ITEM_STATE = { raised: 4201, open: 4202, escalated: 4203, resolved: 4204, auto_cleared: 4205, dismissed: 4206 } as const; // place 42
export const DAY_CLOSE_STATE = { open: 4301, closing: 4302, closed: 4303, reopened: 4304, superseded: 4305 } as const; // place 43
export const ROLE_ASSIGNMENT_STATE = { scheduled: 4401, active: 4402, superseded: 4403, ended: 4404 } as const; // place 44
export const CONSENT_NOTICE_STATE = { draft: 4501, approved_live: 4502, superseded: 4503, retired: 4504 } as const; // place 45
export const REGION_STATE = { active: 4601, inactive: 4602, archived: 4603 } as const; // place 46
export const SLA_RULE_STATE = { draft: 4701, active: 4702, superseded: 4703, archived: 4704 } as const; // place 47
export const SITE_CONTRACT_STATE = { scheduled: 4801, active: 4802, superseded: 4803, ended: 4804 } as const; // place 48
export const ONBOARDING_CASE_STATE = { collecting: 4901, submitted: 4902, sent_back: 4903, approved: 4904, gate_met: 4905, rejected: 4906, closed: 4907 } as const; // place 49
export const MEDIA_ITEM_STATE = { queued: 5001, stored: 5002, held: 5003, archived: 5004, purged: 5005 } as const; // place 50
export const DEDUCTION_STATEMENT_STATE = { computed: 5101, reviewed: 5102, exported: 5103, disputed: 5104, superseded: 5105 } as const; // place 51
export const REPORT_TEMPLATE_STATE = { draft: 5201, approved: 5202, superseded: 5203, retired: 5204 } as const; // place 52
export const PROOF_OF_SERVICE_PACK_STATE = { assembling: 5301, ready: 5302, handed_over: 5303, superseded: 5304, purged: 5305 } as const; // place 53
export const REPORT_SCHEDULE_STATE = { active: 5401, paused: 5402, ended: 5403 } as const; // place 54
export const INTEGRATION_SETTING_STATE = { proposed: 5501, in_force: 5502, superseded: 5503 } as const; // place 55
export const NOTIFICATION_STATE = { pending: 5601, delivered: 5602, read: 5603, expired: 5604 } as const; // place 56
export const RETENTION_ACTION_STATE = { scheduled: 5701, held: 5702, executed: 5703, failed: 5704 } as const; // place 57
export const BRANCH_STATE = { active: 6001, inactive: 6002, archived: 6003 } as const; // place 60
export const POST_STATE = { active: 6101, inactive: 6102, archived: 6103 } as const; // place 61
export const SCHEDULE_STATE = { active: 6201, inactive: 6202, superseded: 6203, archived: 6204 } as const; // place 62
export const SETTING_STATE = { scheduled: 6301, in_force: 6302, superseded: 6303 } as const; // place 63
export const MOVEMENT_ORDER_STATE = { issued: 6401, deployed: 6402, cancelled: 6403 } as const; // place 64
export const ORG_STATE = { active: 6501, archived: 6502 } as const; // place 65
export const ADMIN_STATE = { invited: 6601, active: 6602, suspended: 6603, removed: 6604 } as const; // place 66
export const DAY_MARK_STATE = { computed: 6701, frozen: 6702, superseded: 6703 } as const; // place 67
export const HOLIDAY_STATE = { active: 6801, cancelled: 6802 } as const; // place 68
export const TASK_TYPE_STATE = { active: 6901, inactive: 6902 } as const; // place 69
export const LOCATION_STATE = { active: 7001, inactive: 7002 } as const; // place 70
export const LIVE_PRESENCE_STATE = { on_duty: 7101, on_duty_offline: 7102, out_of_location: 7103, on_break: 7104, yet_to_login: 7105, no_shift_today: 7106, off_duty: 7107 } as const; // place 71 (7106, 7107: C12 R9, derived on read, never stored)
export const OUTBOX_STATE = { pending: 7201, dispatched: 7202, failed: 7203, parked: 7204 } as const; // place 72
export const SESSION_STATE = { active: 7301, signed_out: 7302, revoked: 7303 } as const; // place 73 (C03 pass 5, 0008 section 10); expiry is a date, not a state
export const DATA_REQUEST_STATE = { logged: 7401, in_progress: 7402, done: 7403, done_in_part: 7404 } as const; // place 74 (0009; SCREEN-LIST G1)
export const LEGAL_HOLD_STATE = { active: 7501, lifted: 7502 } as const; // place 75 (0009)
export const RETENTION_RUN_STATE = { planned: 7601, executed: 7602, failed: 7603 } as const; // place 76 (0009)
export const PLAN_CHANGE_STATE = { scheduled: 7701, withdrawn: 7702 } as const; // place 77 (0009)
export const KYC_IDENTIFIER_STATE = { recorded: 7801, erased: 7802 } as const; // place 78 (0010): the PAN and bank number the enroller typed; erased = the numbers are gone

/** Every place, for the uniqueness test and for lookups by place number. */
export const PLACES = {
  11: { name: 'staff', states: STAFF_STATE },
  12: { name: 'role', states: ROLE_STATE },
  13: { name: 'client', states: CLIENT_STATE },
  14: { name: 'contract', states: CONTRACT_STATE },
  15: { name: 'site', states: SITE_STATE },
  16: { name: 'geo-fence', states: GEO_FENCE_STATE },
  17: { name: 'shift', states: SHIFT_STATE },
  18: { name: 'assignment', states: ASSIGNMENT_STATE },
  19: { name: 'demand', states: DEMAND_STATE },
  20: { name: 'attendance-event', states: ATTENDANCE_EVENT_STATE },
  21: { name: 'work-interval', states: WORK_INTERVAL_STATE },
  22: { name: 'correction', states: CORRECTION_STATE },
  23: { name: 'consent-record', states: CONSENT_RECORD_STATE },
  24: { name: 'document', states: DOCUMENT_STATE },
  25: { name: 'kyc-check', states: KYC_CHECK_STATE },
  26: { name: 'face-template', states: FACE_TEMPLATE_STATE },
  27: { name: 'leave-policy', states: LEAVE_POLICY_STATE },
  28: { name: 'leave-request', states: LEAVE_REQUEST_STATE },
  29: { name: 'leave-balance', states: LEAVE_BALANCE_STATE },
  30: { name: 'overtime-record', states: OVERTIME_RECORD_STATE },
  31: { name: 'task', states: TASK_STATE },
  32: { name: 'visit', states: VISIT_STATE },
  33: { name: 'incident', states: INCIDENT_STATE },
  34: { name: 'asset-item', states: ASSET_ITEM_STATE },
  35: { name: 'asset-txn', states: ASSET_TXN_STATE },
  36: { name: 'scorecard', states: SCORECARD_STATE },
  37: { name: 'sla-record', states: SLA_RECORD_STATE },
  38: { name: 'report-run', states: REPORT_RUN_STATE },
  39: { name: 'audit-entry', states: AUDIT_ENTRY_STATE },
  40: { name: 'credential', states: CREDENTIAL_STATE },
  41: { name: 'device', states: DEVICE_STATE },
  42: { name: 'exception-item', states: EXCEPTION_ITEM_STATE },
  43: { name: 'day-close', states: DAY_CLOSE_STATE },
  44: { name: 'role-assignment', states: ROLE_ASSIGNMENT_STATE },
  45: { name: 'consent-notice', states: CONSENT_NOTICE_STATE },
  46: { name: 'region', states: REGION_STATE },
  47: { name: 'sla-rule', states: SLA_RULE_STATE },
  48: { name: 'site-contract', states: SITE_CONTRACT_STATE },
  49: { name: 'onboarding-case', states: ONBOARDING_CASE_STATE },
  50: { name: 'media-item', states: MEDIA_ITEM_STATE },
  51: { name: 'deduction-statement', states: DEDUCTION_STATEMENT_STATE },
  52: { name: 'report-template', states: REPORT_TEMPLATE_STATE },
  53: { name: 'proof-of-service-pack', states: PROOF_OF_SERVICE_PACK_STATE },
  54: { name: 'report-schedule', states: REPORT_SCHEDULE_STATE },
  55: { name: 'integration-setting', states: INTEGRATION_SETTING_STATE },
  56: { name: 'notification', states: NOTIFICATION_STATE },
  57: { name: 'retention-action', states: RETENTION_ACTION_STATE },
  60: { name: 'branch', states: BRANCH_STATE },
  61: { name: 'post', states: POST_STATE },
  62: { name: 'schedule', states: SCHEDULE_STATE },
  63: { name: 'setting', states: SETTING_STATE },
  64: { name: 'movement-order', states: MOVEMENT_ORDER_STATE },
  65: { name: 'org', states: ORG_STATE },
  66: { name: 'admin', states: ADMIN_STATE },
  67: { name: 'day-mark', states: DAY_MARK_STATE },
  68: { name: 'holiday', states: HOLIDAY_STATE },
  69: { name: 'task-type', states: TASK_TYPE_STATE },
  70: { name: 'location', states: LOCATION_STATE },
  71: { name: 'live-presence', states: LIVE_PRESENCE_STATE },
  72: { name: 'outbox', states: OUTBOX_STATE },
  73: { name: 'session', states: SESSION_STATE },
  74: { name: 'data-request', states: DATA_REQUEST_STATE },
  75: { name: 'legal-hold', states: LEGAL_HOLD_STATE },
  76: { name: 'retention-run', states: RETENTION_RUN_STATE },
  77: { name: 'plan-change', states: PLAN_CHANGE_STATE },
  78: { name: 'kyc-identifier', states: KYC_IDENTIFIER_STATE },
} as const;

export type PlaceNumber = keyof typeof PLACES;
/** Place number (xx) of a state code. */
export const placeOf = (code: number): number => Math.floor(code / 100);

// R9: site, geo-fence and shift (places 15, 16, 17) are replaced by branch (60), post (61, owns the fence) and schedule (62).
// Their codes stay in this file so a retired number is never reused. No new table uses them. Client (13), contract (14), sla (47), site-contract (48),
// credential, device, kyc, face, onboarding, media, asset, report-template/schedule, retention keep the codes written in ENTITY-MODEL.
// 0007 tables use places that ENTITY-MODEL already numbered: 22, 25, 26, 40, 41, 43, 44, 45, 49, 50. 0008 section 10 mints place 73 (session).

// ---------------------------------------------------------------------------------------------------------------
// Enum domains. NOT states. Plain smallint columns. They never go in a state column and never use xxyy.
// Sources: lld 4.2, ENTITY-MODEL, SCOPE-SYNC-R9. Allowed after the freeze: add a value (bump schema_version). Never renumber.
// ---------------------------------------------------------------------------------------------------------------
export const ORIGIN = { device: 1, correction: 2 } as const;
/** break_start and break_end are the R9 additions (on-break). lld 4.2 had in and out only. */
export const DIRECTION = { in: 1, out: 2, break_start: 3, break_end: 4 } as const;
export const METHOD = { gps_pin: 1, face: 2 } as const;
export const ROLE_TYPE = { site_bound: 1, mobile: 2 } as const;
export const FALLBACK_REASON = { none: 0, face_fail: 1, face_unavailable: 2, consent_declined: 3, role_exempt: 4 } as const;
export const INTEGRITY = { trusted: 1, flagged: 2, unknown: 3 } as const;
export const GEO_TRUST = { not_applicable: 0, ok: 1, low: 2, bad: 3 } as const;
export const FACE_LIVENESS = { pass: 1, fail: 2, not_run: 3 } as const;
export const CHECK_RESULT = { pass: 1, needs_approval: 2 } as const;
export const CHECK_REASON = {
  geo_outside: 1, geo_low_trust: 2, geo_bad_trust: 3, geo_missing: 4, device_flagged: 5,
  face_fail: 6, face_unavailable_required: 7, clock_skew: 8, off_plan: 9, staff_not_active: 10,
  settings_missing: 11,   // loop 4: a setting the check reads was not in force; the punch is held for a person, never left at received
} as const;
export const CORRECTION_KIND = { add_missed_in: 1, add_missed_out: 2, change_time: 3, approve_failed_check: 4, void: 5 } as const;
export const EXCEPTION_KIND = {
  failed_check: 1, late_login: 2, missed_punch: 3, sync_conflict: 4, late_sync_after_close: 5, geo_exit: 6, post_short: 7,
} as const;
export const EXCEPTION_SEVERITY = { info: 1, warn: 2, act_now: 3 } as const;
export const EXCEPTION_RESOLUTION = {
  approved: 1, corrected: 2, dismissed: 3, escalated: 4, marked_coming: 5, marked_absent: 6, marked_excused: 7,
} as const;
export const AUDIT_REASON = {
  system_rule: 1, sync_receive: 2, check_pass: 3, check_fail: 4, manager_approve: 5, manager_decline: 6, correction_applied: 7,
  void: 8, day_close: 9, reopen: 10, supervisor_enrol: 11, late_after_close: 12, retention: 13, other: 14,
} as const;
export const CONSENT_PURPOSE = {
  identity_check: 1, face_match: 2, location_at_punch: 3, location_trail: 4, document_storage: 5, communications: 6,
} as const;
export const CONSENT_DECISION = { granted: 1, declined: 2, withdrawn: 3 } as const;
export const ASSIGNMENT_SOURCE = { manual: 1, pattern: 2, swap: 3, replacement: 4 } as const;
export const OT_MODEL = { shift_model: 1, interval_model: 2 } as const;
export const OT_FLAG_KIND = { past_shift: 1, back_to_back: 2, h24: 3, h36: 4, mobile_excess: 5 } as const;
export const SETTING_SCOPE = { org: 1, branch: 2 } as const;
export const SETTING_PROVENANCE = { reference_default: 1, mohan_set: 2 } as const;
export const DOCUMENT_OWNER_KIND = { staff: 1, leave_request: 2 } as const;
export const DOCUMENT_KIND = { photo: 1, id: 2, bank_proof: 3, pan: 4, leave_attachment: 5 } as const;
export const CAPTURED_VIA = { self: 1, supervisor: 2 } as const;
/** 0007 enums (C03, C05). */
export const CREDENTIAL_KIND = { pin: 1, web_sign_in: 2 } as const;
export const DEVICE_PLATFORM = { android: 1, ios: 2 } as const;
export const KYC_SOURCE = { pan: 1, bank_penny_drop: 2, aadhaar_digilocker: 3, epfo: 4 } as const;
/** Manual KYC (D-KYC, 2026-11-12): only pan and bank_penny_drop (the bank account) are asked for. 3 and 4 stay so old rows read. */
export const KYC_SOURCE_ASKED: readonly number[] = [1, 2];
/** The reviewer's name-check decision on kyc_identifier.name_check_result. */
export const NAME_CHECK = { match: 1, override: 2 } as const;
export const KYC_RESULT = { match: 1, near: 2, mismatch: 3, not_found: 4, unavailable: 5 } as const;
/** Day mark codes (R9 leave/attendance display codes). The integer is stored; the letters are the alias. */
export const DAY_MARK = { P: 1, H: 2, A: 3, HOL: 4, CL: 5, SL: 6, EL: 7, UL: 8, EM: 9, CO: 10, OS: 11, WO: 12, UA: 13, FD: 14 } as const; // 12-14: C07 R4, read-only, never stored (day_mark check stays 1..11)
/** C07 R6 (K15): the correction reason pick list. An enum domain, not a state. Stored in correction.request_reason. */
export const CORRECTION_REASON = { forgot_check_in: 1, forgot_check_out: 2, no_signal: 3, phone_problem: 4, face_check_failed: 5, wrong_post: 6, other: 7 } as const;
export const LEAVE_TYPE = { CL: 1, SL: 2, EL: 3, UL: 4, EM: 5, CO: 6, HD: 7 } as const;
export const LEAVE_ACCRUAL_KIND = { annual_grant: 1, monthly: 2 } as const;
export const HALF_DAY_PART = { first: 1, second: 2 } as const;
export const TASK_PRIORITY = { low: 1, normal: 2, high: 3 } as const;
export const INCIDENT_TYPE = { equipment_fault: 1, access_refused: 2, safety_concern: 3, client_complaint: 4, other: 5 } as const;
export const INCIDENT_SEVERITY = { low: 1, medium: 2, high: 3 } as const;
export const NOTIFICATION_CHANNEL = { push: 1, in_app: 2 } as const;
export const REPORT_KIND = {
  attendance_grid: 1, ot: 2, daily_absent: 3, missing_on_duty: 4, mo_overdue: 5, shift: 6, attendance_export: 7,
  attendance_detail: 8, absentee: 9, understaffed: 10, shortage: 11, visit: 12, late: 13,   // 0009
  movement_summary: 14, exceptions_summary: 15, coverage_by_post: 16,   // track round (2026-11-13): no schema change, report_kind runs 1 to 20
} as const;
export const REPORT_SCOPE = { org: 1, branch: 2, post: 3, staff: 4 } as const;
export const REPORT_TRIGGER = { manual: 1, scheduled: 2 } as const;

/** 0009 enums. */
export const DATA_REQUEST_KIND = { withdraw: 1, erase: 2, copy: 3 } as const;
/** The five data categories ADM-19 retention, legal hold and erasure speak of. */
export const DATA_CATEGORY = { face_template: 1, selfie: 2, location_trail: 3, kyc_identifiers: 4, attendance_record: 5 } as const;
export const PLAN_CHANGE_KIND = { not_running: 1, ends_at: 2 } as const;
export const REPORT_RHYTHM = { daily: 1, weekly: 2, monthly: 3 } as const;
export const RETENTION_RUN_MODE = { plan: 1, execute: 2 } as const;
