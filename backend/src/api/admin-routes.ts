// The routes the web screens and the phone onboarding need beyond C09's attendance set (pass 6). Mounts built-but-unmounted handlers
// (C03 consent, role, staff; C05 onboarding; C17 report run read), the config writes (config module, fo_config) and the list reads.
// Same dispatcher, same ROUTE_ROLES, same Idempotency-Key rule as handlers.ts: one door. A refusal is thrown, so nothing half-done commits.
import { randomUUID } from 'node:crypto';
import { setDemand, CoverageError, coverageText } from '../modules/coverage';
import {
  createBranch, createPost, createRegion, createSchedule, putSetting, setScheduleState, supersedeSchedule, updateBranch, updatePost, updateRegion, type By as ConfigBy, type Fail as ConfigFail,
} from '../modules/config';
import {
  ALL_PURPOSES, NOTICE_LANGS, approveNotice, changeStaffState, createRoleVersion, draftNotice, liveNoticeFor, noticeSetStatus, publishNoticeSet, updateEmployment, getNotice, getStaffPlacement, getSupervisorFlagHistory, loadActor, patchStaffPhone, postConsent, postStaffRole, putSupervisorFlag,
  type Actor as IdentityActor, type IdentityRouteDeps,
} from '../modules/identity';
import { faceTemplateStatus, setFaceState, routes as onboardingRoutes, type Actor as OnboardingActor, type Deps as OnboardingDeps } from '../modules/onboarding';
import { getReportRun } from '../modules/reporting';
import { appendAudit } from '../modules/platform';
import type { DemandResult, PostPlan, Uuid } from '../shared/wire';
import * as R from './admin-reads';
import { ApiError, type AnyRoute, type ApiRes, type Ctx } from './http';
import type { Ports, Tx } from './ports';
import { inScope, isInstant, isInt, isLocalDate, isObj, isUuid, reportInScope, text } from './rules';

export interface AdminDeps {
  onboarding: OnboardingDeps;
  /** The signed GET url of a stored file (local-disk provider), or null while no provider is wired. */
  signUrl?: (media_ref: Uuid) => Promise<string | null>;
}

export const ok = (body: unknown, status = 200): ApiRes => ({ status, body });
export const notFound = () => new ApiError(404, 'not_found', 'not found');
export const v = (field: string, message: string, code = 'validation_failed') => new ApiError(422, code, message, { field });
/** A C03 or C05 answer: a refusal is thrown (the request rolls back), a success is passed on. */
export function passed(r: { status: number; body: unknown }): ApiRes {
  if (r.status < 300) return ok(r.body, r.status);
  const e = (r.body as { error?: { code?: string; message?: string; details?: Record<string, unknown> } }).error;
  throw new ApiError(r.status, e?.code ?? 'refused', e?.message ?? 'refused', e?.details ?? {});
}
function viaConfig<T extends { ok: true }>(r: T | ConfigFail): T {
  if (r.ok) return r;
  throw new ApiError(r.status, r.code, r.code.replace(/_/g, ' '));
}

// ---- body readers: small, throw 422 with the field name ----
export const body = (b: unknown): Record<string, unknown> => { if (!isObj(b)) throw v('body', 'body must be an object'); return b; };
export const str = (b: Record<string, unknown>, k: string, max = 500): string => { const s = text(b[k]); if (!s || s.length > max) throw v(k, `${k} is required`); return s; };
export const optStr = (b: Record<string, unknown>, k: string, max = 2000): string | null | undefined => {
  if (b[k] === undefined) return undefined;
  if (b[k] === null) return null;
  if (typeof b[k] !== 'string' || (b[k] as string).length > max) throw v(k, `${k} must be text`);
  return b[k] as string;
};
export const int = (b: Record<string, unknown>, k: string): number => { if (!isInt(b[k])) throw v(k, `${k} must be an integer`); return b[k] as number; };
export const optInt = (b: Record<string, unknown>, k: string): number | null | undefined => (b[k] === undefined ? undefined : b[k] === null ? null : int(b, k));
export const uuid = (b: Record<string, unknown>, k: string): Uuid => { if (!isUuid(b[k])) throw v(k, `${k} must be a uuid`); return b[k] as Uuid; };
export const optUuid = (b: Record<string, unknown>, k: string): Uuid | null | undefined => (b[k] === undefined ? undefined : b[k] === null ? null : uuid(b, k));
export const defined = <T extends Record<string, unknown>>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, x]) => x !== undefined)) as T;
export const pathUuid = (x: string | undefined): Uuid => { if (!isUuid(x)) throw notFound(); return x; };
const COVERAGE_STATUS: Record<string, number> = { not_found: 422, post_not_active: 409, schedule_not_active: 409, role_not_active: 409, role_not_field: 422, effective_not_after_current: 409, bad_weekday: 422, bad_change: 422, change_exists: 409 };

export function buildAdminRoutes(ports: Ports, deps: AdminDeps): AnyRoute[] {
  const base = { tx: 'read' as const, idempotent: false, deviceOnly: false, body: 'none' as const };
  const cfg = { tx: 'config' as const, idempotent: true, deviceOnly: false, body: 'json' as const };
  const ident = { tx: 'identity' as const, idempotent: true, deviceOnly: false, body: 'json' as const };
  const onb = { tx: 'onboarding' as const, idempotent: true, deviceOnly: false, body: 'json' as const };
  const now = () => ports.now();

  const idDeps = (tx: Tx): IdentityRouteDeps => ({ db: { tx: (fn) => fn(tx) }, now });
  const actorOf = async (c: Ctx): Promise<IdentityActor> => {
    const a = await loadActor(c.tx, c.session.staff_ref, now());
    if (!a) throw new ApiError(403, 'forbidden', 'no usable role');
    return a;
  };
  const onbActor = (c: Ctx): OnboardingActor => ({ id: c.act.actor, role: c.act.actor_role, via: c.act.via });
  const onbCtx = (c: Ctx) => ({ tx: c.tx as never, deps: deps.onboarding, actor: onbActor(c) });
  const by = (c: Ctx, via: string): ConfigBy => ({ actor_id: c.act.actor, actor_role: c.act.actor_role, via, at: now() });
  const allScope = (c: Ctx) => { if (!c.scope.all) throw new ApiError(403, 'forbidden', 'this call needs every branch in scope'); };
  const key = (c: Ctx) => c.act.request_id!;
  const faceState = async (c: Ctx, to: 'suspend' | 'reinstate') => {
    const r = await setFaceState(c.tx as never, deps.onboarding, onbActor(c), pathUuid(c.params.staff_ref), to, str(body(c.body), 'reason_text'));
    return r.ok ? { status: 200, body: r.value } : { status: r.status, body: { error: { code: r.code, message: r.code, details: r.details ?? {} } } };
  };

  return [
    // ---- who am I, own hours ----
    { ...base, id: 'E66', method: 'GET', pattern: '/v1/me', run: async (c) => {
        const m = await R.me(c.tx, c.session.staff_ref, now());
        if (!m) throw new ApiError(403, 'forbidden', 'no usable role');
        return ok(m);
      } },
    { ...base, id: 'E08', method: 'GET', pattern: '/v1/me/hours', run: async (c) => {
        const from = c.query.get('from'), to = c.query.get('to');
        if (!isLocalDate(from)) throw v('from', 'from must be YYYY-MM-DD');
        if (!isLocalDate(to)) throw v('to', 'to must be YYYY-MM-DD');
        if (to < from) throw v('to', 'to must not be before from');
        if ((Date.parse(to) - Date.parse(from)) / 86_400_000 > 92) throw v('to', 'at most 93 days', 'range_too_long');
        return ok(await R.ownHours(c.tx, c.session.staff_ref, from, to));
      } },

    // ---- consent (C03 E02, E03) and the notice admin (ADM-19) ----
    { ...base, id: 'E02', method: 'GET', pattern: '/v1/consent/notices', run: async (c) => {
        const purpose = Number(c.query.get('purpose')), language = c.query.get('language');
        if (!Number.isInteger(purpose)) throw v('purpose', 'purpose must be an integer');
        if (!language) throw v('language', 'language is required');
        return passed(await getNotice(idDeps(c.tx), await actorOf(c), { purpose, language }));
      } },
    { ...ident, id: 'E03', method: 'POST', pattern: '/v1/consent', run: async (c) => {
        const b = body(c.body);
        const reason_text = optStr(b, 'reason_text'), evidence = optUuid(b, 'evidence_media_ref');
        const pl = optStr(b, 'preferred_language', 8);
        return passed(await postConsent(idDeps(c.tx), await actorOf(c), key(c), { staff_ref: uuid(b, 'staff_ref'), purpose: int(b, 'purpose'), notice_ref: optUuid(b, 'notice_ref') ?? null,
          decision: int(b, 'decision'), ...(reason_text ? { reason_text } : {}), ...(evidence ? { evidence_media_ref: evidence } : {}), ...(pl ? { preferred_language: pl } : {}) }));
      } },
    // D-LANG (R11): the notices in six languages. E126 is what the phone fetches; E125 and E127 are the privacy admin's.
    { ...base, id: 'E126', method: 'GET', pattern: '/v1/consent/notices/for-language', run: async (c) => {
        const language = c.query.get('language');
        if (!language || !NOTICE_LANGS.includes(language as never)) throw v('language', `language must be one of ${NOTICE_LANGS.join(', ')}`);
        const items = [];
        for (const purpose of ALL_PURPOSES) { const n = await liveNoticeFor(c.tx, purpose, language); items.push({ purpose, notice: n, served_language: n?.language ?? null, fallback: n?.fallback ?? false }); }
        return ok({ language, items, any_fallback: items.some((x) => x.fallback) });
      } },
    { ...base, id: 'E125', method: 'GET', pattern: '/v1/consent/notice-sets', run: async (c) => ok({ items: await noticeSetStatus(c.tx), languages: NOTICE_LANGS }) },
    { ...ident, id: 'E127', method: 'POST', pattern: '/v1/consent/notice-sets', run: async (c) => {
        const b = body(c.body);
        if (!isObj(b.texts)) throw v('texts', 'texts must be an object of language to text');
        const texts: Record<string, never> = {};
        for (const [lang, t] of Object.entries(b.texts)) {
          if (!isObj(t) || !Array.isArray(t.data_items) || !t.data_items.every((x) => typeof x === 'string')) throw v(`texts.${lang}`, 'each text needs body_text, data_items (a list of text), retention_statement, withdrawal_method and grievance_contact');
          texts[lang] = { body_text: str(t, 'body_text', 20_000), data_items: t.data_items, retention_statement: str(t, 'retention_statement'), withdrawal_method: str(t, 'withdrawal_method'), grievance_contact: str(t, 'grievance_contact') } as never;
        }
        const list = (k: string): string[] => { const x = b[k]; if (x === undefined) return []; if (!Array.isArray(x) || !x.every((y) => typeof y === 'string')) throw v(k, `${k} must be a list of language codes`); return x as string[]; };
        const r = await publishNoticeSet(c.tx, { actor_id: c.act.actor, actor_role: c.act.actor_role, via: 'ADM-19', at: now() },
          { purpose: int(b, 'purpose'), texts, missing: list('missing'), needs_native_review: list('needs_native_review'), counsel_reviewed: b.counsel_reviewed === true, ...(optInt(b, 'at_version') ? { at_version: optInt(b, 'at_version')! } : {}) }, str(b, 'reason_text'), key(c));
        if (!r.ok) throw new ApiError(422, r.code, r.code.replace(/_/g, ' '), { missing: (r as { missing?: string[] }).missing ?? [], language: (r as { language?: string }).language ?? null });
        return ok({ version: r.version, published: r.published, unchanged: r.unchanged, missing: r.missing, notice_ids: r.notice_ids }, 201);
      } },
    { ...base, id: 'E82', method: 'GET', pattern: '/v1/consent/notices/all', run: async (c) => ok(await R.listNotices(c.tx, c.query)) },
    { ...ident, id: 'E79', method: 'POST', pattern: '/v1/consent/notices', run: async (c) => {
        const b = body(c.body);
        const items = b.data_items;
        if (!Array.isArray(items) || !items.every((x) => typeof x === 'string')) throw v('data_items', 'data_items must be a list of text');
        const r = await draftNotice(c.tx, { actor_id: c.act.actor, actor_role: c.act.actor_role, via: 'ADM-19', at: now() },
          { purpose: int(b, 'purpose'), language: str(b, 'language', 16), body_text: str(b, 'body_text', 20_000), data_items: items, retention_statement: str(b, 'retention_statement'),
            withdrawal_method: str(b, 'withdrawal_method'), grievance_contact: str(b, 'grievance_contact'), counsel_reviewed: b.counsel_reviewed === true }, key(c));
        if (!r.ok) throw new ApiError(422, r.code, r.code.replace(/_/g, ' '), { missing: (r as { missing?: string[] }).missing ?? [] });
        return ok({ notice_id: r.notice_id, version: r.version }, 201);
      } },
    { ...ident, id: 'E80', method: 'POST', pattern: '/v1/consent/notices/:notice_id/approve', run: async (c) => {
        const r = await approveNotice(c.tx, { actor_id: c.act.actor, actor_role: c.act.actor_role, via: 'ADM-19', at: now() }, pathUuid(c.params.notice_id), str(body(c.body), 'reason_text'), key(c));
        if (!r.ok) throw new ApiError(r.code === 'not_found' ? 404 : r.code === 'illegal_move' ? 409 : 422, r.code, r.code.replace(/_/g, ' '), { missing: (r as { missing?: string[] }).missing ?? [] });
        return ok({ superseded_ref: r.superseded_ref });
      } },

    // ---- onboarding (C05 E04, E10 to E15) ----
    { ...onb, id: 'E04', method: 'POST', pattern: '/v1/enrolments', run: async (c) => {
        const b = body(c.body);
        const display_name = optStr(b, 'display_name', 200);
        return passed(await onboardingRoutes.postEnrolment(onbCtx(c), { employee_code: str(b, 'employee_code', 64), legal_name: str(b, 'legal_name', 200), phone: str(b, 'phone', 32), ...(display_name ? { display_name } : {}) }));
      } },
    { ...onb, id: 'E10', method: 'POST', pattern: '/v1/documents', run: async (c) => {
        const b = body(c.body);
        const masked = optStr(b, 'masked_identifier', 20), expiry = optStr(b, 'expiry_date', 10);
        if (expiry && !isLocalDate(expiry)) throw v('expiry_date', 'expiry_date must be YYYY-MM-DD');
        return passed(await onboardingRoutes.postDocument(onbCtx(c), { case_id: uuid(b, 'case_id'), kind: int(b, 'kind'), media_ref: uuid(b, 'media_ref'),
          ...(masked ? { masked_identifier: masked } : {}), ...(expiry ? { expiry_date: expiry } : {}) }));
      } },
    // The KYC call is not made here: kycJob sweeps requested checks after this transaction commits (C05 never calls the vendor inside E11).
    { ...onb, id: 'E11', method: 'POST', pattern: '/v1/enrolments/:case_id/submit', run: async (c) => {
        const { kycIds: _kyc, ...r } = await onboardingRoutes.postSubmit(onbCtx(c), pathUuid(c.params.case_id));
        return passed(r);
      } },
    { ...onb, id: 'E12', method: 'POST', pattern: '/v1/staff/:staff_ref/face-template', run: async (c) =>
        passed(await onboardingRoutes.postFaceTemplate(onbCtx(c), pathUuid(c.params.staff_ref), { selfie_media_ref: uuid(body(c.body), 'selfie_media_ref') })) },
    { ...base, id: 'E13', method: 'GET', pattern: '/v1/enrolments', run: async (c) => ok(await R.listEnrolments(c.tx, c.scope, c.query)) },
    { ...base, id: 'E88', method: 'GET', pattern: '/v1/enrolments/counts', run: async (c) => ok(await R.enrolmentCounts(c.tx)) },
    { ...base, id: 'E89', method: 'GET', pattern: '/v1/enrolments/mine', run: async (c) => ok(await R.listMyEnrolments(c.tx, c.session.staff_ref, c.query)) },
    { ...base, id: 'E75', method: 'GET', pattern: '/v1/enrolments/:case_id', run: async (c) => {
        const d = await R.getEnrolment(c.tx, pathUuid(c.params.case_id));
        if (!d || !c.scope.all) throw notFound();
        const link = async (m: Uuid | null) => (m && deps.signUrl ? deps.signUrl(m) : null);
        const documents = await Promise.all(d.documents.map(async (x) => ({ ...x, file_url: await link(x.media_ref) })));
        return ok({ ...d, documents, face_image_url: await link(await R.faceImageRef(c.tx, d.staff_ref)) });
      } },
    { ...onb, id: 'E14', method: 'POST', pattern: '/v1/enrolments/:case_id/decision', run: async (c) => {
        const b = body(c.body);
        if (b.decision !== 'approve' && b.decision !== 'send_back' && b.decision !== 'reject') throw v('decision', 'decision must be approve, send_back or reject');
        const docs = b.documents === undefined ? undefined : (Array.isArray(b.documents) ? b.documents : (() => { throw v('documents', 'documents must be a list'); })())
          .map((d: unknown, i: number) => {
            if (!isObj(d) || !isUuid(d.document_id) || (d.verdict !== 'accept' && d.verdict !== 'reject')) throw v(`documents[${i}]`, 'document_id and verdict (accept or reject) are required');
            return { document_id: d.document_id, verdict: d.verdict as 'accept' | 'reject' };
          });
        const role_ref = optUuid(b, 'role_ref');
        return passed(await onboardingRoutes.postDecision(onbCtx(c), pathUuid(c.params.case_id), { decision: b.decision, reason_text: str(b, 'reason_text'),
          ...(role_ref ? { role_ref } : {}), ...(docs ? { documents: docs } : {}) }));
      } },
    { ...onb, id: 'E15', method: 'POST', pattern: '/v1/kyc-checks/:kyc_check_id/override', run: async (c) => {
        const b = body(c.body);
        if (b.decision !== 'pass' && b.decision !== 'fail') throw v('decision', 'decision must be pass or fail');
        return passed(await onboardingRoutes.postKycOverride(onbCtx(c), pathUuid(c.params.kyc_check_id), { decision: b.decision, reason_text: str(b, 'reason_text') }));
      } },

    // ---- D-KYC (R11): PAN and bank account typed by the enroller, checked by a person ----
    { ...onb, id: 'E118', method: 'PUT', pattern: '/v1/enrolments/:case_id/identifiers', run: async (c) =>
        passed(await onboardingRoutes.putIdentifiers(onbCtx(c), pathUuid(c.params.case_id), body(c.body))) },
    { ...onb, idempotent: false, body: 'none' as const, id: 'E121', method: 'GET', pattern: '/v1/enrolments/:case_id/identifiers', run: async (c) =>
        passed(await onboardingRoutes.getIdentifiers(onbCtx(c), pathUuid(c.params.case_id))) },
    { ...onb, id: 'E119', method: 'POST', pattern: '/v1/kyc-checks/:kyc_check_id/review', run: async (c) => {
        const b = body(c.body);
        if (b.decision !== 'checked' && b.decision !== 'failed') throw v('decision', 'decision must be checked or failed');
        const reason_text = optStr(b, 'reason_text');
        return passed(await onboardingRoutes.postKycReview(onbCtx(c), pathUuid(c.params.kyc_check_id), { decision: b.decision, ...(reason_text ? { reason_text } : {}) }));
      } },
    { ...onb, id: 'E128', method: 'POST', pattern: '/v1/enrolments/:case_id/face-reference/accept', run: async (c) => {
        const reason_text = optStr(body(c.body), 'reason_text');
        return passed(await onboardingRoutes.postAcceptFace(onbCtx(c), pathUuid(c.params.case_id), reason_text ? { reason_text } : {}));
      } },
    { ...onb, id: 'E120', method: 'POST', pattern: '/v1/enrolments/:case_id/name-check', run: async (c) => {
        const b = body(c.body);
        if (b.decision !== 'match' && b.decision !== 'override') throw v('decision', 'decision must be match or override');
        const reason_text = optStr(b, 'reason_text');
        return passed(await onboardingRoutes.postNameCheck(onbCtx(c), pathUuid(c.params.case_id), { decision: b.decision, ...(reason_text ? { reason_text } : {}) }));
      } },

    // ---- staff (C03 E32, E35 and the users and supervisors screens) ----
    { ...base, id: 'E59', method: 'GET', pattern: '/v1/staff', run: async (c) => ok(await R.listStaff(c.tx, c.scope, c.query)) },
    { ...base, id: 'E59', method: 'GET', pattern: '/v1/staff/counts', run: async (c) => ok(await R.staffCounts(c.tx, c.scope, c.query)) },
    { ...base, id: 'E60', method: 'GET', pattern: '/v1/staff/:staff_ref', run: async (c) => {
        const d = await R.getStaffDetail(c.tx, c.scope, pathUuid(c.params.staff_ref), now());
        if (!d) throw notFound();
        return ok(d);
      } },
    { ...base, id: 'E35', method: 'GET', pattern: '/v1/staff/:staff_ref/placement', run: async (c) => passed(await getStaffPlacement(idDeps(c.tx), await actorOf(c), pathUuid(c.params.staff_ref))) },
    { ...ident, id: 'E32', method: 'POST', pattern: '/v1/staff/:staff_ref/roles', run: async (c) => {
        const b = body(c.body);
        const from = optStr(b, 'valid_from', 40), to = optStr(b, 'valid_to', 40);
        return passed(await postStaffRole(idDeps(c.tx), await actorOf(c), key(c), pathUuid(c.params.staff_ref),
          { role_ref: uuid(b, 'role_ref'), reason_text: str(b, 'reason_text'), confirm_replaces_field_role: b.confirm_replaces_field_role === true, ...(from ? { valid_from: from } : {}), ...(to ? { valid_to: to } : {}) }));
      } },
    { ...ident, id: 'E61', method: 'PUT', pattern: '/v1/staff/:staff_ref/phone', run: async (c) => {
        const b = body(c.body);
        return passed(await patchStaffPhone(idDeps(c.tx), await actorOf(c), key(c), pathUuid(c.params.staff_ref), { phone: str(b, 'phone', 32), reason_text: str(b, 'reason_text') }));
      } },
    { ...ident, id: 'E62', method: 'PUT', pattern: '/v1/staff/:staff_ref/supervisor-flag', run: async (c) => {
        const b = body(c.body);
        if (typeof b.is_supervisor !== 'boolean') throw v('is_supervisor', 'is_supervisor must be true or false');
        return passed(await putSupervisorFlag(idDeps(c.tx), await actorOf(c), key(c), pathUuid(c.params.staff_ref), { is_supervisor: b.is_supervisor, reason_text: str(b, 'reason_text') }));
      } },
    { ...base, id: 'E63', method: 'GET', pattern: '/v1/staff/:staff_ref/supervisor-flag/history', run: async (c) =>
        passed(await getSupervisorFlagHistory(idDeps(c.tx), await actorOf(c), pathUuid(c.params.staff_ref))) },
    { ...base, id: 'E64', method: 'GET', pattern: '/v1/staff/:staff_ref/face-template', run: async (c) => {
        const ref = pathUuid(c.params.staff_ref);
        const self = ref === c.session.staff_ref;
        if (c.session.role === 'field_worker' && !self) throw notFound();
        const f = (self || (await R.getStaffDetail(c.tx, c.scope, ref, now()))) && (await faceTemplateStatus(c.tx, ref));
        if (!f) throw notFound();
        return ok(f);
      } },

    // ---- staff record edits (ADM-03): employment fields, suspend / long leave / reinstate / exit, face template suspend ----
    { ...ident, id: 'E83', method: 'PUT', pattern: '/v1/staff/:staff_ref/employment', run: async (c) => {
        const b = body(c.body);
        if (b.join_date != null && !isLocalDate(b.join_date)) throw v('join_date', 'join_date must be YYYY-MM-DD');
        const r = await updateEmployment(c.tx, { actor_id: c.act.actor, actor_role: c.act.actor_role, via: 'ADM-03', at: now() }, pathUuid(c.params.staff_ref), defined({
          employee_code: optStr(b, 'employee_code', 64) ?? undefined, email: optStr(b, 'email', 320), reporting_supervisor_ref: optUuid(b, 'reporting_supervisor_ref'), home_region_ref: optUuid(b, 'home_region_ref'),
          home_branch_ref: optUuid(b, 'home_branch_ref'), join_date: optStr(b, 'join_date', 10), payroll_ref: optStr(b, 'payroll_ref', 100) }), str(b, 'reason_text'), key(c));
        if (!r.ok) throw new ApiError(r.code === 'not_found' ? 404 : r.code.endsWith('_taken') || r.code === 'illegal_move' ? 409 : 422, r.code, r.code.replace(/_/g, ' '));
        return ok({ changed: r.changed });
      } },
    { ...ident, id: 'E84', method: 'POST', pattern: '/v1/staff/:staff_ref/state', run: async (c) => {
        const b = body(c.body), staff_ref = pathUuid(c.params.staff_ref);
        if (staff_ref === c.act.actor) throw new ApiError(403, 'self_action', 'you may not change your own state');
        if (b.exit_date != null && !isLocalDate(b.exit_date)) throw v('exit_date', 'exit_date must be YYYY-MM-DD');
        const to = int(b, 'to');
        const r = await changeStaffState(c.tx, { actor_id: c.act.actor, actor_role: c.act.actor_role, via: 'ADM-03', at: now() }, staff_ref, to, str(b, 'reason_text'), (optStr(b, 'exit_date', 10) as string | null) ?? null, key(c));
        if (!r.ok) throw new ApiError(r.code === 'not_found' ? 404 : r.code === 'illegal_move' ? 409 : 422, r.code, r.code.replace(/_/g, ' '));
        return ok({ from: r.from, to });
      } },
    { ...onb, id: 'E85', method: 'POST', pattern: '/v1/staff/:staff_ref/face-template/suspend', run: async (c) =>
        passed(await faceState(c, 'suspend')) },
    { ...onb, id: 'E85', method: 'POST', pattern: '/v1/staff/:staff_ref/face-template/reinstate', run: async (c) =>
        passed(await faceState(c, 'reinstate')) },

    // ---- roles and admins reads (ADM-11); the writes are E53 to E58 ----
    { ...base, id: 'E73', method: 'GET', pattern: '/v1/roles', run: async (c) => ok(await R.listRoles(c.tx, c.query)) },
    { ...ident, id: 'E81', method: 'POST', pattern: '/v1/roles', run: async (c) => {
        const b = body(c.body);
        if (!Array.isArray(b.permission_keys) || !b.permission_keys.every((k) => typeof k === 'string')) throw v('permission_keys', 'permission_keys must be a list of text');
        const role_type = optInt(b, 'role_type') ?? null;
        if (role_type !== null && role_type !== 1 && role_type !== 2) throw v('role_type', 'role_type must be 1, 2 or null');
        const r = await createRoleVersion(c.tx, { actor_id: c.act.actor, actor_role: c.act.actor_role, via: 'ADM-11', at: now() },
          { role_key: str(b, 'role_key', 41), name: str(b, 'name', 100), role_type, permission_keys: b.permission_keys as string[], face_required: b.face_required === undefined ? role_type !== null : b.face_required === true }, str(b, 'reason_text'), key(c));
        if (!r.ok) throw new ApiError(422, r.code, r.code.replace(/_/g, ' '));
        return ok({ role_id: r.role_id, version: r.version }, 201);
      } },
    { ...base, id: 'E74', method: 'GET', pattern: '/v1/admins', run: async (c) => ok(await R.listAdmins(c.tx, c.scope, c.query)) },

    // ---- config writes: regions, branches (E24), posts and fences (E25), schedules (E26), demand (E27) ----
    { ...cfg, id: 'E24', method: 'POST', pattern: '/v1/regions', run: async (c) => {
        allScope(c); const b = body(c.body);
        const r = viaConfig(await createRegion(c.tx, by(c, 'ADM-09'), { region_key: str(b, 'region_key', 60), name: str(b, 'name', 200), parent_region_ref: optUuid(b, 'parent_region_ref') ?? null, lead_supervisor_ref: optUuid(b, 'lead_supervisor_ref') ?? null }, key(c)));
        return ok({ region_id: r.region_id }, 201);
      } },
    { ...cfg, id: 'E24', method: 'PUT', pattern: '/v1/regions/:region_id', run: async (c) => {
        allScope(c); const b = body(c.body);
        const r = viaConfig(await updateRegion(c.tx, by(c, 'ADM-09'), pathUuid(c.params.region_id), defined({ name: optStr(b, 'name', 200) ?? undefined, parent_region_ref: optUuid(b, 'parent_region_ref'),
          lead_supervisor_ref: optUuid(b, 'lead_supervisor_ref'), state: optInt(b, 'state') ?? undefined, reason_text: optStr(b, 'reason_text') ?? undefined }), key(c)));
        return ok({ changed: r.changed });
      } },
    { ...cfg, id: 'E24', method: 'POST', pattern: '/v1/branches', run: async (c) => {
        allScope(c); const b = body(c.body);
        const r = viaConfig(await createBranch(c.tx, by(c, 'ADM-09'), { branch_code: str(b, 'branch_code', 40), name: str(b, 'name', 200), region_ref: optUuid(b, 'region_ref') ?? null,
          time_zone: str(b, 'time_zone', 64), address: optStr(b, 'address') ?? null, notes: optStr(b, 'notes') ?? null, ...branchExtras(b) }, key(c)));
        return ok({ branch_id: r.branch_id }, 201);
      } },
    { ...cfg, id: 'E24', method: 'PUT', pattern: '/v1/branches/:branch_id', run: async (c) => {
        allScope(c); const b = body(c.body);
        const r = viaConfig(await updateBranch(c.tx, by(c, 'ADM-09'), pathUuid(c.params.branch_id), defined({ name: optStr(b, 'name', 200) ?? undefined, region_ref: optUuid(b, 'region_ref'),
          address: optStr(b, 'address'), notes: optStr(b, 'notes'), state: optInt(b, 'state') ?? undefined, reason_text: optStr(b, 'reason_text') ?? undefined, ...branchExtras(b) }), key(c)));
        return ok({ changed: r.changed });
      } },
    { ...cfg, id: 'E25', method: 'POST', pattern: '/v1/posts', run: async (c) => {
        allScope(c); const b = body(c.body);
        const r = viaConfig(await createPost(c.tx, by(c, 'ADM-10'), { branch_ref: uuid(b, 'branch_ref'), name: str(b, 'name', 200), description: optStr(b, 'description') ?? null,
          lat_e6: int(b, 'lat_e6'), lng_e6: int(b, 'lng_e6'), geo_radius_m: optInt(b, 'geo_radius_m') ?? null }, key(c)));
        return ok({ post_id: r.post_id }, 201);
      } },
    { ...cfg, id: 'E25', method: 'PUT', pattern: '/v1/posts/:post_id', run: async (c) => {
        allScope(c); const b = body(c.body);
        const r = viaConfig(await updatePost(c.tx, by(c, 'ADM-10'), pathUuid(c.params.post_id), defined({ name: optStr(b, 'name', 200) ?? undefined, description: optStr(b, 'description'),
          lat_e6: optInt(b, 'lat_e6') ?? undefined, lng_e6: optInt(b, 'lng_e6') ?? undefined, geo_radius_m: optInt(b, 'geo_radius_m') ?? undefined, state: optInt(b, 'state') ?? undefined,
          reason_text: optStr(b, 'reason_text') ?? undefined }), key(c)));
        return ok({ changed: r.changed });
      } },
    { ...cfg, id: 'E26', method: 'POST', pattern: '/v1/schedules', run: async (c) => {
        allScope(c);
        const r = viaConfig(await createSchedule(c.tx, by(c, 'ADM-06'), schedule(body(c.body)), key(c)));
        return ok({ schedule_id: r.schedule_id }, 201);
      } },
    // An edit is a new row (0001 guard): the answer names the new id and the one it superseded.
    { ...cfg, id: 'E26', method: 'PUT', pattern: '/v1/schedules/:schedule_id', run: async (c) => {
        allScope(c);
        const r = viaConfig(await supersedeSchedule(c.tx, by(c, 'ADM-06'), pathUuid(c.params.schedule_id), schedule(body(c.body)), key(c), optStr(body(c.body), 'reason_text') ?? null));
        return ok({ schedule_id: r.schedule_id, superseded_ref: r.superseded_ref });
      } },
    { ...cfg, id: 'E26', method: 'PUT', pattern: '/v1/schedules/:schedule_id/state', run: async (c) => {
        allScope(c); const b = body(c.body);
        const r = viaConfig(await setScheduleState(c.tx, by(c, 'ADM-06'), pathUuid(c.params.schedule_id), int(b, 'state'), optStr(b, 'reason_text') ?? null, key(c)));
        return ok({ changed: r.changed });
      } },
    { tx: 'roster', idempotent: true, deviceOnly: false, body: 'json', id: 'E27', method: 'PUT', pattern: '/v1/posts/:post_id/demand', run: async (c) => {
        const b = body(c.body), post_ref = pathUuid(c.params.post_id);
        const p = await ports.places.postBranch(c.tx, post_ref);
        if (!p || !inScope(c.scope, { post_ref, branch_ref: p.branch_ref })) throw notFound();
        const sanctioned = optInt(b, 'sanctioned') ?? null, effective_from = optStr(b, 'effective_from', 40);
        const wk = b.weekday_required === undefined ? undefined : b.weekday_required;
        if (wk !== undefined && wk !== null && !(Array.isArray(wk) && wk.length === 7 && wk.every((x) => x === null || isInt(x)))) throw v('weekday_required', 'weekday_required is 7 values, Monday first; each null or an integer');
        if (b.draft !== undefined && typeof b.draft !== 'boolean') throw v('draft', 'draft must be true or false');
        if (effective_from && !isInstant(effective_from)) throw v('effective_from', 'effective_from must be an instant');
        try {
          const r = await setDemand(c.tx, { audit: appendAudit, newId: randomUUID }, { post_ref, schedule_ref: uuid(b, 'schedule_ref'), role_ref: uuid(b, 'role_ref'), required: wk ? 0 : int(b, 'required'), sanctioned,
            ...(wk !== undefined ? { weekday_required: wk as Array<number | null> | null } : {}), ...(b.draft === true ? { draft: true } : {}),
            effective_from: effective_from ?? now(), actor_id: c.act.actor, actor_role: c.act.actor_role as 'owner' | 'ops_head' | 'supervisor', request_id: key(c) });
          const out: DemandResult = { changed: r.changed, demand_id: r.demand_id, state: r.state, ...(r.changed ? { superseded_demand_id: r.superseded_demand_id } : {}) };
          return ok(out);
        } catch (e) {
          if (e instanceof CoverageError) { const t = coverageText(e); throw new ApiError(COVERAGE_STATUS[e.code] ?? 422, e.code, t.message, t.details); }
          throw e;
        }
      } },

    // ---- config reads (ADM-06, 07, 09, 10, 05) ----
    { ...base, id: 'E65', method: 'GET', pattern: '/v1/regions', run: async (c) => ok(await R.listRegions(c.tx, c.scope, c.query)) },
    { ...base, id: 'E67', method: 'GET', pattern: '/v1/branches', run: async (c) => ok(await R.listBranches(c.tx, c.scope, c.query)) },
    { ...base, id: 'E68', method: 'GET', pattern: '/v1/branches/:branch_id', run: async (c) => {
        const d = await R.getBranch(c.tx, c.scope, pathUuid(c.params.branch_id), now());
        if (!d) throw notFound();
        return ok(d);
      } },
    { ...base, id: 'E69', method: 'GET', pattern: '/v1/posts', run: async (c) => ok(await R.listPosts(c.tx, c.scope, c.query)) },
    { ...base, id: 'E78', method: 'GET', pattern: '/v1/posts/:post_id', run: async (c) => {
        const d = await R.getPost(c.tx, c.scope, pathUuid(c.params.post_id));
        if (!d) throw notFound();
        return ok(d);
      } },
    { ...base, id: 'E70', method: 'GET', pattern: '/v1/schedules', run: async (c) => ok(await R.listSchedules(c.tx, c.query)) },
    { ...base, id: 'E71', method: 'GET', pattern: '/v1/posts/:post_id/plan', run: async (c) => {
        const post_ref = pathUuid(c.params.post_id);
        if (!(await R.getPost(c.tx, c.scope, post_ref))) throw notFound();
        const out: PostPlan = { post_ref, shifts: await R.postPlan(c.tx, post_ref) };
        return ok(out);
      } },
    { ...base, id: 'E86', method: 'GET', pattern: '/v1/posts/:post_id/candidates', run: async (c) => {
        const post_ref = pathUuid(c.params.post_id);
        if (!(await R.getPost(c.tx, c.scope, post_ref))) throw notFound();
        return ok(await R.candidates(c.tx, post_ref, c.query));
      } },
    { ...base, id: 'E72', method: 'GET', pattern: '/v1/assignments', run: async (c) => ok(await R.listAssignments(c.tx, c.scope, c.query)) },

    // ---- day close and report lists, report run read (E29), audit (E30) ----
    { ...base, id: 'E76', method: 'GET', pattern: '/v1/day-closes', run: async (c) => ok(await R.listDayCloses(c.tx, c.scope, c.query)) },
    { ...base, id: 'E87', method: 'GET', pattern: '/v1/day-close/checks', run: async (c) => {
        const branch_ref = c.query.get('branch_ref'), d = c.query.get('date');
        if (!isUuid(branch_ref)) throw v('branch_ref', 'branch_ref must be a uuid');
        if (!isLocalDate(d)) throw v('date', 'date must be YYYY-MM-DD');
        if (!inScope(c.scope, { branch_ref })) throw notFound();
        const out = await R.dayCloseChecks(c.tx, branch_ref, d);
        if (!out) throw notFound();
        return ok(out);
      } },
    { ...base, id: 'E77', method: 'GET', pattern: '/v1/report-runs', run: async (c) => ok(await R.listReportRuns(c.tx, c.scope, c.query)) },
    { ...base, id: 'E29', method: 'GET', pattern: '/v1/report-runs/:run_id', run: async (c) => {
        const run = await getReportRun(c.tx, pathUuid(c.params.run_id));
        if (!run || !reportInScope(c.scope, run)) throw notFound();
        // file_url: a short-lived signed link when a blob provider is wired, else null (the file exists but cannot be served: NEEDS_LIVE_WIRE).
        return ok({ ...run, file_url: run.output_media_ref && deps.signUrl ? await deps.signUrl(run.output_media_ref) : null });
      } },
    // E30: ops head and owner read anything; a supervisor reads the audit of posts, assignments, plans, exceptions, corrections and staff in their own scope (R.readAudit).
    { ...base, id: 'E30', method: 'GET', pattern: '/v1/audit', run: async (c) => ok(await R.readAudit(c.tx, c.query, c.scope)) },

    // ---- settings (E36, E37) ----
    { ...base, id: 'E36', method: 'GET', pattern: '/v1/settings', run: async (c) => ok(await R.listSettings(c.tx, c.query, now())) },
    // ADM-13 history in one call: ?keys=a,b,c (at most 50), each answered like E36 for one key. A key with no row is left out.
    { ...base, id: 'E129', method: 'GET', pattern: '/v1/settings-readiness', run: async (c) => ok(await R.settingsReadiness(c.tx, now())) },
    { ...base, id: 'E36', method: 'GET', pattern: '/v1/settings-history', run: async (c) => {
        const keys = [...new Set((c.query.get('keys') ?? '').split(',').map((k) => k.trim()).filter(Boolean))];
        if (keys.length === 0 || keys.length > 50) throw v('keys', 'keys must list 1 to 50 setting keys, comma separated');
        const items = [];
        for (const key of keys) { const rows = await R.settingHistory(c.tx, key); if (rows.length) items.push({ key, current: rows.find((r) => r.state === 6302) ?? null, scheduled: rows.find((r) => r.state === 6301) ?? null, history: rows }); }
        return ok({ items });
      } },
    { ...base, id: 'E36', method: 'GET', pattern: '/v1/settings/:key', run: async (c) => {
        const rows = await R.settingHistory(c.tx, c.params.key!);
        if (rows.length === 0) throw notFound();
        return ok({ key: c.params.key, current: rows.find((r) => r.state === 6302) ?? null, scheduled: rows.find((r) => r.state === 6301) ?? null, history: rows });
      } },
    { ...cfg, id: 'E37', method: 'PUT', pattern: '/v1/settings/:key', run: async (c) => {
        allScope(c); const b = body(c.body);
        if (b.value === undefined) throw v('value', 'value is required');
        const eff = optStr(b, 'effective_from', 40);
        if (eff && !isInstant(eff)) throw v('effective_from', 'effective_from must be an RFC 3339 UTC instant');
        const r = viaConfig(await putSetting(c.tx, by(c, 'ADM-13'), { key: c.params.key!, value: b.value, unit: optStr(b, 'unit', 20) ?? null, branch_ref: optUuid(b, 'branch_ref') ?? null,
          reason_text: str(b, 'reason_text'), effective_from: optStr(b, 'effective_from', 40) ?? null }, key(c)));
        return ok({ setting_id: r.setting_id, superseded_ref: r.superseded_ref, effective_from: r.effective_from }, 201);
      } },
  ];
}

/** 0009 branch fields: only the ones the body names (an absent key is left alone, null clears it). */
function branchExtras(b: Record<string, unknown>) {
  const o = { client_label: optStr(b, 'client_label', 200), contract_label: optStr(b, 'contract_label', 200), lat_e6: optInt(b, 'lat_e6'), lng_e6: optInt(b, 'lng_e6'), default_schedule_ref: optUuid(b, 'default_schedule_ref') };
  return Object.fromEntries(Object.entries(o).filter(([, x]) => x !== undefined)) as Partial<{ client_label: string | null; contract_label: string | null; lat_e6: number | null; lng_e6: number | null; default_schedule_ref: Uuid | null }>;
}
function schedule(b: Record<string, unknown>) {
  if (!Array.isArray(b.days) || !b.days.every((d) => isInt(d))) throw v('days', 'days must be a list of weekday numbers 1 to 7');
  return { name: str(b, 'name', 200), days: b.days as number[], start_time: str(b, 'start_time', 5), end_time: str(b, 'end_time', 5),
    late_threshold_min: optInt(b, 'late_threshold_min') ?? null, early_window_min: optInt(b, 'early_window_min') ?? null, late_window_min: optInt(b, 'late_window_min') ?? null };
}
