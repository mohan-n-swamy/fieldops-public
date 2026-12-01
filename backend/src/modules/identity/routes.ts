// Framework-free handlers for lld E01, E02, E03, E31 to E34 and the slice-1 admin calls (K04, K05, K10, K19, K23, flows A6, G7, I8).
// C09 mounts them (handlers.ts, bind.ts bindIdentityRoutes) and gives the admin calls their ids E50 to E58.
// Auth middleware builds `actor` with loadActor; the Idempotency-Key header becomes `request_id`.
import { ADMIN_PERMISSION, STAFF_PERMISSION, authorize, auditRole, scopeKindFor, type AuthDecision } from './rules';
import { staffInScope, staffPlacement, supervisorFlagHistory } from './repo';
import {
  activatePhone, captureConsent, consumeSignInLink, correctPhone, createAdmin, endAdmin, liveNoticeFor, grantRole, issuePhoneActivation,
  resetDevice, resetWebSignIn, setAdminRole, setAdminScope, setPreferredLanguage, setSupervisorFlag, signInWeb, unlockPhone, unlockWebSignIn, type ActivateIn,
} from './service';
import { signOut } from './session';
import { NOTICE_LANGS } from './notice-text';
import type { Actor, AdminIn, By, Fail, Instant, ScopeIn, Tx, Uuid } from './types';

export interface Db { tx<T>(fn: (tx: Tx) => Promise<T>): Promise<T> }
export interface Deps { db: Db; now: () => Instant }
export interface Res { status: number; body: unknown }
const err = (status: number, code: string): Res => ({ status, body: { error: { code, message: code, details: {} } } });
const deny = (d: Extract<AuthDecision, { allow: false }>): Res => err(d.status, d.code);
const by = (a: Actor, via: string, at: Instant): By => ({ actor_id: a.staff_ref, actor_role: auditRole(a), via, at });

// E02 GET /v1/consent/notices?purpose=&language=  (any signed-in caller)
export async function getNotice(d: Deps, actor: Actor, q: { purpose: number; language: string }): Promise<Res> {
  const a = authorize(actor, 'E02');
  if (!a.allow) return deny(a);
  const n = await d.db.tx((tx) => liveNoticeFor(tx, q.purpose, q.language));   // D-LANG: no text in that language -> the English one, with fallback: true
  return n ? { status: 200, body: n } : err(404, 'no_live_notice');
}

// E03 POST /v1/consent  body: { staff_ref, purpose, notice_ref, decision 1|2|3, reason_text?, evidence_media_ref? }
export async function postConsent(d: Deps, actor: Actor, request_id: Uuid, b: { staff_ref: Uuid; purpose: number; notice_ref: Uuid | null; decision: number; reason_text?: string; evidence_media_ref?: Uuid; preferred_language?: string }): Promise<Res> {
  if (b.preferred_language !== undefined && !NOTICE_LANGS.includes(b.preferred_language as never)) return err(422, 'unknown_language');
  return d.db.tx(async (tx) => {
    const staff_in_scope = !actor.scope.all && scopeKindFor(actor.role_key) === 'listed' ? await staffInScope(tx, actor, b.staff_ref) : undefined;
    const a = authorize(actor, 'E03', { staff_ref: b.staff_ref, staff_in_scope });
    if (!a.allow) return deny(a);
    const assisted_by = b.staff_ref === actor.staff_ref ? null : actor.staff_ref; // who held the phone (Q6 open)
    const r = await captureConsent(tx, by(actor, 'ADM-01', d.now()), {
      staff_ref: b.staff_ref, purpose: b.purpose, notice_ref: b.notice_ref, decision: b.decision, assisted_by,
      reason_text: b.reason_text ?? null, evidence_media_ref: b.evidence_media_ref ?? null, request_id,
    });
    if (!r.ok) return err(['reason_required', 'bad_decision', 'bad_purpose'].includes(r.code) ? 422 : 409, r.code);
    if (b.preferred_language !== undefined) await setPreferredLanguage(tx, b.staff_ref, b.preferred_language);   // D-LANG: set on the consent screen (checked above)
    return { status: r.replay ? 200 : 201, body: r.consent };
  });
}

/** The 409 would_replace_field_role answer when giving `role_ref` (a web role) to `staff_ref` would end the field role they punch with; null when it would not. E32 and E53 both ask. */
async function replacedFieldRole(d: Deps, staff_ref: Uuid, role_ref: Uuid): Promise<Res | null> {
  const w = (await d.db.tx((tx) => tx.query<{ role_key: string; name: string }>(
    `select cur.role_key, cur.name from role_assignment ra join role cur on cur.role_id = ra.role_ref, role nw
      where ra.staff_ref = $1 and ra.state in (4401, 4402) and cur.role_type is not null and nw.role_id = $2 and nw.role_type is null and cur.role_id <> nw.role_id`, [staff_ref, role_ref]))).rows[0];
  return w ? { status: 409, body: { error: { code: 'would_replace_field_role', message: `${w.name} is this person's field role. A person holds one role at a time: giving this role ends it, and they can no longer check in.`, details: { current_role_key: w.role_key, current_role_name: w.name, send: 'confirm_replaces_field_role' } } } } : null;
}

// E32 POST /v1/staff/{staff_ref}/roles  body: { role_ref, valid_from?, valid_to?, reason_text }
export async function postStaffRole(d: Deps, actor: Actor, request_id: Uuid, staff_ref: Uuid, b: { role_ref: Uuid; valid_from?: Instant; valid_to?: Instant; reason_text: string; confirm_replaces_field_role?: boolean }): Promise<Res> {
  const a = authorize(actor, 'E32', { staff_ref });
  if (!a.allow) return deny(a);
  // A person holds one role at a time, so a web role replaces the field role they punch with. The dialog shows this warning first and sends confirm_replaces_field_role to go on.
  if (b.confirm_replaces_field_role !== true) { const w = await replacedFieldRole(d, staff_ref, b.role_ref); if (w) return w; }
  const r = await d.db.tx((tx) => grantRole(tx, by(actor, 'ADM-11', d.now()), { staff_ref, role_ref: b.role_ref, valid_from: b.valid_from ?? null, valid_to: b.valid_to ?? null, reason_text: b.reason_text, require_scope_row: true, request_id }));
  if (!r.ok) return err(r.code === 'reason_required' || r.code === 'bad_window' ? 422 : 409, r.code);
  return { status: r.replay ? 200 : 201, body: { role_assignment_id: r.role_assignment_id } };
}

// ---- slice-1 admin calls. 422 for bad input, 404 for a missing or out-of-reach row, 409 for a state conflict. ----
const INPUT = new Set(['reason_required', 'bad_email', 'bad_phone', 'display_name_required', 'password_too_short', 'unknown_region', 'unknown_branch', 'unknown_post', 'not_a_web_role', 'bad_pin_verifier']);
const fail = (f: Fail): Res => err(INPUT.has(f.code) ? 422 : f.code === 'not_found' ? 404 : f.code === 'role_not_allowed' ? 403 : f.code === 'setting_missing' ? 503 : 409, f.code);
const gate = (actor: Actor, key: string, staff_ref?: Uuid): Res | null => { const a = authorize(actor, key, staff_ref ? { staff_ref } : {}); return a.allow ? null : deny(a); };

// admins-and-roles screen (ADM-11): create an admin row and return the one-time link token once (K04, K05)
export async function postAdmin(d: Deps, actor: Actor, request_id: Uuid, b: Omit<AdminIn, 'request_id'> & { confirm_replaces_field_role?: boolean }): Promise<Res> {
  const g = gate(actor, ADMIN_PERMISSION); if (g) return g;
  if (b.confirm_replaces_field_role !== true) { const w = await replacedFieldRole(d, b.staff_ref, b.role_ref); if (w) return w; }   // E53 ends a field role just as E32 does: say so first
  const r = await d.db.tx((tx) => createAdmin(tx, by(actor, 'ADM-11', d.now()), { ...b, request_id }));
  return r.ok ? { status: 201, body: r } : fail(r);
}
export async function putAdminRole(d: Deps, actor: Actor, request_id: Uuid, admin_id: Uuid, b: { role_ref: Uuid; scope: ScopeIn; reason_text: string }): Promise<Res> {
  const g = gate(actor, ADMIN_PERMISSION); if (g) return g;
  const r = await d.db.tx((tx) => setAdminRole(tx, by(actor, 'ADM-11', d.now()), admin_id, b.role_ref, b.scope, b.reason_text, request_id));
  return r.ok ? { status: 200, body: {} } : fail(r);
}
export async function putAdminScope(d: Deps, actor: Actor, request_id: Uuid, admin_id: Uuid, b: { scope: ScopeIn; reason_text: string }): Promise<Res> {
  const g = gate(actor, ADMIN_PERMISSION); if (g) return g;
  const r = await d.db.tx((tx) => setAdminScope(tx, by(actor, 'ADM-11', d.now()), admin_id, b.scope, b.reason_text, request_id));
  return r.ok ? { status: 200, body: {} } : fail(r);
}
export async function postAdminEnd(d: Deps, actor: Actor, request_id: Uuid, admin_id: Uuid, b: { reason_text: string }): Promise<Res> {
  const g = gate(actor, ADMIN_PERMISSION); if (g) return g;
  const r = await d.db.tx((tx) => endAdmin(tx, by(actor, 'ADM-11', d.now()), admin_id, b.reason_text, request_id));
  return r.ok ? { status: 200, body: {} } : fail(r);
}
// staff record (S38), flow I8
export async function postWebSignInReset(d: Deps, actor: Actor, request_id: Uuid, admin_id: Uuid, b: { reason_text: string }): Promise<Res> {
  const g = gate(actor, ADMIN_PERMISSION); if (g) return g;
  const r = await d.db.tx((tx) => resetWebSignIn(tx, by(actor, 'S38', d.now()), admin_id, b.reason_text, request_id));
  return r.ok ? { status: 201, body: r } : fail(r);
}
export async function postWebSignInUnlock(d: Deps, actor: Actor, request_id: Uuid, admin_id: Uuid, b: { reason_text: string }): Promise<Res> {
  const g = gate(actor, ADMIN_PERMISSION); if (g) return g;
  const r = await d.db.tx((tx) => unlockWebSignIn(tx, by(actor, 'S38', d.now()), admin_id, b.reason_text, request_id));
  return r.ok ? { status: 200, body: {} } : fail(r);
}
// sign-in screen (ADM-15, S30): no actor. Set a password from a link (E50), then E31 sign in, which mints the web session.
export async function postSetPassword(d: Deps, request_id: Uuid | null, b: { link_token: string; password: string }): Promise<Res> {
  const r = await d.db.tx((tx) => consumeSignInLink(tx, b.link_token, b.password, d.now(), request_id));
  return r.ok ? { status: 200, body: r } : fail(r);
}
/** 401 bad_credentials for every refusal that could tell an account exists (unknown, wrong, invited, ended, locked); 403 only after
 *  a correct password with no usable role. The caller commits a refusal: the failure count is kept. */
const signInFail = (f: Fail): Res => err(f.code === 'not_active' ? 403 : f.code === 'setting_missing' ? 503 : f.code === 'locked' ? 423 : 401, f.code);
export async function postWebSignIn(d: Deps, b: { login_email: string; password: string }): Promise<Res> {
  const r = await d.db.tx((tx) => signInWeb(tx, b.login_email, b.password, d.now()));
  return r.ok ? { status: 200, body: { staff_ref: r.staff_ref, session_token: r.session_token, expires_at: r.expires_at } } : signInFail(r);
}
// field app, no session: E01 activate (flow A6) and PIN unlock (E51) mint a phone session; the caller commits an unlock refusal.
export async function postActivate(d: Deps, b: ActivateIn): Promise<Res> {
  const r = await d.db.tx((tx) => activatePhone(tx, b, d.now()));
  if (!r.ok) return r.code === 'link_invalid' || r.code === 'link_expired' ? err(401, r.code) : fail(r);
  return { status: 201, body: { staff_ref: r.staff_ref, device_ref: r.device_ref, device_key: r.device_key, session_token: r.session_token, expires_at: r.expires_at } };
}
export async function postPhoneUnlock(d: Deps, b: { device_ref: Uuid; device_key: string; pin_verifier: string }): Promise<Res> {
  const r = await d.db.tx((tx) => unlockPhone(tx, b, d.now()));
  return r.ok ? { status: 200, body: { staff_ref: r.staff_ref, session_token: r.session_token, expires_at: r.expires_at } } : signInFail(r);
}
// E52 sign-out: ends the session of the bearer token that made the call.
export async function postSignOut(d: Deps, authorization: string | undefined): Promise<Res> {
  const r = await d.db.tx((tx) => signOut(tx, authorization, d.now()));
  return r.ok ? { status: 200, body: {} } : err(401, 'unauthorized');
}
// S62 device and PIN management (flow G7), ops head and owner: E34 issues a phone activation code (first invite or PIN reset),
// E33 unbinds a lost phone and issues one. The code is returned once; C09 keeps it out of api_idempotency.
export async function postPinReset(d: Deps, actor: Actor, request_id: Uuid, staff_ref: Uuid, b: { reason_text: string }): Promise<Res> {
  const g = gate(actor, 'E34', staff_ref); if (g) return g;
  const r = await d.db.tx((tx) => issuePhoneActivation(tx, by(actor, 'S62', d.now()), staff_ref, b.reason_text, request_id));
  return r.ok ? { status: 201, body: r } : fail(r);
}
export async function postDeviceReset(d: Deps, actor: Actor, request_id: Uuid, device_ref: Uuid, b: { reason_text: string }): Promise<Res> {
  const g = gate(actor, 'E33'); if (g) return g;
  const r = await d.db.tx((tx) => resetDevice(tx, by(actor, 'S62', d.now()), device_ref, b.reason_text, request_id));
  return r.ok ? { status: 201, body: r } : fail(r);
}
// users screen (ADM-03): phone correction (K19); supervisors screen (ADM-04): the flag and its history (K23, N13); staff placement (K10)
export async function patchStaffPhone(d: Deps, actor: Actor, request_id: Uuid, staff_ref: Uuid, b: { phone: string; reason_text: string }): Promise<Res> {
  const g = gate(actor, STAFF_PERMISSION, staff_ref); if (g) return g;
  const r = await d.db.tx((tx) => correctPhone(tx, by(actor, 'ADM-03', d.now()), staff_ref, b.phone, b.reason_text, request_id));
  return r.ok ? { status: 200, body: r } : fail(r);
}
export async function putSupervisorFlag(d: Deps, actor: Actor, request_id: Uuid, staff_ref: Uuid, b: { is_supervisor: boolean; reason_text: string }): Promise<Res> {
  const g = gate(actor, STAFF_PERMISSION, staff_ref); if (g) return g;
  const r = await d.db.tx((tx) => setSupervisorFlag(tx, by(actor, 'ADM-04', d.now()), staff_ref, b.is_supervisor, b.reason_text, request_id));
  return r.ok ? { status: 200, body: r } : fail(r);
}
export async function getSupervisorFlagHistory(d: Deps, actor: Actor, staff_ref: Uuid): Promise<Res> {
  const g = gate(actor, STAFF_PERMISSION, staff_ref); if (g) return g;
  const h = await d.db.tx((tx) => supervisorFlagHistory(tx, staff_ref));
  return h ? { status: 200, body: h } : err(404, 'not_found');
}
// E35 staff read: an ops head or owner sees any staff member's placement; a listed caller only one in scope
export async function getStaffPlacement(d: Deps, actor: Actor, staff_ref: Uuid): Promise<Res> {
  return d.db.tx(async (tx) => {
    const staff_in_scope = !actor.scope.all && scopeKindFor(actor.role_key) === 'listed' ? await staffInScope(tx, actor, staff_ref) : undefined;
    const a = authorize(actor, 'E35', { staff_ref, staff_in_scope });
    if (!a.allow) return deny(a);
    const p = await staffPlacement(tx, staff_ref, d.now());
    return p ? { status: 200, body: p } : err(404, 'not_found');
  });
}
