import type { FaceEnrollIn, FaceEnrollOut, KycSource } from '../../adapters/types';
import {
  DOCUMENT_KIND, DOCUMENT_STATE as D, FACE_TEMPLATE_STATE as F, KYC_CHECK_STATE as K, KYC_SOURCE, ONBOARDING_CASE_STATE as C,
} from '../../shared/state-codes';

export type Uuid = string;
export type Instant = string;                                      // ISO 8601 instant in UTC (E4)
/** A pg Client or PoolClient already inside a transaction, connected as role fo_onboarding. */
export interface Tx { query<T = any>(sql: string, params?: unknown[]): Promise<{ rows: T[] }> }

export type ActorRole = 'owner' | 'ops_head' | 'supervisor' | 'field_worker' | 'system';
export interface Actor { id: Uuid; role: ActorRole; via: string }  // via = screen id or job name
export interface Reason { code: number; text: string | null }      // code is an AUDIT_REASON value. Same shape as C03 Reason

/** Same fields as C02 AuditAppend. The composition root binds append to appendAudit (backend/src/modules/platform/audit.ts). */
export interface AuditPort {
  append(tx: Tx, a: {
    entity_type: number; entity_id: Uuid; actor_id: Uuid; actor_role: ActorRole; via: string;
    reason_code: number; reason_text?: string | null; from_state?: number | null; to_state?: number | null; at?: Instant;
  }): Promise<unknown>;
}

/** Same shape as C03 By: who made a change and when. */
export interface By { actor_id: Uuid; actor_role: ActorRole; via: string; at: Instant }
export type Fail = { ok: false; code: string };
/** The C01 staff NOT NULL columns the caller supplies. C03 adds onboarding_progress 0, created_at, created_by and the state. */
export interface NewStaff { employee_code: string; legal_name: string; display_name: string; phone: string; is_supervisor: boolean }
/** The four methods of C03 IdentityPort (BACKEND-CONTRACT rule 9 item 2) that C05 calls, in C03's shapes. Every staff and role write goes through it. */
export interface IdentityPort {
  createStaff(tx: Tx, by: By, i: NewStaff, reason: Reason): Promise<{ ok: true; staff_ref: Uuid } | Fail>;
  moveStaff(tx: Tx, by: By, staff_ref: Uuid, to: number, reason: Reason): Promise<{ ok: true; from: number } | Fail>;
  setOnboardingProgress(tx: Tx, by: By, staff_ref: Uuid, percent: number): Promise<{ ok: true } | Fail>;
  grantRole(tx: Tx, by: By, g: { staff_ref: Uuid; role_ref: Uuid; valid_from: Instant | null; valid_to: Instant | null; reason_text: string; request_id: Uuid }):
    Promise<{ ok: true; role_assignment_id: Uuid; replay: boolean } | Fail>;
}
/** Config module. Returns the value of the setting row effective at `at` (rule 6), or undefined when no row is. */
export interface SettingsPort { get(tx: Tx, key: string, at: Instant): Promise<unknown> }
/** C02 isStored (rule 11 item 3): true once media_item holds the bytes. Production binding: index.ts `media`. */
export interface MediaPort { isStored(tx: Tx, media_ref: Uuid): Promise<boolean>; mediaFitsPerson(tx: Tx, media_ref: Uuid, a: { staff_ref: Uuid; actor_id: Uuid }): Promise<boolean> }
/** C02 systemActor (rule 11 item 3): the system_actor row named 'onboarding' (C01 0007 seed). Production binding: index.ts `actors`. */
export interface SystemActorPort { systemActor(tx: Tx, name: 'onboarding'): Promise<Uuid> }

export interface Deps {
  audit: AuditPort; identity: IdentityPort; settings: SettingsPort; media: MediaPort; actors: SystemActorPort;
  face: { enroll(i: FaceEnrollIn): Promise<FaceEnrollOut> };             // C04
  now: () => Instant;
}

export type Result<T> =
  | { ok: true; value: T }
  | { ok: false; code: string; status: number; details?: Record<string, unknown> };

// ---- setting keys (rows of C01 setting) ----
// D-KYC (Mohan, 2026-11-12): KYC is PAN and bank account only, checked by a person. The setting onboarding_required_kyc_sources and the vendor retry budget are no longer read.

// ---- the move table. Local code, not codes (rule 5). lld 4.1 gives meanings; these are the legal arrows. ----
export type Kind = 'case' | 'document' | 'kyc' | 'face';
export const MOVES: Record<Kind, Record<number, readonly number[]>> = {
  case: {
    [C.collecting]: [C.submitted],
    [C.submitted]: [C.sent_back, C.approved, C.rejected],
    [C.sent_back]: [C.submitted, C.rejected],
    [C.approved]: [C.gate_met, C.rejected],
    [C.gate_met]: [C.closed],
    [C.rejected]: [],
    [C.closed]: [],
  },
  document: {
    [D.captured]: [D.accepted, D.rejected, D.superseded],
    [D.accepted]: [D.superseded, D.expired, D.purged],
    [D.rejected]: [D.superseded, D.purged],
    [D.superseded]: [D.purged],
    [D.expired]: [D.purged],
    [D.purged]: [],
  },
  kyc: {
    [K.requested]: [K.passed, K.failed, K.superseded],   // the reviewer marks a check; 2503 mismatch_review is no longer entered (old rows may still sit there)
    [K.passed]: [K.superseded, K.purged],
    [K.mismatch_review]: [K.overridden_pass, K.failed, K.superseded],
    [K.overridden_pass]: [K.superseded, K.purged],
    [K.failed]: [K.superseded, K.purged],
    [K.superseded]: [K.purged],
    [K.purged]: [],
  },
  face: {
    [F.enrolling]: [F.active, F.superseded, F.purged],   // 0009: erase and retention may purge a template that never became active
    [F.active]: [F.suspended, F.superseded, F.purged],
    [F.suspended]: [F.active, F.superseded, F.purged],
    [F.superseded]: [F.purged],
    [F.purged]: [],
  },
};

// ---- enum helpers over the C01 enums ----
export const KIND_NAME: Record<number, string> = Object.fromEntries(Object.entries(DOCUMENT_KIND).map(([n, v]) => [v, n]));
export const SOURCE_NAME: Record<number, KycSource> = Object.fromEntries(Object.entries(KYC_SOURCE).map(([n, v]) => [v, n as KycSource]));
export const SOURCE_CODE: Record<string, number> = { ...KYC_SOURCE };
/** Which document proves which KYC source. */
export const EVIDENCE_KIND: Record<number, number> = {
  [KYC_SOURCE.pan]: DOCUMENT_KIND.pan,
  [KYC_SOURCE.bank_penny_drop]: DOCUMENT_KIND.bank_proof,
  [KYC_SOURCE.aadhaar_digilocker]: DOCUMENT_KIND.id,
  [KYC_SOURCE.epfo]: DOCUMENT_KIND.id,
};
/** D-KYC: the papers the reviewer compares the typed numbers with: photo, bank proof and PAN. The ID document (Aadhaar) is no longer asked for; one that was captured still reads. */
export const REQUIRED_DOC_KINDS: readonly number[] = [DOCUMENT_KIND.photo, DOCUMENT_KIND.bank_proof, DOCUMENT_KIND.pan];
/** Staff kinds this module may attach (leave_attachment belongs to leave). */
export const STAFF_DOC_KINDS: readonly number[] = [DOCUMENT_KIND.photo, DOCUMENT_KIND.id, DOCUMENT_KIND.bank_proof, DOCUMENT_KIND.pan];
