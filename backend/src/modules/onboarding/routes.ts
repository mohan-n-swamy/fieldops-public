import type { Actor, Deps, Result, Tx, Uuid } from './types';
import { getCase, latestCaseOf } from './repo';
import { attachDocument, decide, decideNameCheck, acceptFaceReference, enrolFace, listCases, openCase, overrideKyc, readIdentifiers, recordIdentifiers, reviewKyc, submitCase, type DecisionIn, type DocIn, type OpenIn } from './service';

type Role = Actor['role'];
export const ALLOW: Record<'E04' | 'E10' | 'E11' | 'E12' | 'E13' | 'E14' | 'E15' | 'E118' | 'E119' | 'E120' | 'E121' | 'E128', readonly Role[]> = {
  E04: ['field_worker', 'supervisor', 'ops_head', 'owner'], E10: ['field_worker', 'supervisor', 'ops_head', 'owner'],
  E11: ['field_worker', 'supervisor', 'ops_head', 'owner'],          // lld 8.3: ops head has every supervisor call; owner has all
  E12: ['field_worker', 'supervisor', 'ops_head', 'owner'],   // 0009: the supervisor who enrols (ADM-01) takes the face of the person they enrolled
  E13: ['ops_head', 'owner'], E14: ['ops_head', 'owner'], E15: ['ops_head', 'owner'],
  E118: ['field_worker', 'supervisor', 'ops_head', 'owner'], E119: ['ops_head', 'owner'], E120: ['ops_head', 'owner'], E121: ['ops_head', 'owner'], E128: ['ops_head', 'owner'],   // R11; E128 accept the enrolment photo as the face reference
};
export interface HttpOut { status: number; body: unknown }
const out = <T>(r: Result<T>, okStatus = 200): HttpOut =>
  r.ok ? { status: okStatus, body: r.value } : { status: r.status, body: { error: { code: r.code, message: r.code, details: r.details ?? {} } } };
const denied = (actor: Actor, key: keyof typeof ALLOW): HttpOut | null =>
  ALLOW[key].includes(actor.role) ? null : { status: 403, body: { error: { code: 'forbidden', message: 'forbidden', details: {} } } };
const notFound: HttpOut = { status: 404, body: { error: { code: 'not_found', message: 'not_found', details: {} } } };

export interface Ctx { tx: Tx; deps: Deps; actor: Actor }

export async function postEnrolment(c: Ctx, b: OpenIn): Promise<HttpOut> {                                       // E04
  return denied(c.actor, 'E04') ?? out(await openCase(c.tx, c.deps, c.actor, b), 201);
}
export async function postDocument(c: Ctx, b: DocIn): Promise<HttpOut> {                                         // E10
  const no = denied(c.actor, 'E10'); if (no) return no;
  const k = await getCase(c.tx, b.case_id);
  if (!k || (c.actor.role === 'field_worker' && k.staff_ref !== c.actor.id)) return notFound;
  return out(await attachDocument(c.tx, c.deps, c.actor, b), 201);
}
export async function postSubmit(c: Ctx, case_id: Uuid): Promise<HttpOut & { kycIds: Uuid[] }> {                 // E11
  const no = denied(c.actor, 'E11'); if (no) return { ...no, kycIds: [] };
  const k = await getCase(c.tx, case_id);
  if (!k || (c.actor.role === 'field_worker' && k.staff_ref !== c.actor.id)) return { ...notFound, kycIds: [] };
  const r = await submitCase(c.tx, c.deps, c.actor, case_id);
  return { ...out(r), kycIds: r.ok ? r.value.kyc_check_ids : [] };   // the ids are returned for the caller; nothing is called with them
}
export async function putIdentifiers(c: Ctx, case_id: Uuid, b: Record<string, unknown>): Promise<HttpOut> {            // E118
  const no = denied(c.actor, 'E118'); if (no) return no;
  const k = await getCase(c.tx, case_id);
  if (!k || (c.actor.role === 'field_worker' && k.staff_ref !== c.actor.id)) return notFound;
  if (c.actor.role === 'supervisor' && k.staff_ref !== c.actor.id && k.enrolled_by !== c.actor.id) return notFound;   // a supervisor: only their own enrolments
  return out(await recordIdentifiers(c.tx, c.deps, c.actor, case_id, b), 200);
}
export async function getIdentifiers(c: Ctx, case_id: Uuid): Promise<HttpOut> {                                       // E121
  return denied(c.actor, 'E121') ?? out(await readIdentifiers(c.tx, c.deps, c.actor, case_id));
}
export async function postKycReview(c: Ctx, id: Uuid, b: { decision: 'checked' | 'failed'; reason_text?: string }): Promise<HttpOut> {   // E119
  return denied(c.actor, 'E119') ?? out(await reviewKyc(c.tx, c.deps, c.actor, id, b));
}
export async function postNameCheck(c: Ctx, case_id: Uuid, b: { decision: 'match' | 'override'; reason_text?: string }): Promise<HttpOut> {   // E120
  return denied(c.actor, 'E120') ?? out(await decideNameCheck(c.tx, c.deps, c.actor, case_id, b));
}

export async function postFaceTemplate(c: Ctx, staff_ref: Uuid, b: { selfie_media_ref: Uuid }): Promise<HttpOut> {   // E12
  const no = denied(c.actor, 'E12'); if (no) return no;
  if (c.actor.role === 'field_worker' && staff_ref !== c.actor.id) return notFound;
  if (c.actor.role === 'supervisor' && staff_ref !== c.actor.id && (await latestCaseOf(c.tx, staff_ref))?.enrolled_by !== c.actor.id) return notFound;   // a supervisor: only their own enrolments
  const r = await enrolFace(c.tx, c.deps, c.actor, { staff_ref, selfie_media_ref: b.selfie_media_ref });
  return out(r, r.ok && r.value.status === 'awaiting_reviewer' ? 202 : 201);   // 202: the photo is stored, no template exists until a reviewer accepts it (E128)
}
export async function postAcceptFace(c: Ctx, case_id: Uuid, b: { reason_text?: string }): Promise<HttpOut> {          // E128
  return denied(c.actor, 'E128') ?? out(await acceptFaceReference(c.tx, c.deps, c.actor, case_id, b.reason_text));
}
export async function getEnrolments(c: Ctx, state: number | null): Promise<HttpOut> {                            // E13
  return denied(c.actor, 'E13') ?? { status: 200, body: { cases: await listCases(c.tx, state) } };
}
export async function postDecision(c: Ctx, case_id: Uuid, b: DecisionIn): Promise<HttpOut> {                     // E14
  return denied(c.actor, 'E14') ?? out(await decide(c.tx, c.deps, c.actor, case_id, b));
}
export async function postKycOverride(c: Ctx, id: Uuid, b: { decision: 'pass' | 'fail'; reason_text: string }): Promise<HttpOut> {   // E15
  return denied(c.actor, 'E15') ?? out(await overrideKyc(c.tx, c.deps, c.actor, id, b));
}
