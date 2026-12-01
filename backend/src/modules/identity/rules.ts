// Pure rules (A1). No database, no clock. Every code comes from shared/state-codes (rule 5, rule 9 item 7).
// The secret helpers at the end use node:crypto (random bytes, scrypt); they touch no database either.
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import {
  ADMIN_STATE as AD, CONSENT_DECISION, CONSENT_NOTICE_STATE as CN, CONSENT_PURPOSE, CONSENT_RECORD_STATE as CR,
  CREDENTIAL_STATE as CS, DEVICE_STATE as DV, ROLE_ASSIGNMENT_STATE as RA, ROLE_STATE as RO, SESSION_STATE as SS, STAFF_STATE as ST,
} from '../../shared/state-codes';
import type { Actor, ActorRole, CaptureIn, ConsentRow, GrantedConsentRef, NoticeRef, ScopeIn, ScopeKind, StaffIn, Target, Tx, Uuid } from './types';

// ---- legal state moves. ENTITY-MODEL gives states, not arrows; these are this component's reading (DECISIONS 1). ----
export type MoveTable = ReadonlyMap<number, readonly number[]>;
const T = (rows: Array<[number, number[]]>): MoveTable => new Map(rows);
export const canMove = (t: MoveTable, from: number, to: number): boolean => t.get(from)?.includes(to) ?? false;

export const STAFF_MOVES = T([
  [ST.enrolling, [ST.pending_review, ST.exited]],
  [ST.pending_review, [ST.enrolling, ST.approved_not_deployable, ST.exited]],
  [ST.approved_not_deployable, [ST.active, ST.exited]],
  [ST.active, [ST.on_long_leave, ST.suspended, ST.exited]],
  [ST.on_long_leave, [ST.active, ST.suspended, ST.exited]],
  [ST.suspended, [ST.active, ST.exited]],
  [ST.exited, [ST.purged]],
  [ST.purged, []],
]);
export const ROLE_MOVES = T([
  [RO.draft, [RO.active]], [RO.active, [RO.closed_to_new, RO.superseded]],
  [RO.closed_to_new, [RO.superseded, RO.archived]], [RO.superseded, [RO.archived]], [RO.archived, []],
]);
export const ROLE_ASSIGNMENT_MOVES = T([
  [RA.scheduled, [RA.active, RA.superseded]], [RA.active, [RA.superseded, RA.ended]], [RA.superseded, []], [RA.ended, []],
]);
// A decided row is born at 2302, 2303 or 2304 in one insert (C01 CHECK: state 2301 <=> decision is null). 2301 is never stored by the server.
export const CONSENT_MOVES = T([
  [CR.granted, [CR.superseded, CR.purged]], [CR.declined, [CR.superseded, CR.purged]],
  [CR.withdrawn, [CR.superseded, CR.purged]], [CR.superseded, [CR.purged]], [CR.purged, []],
]);
export const NOTICE_MOVES = T([
  [CN.draft, [CN.approved_live, CN.retired]], [CN.approved_live, [CN.superseded, CN.retired]], [CN.superseded, [CN.retired]], [CN.retired, []],
]);
// K05: invited until the first password is set, then active. Removed (6604) is final; the row stays as history.
export const ADMIN_MOVES = T([
  [AD.invited, [AD.active, AD.removed]], [AD.active, [AD.suspended, AD.removed]], [AD.suspended, [AD.active, AD.removed]], [AD.removed, []],
]);
// K04: issued (the one-time link) -> active (password set) -> locked (too many failures) -> active (unlock, flow I8).
// A reset or a new link supersedes the live row; ending the admin row revokes it.
export const CREDENTIAL_MOVES = T([
  [CS.issued, [CS.active, CS.superseded, CS.revoked]], [CS.active, [CS.locked, CS.superseded, CS.revoked]],
  [CS.locked, [CS.active, CS.superseded, CS.revoked]], [CS.superseded, []], [CS.revoked, []],
]);
// Sessions: live until signed out or revoked (a reset, an ended admin row, an ended staff row). Expiry is a date, not a move.
export const SESSION_MOVES = T([[SS.active, [SS.signed_out, SS.revoked]], [SS.signed_out, []], [SS.revoked, []]]);
// E33 unbinds a lost phone (retired). E01 on the same phone, for the same staff member, binds it again (registered).
export const DEVICE_MOVES = T([
  [DV.registered, [DV.retired]], [DV.trusted, [DV.retired]], [DV.flagged, [DV.retired]], [DV.retired, [DV.registered]], [DV.removed, []],
]);
/** A bound phone: registered, trusted or flagged (C01 device_bound_uq). C06 sends a flagged phone's punches to review. */
export const LIVE_DEVICE: readonly number[] = [DV.registered, DV.trusted, DV.flagged];
/** A staff member who may hold a phone: approved and later, not suspended or ended (flow A6 refuses an unapproved record). */
export const PHONE_STAFF: readonly number[] = [ST.approved_not_deployable, ST.active, ST.on_long_leave];

// ---- staff ----
export type StaffCheck = { ok: true } | { ok: false; code: 'employee_code_required' | 'legal_name_required' | 'display_name_required' | 'bad_phone' };
const PHONE_RE = /^\+?[0-9]{8,15}$/;
export const phoneOk = (p: string): boolean => PHONE_RE.test(p);
export function staffInputCheck(i: StaffIn): StaffCheck {
  if (i.employee_code.trim() === '') return { ok: false, code: 'employee_code_required' };
  if (i.legal_name.trim() === '') return { ok: false, code: 'legal_name_required' };
  if (i.display_name.trim() === '') return { ok: false, code: 'display_name_required' };
  if (!PHONE_RE.test(i.phone)) return { ok: false, code: 'bad_phone' };
  return { ok: true };
}
// ENTITY-MODEL section 3: a suspension and a purge need a reason.
export const staffMoveNeedsText = (to: number): boolean => to === ST.suspended || to === ST.purged;

// ---- permissions. A key is the lld 8.1 endpoint id it opens: 'E03' opens POST /v1/consent. ----
// One named key on top: day_close.reopen (rule 11 item 4) lets a holder reopen a closed day (E22, and E19 approve inside one).
// DEFAULT for Mohan to confirm: the key name. Who holds it is Q14 (lld 12 item 11): the owner role (see SEED_PERMISSIONS).
const KEY_RE = /^E(0[1-9]|[12][0-9]|3[0-7])$/;
export const REOPEN_PERMISSION = 'day_close.reopen';
// Named keys for the slice-1 admin calls (K04, K05, K19, K23, N13, I8). E38 and up belong to C09 and C12, so these are names, as day_close.reopen is.
// DEFAULT (owner confirms, K04): owner and ops head hold both.
export const ADMIN_PERMISSION = 'admin.manage'; // admin rows, their role and scope, web sign-in link, unlock and reset
export const STAFF_PERMISSION = 'staff.manage'; // phone correction, is_supervisor flag and its history
const NAMED_KEYS: ReadonlySet<string> = new Set([REOPEN_PERMISSION, ADMIN_PERMISSION, STAFF_PERMISSION]);
/** Every key a role may hold (ADM-11 role editor): E01 to E37 and the named keys. */
export const ALL_PERMISSION_KEYS: readonly string[] = [...Array.from({ length: 37 }, (_, i) => `E${String(i + 1).padStart(2, '0')}`), ...NAMED_KEYS];
export const isPermissionKey = (k: string): boolean => KEY_RE.test(k) || NAMED_KEYS.has(k);
const range = (a: number, b: number): string[] => Array.from({ length: b - a + 1 }, (_, i) => `E${String(a + i).padStart(2, '0')}`);
const SUP = ['E02', 'E03', 'E04', 'E09', 'E10', 'E11', 'E16', 'E17', 'E18', 'E19', 'E28', 'E30', 'E31'];
const OPS = [...SUP, 'E13', 'E14', 'E15', 'E20', 'E21', 'E23', 'E24', 'E25', 'E26', 'E27', 'E29', 'E33', 'E34', 'E35', ADMIN_PERMISSION, STAFF_PERMISSION];
// lld 8.3. Owner = ops head + E32 E36 E37; the device-token calls (E01, E05 to E08, E12) are not web calls.
export const SEED_PERMISSIONS = {
  field_worker: range(1, 12),
  supervisor: SUP,
  ops_head: OPS,
  owner: [...OPS, 'E32', 'E36', 'E37', REOPEN_PERMISSION],   // OWNER DEFAULT (Q14, OWNER-DEFAULTS.md): only the owner reopens a closed day; the owner can give the key to a role (E81)
} as const satisfies Record<string, readonly string[]>;
// day_close.reopen: lld 12 item 11 (Q14) left the holder open. Owner default: the owner holds it, nobody else; E81 gives it to another role.

const SELF_BAN: ReadonlySet<string> = new Set(['E14', 'E18', 'E19']); // lld 8: actor = target staff is refused

export const scopeKindFor = (role_key: string): ScopeKind =>
  role_key === 'owner' || role_key === 'ops_head' ? 'all' : role_key === 'supervisor' ? 'listed' : 'self';

// audit_entry.actor_role and the wire ApiRole are closed lists (lld 3.2); every custom field role is field_worker.
export const apiRoleOf = (role_key: string): 'owner' | 'ops_head' | 'supervisor' | 'field_worker' =>
  role_key === 'owner' || role_key === 'ops_head' || role_key === 'supervisor' ? role_key : 'field_worker';
export const auditRole = (a: Actor): 'owner' | 'ops_head' | 'supervisor' | 'field_worker' => apiRoleOf(a.role_key);

export type AuthDecision = { allow: true } | { allow: false; status: 403 | 404; code: 'permission_denied' | 'out_of_scope' | 'self_action' };

/** Pure. lld 8: out of scope is 404, not 403. A listed scope is checked on the most specific ref: post, then branch, then staff. */
export function authorize(a: Actor, key: string, t: Target = {}): AuthDecision {
  if (!a.permission_keys.has(key)) return { allow: false, status: 403, code: 'permission_denied' };
  const out = { allow: false, status: 404, code: 'out_of_scope' } as const;
  if (a.scope.all) {
    // all: every target is in scope
  } else if (scopeKindFor(a.role_key) === 'self') {
    if (t.staff_ref !== undefined && t.staff_ref !== a.staff_ref) return out;
    if (t.post_ref !== undefined || t.branch_ref !== undefined) return out;
  } else {
    if (t.post_ref !== undefined) { if (!a.scope.post_refs.includes(t.post_ref)) return out; }
    else if (t.branch_ref !== undefined) { if (!a.scope.branch_refs.includes(t.branch_ref)) return out; }
    else if (t.staff_ref !== undefined && t.staff_ref !== a.staff_ref && t.staff_in_scope !== true) return out;
  }
  if (SELF_BAN.has(key) && t.staff_ref !== undefined && t.staff_ref === a.staff_ref) return { allow: false, status: 403, code: 'self_action' };
  return { allow: true };
}

/** Rule 11 item 4: may this caller reopen a closed day? Holds day_close.reopen in its role's current version (loadActor).
 *  tx is in the signature so a later rule may read more without changing callers. */
export async function canReopen(_tx: Tx, a: Actor): Promise<boolean> {
  return a.permission_keys.has(REOPEN_PERMISSION);
}

// ---- roles ----
export interface RoleIn { role_key: string; name: string; role_type: 1 | 2 | null; permission_keys: string[]; face_required: boolean }
export type RoleCheck = { ok: true } | { ok: false; code: 'bad_role_key' | 'client_role_not_allowed' | 'bad_permission_key' | 'role_type_required' | 'face_required_fixed' };
// FLOWS I2: no client role. FLOWS A3: a role that can punch (E06) must say site_bound or mobile.
export function roleInputCheck(r: RoleIn): RoleCheck {
  if (!/^[a-z][a-z0-9_]{1,40}$/.test(r.role_key)) return { ok: false, code: 'bad_role_key' };
  if (r.role_key.includes('client')) return { ok: false, code: 'client_role_not_allowed' };
  if (r.permission_keys.length === 0 || !r.permission_keys.every(isPermissionKey)) return { ok: false, code: 'bad_permission_key' };
  if (r.permission_keys.includes('E06') && r.role_type === null) return { ok: false, code: 'role_type_required' };
  if (r.role_type !== null && !r.face_required) return { ok: false, code: 'face_required_fixed' };   // D-FACE: no field role is exempt from the face check
  return { ok: true };
}

// ---- consent ----
export type CaptureCheck =
  | { ok: true }
  | { ok: false; code: 'bad_purpose' | 'bad_decision' | 'notice_not_found' | 'notice_not_live' | 'purpose_mismatch' | 'reason_required' | 'nothing_to_withdraw' };
const PURPOSES: readonly number[] = Object.values(CONSENT_PURPOSE);
const DECISIONS: readonly number[] = Object.values(CONSENT_DECISION);

/** `current` is the staff member's live decided row for the purpose (2302, 2303 or 2304), or null. */
export function checkCapture(i: CaptureIn, notice: NoticeRef | null, current: ConsentRow | null): CaptureCheck {
  if (!PURPOSES.includes(i.purpose)) return { ok: false, code: 'bad_purpose' };
  if (!DECISIONS.includes(i.decision)) return { ok: false, code: 'bad_decision' };
  if (i.assisted_by !== null && (i.reason_text ?? '').trim() === '') return { ok: false, code: 'reason_required' };
  if (i.decision === CONSENT_DECISION.withdrawn) {
    return current !== null && current.state === CR.granted ? { ok: true } : { ok: false, code: 'nothing_to_withdraw' };
  }
  if (notice === null) return { ok: false, code: 'notice_not_found' };
  if (notice.purpose !== i.purpose) return { ok: false, code: 'purpose_mismatch' };
  if (notice.state !== CN.approved_live) return { ok: false, code: 'notice_not_live' };
  return { ok: true };
}
export const bornState = (decision: number): number =>
  decision === CONSENT_DECISION.granted ? CR.granted : decision === CONSENT_DECISION.declined ? CR.declined : CR.withdrawn;

export interface ConsentStatus { status: 'granted' | 'declined' | 'withdrawn' | 'none'; consent_ref: Uuid | null; reask_due: boolean }
export function consentStatus(current: ConsentRow | null, liveNoticeId: Uuid | null): ConsentStatus {
  if (current === null) return { status: 'none', consent_ref: null, reask_due: false };
  const status = current.state === CR.granted ? 'granted' : current.state === CR.declined ? 'declined' : current.state === CR.withdrawn ? 'withdrawn' : 'none';
  return { status, consent_ref: current.consent_id, reask_due: liveNoticeId !== null && current.notice_ref !== liveNoticeId };
}
export function toGrantedRef(s: ConsentStatus): GrantedConsentRef | null {
  return s.status === 'granted' && s.consent_ref !== null ? (s.consent_ref as GrantedConsentRef) : null;
}

// ---- notices ----
export interface NoticeDraftIn {
  purpose: number; language: string; body_text: string; data_items: string[];
  retention_statement: string; withdrawal_method: string; grievance_contact: string; counsel_reviewed: boolean;
  needs_native_review?: boolean;   // 0010: a machine-drafted translation nobody who reads the language has checked
  version?: number;                // 0010: set when a whole language set goes out at one version; omitted = the next version of this language
}
// FLOWS I1: the notice shows items, purpose, retention, withdrawal, grievance contact. All must be present.
export function noticeMissing(n: NoticeDraftIn): string[] {
  const miss: string[] = [];
  if (!PURPOSES.includes(n.purpose)) miss.push('purpose');
  if (n.language.trim() === '') miss.push('language');
  if (n.body_text.trim() === '') miss.push('body_text');
  if (n.data_items.length === 0 || n.data_items.some((x) => x.trim() === '')) miss.push('data_items');
  if (n.retention_statement.trim() === '') miss.push('retention_statement');
  if (n.withdrawal_method.trim() === '') miss.push('withdrawal_method');
  if (n.grievance_contact.trim() === '') miss.push('grievance_contact');
  return miss;
}
export type ApprovalCheck = { ok: true } | { ok: false; code: 'setting_unset' | 'counsel_review_required' | 'notice_incomplete'; missing?: string[] };
/** requireCounsel is the in-force value of setting key notice_live_requires_counsel. null (unset) refuses go-live. */
export function noticeApprovalCheck(n: NoticeDraftIn, requireCounsel: boolean | null): ApprovalCheck {
  if (requireCounsel === null) return { ok: false, code: 'setting_unset' };
  const missing = noticeMissing(n);
  if (missing.length > 0) return { ok: false, code: 'notice_incomplete', missing };
  if (requireCounsel && !n.counsel_reviewed) return { ok: false, code: 'counsel_review_required' };
  return { ok: true };
}

// ---- admin rows and web sign-in (K03, K04, K05) ----
/** A web console role: anything but a self-scoped field role. */
export const isWebRole = (role_key: string): boolean => scopeKindFor(role_key) !== 'self';

/** DEFAULT (owner confirms, K04): an owner (or the system at bootstrap) may give any web role; an ops head may give supervisor only.
 *  So an ops head cannot make an owner or another ops head, and E32 stays the owner's. */
export function mayGiveAdminRole(by_role: ActorRole, role_key: string): { ok: true } | { ok: false; code: 'not_a_web_role' | 'role_not_allowed' } {
  if (!isWebRole(role_key)) return { ok: false, code: 'not_a_web_role' };
  if (by_role === 'owner' || by_role === 'system') return { ok: true };
  if (by_role === 'ops_head' && role_key === 'supervisor') return { ok: true };
  return { ok: false, code: 'role_not_allowed' };
}

/** The columns an admin row stores for a scope. An owner or ops head always gets all (scopeKindFor); a supervisor gets what was given, ids de-duplicated. */
export function storedScope(role_key: string, s: ScopeIn): { scope_all: boolean; region_refs: Uuid[]; branch_refs: Uuid[]; post_refs: Uuid[] } {
  if (scopeKindFor(role_key) === 'all' || s.all) return { scope_all: true, region_refs: [], branch_refs: [], post_refs: [] };
  const u = (x: Uuid[]) => [...new Set(x)].sort();
  return { scope_all: false, region_refs: u(s.region_refs), branch_refs: u(s.branch_refs), post_refs: u(s.post_refs) };
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
export const normEmail = (e: string): string | null => { const x = e.trim().toLowerCase(); return EMAIL_RE.test(x) ? x : null; };

// ---- secrets. Only a hash is ever stored (credential.secret_hash). ----
const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;
/** A one-time secret (set-password link, phone activation code, session token, device key): 32 random bytes, base64url, 43 characters.
 *  Returned once to its owner; never stored. */
export const newLinkToken = (): string => randomBytes(32).toString('base64url');
/** The token of an `Authorization: Bearer <token>` header, or null for anything else (no database read for a malformed header). */
export function bearerToken(authorization: string | undefined): string | null {
  const m = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec((authorization ?? '').trim());
  return m ? m[1]! : null;
}
/** E01 pin_verifier: what the phone derives from the PIN (lld 8.1). The server stores only its scrypt hash and never sees the PIN. */
export const pinVerifierOk = (v: string): boolean => v.length >= 16 && v.length <= 512;
/** What the credential row stores for a link token. A token has 256 random bits, so a plain SHA-256 is enough to look it up. */
export const tokenHash = (token: string): string => 'sha256$' + createHash('sha256').update(token).digest('base64url');
/** scrypt with Node's defaults (N 16384, r 8, p 1), 16-byte salt, 64-byte key: 'scrypt$salt$key'. */
export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('base64url')}$${(await scrypt(pw, salt, 64)).toString('base64url')}`;
}
export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [kind, salt, key] = stored.split('$');
  if (kind !== 'scrypt' || !salt || !key) return false;
  const want = Buffer.from(key, 'base64url');
  const got = await scrypt(pw, Buffer.from(salt, 'base64url'), want.length);
  return timingSafeEqual(got, want);
}
