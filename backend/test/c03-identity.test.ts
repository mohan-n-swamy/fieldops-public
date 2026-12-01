import { describe, expect, it } from 'vitest';
import { ADMIN_STATE, CONSENT_NOTICE_STATE, CONSENT_RECORD_STATE, CREDENTIAL_STATE, ROLE_ASSIGNMENT_STATE, ROLE_STATE, STAFF_STATE, placeOf } from '../src/shared/state-codes';
import {
  ADMIN_MOVES, ADMIN_PERMISSION, CREDENTIAL_MOVES, STAFF_PERMISSION, authorize, canMove, canReopen, checkCapture, consentStatus, CONSENT_MOVES,
  hashPassword, isPermissionKey, mayGiveAdminRole, normEmail, REOPEN_PERMISSION, noticeApprovalCheck, noticeMissing, NOTICE_MOVES, roleInputCheck,
  ROLE_ASSIGNMENT_MOVES, ROLE_MOVES, scopeKindFor, SEED_PERMISSIONS, staffInputCheck, STAFF_MOVES, storedScope, toGrantedRef, tokenHash,
  verifyPassword, type NoticeDraftIn,
} from '../src/modules/identity/rules';
import type { Actor, CaptureIn, ConsentRow } from '../src/modules/identity/types';

const U = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const worker = (): Actor => ({ staff_ref: U(1), role_key: 'field_worker', permission_keys: new Set(SEED_PERMISSIONS.field_worker), scope: { all: false, branch_refs: [], post_refs: [] } });
const sup = (branches: string[], posts: string[]): Actor => ({ staff_ref: U(2), role_key: 'supervisor', permission_keys: new Set(SEED_PERMISSIONS.supervisor), scope: { all: false, branch_refs: branches, post_refs: posts } });
const ops = (): Actor => ({ staff_ref: U(3), role_key: 'ops_head', permission_keys: new Set(SEED_PERMISSIONS.ops_head), scope: { all: true } });

describe('move tables use only codes from shared/state-codes', () => {
  it('every from and to code belongs to its own place and exists in C01', () => {
    const sets: Array<[Map<number, readonly number[]> | ReadonlyMap<number, readonly number[]>, Record<string, number>]> = [
      [STAFF_MOVES, STAFF_STATE], [ROLE_MOVES, ROLE_STATE], [ROLE_ASSIGNMENT_MOVES, ROLE_ASSIGNMENT_STATE],
      [CONSENT_MOVES, CONSENT_RECORD_STATE], [NOTICE_MOVES, CONSENT_NOTICE_STATE], [ADMIN_MOVES, ADMIN_STATE], [CREDENTIAL_MOVES, CREDENTIAL_STATE],
    ];
    for (const [t, codes] of sets) {
      const known = new Set(Object.values(codes));
      for (const [from, tos] of t) for (const to of [from, ...tos]) expect(known.has(to)).toBe(true);
    }
  });
  it('the server never moves a consent row out of shown (2301 is never stored)', () => {
    expect(CONSENT_MOVES.has(CONSENT_RECORD_STATE.shown)).toBe(false);
    expect(canMove(CONSENT_MOVES, CONSENT_RECORD_STATE.declined, CONSENT_RECORD_STATE.granted)).toBe(false);
    expect(CONSENT_MOVES.get(CONSENT_RECORD_STATE.purged)).toEqual([]);
  });
  it('staff: the enrolment path C05 needs is legal, exit is final', () => {
    const S = STAFF_STATE;
    for (const [a, b] of [[S.enrolling, S.pending_review], [S.pending_review, S.enrolling], [S.pending_review, S.approved_not_deployable], [S.approved_not_deployable, S.active]])
      expect(canMove(STAFF_MOVES, a, b)).toBe(true);
    expect(canMove(STAFF_MOVES, S.exited, S.active)).toBe(false);
  });
  it('notice: superseded cannot go live again', () => {
    expect(canMove(NOTICE_MOVES, CONSENT_NOTICE_STATE.approved_live, CONSENT_NOTICE_STATE.superseded)).toBe(true);
    expect(canMove(NOTICE_MOVES, CONSENT_NOTICE_STATE.superseded, CONSENT_NOTICE_STATE.approved_live)).toBe(false);
    expect(placeOf(CONSENT_NOTICE_STATE.draft)).toBe(45);
  });
});

describe('authorize (lld 8, 8.3; rule 9 item 8: branch and post scope)', () => {
  it('worker cannot open the exception queue', () => expect(authorize(worker(), 'E16')).toEqual({ allow: false, status: 403, code: 'permission_denied' }));
  it('worker on another staff member, a branch or a post is 404', () => {
    expect(authorize(worker(), 'E03', { staff_ref: U(9) })).toMatchObject({ status: 404 });
    expect(authorize(worker(), 'E03', { staff_ref: U(1) })).toEqual({ allow: true });
    expect(authorize(worker(), 'E09', { post_ref: U(50) })).toMatchObject({ status: 404 });
  });
  it('supervisor: post and branch outside the lists are 404, inside are allowed', () => {
    const s = sup([U(40)], [U(50)]);
    expect(authorize(s, 'E16', { post_ref: U(51) })).toMatchObject({ status: 404, code: 'out_of_scope' });
    expect(authorize(s, 'E16', { post_ref: U(50) })).toEqual({ allow: true });
    expect(authorize(s, 'E16', { branch_ref: U(41) })).toMatchObject({ status: 404 });
    expect(authorize(s, 'E16', { branch_ref: U(40) })).toEqual({ allow: true });
  });
  it('supervisor on a staff member fails closed unless scope was proved', () => {
    expect(authorize(sup([], []), 'E03', { staff_ref: U(9) }).allow).toBe(false);
    expect(authorize(sup([], []), 'E03', { staff_ref: U(9), staff_in_scope: true }).allow).toBe(true);
  });
  it('self-action ban on E14, E18, E19', () => {
    const a = ops();
    expect(authorize(a, 'E18', { staff_ref: a.staff_ref })).toEqual({ allow: false, status: 403, code: 'self_action' });
    expect(authorize(a, 'E18', { staff_ref: U(9) })).toEqual({ allow: true });
  });
  it('ops head cannot grant roles; nobody is seeded with E22; owner alone holds E32 E36 E37', () => {
    expect(authorize(ops(), 'E32')).toMatchObject({ allow: false, code: 'permission_denied' });
    for (const set of Object.values(SEED_PERMISSIONS)) { expect(set).not.toContain('E22'); expect(set.every(isPermissionKey)).toBe(true); }
    for (const k of ['E32', 'E36', 'E37']) { expect(SEED_PERMISSIONS.owner).toContain(k); expect(SEED_PERMISSIONS.ops_head).not.toContain(k); }
  });
  it('canReopen: only a holder of day_close.reopen; of the seeds only the owner holds it (owner default for Q14, rule 11 item 4)', async () => {
    expect(REOPEN_PERMISSION).toBe('day_close.reopen');
    expect(isPermissionKey(REOPEN_PERMISSION)).toBe(true);
    expect(await canReopen(null as never, ops())).toBe(false);
    expect(await canReopen(null as never, { ...ops(), permission_keys: new Set([...SEED_PERMISSIONS.ops_head, REOPEN_PERMISSION]) })).toBe(true);
    for (const [role, set] of Object.entries(SEED_PERMISSIONS)) expect(set.includes(REOPEN_PERMISSION), role).toBe(role === 'owner');
  });
  it('a supervisor whose admin row covers all branches acts on any target; a self role only on itself', () => {
    expect(authorize({ ...sup([], []), scope: { all: true } }, 'E16', { post_ref: U(77) })).toEqual({ allow: true });
    expect(authorize(worker(), 'E09', { staff_ref: U(1) })).toEqual({ allow: true });
    expect(authorize(worker(), 'E09', { staff_ref: U(2) })).toMatchObject({ allow: false, status: 404 });
  });
  it('scope follows the role key', () => {
    expect(['owner', 'ops_head', 'supervisor', 'technician'].map(scopeKindFor)).toEqual(['all', 'all', 'listed', 'self']);
  });
});

describe('input checks', () => {
  const base = { role_key: 'technician', name: 'Technician', role_type: 1 as const, permission_keys: ['E05', 'E06'], face_required: true };
  it('role: client role refused, punch role needs role_type, unknown key refused', () => {
    expect(roleInputCheck(base)).toEqual({ ok: true });
    expect(roleInputCheck({ ...base, role_key: 'client_viewer' })).toMatchObject({ code: 'client_role_not_allowed' });
    expect(roleInputCheck({ ...base, role_type: null })).toMatchObject({ code: 'role_type_required' });
    expect(roleInputCheck({ ...base, face_required: false })).toMatchObject({ code: 'face_required_fixed' });   // D-FACE: no field role is exempt
    expect(roleInputCheck({ ...base, role_type: null, permission_keys: ['E05'], face_required: false })).toEqual({ ok: true });   // a web-only role has no punch to check
    expect(roleInputCheck({ ...base, permission_keys: ['E99'] })).toMatchObject({ code: 'bad_permission_key' });
  });
  it('staff: every NOT NULL text C01 needs is required, phone is digits', () => {
    const s = { employee_code: 'E1', legal_name: 'L', display_name: 'D', phone: '+919800000000', is_supervisor: false };
    expect(staffInputCheck(s)).toEqual({ ok: true });
    expect(staffInputCheck({ ...s, display_name: ' ' })).toMatchObject({ code: 'display_name_required' });
    expect(staffInputCheck({ ...s, phone: '98-00' })).toMatchObject({ code: 'bad_phone' });
  });
});

const cap = (o: Partial<CaptureIn> = {}): CaptureIn => ({ staff_ref: U(1), purpose: 2, notice_ref: U(70), decision: 1, assisted_by: null, reason_text: null, evidence_media_ref: null, request_id: U(80), ...o });
const live = { notice_id: U(70), purpose: 2, language: 'en', state: CONSENT_NOTICE_STATE.approved_live };
const row = (o: Partial<ConsentRow> = {}): ConsentRow => ({ consent_id: U(90), staff_ref: U(1), purpose: 2, notice_ref: U(70), language: 'en', decision: 1, state: CONSENT_RECORD_STATE.granted, ...o });

describe('consent rules', () => {
  it('grant on a live notice is ok; draft or superseded notice is refused', () => {
    expect(checkCapture(cap(), live, null)).toEqual({ ok: true });
    expect(checkCapture(cap(), { ...live, state: CONSENT_NOTICE_STATE.draft }, null)).toMatchObject({ code: 'notice_not_live' });
    expect(checkCapture(cap(), { ...live, state: CONSENT_NOTICE_STATE.superseded }, null)).toMatchObject({ code: 'notice_not_live' });
  });
  it('bad purpose, bad decision, wrong-purpose notice, assisted without reason', () => {
    expect(checkCapture(cap({ purpose: 9 }), live, null)).toMatchObject({ code: 'bad_purpose' });
    expect(checkCapture(cap({ decision: 4 }), live, null)).toMatchObject({ code: 'bad_decision' });
    expect(checkCapture(cap(), { ...live, purpose: 1 }, null)).toMatchObject({ code: 'purpose_mismatch' });
    expect(checkCapture(cap({ assisted_by: U(2) }), live, null)).toMatchObject({ code: 'reason_required' });
  });
  it('withdraw needs a live granted row, no notice', () => {
    expect(checkCapture(cap({ decision: 3 }), null, row())).toEqual({ ok: true });
    expect(checkCapture(cap({ decision: 3 }), null, null)).toMatchObject({ code: 'nothing_to_withdraw' });
    expect(checkCapture(cap({ decision: 3 }), null, row({ state: CONSENT_RECORD_STATE.declined }))).toMatchObject({ code: 'nothing_to_withdraw' });
  });
  it('only a granted row yields a ref; a newer live notice flags a re-ask', () => {
    expect(toGrantedRef(consentStatus(row(), U(70)))).toBe(U(90));
    expect(toGrantedRef(consentStatus(row({ state: CONSENT_RECORD_STATE.withdrawn }), U(70)))).toBeNull();
    expect(consentStatus(row(), U(71)).reask_due).toBe(true);
    expect(consentStatus(row(), U(70)).reask_due).toBe(false);
  });
});

describe('notice go-live rules', () => {
  const n: NoticeDraftIn = { purpose: 2, language: 'en', body_text: 'b', data_items: ['face image'], retention_statement: 'r', withdrawal_method: 'w', grievance_contact: 'g', counsel_reviewed: false };
  it('unset setting refuses; counsel flag matters only when the setting is true', () => {
    expect(noticeApprovalCheck(n, null)).toMatchObject({ code: 'setting_unset' });
    expect(noticeApprovalCheck(n, true)).toMatchObject({ code: 'counsel_review_required' });
    expect(noticeApprovalCheck({ ...n, counsel_reviewed: true }, true)).toEqual({ ok: true });
    expect(noticeApprovalCheck(n, false)).toEqual({ ok: true });
  });
  it('lists every missing notice field', () => {
    expect(noticeMissing({ ...n, body_text: ' ', data_items: [], grievance_contact: '' })).toEqual(['body_text', 'data_items', 'grievance_contact']);
  });
});

describe('admin rows and web sign-in rules (K03, K04, K05)', () => {
  it('owner and ops head hold admin.manage and staff.manage; a supervisor and a field worker do not', () => {
    for (const k of [ADMIN_PERMISSION, STAFF_PERMISSION]) {
      expect(isPermissionKey(k)).toBe(true);
      expect(SEED_PERMISSIONS.owner).toContain(k);
      expect(SEED_PERMISSIONS.ops_head).toContain(k);
      expect(SEED_PERMISSIONS.supervisor).not.toContain(k);
      expect(SEED_PERMISSIONS.field_worker).not.toContain(k);
    }
    expect(isPermissionKey('admin.everything')).toBe(false);
  });
  it('an owner gives any web role; an ops head gives supervisor only; a field role is no web role', () => {
    expect(mayGiveAdminRole('owner', 'ops_head')).toEqual({ ok: true });
    expect(mayGiveAdminRole('ops_head', 'supervisor')).toEqual({ ok: true });
    expect(mayGiveAdminRole('ops_head', 'owner')).toEqual({ ok: false, code: 'role_not_allowed' });
    expect(mayGiveAdminRole('supervisor', 'supervisor')).toEqual({ ok: false, code: 'role_not_allowed' });
    expect(mayGiveAdminRole('owner', 'technician')).toEqual({ ok: false, code: 'not_a_web_role' });
  });
  it('stored scope: owner and ops head are all; a supervisor keeps de-duplicated lists, or all when asked', () => {
    const l = { all: false as const, region_refs: [U(2), U(2)], branch_refs: [U(4), U(3)], post_refs: [] };
    expect(storedScope('ops_head', l)).toEqual({ scope_all: true, region_refs: [], branch_refs: [], post_refs: [] });
    expect(storedScope('supervisor', l)).toEqual({ scope_all: false, region_refs: [U(2)], branch_refs: [U(3), U(4)], post_refs: [] });
    expect(storedScope('supervisor', { all: true })).toMatchObject({ scope_all: true });
  });
  it('email is trimmed and lower-cased; a non-address is refused', () => {
    expect(normEmail('  A.B@Example.TEST ')).toBe('a.b@example.test');
    expect(normEmail('nobody')).toBeNull();
  });
  it('a password hash verifies the password only; a link token is stored as a hash', async () => {
    const h = await hashPassword('correct horse battery');
    expect(h.startsWith('scrypt$')).toBe(true);
    expect(await verifyPassword('correct horse battery', h)).toBe(true);
    expect(await verifyPassword('correct horse batterz', h)).toBe(false);
    expect(await verifyPassword('x', 'sha256$abc')).toBe(false);
    expect(tokenHash('t')).toBe(tokenHash('t'));
    expect(tokenHash('t')).toMatch(/^sha256\$[A-Za-z0-9_-]{43}$/);
  });
});
