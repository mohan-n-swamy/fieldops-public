// Runs against the C01 migrations (0001 to 0008) on DATABASE_URL. Each test is one transaction, rolled back.
// Business writes run as DB role fo_identity, so a write outside C03's tables fails here (rule 3).
import { randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, it } from 'vitest';
import { connect, errCode, fixtures, type Fx } from './helpers';
import { ADMIN_STATE, AUDIT_REASON, CONSENT_PURPOSE, CREDENTIAL_STATE, DEVICE_STATE, SESSION_STATE, SETTING_PROVENANCE, SETTING_SCOPE, SETTING_STATE, STAFF_STATE } from '../src/shared/state-codes';
import {
  activatePhone, approveNotice, authenticate, bootstrapFirstOwner, captureConsent, consentGranted, consumeSignInLink, correctPhone, createAdmin,
  createRoleVersion, createStaff, draftNotice, endAdmin, getLiveNotice, grantRole, identityPort, issuePhoneActivation, loadActor, moveStaff,
  postBranch, resetDevice, resetWebSignIn, seedBaseRoles, setAdminRole, setAdminScope, setOnboardingProgress, setSupervisorFlag, signInWeb,
  signOut, staffInScope, staffPlaces, staffPlacement, supervisorFlagHistory, unlockPhone, unlockWebSignIn, SEED_PERMISSIONS,
  type By, type CaptureIn, type ScopeIn, type StaffIn,
} from '../src/modules/identity';
import { tokenHash } from '../src/modules/identity/rules';
import type { NoticeDraftIn } from '../src/modules/identity/rules';

const NOW = '2026-11-12T03:30:00.000Z';
let db: Client;
let f: Fx;
const by = (actor_id: string, actor_role: By['actor_role'] = 'owner', at = NOW): By => ({ actor_id, actor_role, via: 'test', at });
const SYS = () => by(f.actor, 'system');
const self = { code: AUDIT_REASON.system_rule, text: null };
const draft: NoticeDraftIn = { purpose: CONSENT_PURPOSE.face_match, language: 'en', body_text: 'test body', data_items: ['face image'], retention_statement: 'test retention', withdrawal_method: 'test withdrawal', grievance_contact: 'test contact', counsel_reviewed: true };
let n = 0;
const person = (o: Partial<StaffIn> = {}): StaffIn => { n += 1; return { employee_code: `T${n}`, legal_name: `Test ${n}`, display_name: `T${n}`, phone: `+91980000${String(n).padStart(4, '0')}`, is_supervisor: false, ...o }; };
const newStaff = async (o: Partial<StaffIn> = {}) => { const r = await createStaff(db, SYS(), person(o), self); if (!r.ok) throw new Error(r.code); return r.staff_ref; };
const cap = (staff_ref: string, o: Partial<CaptureIn>): CaptureIn => ({ staff_ref, purpose: CONSENT_PURPOSE.face_match, notice_ref: null, decision: 1, assisted_by: null, reason_text: null, evidence_media_ref: null, request_id: randomUUID(), ...o });

/** As the table owner (before SET ROLE): the in-force value of notice_live_requires_counsel. Test input only. */
async function counselSetting(v: boolean) {
  await db.query('reset role');
  await db.query(
    `insert into setting (setting_id, org_ref, scope_kind, key, value, unit, provenance, effective_from, created_at, created_by, state)
     values ($1, $2, $3, 'notice_live_requires_counsel', $4::jsonb, 'bool', $5, '2026-01-01T00:00:00Z', now(), $6, $7)`,
    // state 6301 on purpose: state is a display cache, and the reader must find the row by its dates alone (rule 11 item 9)
    [randomUUID(), f.org, SETTING_SCOPE.org, JSON.stringify(v), SETTING_PROVENANCE.mohan_set, f.actor, SETTING_STATE.scheduled]);
  await db.query('set role fo_identity');
}
async function liveNotice(at = NOW): Promise<string> {
  const d = await draftNotice(db, by(f.actor, 'owner', at), draft, randomUUID());
  if (!d.ok) throw new Error(d.code);
  const a = await approveNotice(db, by(f.actor, 'owner', at), d.notice_id, 'go live', randomUUID());
  expect(a.ok).toBe(true);
  return d.notice_id;
}
const states = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows.map((r) => r.state);

beforeAll(async () => { db = await connect(); });
afterAll(async () => { await db.end(); });
beforeEach(async () => { await db.query('begin'); f = await fixtures(db); await db.query('set role fo_identity'); });
afterEach(async () => { await db.query('rollback'); });

describe('staff writes (rule 9 item 2)', () => {
  it('createStaff fills every NOT NULL column, is born 1101 with an audit row, and refuses a taken phone', async () => {
    const s = await newStaff();
    expect((await db.query('select state, onboarding_progress, is_supervisor from staff where staff_id = $1', [s])).rows[0]).toEqual({ state: 1101, onboarding_progress: 0, is_supervisor: false });
    expect((await db.query('select to_state from audit_entry where entity_type = 11 and entity_id = $1', [s])).rows).toEqual([{ to_state: 1101 }]);
    const phone = (await db.query('select phone from staff where staff_id = $1', [s])).rows[0].phone;
    expect(await createStaff(db, SYS(), person({ phone }), self)).toEqual({ ok: false, code: 'phone_taken' });
  });
  it('moveStaff walks the enrolment path, refuses a skip, and needs text to suspend', async () => {
    const s = await newStaff();
    const r = { code: AUDIT_REASON.other, text: 'test step' };
    for (const to of [STAFF_STATE.pending_review, STAFF_STATE.approved_not_deployable, STAFF_STATE.active]) expect((await moveStaff(db, SYS(), s, to, r)).ok).toBe(true);
    const s2 = await newStaff();
    expect(await moveStaff(db, SYS(), s2, STAFF_STATE.active, r)).toEqual({ ok: false, code: 'illegal_move' });
    expect(await moveStaff(db, SYS(), s, STAFF_STATE.suspended, self)).toEqual({ ok: false, code: 'reason_required' });
  });
  it('setOnboardingProgress writes the percent and its old and new value to history', async () => {
    const s = await newStaff();
    expect(await setOnboardingProgress(db, SYS(), s, 40)).toEqual({ ok: true });
    expect(await setOnboardingProgress(db, SYS(), s, 101)).toEqual({ ok: false, code: 'bad_percent' });
    const a = (await db.query(`select changed_fields from audit_entry where entity_type = 11 and entity_id = $1 and changed_fields ? 'onboarding_progress'`, [s])).rows[0];
    expect(a.changed_fields).toEqual({ onboarding_progress: { old: 0, new: 40 } });
  });
  it('fo_identity cannot write a table it does not own', async () => {
    expect(await errCode(db, `update post set name = 'x' where post_id = $1`, [f.post])).toBe('42501');
  });
});

describe('consent (C01 CHECK: state 2301 <=> decision is null)', () => {
  beforeEach(async () => { await counselSetting(true); });
  it('grant is born 2302 in one insert; withdraw supersedes it; the granted ref is gone', async () => {
    const s = await newStaff(); const nid = await liveNotice();
    expect(await captureConsent(db, by(s, 'field_worker'), cap(s, { notice_ref: nid }))).toMatchObject({ ok: true, consent: { state: 2302, decision: 1 } });
    expect(await consentGranted(db, s, CONSENT_PURPOSE.face_match)).not.toBeNull();
    expect(await captureConsent(db, by(s, 'field_worker'), cap(s, { decision: 3 }))).toMatchObject({ ok: true, consent: { state: 2304, decision: 3 } });
    expect(await consentGranted(db, s, CONSENT_PURPOSE.face_match)).toBeNull();
    expect(await states('select state from consent_record where staff_ref = $1 order by seq', [s])).toEqual([2305, 2304]);
    expect((await db.query('select count(*)::int as n from consent_record where state = 2301')).rows[0].n).toBe(0);
  });
  it('a second grant on a newer notice supersedes the first (one 2302 per staff and purpose)', async () => {
    const s = await newStaff();
    const v1 = await liveNotice();
    await captureConsent(db, by(s, 'field_worker'), cap(s, { notice_ref: v1 }));
    const v2 = await liveNotice('2026-11-13T00:00:00.000Z');
    expect(await states('select state from consent_notice order by version')).toEqual([4503, 4502]);
    expect((await getLiveNotice(db, CONSENT_PURPOSE.face_match, 'en'))!.notice_id).toBe(v2);
    expect(await captureConsent(db, by(s, 'field_worker'), cap(s, { notice_ref: v2 }))).toMatchObject({ ok: true, consent: { state: 2302 } });
    expect(await states('select state from consent_record where staff_ref = $1 order by seq', [s])).toEqual([2305, 2302]);
  });
  it('decline then grant: both rows kept, the grant is live', async () => {
    const s = await newStaff(); const nid = await liveNotice();
    await captureConsent(db, by(s, 'field_worker'), cap(s, { notice_ref: nid, decision: 2 }));
    await captureConsent(db, by(s, 'field_worker'), cap(s, { notice_ref: nid, decision: 1 }));
    expect(await states('select state from consent_record where staff_ref = $1 order by seq', [s])).toEqual([2305, 2302]);
  });
  it('refuses a notice that is not live; same Idempotency-Key makes one row', async () => {
    const s = await newStaff();
    const d = await draftNotice(db, by(f.actor), draft, randomUUID());
    expect(await captureConsent(db, by(s, 'field_worker'), cap(s, { notice_ref: d.ok ? d.notice_id : null }))).toEqual({ ok: false, code: 'notice_not_live' });
    const nid = await liveNotice();
    const i = cap(s, { notice_ref: nid });
    await captureConsent(db, by(s, 'field_worker'), i);
    expect(await captureConsent(db, by(s, 'field_worker'), i)).toMatchObject({ ok: true, replay: true });
    expect((await db.query('select count(*)::int as n from consent_record where staff_ref = $1', [s])).rows[0].n).toBe(1);
  });
  it('assisted capture records who held the phone, and its audit row carries reason 11 with text', async () => {
    const s = await newStaff(); const sup = await newStaff(); const nid = await liveNotice();
    const r = await captureConsent(db, by(sup, 'supervisor'), cap(s, { notice_ref: nid, assisted_by: sup, reason_text: 'worker has no phone data' }));
    expect(r.ok).toBe(true);
    const id = r.ok ? r.consent.consent_id : '';
    expect((await db.query('select assisted, assisted_by from consent_record where consent_id = $1', [id])).rows[0]).toEqual({ assisted: true, assisted_by: sup });
    expect((await db.query('select reason_code, reason_text, to_state from audit_entry where entity_type = 23 and entity_id = $1', [id])).rows)
      .toEqual([{ reason_code: 11, reason_text: 'worker has no phone data', to_state: 2302 }]);
  });
});

describe('notice go-live setting', () => {
  it('go-live is refused while notice_live_requires_counsel is unset', async () => {
    const d = await draftNotice(db, by(f.actor), draft, randomUUID());
    expect(await approveNotice(db, by(f.actor), d.ok ? d.notice_id : '', 'go', randomUUID())).toMatchObject({ ok: false, code: 'setting_unset' });
  });
});

describe('roles', () => {
  it('seeds three roles, bootstraps one owner, refuses a second bootstrap and the last-owner demotion', async () => {
    await seedBaseRoles(db, SYS());
    expect((await db.query(`select count(*)::int as n from role where state = 1202 and role_key in ('owner','ops_head','supervisor')`)).rows[0].n).toBe(3);
    const o = await newStaff();
    expect(await bootstrapFirstOwner(db, SYS(), o)).toMatchObject({ ok: true });
    expect(await bootstrapFirstOwner(db, SYS(), o)).toEqual({ ok: false, code: 'owner_exists' });
    const opsRole = (await db.query(`select role_id from role where role_key = 'ops_head'`)).rows[0].role_id;
    expect(await grantRole(db, by(o), { staff_ref: o, role_ref: opsRole, valid_from: null, valid_to: null, reason_text: 'x', request_id: randomUUID() })).toEqual({ ok: false, code: 'last_owner' });
  });
  it('a role change supersedes the old assignment, closes its window, leaves one live row', async () => {
    await seedBaseRoles(db, SYS());
    const s = await newStaff();
    const role = async (k: string) => (await db.query('select role_id from role where role_key = $1', [k])).rows[0].role_id;
    await grantRole(db, by(f.actor), { staff_ref: s, role_ref: await role('supervisor'), valid_from: null, valid_to: null, reason_text: 'start', request_id: randomUUID() });
    await grantRole(db, by(f.actor, 'owner', '2026-11-14T00:00:00.000Z'), { staff_ref: s, role_ref: await role('ops_head'), valid_from: null, valid_to: null, reason_text: 'promoted', request_id: randomUUID() });
    const rows = (await db.query('select state, valid_to is not null as closed from role_assignment where staff_ref = $1 order by created_at', [s])).rows;
    expect(rows).toEqual([{ state: 4403, closed: true }, { state: 4402, closed: false }]);
    expect(await identityPort.staffRole(db, s, '2026-11-15T00:00:00.000Z')).toMatchObject({ role_key: 'ops_head', role_type: null });
  });
  it('a new permission set is a new version and reaches existing holders', async () => {
    await seedBaseRoles(db, SYS());
    const s = await newStaff();
    for (const to of [STAFF_STATE.pending_review, STAFF_STATE.approved_not_deployable, STAFF_STATE.active]) await moveStaff(db, SYS(), s, to, { code: AUDIT_REASON.other, text: 'step' });
    const sr = (await db.query(`select role_id from role where role_key = 'supervisor'`)).rows[0].role_id;
    await grantRole(db, by(f.actor), { staff_ref: s, role_ref: sr, valid_from: null, valid_to: null, reason_text: 'start', request_id: randomUUID() });
    expect((await loadActor(db, s, NOW))!.permission_keys.has('E21')).toBe(false);
    const r = await createRoleVersion(db, by(f.actor), { role_key: 'supervisor', name: 'supervisor', role_type: null, permission_keys: [...SEED_PERMISSIONS.supervisor, 'E21'], face_required: false }, 'test change', randomUUID());
    expect(r).toMatchObject({ ok: true, version: 2 });
    expect(await states(`select state from role where role_key = 'supervisor' order by version`)).toEqual([1204, 1202]);
    expect((await loadActor(db, s, NOW))!.permission_keys.has('E21')).toBe(true);
    expect(await loadActor(db, s, '2026-11-01T00:00:00.000Z')).toBeNull(); // before valid_from
    await moveStaff(db, SYS(), s, STAFF_STATE.suspended, { code: AUDIT_REASON.other, text: 'test hold' });
    expect(await loadActor(db, s, NOW)).toBeNull(); // FLOWS I3
  });
});

/** As the table owner: the seeded settings (0008 owner defaults included), the three base roles, and a role id by key. Test input only. */
async function seedOrg() {
  await db.query('reset role');
  await db.query('select seed_org_defaults($1, $2)', [f.org, f.actor]);
  await db.query('set role fo_identity');
  await seedBaseRoles(db, SYS());
}
const roleId = async (k: string): Promise<string> => (await db.query('select role_id from role where role_key = $1 and state = 1202', [k])).rows[0].role_id;
const asOwner = async (sql: string, p: unknown[]) => { await db.query('reset role'); await db.query(sql, p); await db.query('set role fo_identity'); };
const activeStaff = async (o: Partial<StaffIn> = {}) => {
  const s = await newStaff(o);
  for (const to of [STAFF_STATE.pending_review, STAFF_STATE.approved_not_deployable, STAFF_STATE.active]) await moveStaff(db, SYS(), s, to, { code: AUDIT_REASON.other, text: 'step' });
  return s;
};
const listed = (o: Partial<{ region_refs: string[]; branch_refs: string[]; post_refs: string[] }>): ScopeIn => ({ all: false, region_refs: [], branch_refs: [], post_refs: [], ...o });
let mail = 0;
const adminIn = (staff_ref: string, role_ref: string, scope: ScopeIn) => { mail += 1; return { staff_ref, login_email: `Admin${mail}@Example.test`, display_name: `Admin ${mail}`, role_ref, scope, request_id: randomUUID() }; };
const PW = 'correct horse battery';

describe('scope is branch and post ids (rule 9 item 8); K03 regions, branches and posts', () => {
  it('a supervisor with no active admin row, or with empty lists, sees nothing (fails closed)', async () => {
    await seedOrg();
    const sup = await activeStaff({ is_supervisor: true });
    await grantRole(db, by(f.actor), { staff_ref: sup, role_ref: await roleId('supervisor'), valid_from: null, valid_to: null, reason_text: 'start', request_id: randomUUID() });
    expect((await loadActor(db, sup, NOW))!.scope).toEqual({ all: false, branch_refs: [], post_refs: [] });
    const a = await createAdmin(db, by(f.actor), adminIn(sup, await roleId('supervisor'), listed({})));
    if (!a.ok) throw new Error(a.code);
    expect(await consumeSignInLink(db, a.link_token, PW, NOW, randomUUID())).toMatchObject({ ok: true });
    expect((await loadActor(db, sup, NOW))!.scope).toEqual({ all: false, branch_refs: [], post_refs: [] });
  });

  it('a region expands to its branches and its child regions\' branches; a listed post does not add its branch; all is all', async () => {
    await seedOrg();
    const [r1, r2, b1, b2, b3, p1, p2, p3] = Array.from({ length: 8 }, () => randomUUID());
    const reg = `insert into region (region_id, org_ref, region_key, name, parent_region_ref, created_at, created_by, state) values ($1, $2, $3, 'r', $4, now(), $5, 4601)`;
    await asOwner(reg, [r1, f.org, `r-${r1}`, null, f.actor]);
    await asOwner(reg, [r2, f.org, `r-${r2}`, r1, f.actor]);
    const br = `insert into branch (branch_id, org_ref, branch_code, name, region_ref, time_zone, created_at, created_by, state) values ($1, $2, $3, 'b', $4, 'UTC', now(), $5, 6001)`;
    await asOwner(br, [b1, f.org, `b-${b1}`, r1, f.actor]);
    await asOwner(br, [b2, f.org, `b-${b2}`, r2, f.actor]);
    await asOwner(br, [b3, f.org, `b-${b3}`, null, f.actor]);
    const po = `insert into post (post_id, branch_ref, name, lat_e6, lng_e6, geo_radius_m, created_at, created_by, state) values ($1, $2, $3, 0, 0, 300, now(), $4, 6101)`;
    for (const [pid, bid] of [[p1, b1], [p2, b2], [p3, b3]]) await asOwner(po, [pid, bid, `p-${pid}`, f.actor]);
    const sup = await activeStaff({ is_supervisor: true });
    const a = await createAdmin(db, by(f.actor), adminIn(sup, await roleId('supervisor'), listed({ region_refs: [r1], post_refs: [p3] })));
    if (!a.ok) throw new Error(a.code);
    const act = (await loadActor(db, sup, NOW))!; // invited (6601): a phone-only supervisor has the scope before any web password
    expect(act.scope).toEqual({ all: false, branch_refs: [b1, b2].sort(), post_refs: [p1, p2, p3].sort() });
    expect(await setAdminScope(db, by(f.actor), a.admin_id, listed({ branch_refs: [f.branch] }), 'move', randomUUID())).toEqual({ ok: true });
    const a2 = (await loadActor(db, sup, NOW))!;
    expect(a2.scope).toEqual({ all: false, branch_refs: [f.branch], post_refs: [f.post] });
    const inBranch = await newStaff({ home_branch_ref: f.branch });
    expect(await staffInScope(db, a2, inBranch)).toBe(true);
    expect(await staffInScope(db, a2, await newStaff())).toBe(false);
    expect(await setAdminScope(db, by(f.actor), a.admin_id, listed({ post_refs: [randomUUID()] }), 'typo', randomUUID())).toEqual({ ok: false, code: 'unknown_post' });
    expect(await setAdminScope(db, by(f.actor), a.admin_id, { all: true }, 'all', randomUUID())).toEqual({ ok: true });
    expect((await loadActor(db, sup, NOW))!.scope).toEqual({ all: true });
    const audit = (await db.query(`select changed_fields from audit_entry where entity_type = 66 and entity_id = $1 and changed_fields ? 'scope' order by seq`, [a.admin_id])).rows;
    expect(audit.length).toBe(3); // create, branch list, all; the refused typo wrote nothing
  });
  it('deviceState is null for an unknown device', async () => {
    expect(await identityPort.deviceState(db, randomUUID())).toBeNull();
  });
});

describe('K04, K05, flow I8: admin rows and the one-time web sign-in link', () => {
  it('owner creates an admin; the link sets the first password once; sign-in works; the same answer for unknown email and wrong password', async () => {
    await seedOrg();
    const s = await activeStaff();
    const a = await createAdmin(db, by(f.actor), adminIn(s, await roleId('supervisor'), listed({ branch_refs: [f.branch] })));
    if (!a.ok) throw new Error(a.code);
    const row = (await db.query('select login_email, state, credential_ref from admin where admin_id = $1', [a.admin_id])).rows[0];
    expect(row).toMatchObject({ login_email: `admin${mail}@example.test`, state: ADMIN_STATE.invited });
    const cred = (await db.query('select secret_hash, state, expires_at is not null as exp from credential where credential_id = $1', [row.credential_ref])).rows[0];
    expect(cred).toMatchObject({ state: CREDENTIAL_STATE.issued, exp: true });
    expect(cred.secret_hash).not.toContain(a.link_token); // only a hash is stored
    expect(await signInWeb(db, row.login_email, PW, NOW)).toEqual({ ok: false, code: 'bad_credentials' }); // invited: no password yet
    expect(await consumeSignInLink(db, a.link_token, 'short', NOW, randomUUID())).toEqual({ ok: false, code: 'password_too_short' });
    expect(await consumeSignInLink(db, a.link_token, PW, NOW, randomUUID())).toEqual({ ok: true, staff_ref: s });
    expect(await consumeSignInLink(db, a.link_token, PW, NOW, randomUUID())).toEqual({ ok: false, code: 'link_invalid' }); // once only
    expect((await db.query('select state from admin where admin_id = $1', [a.admin_id])).rows[0].state).toBe(ADMIN_STATE.active);
    expect(await signInWeb(db, ` ${row.login_email.toUpperCase()} `, PW, NOW)).toMatchObject({ ok: true, staff_ref: s });
    expect(await signInWeb(db, row.login_email, 'wrong password 1', NOW)).toEqual({ ok: false, code: 'bad_credentials' });
    expect(await signInWeb(db, 'nobody@example.test', PW, NOW)).toEqual({ ok: false, code: 'bad_credentials' });
  });

  it('an expired link is refused', async () => {
    await seedOrg();
    const s = await activeStaff();
    const a = await createAdmin(db, by(f.actor), adminIn(s, await roleId('supervisor'), listed({})));
    if (!a.ok) throw new Error(a.code);
    expect(await consumeSignInLink(db, a.link_token, PW, '2026-11-13T03:30:00.001Z', randomUUID())).toEqual({ ok: false, code: 'link_expired' });
  });

  it('wrong passwords lock the sign-in at the owner default; unlock and reset need a reason; reset stops the old password', async () => {
    await seedOrg();
    const s = await activeStaff();
    const a = await createAdmin(db, by(f.actor), adminIn(s, await roleId('supervisor'), listed({})));
    if (!a.ok) throw new Error(a.code);
    await consumeSignInLink(db, a.link_token, PW, NOW, randomUUID());
    const email = `admin${mail}@example.test`;
    for (let i = 0; i < 5; i++) expect(await signInWeb(db, email, `wrong ${i}`, NOW)).toEqual({ ok: false, code: 'bad_credentials' });
    expect(await signInWeb(db, email, PW, NOW)).toEqual({ ok: false, code: 'bad_credentials' }); // locked: the same answer as an unknown email
    expect(await unlockWebSignIn(db, by(f.actor), a.admin_id, ' ', randomUUID())).toEqual({ ok: false, code: 'reason_required' });
    expect(await unlockWebSignIn(db, by(f.actor), a.admin_id, 'called the user', randomUUID())).toMatchObject({ ok: true });
    expect(await signInWeb(db, email, PW, NOW)).toMatchObject({ ok: true, staff_ref: s });
    expect(await resetWebSignIn(db, by(f.actor), a.admin_id, '', randomUUID())).toEqual({ ok: false, code: 'reason_required' });
    const r = await resetWebSignIn(db, by(f.actor), a.admin_id, 'forgot password', randomUUID());
    if (!r.ok) throw new Error(r.code);
    expect(await signInWeb(db, email, PW, NOW)).toEqual({ ok: false, code: 'bad_credentials' });
    expect(await consumeSignInLink(db, r.link_token, 'a new long password', NOW, randomUUID())).toMatchObject({ ok: true });
    expect(await signInWeb(db, email, 'a new long password', NOW)).toMatchObject({ ok: true, staff_ref: s });
    expect((await db.query(`select state from credential where staff_ref = $1 order by created_at, state`, [s])).rows.map((x) => x.state).sort())
      .toEqual([CREDENTIAL_STATE.active, CREDENTIAL_STATE.superseded, CREDENTIAL_STATE.superseded, CREDENTIAL_STATE.superseded]);
  });

  it('an ops head may make a supervisor admin only and act on supervisor rows only; one live admin row per staff member', async () => {
    await seedOrg();
    const ops = await activeStaff();
    const s = await activeStaff();
    expect(await createAdmin(db, by(ops, 'ops_head'), adminIn(s, await roleId('owner'), { all: true }))).toEqual({ ok: false, code: 'role_not_allowed' });
    expect(await createAdmin(db, by(ops, 'ops_head'), adminIn(s, await roleId('ops_head'), { all: true }))).toEqual({ ok: false, code: 'role_not_allowed' });
    const a = await createAdmin(db, by(ops, 'ops_head'), adminIn(s, await roleId('supervisor'), listed({ branch_refs: [f.branch] })));
    expect(a.ok).toBe(true);
    expect(await createAdmin(db, by(f.actor), adminIn(s, await roleId('supervisor'), listed({})))).toEqual({ ok: false, code: 'admin_exists' });
    const o = await activeStaff();
    const oa = await createAdmin(db, by(f.actor, 'system'), adminIn(o, await roleId('owner'), { all: true }));
    if (!oa.ok) throw new Error(oa.code);
    expect(await resetWebSignIn(db, by(ops, 'ops_head'), oa.admin_id, 'take over', randomUUID())).toEqual({ ok: false, code: 'role_not_allowed' });
    expect(await createAdmin(db, by(f.actor), adminIn(await newStaff(), (await db.query(`select role_id from role where role_key like 'fx_%'`)).rows[0].role_id, listed({}))))
      .toEqual({ ok: false, code: 'not_a_web_role' });
  });

  it('E32 on an ops head admin row to supervisor drops scope all (fails closed); a field role needs the admin row ended first', async () => {
    await seedOrg();
    const s = await activeStaff();
    const a = await createAdmin(db, by(f.actor), adminIn(s, await roleId('ops_head'), { all: true }));
    if (!a.ok) throw new Error(a.code);
    expect((await loadActor(db, s, NOW))!.scope).toEqual({ all: true });
    expect(await grantRole(db, by(f.actor, 'owner', '2026-11-12T04:00:00.000Z'), { staff_ref: s, role_ref: await roleId('supervisor'), valid_from: null, valid_to: null, reason_text: 'demoted', request_id: randomUUID() })).toMatchObject({ ok: true });
    expect((await loadActor(db, s, '2026-11-12T05:00:00.000Z'))!.scope).toEqual({ all: false, branch_refs: [], post_refs: [] });
    expect(await grantRole(db, by(f.actor), { staff_ref: s, role_ref: f.role, valid_from: null, valid_to: null, reason_text: 'to the field', request_id: randomUUID() })).toEqual({ ok: false, code: 'admin_row_live' });
    const ops = await activeStaff();
    expect(await createAdmin(db, by(ops, 'ops_head'), adminIn(await activeStaff(), await roleId('supervisor'), listed({})))).toMatchObject({ ok: true });
    const other = await activeStaff();
    await grantRole(db, by(f.actor), { staff_ref: other, role_ref: await roleId('ops_head'), valid_from: null, valid_to: null, reason_text: 'ops head', request_id: randomUUID() });
    expect(await createAdmin(db, by(ops, 'ops_head'), adminIn(other, await roleId('supervisor'), listed({})))).toEqual({ ok: false, code: 'role_not_allowed' });
  });

  it('first owner bootstrap: seed roles, grant owner, admin row by the system, link, password, sign-in, scope all', async () => {
    await seedOrg();
    const o = await activeStaff();
    expect(await bootstrapFirstOwner(db, SYS(), o)).toMatchObject({ ok: true });
    const a = await createAdmin(db, SYS(), adminIn(o, await roleId('owner'), { all: true }));
    if (!a.ok) throw new Error(a.code);
    expect(await consumeSignInLink(db, a.link_token, PW, NOW, randomUUID())).toEqual({ ok: true, staff_ref: o });
    expect(await signInWeb(db, `admin${mail}@example.test`, PW, NOW)).toMatchObject({ ok: true, staff_ref: o });
    expect(await loadActor(db, o, NOW)).toMatchObject({ role_key: 'owner', scope: { all: true } });
  });

  it('set role moves the live role and the scope together; end revokes sign-in and scope; the last owner cannot be ended', async () => {
    await seedOrg();
    const s = await activeStaff();
    const a = await createAdmin(db, by(f.actor), adminIn(s, await roleId('ops_head'), listed({ branch_refs: [f.branch] })));
    if (!a.ok) throw new Error(a.code);
    expect((await db.query('select scope_all from admin where admin_id = $1', [a.admin_id])).rows[0].scope_all).toBe(true); // ops head: all
    await consumeSignInLink(db, a.link_token, PW, NOW, randomUUID());
    expect(await setAdminRole(db, by(f.actor), a.admin_id, await roleId('supervisor'), listed({ post_refs: [f.post] }), 'demoted', randomUUID())).toEqual({ ok: true });
    expect(await identityPort.staffRole(db, s, '2026-11-12T04:00:00.000Z')).toMatchObject({ role_key: 'supervisor' });
    expect((await db.query('select role_ref = $2 as same from admin where admin_id = $1', [a.admin_id, await roleId('supervisor')])).rows[0].same).toBe(true);
    expect((await loadActor(db, s, '2026-11-12T04:00:00.000Z'))!.scope).toEqual({ all: false, branch_refs: [], post_refs: [f.post] });
    expect(await endAdmin(db, by(f.actor), a.admin_id, 'left the company', randomUUID())).toEqual({ ok: true, from: ADMIN_STATE.active });
    expect(await signInWeb(db, `admin${mail}@example.test`, PW, NOW)).toEqual({ ok: false, code: 'bad_credentials' });
    expect((await loadActor(db, s, '2026-11-12T04:00:00.000Z'))!.scope).toEqual({ all: false, branch_refs: [], post_refs: [] });
    expect((await db.query('select count(*)::int as n from credential where staff_ref = $1 and state = $2', [s, CREDENTIAL_STATE.revoked])).rows[0].n).toBe(1);
    const o = await activeStaff();
    expect(await bootstrapFirstOwner(db, SYS(), o)).toMatchObject({ ok: true });
    const oa = await createAdmin(db, by(f.actor, 'system'), adminIn(o, await roleId('owner'), { all: true }));
    if (!oa.ok) throw new Error(oa.code);
    expect(await endAdmin(db, by(o), oa.admin_id, 'leaving', randomUUID())).toEqual({ ok: false, code: 'last_owner' });
  });
});

describe('K19 phone and K23 supervisor flag', () => {
  it('a phone correction writes {"changed": true}, never the number; a taken or bad phone is refused', async () => {
    const s = await newStaff();
    const other = await newStaff();
    const taken = (await db.query('select phone from staff where staff_id = $1', [other])).rows[0].phone;
    expect(await correctPhone(db, by(f.actor), s, '+919811111111', '', randomUUID())).toEqual({ ok: false, code: 'reason_required' });
    expect(await correctPhone(db, by(f.actor), s, '98-11', 'typo', randomUUID())).toEqual({ ok: false, code: 'bad_phone' });
    expect(await correctPhone(db, by(f.actor), s, taken, 'typo', randomUUID())).toEqual({ ok: false, code: 'phone_taken' });
    expect(await correctPhone(db, by(f.actor), s, '+919811111111', 'typo at enrolment', randomUUID())).toEqual({ ok: true, changed: true });
    expect((await db.query('select phone from staff where staff_id = $1', [s])).rows[0].phone).toBe('+919811111111');
    const a = (await db.query(`select changed_fields, reason_text from audit_entry where entity_type = 11 and entity_id = $1 and changed_fields ? 'phone'`, [s])).rows;
    expect(a).toEqual([{ changed_fields: { phone: { changed: true } }, reason_text: 'typo at enrolment' }]);
  });

  it('the flag history starts at creation; since and changed_by follow the latest change to the current value', async () => {
    const s = await newStaff();
    let h = (await supervisorFlagHistory(db, s))!;
    expect(h).toMatchObject({ is_supervisor: false, since: NOW, changed_by: f.actor });
    expect(h.changes).toEqual([{ at: NOW, actor_id: f.actor, actor_role: 'system', old: null, new: false, reason_text: null }]);
    const sup = randomUUID();
    expect(await setSupervisorFlag(db, by(sup, 'ops_head', '2026-11-13T00:00:00.000Z'), s, true, 'covers night shift', randomUUID())).toEqual({ ok: true, changed: true });
    expect(await setSupervisorFlag(db, by(sup, 'ops_head', '2026-11-14T00:00:00.000Z'), s, true, 'again', randomUUID())).toEqual({ ok: true, changed: false });
    expect(await setSupervisorFlag(db, by(sup), s, false, ' ', randomUUID())).toEqual({ ok: false, code: 'reason_required' });
    h = (await supervisorFlagHistory(db, s))!;
    expect(h).toMatchObject({ is_supervisor: true, since: '2026-11-13T00:00:00.000Z', changed_by: sup });
    expect(h.changes.map((c) => [c.old, c.new])).toEqual([[null, false], [false, true]]);
    expect(await supervisorFlagHistory(db, randomUUID())).toBeNull();
  });
});

describe('K10 placement: current branch, current post, last active', () => {
  const ev = (id: string, post: string, branch: string, direction: number, at: string) => asOwner(
    `insert into attendance_event (event_id, schema_version, origin, staff_ref, created_by, device_ref, device_seq, direction, occurred_at,
       branch_ref, post_ref, method, offline, received_at, effective_at, role_ref, role_type, payload_hash, state)
     values ($1, 1, 1, $2, $2, $3, 1, $4, $5, $6, $7, 1, false, $5, $5, $8, 1, '\\x00', 2004)`,
    [id, f.staff, randomUUID(), direction, at, branch, post, f.role]);
  it('inactive, no shift today, scheduled, open punch, checked out', async () => {
    const inactive = await newStaff({ home_branch_ref: f.branch });
    expect(await staffPlacement(db, inactive, NOW)).toEqual({ staff_ref: inactive, basis: 'inactive', current_branch_ref: f.branch, current_post_ref: null, last_active_at: null });
    // f.staff is active (1104) with no home branch and no assignment
    expect(await staffPlacement(db, f.staff, NOW)).toMatchObject({ basis: 'no_shift_today', current_branch_ref: null, current_post_ref: null });
    const post2 = randomUUID(), everyDay = randomUUID(), weekend = randomUUID();
    await asOwner(`insert into post (post_id, branch_ref, name, lat_e6, lng_e6, geo_radius_m, created_at, created_by, state) values ($1, $2, 'p2', 0, 0, 300, now(), $3, 6101)`, [post2, f.branch, f.actor]);
    const sch = `insert into schedule (schedule_id, org_ref, name, days, start_time, end_time, crosses_midnight, late_threshold_min, created_at, created_by, state)
                 values ($1, $2, 's', $3::smallint[], '09:00', '17:00', false, 100, now(), $4, 6201)`;
    await asOwner(sch, [weekend, f.org, [6, 7], f.actor]);
    const asg = `insert into assignment (assignment_id, staff_ref, post_ref, schedule_ref, role_ref, valid_from, valid_to, assigned_by, source, created_at, created_by, state)
                 values ($1, $2, $3, $4, $5, '2026-11-01', null, $6, 1, now(), $6, 1802)`;
    await asOwner(asg, [randomUUID(), f.staff, post2, weekend, f.role, f.actor]);
    expect(await staffPlacement(db, f.staff, NOW)).toMatchObject({ basis: 'no_shift_today', current_post_ref: null }); // 2026-11-12 is a Thursday
    await asOwner(sch, [everyDay, f.org, [1, 2, 3, 4, 5, 6, 7], f.actor]);
    await asOwner(asg, [randomUUID(), f.staff, post2, everyDay, f.role, f.actor]);
    expect(await staffPlacement(db, f.staff, NOW)).toMatchObject({ basis: 'scheduled', current_branch_ref: f.branch, current_post_ref: post2 });
    await ev(randomUUID(), f.post, f.branch, 1, '2026-11-12T02:00:00.000Z');
    expect(await staffPlacement(db, f.staff, NOW)).toEqual({ staff_ref: f.staff, basis: 'open_punch', current_branch_ref: f.branch, current_post_ref: f.post, last_active_at: '2026-11-12T02:00:00.000Z' });
    await ev(randomUUID(), f.post, f.branch, 2, '2026-11-12T03:00:00.000Z');
    expect(await staffPlacement(db, f.staff, NOW)).toMatchObject({ basis: 'scheduled', current_post_ref: post2, last_active_at: '2026-11-12T03:00:00.000Z' });
    // the next day, after the out: the plan again
    expect(await staffPlacement(db, f.staff, '2026-11-13T10:00:00.000Z')).toMatchObject({ basis: 'scheduled', current_post_ref: post2 });
  });
});

describe('sessions, phone activation and PIN unlock (pass 5; owner defaults web 720 min idle, phone 30 days, 5 wrong PINs)', () => {
  const H = (t: string) => `Bearer ${t}`;
  const later = (min: number) => new Date(Date.parse(NOW) + min * 60_000).toISOString();
  const sessionStates = async (s: string) => (await db.query('select state from session where staff_ref = $1 order by state', [s])).rows.map((r) => r.state);
  const webAdmin = async (role: string, scope: ScopeIn) => {
    const s = await activeStaff();
    const a = await createAdmin(db, by(f.actor), adminIn(s, await roleId(role), scope));
    if (!a.ok) throw new Error(a.code);
    await consumeSignInLink(db, a.link_token, PW, NOW, null);
    const email = `admin${mail}@example.test`;
    const signIn = async (at = NOW) => { const r = await signInWeb(db, email, PW, at); if (!r.ok) throw new Error(r.code); return r; };
    return { s, a, signIn };
  };

  it('web: sign-in mints a session; the role is read on each call; the idle window slides; sign-out ends it; only a hash is stored', async () => {
    await seedOrg();
    const { s, a, signIn } = await webAdmin('ops_head', { all: true });
    const r = await signIn();
    expect(r.expires_at).toBe(later(720));
    expect(await authenticate(db, H(r.session_token), later(1))).toEqual({ staff_ref: s, role: 'ops_head', device_ref: null });
    expect(await authenticate(db, H(r.session_token), later(700))).not.toBeNull();       // touched: the window now ends at later(1420)
    expect(await authenticate(db, H(r.session_token), later(1400))).not.toBeNull();      // touched again: ends at later(2120)
    expect(await authenticate(db, H(r.session_token), later(2121))).toBeNull();          // idle past 720 minutes
    expect(await authenticate(db, 'Bearer not-a-token', NOW)).toBeNull();
    expect(await authenticate(db, undefined, NOW)).toBeNull();
    const r2 = await signIn();
    expect(await setAdminRole(db, by(f.actor), a.admin_id, await roleId('supervisor'), listed({ branch_refs: [f.branch] }), 'demoted', randomUUID())).toEqual({ ok: true });
    expect(await authenticate(db, H(r2.session_token), later(2))).toMatchObject({ role: 'supervisor' }); // no new sign-in needed
    expect((await db.query('select token_hash from session where token_hash = $1', [tokenHash(r2.session_token)])).rows.length).toBe(1);
    expect(JSON.stringify((await db.query('select * from session where staff_ref = $1', [s])).rows)).not.toContain(r2.session_token);
    expect(await signOut(db, H(r2.session_token), later(3))).toEqual({ ok: true });
    expect(await authenticate(db, H(r2.session_token), later(4))).toBeNull();
    expect(await signOut(db, H(r2.session_token), later(5))).toEqual({ ok: false, code: 'not_found' });
    expect(await sessionStates(s)).toEqual([SESSION_STATE.active, SESSION_STATE.signed_out]); // the expired one stays 7301 until something ends it
  });

  it('a web sign-in reset, an ended admin row and a suspended staff row each revoke every live session', async () => {
    await seedOrg();
    const one = await webAdmin('supervisor', listed({}));
    const t1 = await one.signIn(), t2 = await one.signIn();
    const reset = await resetWebSignIn(db, by(f.actor), one.a.admin_id, 'laptop lost', randomUUID());
    if (!reset.ok) throw new Error(reset.code);
    for (const t of [t1, t2]) expect(await authenticate(db, H(t.session_token), later(1))).toBeNull();
    expect(await sessionStates(one.s)).toEqual([SESSION_STATE.revoked, SESSION_STATE.revoked]);
    await consumeSignInLink(db, reset.link_token, 'a new long password', NOW, null);
    const t3 = await signInWeb(db, `admin${mail}@example.test`, 'a new long password', NOW);
    if (!t3.ok) throw new Error(t3.code);
    expect(await moveStaff(db, by(f.actor), one.s, STAFF_STATE.suspended, { code: AUDIT_REASON.other, text: 'investigation' })).toMatchObject({ ok: true });
    expect(await authenticate(db, H(t3.session_token), later(1))).toBeNull();
    const two = await webAdmin('supervisor', listed({}));
    const t4 = await two.signIn();
    expect(await endAdmin(db, by(f.actor), two.a.admin_id, 'left', randomUUID())).toMatchObject({ ok: true });
    expect(await authenticate(db, H(t4.session_token), later(1))).toBeNull();
  });

  it('phone: E34 code, E01 activate, 30-day session, PIN unlock and its lock, E33 rebinds the same phone; nothing secret is stored in clear', async () => {
    await seedOrg();
    const w = await activeStaff();
    await grantRole(db, by(f.actor), { staff_ref: w, role_ref: f.role, valid_from: null, valid_to: null, reason_text: 'guard', request_id: randomUUID() });
    const phone = (await db.query('select phone from staff where staff_id = $1', [w])).rows[0].phone as string;
    const ops = by(f.actor, 'ops_head');
    expect(await issuePhoneActivation(db, ops, w, ' ', randomUUID())).toEqual({ ok: false, code: 'reason_required' });
    expect(await issuePhoneActivation(db, ops, await newStaff(), 'too early', randomUUID())).toEqual({ ok: false, code: 'staff_not_approved' });
    const code = async (why: string) => { const c = await issuePhoneActivation(db, ops, w, why, randomUUID()); if (!c.ok) throw new Error(c.code); return c.activation_code; };
    const dev = randomUUID(), V = 'pin-verifier-from-the-phone-0001';
    const act = (c: string, o: Partial<{ phone: string; device_id: string }> = {}) => activatePhone(db, {
      activation_code: c, phone: o.phone ?? phone, pin_verifier: V, attestation_token: null,
      device: { device_id: o.device_id ?? dev, platform: 1, model: 'test phone', app_version: '1.0.0', language: 'en' } }, NOW);
    const c1 = await code('first invite');
    expect(await act(c1, { phone: '+910000000000' })).toEqual({ ok: false, code: 'link_invalid' }); // never says which part was wrong
    const a1 = await act(c1);
    if (!a1.ok) throw new Error(a1.code);
    expect(await act(c1)).toEqual({ ok: false, code: 'link_invalid' });                                // once only
    expect(a1.expires_at).toBe(later(30 * 1440));
    expect(await authenticate(db, H(a1.session_token), later(1))).toEqual({ staff_ref: w, role: 'field_worker', device_ref: dev });
    expect(await authenticate(db, H(a1.session_token), later(30 * 1440 + 1))).toBeNull();               // 30 days, never slid
    const at = later(30 * 1440 + 2);
    const un = (v: string, key = a1.device_key) => unlockPhone(db, { device_ref: dev, device_key: key, pin_verifier: v }, at);
    expect(await un(V, 'not-the-device-key')).toEqual({ ok: false, code: 'bad_credentials' });
    const u1 = await un(V);
    if (!u1.ok) throw new Error(u1.code);
    expect(await authenticate(db, H(u1.session_token), at)).toMatchObject({ device_ref: dev });
    for (let i = 0; i < 5; i++) expect(await un(`wrong-verifier-number-${i}-xx`)).toEqual({ ok: false, code: 'bad_credentials' });
    expect(await un(V)).toEqual({ ok: false, code: 'locked' });
    const c2 = await code('forgot PIN');                                                                // E34: supersedes the locked PIN
    expect(await authenticate(db, H(u1.session_token), at)).toBeNull();                                 // and revokes the session
    const a2 = await act(c2);                                                                           // the same, still bound phone
    if (!a2.ok) throw new Error(a2.code);
    const lost = await resetDevice(db, ops, dev, 'phone lost', randomUUID());                           // E33
    if (!lost.ok) throw new Error(lost.code);
    expect(await authenticate(db, H(a2.session_token), later(1))).toBeNull();
    expect((await db.query('select state from device where device_id = $1', [dev])).rows[0].state).toBe(DEVICE_STATE.retired);
    expect(await resetDevice(db, ops, dev, 'again', randomUUID())).toEqual({ ok: false, code: 'not_bound' });
    const a3 = await act(lost.activation_code);                                                         // found again: binds once more
    if (!a3.ok) throw new Error(a3.code);
    expect((await db.query('select state from device where device_id = $1', [dev])).rows[0].state).toBe(DEVICE_STATE.registered);
    expect(await act(await code('new phone'), { device_id: randomUUID() })).toEqual({ ok: false, code: 'device_bound' }); // E33 first
    const w2 = await activeStaff();
    await grantRole(db, by(f.actor), { staff_ref: w2, role_ref: f.role, valid_from: null, valid_to: null, reason_text: 'guard', request_id: randomUUID() });
    const c5 = await issuePhoneActivation(db, ops, w2, 'first invite', randomUUID());
    if (!c5.ok) throw new Error(c5.code);
    const phone2 = (await db.query('select phone from staff where staff_id = $1', [w2])).rows[0].phone as string;
    expect(await act(c5.activation_code, { phone: phone2 })).toEqual({ ok: false, code: 'device_taken' });
    const secrets = [c1, c2, lost.activation_code, c5.activation_code, a1.device_key, a2.device_key, a3.device_key, a1.session_token, u1.session_token, a3.session_token, V];
    const dump = JSON.stringify((await db.query(`select (select json_agg(x) from session x) as s, (select json_agg(x) from credential x) as c,
      (select json_agg(x) from device x) as d, (select json_agg(x) from audit_entry x) as a`)).rows);
    for (const x of secrets) expect(dump).not.toContain(x);
  });

  it('places: postBranch and staffPlaces (the C09 Ports.places reads)', async () => {
    expect(await postBranch(db, f.post)).toEqual({ branch_ref: f.branch });
    expect(await postBranch(db, randomUUID())).toBeNull();
    const s = await newStaff({ home_branch_ref: f.branch });
    expect(await staffPlaces(db, s)).toEqual({ branch_refs: [f.branch], post_refs: [] });
    expect(await staffPlaces(db, randomUUID())).toBeNull();
  });
});
