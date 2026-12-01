import { CONSENT_DECISION, CONSENT_RECORD_STATE, DOCUMENT_OWNER_KIND, KYC_IDENTIFIER_STATE } from '../../shared/state-codes';
import type { Instant, Kind, Tx, Uuid } from './types';

const T: Record<Kind, { table: string; pk: string }> = {           // constants only, never user input
  case: { table: 'onboarding_case', pk: 'case_id' },
  document: { table: 'document', pk: 'document_id' },
  kyc: { table: 'kyc_check', pk: 'kyc_check_id' },
  face: { table: 'face_template', pk: 'face_template_id' },
};

// ---- the one state door (service.move calls these two, then audit) ----
export async function lockState(tx: Tx, kind: Kind, id: Uuid): Promise<number | null> {
  const { rows } = await tx.query<{ state: number }>(`select state from ${T[kind].table} where ${T[kind].pk} = $1 for update`, [id]);
  return rows[0]?.state ?? null;
}
export async function setState(tx: Tx, kind: Kind, id: Uuid, to: number): Promise<void> {
  await tx.query(`update ${T[kind].table} set state = $2 where ${T[kind].pk} = $1`, [id, to]);
}

// ---- onboarding_case ----
export interface CaseRow { case_id: Uuid; staff_ref: Uuid; enrolled_by: Uuid; enrolled_via: number; approved_role_ref: Uuid | null; state: number }
const CASE_COLS = 'case_id, staff_ref, enrolled_by, enrolled_via, approved_role_ref, state';
export async function getCase(tx: Tx, case_id: Uuid): Promise<CaseRow | null> {
  return (await tx.query<CaseRow>(`select ${CASE_COLS} from onboarding_case where case_id = $1`, [case_id])).rows[0] ?? null;
}
export async function latestCaseOf(tx: Tx, staff_ref: Uuid): Promise<CaseRow | null> {
  return (await tx.query<CaseRow>(`select ${CASE_COLS} from onboarding_case where staff_ref = $1 order by created_at desc limit 1`, [staff_ref])).rows[0] ?? null;
}
export async function listCases(tx: Tx, state: number | null): Promise<CaseRow[]> {
  return (await tx.query<CaseRow>(`select ${CASE_COLS} from onboarding_case where ($1::integer is null or state = $1) order by created_at`, [state])).rows;
}
export async function insertCase(tx: Tx, r: { case_id: Uuid; staff_ref: Uuid; enrolled_by: Uuid; enrolled_via: number; created_at: Instant; state: number }): Promise<void> {
  await tx.query(
    `insert into onboarding_case (case_id, staff_ref, enrolled_by, enrolled_via, created_at, created_by, state) values ($1, $2, $3, $4, $5, $3, $6)`,
    [r.case_id, r.staff_ref, r.enrolled_by, r.enrolled_via, r.created_at, r.state]);
}
export async function markSubmitted(tx: Tx, case_id: Uuid, at: Instant): Promise<void> {
  await tx.query('update onboarding_case set submitted_at = $2 where case_id = $1', [case_id, at]);
}
export async function markReviewed(tx: Tx, case_id: Uuid, by: Uuid, at: Instant, note: string, role_ref: Uuid | null): Promise<void> {
  await tx.query(
    'update onboarding_case set reviewed_by = $2, reviewed_at = $3, review_note = $4, approved_role_ref = coalesce($5, approved_role_ref) where case_id = $1',
    [case_id, by, at, note, role_ref]);
}
export async function setGateResult(tx: Tx, case_id: Uuid, g: { met: boolean; missing: string[]; at: Instant }): Promise<void> {
  await tx.query('update onboarding_case set gate_result = $2 where case_id = $1', [case_id, JSON.stringify(g)]);
}

// ---- document (C01 0001_core) ----
export interface DocRow { document_id: Uuid; kind: number; state: number }
export async function docsOf(tx: Tx, staff_ref: Uuid, states: readonly number[]): Promise<DocRow[]> {
  return (await tx.query<DocRow>(
    'select document_id, kind, state from document where owner_kind = $1 and owner_ref = $2 and state = any($3::integer[]) order by captured_at',
    [DOCUMENT_OWNER_KIND.staff, staff_ref, states])).rows;
}
export async function insertDocument(tx: Tx, r: {
  document_id: Uuid; owner_ref: Uuid; kind: number; media_ref: Uuid; masked_identifier: string | null; captured_at: Instant;
  captured_by: Uuid; captured_via: number; expiry_date: string | null; supersedes_document_ref: Uuid | null; state: number;
}): Promise<void> {
  await tx.query(
    `insert into document (document_id, owner_kind, owner_ref, kind, media_ref, masked_identifier, captured_at, captured_by, captured_via,
                           expiry_date, supersedes_document_ref, state)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [r.document_id, DOCUMENT_OWNER_KIND.staff, r.owner_ref, r.kind, r.media_ref, r.masked_identifier, r.captured_at, r.captured_by,
     r.captured_via, r.expiry_date, r.supersedes_document_ref, r.state]);
}

// ---- kyc_check ----
export interface KycRow {
  kyc_check_id: Uuid; staff_ref: Uuid; case_ref: Uuid; source: number; consent_ref: Uuid; evidence_ref: Uuid; attempts: number; state: number;
}
const KYC_COLS = 'kyc_check_id, staff_ref, case_ref, source, consent_ref, evidence_ref, attempts, state';
export async function getKyc(tx: Tx, id: Uuid): Promise<KycRow | null> {
  return (await tx.query<KycRow>(`select ${KYC_COLS} from kyc_check where kyc_check_id = $1`, [id])).rows[0] ?? null;
}
export async function kycOf(tx: Tx, staff_ref: Uuid, states: readonly number[]): Promise<KycRow[]> {
  return (await tx.query<KycRow>(`select ${KYC_COLS} from kyc_check where staff_ref = $1 and state = any($2::integer[])`, [staff_ref, states])).rows;
}
export async function insertKyc(tx: Tx, r: {
  kyc_check_id: Uuid; staff_ref: Uuid; case_ref: Uuid; source: number; consent_ref: Uuid; evidence_ref: Uuid;
  requested_at: Instant; created_by: Uuid; supersedes_kyc_check_ref: Uuid | null; state: number;
}): Promise<void> {
  await tx.query(
    `insert into kyc_check (kyc_check_id, staff_ref, case_ref, source, consent_ref, evidence_ref, requested_at, created_by, attempts,
                            supersedes_kyc_check_ref, state)
     values ($1, $2, $3, $4, $5, $6, $7, $8, 0, $9, $10)`,
    [r.kyc_check_id, r.staff_ref, r.case_ref, r.source, r.consent_ref, r.evidence_ref, r.requested_at, r.created_by,
     r.supersedes_kyc_check_ref, r.state]);
}
export async function setKycResult(tx: Tx, id: Uuid, r: { result: number | null; score: number | null; masked: string | null; provider_ref: string | null; checked_at: Instant }): Promise<void> {
  await tx.query('update kyc_check set result = $2, score = $3, masked = $4, provider_ref = $5, checked_at = $6 where kyc_check_id = $1',
    [id, r.result, r.score, r.masked, r.provider_ref, r.checked_at]);
}
export async function setKycOverride(tx: Tx, id: Uuid, by: Uuid, reason: string): Promise<void> {
  await tx.query('update kyc_check set override_by = $2, override_reason = $3 where kyc_check_id = $1', [id, by, reason]);
}
// ---- kyc_identifier (0010, D-KYC): the typed PAN and bank account. Personal data: erasable, never copied into audit rows or events. ----
export interface IdentifierV { pan_number: string; pan_name: string; bank_account_number: string; ifsc: string; bank_holder_name: string }
export interface IdentifierRow {
  identifier_id: Uuid; staff_ref: Uuid; case_ref: Uuid; pan_number: string; pan_name: string; bank_account_number: string; ifsc: string; bank_holder_name: string;
  name_check_result: number | null; name_check_reason: string | null;
}
const ID_COLS = 'identifier_id, staff_ref, case_ref, pan_number, pan_name, bank_account_number, ifsc, bank_holder_name, name_check_result, name_check_reason';
export async function identifierOf(tx: Tx, staff_ref: Uuid, lock = false): Promise<IdentifierRow | null> {
  return (await tx.query<IdentifierRow>(`select ${ID_COLS} from kyc_identifier where staff_ref = $1 and state = $2${lock ? ' for update' : ''}`, [staff_ref, KYC_IDENTIFIER_STATE.recorded])).rows[0] ?? null;
}
export async function insertIdentifier(tx: Tx, r: { identifier_id: Uuid; staff_ref: Uuid; case_ref: Uuid; v: IdentifierV; at: Instant; by: Uuid }): Promise<void> {
  await tx.query(
    `insert into kyc_identifier (identifier_id, staff_ref, case_ref, pan_number, pan_name, bank_account_number, ifsc, bank_holder_name, recorded_at, recorded_by, created_at, created_by, state)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$9,$10,$11)`,
    [r.identifier_id, r.staff_ref, r.case_ref, r.v.pan_number, r.v.pan_name, r.v.bank_account_number, r.v.ifsc, r.v.bank_holder_name, r.at, r.by, KYC_IDENTIFIER_STATE.recorded]);
}
/** A re-typed set: new values, the reviewer's name-check decision cleared (it was about the old values). */
export async function replaceIdentifier(tx: Tx, id: Uuid, case_ref: Uuid, v: IdentifierV, at: Instant, by: Uuid): Promise<void> {
  await tx.query(
    `update kyc_identifier set case_ref = $2, pan_number = $3, pan_name = $4, bank_account_number = $5, ifsc = $6, bank_holder_name = $7, recorded_at = $8, recorded_by = $9,
            name_check_result = null, name_check_reason = null, name_check_by = null, name_check_at = null where identifier_id = $1`,
    [id, case_ref, v.pan_number, v.pan_name, v.bank_account_number, v.ifsc, v.bank_holder_name, at, by]);
}
export async function setNameCheck(tx: Tx, id: Uuid, result: number, reason: string | null, by: Uuid, at: Instant): Promise<void> {
  await tx.query('update kyc_identifier set name_check_result = $2, name_check_reason = $3, name_check_by = $4, name_check_at = $5 where identifier_id = $1', [id, result, reason, by, at]);
}
/** Erase: the five typed values go; the decision, who and when stay. Returns how many rows were erased. */
export async function eraseIdentifiers(tx: Tx, staff_ref: Uuid, at: Instant): Promise<number> {
  return (await tx.query(
    `update kyc_identifier set pan_number = null, pan_name = null, bank_account_number = null, ifsc = null, bank_holder_name = null, erased_at = $3, state = $2
      where staff_ref = $1 and state = $4 returning identifier_id`, [staff_ref, KYC_IDENTIFIER_STATE.erased, at, KYC_IDENTIFIER_STATE.recorded])).rows.length;
}

// ---- face_template ----
export async function facesOf(tx: Tx, staff_ref: Uuid, states: readonly number[]): Promise<Array<{ face_template_id: Uuid; state: number }>> {
  return (await tx.query<{ face_template_id: Uuid; state: number }>(
    'select face_template_id, state from face_template where staff_ref = $1 and state = any($2::integer[]) order by enrolled_at desc',
    [staff_ref, states])).rows;
}
/** The newest template of the staff in one of `states`, with the columns the reads below expose. */
export async function faceRow(tx: Tx, staff_ref: Uuid, states: readonly number[]): Promise<{
  face_template_id: Uuid; provider_template_ref: string; quality_bp: number; enrolled_at: Date; enrolled_via: number; state: number } | null> {
  return (await tx.query<{ face_template_id: Uuid; provider_template_ref: string; quality_bp: number; enrolled_at: Date; enrolled_via: number; state: number }>(
    `select face_template_id, provider_template_ref, quality_bp, enrolled_at, enrolled_via, state from face_template
      where staff_ref = $1 and state = any($2::integer[]) order by enrolled_at desc limit 1`, [staff_ref, states])).rows[0] ?? null;
}
export async function insertFace(tx: Tx, r: {
  face_template_id: Uuid; staff_ref: Uuid; consent_ref: Uuid; selfie_media_ref: Uuid; provider_template_ref: string; quality_bp: number;
  enrolled_at: Instant; enrolled_by: Uuid; enrolled_via: number; supersedes_face_template_ref: Uuid | null; state: number;
}): Promise<void> {
  await tx.query(
    `insert into face_template (face_template_id, staff_ref, consent_ref, selfie_media_ref, provider_template_ref, quality_bp,
                                enrolled_at, enrolled_by, enrolled_via, supersedes_face_template_ref, state)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [r.face_template_id, r.staff_ref, r.consent_ref, r.selfie_media_ref, r.provider_template_ref, r.quality_bp,
     r.enrolled_at, r.enrolled_by, r.enrolled_via, r.supersedes_face_template_ref, r.state]);
}

// ---- reads of other modules' tables (SELECT only) ----
export async function staffRow(tx: Tx, staff_ref: Uuid): Promise<{ staff_id: Uuid; legal_name: string; onboarding_progress: number; state: number } | null> {
  return (await tx.query<{ staff_id: Uuid; legal_name: string; onboarding_progress: number; state: number }>(
    'select staff_id, legal_name, onboarding_progress, state from staff where staff_id = $1', [staff_ref])).rows[0] ?? null;
}
export async function roleRow(tx: Tx, role_ref: Uuid): Promise<{ role_id: Uuid; role_type: number | null; face_required: boolean; state: number } | null> {
  return (await tx.query<{ role_id: Uuid; role_type: number | null; face_required: boolean; state: number }>(
    'select role_id, role_type, face_required, state from role where role_id = $1', [role_ref])).rows[0] ?? null;
}
/** The granted, unexpired consent of this staff for this purpose (same test as C04 pgConsentGate), or null. */
export async function grantedConsent(tx: Tx, staff_ref: Uuid, purpose: number, at: Instant): Promise<Uuid | null> {
  const { rows } = await tx.query<{ consent_id: Uuid }>(
    `select consent_id from consent_record
      where staff_ref = $1 and purpose = $2 and state = $3 and decision = $4 and (expires_at is null or expires_at > $5::timestamptz)`,
    [staff_ref, purpose, CONSENT_RECORD_STATE.granted, CONSENT_DECISION.granted, at]);
  return rows[0]?.consent_id ?? null;
}
