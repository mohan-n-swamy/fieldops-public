// Identity module types (C03). Tx, Uuid, Instant and ActorRole are C02's, so one handle type crosses modules.
import type { ActorRole, Instant, Tx, Uuid } from '../platform/audit';
import type { Scope } from '../../shared/wire';
export type { ActorRole, Instant, Scope, Tx, Uuid };

/** Who made a change and when. Written to audit_entry.actor_id / actor_role / via, and to created_by / created_at. */
export interface By { actor_id: Uuid; actor_role: ActorRole; via: string; at: Instant }

/** lld 4.2 audit.reason_code (AUDIT_REASON) plus text. The audit_entry CHECK needs text for codes 5 to 12 and 14. */
export interface Reason { code: number; text: string | null }

/** How a role key is scoped (DECISIONS 7). Not on the wire: the wire Scope (C09 wire.ts, rule 11 item 5) is all or two lists.
 *  'self' is a field role: its Scope is two empty lists, and authorize lets it act on its own staff_ref only. */
export type ScopeKind = 'all' | 'listed' | 'self';

/** The signed-in caller. Built by loadActor. */
export interface Actor { staff_ref: Uuid; role_key: string; permission_keys: ReadonlySet<string>; scope: Scope }

/** What a check may be about. Give the most specific ref you have. */
export interface Target { staff_ref?: Uuid; branch_ref?: Uuid; post_ref?: Uuid; staff_in_scope?: boolean }

export type Fail<C extends string = string> = { ok: false; code: C };

export interface StaffIn {
  employee_code: string; legal_name: string; display_name: string; phone: string; is_supervisor: boolean;
  email?: string | null; preferred_language?: string | null; home_branch_ref?: Uuid | null;
  reporting_supervisor_ref?: Uuid | null; join_date?: string | null; // join_date: local date YYYY-MM-DD
}
export interface StaffRow { staff_ref: Uuid; state: number; legal_name: string; display_name: string; phone: string; is_supervisor: boolean; onboarding_progress: number }
export interface RoleInfo { role_ref: Uuid; role_key: string; role_type: 1 | 2 | null; face_required: boolean }

export interface CaptureIn {
  staff_ref: Uuid; purpose: number; notice_ref: Uuid | null; // notice_ref is ignored for a withdrawal
  decision: number; assisted_by: Uuid | null; reason_text: string | null; evidence_media_ref: Uuid | null; request_id: Uuid;
}
export interface ConsentRow { consent_id: Uuid; staff_ref: Uuid; purpose: number; notice_ref: Uuid; language: string; decision: number; state: number }
export interface NoticeRef { notice_id: Uuid; purpose: number; language: string; state: number }
export type CaptureResult = { ok: true; consent: ConsentRow; replay: boolean } | Fail;

export interface GrantIn { staff_ref: Uuid; role_ref: Uuid; valid_from: Instant | null; valid_to: Instant | null; reason_text: string; request_id: Uuid; require_scope_row?: boolean }   // require_scope_row: E32 over HTTP never grants a listed-scope role (Supervisor) to a person with no admin row, which holds the scope
export type GrantResult = { ok: true; role_assignment_id: Uuid; replay: boolean } | Fail;

/** K03. What an admin row's scope holds: everything, or lists. Regions expand to their branches (and child regions' branches) on load. */
export type ScopeIn = { all: true } | { all: false; region_refs: Uuid[]; branch_refs: Uuid[]; post_refs: Uuid[] };
export interface AdminIn { staff_ref: Uuid; login_email: string; display_name: string; role_ref: Uuid; scope: ScopeIn; request_id: Uuid }
/** link_token is the one-time set-password secret. It is returned once, to the issuer, and only its hash is stored. */
export type LinkResult = { ok: true; credential_id: Uuid; link_token: string; expires_at: Instant } | Fail;
export type AdminResult = { ok: true; admin_id: Uuid; link_token: string; expires_at: Instant } | Fail;

/** K10. Where a staff member is now. basis says which rule gave the answer (C03 DECISIONS 17). */
export interface Placement {
  staff_ref: Uuid; basis: 'open_punch' | 'scheduled' | 'no_shift_today' | 'inactive';
  current_branch_ref: Uuid | null; current_post_ref: Uuid | null; last_active_at: Instant | null;
}
/** K23. The is_supervisor flag now, since when and by whom, and every change. */
export interface FlagHistory {
  is_supervisor: boolean; since: Instant; changed_by: Uuid;
  changes: Array<{ at: Instant; actor_id: Uuid; actor_role: string; old: boolean | null; new: boolean; reason_text: string | null }>;
}

declare const grantedBrand: unique symbol;
/** A consent_id whose row is granted (2302). Only toGrantedRef makes one, so a vendor call with no consent cannot be written. */
export type GrantedConsentRef = Uuid & { readonly [grantedBrand]: true };

/**
 * BACKEND-CONTRACT rule 9 item 2: the only door for staff, role and consent writes.
 * C05 (onboarding) calls it and never writes staff. C02 and C06 use the reads.
 */
export interface IdentityPort {
  createStaff(tx: Tx, by: By, i: StaffIn, reason: Reason): Promise<{ ok: true; staff_ref: Uuid } | Fail>;
  moveStaff(tx: Tx, by: By, staff_ref: Uuid, to: number, reason: Reason): Promise<{ ok: true; from: number } | Fail>;
  setOnboardingProgress(tx: Tx, by: By, staff_ref: Uuid, percent: number): Promise<{ ok: true } | Fail>;
  grantRole(tx: Tx, by: By, g: GrantIn): Promise<GrantResult>;
  captureConsent(tx: Tx, by: By, i: CaptureIn): Promise<CaptureResult>;
  getStaff(tx: Tx, staff_ref: Uuid): Promise<StaffRow | null>;
  getRole(tx: Tx, role_ref: Uuid): Promise<RoleInfo | null>;
  staffRole(tx: Tx, staff_ref: Uuid, at: Instant): Promise<RoleInfo | null>;
  consentGranted(tx: Tx, staff_ref: Uuid, purpose: number): Promise<GrantedConsentRef | null>;
  deviceState(tx: Tx, device_ref: Uuid): Promise<number | null>;
}
