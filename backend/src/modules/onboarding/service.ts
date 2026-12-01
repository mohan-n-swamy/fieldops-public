import { randomUUID } from 'node:crypto';
import {
  AUDIT_REASON as R, CAPTURED_VIA, CONSENT_PURPOSE, DOCUMENT_STATE as D, FACE_TEMPLATE_STATE as F, KYC_CHECK_STATE as K, KYC_IDENTIFIER_STATE, KYC_RESULT, KYC_SOURCE,
  KYC_SOURCE_ASKED, NAME_CHECK, ONBOARDING_CASE_STATE as C, ROLE_STATE, STAFF_STATE as S, placeOf,
} from '../../shared/state-codes';
import { appendEventLog } from '../platform';
import * as repo from './repo';
import { approvalBlockers, canMove, checkIdentifiers, deployGate, maskTail, progressPct, requiredDocKinds, type GateInput, type GateResult, type IdentifierIn } from './rules';
import {
  EVIDENCE_KIND, KIND_NAME, STAFF_DOC_KINDS,
  type Actor, type By, type Deps, type Kind, type Reason, type Result, type Tx, type Uuid,
} from './types';

const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const fail = (code: string, status: number, details?: Record<string, unknown>): Result<never> => ({ ok: false, code, status, details });

const PLACE: Record<Kind, number> = { case: placeOf(C.collecting), document: placeOf(D.captured), kyc: placeOf(K.requested), face: placeOf(F.enrolling) };
const OPEN_CASE: readonly number[] = [C.collecting, C.submitted, C.sent_back, C.approved];
const viaOf = (a: Actor): number => (a.role === 'supervisor' ? CAPTURED_VIA.supervisor : CAPTURED_VIA.self);
const MASK_OK = /^[*Xx\- ]*[A-Za-z0-9]{0,4}$/;                     // mask characters, then at most 4 trailing characters
/** provider_template_ref of a reference a person accepted while no face vendor is wired. adapters/face.ts never sends it to a vendor. */
export const MANUAL_FACE_REF = 'manual-no-vendor';
const SYS_RULE: Reason = { code: R.system_rule, text: null };
const byOf = (d: Deps, a: Actor): By => ({ actor_id: a.id, actor_role: a.role, via: a.via, at: d.now() });
/** An IdentityPort refusal after C05 has written: throw, so the caller's transaction rolls back and nothing half-done commits. */
function must(r: { ok: boolean; code?: string }, what: string): void { if (!r.ok) throw new Error(`identity ${what} refused: ${r.code}`); }

// ---- the one door ----
async function audit(tx: Tx, d: Deps, kind: Kind, id: Uuid, actor: Actor, reason: Reason, from: number | null, to: number): Promise<void> {
  await d.audit.append(tx, {
    entity_type: PLACE[kind], entity_id: id, actor_id: actor.id, actor_role: actor.role, via: actor.via,
    reason_code: reason.code, reason_text: reason.text, from_state: from, to_state: to, at: d.now(),
  });
  // the review queue (ADM-14) refreshes from the feed; a case entering or leaving a state is the nudge
  if (kind === 'case') await appendEventLog(tx, { kind: from === null ? 'onboarding.created' : 'onboarding.moved', entity_type: PLACE[kind], entity_id: id, actor_id: actor.id, payload: { to_state: to }, at: d.now() });
}
async function move(tx: Tx, d: Deps, kind: Kind, id: Uuid, to: number, actor: Actor, reason: Reason): Promise<void> {
  const from = await repo.lockState(tx, kind, id);
  if (from === null) throw new Error(`${kind} ${id} not found`);
  if (!canMove(kind, from, to)) throw new Error(`illegal move ${kind} ${from} -> ${to}`);
  await repo.setState(tx, kind, id, to);
  await audit(tx, d, kind, id, actor, reason, from, to);
}
const born = (tx: Tx, d: Deps, kind: Kind, id: Uuid, state: number, actor: Actor, reason: Reason) => audit(tx, d, kind, id, actor, reason, null, state);
const systemActor = async (tx: Tx, d: Deps): Promise<Actor> => ({ id: await d.actors.systemActor(tx, 'onboarding'), role: 'system', via: 'onboarding' });

// ---- reads ----
async function loadGateInput(tx: Tx, d: Deps, c: repo.CaseRow): Promise<GateInput> {
  const docs = await repo.docsOf(tx, c.staff_ref, [D.captured, D.accepted, D.rejected, D.expired]);
  const kyc = (await repo.kycOf(tx, c.staff_ref, [K.requested, K.passed, K.mismatch_review, K.overridden_pass, K.failed])).filter((x) => KYC_SOURCE_ASKED.includes(x.source));   // D-KYC: a legacy Aadhaar or EPFO row waits for nobody
  const idRow = await repo.identifierOf(tx, c.staff_ref);
  const face = await repo.facesOf(tx, c.staff_ref, [F.enrolling, F.active, F.suspended]);
  const consent = await repo.grantedConsent(tx, c.staff_ref, CONSENT_PURPOSE.identity_check, d.now());
  const role = c.approved_role_ref ? await repo.roleRow(tx, c.approved_role_ref) : null;
  return {
    case_state: c.state, consent_identity: consent !== null,
    role: role && role.role_type !== null ? { role_type: role.role_type, face_required: role.face_required } : null,
    documents: docs.map((x) => ({ kind: x.kind, state: x.state })), kyc: kyc.map((x) => ({ source: x.source, state: x.state })),
    identifier: idRow ? { recorded: true, name_check: idRow.name_check_result } : null, face_template_state: face[0]?.state ?? null,
  };
}

// ---- the gate runner: writes gate_result and progress; approved + all items -> gate_met and staff active ----
export async function refresh(tx: Tx, d: Deps, case_id: Uuid, actor: Actor): Promise<GateResult> {
  const c = await repo.getCase(tx, case_id);
  if (!c) throw new Error(`case ${case_id} not found`);
  const input = await loadGateInput(tx, d, c);
  const g = deployGate(input);
  await repo.setGateResult(tx, case_id, { ...g, at: d.now() });
  const staff = await repo.staffRow(tx, c.staff_ref);
  const pct = progressPct(input);
  if (staff && staff.onboarding_progress !== pct) must(await d.identity.setOnboardingProgress(tx, byOf(d, actor), c.staff_ref, pct), 'setOnboardingProgress');
  if (c.state === C.approved && g.met) {
    const sys = await systemActor(tx, d);
    await move(tx, d, 'case', case_id, C.gate_met, sys, SYS_RULE);
    must(await d.identity.moveStaff(tx, byOf(d, sys), c.staff_ref, S.active, SYS_RULE), 'moveStaff');
  }
  return g;
}
async function refreshStaff(tx: Tx, d: Deps, staff_ref: Uuid, actor: Actor): Promise<void> {
  const c = await repo.latestCaseOf(tx, staff_ref);
  if (c && OPEN_CASE.includes(c.state)) await refresh(tx, d, c.case_id, actor);
}

// ---- E04 open a case ----
// K19: the enroller types the phone; C03 createStaff checks its format and that it is free. A bad input is 422, a taken phone or code 409.
const PHONE_OR_INPUT: ReadonlySet<string> = new Set(['bad_phone', 'employee_code_required', 'legal_name_required', 'display_name_required']);
export interface OpenIn { employee_code: string; legal_name: string; phone: string; display_name?: string }
export async function openCase(tx: Tx, d: Deps, actor: Actor, i: OpenIn): Promise<Result<{ case_id: Uuid; staff_ref: Uuid }>> {
  const employee_code = i.employee_code?.trim(), legal_name = i.legal_name?.trim(), phone = i.phone?.trim();
  if (!employee_code || !legal_name || !phone) return fail('invalid_input', 422, { need: ['employee_code', 'legal_name', 'phone'] });
  const reason: Reason = actor.role === 'supervisor' ? { code: R.supervisor_enrol, text: `enrolled by supervisor ${actor.id}` } : SYS_RULE;
  const created = await d.identity.createStaff(tx, byOf(d, actor),
    { employee_code, legal_name, display_name: i.display_name?.trim() || legal_name, phone, is_supervisor: false }, reason);
  if (!created.ok) return fail(created.code, PHONE_OR_INPUT.has(created.code) ? 422 : 409); // nothing written by C05 yet
  const case_id = randomUUID();
  await repo.insertCase(tx, { case_id, staff_ref: created.staff_ref, enrolled_by: actor.id, enrolled_via: viaOf(actor), created_at: d.now(), state: C.collecting });
  await born(tx, d, 'case', case_id, C.collecting, actor, reason);
  return ok({ case_id, staff_ref: created.staff_ref });
}

// ---- E10 attach a document ----
export interface DocIn { case_id: Uuid; kind: number; media_ref: Uuid; masked_identifier?: string; expiry_date?: string }
export async function attachDocument(tx: Tx, d: Deps, actor: Actor, i: DocIn): Promise<Result<{ document_id: Uuid }>> {
  const c = await repo.getCase(tx, i.case_id);
  if (!c) return fail('not_found', 404);
  if (c.state !== C.collecting && c.state !== C.sent_back) return fail('case_not_open', 409, { state: c.state });
  if (!STAFF_DOC_KINDS.includes(i.kind)) return fail('invalid_kind', 422);
  if (i.masked_identifier !== undefined && (i.masked_identifier.length > 20 || !MASK_OK.test(i.masked_identifier)))
    return fail('raw_identifier_refused', 422);                                                   // FLOWS A4: never store a raw id
  if ((await repo.grantedConsent(tx, c.staff_ref, CONSENT_PURPOSE.identity_check, d.now())) === null) return fail('consent_required', 409);  // FLOWS A1
  if (!(await d.media.isStored(tx, i.media_ref))) return fail('media_not_stored', 422);
  if (!(await d.media.mediaFitsPerson(tx, i.media_ref, { staff_ref: c.staff_ref, actor_id: actor.id }))) return fail('media_not_for_person', 409);

  const prior = (await repo.docsOf(tx, c.staff_ref, [D.captured, D.accepted, D.rejected])).filter((x) => x.kind === i.kind);
  const document_id = randomUUID();
  await repo.insertDocument(tx, {
    document_id, owner_ref: c.staff_ref, kind: i.kind, media_ref: i.media_ref, masked_identifier: i.masked_identifier ?? null,
    captured_at: d.now(), captured_by: actor.id, captured_via: viaOf(actor), expiry_date: i.expiry_date ?? null,
    supersedes_document_ref: prior[prior.length - 1]?.document_id ?? null, state: D.captured,
  });
  await born(tx, d, 'document', document_id, D.captured, actor, SYS_RULE);
  for (const p of prior) await move(tx, d, 'document', p.document_id, D.superseded, actor, SYS_RULE);
  await refresh(tx, d, c.case_id, actor);
  return ok({ document_id });
}

// ---- E12 enrol a face template ----
export async function enrolFace(tx: Tx, d: Deps, actor: Actor, i: { staff_ref: Uuid; selfie_media_ref: Uuid }):
  Promise<Result<{ status: 'enrolled'; face_template_id: Uuid } | { status: 'retake'; reason: string } | { status: 'awaiting_reviewer'; face_template_id: Uuid }>> {
  const consent_ref = await repo.grantedConsent(tx, i.staff_ref, CONSENT_PURPOSE.face_match, d.now());
  if (consent_ref === null) return fail('consent_required', 409, { purpose: 'face' });           // work goes on by gps_pin (FLOWS A7)
  if (!(await d.media.isStored(tx, i.selfie_media_ref))) return fail('media_not_stored', 422);
  if (!(await d.media.mediaFitsPerson(tx, i.selfie_media_ref, { staff_ref: i.staff_ref, actor_id: actor.id }))) return fail('media_not_for_person', 409);
  const out = await d.face.enroll({ staff_ref: i.staff_ref, consent_ref, selfie_media_ref: i.selfie_media_ref });
  if (out.status === 'blocked_no_consent') return fail('consent_required', 409, { purpose: 'face' });
  if (out.status === 'unavailable') {
    // B1: no face vendor answered. Keep the photo as a pending (enrolling) reference; a person accepts it (acceptFaceReference). Nothing here says a template exists.
    const live = await repo.facesOf(tx, i.staff_ref, [F.enrolling, F.active, F.suspended]);
    if (live.some((p) => p.state === F.active)) return fail('face_reference_exists', 409);   // an active reference is not replaced by a retake; suspend it first (ADM-03). A suspended one is replaced.
    for (const p of live) await move(tx, d, 'face', p.face_template_id, F.superseded, actor, SYS_RULE);
    const id = randomUUID();
    await repo.insertFace(tx, {
      face_template_id: id, staff_ref: i.staff_ref, consent_ref, selfie_media_ref: i.selfie_media_ref, provider_template_ref: MANUAL_FACE_REF,
      quality_bp: 0, enrolled_at: d.now(), enrolled_by: actor.id, enrolled_via: viaOf(actor), supersedes_face_template_ref: live[0]?.face_template_id ?? null, state: F.enrolling });
    await born(tx, d, 'face', id, F.enrolling, actor, { code: R.system_rule, text: 'selfie stored; no face vendor, waiting for a reviewer to accept it as the reference' });
    return ok({ status: 'awaiting_reviewer' as const, face_template_id: id });
  }
  if (out.status === 'retake') return ok({ status: 'retake' as const, reason: out.reason });

  const prior = await repo.facesOf(tx, i.staff_ref, [F.enrolling, F.active, F.suspended]);   // a vendor template replaces a manual one and a pending photo
  for (const p of prior) await move(tx, d, 'face', p.face_template_id, F.superseded, actor, SYS_RULE);   // before the insert: one live row
  const id = randomUUID();
  await repo.insertFace(tx, {
    face_template_id: id, staff_ref: i.staff_ref, consent_ref, selfie_media_ref: i.selfie_media_ref, provider_template_ref: out.template_ref,
    quality_bp: out.quality, enrolled_at: d.now(), enrolled_by: actor.id, enrolled_via: viaOf(actor),
    supersedes_face_template_ref: prior[0]?.face_template_id ?? null, state: F.enrolling,
  });
  await born(tx, d, 'face', id, F.enrolling, actor, SYS_RULE);
  await move(tx, d, 'face', id, F.active, actor, SYS_RULE);
  await refreshStaff(tx, d, i.staff_ref, actor);
  return ok({ status: 'enrolled' as const, face_template_id: id });
}

/** B1: a reviewer (ops head or owner, never the person themselves) looks at the stored enrolment photo and accepts it as the face reference.
 *  The row keeps provider ref MANUAL_FACE_REF; the audit row carries who and when. Nothing auto-matches against it: every punch is still held for a person
 *  (adapters/face.ts match). When a vendor is wired, E12 supersedes this row with a vendor template and nothing here is undone. The gate is refreshed in the same transaction. */
export async function acceptFaceReference(tx: Tx, d: Deps, actor: Actor, case_id: Uuid, reason_text: string | undefined): Promise<Result<{ face_template_id: Uuid; state: number; gate: GateResult }>> {
  const c = await repo.getCase(tx, case_id);
  if (!c) return fail('not_found', 404);
  if (actor.id === c.staff_ref) return fail('self_action', 403);
  if (c.state === C.rejected || c.state === C.closed) return fail('case_closed', 409);   // a rejected or closed case never gets a reference
  const f = await repo.faceRow(tx, c.staff_ref, [F.enrolling]);
  if (!f) return fail('no_pending_photo', 409);
  const text = reason_text?.trim() || 'enrolment photo accepted as the face reference by hand (no face vendor)';
  await move(tx, d, 'face', f.face_template_id, F.active, actor, { code: R.manager_approve, text });
  const gate = OPEN_CASE.includes(c.state) ? await refresh(tx, d, c.case_id, actor) : deployGate(await loadGateInput(tx, d, c));
  return ok({ face_template_id: f.face_template_id, state: F.active, gate });
}

// ---- E11 submit ----
export async function submitCase(tx: Tx, d: Deps, actor: Actor, case_id: Uuid): Promise<Result<{ kyc_check_ids: Uuid[] }>> {
  const c = await repo.getCase(tx, case_id);
  if (!c) return fail('not_found', 404);
  if (c.state !== C.collecting && c.state !== C.sent_back) return fail('case_not_open', 409, { state: c.state });
  const consent_ref = await repo.grantedConsent(tx, c.staff_ref, CONSENT_PURPOSE.identity_check, d.now());
  const docs = await repo.docsOf(tx, c.staff_ref, [D.captured, D.accepted]);
  const missing: string[] = [];
  if (consent_ref === null) missing.push('consent_identity');
  for (const k of requiredDocKinds()) if (!docs.some((r) => r.kind === k)) missing.push(`document:${KIND_NAME[k]}`);
  if (!(await repo.identifierOf(tx, c.staff_ref))) missing.push('identifier:pan', 'identifier:bank');
  if (consent_ref === null || missing.length > 0) return fail('item_missing', 422, { missing });   // FLOWS A1

  const reason = SYS_RULE;
  await move(tx, d, 'case', case_id, C.submitted, actor, reason);
  await repo.markSubmitted(tx, case_id, d.now());
  must(await d.identity.moveStaff(tx, byOf(d, actor), c.staff_ref, S.pending_review, reason), 'moveStaff');

  // D-KYC: one check to mark per source (PAN, bank). A person marks it on the review screen; no vendor is called.
  const made = await ensureChecks(tx, d, actor, c, consent_ref!);
  if (!made.ok) return made;
  const kyc_check_ids = made.value;
  await refresh(tx, d, case_id, actor);
  return ok({ kyc_check_ids });
}

/** The two checks (PAN, bank) a person has to mark. One live check per source; a failed one is replaced. Evidence: the paper of that kind, else any paper of the person (a case approved before 0010 may lack a PAN card). */
async function ensureChecks(tx: Tx, d: Deps, actor: Actor, c: repo.CaseRow, consent_ref: Uuid): Promise<Result<Uuid[]>> {
  const live = await repo.kycOf(tx, c.staff_ref, [K.requested, K.passed, K.mismatch_review, K.overridden_pass, K.failed]);
  const docs = await repo.docsOf(tx, c.staff_ref, [D.captured, D.accepted]);
  const ids: Uuid[] = [];
  for (const s of KYC_SOURCE_ASKED) {
    const cur = live.find((r) => r.source === s);
    if (cur && cur.state !== K.failed) continue;
    const evidence = docs.filter((r) => r.kind === EVIDENCE_KIND[s]).pop() ?? docs[docs.length - 1];
    if (!evidence) return fail('paper_missing', 409);
    if (cur) await move(tx, d, 'kyc', cur.kyc_check_id, K.superseded, actor, SYS_RULE);
    const id = randomUUID();
    await repo.insertKyc(tx, { kyc_check_id: id, staff_ref: c.staff_ref, case_ref: c.case_id, source: s, consent_ref, evidence_ref: evidence.document_id,
      requested_at: d.now(), created_by: actor.id, supersedes_kyc_check_ref: cur?.kyc_check_id ?? null, state: K.requested });
    await born(tx, d, 'kyc', id, K.requested, actor, SYS_RULE);
    ids.push(id);
  }
  return ok(ids);
}

// ---- E118 record the PAN and the bank account (D-KYC). The numbers go to kyc_identifier, which an erase request can empty; the audit row never holds them. ----
export async function recordIdentifiers(tx: Tx, d: Deps, actor: Actor, case_id: Uuid, input: Partial<Record<keyof IdentifierIn, unknown>>): Promise<Result<{ identifier_id: Uuid }>> {
  const c = await repo.getCase(tx, case_id);
  if (!c) return fail('not_found', 404);
  // open while the papers are collected, and also while the review is under way or the case is approved but not deployable (a case approved before 0010 has no numbers yet)
  if (![C.collecting, C.sent_back, C.submitted, C.approved].includes(c.state as never)) return fail('case_not_open', 409, { state: c.state });
  const consent_ref = await repo.grantedConsent(tx, c.staff_ref, CONSENT_PURPOSE.identity_check, d.now());
  if (consent_ref === null) return fail('consent_required', 409);
  const chk = checkIdentifiers(input);
  if (!chk.ok) return fail(chk.code, 422, { field: chk.field });
  const v = chk.value;
  const cur = await repo.identifierOf(tx, c.staff_ref, true);
  const at = d.now();
  let id: Uuid;
  if (cur) {
    id = cur.identifier_id;
    const same = cur.pan_number === v.pan_number && cur.bank_account_number === v.bank_account_number && cur.ifsc === v.ifsc && cur.pan_name === v.pan_name && cur.bank_holder_name === v.bank_holder_name;
    if (same) return ok({ identifier_id: id });
    await repo.replaceIdentifier(tx, id, case_id, v, at, actor.id);
    // the old numbers were checked, not these: set those checks aside; E11 asks for fresh ones
    for (const k of await repo.kycOf(tx, c.staff_ref, [K.requested, K.passed, K.overridden_pass, K.mismatch_review, K.failed]))
      if (KYC_SOURCE_ASKED.includes(k.source)) await move(tx, d, 'kyc', k.kyc_check_id, K.superseded, actor, SYS_RULE);
  } else {
    id = randomUUID();
    await repo.insertIdentifier(tx, { identifier_id: id, staff_ref: c.staff_ref, case_ref: case_id, v, at, by: actor.id });
  }
  await d.audit.append(tx, { entity_type: placeOf(KYC_IDENTIFIER_STATE.recorded), entity_id: id, actor_id: actor.id, actor_role: actor.role, via: actor.via, reason_code: R.system_rule,
    reason_text: cur ? 'PAN and bank account typed again' : 'PAN and bank account typed', from_state: cur ? KYC_IDENTIFIER_STATE.recorded : null, to_state: KYC_IDENTIFIER_STATE.recorded, at });
  if (c.state === C.submitted || c.state === C.approved) { const made = await ensureChecks(tx, d, actor, c, consent_ref); if (!made.ok) return made; }   // the review is under way: the checks to mark exist from now
  await refresh(tx, d, case_id, actor);
  return ok({ identifier_id: id });
}

export interface IdentifierView { identifier_id: Uuid; case_id: Uuid; staff_ref: Uuid; legal_name: string; pan_number: string; pan_name: string; bank_account_number: string; ifsc: string; bank_holder_name: string;
  name_check_result: number | null; name_check_reason: string | null; checks: Array<{ kyc_check_id: Uuid; source: number; state: number }> }
/** E121: the reviewer reads the typed numbers to compare them with the papers. Each read is written to the audit log (it is personal data). */
export async function readIdentifiers(tx: Tx, d: Deps, actor: Actor, case_id: Uuid): Promise<Result<IdentifierView>> {
  const c = await repo.getCase(tx, case_id);
  if (!c) return fail('not_found', 404);
  const row = await repo.identifierOf(tx, c.staff_ref);
  if (!row) return fail('not_found', 404, { why: 'nothing typed, or erased' });
  await d.audit.append(tx, { entity_type: placeOf(KYC_IDENTIFIER_STATE.recorded), entity_id: row.identifier_id, actor_id: actor.id, actor_role: actor.role, via: actor.via, reason_code: R.other,
    reason_text: 'read PAN and bank account to review them', at: d.now() });
  const checks = (await repo.kycOf(tx, c.staff_ref, [K.requested, K.passed, K.overridden_pass, K.failed])).filter((k) => KYC_SOURCE_ASKED.includes(k.source));
  return ok({ identifier_id: row.identifier_id, case_id, staff_ref: c.staff_ref, legal_name: (await repo.staffRow(tx, c.staff_ref))!.legal_name,
    pan_number: row.pan_number, pan_name: row.pan_name, bank_account_number: row.bank_account_number, ifsc: row.ifsc, bank_holder_name: row.bank_holder_name,
    name_check_result: row.name_check_result, name_check_reason: row.name_check_reason, checks: checks.map((k) => ({ kyc_check_id: k.kyc_check_id, source: k.source, state: k.state })) });
}

// ---- E119 the reviewer marks the PAN check or the bank check ----
export async function reviewKyc(tx: Tx, d: Deps, actor: Actor, kyc_check_id: Uuid, i: { decision: 'checked' | 'failed'; reason_text?: string }): Promise<Result<{ state: number }>> {
  const k = await repo.getKyc(tx, kyc_check_id);
  if (!k || !KYC_SOURCE_ASKED.includes(k.source)) return fail('not_found', 404);
  if (actor.id === k.staff_ref) return fail('self_action', 403);
  if (k.state !== K.requested) return fail('bad_state', 409, { state: k.state });
  if (i.decision !== 'checked' && i.decision !== 'failed') return fail('invalid_input', 422);
  const text = i.reason_text?.trim() ?? '';
  if (i.decision === 'failed' && !text) return fail('reason_required', 422);
  const row = await repo.identifierOf(tx, k.staff_ref);
  if (!row) return fail('identifier_missing', 409);
  const value = k.source === KYC_SOURCE.pan ? row.pan_number : row.bank_account_number;
  if (i.decision === 'failed') await repo.setKycOverride(tx, kyc_check_id, actor.id, text);
  await repo.setKycResult(tx, kyc_check_id, { result: i.decision === 'checked' ? KYC_RESULT.match : KYC_RESULT.mismatch, score: null, masked: maskTail(value), provider_ref: null, checked_at: d.now() });
  const to = i.decision === 'checked' ? K.passed : K.failed;
  await move(tx, d, 'kyc', kyc_check_id, to, actor, { code: i.decision === 'checked' ? R.manager_approve : R.manager_decline, text: text || (k.source === KYC_SOURCE.pan ? 'PAN checked against the paper by a person' : 'bank account checked against the paper by a person') });
  await refresh(tx, d, k.case_ref, actor);
  return ok({ state: to });
}

// ---- E120 the reviewer decides the name-check: the name on the PAN, the name on the bank account and the name on the record ----
export async function decideNameCheck(tx: Tx, d: Deps, actor: Actor, case_id: Uuid, i: { decision: 'match' | 'override'; reason_text?: string }): Promise<Result<{ name_check_result: number }>> {
  const c = await repo.getCase(tx, case_id);
  if (!c) return fail('not_found', 404);
  if (actor.id === c.staff_ref) return fail('self_action', 403);
  if (c.state !== C.submitted && c.state !== C.approved) return fail('case_not_open', 409, { state: c.state });   // decided while the review is under way, not on a closed case
  if (i.decision !== 'match' && i.decision !== 'override') return fail('invalid_input', 422);
  const text = i.reason_text?.trim() ?? '';
  if (i.decision === 'override' && !text) return fail('reason_required', 422);
  const row = await repo.identifierOf(tx, c.staff_ref, true);
  if (!row) return fail('identifier_missing', 409);
  const result = i.decision === 'match' ? NAME_CHECK.match : NAME_CHECK.override;
  await repo.setNameCheck(tx, row.identifier_id, result, text || null, actor.id, d.now());
  await d.audit.append(tx, { entity_type: placeOf(KYC_IDENTIFIER_STATE.recorded), entity_id: row.identifier_id, actor_id: actor.id, actor_role: actor.role, via: actor.via,
    reason_code: i.decision === 'match' ? R.manager_approve : R.manager_decline, reason_text: i.decision === 'match' ? 'names match the record' : text, at: d.now() });
  await refresh(tx, d, c.case_id, actor);
  return ok({ name_check_result: result });
}

/** ADM-19 erasure and retention (category 4): the typed PAN and bank numbers go. The fact that a check was done stays on kyc_check and in the audit log. */
export async function purgeIdentifiers(tx: Tx, d: Deps, actor: Actor, staff_ref: Uuid, reason_text: string): Promise<{ rows: number }> {
  const row = await repo.identifierOf(tx, staff_ref, true);
  const n = await repo.eraseIdentifiers(tx, staff_ref, d.now());
  if (row && n > 0) await d.audit.append(tx, { entity_type: placeOf(KYC_IDENTIFIER_STATE.recorded), entity_id: row.identifier_id, actor_id: actor.id, actor_role: actor.role, via: actor.via,
    reason_code: R.retention, reason_text, from_state: KYC_IDENTIFIER_STATE.recorded, to_state: KYC_IDENTIFIER_STATE.erased, at: d.now() });
  return { rows: n };
}
export const hasLiveIdentifiers = async (tx: Tx, staff_ref: Uuid): Promise<number> => ((await repo.identifierOf(tx, staff_ref)) ? 1 : 0);

// ---- E15 override a near, mismatch, not found or unavailable result ----
export async function overrideKyc(tx: Tx, d: Deps, actor: Actor, kyc_check_id: Uuid, i: { decision: 'pass' | 'fail'; reason_text: string }): Promise<Result<{ state: number }>> {
  const k = await repo.getKyc(tx, kyc_check_id);
  if (!k) return fail('not_found', 404);
  if (actor.id === k.staff_ref) return fail('self_action', 403);                     // lld 8: no self-decision
  if (k.state !== K.mismatch_review) return fail('bad_state', 409, { state: k.state });
  if (!i.reason_text?.trim()) return fail('reason_required', 422);
  if (i.decision !== 'pass' && i.decision !== 'fail') return fail('invalid_input', 422);
  const to = i.decision === 'pass' ? K.overridden_pass : K.failed;
  await repo.setKycOverride(tx, kyc_check_id, actor.id, i.reason_text.trim());
  await move(tx, d, 'kyc', kyc_check_id, to, actor, { code: i.decision === 'pass' ? R.manager_approve : R.manager_decline, text: i.reason_text.trim() });
  if (to === K.overridden_pass) await refresh(tx, d, k.case_ref, actor);
  return ok({ state: to });
}

// ---- E14 decide ----
export interface DecisionIn {
  decision: 'approve' | 'send_back' | 'reject';
  reason_text: string;
  role_ref?: Uuid;                                                                     // required for approve (FLOWS A3)
  documents?: Array<{ document_id: Uuid; verdict: 'accept' | 'reject' }>;
}
export async function decide(tx: Tx, d: Deps, actor: Actor, case_id: Uuid, i: DecisionIn):
  Promise<Result<{ case_state: number; staff_state: number; gate: GateResult }>> {
  const c = await repo.getCase(tx, case_id);
  if (!c) return fail('not_found', 404);
  if (actor.id === c.staff_ref) return fail('self_action', 403);                     // FLOWS A3: no self-approval
  if (c.state !== C.submitted) return fail('bad_state', 409, { state: c.state });
  if (!i.reason_text?.trim()) return fail('reason_required', 422);
  if (i.decision !== 'approve' && i.decision !== 'send_back' && i.decision !== 'reject') return fail('invalid_input', 422);
  const text = i.reason_text.trim();
  const verdicts = new Map((i.documents ?? []).map((v) => [v.document_id, v.verdict]));

  if (i.decision === 'approve') {
    if (!i.role_ref) return fail('role_required', 422);
    const role = await repo.roleRow(tx, i.role_ref);
    if (!role) return fail('role_not_found', 422);
    if (role.state !== ROLE_STATE.active || role.role_type === null) return fail('role_not_assignable', 422);   // a field hire needs site_bound or mobile
    const g = await loadGateInput(tx, d, c);
    const docs = await repo.docsOf(tx, c.staff_ref, [D.captured, D.accepted, D.rejected, D.expired]);
    g.documents = docs.map((r) => ({ kind: r.kind, state: verdicts.get(r.document_id) === 'accept' ? D.accepted : verdicts.get(r.document_id) === 'reject' ? D.rejected : r.state }));
    g.role = { role_type: role.role_type, face_required: role.face_required };
    const blockers = approvalBlockers(g);
    if (blockers.length > 0) return fail('item_missing', 422, { missing: blockers });   // nothing written
  }

  const own = await repo.docsOf(tx, c.staff_ref, [D.captured]);
  for (const [document_id, verdict] of verdicts)                                       // FLOWS A3 step 2: reviewer checks photo, ID, bank
    if (own.some((r) => r.document_id === document_id))
      await move(tx, d, 'document', document_id, verdict === 'accept' ? D.accepted : D.rejected, actor, SYS_RULE);
  await repo.markReviewed(tx, case_id, actor.id, d.now(), text, i.decision === 'approve' ? i.role_ref! : null);

  if (i.decision === 'approve') {
    const reason = { code: R.manager_approve, text };
    must(await d.identity.grantRole(tx, byOf(d, actor),
      { staff_ref: c.staff_ref, role_ref: i.role_ref!, valid_from: null, valid_to: null, reason_text: text, request_id: randomUUID() }), 'grantRole');
    await move(tx, d, 'case', case_id, C.approved, actor, reason);
    must(await d.identity.moveStaff(tx, byOf(d, actor), c.staff_ref, S.approved_not_deployable, reason), 'moveStaff');
  } else if (i.decision === 'send_back') {
    const reason = { code: R.manager_decline, text };
    await move(tx, d, 'case', case_id, C.sent_back, actor, reason);
    must(await d.identity.moveStaff(tx, byOf(d, actor), c.staff_ref, S.enrolling, reason), 'moveStaff');
  } else {
    await move(tx, d, 'case', case_id, C.rejected, actor, { code: R.manager_decline, text });   // staff stays pending_review (open item D4)
  }
  const gate = i.decision === 'reject' ? deployGate(await loadGateInput(tx, d, (await repo.getCase(tx, case_id))!)) : await refresh(tx, d, case_id, actor);
  const after = (await repo.getCase(tx, case_id))!;
  const staff = (await repo.staffRow(tx, c.staff_ref))!;
  return ok({ case_state: after.state, staff_state: staff.state, gate });
}

// ---- the read the roster calls before an assignment (E28, FLOWS A5) ----
export async function isDeployable(tx: Tx, d: Deps, staff_ref: Uuid): Promise<{ ok: boolean; missing: string[] }> {
  const staff = await repo.staffRow(tx, staff_ref);
  const c = await repo.latestCaseOf(tx, staff_ref);
  if (!staff || !c) return { ok: false, missing: ['no_case'] };
  if (staff.state === S.active && (c.state === C.gate_met || c.state === C.closed)) return { ok: true, missing: [] };
  const g = deployGate(await loadGateInput(tx, d, c));
  return { ok: false, missing: g.missing.length > 0 ? g.missing : ['staff_not_active'] };
}

// ---- E13 review queue ----
// ---- face template reads (pass 5: the C15 rule 13 item 16 hand-back). SELECT only; any module role may run them through fo_reader. ----
/** What the enrol (S15, ADM-01) and review (S39) screens and staff detail (S38) show: the live template's status, or null.
 *  Live is enrolling, active or suspended (one live row per staff, C01 index). No vendor reference and no selfie ref. */
export interface FaceTemplateStatus { face_template_id: Uuid; state: number; quality_bp: number; enrolled_at: string; enrolled_via: number }
export async function faceTemplateStatus(tx: Tx, staff_ref: Uuid): Promise<FaceTemplateStatus | null> {
  const r = await repo.faceRow(tx, staff_ref, [F.enrolling, F.active, F.suspended]);
  return r ? { face_template_id: r.face_template_id, state: r.state, quality_bp: r.quality_bp, enrolled_at: new Date(r.enrolled_at).toISOString(), enrolled_via: r.enrolled_via } : null;
}
/** The active template's vendor reference for the punch face match (C06 Deps.faceTemplate). Not for a screen. */
export async function activeFaceTemplate(tx: Tx, staff_ref: Uuid): Promise<{ face_template_id: Uuid; template_ref: string } | null> {
  const r = await repo.faceRow(tx, staff_ref, [F.active]);
  return r ? { face_template_id: r.face_template_id, template_ref: r.provider_template_ref } : null;
}

export const listCases = (tx: Tx, state: number | null): Promise<repo.CaseRow[]> => repo.listCases(tx, state);

// ---- ADM-03 "Suspend face template": active <-> suspended, with a reason. Check-in falls back to PIN while it is suspended. ----
export async function setFaceState(tx: Tx, d: Deps, actor: Actor, staff_ref: Uuid, to: 'suspend' | 'reinstate', reason_text: string): Promise<Result<{ face_template_id: Uuid; state: number }>> {
  if (!reason_text?.trim()) return fail('reason_required', 422);
  const f = await repo.faceRow(tx, staff_ref, [F.active, F.suspended]);
  if (!f) return fail('not_found', 404);
  const target = to === 'suspend' ? F.suspended : F.active;
  if (f.state === target) return ok({ face_template_id: f.face_template_id, state: f.state });
  await move(tx, d, 'face', f.face_template_id, target, actor, { code: R.other, text: reason_text.trim() });
  await refreshStaff(tx, d, staff_ref, actor);   // the gate reads the template state
  return ok({ face_template_id: f.face_template_id, state: target });
}

/** ADM-19 erasure and retention: every face template of the staff member moves to purged (2605). Returns the enrolment selfies (media ids) so the caller can purge those files. */
export async function purgeFaceTemplates(tx: Tx, d: Deps, actor: Actor, staff_ref: Uuid, reason_text: string): Promise<{ templates: number; selfie_media_refs: Uuid[] }> {
  const rows = (await tx.query<{ face_template_id: Uuid; selfie_media_ref: Uuid; state: number }>(
    'select face_template_id, selfie_media_ref, state from face_template where staff_ref = $1 and state <> $2 order by enrolled_at', [staff_ref, F.purged])).rows;
  for (const r of rows) await move(tx, d, 'face', r.face_template_id, F.purged, actor, { code: R.retention, text: reason_text });
  if (rows.length > 0) await refreshStaff(tx, d, staff_ref, actor);
  return { templates: rows.length, selfie_media_refs: rows.map((r) => r.selfie_media_ref) };
}
