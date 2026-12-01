// Identity writes (C03). Each function runs on the caller's transaction and writes its audit rows in it (rule 3).
import { randomUUID } from 'node:crypto';
import { appendAudit } from '../platform/audit';
import {
  ADMIN_STATE as AD, AUDIT_REASON, CONSENT_DECISION, CONSENT_NOTICE_STATE as CN, CONSENT_PURPOSE, CONSENT_RECORD_STATE as CR, CREDENTIAL_KIND,
  CREDENTIAL_STATE as CS, DEVICE_STATE as DV, ROLE_ASSIGNMENT_STATE as RA, ROLE_STATE as RO, STAFF_STATE as ST, placeOf,
} from '../../shared/state-codes';
import {
  ADMIN_MOVES, CONSENT_MOVES, CREDENTIAL_MOVES, DEVICE_MOVES, LIVE_DEVICE, NOTICE_MOVES, PHONE_STAFF, ROLE_ASSIGNMENT_MOVES, ROLE_MOVES,
  SEED_PERMISSIONS, STAFF_MOVES, apiRoleOf, bornState, checkCapture, consentStatus, hashPassword, mayGiveAdminRole, newLinkToken, normEmail,
  noticeApprovalCheck, noticeMissing, isWebRole, phoneOk, pinVerifierOk, roleInputCheck, scopeKindFor, staffInputCheck, staffMoveNeedsText,
  storedScope, toGrantedRef, tokenHash, verifyPassword, type NoticeDraftIn, type RoleIn,
} from './rules';
import { NOTICE_LANGS, type NoticeLang } from './notice-text';
import * as repo from './repo';
import { mintSession, revokeSessions } from './session';
import type {
  ActorRole, AdminIn, AdminResult, By, CaptureIn, CaptureResult, Fail, GrantIn, GrantResult, IdentityPort, Instant, LinkResult, Reason,
  ScopeIn, StaffIn, Tx, Uuid,
} from './types';

const PURPOSE_VALUES: readonly number[] = Object.values(CONSENT_PURPOSE);
const lock = (tx: Tx, key: string) => tx.query('select pg_advisory_xact_lock(hashtextextended($1::text, 0))', [key]);
const other = (text: string): Reason => ({ code: AUDIT_REASON.other, text });

// ---- staff (rule 9 item 2: only this module writes staff) ----
export async function createStaff(tx: Tx, by: By, i: StaffIn, reason: Reason): Promise<{ ok: true; staff_ref: Uuid } | Fail> {
  const chk = staffInputCheck(i);
  if (!chk.ok) return chk;
  // employee_code and phone are unique among non-purged staff (C01 indexes). Check first so the caller's transaction survives.
  const taken = await tx.query<{ code: boolean; phone: boolean }>(
    `select bool_or(employee_code = $1) as code, bool_or(phone = $2) as phone from staff where (employee_code = $1 or phone = $2) and state <> $3`,
    [i.employee_code.trim(), i.phone, ST.purged]);
  if (taken.rows[0]?.code) return { ok: false, code: 'employee_code_taken' };
  if (taken.rows[0]?.phone) return { ok: false, code: 'phone_taken' };
  const staff_ref = randomUUID();
  await tx.query(
    `insert into staff (staff_id, employee_code, legal_name, display_name, phone, email, preferred_language, home_branch_ref,
        reporting_supervisor_ref, join_date, is_supervisor, onboarding_progress, created_at, created_by, state)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 0, $12, $13, $14)`,
    [staff_ref, i.employee_code.trim(), i.legal_name.trim(), i.display_name.trim(), i.phone, i.email ?? null, i.preferred_language ?? null,
     i.home_branch_ref ?? null, i.reporting_supervisor_ref ?? null, i.join_date ?? null, i.is_supervisor, by.at, by.actor_id, ST.enrolling]);
  // The born row carries the first is_supervisor value, so the flag history (K23) starts at creation.
  await appendAudit(tx, {
    entity_type: placeOf(ST.enrolling), entity_id: staff_ref, actor_id: by.actor_id, actor_role: by.actor_role, via: by.via, at: by.at,
    reason_code: reason.code, reason_text: reason.text, from_state: null, to_state: ST.enrolling,
    changed_fields: { is_supervisor: { old: null, new: i.is_supervisor } },
  });
  return { ok: true, staff_ref };
}

/** K19. Correct a phone number (users screen, ADM-03). The audit row says the phone changed, never the value (C01 audit CHECK). */
export async function correctPhone(tx: Tx, by: By, staff_ref: Uuid, phone: string, reason_text: string, request_id: Uuid): Promise<{ ok: true; changed: boolean } | Fail> {
  if (reason_text.trim() === '') return { ok: false, code: 'reason_required' };
  if (!phoneOk(phone)) return { ok: false, code: 'bad_phone' };
  const cur = (await tx.query<{ phone: string; state: number }>(`select phone, state from staff where staff_id = $1 for update`, [staff_ref])).rows[0];
  if (!cur) return { ok: false, code: 'not_found' };
  if (cur.phone === phone) return { ok: true, changed: false };
  // C01 staff_phone_uq: unique among staff not exited (1107) or purged (1108). Checked first so the caller's transaction survives.
  const taken = await tx.query(`select 1 from staff where phone = $1 and staff_id <> $2 and state <> all($3::int[])`, [phone, staff_ref, [ST.exited, ST.purged]]);
  if (taken.rows.length > 0) return { ok: false, code: 'phone_taken' };
  await tx.query(`update staff set phone = $2 where staff_id = $1`, [staff_ref, phone]);
  await appendAudit(tx, {
    entity_type: placeOf(ST.active), entity_id: staff_ref, actor_id: by.actor_id, actor_role: by.actor_role, via: by.via, at: by.at,
    reason_code: AUDIT_REASON.other, reason_text, changed_fields: { phone: { changed: true } }, request_id,
  });
  return { ok: true, changed: true };
}

/** K23, flow N13. Set or clear is_supervisor with a reason; the audit row holds old and new, which supervisorFlagHistory reads. */
export async function setSupervisorFlag(tx: Tx, by: By, staff_ref: Uuid, value: boolean, reason_text: string, request_id: Uuid): Promise<{ ok: true; changed: boolean } | Fail> {
  if (reason_text.trim() === '') return { ok: false, code: 'reason_required' };
  const cur = (await tx.query<{ is_supervisor: boolean }>(`select is_supervisor from staff where staff_id = $1 for update`, [staff_ref])).rows[0];
  if (!cur) return { ok: false, code: 'not_found' };
  if (cur.is_supervisor === value) return { ok: true, changed: false };
  await tx.query(`update staff set is_supervisor = $2 where staff_id = $1`, [staff_ref, value]);
  await appendAudit(tx, {
    entity_type: placeOf(ST.active), entity_id: staff_ref, actor_id: by.actor_id, actor_role: by.actor_role, via: by.via, at: by.at,
    reason_code: AUDIT_REASON.other, reason_text, changed_fields: { is_supervisor: { old: cur.is_supervisor, new: value } }, request_id,
  });
  return { ok: true, changed: true };
}

const STAFF_ENDS: readonly number[] = [ST.suspended, ST.exited, ST.purged];
/** A staff state move. A suspended, exited or purged staff row also loses every live session (sign-in and phone). */
export async function moveStaff(tx: Tx, by: By, staff_ref: Uuid, to: number, reason: Reason): Promise<{ ok: true; from: number } | Fail> {
  if (staffMoveNeedsText(to) && (reason.text ?? '').trim() === '') return { ok: false, code: 'reason_required' };
  const m = await repo.moveState(tx, by, 'staff', STAFF_MOVES, staff_ref, to, reason);
  if (m.ok && STAFF_ENDS.includes(to)) await revokeSessions(tx, by, staff_ref, reason, null);
  return m;
}

export async function setOnboardingProgress(tx: Tx, by: By, staff_ref: Uuid, percent: number): Promise<{ ok: true } | Fail> {
  if (!Number.isInteger(percent) || percent < 0 || percent > 100) return { ok: false, code: 'bad_percent' };
  const r = await tx.query<{ old: number }>(
    `select onboarding_progress as old from staff where staff_id = $1 for update`, [staff_ref]);
  const old = r.rows[0]?.old;
  if (old === undefined) return { ok: false, code: 'not_found' };
  if (old === percent) return { ok: true };
  await tx.query(`update staff set onboarding_progress = $2 where staff_id = $1`, [staff_ref, percent]);
  await appendAudit(tx, {
    entity_type: placeOf(ST.enrolling), entity_id: staff_ref, actor_id: by.actor_id, actor_role: by.actor_role, via: by.via, at: by.at,
    reason_code: AUDIT_REASON.system_rule, changed_fields: { onboarding_progress: { old, new: percent } },
  });
  return { ok: true };
}

// ---- consent ----
/**
 * E03. The decided row is inserted in ONE statement, already at 2302, 2303 or 2304 with decision and decided_at
 * (C01 CHECK: state 2301 <=> decision is null). The live row it replaces moves to 2305 first, because C01 allows one
 * 2302 row per staff and purpose. History is the audit rows; nothing is edited except the state cache (E5).
 */
export async function captureConsent(tx: Tx, by: By, i: CaptureIn): Promise<CaptureResult> {
  await lock(tx, `consent:${i.staff_ref}:${i.purpose}`);
  const dup = await repo.consentByRequest(tx, i.request_id);
  if (dup) return { ok: true, consent: dup, replay: true }; // same Idempotency-Key, same answer
  const withdraw = i.decision === CONSENT_DECISION.withdrawn;
  const notice = withdraw || i.notice_ref === null ? null : await repo.noticeRef(tx, i.notice_ref);
  const current = await repo.currentConsent(tx, i.staff_ref, i.purpose);
  const chk = checkCapture(i, notice, current);
  if (!chk.ok) return chk;

  const assisted = i.assisted_by !== null;
  const reason: Reason = assisted ? { code: AUDIT_REASON.supervisor_enrol, text: i.reason_text } : { code: AUDIT_REASON.system_rule, text: null };
  if (current !== null) {
    const m = await repo.moveState(tx, by, 'consent_record', CONSENT_MOVES, current.consent_id, CR.superseded, reason, i.request_id);
    if (!m.ok) return m;
  }
  const state = bornState(i.decision);
  const ins = await tx.query<{ consent_id: Uuid }>(
    `insert into consent_record (consent_id, staff_ref, purpose, notice_ref, language, decision, decided_at, assisted, assisted_by,
        evidence_media_ref, supersedes_ref, request_id, created_at, created_by, state)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $7, $13, $14) returning consent_id`,
    [randomUUID(), i.staff_ref, i.purpose, withdraw ? current!.notice_ref : notice!.notice_id, withdraw ? current!.language : notice!.language,
     i.decision, by.at, assisted, i.assisted_by, i.evidence_media_ref, current?.consent_id ?? null, i.request_id, by.actor_id, state]);
  const consent_id = ins.rows[0]!.consent_id;
  await repo.auditBorn(tx, by, consent_id, state, reason, i.request_id);
  return { ok: true, consent: (await repo.consentByRequest(tx, i.request_id))!, replay: false };
}

/** Gate for KYC, face enrol and face match callers (C04, C05). */
export async function consentGranted(tx: Tx, staff_ref: Uuid, purpose: number) {
  return toGrantedRef(consentStatus(await repo.currentConsent(tx, staff_ref, purpose), null));
}

// ---- notices ----
export async function draftNotice(tx: Tx, by: By, n: NoticeDraftIn, request_id: Uuid): Promise<{ ok: true; notice_id: Uuid; version: number } | (Fail & { missing?: string[] })> {
  const missing = noticeMissing(n);
  if (missing.length > 0) return { ok: false, code: 'notice_incomplete', missing };
  await lock(tx, `notice:${n.purpose}:${n.language}`);
  const r = await tx.query<{ notice_id: Uuid; version: number }>(
    `insert into consent_notice (notice_id, purpose, language, version, body_text, data_items, retention_statement,
        withdrawal_method, grievance_contact, counsel_reviewed, needs_native_review, created_at, created_by, state)
     values ($1, $2, $3, coalesce($13::int, (select coalesce(max(version), 0) + 1 from consent_notice where purpose = $2 and language = $3)),
        $4, $5::jsonb, $6, $7, $8, $9, $14, $10, $11, $12)
     returning notice_id, version`,
    [randomUUID(), n.purpose, n.language, n.body_text, JSON.stringify(n.data_items), n.retention_statement,
     n.withdrawal_method, n.grievance_contact, n.counsel_reviewed, by.at, by.actor_id, CN.draft, n.version ?? null, n.needs_native_review === true]);
  const row = r.rows[0]!;
  await repo.auditBorn(tx, by, row.notice_id, CN.draft, other('notice drafted'), request_id);
  return { ok: true, ...row };
}

/** Go live: draft 4501 -> 4502, and the live notice for the same purpose and language 4502 -> 4503, in one transaction. */
export async function approveNotice(tx: Tx, by: By, notice_id: Uuid, reason_text: string, request_id: Uuid): Promise<{ ok: true; superseded_ref: Uuid | null } | (Fail & { missing?: string[] })> {
  if (reason_text.trim() === '') return { ok: false, code: 'reason_required' };
  const r = await tx.query<NoticeDraftIn & { state: number }>(
    `select purpose, language, body_text, data_items, retention_statement, withdrawal_method, grievance_contact, counsel_reviewed, state
       from consent_notice where notice_id = $1 for update`, [notice_id]);
  const n = r.rows[0];
  if (!n) return { ok: false, code: 'not_found' };
  if (n.state !== CN.draft) return { ok: false, code: 'illegal_move' };
  const chk = noticeApprovalCheck(n, await repo.settingBool(tx, 'notice_live_requires_counsel', by.at));
  if (!chk.ok) return chk;
  const prior = await repo.liveNoticeId(tx, n.purpose, n.language);
  const reason = other(reason_text);
  if (prior) {
    const m = await repo.moveState(tx, by, 'consent_notice', NOTICE_MOVES, prior, CN.superseded, reason, request_id);
    if (!m.ok) return m;
    await tx.query(`update consent_notice set effective_to = $2 where notice_id = $1`, [prior, by.at]);
  }
  await tx.query(`update consent_notice set effective_from = $2, approved_by = $3, supersedes_ref = $4 where notice_id = $1`, [notice_id, by.at, by.actor_id, prior]);
  const m2 = await repo.moveState(tx, by, 'consent_notice', NOTICE_MOVES, notice_id, CN.approved_live, reason, request_id);
  if (!m2.ok) return m2;
  return { ok: true, superseded_ref: prior };
}

export interface LiveNotice { notice_id: Uuid; purpose: number; language: string; version: number; body_text: string; data_items: string[]; retention_statement: string; withdrawal_method: string; grievance_contact: string }
/** E02. Null = nothing is live for that purpose and language; the app must not collect. */
export async function getLiveNotice(tx: Tx, purpose: number, language: string): Promise<LiveNotice | null> {
  const r = await tx.query<LiveNotice>(
    `select notice_id, purpose, language, version, body_text, data_items, retention_statement, withdrawal_method, grievance_contact
       from consent_notice where purpose = $1 and language = $2 and state = $3`, [purpose, language, CN.approved_live]);
  return r.rows[0] ?? null;
}

// ---- D-LANG: a notice goes out in six languages at one version ----
export interface NoticeSetIn { purpose: number; texts: Record<string, Omit<NoticeDraftIn, 'purpose' | 'language'>>; missing?: string[]; needs_native_review?: string[]; counsel_reviewed?: boolean;
  /** add the languages that are not live yet at this existing version, and leave the ones already live at it alone (so workers who consented to the English text are not asked again) */ at_version?: number }
/**
 * E127. Publish a new version of a purpose in every language at once, all at the same version number. Refused (422 languages_missing) unless every one of the six
 * languages has a text, or the caller lists in `missing` the languages deliberately left out (those keep their old live notice, and the answer says so).
 * Each text then goes through draftNotice and approveNotice, so the counsel setting, the completeness check and the audit rows are the ones a single notice has.
 */
export async function publishNoticeSet(tx: Tx, by: By, i: NoticeSetIn, reason_text: string, request_id: Uuid):
  Promise<{ ok: true; version: number; published: string[]; unchanged: string[]; missing: string[]; notice_ids: Record<string, Uuid> } | (Fail & { missing?: string[]; language?: string })> {
  if (!PURPOSE_VALUES.includes(i.purpose)) return { ok: false, code: 'bad_purpose' };
  const missing = [...new Set(i.missing ?? [])];
  if (missing.some((l) => !NOTICE_LANGS.includes(l as NoticeLang)) || Object.keys(i.texts).some((l) => !NOTICE_LANGS.includes(l as NoticeLang))) return { ok: false, code: 'unknown_language' };
  const absent = NOTICE_LANGS.filter((l) => !i.texts[l]);
  if (absent.some((l) => !missing.includes(l)) || missing.some((l) => i.texts[l])) return { ok: false, code: 'languages_missing', missing: absent.filter((l) => !missing.includes(l)) };
  if (missing.length === NOTICE_LANGS.length) return { ok: false, code: 'languages_missing', missing: [...NOTICE_LANGS] };
  await lock(tx, `noticeset:${i.purpose}`);
  const version = i.at_version ?? (await tx.query<{ v: number }>('select coalesce(max(version), 0)::int + 1 as v from consent_notice where purpose = $1', [i.purpose])).rows[0]!.v;   // one number for the set
  const notice_ids: Record<string, Uuid> = {};
  const unchanged: string[] = [];
  for (const lang of NOTICE_LANGS.filter((l) => i.texts[l])) {
    if (i.at_version !== undefined && (await tx.query('select 1 from consent_notice where purpose = $1 and language = $2 and version = $3', [i.purpose, lang, version])).rows.length) { unchanged.push(lang); continue; }
    const t = i.texts[lang]!;
    const d = await draftNotice(tx, by, { ...t, purpose: i.purpose, language: lang, counsel_reviewed: i.counsel_reviewed === true, version, needs_native_review: (i.needs_native_review ?? []).includes(lang) }, request_id);
    if (!d.ok) return { ...d, language: lang };
    const a = await approveNotice(tx, by, d.notice_id, reason_text, request_id);
    if (!a.ok) return { ...a, language: lang };
    notice_ids[lang] = d.notice_id;
  }
  return { ok: true, version, published: Object.keys(notice_ids), unchanged, missing, notice_ids };
}
export interface NoticeSetStatus { purpose: number; languages: Array<{ language: string; live_notice_id: Uuid | null; version: number | null; needs_native_review: boolean }>; same_version: boolean; complete: boolean }
/** E125: per purpose, which of the six languages has a live notice, at which version, and which are machine drafts. */
export async function noticeSetStatus(tx: Tx): Promise<NoticeSetStatus[]> {
  const rows = (await tx.query<{ purpose: number; language: string; notice_id: Uuid; version: number; needs_native_review: boolean }>(
    `select purpose, language, notice_id, version, needs_native_review from consent_notice where state = $1`, [CN.approved_live])).rows;
  return PURPOSE_VALUES.map((purpose) => {
    const langs = NOTICE_LANGS.map((language) => { const r = rows.find((x) => x.purpose === purpose && x.language === language);
      return { language, live_notice_id: r?.notice_id ?? null, version: r?.version ?? null, needs_native_review: r?.needs_native_review ?? false }; });
    const vs = new Set(langs.filter((l) => l.version !== null).map((l) => l.version));
    return { purpose, languages: langs, same_version: vs.size <= 1, complete: langs.every((l) => l.live_notice_id !== null) };
  });
}
/** E02 and E126: the live notice in the language asked for. If that language has none, the English one, and the answer says so. needs_native_review is never returned. */
export async function liveNoticeFor(tx: Tx, purpose: number, language: string): Promise<(LiveNotice & { requested_language: string; fallback: boolean }) | null> {
  const own = await getLiveNotice(tx, purpose, language);
  if (own) return { ...own, requested_language: language, fallback: false };
  const en = language === 'en' ? null : await getLiveNotice(tx, purpose, 'en');
  return en ? { ...en, requested_language: language, fallback: true } : null;
}
/** The language the worker reads the app in. Set on the consent screen (E03) or at enrolment. */
export async function setPreferredLanguage(tx: Tx, staff_ref: Uuid, language: string): Promise<boolean> {
  if (!NOTICE_LANGS.includes(language as NoticeLang)) return false;
  await tx.query('update staff set preferred_language = $2 where staff_id = $1 and preferred_language is distinct from $2', [staff_ref, language]);
  return true;
}

// ---- roles ----
/** A new permission set is a new version. The old active version moves 1202 -> 1204. */
export async function createRoleVersion(tx: Tx, by: By, r: RoleIn, reason_text: string, request_id: Uuid): Promise<{ ok: true; role_id: Uuid; version: number } | Fail> {
  const chk = roleInputCheck(r);
  if (!chk.ok) return chk;
  if (reason_text.trim() === '') return { ok: false, code: 'reason_required' };
  await lock(tx, `role:${r.role_key}`);
  const prior = (await tx.query<{ role_id: Uuid }>(`select role_id from role where role_key = $1 and state = $2`, [r.role_key, RO.active])).rows[0]?.role_id ?? null;
  const ins = await tx.query<{ role_id: Uuid; version: number }>(
    `insert into role (role_id, role_key, name, role_type, permission_keys, face_required, version, supersedes_ref, created_at, created_by, state)
     values ($1, $2, $3, $4, $5, $6, (select coalesce(max(version), 0) + 1 from role where role_key = $2), $7, $8, $9, $10)
     returning role_id, version`,
    [randomUUID(), r.role_key, r.name, r.role_type, r.permission_keys, r.face_required, prior, by.at, by.actor_id, RO.draft]);
  const row = ins.rows[0]!;
  const reason = other(reason_text);
  await repo.auditBorn(tx, by, row.role_id, RO.draft, reason, request_id);
  if (prior) {
    const m = await repo.moveState(tx, by, 'role', ROLE_MOVES, prior, RO.superseded, reason, request_id);
    if (!m.ok) return m;
  }
  const m2 = await repo.moveState(tx, by, 'role', ROLE_MOVES, row.role_id, RO.active, reason, request_id);
  if (!m2.ok) return m2;
  return { ok: true, role_id: row.role_id, version: row.version };
}

/** Seeds owner, ops_head, supervisor from lld 8.3, once. `by` is a system actor (actor_role 'system'). */
export async function seedBaseRoles(tx: Tx, by: By): Promise<void> {
  for (const key of ['owner', 'ops_head', 'supervisor'] as const) {
    if ((await tx.query(`select 1 from role where role_key = $1 and state = $2`, [key, RO.active])).rows.length > 0) continue;
    const r = await createRoleVersion(tx, by, { role_key: key, name: key, role_type: null, permission_keys: [...SEED_PERMISSIONS[key]], face_required: false }, 'seed from lld 8.3', randomUUID());
    if (!r.ok) throw new Error(`seedBaseRoles: ${key}: ${r.code}`);
  }
  // field_worker is not seeded: its role_type (1 site_bound or 2 mobile) is Mohan's call (DECISIONS 10). SEED_PERMISSIONS.field_worker is ready.
}

/** E32. One live role per staff member. A change supersedes the old row (4403) and closes its window. FLOWS I2: never drop the last owner. */
export async function grantRole(tx: Tx, by: By, g: GrantIn): Promise<GrantResult> {
  if (g.reason_text.trim() === '') return { ok: false, code: 'reason_required' };
  await lock(tx, `role_assignment:${g.staff_ref}`);
  const dup = await tx.query<{ role_assignment_id: Uuid }>(`select role_assignment_id from role_assignment where request_id = $1`, [g.request_id]);
  if (dup.rows[0]) return { ok: true, role_assignment_id: dup.rows[0].role_assignment_id, replay: true };
  const role = await repo.getRole(tx, g.role_ref);
  if (!role) return { ok: false, code: 'role_not_found' };
  if (role.state !== RO.active) return { ok: false, code: 'role_not_active' };
  const staff = await repo.getStaff(tx, g.staff_ref);
  if (!staff) return { ok: false, code: 'staff_not_found' };
  const prior = await tx.query<{ role_assignment_id: Uuid; role_key: string }>(
    `select ra.role_assignment_id, r.role_key from role_assignment ra join role r on r.role_id = ra.role_ref
      where ra.staff_ref = $1 and ra.state = any($2::int[]) for update of ra`, [g.staff_ref, [RA.scheduled, RA.active]]);
  const p = prior.rows[0] ?? null;
  if (p && p.role_key === 'owner' && role.role_key !== 'owner' && (await repo.activeOwners(tx)) <= 1) return { ok: false, code: 'last_owner' };
  // An admin row needs a web role: end the admin row first, then give a field role.
  const adminRow = await repo.liveAdminOf(tx, g.staff_ref);
  if (adminRow && !isWebRole(role.role_key)) return { ok: false, code: 'admin_row_live' };
  // A Supervisor sees only the scope on an admin row. With no row the person would hold the role and see nothing, so the grant is refused here instead of working silently.
  if (g.require_scope_row && !adminRow && scopeKindFor(role.role_key) === 'listed') return { ok: false, code: 'scope_needed' };
  const from = g.valid_from ?? by.at;
  if (g.valid_to !== null && Date.parse(g.valid_to) < Date.parse(from)) return { ok: false, code: 'bad_window' };
  const born = Date.parse(from) <= Date.parse(by.at) ? RA.active : RA.scheduled;
  const reason = other(g.reason_text);
  if (p) {
    const m = await repo.moveState(tx, by, 'role_assignment', ROLE_ASSIGNMENT_MOVES, p.role_assignment_id, RA.superseded, reason, g.request_id);
    if (!m.ok) return m;
    await tx.query(`update role_assignment set valid_to = greatest(valid_from, $2::timestamptz) where role_assignment_id = $1 and valid_to is null`, [p.role_assignment_id, from]);
  }
  const id = randomUUID();
  await tx.query(
    `insert into role_assignment (role_assignment_id, staff_ref, role_ref, valid_from, valid_to, granted_by, reason, supersedes_ref, request_id, created_at, created_by, state)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $6, $11)`,
    [id, g.staff_ref, g.role_ref, from, g.valid_to, by.actor_id, g.reason_text, p?.role_assignment_id ?? null, g.request_id, by.at, born]);
  await repo.auditBorn(tx, by, id, born, reason, g.request_id);
  // K05: role_assignment is the authority (loadActor reads it). A live admin row mirrors it in the same transaction, scope included:
  // an owner or ops head row is stored as all; a row that moves to supervisor (E32 or setAdminRole) drops all and keeps its lists,
  // so a demoted ops head never keeps scope all (fails closed until a scope is set).
  if (adminRow && adminRow.role_ref !== g.role_ref) {
    const all = scopeKindFor(role.role_key) === 'all';
    const old = (await tx.query<{ scope_all: boolean }>(`select scope_all from admin where admin_id = $1`, [adminRow.admin_id])).rows[0]!;
    await tx.query(
      `update admin set role_ref = $2, scope_all = $3,
         scope_region_refs = case when $3 then '{}'::uuid[] else scope_region_refs end,
         scope_branch_refs = case when $3 then '{}'::uuid[] else scope_branch_refs end,
         scope_post_refs = case when $3 then '{}'::uuid[] else scope_post_refs end
       where admin_id = $1`, [adminRow.admin_id, g.role_ref, all]);
    await appendAudit(tx, {
      entity_type: placeOf(AD.active), entity_id: adminRow.admin_id, actor_id: by.actor_id, actor_role: by.actor_role, via: by.via, at: by.at,
      reason_code: reason.code, reason_text: reason.text, request_id: g.request_id,
      changed_fields: { role_ref: { old: adminRow.role_ref, new: g.role_ref }, scope_all: { old: old.scope_all, new: all } },
    });
  }
  return { ok: true, role_assignment_id: id, replay: false };
}

/** The first owner. Refused when any active owner exists. staff_ref is given by the person running bootstrap; there is no default. */
export async function bootstrapFirstOwner(tx: Tx, by: By, staff_ref: Uuid): Promise<GrantResult> {
  if ((await repo.activeOwners(tx)) > 0) return { ok: false, code: 'owner_exists' };
  const r = await tx.query<{ role_id: Uuid }>(`select role_id from role where role_key = 'owner' and state = $1`, [RO.active]);
  if (!r.rows[0]) return { ok: false, code: 'role_not_found' };
  return grantRole(tx, by, { staff_ref, role_ref: r.rows[0].role_id, valid_from: null, valid_to: null, reason_text: 'first owner bootstrap', request_id: randomUUID() });
}

// ---- admin rows and web sign-in (K03, K04, K05, flow I8). Slice 1: create, set role and scope, end; versioned role definitions are a later slice. ----
const isFail = <T extends object>(r: T | Fail): r is Fail => (r as Fail).ok === false;
const roleOf = async (tx: Tx, role_ref: Uuid) => (await tx.query<{ role_key: string; state: number }>(`select role_key, state from role where role_id = $1`, [role_ref])).rows[0] ?? null;
const auditRoleOf = (role_key: string): ActorRole => (role_key === 'owner' || role_key === 'ops_head' || role_key === 'supervisor' ? role_key : 'field_worker');

/** Check the ids, then write the scope columns, with the old and new lists in the audit row. */
async function writeScope(tx: Tx, by: By, admin_id: Uuid, role_key: string, s: ScopeIn, reason: Reason, request_id: Uuid): Promise<{ ok: true } | Fail> {
  const v = storedScope(role_key, s);
  const miss = await repo.missingScopeRef(tx, v);
  if (miss) return { ok: false, code: `unknown_${miss}` };
  const old = (await tx.query(`select scope_all, scope_region_refs, scope_branch_refs, scope_post_refs from admin where admin_id = $1`, [admin_id])).rows[0];
  await tx.query(`update admin set scope_all = $2, scope_region_refs = $3::uuid[], scope_branch_refs = $4::uuid[], scope_post_refs = $5::uuid[] where admin_id = $1`,
    [admin_id, v.scope_all, v.region_refs, v.branch_refs, v.post_refs]);
  await appendAudit(tx, {
    entity_type: placeOf(AD.active), entity_id: admin_id, actor_id: by.actor_id, actor_role: by.actor_role, via: by.via, at: by.at,
    reason_code: reason.code, reason_text: reason.text, request_id,
    changed_fields: { scope: { old: old ?? null, new: { scope_all: v.scope_all, scope_region_refs: v.region_refs, scope_branch_refs: v.branch_refs, scope_post_refs: v.post_refs } } },
  });
  return { ok: true };
}

/** K04. A one-time set-password link: supersede the live web sign-in row, store only the token's hash with its expiry (owner default
 *  web_sign_in_link_ttl_min), and return the token once. Delivery (copy, mail) is the screen's; no message vendor is in slice 1. */
async function issueLink(tx: Tx, by: By, staff_ref: Uuid, reset: { by: Uuid; reason: string } | null, request_id: Uuid): Promise<LinkResult> {
  const ttl = await repo.settingInt(tx, 'web_sign_in_link_ttl_min', by.at);
  if (ttl === null || ttl <= 0) return { ok: false, code: 'setting_missing' };
  const live = await repo.liveWebCredential(tx, staff_ref, by.at);
  const reason: Reason = reset ? other(reset.reason) : other('web sign-in link issued');
  if (live) {
    const m = await repo.moveState(tx, by, 'credential', CREDENTIAL_MOVES, live.credential_id, CS.superseded, reason, request_id);
    if (!m.ok) return m;
  }
  const token = newLinkToken();
  const credential_id = randomUUID();
  const expires_at = new Date(Date.parse(by.at) + ttl * 60_000).toISOString();
  await tx.query(
    `insert into credential (credential_id, staff_ref, kind, secret_hash, set_at, failed_attempts, expires_at, reset_by, reset_reason, supersedes_ref, created_at, created_by, state)
     values ($1, $2, $3, $4, $5, 0, $6, $7, $8, $9, $5, $10, $11)`,
    [credential_id, staff_ref, CREDENTIAL_KIND.web_sign_in, tokenHash(token), by.at, expires_at, reset?.by ?? null, reset?.reason ?? null,
     live?.credential_id ?? null, by.actor_id, CS.issued]);
  await repo.auditBorn(tx, by, credential_id, CS.issued, reason, request_id);
  await tx.query(`update admin set credential_ref = $2 where staff_ref = $1 and state = any($3::int[])`, [staff_ref, credential_id, [AD.invited, AD.active, AD.suspended]]);
  return { ok: true, credential_id, link_token: token, expires_at };
}

/** K04, K05. The admins-and-roles screen (owner or ops head): make the admin row (6601 invited), grant its role, set its scope,
 *  and issue the first set-password link. The sign-in screen only consumes the link (consumeSignInLink). */
export async function createAdmin(tx: Tx, by: By, i: AdminIn): Promise<AdminResult> {
  const email = normEmail(i.login_email);
  if (email === null) return { ok: false, code: 'bad_email' };
  if (i.display_name.trim() === '') return { ok: false, code: 'display_name_required' };
  const role = await roleOf(tx, i.role_ref);
  if (!role) return { ok: false, code: 'role_not_found' };
  const may = mayGiveAdminRole(by.actor_role, role.role_key);
  if (!may.ok) return may;
  const staff = await repo.getStaff(tx, i.staff_ref);
  if (!staff) return { ok: false, code: 'staff_not_found' };
  if (staff.state === ST.exited || staff.state === ST.purged) return { ok: false, code: 'staff_not_active' };
  // The role the person holds now counts too: an ops head may not re-role an owner or another ops head by making them a supervisor admin.
  const now = await repo.staffRole(tx, i.staff_ref, by.at);
  if (now && isWebRole(now.role_key)) { const m = mayGiveAdminRole(by.actor_role, now.role_key); if (!m.ok) return m; }
  if (await repo.liveAdminOf(tx, i.staff_ref)) return { ok: false, code: 'admin_exists' };
  if (await repo.adminByEmail(tx, email)) return { ok: false, code: 'email_taken' };
  const g = await grantRole(tx, by, { staff_ref: i.staff_ref, role_ref: i.role_ref, valid_from: null, valid_to: null, reason_text: 'web console access', request_id: i.request_id });
  if (!g.ok) return g;
  const admin_id = randomUUID();
  await tx.query(
    `insert into admin (admin_id, staff_ref, login_email, display_name, role_ref, scope_all, scope_region_refs, scope_branch_refs, scope_post_refs, created_at, created_by, state)
     values ($1, $2, $3, $4, $5, false, '{}', '{}', '{}', $6, $7, $8)`,
    [admin_id, i.staff_ref, email, i.display_name.trim(), i.role_ref, by.at, by.actor_id, AD.invited]);
  const reason = other('admin created');
  await repo.auditBorn(tx, by, admin_id, AD.invited, reason, i.request_id);
  const sc = await writeScope(tx, by, admin_id, role.role_key, i.scope, reason, i.request_id);
  if (!sc.ok) return sc;
  const link = await issueLink(tx, by, i.staff_ref, null, i.request_id);
  if (isFail(link)) return link;
  return { ok: true, admin_id, link_token: link.link_token, expires_at: link.expires_at };
}

/** The live admin row the caller may act on: an ops head acts on supervisor rows only (mayGiveAdminRole). */
async function targetAdmin(tx: Tx, by: By, admin_id: Uuid) {
  const a = await repo.adminById(tx, admin_id);
  if (!a || a.state === AD.removed) return { ok: false as const, code: 'not_found' };
  const may = mayGiveAdminRole(by.actor_role, a.role_key);
  if (!may.ok) return may;
  return { ok: true as const, a };
}

/** K05. Change the role of an admin row (and with it the staff member's live role) and its scope, in one call, so a demoted owner never keeps scope all. */
export async function setAdminRole(tx: Tx, by: By, admin_id: Uuid, role_ref: Uuid, scope: ScopeIn, reason_text: string, request_id: Uuid): Promise<{ ok: true } | Fail> {
  if (reason_text.trim() === '') return { ok: false, code: 'reason_required' };
  const t = await targetAdmin(tx, by, admin_id);
  if (!t.ok) return t;
  const role = await roleOf(tx, role_ref);
  if (!role) return { ok: false, code: 'role_not_found' };
  const may = mayGiveAdminRole(by.actor_role, role.role_key);
  if (!may.ok) return may;
  if (role_ref !== t.a.role_ref) {
    const g = await grantRole(tx, by, { staff_ref: t.a.staff_ref, role_ref, valid_from: null, valid_to: null, reason_text, request_id });
    if (!g.ok) return g;
  }
  return writeScope(tx, by, admin_id, role.role_key, scope, other(reason_text), request_id);
}

/** K03, K05. Set the scope of an admin row: all, or regions, branches and posts. */
export async function setAdminScope(tx: Tx, by: By, admin_id: Uuid, scope: ScopeIn, reason_text: string, request_id: Uuid): Promise<{ ok: true } | Fail> {
  if (reason_text.trim() === '') return { ok: false, code: 'reason_required' };
  const t = await targetAdmin(tx, by, admin_id);
  if (!t.ok) return t;
  return writeScope(tx, by, admin_id, t.a.role_key, scope, other(reason_text), request_id);
}

/** K05. End an admin row (6604): its web sign-in is revoked and its scope stops loading. The staff member's role is not ended here (E32 does that).
 *  FLOWS I2: the last owner's row cannot be ended. */
export async function endAdmin(tx: Tx, by: By, admin_id: Uuid, reason_text: string, request_id: Uuid): Promise<{ ok: true } | Fail> {
  if (reason_text.trim() === '') return { ok: false, code: 'reason_required' };
  const t = await targetAdmin(tx, by, admin_id);
  if (!t.ok) return t;
  if (t.a.role_key === 'owner' && (await repo.activeOwners(tx)) <= 1) return { ok: false, code: 'last_owner' };
  const reason = other(reason_text);
  const live = await repo.liveWebCredential(tx, t.a.staff_ref, by.at);
  if (live) {
    const m = await repo.moveState(tx, by, 'credential', CREDENTIAL_MOVES, live.credential_id, CS.revoked, reason, request_id);
    if (!m.ok) return m;
  }
  await revokeSessions(tx, by, t.a.staff_ref, reason, request_id); // the web console is gone, and so is every signed-in session
  return repo.moveState(tx, by, 'admin', ADMIN_MOVES, admin_id, AD.removed, reason, request_id);
}

/** Flow I8. Reset a web sign-in: a new one-time link supersedes the live row (the old password stops at once) and every live session
 *  of the person is revoked. A reason is required. */
export async function resetWebSignIn(tx: Tx, by: By, admin_id: Uuid, reason_text: string, request_id: Uuid): Promise<LinkResult> {
  if (reason_text.trim() === '') return { ok: false, code: 'reason_required' };
  const t = await targetAdmin(tx, by, admin_id);
  if (!t.ok) return t;
  const link = await issueLink(tx, by, t.a.staff_ref, { by: by.actor_id, reason: reason_text }, request_id);
  if (link.ok) await revokeSessions(tx, by, t.a.staff_ref, other(reason_text), request_id);
  return link;
}

/** Flow I8. Unlock a locked web sign-in (4003 -> 4002) and zero its failure count. A reason is required. */
export async function unlockWebSignIn(tx: Tx, by: By, admin_id: Uuid, reason_text: string, request_id: Uuid): Promise<{ ok: true } | Fail> {
  if (reason_text.trim() === '') return { ok: false, code: 'reason_required' };
  const t = await targetAdmin(tx, by, admin_id);
  if (!t.ok) return t;
  const live = await repo.liveWebCredential(tx, t.a.staff_ref, by.at);
  if (!live || live.state !== CS.locked) return { ok: false, code: 'not_locked' };
  await tx.query(`update credential set failed_attempts = 0, reset_by = $2, reset_reason = $3 where credential_id = $1`, [live.credential_id, by.actor_id, reason_text]);
  return repo.moveState(tx, by, 'credential', CREDENTIAL_MOVES, live.credential_id, CS.active, other(reason_text), request_id);
}

/** K04, sign-in screen. Consume a one-time link: set the first (or a reset) password. The link row is superseded by the password row,
 *  so the link works once. The admin row moves invited -> active. The person is the actor of their own audit rows. */
export async function consumeSignInLink(tx: Tx, token: string, password: string, at: Instant, request_id: Uuid | null): Promise<{ ok: true; staff_ref: Uuid } | Fail> {
  const row = (await tx.query<{ credential_id: Uuid; staff_ref: Uuid; expired: boolean }>(
    `select credential_id, staff_ref, expires_at <= $4 as expired from credential where secret_hash = $1 and kind = $2 and state = $3 for update`,
    [tokenHash(token), CREDENTIAL_KIND.web_sign_in, CS.issued, at])).rows[0];
  if (!row) return { ok: false, code: 'link_invalid' };
  if (row.expired) return { ok: false, code: 'link_expired' };
  const min = await repo.settingInt(tx, 'web_password_min_length', at);
  if (min === null) return { ok: false, code: 'setting_missing' };
  if (password.length < min) return { ok: false, code: 'password_too_short' };
  const admin = await repo.liveAdminOf(tx, row.staff_ref);
  if (!admin || admin.state === AD.suspended) return { ok: false, code: 'link_invalid' };
  const self: By = { actor_id: row.staff_ref, actor_role: auditRoleOf(admin.role_key), via: 'web-sign-in', at };
  const reason = other('password set from one-time link');
  const m = await repo.moveState(tx, self, 'credential', CREDENTIAL_MOVES, row.credential_id, CS.superseded, reason, request_id);
  if (!m.ok) return m;
  const credential_id = randomUUID();
  await tx.query(
    `insert into credential (credential_id, staff_ref, kind, secret_hash, set_at, failed_attempts, supersedes_ref, created_at, created_by, state)
     values ($1, $2, $3, $4, $5, 0, $6, $5, $2, $7)`,
    [credential_id, row.staff_ref, CREDENTIAL_KIND.web_sign_in, await hashPassword(password), at, row.credential_id, CS.active]);
  await repo.auditBorn(tx, self, credential_id, CS.active, reason, request_id);
  await tx.query(`update admin set credential_ref = $2 where admin_id = $1`, [admin.admin_id, credential_id]);
  if (admin.state === AD.invited) {
    const a = await repo.moveState(tx, self, 'admin', ADMIN_MOVES, admin.admin_id, AD.active, reason, request_id);
    if (!a.ok) return a;
  }
  return { ok: true, staff_ref: row.staff_ref };
}

let decoyHash: Promise<string> | null = null; // verified against for an unknown email, so every refusal path costs one scrypt
/** One scrypt against a throwaway hash, so a refusal takes as long as a real check and timing says nothing. */
const decoy = async (secret: string): Promise<void> => { await verifyPassword(secret, await (decoyHash ??= hashPassword(randomUUID()))); };

export type SignedIn = { ok: true; staff_ref: Uuid; session_token: string; expires_at: Instant };
/** E31 web sign-in. Unknown email, wrong password, an invited, ended or LOCKED row: the same 'bad_credentials', each after one scrypt,
 *  so the answer never says whether the account exists. After web_sign_in_max_failures wrong passwords in a row (owner default 5) the
 *  row locks (4003) until an owner or ops head unlocks or resets it (flow I8). The caller COMMITS on a refusal too, so the count is kept.
 *  A good password with a usable role mints a web session (session.ts) and returns its token once. */
export async function signInWeb(tx: Tx, login_email: string, password: string, at: Instant): Promise<SignedIn | Fail> {
  const email = normEmail(login_email);
  const admin = email === null ? null : await repo.adminByEmail(tx, email);
  const cred = admin && admin.state === AD.active ? await repo.liveWebCredential(tx, admin.staff_ref, at) : null;
  if (!admin || !cred || cred.state === CS.issued || cred.state === CS.locked) {
    await decoy(password);
    return { ok: false, code: 'bad_credentials' };
  }
  if (await verifyPassword(password, cred.secret_hash)) {
    if ((await repo.loadActor(tx, admin.staff_ref, at)) === null) return { ok: false, code: 'not_active' }; // FLOWS I3: no usable role now
    await tx.query(`update credential set failed_attempts = 0, last_used_at = $2 where credential_id = $1`, [cred.credential_id, at]);
    await tx.query(`update admin set last_login_at = $2 where admin_id = $1`, [admin.admin_id, at]);
    const s = await mintSession(tx, { actor_id: admin.staff_ref, actor_role: apiRoleOf(admin.role_key), via: 'E31', at }, { device_ref: null, credential_ref: cred.credential_id });
    return s.ok ? { ok: true, staff_ref: admin.staff_ref, session_token: s.session_token, expires_at: s.expires_at } : s;
  }
  const max = await repo.settingInt(tx, 'web_sign_in_max_failures', at);
  const n = cred.failed_attempts + 1;
  await tx.query(`update credential set failed_attempts = $2 where credential_id = $1`, [cred.credential_id, n]);
  if (max !== null && n >= max) {
    const self: By = { actor_id: admin.staff_ref, actor_role: 'system', via: 'web-sign-in', at };
    await repo.moveState(tx, self, 'credential', CREDENTIAL_MOVES, cred.credential_id, CS.locked, { code: AUDIT_REASON.system_rule, text: null }, null);
  }
  return { ok: false, code: 'bad_credentials' };
}

// ---- the phone: activation code, E01 activate, PIN unlock, E33 device reset (flows A6, G7) ----
/** kind: 'first_issue' = the person never activated a PIN (the first code of an enrolment, or a re-issued unused one); 'reset' = a forgotten or locked PIN, or a replaced phone. */
export type ActivationResult = { ok: true; staff_ref: Uuid; credential_id: Uuid; activation_code: string; expires_at: Instant; kind: 'first_issue' | 'reset' } | Fail;

/** E34 (first invite, or a forgotten or locked PIN; flows A6, G7). Supersedes the live PIN row, revokes every live session of the
 *  person, stores only the hash of a new one-time activation code with its expiry (owner default phone_activation_ttl_min 1440) and
 *  returns the code once, to the issuer, who hands it to the worker. No message vendor is in slice 1. */
export async function issuePhoneActivation(tx: Tx, by: By, staff_ref: Uuid, reason_text: string, request_id: Uuid): Promise<ActivationResult> {
  if (reason_text.trim() === '') return { ok: false, code: 'reason_required' };
  const staff = await repo.getStaff(tx, staff_ref);
  if (!staff) return { ok: false, code: 'not_found' };
  if (!PHONE_STAFF.includes(staff.state)) return { ok: false, code: 'staff_not_approved' }; // flow A6: no activation of an unapproved record
  const ttl = await repo.settingInt(tx, 'phone_activation_ttl_min', by.at);
  if (ttl === null || ttl <= 0) return { ok: false, code: 'setting_missing' };
  const reason = other(reason_text);
  const live = await repo.liveCredential(tx, staff_ref, CREDENTIAL_KIND.pin, by.at);
  if (live) {
    const m = await repo.moveState(tx, by, 'credential', CREDENTIAL_MOVES, live.credential_id, CS.superseded, reason, request_id);
    if (!m.ok) return m;
  }
  const first = (await tx.query('select 1 from credential where staff_ref = $1 and kind = $2 and expires_at is null limit 1', [staff_ref, CREDENTIAL_KIND.pin])).rows.length === 0;   // an activated PIN has no expiry; a code does
  await revokeSessions(tx, by, staff_ref, reason, request_id, by.actor_id === staff_ref);   // everything is ended for another person's reset; for the issuer's own row only the phone's sessions (the web screen showing the code stays)
  const code = newLinkToken();
  const credential_id = randomUUID();
  const expires_at = new Date(Date.parse(by.at) + ttl * 60_000).toISOString();
  await tx.query(
    `insert into credential (credential_id, staff_ref, kind, secret_hash, set_at, failed_attempts, expires_at, reset_by, reset_reason, supersedes_ref, created_at, created_by, state)
     values ($1, $2, $3, $4, $5, 0, $6, $7, $8, $9, $5, $7, $10)`,
    [credential_id, staff_ref, CREDENTIAL_KIND.pin, tokenHash(code), by.at, expires_at, by.actor_id, reason_text, live?.credential_id ?? null, CS.issued]);
  await repo.auditBorn(tx, by, credential_id, CS.issued, reason, request_id);
  return { ok: true, staff_ref, credential_id, activation_code: code, expires_at, kind: first ? 'first_issue' : 'reset' };
}

/** E33 (flow G7): unbind a lost phone (to 4104) and issue a new activation code the same way as E34. A reason is required. */
export async function resetDevice(tx: Tx, by: By, device_ref: Uuid, reason_text: string, request_id: Uuid): Promise<ActivationResult> {
  if (reason_text.trim() === '') return { ok: false, code: 'reason_required' };
  const d = (await tx.query<{ staff_ref: Uuid; state: number }>('select staff_ref, state from device where device_id = $1 for update', [device_ref])).rows[0];
  if (!d) return { ok: false, code: 'not_found' };
  if (!LIVE_DEVICE.includes(d.state)) return { ok: false, code: 'not_bound' };
  const m = await repo.moveState(tx, by, 'device', DEVICE_MOVES, device_ref, DV.retired, other(reason_text), request_id);
  if (!m.ok) return m;
  return issuePhoneActivation(tx, by, d.staff_ref, reason_text, request_id);
}

export interface ActivateIn {
  activation_code: string; phone: string; pin_verifier: string;
  device: { device_id: Uuid; platform: number; model: string | null; app_version: string; language: string | null };
  attestation_token: string | null; // lld 8.1. Not checked here: C04 device.attest has no vendor yet (D3). integrity stays null.
}
export type Activated = { ok: true; staff_ref: Uuid; device_ref: Uuid; device_key: string; session_token: string; expires_at: Instant };

/** E01 (flow A6), no session. The one-time code and the invited phone number together prove the person; a wrong code, a used or
 *  expired code and a wrong number all answer 'link_invalid' or 'link_expired', never which part was wrong. Binds the phone (one bound
 *  phone per person; the same phone after E33 or E34 binds again), stores only the scrypt hash of pin_verifier and the sha256 of a new
 *  device key, supersedes the code, and mints a phone session. The device key and the session token go back once. */
export async function activatePhone(tx: Tx, i: ActivateIn, at: Instant): Promise<Activated | Fail> {
  if (!pinVerifierOk(i.pin_verifier)) return { ok: false, code: 'bad_pin_verifier' };
  const row = (await tx.query<{ credential_id: Uuid; staff_ref: Uuid; expired: boolean }>(
    `select credential_id, staff_ref, coalesce(expires_at <= $4, true) as expired from credential
      where secret_hash = $1 and kind = $2 and state = $3 for update`,
    [tokenHash(i.activation_code), CREDENTIAL_KIND.pin, CS.issued, at])).rows[0];
  const staff = row ? await repo.getStaff(tx, row.staff_ref) : null;
  if (!row || !staff || staff.phone !== i.phone) return { ok: false, code: 'link_invalid' };
  if (row.expired) return { ok: false, code: 'link_expired' };
  if (!PHONE_STAFF.includes(staff.state)) return { ok: false, code: 'staff_not_approved' };
  const actor = await repo.loadActor(tx, row.staff_ref, at);
  if (!actor) return { ok: false, code: 'not_active' }; // no role in force: the session would be refused at once
  const dev = (await tx.query<{ staff_ref: Uuid; state: number }>('select staff_ref, state from device where device_id = $1 for update', [i.device.device_id])).rows[0];
  if (dev && dev.staff_ref !== row.staff_ref) return { ok: false, code: 'device_taken' }; // the phone must mint a new device id
  const other_bound = await tx.query('select 1 from device where staff_ref = $1 and device_id <> $2 and state = any($3::int[])', [row.staff_ref, i.device.device_id, LIVE_DEVICE]);
  if (other_bound.rows.length > 0) return { ok: false, code: 'device_bound' }; // flow A6: a second phone needs E33 first
  const self: By = { actor_id: row.staff_ref, actor_role: apiRoleOf(actor.role_key), via: 'E01', at };
  const reason = other('phone activated with a one-time code');
  const key = newLinkToken();
  if (!dev) {
    await tx.query(
      `insert into device (device_id, staff_ref, platform, model, app_version, language, key_hash, created_at, created_by, state)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $2, $9)`,
      [i.device.device_id, row.staff_ref, i.device.platform, i.device.model, i.device.app_version, i.device.language, tokenHash(key), at, DV.registered]);
    await repo.auditBorn(tx, self, i.device.device_id, DV.registered, reason);
  } else {
    if (!LIVE_DEVICE.includes(dev.state)) {
      const m = await repo.moveState(tx, self, 'device', DEVICE_MOVES, i.device.device_id, DV.registered, reason);
      if (!m.ok) return m;
    }
    await tx.query('update device set platform = $2, model = $3, app_version = $4, language = $5, key_hash = $6 where device_id = $1',
      [i.device.device_id, i.device.platform, i.device.model, i.device.app_version, i.device.language, tokenHash(key)]);
  }
  const m = await repo.moveState(tx, self, 'credential', CREDENTIAL_MOVES, row.credential_id, CS.superseded, reason);
  if (!m.ok) return m;
  const credential_id = randomUUID();
  await tx.query(
    `insert into credential (credential_id, staff_ref, kind, secret_hash, set_at, failed_attempts, supersedes_ref, created_at, created_by, state)
     values ($1, $2, $3, $4, $5, 0, $6, $5, $2, $7)`,
    [credential_id, row.staff_ref, CREDENTIAL_KIND.pin, await hashPassword(i.pin_verifier), at, row.credential_id, CS.active]);
  await repo.auditBorn(tx, self, credential_id, CS.active, reason);
  const s = await mintSession(tx, self, { device_ref: i.device.device_id, credential_ref: credential_id });
  if (!s.ok) return s;
  return { ok: true, staff_ref: row.staff_ref, device_ref: i.device.device_id, device_key: key, session_token: s.session_token, expires_at: s.expires_at };
}

/** PIN unlock (E51), no session: a new phone session once the old one has expired (phone_session_days). The bound device id, its
 *  device key and pin_verifier together prove the person. An unknown device, a wrong key and a wrong verifier all answer
 *  'bad_credentials' after one scrypt. pin_max_failures wrong verifiers in a row (owner default 5) lock the PIN row (4003) until E34
 *  issues a new code. The caller COMMITS on a refusal, so the count is kept. A locked row answers 'locked': the caller already proved
 *  the device key, so this says nothing to someone without the phone. */
export async function unlockPhone(tx: Tx, i: { device_ref: Uuid; device_key: string; pin_verifier: string }, at: Instant): Promise<SignedIn | Fail> {
  const d = (await tx.query<{ staff_ref: Uuid; state: number; key_hash: string | null }>(
    'select staff_ref, state, key_hash from device where device_id = $1', [i.device_ref])).rows[0];
  const cred = d && LIVE_DEVICE.includes(d.state) && d.key_hash === tokenHash(i.device_key)
    ? await repo.liveCredential(tx, d.staff_ref, CREDENTIAL_KIND.pin, at) : null;
  if (!d || !cred || cred.state === CS.issued) { await decoy(i.pin_verifier); return { ok: false, code: 'bad_credentials' }; }
  if (cred.state === CS.locked) { await decoy(i.pin_verifier); return { ok: false, code: 'locked' }; }
  if (await verifyPassword(i.pin_verifier, cred.secret_hash)) {
    const actor = await repo.loadActor(tx, d.staff_ref, at);
    if (!actor) return { ok: false, code: 'not_active' };
    await tx.query('update credential set failed_attempts = 0, last_used_at = $2 where credential_id = $1', [cred.credential_id, at]);
    const s = await mintSession(tx, { actor_id: d.staff_ref, actor_role: apiRoleOf(actor.role_key), via: 'E51', at }, { device_ref: i.device_ref, credential_ref: cred.credential_id });
    return s.ok ? { ok: true, staff_ref: d.staff_ref, session_token: s.session_token, expires_at: s.expires_at } : s;
  }
  const max = await repo.settingInt(tx, 'pin_max_failures', at);
  const n = cred.failed_attempts + 1;
  await tx.query('update credential set failed_attempts = $2 where credential_id = $1', [cred.credential_id, n]);
  if (max !== null && n >= max) {
    await repo.moveState(tx, { actor_id: d.staff_ref, actor_role: 'system', via: 'E51', at }, 'credential', CREDENTIAL_MOVES, cred.credential_id, CS.locked, { code: AUDIT_REASON.system_rule, text: null }, null);
  }
  return { ok: false, code: 'bad_credentials' };
}

/** The port other modules receive (rule 9 item 2). */
export const identityPort: IdentityPort = {
  createStaff, moveStaff, setOnboardingProgress, grantRole, captureConsent, consentGranted,
  getStaff: repo.getStaff,
  getRole: async (tx, role_ref) => { const r = await repo.getRole(tx, role_ref); return r && { role_ref: r.role_ref, role_key: r.role_key, role_type: r.role_type, face_required: r.face_required }; },
  staffRole: repo.staffRole,
  deviceState: repo.deviceState,
};

// ---- staff record edits (ADM-03 "Edit employment details", "Suspend, long leave or reinstate", "Set exit date and reason") ----
export interface EmploymentIn {
  employee_code?: string; email?: string | null; reporting_supervisor_ref?: Uuid | null; home_region_ref?: Uuid | null; home_branch_ref?: Uuid | null;
  join_date?: string | null; payroll_ref?: string | null;
}
const EMPLOYMENT_COLS = ['employee_code', 'email', 'reporting_supervisor_ref', 'home_region_ref', 'home_branch_ref', 'join_date', 'payroll_ref'] as const;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Employment fields of the staff record, with a reason. Name and phone have their own calls. The audit row says which personal fields changed, never their values (C01 audit CHECK). */
export async function updateEmployment(tx: Tx, by: By, staff_ref: Uuid, p: EmploymentIn, reason_text: string, request_id: Uuid): Promise<{ ok: true; changed: boolean } | Fail> {
  if (reason_text.trim() === '') return { ok: false, code: 'reason_required' };
  const cur = (await tx.query(`select employee_code, email, reporting_supervisor_ref, home_region_ref, home_branch_ref, join_date::text as join_date, payroll_ref, exit_date::text as exit_date, state from staff where staff_id = $1 for update`, [staff_ref])).rows[0];
  if (!cur) return { ok: false, code: 'not_found' };
  if (cur.state === ST.purged) return { ok: false, code: 'illegal_move' };
  const next: Record<string, unknown> = { ...Object.fromEntries(EMPLOYMENT_COLS.map((k) => [k, cur[k]])) };
  for (const k of EMPLOYMENT_COLS) if (p[k] !== undefined) next[k] = typeof p[k] === 'string' ? (p[k] as string).trim() || null : p[k];
  if (!next.employee_code) return { ok: false, code: 'employee_code_required' };
  if (next.join_date !== null && (!DATE_RE.test(String(next.join_date)) || Number.isNaN(Date.parse(String(next.join_date))))) return { ok: false, code: 'bad_date' };
  if (next.email !== null && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(next.email))) return { ok: false, code: 'bad_email' };
  if (next.reporting_supervisor_ref === staff_ref) return { ok: false, code: 'self_report' };
  if (next.exit_date === undefined && cur.exit_date && next.join_date && String(next.join_date) > cur.exit_date) return { ok: false, code: 'bad_date' };
  for (const [col, tbl, id, code] of [['reporting_supervisor_ref', 'staff', 'staff_id', 'unknown_supervisor'], ['home_region_ref', 'region', 'region_id', 'unknown_region'], ['home_branch_ref', 'branch', 'branch_id', 'unknown_branch']] as const)
    if (next[col] && next[col] !== cur[col] && (await tx.query(`select 1 from ${tbl} where ${id} = $1`, [next[col]])).rows.length === 0) return { ok: false, code };
  if (next.employee_code !== cur.employee_code &&
      (await tx.query(`select 1 from staff where employee_code = $1 and staff_id <> $2 and state <> $3`, [next.employee_code, staff_ref, ST.purged])).rows.length > 0) return { ok: false, code: 'employee_code_taken' };
  const fields = Object.fromEntries(EMPLOYMENT_COLS.filter((k) => JSON.stringify(cur[k] ?? null) !== JSON.stringify(next[k] ?? null)).map((k) => [k, { old: cur[k] ?? null, new: next[k] ?? null }]));
  if (Object.keys(fields).length === 0) return { ok: true, changed: false };
  await tx.query(`update staff set employee_code=$2, email=$3, reporting_supervisor_ref=$4, home_region_ref=$5, home_branch_ref=$6, join_date=$7::date, payroll_ref=$8 where staff_id=$1`,
    [staff_ref, next.employee_code, next.email, next.reporting_supervisor_ref, next.home_region_ref, next.home_branch_ref, next.join_date, next.payroll_ref]);
  await appendAudit(tx, { entity_type: placeOf(ST.active), entity_id: staff_ref, actor_id: by.actor_id, actor_role: by.actor_role, via: by.via, at: by.at,
    reason_code: AUDIT_REASON.other, reason_text, changed_fields: fields, request_id });
  return { ok: true, changed: true };
}

/** Suspend (1106), long leave (1105), reinstate (1104) and exit (1107, with the exit date and reason on the record). A reason is always required.
 *  shortcut: the "refused while overtime or leave is open" check of ADM-03 is not built; the overtime and leave tables are S3 and empty in S1. Add it with S3. */
export async function changeStaffState(tx: Tx, by: By, staff_ref: Uuid, to: number, reason_text: string, exit_date: string | null, request_id: Uuid): Promise<{ ok: true; from: number } | Fail> {
  if (reason_text.trim() === '') return { ok: false, code: 'reason_required' };
  if (![ST.active, ST.on_long_leave, ST.suspended, ST.exited].includes(to as never)) return { ok: false, code: 'bad_state' };
  if (to === ST.exited && (!exit_date || !DATE_RE.test(exit_date) || Number.isNaN(Date.parse(exit_date)))) return { ok: false, code: 'exit_date_required' };
  const cur = (await tx.query<{ state: number; join_date: string | null }>(`select state, join_date::text as join_date from staff where staff_id = $1`, [staff_ref])).rows[0];
  if (!cur) return { ok: false, code: 'not_found' };
  // Reinstate is for people who were paused. A person still in onboarding becomes active only through the deploy gate (C05).
  if (to === ST.active && ![ST.suspended, ST.on_long_leave].includes(cur.state as never)) return { ok: false, code: 'illegal_move' };
  if (to === ST.exited && exit_date && cur.join_date && exit_date < cur.join_date) return { ok: false, code: 'bad_date' };
  const m = await moveStaff(tx, by, staff_ref, to, other(reason_text));
  if (!m.ok) return m;
  if (to === ST.exited) await tx.query(`update staff set exit_date = $2::date, exit_reason = $3 where staff_id = $1`, [staff_ref, exit_date, reason_text]);
  void request_id;
  return m;
}
