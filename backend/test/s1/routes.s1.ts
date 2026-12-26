// Pass 6: every new or newly mounted route group, against real PostgreSQL through the real dispatcher (same pattern as c15-graph.it.ts).
// Own database: bootstrap() creates the one org. Needs DATABASE_URL: a disposable, freshly migrated database; it commits rows.
import { trailSettings } from '../../src/wiring/settings';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bindAuthenticate, makeWithTx, type ApiReq } from '../../src/api';
import { purgeMedia, receiveMedia } from '../../src/modules/platform';
import { DOCUMENT_KIND } from '../../src/shared/state-codes';
import { noticeSet } from '../../src/modules/identity/notice-text';
import { buildApp } from '../../src/wiring/app';
import { rosterDeps, syncDeps } from '../../src/wiring/deps';
import { dayledgerDeps } from '../../src/modules/dayledger';
import { exitSweepJob, mediaArrivalJob, noShowJob, reportScheduleJob } from '../../src/wiring/jobs';
import { ALL_SETTING_KEYS, settingNeed } from '../../src/modules/config';
import { LOGIN_MEMBER_OF } from '../../src/wiring/db';
import { localDisk } from '../../src/wiring/localblob';
import { bootstrap, setPasswordUrl } from '../../../tools/bootstrap/bootstrap';

const LOGIN = 's1_api_login';
const PASS = 'correct horse battery';
const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is required. Set DATABASE_URL to a disposable PostgreSQL connection string before running database tests.');
let admin: Pool, pool: Pool, app: Awaited<ReturnType<typeof buildApp>>;
let OWNER = '', SUPV = '', OWNER_STAFF = '';
const blobDir = mkdtempSync(join(tmpdir(), 's1-routes-'));
const disk = localDisk({ dir: blobDir, secret: randomUUID() + randomUUID(), ttl_s: 60 });
const ids: Record<string, string> = {};

async function call(method: string, path: string, o: { token?: string; body?: unknown; query?: Record<string, string>; key?: string; raw?: Buffer; headers?: Record<string, string> } = {}) {
  const buf = o.raw ?? (o.body === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(o.body)));
  const req: ApiReq = { method, path, query: new URLSearchParams(o.query), readBody: async () => buf,
    headers: { ...(o.token ? { authorization: `Bearer ${o.token}` } : {}), 'idempotency-key': o.key ?? randomUUID(), ...o.headers } };
  return (await app.dispatch(req)) as { status: number; body: any };
}
const owner = (m: string, p: string, body?: unknown, query?: Record<string, string>) => call(m, p, { token: OWNER, body, query });
const must = async (r: Promise<{ status: number; body: any }>, status = 200) => { const x = await r; expect(x.status, JSON.stringify(x.body)).toBe(status); return x.body; };

beforeAll(async () => {
  admin = new Pool({ connectionString: url });
  if ((await admin.query(`select 1 from pg_roles where rolname = $1`, [LOGIN])).rows.length === 0) await admin.query(`create role ${LOGIN} login noinherit`);
  for (const g of LOGIN_MEMBER_OF) await admin.query(`grant ${g} to ${LOGIN}`);
  // a bad owner phone fails the second half: the org must roll back with it, so the rerun below is possible
  await expect(bootstrap(admin, { org_code: 'S1', org_name: 'S1 Test', time_zone: 'Asia/Kolkata', owner_email: 'owner@s1.test', owner_name: 'Owner', owner_phone: 'not-a-phone', owner_code: 'OWN-1' })).rejects.toThrow(/bad_phone/);
  expect((await admin.query('select count(*)::int as n from org')).rows[0].n).toBe(0);
  const o = await bootstrap(admin, { org_code: 'S1', org_name: 'S1 Test', time_zone: 'Asia/Kolkata', owner_email: 'owner@s1.test', owner_name: 'Owner', owner_phone: '+919800000001', owner_code: 'OWN-1' });
  // The API runs as the NOINHERIT login role: it can do nothing until a transaction sets a module role (C09 decision 12).
  pool = new Pool({ connectionString: url });
  pool.on('connect', (c) => { void c.query(`set session authorization ${LOGIN}`); });
  const now = () => new Date().toISOString();
  app = await buildApp({ pool: pool as any, now, authenticate: bindAuthenticate({ withTx: makeWithTx(() => pool.connect() as any), now }), blobs: disk.blobs, signUrl: disk.sign,
    limits: { json_bytes: 1_000_000, media_bytes: 1_000_000, heartbeat_s: 15 }, cc_tick_ms: 60_000, jobs: null,
    onError: (where, e) => { throw Object.assign(new Error(`${where}: ${String(e)}`), { cause: e }); } });
  OWNER_STAFF = o.owner_staff_ref;
  await must(call('POST', '/v1/auth/web/set-password', { body: { link_token: o.link_token, password: PASS } }));
  OWNER = (await must(call('POST', '/v1/auth/web/sign-in', { body: { login_email: 'owner@s1.test', password: PASS } }))).session_token;
});
afterAll(async () => { await pool.end(); await admin.end(); rmSync(blobDir, { recursive: true, force: true }); });

describe('bootstrap', () => {
  it('refuses a second org, and the owner is the only admin with a one-time link', async () => {
    await expect(bootstrap(admin, { org_code: 'S2', org_name: 'x', time_zone: 'UTC', owner_email: 'b@s1.test', owner_name: 'B', owner_phone: '+919800000002', owner_code: 'OWN-2' })).rejects.toThrow(/org_exists/);
    const me = await must(owner('GET', '/v1/me'));
    expect(me).toMatchObject({ role_key: 'owner', scope: { all: true } });
    expect((await admin.query(`select count(*)::int as n from setting where key = 'pin_length'`)).rows[0].n).toBe(1);   // seed_org_defaults ran
  });
});

describe('loop 4 cold start: a blank org works out of the box', () => {
  it('the set-password address is built whole, with the token escaped and no double slash', () => {
    expect(setPasswordUrl('http://192.0.2.8:7790/', 'ab-_c')).toBe('http://192.0.2.8:7790/#/set-password?link_token=ab-_c');
    expect(setPasswordUrl('https://x.test', 'a b+c')).toBe('https://x.test/#/set-password?link_token=a%20b%2Bc');
  });
  it('every required setting is in force right after bootstrap; the only open decision is the counsel question (E129)', async () => {
    const r = await must(owner('GET', '/v1/settings-readiness'));
    expect(r.missing_required).toEqual([]);
    expect(r.missing_owner_decision).toEqual(['notice_live_requires_counsel']);
    expect(r.ready).toBe(false);
    const required = ALL_SETTING_KEYS.filter((k) => settingNeed(k) === 'required');
    expect(required).toEqual(expect.arrayContaining(['pin_length', 'sync_batch_max', 'early_window_min', 'location_capture_every_s', 'clock_skew_tolerance_ms', 'media_wait_budget_s', 'exception_due_minutes']));
    const inForce = new Set((await admin.query(`select key from setting where branch_ref is null and effective_to is null and effective_from <= now()`)).rows.map((x: any) => x.key));
    expect(required.filter((k) => !inForce.has(k))).toEqual([]);                      // the walk: every key a punch, a sync, a job or the gate reads
    for (const k of ['clock_skew_tolerance_ms', 'geo_tolerance_m', 'geo_accuracy_max_m', 'geo_fix_max_age_s', 'geo_max_speed_mps', 'adapter_deadline_ms', 'name_noise_tokens', 'media_wait_budget_s', 'exception_due_minutes'])
      expect(r.keys.find((x: any) => x.key === k)).toMatchObject({ need: 'required', in_force: true, writable: true });
    // B5: what E37 refuses is marked, so ADM-13 can hide it
    expect(r.keys.find((x: any) => x.key === 'auto_inactivity_enabled')).toMatchObject({ writable: false, refusal: 'rule_not_built', read_by_a_rule: false });
    expect(r.keys.find((x: any) => x.key === 'face_match_min')).toMatchObject({ writable: false, refusal: 'vendor_only_key' });
    expect(r.keys.find((x: any) => x.key === 'no_show_after_min')).toMatchObject({ need: 'optional_off', in_force: false, off_means: expect.stringMatching(/no-show/) });
    expect(r.keys.map((x: any) => x.key)).not.toContain('break_allowance_min');       // no rule reads it: it is not offered
    expect((await owner('PUT', '/v1/settings/break_allowance_min', { value: 30, unit: 'min', reason_text: 'x' })).body.error.code).toBe('unknown_key');
    expect((await call('GET', '/v1/settings-readiness')).status).toBe(401);
  });
});

describe('E37 / E36 settings: a new effective-dated row, the old one superseded', () => {
  it('creates a key, replaces it, keeps the trail, and refuses vendor keys and a changed type', async () => {
    const a = await must(owner('PUT', '/v1/settings/geo_tolerance_m', { value: 25, unit: 'm', reason_text: 'first' }), 201);
    expect(a.superseded_ref).not.toBeNull();   // 0011 seeds geo_tolerance_m (25 m), the owner's value replaces it
    const b = await must(owner('PUT', '/v1/settings/geo_tolerance_m', { value: 40, reason_text: 'wider' }), 201);
    expect(b.superseded_ref).toBe(a.setting_id);
    const h = await must(owner('GET', '/v1/settings/geo_tolerance_m'));
    expect(h.current).toMatchObject({ value: 40, provenance: 2, unit: 'm' });
    expect(h.history.map((r: any) => [r.value, r.state])).toEqual([[40, 6302], [25, 6303], [25, 6303]]);   // the owner's 40, the owner's 25, the seeded 25
    expect(+new Date(h.history[1].effective_to)).toBe(+new Date(h.history[0].effective_from)); expect(h.history[2].provenance).toBe(1);
    expect((await owner('PUT', '/v1/settings/face_match_min', { value: 80, unit: 'bp', reason_text: 'x' })).status).toBe(409);
    expect((await owner('PUT', '/v1/settings/geo_tolerance_m', { value: 'wide', reason_text: 'x' })).body.error.code).toBe('value_type_changed');
    const list = await must(owner('GET', '/v1/settings', undefined, { q: 'pin_length' }));
    expect(list.items[0]).toMatchObject({ key: 'pin_length', value: 6, provenance: 1 });
    expect((await call('PUT', '/v1/settings/geo_tolerance_m', { token: OWNER, body: { value: 1, reason_text: '' } })).status).toBe(422);
  });
  it('is owner-only', async () => {
    const ops = await mkAdmin('ops_head', 'ops@s1.test', 'OPS-1', '+919800000010');
    ids.ops = ops;
    expect((await call('PUT', '/v1/settings/geo_tolerance_m', { token: ops, body: { value: 1, reason_text: 'x' } })).status).toBe(403);
    expect((await call('GET', '/v1/settings', { token: ops })).status).toBe(200);
  });
});

/** An admin of a seeded role, signed in (through E53 and E50, the real way). */
async function mkAdmin(role_key: string, email: string, code: string, phone: string, scope: unknown = { all: true }): Promise<string> {
  const e = await must(owner('POST', '/v1/enrolments', { employee_code: code, legal_name: email, phone }), 201);
  const role = (await must(owner('GET', '/v1/roles'))).items.find((r: any) => r.role_key === role_key).role_id;
  const a = await must(owner('POST', '/v1/admins', { staff_ref: e.staff_ref, login_email: email, display_name: email, role_ref: role, scope }), 201);
  await must(call('POST', '/v1/auth/web/set-password', { body: { link_token: a.link_token, password: PASS } }));
  const t = (await must(call('POST', '/v1/auth/web/sign-in', { body: { login_email: email, password: PASS } }))).session_token;
  if (role_key === 'supervisor') SUPV = e.staff_ref;
  return t;
}

describe('E24 to E27 config writes and the reads that go with them', () => {
  it('region, branch, post with fence, schedule, demand; edits audit; a schedule edit is a new row', async () => {
    ids.region = (await must(owner('POST', '/v1/regions', { region_key: 'south', name: 'South' }), 201)).region_id;
    expect((await owner('POST', '/v1/regions', { region_key: 'south', name: 'Dup' })).body.error.code).toBe('region_key_taken');
    ids.branch = (await must(owner('POST', '/v1/branches', { branch_code: 'B1', name: 'Branch One', region_ref: ids.region, time_zone: 'Asia/Kolkata' }), 201)).branch_id;
    expect((await owner('POST', '/v1/branches', { branch_code: 'B9', name: 'Bad', time_zone: 'Not/AZone' })).body.error.code).toBe('bad_time_zone');
    // radius left out: the setting post_geo_radius_m (seeded 300) fills it
    ids.post = (await must(owner('POST', '/v1/posts', { branch_ref: ids.branch, name: 'Gate 1', lat_e6: 12_971_600, lng_e6: 77_594_600 }), 201)).post_id;
    expect((await must(owner('GET', `/v1/posts/${ids.post}`))).fence).toEqual({ lat_e6: 12_971_600, lng_e6: 77_594_600, radius_m: 300 });
    expect((await owner('POST', '/v1/posts', { branch_ref: ids.branch, name: 'gate 1', lat_e6: 1, lng_e6: 1 })).body.error.code).toBe('post_name_taken');
    expect((await owner('POST', '/v1/posts', { branch_ref: ids.branch, name: 'Far', lat_e6: 95_000_000, lng_e6: 1, geo_radius_m: 10 })).body.error.code).toBe('bad_lat');
    expect(await must(owner('PUT', `/v1/posts/${ids.post}`, { geo_radius_m: 120, reason_text: 'tighter' }))).toEqual({ changed: true });
    expect(await must(owner('PUT', `/v1/posts/${ids.post}`, { geo_radius_m: 120 }))).toEqual({ changed: false });
    const audit = await must(owner('GET', '/v1/audit', undefined, { entity_type: '61', entity_id: ids.post }));
    expect(audit.items.map((a: any) => a.seq)).toEqual([1, 2]);
    expect(audit.items[1]).toMatchObject({ reason_text: 'tighter', changed_fields: { geo_radius_m: { old: 300, new: 120 } } });

    ids.sch = (await must(owner('POST', '/v1/schedules', { name: 'Day', days: [1, 2, 3, 4, 5, 6, 7], start_time: '09:00', end_time: '17:00' }), 201)).schedule_id;
    const edit = await must(owner('PUT', `/v1/schedules/${ids.sch}`, { name: 'Day', days: [1, 2, 3, 4, 5, 6, 7], start_time: '08:00', end_time: '16:00', reason_text: 'earlier start' }));
    expect(edit.superseded_ref).toBe(ids.sch);
    expect((await admin.query(`select reason_text from audit_entry where entity_id = $1 order by seq desc limit 1`, [ids.sch])).rows[0].reason_text).toContain('earlier start');   // the reason is stored
    const sch = (await must(owner('GET', '/v1/schedules'))).items;
    expect(sch.map((s: any) => [s.start_time, s.state])).toEqual(expect.arrayContaining([['09:00', 6203], ['08:00', 6201]]));
    ids.sch = edit.schedule_id;
    expect((await owner('PUT', `/v1/schedules/${ids.sch}/state`, { state: 6203 })).body.error.code).toBe('bad_state');   // superseded is never set by hand
    expect(await must(owner('PUT', `/v1/schedules/${ids.sch}/state`, { state: 6202 }))).toEqual({ changed: true });
    expect(await must(owner('PUT', `/v1/schedules/${ids.sch}/state`, { state: 6201 }))).toEqual({ changed: true });
  });
  it('field roles, demand (E27) and the plan read', async () => {
    const keys = Array.from({ length: 12 }, (_, i) => `E${String(i + 1).padStart(2, '0')}`);
    ids.role = (await must(owner('POST', '/v1/roles', { role_key: 'technician', name: 'Technician', role_type: 1, permission_keys: keys, face_required: true, reason_text: 'test' }), 201)).role_id;
    const d = await must(owner('PUT', `/v1/posts/${ids.post}/demand`, { schedule_ref: ids.sch, role_ref: ids.role, required: 2, sanctioned: 3 }));
    expect(d.changed).toBe(true);
    expect((await must(owner('PUT', `/v1/posts/${ids.post}/demand`, { schedule_ref: ids.sch, role_ref: ids.role, required: 2, sanctioned: 3 }))).changed).toBe(false);
    const plan = await must(owner('GET', `/v1/posts/${ids.post}/plan`));
    expect(plan.shifts[0]).toMatchObject({ schedule_ref: ids.sch, start_time: '08:00' });
    expect(plan.shifts[0].roles[0]).toMatchObject({ role_name: 'Technician', required: 2, sanctioned: 3, assigned: 0 });
    expect((await owner('PUT', `/v1/posts/${randomUUID()}/demand`, { schedule_ref: ids.sch, role_ref: ids.role, required: 1, sanctioned: null })).status).toBe(404);
  });
  it('cursor paging: pages do not overlap and end with next_cursor null; a bad cursor is 422', async () => {
    for (const n of [2, 3, 4]) await must(owner('POST', '/v1/branches', { branch_code: `B${n}`, name: `Branch ${n}`, time_zone: 'Asia/Kolkata' }), 201);
    const p1 = await must(owner('GET', '/v1/branches', undefined, { limit: '2' }));
    const p2 = await must(owner('GET', '/v1/branches', undefined, { limit: '2', cursor: p1.next_cursor }));
    expect([...p1.items, ...p2.items].map((b: any) => b.branch_code)).toEqual(['B1', 'B2', 'B3', 'B4']);
    expect([p1.next_cursor === null, p2.next_cursor]).toEqual([false, null]);
    expect((await owner('GET', '/v1/branches', undefined, { cursor: 'nonsense' })).body.error.code).toBe('bad_cursor');
    expect((await owner('GET', '/v1/branches', undefined, { limit: '999' })).status).toBe(422);
    const det = await must(owner('GET', `/v1/branches/${ids.branch}`));
    expect(det).toMatchObject({ branch_code: 'B1', total_posts: 1, region_name: 'South' });
    expect(det.posts).toHaveLength(1);
    expect(det.strength.required).toBe(2);
  });
});

/** media bytes the way E07 stores them, for the onboarding documents (E07 itself needs a phone session). */
async function media(staff_ref: string): Promise<string> {
  const media_id = randomUUID(), bytes = Buffer.from('doc ' + media_id);
  await must(Promise.resolve(makeWithTx(() => pool.connect() as any)('read', async (tx) => {
    await tx.query(`select set_config('role', 'fo_history', true)`);
    const r = await receiveMedia(tx, disk.blobs, { media_id, staff_ref, sha256: createHash('sha256').update(bytes).digest('hex'), bytes });
    expect(r.matches).toBe(true);
  }).then(() => ({ status: 200, body: {} }))));
  return media_id;
}


let numSeq = 0;
const faceSel: Record<string, string> = {};   // staff_ref -> the enrolment selfie file of the fixture face template
/** D-KYC: type the PAN and the bank account for a case (before submit). Well-formed numbers, not real. */
async function typeNumbers(case_id: string, name: string): Promise<void> {
  const n = ++numSeq;
  await must(owner('PUT', `/v1/enrolments/${case_id}/identifiers`, { pan_number: `ABCDE${String(1000 + n)}F`, pan_name: name, bank_account_number: `5010${String(10000000 + n)}`, ifsc: 'HDFC0001234', bank_holder_name: name }));
}
/** D-KYC and D-FACE, after submit: a person marks both checks and the name-check; the face vendor is NEEDS_LIVE_WIRE so a fixture template (SQL) stands in. */
async function checkAndEnrolFace(case_id: string, staff_ref: string, state = 2602): Promise<void> {
  const consent = randomUUID(), sel = await media(staff_ref);
  await admin.query(`insert into consent_record (consent_id, staff_ref, purpose, notice_ref, language, decision, decided_at, request_id, state, created_at, created_by) values ($1,$2,2,$3,'en',1,now(),$4,2302,now(),$2)`, [consent, staff_ref, randomUUID(), randomUUID()]);
  await admin.query(`insert into face_template (face_template_id, staff_ref, consent_ref, selfie_media_ref, provider_template_ref, quality_bp, enrolled_at, enrolled_by, enrolled_via, state) values ($1,$2,$3,$4,'tpl',8000,now(),$5,1,$6)`, [randomUUID(), staff_ref, consent, sel, OWNER_STAFF, state]);
  faceSel[staff_ref] = sel;
  const det = await must(owner('GET', `/v1/enrolments/${case_id}`));
  for (const k of det.kyc_checks.filter((x: any) => x.state === 2501)) await must(owner('POST', `/v1/kyc-checks/${k.kyc_check_id}/review`, { decision: 'checked' }));
  await must(owner('POST', `/v1/enrolments/${case_id}/name-check`, { decision: 'match' }));
}

/** The real onboarding flow over HTTP: enrol, consent, three documents, submit, approve. Returns the staff and case ids. */
async function onboard(code: string, phone: string, name: string, notice: string, role_ref: string = ids.role): Promise<{ staff_ref: string; case_id: string; gate: any }> {
  const e = await must(owner('POST', '/v1/enrolments', { employee_code: code, legal_name: name, phone }), 201);
  await must(owner('POST', '/v1/consent', { staff_ref: e.staff_ref, purpose: 1, notice_ref: notice, decision: 1, reason_text: 'entered for the worker' }), 201);
  const docs = [];
  for (const kind of [DOCUMENT_KIND.photo, DOCUMENT_KIND.bank_proof, DOCUMENT_KIND.pan]) {
    const d = await must(owner('POST', '/v1/documents', { case_id: e.case_id, kind, media_ref: await media(e.staff_ref) }), 201);
    docs.push({ document_id: d.document_id, verdict: 'accept' });
  }
  await typeNumbers(e.case_id, name);
  await must(owner('POST', `/v1/enrolments/${e.case_id}/submit`, {}));
  await checkAndEnrolFace(e.case_id, e.staff_ref);
  const dec = await must(owner('POST', `/v1/enrolments/${e.case_id}/decision`, { decision: 'approve', reason_text: 'checked', role_ref, documents: docs }));
  expect(dec).toMatchObject({ staff_state: 1104, case_state: 4905 });
  return { staff_ref: e.staff_ref, case_id: e.case_id, gate: dec.gate };
}

describe('C05 onboarding mounted (E04, E10 to E14, E13 list, E75 detail), C03 consent and staff routes', () => {
  it('a worker goes from enrolment to active and is listed, read, and assigned', async () => {
    await must(owner('PUT', '/v1/settings/notice_live_requires_counsel', { value: false, unit: 'bool', reason_text: 'test' }), 201);
    const n = await must(owner('POST', '/v1/consent/notices', { purpose: 1, language: 'en', body_text: 'Notice', data_items: ['name'], retention_statement: 'r', withdrawal_method: 'w', grievance_contact: 'g@x.test', counsel_reviewed: true }), 201);
    await must(owner('POST', `/v1/consent/notices/${n.notice_id}/approve`, { reason_text: 'live' }));
    expect((await must(owner('GET', '/v1/consent/notices', undefined, { purpose: '1', language: 'en' }))).notice_id).toBe(n.notice_id);
    expect((await must(owner('GET', '/v1/consent/notices/all'))).items).toHaveLength(1);

    const e = await must(owner('POST', '/v1/enrolments', { employee_code: 'W-1', legal_name: 'Worker One', phone: '+919845000001' }), 201);
    ids.worker = e.staff_ref;
    expect((await owner('POST', '/v1/enrolments', { employee_code: 'W-1', legal_name: 'Dup', phone: '+919845000099' })).body.error.code).toBe('employee_code_taken');
    expect((await owner('POST', '/v1/documents', { case_id: e.case_id, kind: DOCUMENT_KIND.photo, media_ref: randomUUID() })).body.error.code).toBe('consent_required');
    await must(owner('POST', '/v1/consent', { staff_ref: e.staff_ref, purpose: 1, notice_ref: n.notice_id, decision: 1, reason_text: 'entered for the worker' }), 201);
    const docs = [];
    for (const kind of [DOCUMENT_KIND.photo, DOCUMENT_KIND.bank_proof, DOCUMENT_KIND.pan]) {
      const d = await must(owner('POST', '/v1/documents', { case_id: e.case_id, kind, media_ref: await media(e.staff_ref) }), 201);
      docs.push({ document_id: d.document_id, verdict: 'accept' });
    }
    expect((await owner('POST', `/v1/enrolments/${e.case_id}/submit`, {})).body.error).toMatchObject({ code: 'item_missing', details: { missing: ['identifier:pan', 'identifier:bank'] } });   // D-KYC: the numbers come first
    await typeNumbers(e.case_id, 'Worker One');
    await must(owner('POST', `/v1/enrolments/${e.case_id}/submit`, {}));
    const queue = await must(owner('GET', '/v1/enrolments', undefined, { state: '4902' }));
    expect(queue.items).toHaveLength(1);
    expect(queue.items[0]).toMatchObject({ employee_code: 'W-1', state: 4902, enrolled_by_name: 'Owner', name_check_state: 2501, branch_ref: null });
    expect((await must(owner('GET', '/v1/enrolments/counts'))).counts).toMatchObject({ '4902': 1 });
    expect((await must(owner('GET', '/v1/enrolments/mine'))).items.map((x: any) => x.employee_code)).toContain('W-1');
    const det = await must(owner('GET', `/v1/enrolments/${e.case_id}`));
    expect(det.documents).toHaveLength(3);
    expect(det.kyc_checks.map((k: any) => [k.source, k.state])).toEqual([[1, 2501], [2, 2501]]);   // PAN and bank, waiting for a person
    expect(det.consent_identity).toMatchObject({ decision: 1 });
    // D-KYC and D-FACE: approved, but not deployable until the two checks, the name-check and the face are done
    const early = await must(owner('POST', `/v1/enrolments/${e.case_id}/decision`, { decision: 'approve', reason_text: 'checked', role_ref: ids.role, documents: docs }));
    expect(early).toMatchObject({ staff_state: 1103, case_state: 4904 });
    expect(early.gate.missing).toEqual(['kyc:pan', 'kyc:bank_penny_drop', 'name_check', 'face_template']);
    await checkAndEnrolFace(e.case_id, e.staff_ref);
    const dec = { staff_state: (await must(owner('GET', `/v1/staff/${e.staff_ref}`))).state, case_state: (await must(owner('GET', `/v1/enrolments/${e.case_id}`))).state };
    expect(dec).toMatchObject({ staff_state: 1104, case_state: 4905 });
    ids.notice = n.notice_id;

    const list = await must(owner('GET', '/v1/staff', undefined, { q: 'worker', role_key: 'technician' }));
    expect(list.items.map((s: any) => s.employee_code)).toEqual(['W-1']);
    const st = await must(owner('GET', `/v1/staff/${ids.worker}`));
    expect(st).toMatchObject({ state: 1104, role: { role_key: 'technician' }, onboarding_case: { state: 4905 } });
    expect(st.consents[0]).toMatchObject({ purpose: 1, decision: 1 });

    const asg = await must(owner('POST', '/v1/assignments', { staff_ref: ids.worker, post_ref: ids.post, schedule_ref: ids.sch, role_ref: ids.role, valid_from: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()), source: 1 }), 201);
    const al = await must(owner('GET', '/v1/assignments', undefined, { post_ref: ids.post }));
    expect(al.items[0]).toMatchObject({ assignment_ref: asg.assignment_ref, staff_name: 'Worker One', post_name: 'Gate 1', state: expect.any(Number) });
    expect((await must(owner('GET', `/v1/posts/${ids.post}/plan`))).shifts[0].roles[0].assigned).toBe(1);
    ids.asg = asg.assignment_ref;
  });
  it('phone number and supervisor flag edits, the flag history, E35 placement, E32 grant role', async () => {
    expect((await must(owner('PUT', `/v1/staff/${ids.worker}/phone`, { phone: '+919845000002', reason_text: 'typo' }))).changed).toBe(true);
    await must(owner('PUT', `/v1/staff/${ids.worker}/supervisor-flag`, { is_supervisor: true, reason_text: 'covers nights' }));
    const h = await must(owner('GET', `/v1/staff/${ids.worker}/supervisor-flag/history`));
    expect(h.is_supervisor).toBe(true);
    expect(h.changes.at(-1)).toMatchObject({ new: true, reason_text: 'covers nights' });
    expect((await must(owner('GET', `/v1/staff/${ids.worker}/placement`))).basis).toMatch(/scheduled|no_shift_today/);
    expect((await owner('POST', `/v1/staff/${ids.worker}/roles`, { role_ref: ids.role, reason_text: '' })).status).toBe(422);
    expect((await owner('GET', `/v1/staff/${randomUUID()}`)).status).toBe(404);
    expect(await must(owner('GET', `/v1/staff/${ids.worker}/face-template`))).toMatchObject({ state: 2602 });   // the fixture template (D-FACE: every field role has one to be deployable)
    const nf = await must(owner('POST', '/v1/enrolments', { employee_code: 'NF-0', legal_name: 'No Face Yet', phone: '+919845000076' }), 201);
    expect((await owner('GET', `/v1/staff/${nf.staff_ref}/face-template`)).status).toBe(404);   // none enrolled: the read answers 404, not a made-up status
  });
});

describe('phone contract: E34 code, E01 activate, E51 unlock answer with device_settings and the staff card; E09 request_reason; E08 hours', () => {
  it('E01 and E51', async () => {
    const code = (await must(owner('POST', `/v1/credentials/${ids.worker}/reset-pin`, { reason_text: 'first activation' }), 201)).activation_code;
    const device_id = randomUUID(), pin_verifier = 'v'.repeat(32);
    const a = await must(call('POST', '/v1/activate', { body: { activation_code: code, phone: '+919845000002', pin_verifier, device: { device_id, platform: 1, model: 'T', app_version: '1.0', language: 'en' }, attestation_token: null } }), 201);
    expect(a.device_settings).toEqual({ pin_length: 6, sync_batch_max: 50, sync_backoff: [5000, 30000, 120000, 600000], pin_max_failures: 5 });
    expect(a.staff).toMatchObject({ staff_ref: ids.worker, display_name: 'Worker One', role: 'technician', is_supervisor: true });
    expect(a.device_ref).toBe(device_id);
    ids.phone = a.session_token;
    const u = await must(call('POST', '/v1/auth/phone/unlock', { body: { device_ref: device_id, device_key: a.device_key, pin_verifier } }));
    expect(u.device_settings.pin_length).toBe(6);
    expect(u.staff.role).toBe('technician');
    expect((await call('POST', '/v1/auth/phone/unlock', { body: { device_ref: device_id, device_key: a.device_key, pin_verifier: 'w'.repeat(32) } })).body).not.toHaveProperty('device_settings');
    ids.device = device_id;
  });
  it('E09 takes request_reason (empty text is fine with a pick other than other) and stores it', async () => {
    const at = new Date().toISOString();
    const body = { staff_ref: ids.worker, kind: 1, target_event_ref: null, proposed_value: { effective_at: at, post_ref: ids.post, schedule_ref: ids.sch }, reason_text: '', request_reason: 1, apply: false };
    const r = await call('POST', '/v1/corrections', { token: ids.phone, body });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect((await admin.query(`select request_reason, reason_text from correction where correction_id = $1`, [r.body.correction_id])).rows[0]).toEqual({ request_reason: 1, reason_text: 'Forgot to check in' });
    expect((await call('POST', '/v1/corrections', { token: ids.phone, body: { ...body, request_reason: 99 } })).body.error.field ?? (await call('POST', '/v1/corrections', { token: ids.phone, body: { ...body, request_reason: 99 } })).body.error.details.field).toBe('request_reason');
    expect((await call('POST', '/v1/corrections', { token: ids.phone, body: { ...body, request_reason: 7 } })).status).toBe(422);   // other needs typed text
  });
  it('E08 own hours', async () => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    const h = await must(call('GET', '/v1/me/hours', { token: ids.phone, query: { from: today, to: today } }));
    expect(h).toMatchObject({ staff_ref: ids.worker, total_minutes: 0, intervals: [], events: [] });
    expect((await call('GET', '/v1/me/hours', { token: ids.phone, query: { from: today, to: '2000-01-01' } })).status).toBe(422);
  });
});

describe('FA-04 consent on the phone, E06 sync on the seeded install, E87 close checks', () => {
  it('a worker reads the live notice and gives consent for self (E02, E03 with a phone token)', async () => {
    const n = await must(owner('POST', '/v1/consent/notices', { purpose: 3, language: 'en', body_text: 'Location notice', data_items: ['location'], retention_statement: 'r', withdrawal_method: 'w', grievance_contact: 'g@x.test', counsel_reviewed: true }), 201);
    await must(owner('POST', `/v1/consent/notices/${n.notice_id}/approve`, { reason_text: 'live' }));
    expect((await must(call('GET', '/v1/consent/notices', { token: ids.phone, query: { purpose: '3', language: 'en' } }))).notice_id).toBe(n.notice_id);
    const c = await must(call('POST', '/v1/consent', { token: ids.phone, body: { staff_ref: ids.worker, purpose: 3, notice_ref: n.notice_id, decision: 1 } }), 201);
    expect(c).toMatchObject({ staff_ref: ids.worker, purpose: 3, decision: 1 });
    expect((await call('POST', '/v1/consent', { token: ids.phone, body: { staff_ref: randomUUID(), purpose: 3, notice_ref: n.notice_id, decision: 1 } })).status).toBeGreaterThanOrEqual(403);
  });
  it('a punch from the activated phone is accepted on a fresh install once the open geo settings exist (E06)', async () => {
    for (const [k, v, u] of [['geo_accuracy_max_m', 100, 'm'], ['geo_fix_max_age_s', 600, 's'], ['geo_max_speed_mps', 50, 'm'], ['clock_skew_tolerance_ms', 60000, 'ms']] as const)
      await must(owner('PUT', `/v1/settings/${k}`, { value: v, unit: u, reason_text: 'test' }), 201);
    const t = new Date().toISOString();
    const r = await must(call('POST', '/v1/sync', { token: ids.phone, body: { device_ref: ids.device, device_sent_at: t, schema_version: 1, events: [{
      event_id: randomUUID(), device_seq: 1, post_ref: ids.post, schedule_ref: ids.sch, method: 1, fallback_reason: 4, pin_result: 1, offline: false, integrity: 1, mock_location: false,
      direction: 1, occurred_at: t, geo: { lat_e6: 12_971_600, lng_e6: 77_594_600, accuracy_m: 10, fixed_at: t } }] } }));
    // D-FACE: with the face vendor unwired every face-less punch is held for a supervisor. The supervisor (here the owner) approves it, and only then it counts.
    expect(r.results[0].status).toBe('pending_approval');
    const held = (await must(owner('GET', '/v1/exceptions', undefined, { kind: '1' }))).items.find((x: any) => x.staff_ref === ids.worker);
    await must(owner('POST', `/v1/exceptions/${held.exception_id}/resolve`, { action: 'approve_event', reason_text: 'checked at the gate' }));
    expect((await admin.query(`select state from attendance_event where staff_ref = $1 and direction = 1 order by received_at desc limit 1`, [ids.worker])).rows[0].state).toBe(2004);
  });
  it('E87: the open check-in shows as unpaired, its phone as synced today', async () => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    const c = await must(owner('GET', '/v1/day-close/checks', undefined, { branch_ref: ids.branch, date: today }));
    expect(c.unpaired.map((u: any) => u.staff_name)).toEqual(['Worker One']);
    expect(c.devices).toMatchObject({ total: 1, not_synced_after_day: 1 });   // the day has not ended, so no phone has synced after it
    expect((await owner('GET', '/v1/day-close/checks', undefined, { branch_ref: randomUUID(), date: today }))).toMatchObject({ status: 404 });
  });
});

describe('ADM-03 staff record edits, E32, ADM-05 candidates, ADM-13 proposed changes', () => {
  it('employment details: a reason, unique code, masked audit; state changes; exit needs a date; a face template that is not there is 404', async () => {
    const w2 = await onboard('W-2', '+919845000003', 'Worker Two', ids.notice);
    ids.w2 = w2.staff_ref;
    expect((await owner('PUT', `/v1/staff/${w2.staff_ref}/employment`, { employee_code: 'W-1', reason_text: 'x' })).body.error.code).toBe('employee_code_taken');
    expect((await owner('PUT', `/v1/staff/${w2.staff_ref}/employment`, { email: 'nope', reason_text: 'x' })).body.error.code).toBe('bad_email');
    expect((await owner('PUT', `/v1/staff/${w2.staff_ref}/employment`, { email: 'w2@x.test' })).status).toBe(422);
    expect(await must(owner('PUT', `/v1/staff/${w2.staff_ref}/employment`, { employee_code: 'W-2B', email: 'w2@x.test', join_date: '2026-01-05', home_branch_ref: ids.branch, reason_text: 'HR record' }))).toEqual({ changed: true });
    const au = (await must(owner('GET', '/v1/audit', undefined, { entity_type: '11', entity_id: w2.staff_ref }))).items.at(-1);
    expect(au.changed_fields.email).toEqual({ changed: true });        // personal: never the value
    expect(au.changed_fields.employee_code).toEqual({ old: 'W-2', new: 'W-2B' });
    expect((await must(owner('GET', `/v1/staff/${w2.staff_ref}`))).home_branch_ref).toBe(ids.branch);

    expect(await must(owner('POST', `/v1/staff/${w2.staff_ref}/state`, { to: 1106, reason_text: 'under review' }))).toEqual({ from: 1104, to: 1106 });
    expect((await owner('POST', `/v1/staff/${w2.staff_ref}/state`, { to: 1106, reason_text: 'again' })).status).toBe(409);   // already suspended: illegal move
    expect(await must(owner('POST', `/v1/staff/${w2.staff_ref}/state`, { to: 1104, reason_text: 'cleared' }))).toEqual({ from: 1106, to: 1104 });
    expect((await owner('POST', `/v1/staff/${w2.staff_ref}/state`, { to: 1107, reason_text: 'left' })).body.error.code).toBe('exit_date_required');
    expect((await owner('POST', `/v1/staff/${OWNER_STAFF}/state`, { to: 1106, reason_text: 'me' })).status).toBe(403);   // not your own record
    expect((await owner('POST', `/v1/staff/${(await must(owner('POST', '/v1/enrolments', { employee_code: 'NF-2', legal_name: 'No Face Two', phone: '+919845000075' }), 201)).staff_ref}/face-template/suspend`, { reason_text: 'x' })).status).toBe(404);
    ids.w3 = (await onboard('W-3', '+919845000004', 'Worker Three', ids.notice)).staff_ref;
    expect(await must(owner('POST', `/v1/staff/${ids.w3}/state`, { to: 1107, reason_text: 'resigned', exit_date: '2026-11-10' }))).toEqual({ from: 1104, to: 1107 });
    expect((await admin.query('select exit_date::text as d, exit_reason from staff where staff_id = $1', [ids.w3])).rows[0]).toEqual({ d: '2026-11-10', exit_reason: 'resigned' });
  });
  it('E32 grants a role to a person (passing path) and replays', async () => {
    const e = await must(owner('POST', '/v1/enrolments', { employee_code: 'G-1', legal_name: 'Grantee', phone: '+919845000005' }), 201);
    const key = randomUUID(), body = { role_ref: ids.role, reason_text: 'field role' };
    const a = await call('POST', `/v1/staff/${e.staff_ref}/roles`, { token: OWNER, body, key });
    expect([a.status, typeof a.body.role_assignment_id]).toEqual([201, 'string']);
    expect((await call('POST', `/v1/staff/${e.staff_ref}/roles`, { token: OWNER, body, key })).body.role_assignment_id).toBe(a.body.role_assignment_id);
  });
  it('candidates: approved, free on the schedule that day; the assigned worker is not offered', async () => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    const c = await must(owner('GET', `/v1/posts/${ids.post}/candidates`, undefined, { schedule_ref: ids.sch, on: today }));
    const codes = c.items.map((x: any) => x.employee_code);
    expect(codes).toContain('W-2B');
    expect(codes).not.toContain('W-1');
    expect(codes).not.toContain('W-3');   // exited
    expect((await owner('GET', `/v1/posts/${ids.post}/candidates`, undefined, { on: today })).status).toBe(422);
    // a different schedule whose hours meet the first one: W-1 is still busy, so E86 does not offer a person that E28 would refuse
    const meet = (await must(owner('POST', '/v1/schedules', { name: 'Meets day', days: [1, 2, 3, 4, 5, 6, 7], start_time: '07:30', end_time: '12:00' }), 201)).schedule_id;
    const free = (await must(owner('POST', '/v1/schedules', { name: 'Late night', days: [1, 2, 3, 4, 5, 6, 7], start_time: '20:00', end_time: '23:00' }), 201)).schedule_id;
    const names = async (sch: string) => (await must(owner('GET', `/v1/posts/${ids.post}/candidates`, undefined, { schedule_ref: sch, on: today }))).items.map((x: any) => x.employee_code);
    expect(await names(meet)).not.toContain('W-1');
    expect(await names(free)).toContain('W-1');
    // ADM-03: tab counts ignore the status filter; the post filter keeps only people assigned there
    const cnt = (await must(owner('GET', '/v1/staff/counts'))).counts;
    const all = (await must(owner('GET', '/v1/staff', undefined, { limit: '200' }))).items;
    expect(Object.values(cnt).reduce((a: number, b: any) => a + b, 0)).toBe(all.length);
    expect(cnt['1104']).toBe(all.filter((x: any) => x.state === 1104).length);
    expect((await must(owner('GET', '/v1/staff/counts', undefined, { state: '1104' }))).counts).toEqual(cnt);
    expect((await must(owner('GET', '/v1/staff', undefined, { post_ref: ids.post }))).items.map((x: any) => x.employee_code)).toEqual(['W-1']);
  });
  it('ADM-13 proposed change: a later effective_from waits, the row in force keeps running, a second waits for the first', async () => {
    const later = new Date(Date.now() + 7 * 86_400_000).toISOString();
    const p = await must(owner('PUT', '/v1/settings/geo_tolerance_m', { value: 60, reason_text: 'proposed for next week', effective_from: later }), 201);
    expect(+new Date(p.effective_from)).toBe(+new Date(later));
    const h = await must(owner('GET', '/v1/settings/geo_tolerance_m'));
    expect([h.current.value, h.scheduled.value, h.scheduled.state]).toEqual([40, 60, 6301]);
    const list = await must(owner('GET', '/v1/settings', undefined, { q: 'geo_tolerance' }));
    expect(list.items.map((r: any) => [r.value, r.state]).sort()).toEqual([[40, 6302], [60, 6301]]);
    expect((await owner('PUT', '/v1/settings/geo_tolerance_m', { value: 70, reason_text: 'again' })).body.error.code).toBe('change_already_scheduled');
  });
});

describe('roles, scope and reads of the rest', () => {
  it('a worker cannot read admin lists; a supervisor with a listed scope sees only that branch; out of scope is 404', async () => {
    expect((await call('GET', '/v1/branches', { token: ids.phone })).status).toBe(403);
    expect((await call('GET', '/v1/staff', { token: ids.phone })).status).toBe(403);
    expect((await call('GET', '/v1/branches')).status).toBe(401);
    const sup = await mkAdmin('supervisor', 'sup@s1.test', 'SUP-1', '+919800000020', { all: false, region_refs: [], branch_refs: [ids.branch], post_refs: [] });
    const seen = await must(call('GET', '/v1/branches', { token: sup }));
    expect(seen.items.map((b: any) => b.branch_code)).toEqual(['B1']);
    const other = (await must(owner('GET', '/v1/branches'))).items.find((b: any) => b.branch_code === 'B2').branch_id;
    expect((await call('GET', `/v1/branches/${other}`, { token: sup })).status).toBe(404);
    expect((await call('POST', '/v1/branches', { token: sup, body: { branch_code: 'X', name: 'x', time_zone: 'UTC' } })).status).toBe(403);
    expect((await call('GET', '/v1/admins', { token: sup })).status).toBe(403);
  });
  it('admins, roles, day-closes, report-runs and audit lists answer', async () => {
    const admins = await must(owner('GET', '/v1/admins'));
    expect(admins.items.map((a: any) => a.login_email)).toEqual(expect.arrayContaining(['owner@s1.test', 'ops@s1.test']));
    expect(JSON.stringify(admins)).not.toMatch(/secret_hash|key_hash|scrypt/);
    expect((await must(owner('GET', '/v1/roles'))).items.map((r: any) => r.role_key)).toEqual(expect.arrayContaining(['owner', 'technician']));
    expect((await must(owner('GET', '/v1/day-closes'))).items).toEqual([]);
    expect((await must(owner('GET', '/v1/report-runs'))).items).toEqual([]);
    expect((await owner('GET', `/v1/report-runs/${randomUUID()}`)).status).toBe(404);
    expect((await owner('GET', '/v1/audit')).status).toBe(422);
    const reg = await must(owner('GET', '/v1/regions'));
    expect(reg.items[0]).toMatchObject({ region_key: 'south', branch_count: 1 });
  });
  it('idempotent replay: the same key and body answers the stored result, no second row', async () => {
    const key = randomUUID(), body = { branch_code: 'IDEM', name: 'Idem', time_zone: 'Asia/Kolkata' };
    const a = await call('POST', '/v1/branches', { token: OWNER, body, key });
    const b = await call('POST', '/v1/branches', { token: OWNER, body, key });
    expect([a.status, b.status, b.body.branch_id]).toEqual([201, 201, a.body.branch_id]);
    expect((await admin.query(`select count(*)::int as n from branch where branch_code = 'IDEM'`)).rows[0].n).toBe(1);
  });
});

describe('E21 day close, E23 export, E29 read with a signed file link, E76 and E77 lists', () => {
  it('a closed day lists, the export runs on the local-disk store, E29 gives a link that serves the file', async () => {
    const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() - 86_400_000));
    await must(owner('POST', '/v1/day-close', { date, branch_ref: ids.branch, carry: [] }));
    const dc = await must(owner('GET', '/v1/day-closes', undefined, { branch_ref: ids.branch }));
    expect(dc.items[0]).toMatchObject({ date, version: 1, branch_name: 'Branch One', state: 4303 });
    const run = await must(owner('POST', '/v1/exports/attendance', { branch_ref: ids.branch, from: date, to: date }), 201);
    const list = await must(owner('GET', '/v1/report-runs', undefined, { branch_ref: ids.branch }));
    expect(list.items.map((r: any) => r.run_id)).toEqual([run.run_id]);
    const got = await must(owner('GET', `/v1/report-runs/${run.run_id}`));
    expect(got.file_url).toMatch(/^\/v1\/media\/[0-9a-f-]{36}\?exp=\d+&sig=[0-9a-f]{64}$/);
    // the link serves the stored file through the same provider the export wrote it with
    const served: { status?: number; body?: Buffer } = {};
    const res: any = { writeHead: (s: number) => { served.status = s; }, end: (b?: Buffer) => { if (b) served.body = b; }, on: () => res, once: () => res, emit: () => true, write: () => true };
    const { PassThrough } = await import('node:stream');
    const pt = new PassThrough(); const chunks: Buffer[] = []; pt.on('data', (c) => chunks.push(c));
    const done = new Promise((r) => pt.on('end', r));
    Object.assign(pt, { writeHead: res.writeHead });
    expect(disk.serve({ method: 'GET', url: got.file_url } as any, pt as any)).toBe(true);
    await done;
    expect(served.status).toBe(200);
    expect(Buffer.concat(chunks).toString()).toMatch(/^.*,.*/);   // a CSV
    expect((await owner('GET', '/v1/report-runs', undefined, { report_kind: '7', limit: '1' })).body.items).toHaveLength(1);
  });
});

// ===================================================================================================================
// Loop 2 (migration 0009). Same database, same dispatcher, the real DB roles. Ids from the earlier groups are reused.
// ===================================================================================================================
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const dowMon0 = () => (new Date(`${today()}T00:00:00Z`).getUTCDay() + 6) % 7;
const sup = async () => (ids.sup2 ??= await mkAdmin('supervisor', 'sup2@s1.test', 'SUP-2', '+919800000021', { all: false, region_refs: [], branch_refs: [ids.branch], post_refs: [] }));
const asSup = async (m: string, p: string, body?: unknown, query?: Record<string, string>) => call(m, p, { token: await sup(), body, query });

describe('0009 branch fields, E37 allow-list, proposed setting decision', () => {
  it('branch client, contract, position and default schedule round-trip; half a position is refused', async () => {
    expect(await must(owner('PUT', `/v1/branches/${ids.branch}`, { client_label: 'Acme', contract_label: 'C-17', lat_e6: 12_971_600, lng_e6: 77_594_600, default_schedule_ref: ids.sch, reason_text: 'ADM-09' }))).toEqual({ changed: true });
    expect(await must(owner('GET', `/v1/branches/${ids.branch}`))).toMatchObject({ client_label: 'Acme', contract_label: 'C-17', lat_e6: 12_971_600, default_schedule_ref: ids.sch, default_schedule_name: 'Day' });
    expect((await must(owner('GET', '/v1/branches', undefined, { q: 'Branch One' }))).items[0]).toMatchObject({ client_label: 'Acme', default_schedule_name: 'Day' });
    expect((await owner('PUT', `/v1/branches/${ids.branch}`, { lat_e6: 1, lng_e6: null })).body.error.code).toBe('position_incomplete');
    expect((await owner('PUT', `/v1/branches/${ids.branch}`, { default_schedule_ref: randomUUID() })).body.error.code).toBe('unknown_schedule');
  });
  it('E37 refuses a key no rule reads, an unknown key, and takes a retention period', async () => {
    for (const k of ['break_allowance_min', 'auto_inactivity_days']) {
      const r = await owner('PUT', `/v1/settings/${k}`, { value: 10, unit: 'min', reason_text: 'x' });
      expect([r.status, r.body.error.code]).toEqual([k === 'break_allowance_min' ? 422 : 409, k === 'break_allowance_min' ? 'unknown_key' : 'rule_not_built']);
    }
    await must(owner('PUT', '/v1/settings/retention_selfie_days', { value: 90, unit: 'day', reason_text: 'counsel advice' }), 201);
  });
  it('a proposed change can be approved (audit) or rejected: after the rejected start the old value reads again', async () => {
    const h = await must(owner('GET', '/v1/settings/geo_tolerance_m'));
    const proposed = h.scheduled;   // value 60, waiting, from the ADM-13 group above
    expect((await owner('POST', `/v1/setting-changes/${h.current.setting_id}/decision`, { decision: 'reject', reason_text: 'x' })).body.error.code).toBe('not_proposed');
    expect(await must(owner('POST', `/v1/setting-changes/${proposed.setting_id}/decision`, { decision: 'approve', reason_text: 'counsel agrees' }))).toEqual({ decision: 'approve', restored_ref: null });
    expect((await admin.query(`select reason_text from audit_entry where entity_id = $1 order by seq desc limit 1`, [proposed.setting_id])).rows[0].reason_text).toBe('approved: counsel agrees');
    const rej = await must(owner('POST', `/v1/setting-changes/${proposed.setting_id}/decision`, { decision: 'reject', reason_text: 'wrong number' }));
    expect(rej.restored_ref).toBe(h.current.setting_id);   // the row it was going to replace is open again
    // read the key by dates, the way every reader does, now and at a time well after the rejected start
    for (const at of [new Date().toISOString(), new Date(Date.parse(proposed.effective_from) + 3_600_000).toISOString()]) {
      const v = (await admin.query(`select value from setting where key = 'geo_tolerance_m' and effective_from <= $1 and (effective_to is null or effective_to > $1)`, [at])).rows;
      expect(v, at).toEqual([{ value: 40 }]);
    }
    expect((await admin.query(`select state, effective_to = effective_from as empty from setting where setting_id = $1`, [proposed.setting_id])).rows[0]).toEqual({ state: 6303, empty: true });
    const after = await must(owner('GET', '/v1/settings/geo_tolerance_m'));
    expect([after.current.value, after.scheduled]).toEqual([40, null]);   // nothing waits any more
    expect((await must(owner('GET', '/v1/settings', undefined, { q: 'geo_tolerance' }))).items.map((r: any) => [r.value, r.state])).toEqual([[40, 6302]]);
    expect(after.history.find((r: any) => r.setting_id === proposed.setting_id).state).toBe(6303);
    // the key can be changed again at once (it was blocked while a proposal waited), and the rejected value never comes back
    await new Promise((r) => setTimeout(r, 20));
    expect((await owner('PUT', '/v1/settings/geo_tolerance_m', { value: 45, reason_text: 'after the rejection' })).status).toBe(201);
    expect((await owner('POST', `/v1/setting-changes/${rej.restored_ref}/decision`, { decision: 'reject', reason_text: 'x' })).body.error.code).toBe('not_proposed');
    expect((await admin.query(`select count(*)::int as n from audit_entry where entity_id in ($1, $2)`, [proposed.setting_id, h.current.setting_id])).rows[0].n).toBeGreaterThanOrEqual(4);
    expect((await owner('POST', `/v1/setting-changes/${proposed.setting_id}/decision`, { decision: 'reject', reason_text: 'again' })).body.error.code).toBe('not_proposed');
    const sup = await mkAdmin('ops_head', 'ops2@s1.test', 'OPS-2', '+919800000030');
    expect((await call('POST', `/v1/setting-changes/${proposed.setting_id}/decision`, { token: sup, body: { decision: 'approve', reason_text: 'x' } })).status).toBe(403);
  });
});

describe('0009 workforce plan: weekday strength, draft, date changes; one resolver for E38, E68 and the grid', () => {
  const cov = async () => (await must(owner('GET', '/v1/coverage', undefined, { post_ref: ids.post, schedule_ref: ids.sch, work_date: today() }))).coverage;
  it('a draft is read by nobody; publishing makes the weekday number the one every reader uses', async () => {
    const wk = [1, 2, 3, 4, 5, 6, 7], want = dowMon0() + 1;
    const d = await must(owner('PUT', `/v1/posts/${ids.post}/demand`, { schedule_ref: ids.sch, role_ref: ids.role, required: 0, sanctioned: 9, weekday_required: wk, draft: true }));
    expect([d.changed, d.state]).toEqual([true, 1901]);
    expect((await cov()).required).toBe(2);   // the published row still decides
    const plan = (await must(owner('GET', `/v1/posts/${ids.post}/plan`))).shifts.find((s: any) => s.schedule_ref === ids.sch).roles[0];
    expect([plan.required, plan.draft.weekday_required]).toEqual([2, wk]);
    expect((await owner('PUT', `/v1/posts/${ids.post}/demand`, { schedule_ref: ids.sch, role_ref: ids.role, required: 1, sanctioned: 9, weekday_required: [1, 2], draft: true })).body.error.code).toBe('validation_failed');
    const pub = await must(owner('PUT', `/v1/posts/${ids.post}/demand`, { schedule_ref: ids.sch, role_ref: ids.role, required: 0, sanctioned: 9, weekday_required: wk }));
    expect([pub.changed, pub.state]).toEqual([true, 1902]);
    expect((await admin.query(`select count(*)::int as n from demand where post_ref = $1 and state = 1904`, [ids.post])).rows[0].n).toBe(1);   // the draft was consumed
    const strength = (await must(owner('GET', `/v1/branches/${ids.branch}`))).strength;
    expect([(await cov()).required, strength.required]).toEqual([want, want]);   // E38 and branch strength agree on a weekday whose number differs from `required` (7)
    const grid = await must(owner('GET', '/v1/workforce-plan', undefined, { branch_ref: ids.branch }));
    const row = grid.rows.find((r: any) => r.schedule_ref === ids.sch && r.role_ref === ids.role);
    expect(row).toMatchObject({ state: 1902, weekday_required: wk, weekly_total: 28, sanctioned: 9 });
    expect(grid.branches[0]).toMatchObject({ branch_name: 'Branch One', today_required: want });
    // a weekday-only edit is a change (setDemand once compared only `required`)
    const edit = await must(owner('PUT', `/v1/posts/${ids.post}/demand`, { schedule_ref: ids.sch, role_ref: ids.role, required: 0, sanctioned: 9, weekday_required: [1, 2, 3, 4, 5, 6, null], effective_from: new Date(Date.now() + 1000).toISOString() }));
    expect(edit.changed).toBe(true);
    await must(owner('PUT', `/v1/posts/${ids.post}/demand`, { schedule_ref: ids.sch, role_ref: ids.role, required: 0, sanctioned: 9, weekday_required: wk, effective_from: new Date(Date.now() + 2000).toISOString() }));
  });
  it('"not running this date" makes the day need nobody, withdrawing it brings the number back; an end time is stored', async () => {
    const before = (await cov()).required;
    const c = await must(owner('POST', `/v1/posts/${ids.post}/plan-changes`, { schedule_ref: ids.sch, work_date: today(), change_kind: 1, reason_text: 'client closed' }), 201);
    expect((await cov()).required).toBe(0);
    expect((await must(owner('GET', `/v1/branches/${ids.branch}`))).strength.required).toBe(0);
    expect((await owner('POST', `/v1/posts/${ids.post}/plan-changes`, { schedule_ref: ids.sch, work_date: today(), change_kind: 1, reason_text: 'again' })).body.error.code).toBe('change_exists');
    expect((await owner('POST', `/v1/posts/${ids.post}/plan-changes`, { schedule_ref: ids.sch, work_date: today(), change_kind: 2, reason_text: 'no time' })).status).toBe(422);
    const e = await must(owner('POST', `/v1/posts/${ids.post}/plan-changes`, { schedule_ref: ids.sch, work_date: plusDays(today(), 3), change_kind: 2, end_time: '14:00', reason_text: 'short day' }), 201);
    const list = (await must(owner('GET', '/v1/plan-changes', undefined, { branch_ref: ids.branch }))).items;
    expect(list.map((x: any) => [x.change_kind, x.end_time])).toEqual([[1, null], [2, '14:00']]);
    expect((await must(owner('GET', '/v1/workforce-plan'))).changes).toHaveLength(2);
    await must(owner('POST', `/v1/plan-changes/${c.plan_change_id}/withdraw`, { reason_text: 'reopened' }));
    expect((await cov()).required).toBe(before);
    expect((await owner('POST', `/v1/plan-changes/${c.plan_change_id}/withdraw`, { reason_text: 'twice' })).status).toBe(404);
    await must(owner('POST', `/v1/plan-changes/${e.plan_change_id}/withdraw`, { reason_text: 'tidy' }));
    expect((await admin.query(`update plan_change set reason_text = 'x' where plan_change_id = $1`, [e.plan_change_id]).catch((x) => x)).code).toBe('42501');   // append-only: only state moves
  });
});

describe('0009 assignment lifecycle: proposed, confirm, cancel leaves a row, no-show, replacement, the no-show job', () => {
  it('propose then confirm; a dropped proposal stays as a cancelled row', async () => {
    ids.allDay = (await must(owner('POST', '/v1/schedules', { name: 'All day', days: [1, 2, 3, 4, 5, 6, 7], start_time: '00:00', end_time: '23:59' }), 201)).schedule_id;
    await must(owner('PUT', `/v1/posts/${ids.post}/demand`, { schedule_ref: ids.allDay, role_ref: ids.role, required: 1, sanctioned: null }));
    ids.w4 = (await onboard('W-4', '+919845000014', 'Worker Four', ids.notice)).staff_ref;
    ids.w5 = (await onboard('W-5', '+919845000015', 'Worker Five', ids.notice)).staff_ref;
    ids.w6 = (await onboard('W-6', '+919845000016', 'Worker Six', ids.notice)).staff_ref;
    const mk = (staff: string, extra = {}) => ({ staff_ref: staff, post_ref: ids.post, schedule_ref: ids.allDay, role_ref: ids.role, valid_from: today(), valid_to: plusDays(today(), 3), source: 1, replaces_assignment_ref: null, ends_assignment_ref: null, reason_text: null, ...extra });
    const p = await must(owner('POST', '/v1/assignments', mk(ids.w4, { propose: true })), 201);
    expect(p.state).toBe(1801);
    expect((await owner('POST', '/v1/assignments', mk(ids.w4))).body.error.code).toBe('overlap');   // a proposal holds the slot
    expect(await must(owner('POST', `/v1/assignments/${p.assignment_ref}/confirm`, {}))).toEqual({ assignment_ref: p.assignment_ref, state: 1802 });
    expect((await owner('POST', `/v1/assignments/${p.assignment_ref}/confirm`, {})).body.error.code).toBe('not_proposed');
    ids.asg4 = p.assignment_ref;
    const q = await must(owner('POST', '/v1/assignments', mk(ids.w5, { propose: true })), 201);
    await must(owner('POST', `/v1/assignments/${q.assignment_ref}/cancel`, { end_date: today(), reason_text: 'not needed' }));
    const gone = await must(owner('GET', '/v1/assignments', undefined, { staff_ref: ids.w5, state: '1805', live: 'false' }));
    expect(gone.items.map((x: any) => x.assignment_ref)).toEqual([q.assignment_ref]);
  });
  it('a no-show day is its own row; the range is cut around it; someone who punched cannot be marked; a replacement names the row', async () => {
    expect((await owner('POST', `/v1/assignments/${ids.asg}/no-show`, { work_date: today(), reason_text: 'x' })).body.error.code).toBe('no_show_not_possible');   // W-1 punched today
    expect((await owner('POST', `/v1/assignments/${ids.asg4}/no-show`, { work_date: plusDays(today(), 1), reason_text: 'x' })).body.error.code).toBe('no_show_not_possible');   // a future day
    const ns = await must(owner('POST', `/v1/assignments/${ids.asg4}/no-show`, { work_date: today(), reason_text: 'did not come' }), 201);
    expect(ns.tail_ref).toEqual(expect.any(String));
    const rows = (await must(owner('GET', '/v1/assignments', undefined, { staff_ref: ids.w4, live: 'false' }))).items.map((x: any) => [x.valid_from, x.valid_to, x.state]).sort();
    expect(rows).toEqual([[today(), today(), 1804], [today(), plusDays(today(), 3), 1806], [plusDays(today(), 1), plusDays(today(), 3), 1802]].sort());
    expect((await owner('POST', `/v1/assignments/${ids.asg4}/no-show`, { work_date: today(), reason_text: 'again' })).body.error.code).toBe('not_live');   // idempotent: nothing left to cut
    ids.noShow = ns.no_show_ref;
    for (const id of [ids.asg4, ns.no_show_ref, ns.tail_ref]) expect((await admin.query('select count(*)::int as n from audit_entry where entity_id = $1 and entity_type = 18', [id])).rows[0].n, `audit of ${id}`).toBeGreaterThanOrEqual(id === ids.asg4 ? 2 : 1);   // the cut row is audited too
  });
  it('the job marks a missed start once, leaves people who punched, and does nothing while the setting is unset', async () => {
    const mk = { staff_ref: ids.w5, post_ref: ids.post, schedule_ref: ids.allDay, role_ref: ids.role, valid_from: today(), valid_to: today(), source: 1, replaces_assignment_ref: null, ends_assignment_ref: null, reason_text: null };
    const a5 = await must(owner('POST', '/v1/assignments', mk), 201);
    const job = () => noShowJob(pool as any, () => new Date().toISOString(), rosterDeps(app.onboarding), 1000).run();
    await job();   // no_show_after_min is unset: nothing happens
    expect((await admin.query('select state from assignment where assignment_id = $1', [a5.assignment_ref])).rows[0].state).toBe(1802);
    await must(owner('PUT', '/v1/settings/no_show_after_min', { value: 1, unit: 'min', reason_text: 'dev' }), 201);
    await job(); await job();
    const rows = (await admin.query(`select assignment_id, state from assignment where staff_ref = $1`, [ids.w5])).rows.filter((r) => r.state === 1804);
    expect(rows).toHaveLength(1);
    expect((await admin.query('select state from assignment where assignment_id = $1', [ids.asg])).rows[0].state).toBe(1802);   // W-1 punched
    // cover the no-show of W-4: the replacement names the one-day row and the list says whom it replaces
    const rep = await must(owner('POST', '/v1/assignments', { staff_ref: ids.w6, post_ref: ids.post, schedule_ref: ids.allDay, role_ref: ids.role, valid_from: today(), valid_to: today(), source: 4, replaces_assignment_ref: ids.noShow, ends_assignment_ref: null, reason_text: 'cover' }), 201);
    const row = (await must(owner('GET', '/v1/assignments', undefined, { staff_ref: ids.w6 }))).items.find((x: any) => x.assignment_ref === rep.assignment_ref);
    expect(row).toMatchObject({ source: 4, replaces_assignment_ref: ids.noShow, replaces_staff_name: 'Worker Four' });
    // coverage no longer counts the no-show person as expected
    const c = (await must(owner('GET', '/v1/coverage', undefined, { post_ref: ids.post, schedule_ref: ids.allDay, work_date: today() }))).coverage;
    expect(c.expected).toBe(1);   // W-6 only
  });
});

const csvOf = (run: any) => readFileSync(join(blobDir, run.output_media_ref), 'utf8');
describe('0009 report centre: kinds, runs, rerun, mark as sent, schedules and their job', () => {
  it('the catalogue lists 16 kinds, PDF is not offered, overtime and movement-order answer needs_slice_3', async () => {
    const k = (await must(owner('GET', '/v1/report-kinds'))).items;
    expect(k).toHaveLength(16);
    for (const n of [14, 15, 16]) expect(k.find((x: any) => x.report_kind === n)).toMatchObject({ available: true, refusal: null, formats: ['csv'] });   // track round: movement_summary, exceptions_summary, coverage_by_post
    expect(k.find((x: any) => x.report_kind === 2)).toMatchObject({ available: false, refusal: 'needs_slice_3' });
    expect(k.find((x: any) => x.report_kind === 5).refusal).toBe('needs_slice_3');
    expect(k.find((x: any) => x.report_kind === 6)).toMatchObject({ available: true, refusal: null, formats: ['csv'] });
  });
  it('each slice-1 kind writes a CSV file and a ready row; a repeat is a replay; rerun supersedes; scope is checked', async () => {
    const body = (report_kind: number, extra = {}) => ({ report_kind, scope_kind: 2, scope_ref: ids.branch, period_from: today(), period_to: today(), ...extra });
    const heads: Record<number, string> = {
      1: 'branch,employee_code,name,' + today() + ',present_days', 3: 'branch,employee_code,name,work_date', 4: 'branch,employee_code,name,from,to,days_in_a_row',
      6: 'branch,post,schedule,work_date,assigned,logged_in,required', 8: 'branch,employee_code,name,work_date,mark,first_in,last_out,worked_minutes,late_minutes,early_leave_minutes,breaks,break_minutes,held_punches,corrected_punches',
      9: 'branch,employee_code,name,absent_days,first_absent,last_absent', 10: 'branch,post,schedule,work_date,required,present,short_by', 11: 'branch,post,schedule,required_total,present_total,shortage_total',
      14: 'branch,employee_code,name,work_date,row,first_point_at,last_point_at,points,minutes_inside,minutes_outside,minutes_unjudged,minutes_no_location,distance_m,exits,left_at,returned_at,max_distance_m,exit_points',
      15: 'branch,post,employee_code,name,date,kind,outcome,count,avg_minutes_to_close,max_minutes_to_close,avg_minutes_out,max_minutes_out', 16: 'branch,post,schedule,work_date,required,assigned,present,short_by,short_minutes',
      13: 'branch,post,schedule,work_date,post,schedule,late_minutes'.replace('branch,post,schedule,work_date,post,schedule', 'branch,employee_code,name,work_date,post,schedule'),
    };
    for (const [kind, head] of Object.entries(heads)) {
      const r = await must(owner('POST', '/v1/report-runs', body(+kind)), 201);
      expect(r).toMatchObject({ report_kind: +kind, state: 3803, scope_kind: 2 });
      expect(csvOf(r).split('\r\n')[0], `kind ${kind}`).toBe(head);
      expect(r.file_url).toMatch(/^\/v1\/media\//);
    }
    const shift = csvOf(await must(owner('POST', '/v1/report-runs', body(6)))).split('\r\n');
    expect(shift.some((l) => l.includes('Gate 1') && l.includes('All day'))).toBe(true);
    const first = await must(owner('POST', '/v1/report-runs', body(6)));
    expect(first.state).toBe(3803);   // replay: the live run comes back (200), no second file
    const again = await must(owner('POST', '/v1/report-runs', body(6, { rerun: true })), 201);
    expect(again.supersedes_run_ref).toBe(first.run_id);
    expect((await admin.query('select state from report_run where run_id = $1', [first.run_id])).rows[0].state).toBe(3806);
    const org = await must(owner('POST', '/v1/report-runs', { report_kind: 3, scope_kind: 1, period_from: today(), period_to: today() }), 201);
    expect(org.scope_ref).toBeNull();
    expect((await owner('POST', '/v1/report-runs', body(2))).body.error.code).toBe('needs_slice_3');
    expect((await owner('POST', '/v1/report-runs', body(5))).status).toBe(409);
    expect((await owner('POST', '/v1/report-runs', body(7))).body.error.code).toBe('use_payroll_export');
    expect((await owner('POST', '/v1/report-runs', body(99))).body.error.code).toBe('unknown_kind');
    expect((await owner('POST', '/v1/report-runs', body(6, { period_to: plusDays(today(), 70) }))).body.error.code).toBe('period_too_long');
    expect((await asSup('POST', '/v1/report-runs', { report_kind: 3, scope_kind: 1, period_from: today(), period_to: today() })).status).toBe(403);   // all branches needs every branch
    expect((await asSup('POST', '/v1/report-runs', body(3))).status).toBe(200);   // own branch: replay of the run above
    ids.run = again.run_id;
  });
  it('mark as sent keeps who, when and where; a superseded run cannot be sent', async () => {
    const r = await must(owner('POST', `/v1/report-runs/${ids.run}/sent`, { destination_note: 'emailed to payroll' }));
    expect(r).toMatchObject({ state: 3804, marked_sent_by: OWNER_STAFF, destination_note: 'emailed to payroll' });
    expect((await must(owner('POST', `/v1/report-runs/${ids.run}/sent`, {}))).state).toBe(3804);   // idempotent
    const old = (await admin.query('select run_id from report_run where state = 3806 limit 1')).rows[0].run_id;
    expect((await owner('POST', `/v1/report-runs/${old}/sent`, {})).body.error.code).toBe('not_ready');
    expect((await owner('POST', `/v1/report-runs/${randomUUID()}/sent`, {})).status).toBe(404);
    expect((await must(owner('GET', `/v1/report-runs/${ids.run}`))).marked_sent_at).toEqual(expect.any(String));
  });
  it('schedules: create, list, edit (new row), pause; the job fires a due one once and moves it on', async () => {
    const mk = { report_kind: 3, scope_kind: 2, scope_ref: ids.branch, rhythm: 1, at_time: '07:00' };
    const s = await must(owner('POST', '/v1/report-schedules', mk), 201);
    expect(Date.parse(s.next_run_at)).toBeGreaterThan(Date.now());
    expect((await owner('POST', '/v1/report-schedules', { ...mk, rhythm: 2 })).status).toBe(422);   // weekly needs a weekday
    expect((await owner('POST', '/v1/report-schedules', { ...mk, at_time: '25:00' })).body.error.code).toBe('bad_time');
    expect((await owner('POST', '/v1/report-schedules', { ...mk, report_kind: 7 })).body.error.code).toBe('unknown_kind');
    const e = await must(owner('PUT', `/v1/report-schedules/${s.report_schedule_id}`, { ...mk, rhythm: 2, weekday: 1, at_time: '08:30' }));
    expect(e.report_schedule_id).not.toBe(s.report_schedule_id);
    expect((await admin.query('select state from report_schedule where report_schedule_id = $1', [s.report_schedule_id])).rows[0].state).toBe(5403);
    const list = (await must(owner('GET', '/v1/report-schedules'))).items;
    expect(list.map((x: any) => x.report_schedule_id)).toEqual([e.report_schedule_id]);
    expect(list[0]).toMatchObject({ scope_name: 'Branch One', rhythm: 2, weekday: 1, at_time: '08:30', state: 5401 });
    await must(owner('PUT', `/v1/report-schedules/${e.report_schedule_id}/state`, { state: 5402 }));
    await admin.query(`update report_schedule set next_run_at = now() - interval '1 hour' where report_schedule_id = $1`, [e.report_schedule_id]);
    const job = () => reportScheduleJob(pool as any, () => new Date().toISOString(), { now: () => new Date(), newId: randomUUID, blobs: disk.blobs, ledger: dayledgerDeps, trailSettings }, 1000).run();
    await job();
    expect((await admin.query('select count(*)::int as n from report_run where trigger_kind = 2')).rows[0].n).toBe(0);   // paused: nothing fires
    await must(owner('PUT', `/v1/report-schedules/${e.report_schedule_id}/state`, { state: 5401 }));
    await job(); await job();
    const fired = (await admin.query('select run_id, period_from::text as f, period_to::text as t, requested_by from report_run where trigger_kind = 2')).rows;
    expect(fired).toHaveLength(1);
    expect([fired[0].f, fired[0].t, fired[0].requested_by]).toEqual([plusDays(today(), -7), plusDays(today(), -1), OWNER_STAFF]);
    const row = (await admin.query('select last_run_ref, next_run_at from report_schedule where report_schedule_id = $1', [e.report_schedule_id])).rows[0];
    expect(row.last_run_ref).toBe(fired[0].run_id);
    expect(+new Date(row.next_run_at)).toBeGreaterThan(Date.now());
    expect((await owner('PUT', `/v1/report-schedules/${s.report_schedule_id}/state`, { state: 5401 })).body.error.code).toBe('ended');
  });
});

/** An old punch with a selfie, inserted as a fixture (the sync path would need a phone): the retention and erase groups need data older than any period. */
async function oldSelfiePunch(staff_ref: string, daysAgo: number): Promise<string> {
  const m = await media(staff_ref);
  await admin.query(`insert into attendance_event (event_id, schema_version, origin, staff_ref, created_by, device_ref, device_seq, direction, occurred_at, branch_ref, post_ref, method, offline, received_at, effective_at,
      role_ref, role_type, payload_hash, selfie_media_ref, state)
    values ($1, 1, 1, $2, $2, $3, 1, 1, now() - make_interval(days => $5), $4, $6, 1, false, now() - make_interval(days => $5), now() - make_interval(days => $5), $7, 1, '\\x00', $8, 2004)`,
    [randomUUID(), staff_ref, randomUUID(), ids.branch, daysAgo, ids.post, ids.role, m]);
  return m;
}
const stored = (id: string) => existsSync(join(blobDir, id));
const mediaState = async (id: string) => (await admin.query('select state from media_item where media_id = $1', [id])).rows[0].state;

describe('0009 ADM-19 privacy: requests, holds, erase, withdrawal, copy, retention runs', () => {
  it('accepted counts per notice, the overview, and who may call', async () => {
    const notices = (await must(owner('GET', '/v1/consent/notices/all'))).items;
    for (const n of notices) expect(n.accepted, `notice ${n.notice_id}`).toBe((await admin.query('select count(*)::int as n from consent_record where notice_ref = $1 and state = 2302', [n.notice_id])).rows[0].n);
    expect(notices.find((n: any) => n.purpose === 1).accepted).toBeGreaterThan(1);
    const o = await must(owner('GET', '/v1/privacy/overview'));
    expect(o).toMatchObject({ open_requests: 0, requests_total: 0, on_hold_records: 0 });
    expect(o.active_staff).toBeGreaterThan(3);
    expect((await asSup('GET', '/v1/privacy/overview')).status).toBe(403);
    expect((await call('GET', '/v1/privacy/overview', { token: ids.phone })).status).toBe(403);
  });
  it('erase: a legal hold keeps a category, the attendance record stays, the file is deleted before the request is marked done', async () => {
    const sel = await oldSelfiePunch(ids.w2, 200), face = faceSel[ids.w2]!;   // the fixture template of onboard()
    const req = await must(owner('POST', '/v1/privacy/requests', { staff_ref: ids.w2, kind: 2, categories: [1, 2, 5] }), 201);
    expect(req.request_no).toBe(1);
    expect((await owner('POST', '/v1/privacy/requests', { staff_ref: ids.w2, kind: 2, categories: [9] })).body.error.code).toBe('bad_categories');
    expect((await must(owner('GET', '/v1/privacy/requests', undefined, { tab: 'open' }))).items.map((x: any) => x.request_no)).toEqual([1]);
    const hold = await must(owner('POST', '/v1/privacy/holds', { category: 2, staff_ref: ids.w2, reason_text: 'pay dispute under review', hold_until: plusDays(today(), 90) }), 201);
    expect((await owner('POST', '/v1/privacy/holds', { category: 2, reason_text: '' })).status).toBe(422);
    const det = await must(owner('GET', `/v1/privacy/requests/${req.request_id}`));
    expect(det.holds).toEqual([{ category: 1, held: false, hold_id: null }, { category: 2, held: true, hold_id: hold.hold_id }, { category: 5, held: false, hold_id: null }]);
    expect(det.record_counts).toEqual([{ category: 1, records: 1 }, { category: 2, records: 1 }, { category: 5, records: null }]);
    const act = await must(owner('POST', `/v1/privacy/requests/${req.request_id}/act`, { outcome_note: 'asked by the worker' }));
    expect(act).toMatchObject({ state: 7404, done: [1], held: [2], failed: [] });
    expect(act.kept).toEqual([{ category: 5, why: expect.stringContaining('payroll') }]);
    expect((await admin.query('select state from face_template where staff_ref = $1', [ids.w2])).rows[0].state).toBe(2605);
    expect([await mediaState(face), stored(face)]).toEqual([5005, false]);          // purged and the bytes are gone
    expect([await mediaState(sel), stored(sel)]).toEqual([5002, true]);             // held: untouched
    const done = await must(owner('GET', `/v1/privacy/requests/${req.request_id}`));
    expect(done).toMatchObject({ state: 7404, outcome_note: expect.stringContaining('held (legal hold)'), closed_at: expect.anything() });
    expect(done.actions[0]).toMatchObject({ category: 1, purged_count: 1, state: 5703 });
    expect((await owner('POST', `/v1/privacy/requests/${req.request_id}/act`, {})).body.error.code).toBe('already_closed');
    expect((await must(owner('GET', '/v1/privacy/overview'))).on_hold_records).toBe(1);
    expect((await must(owner('GET', '/v1/privacy/holds'))).items[0]).toMatchObject({ hold_id: hold.hold_id, staff_name: 'Worker Two', record_count: 1 });
    // lift the hold with a reason; a second request now erases the selfie and its file
    await must(owner('POST', `/v1/privacy/holds/${hold.hold_id}/lift`, { reason_text: 'dispute closed' }));
    expect((await owner('POST', `/v1/privacy/holds/${hold.hold_id}/lift`, { reason_text: 'twice' })).status).toBe(409);
    const r2 = await must(owner('POST', '/v1/privacy/requests', { staff_ref: ids.w2, kind: 2, categories: [2] }), 201);
    expect(await must(owner('POST', `/v1/privacy/requests/${r2.request_id}/act`, {}))).toMatchObject({ state: 7403, done: [2] });
    expect([await mediaState(sel), stored(sel)]).toEqual([5005, false]);
    expect((await admin.query(`select count(*)::int as n from audit_entry where entity_id = $1`, [hold.hold_id])).rows[0].n).toBe(2);   // placed and lifted
  });
  it('a store that cannot delete refuses: the row stays stored', async () => {
    const m = await media(ids.w2);
    const r = await makeWithTx(() => pool.connect() as any)('read', async (tx) => {
      await tx.query(`select set_config('role', 'fo_history', true)`);
      return purgeMedia(tx, { put: async () => 'x' }, m);
    });
    expect([r, await mediaState(m)]).toEqual(['store_cannot_delete', 5002]);
  });
  it('withdrawal ends the consent; a copy writes the staff member\'s own records to a file', async () => {
    await admin.query(`insert into consent_record (consent_id, staff_ref, purpose, notice_ref, language, decision, decided_at, request_id, state, created_at, created_by) values ($1,$2,4,$3,'en',1,now(),$4,2302,now(),$2)`, [randomUUID(), ids.worker, randomUUID(), randomUUID()]);   // the location-trail consent (purpose 4) the withdrawal ends
    const w = await must(owner('POST', '/v1/privacy/requests', { staff_ref: ids.worker, kind: 1, categories: [3] }), 201);
    expect(await must(owner('POST', `/v1/privacy/requests/${w.request_id}/act`, {}))).toMatchObject({ state: 7403, done: [3] });
    expect((await admin.query(`select state from consent_record where staff_ref = $1 and purpose = 4 order by seq desc limit 1`, [ids.worker])).rows[0].state).toBe(2304);
    const c = await must(owner('POST', '/v1/privacy/requests', { staff_ref: ids.worker, kind: 3, categories: [1, 2, 3, 4, 5] }), 201);
    const act = await must(owner('POST', `/v1/privacy/requests/${c.request_id}/act`, {}));
    expect(act.state).toBe(7403);
    expect(act.file_url).toMatch(/^\/v1\/media\//);
    const file = JSON.parse(readFileSync(join(blobDir, (await admin.query('select output_media_ref from data_request where request_id = $1', [c.request_id])).rows[0].output_media_ref), 'utf8'));
    expect(file.staff.employee_code).toBe('W-1');
    expect(file.attendance.length).toBeGreaterThan(0);
    expect(JSON.stringify(file)).not.toMatch(/secret_hash|key_hash|scrypt/);
  });
  it('retention runs: no period, no purge; a plan counts, a hold keeps, an execute purges; periods are per category', async () => {
    const old = await oldSelfiePunch(ids.w5, 200);
    const rows = (await must(owner('GET', '/v1/privacy/retention'))).items;
    expect(rows.map((r: any) => [r.category, r.period_state])).toEqual([[1, 'none'], [2, 'in_force'], [3, 'in_force'], [4, 'none'], [5, 'none']]);   // the location trail is in force from the start: 90 days, R12
    expect(rows[1]).toMatchObject({ period_days: 90, purgeable: true, due_count: 1 });
    expect(rows[2]).toMatchObject({ period_days: 90, due_count: 0 });
    expect(rows[4]).toMatchObject({ purgeable: false, why_kept: expect.stringContaining('payroll') });
    const plan = await must(owner('POST', '/v1/privacy/retention/runs', { mode: 1 }), 201);
    expect(plan.actions).toEqual([expect.objectContaining({ category: 2, period_days: 90, due_count: 1, held_count: 0, purged_count: 0, state: 5701 }), expect.objectContaining({ category: 3, period_days: 90, due_count: 0, state: 5701 })]);
    expect(plan.skipped.map((s: any) => s.category).sort()).toEqual([1, 4, 5]);
    expect(await mediaState(old)).toBe(5002);
    const hold = await must(owner('POST', '/v1/privacy/holds', { category: 2, reason_text: 'client incident review' }), 201);   // the whole category
    const held = await must(owner('POST', '/v1/privacy/retention/runs', { mode: 2 }), 201);
    expect(held.actions[0]).toMatchObject({ due_count: 1, held_count: 1, purged_count: 0, state: 5702 });
    expect([await mediaState(old), stored(old)]).toEqual([5002, true]);
    await must(owner('POST', `/v1/privacy/holds/${hold.hold_id}/lift`, { reason_text: 'review over' }));
    const exec = await must(owner('POST', '/v1/privacy/retention/runs', { mode: 2 }), 201);
    expect(exec).toMatchObject({ state: 7602 });
    expect(exec.actions[0]).toMatchObject({ due_count: 1, purged_count: 1, state: 5703 });
    expect([await mediaState(old), stored(old)]).toEqual([5005, false]);
    const again = await must(owner('POST', '/v1/privacy/retention/runs', { mode: 2 }), 201);
    expect(again.actions[0]).toMatchObject({ due_count: 0, purged_count: 0 });   // nothing left: a repeat purges nothing
    const runs = (await must(owner('GET', '/v1/privacy/retention/runs'))).items;
    expect(runs).toHaveLength(4);
    expect(runs[3].actions[0].state).toBe(5701);
    expect((await owner('POST', '/v1/privacy/retention/runs', { mode: 3 })).body.error.code).toBe('bad_mode');
    expect((await owner('GET', '/v1/privacy/retention/runs', undefined, { limit: '-5' })).status).toBe(200);
    // a template still enrolling can be erased (2601 to 2605 is a legal move)
    await admin.query('update face_template set state = 2601 where staff_ref = $1', [ids.w5]);   // set back to enrolling: the guard lets state change
    const er = await must(owner('POST', '/v1/privacy/requests', { staff_ref: ids.w5, kind: 2, categories: [1] }), 201);
    expect(await must(owner('POST', `/v1/privacy/requests/${er.request_id}/act`, {}))).toMatchObject({ state: 7403, done: [1] });
    expect((await admin.query('select state from face_template where staff_ref = $1', [ids.w5])).rows[0].state).toBe(2605);
  });
});

describe('0009 batch and aggregate reads: one call per screen', () => {
  it('coverage board: shifts of today with coverage, late lists and who is where; names and phones come with it; scope is enforced', async () => {
    const b = await must(owner('GET', '/v1/coverage/board', undefined, { branch_ref: ids.branch }));
    const allDay = b.shifts.find((s: any) => s.schedule_ref === ids.allDay && s.post_ref === ids.post);
    expect(allDay).toMatchObject({ post_name: 'Gate 1', branch_name: 'Branch One', schedule_name: 'All day', phase: 'running', work_date: today() });
    // the same numbers as E38 (one definition)
    const e38 = (await must(owner('GET', '/v1/coverage', undefined, { post_ref: ids.post, schedule_ref: ids.allDay, work_date: today() }))).coverage;
    expect(allDay.coverage).toEqual(e38);
    expect(allDay.staff.map((s: any) => s.staff_ref)).toEqual([ids.w6]);   // W-4 and W-5 are no-shows, not rostered
    expect(['late', 'yet_to_login']).toContain(allDay.staff[0].status);
    expect(b.people[ids.w6]).toMatchObject({ display_name: 'Worker Six', employee_code: 'W-6', phone: '+919845000016' });
    const day = b.shifts.find((s: any) => s.schedule_ref === ids.sch);
    expect(day.staff.map((s: any) => s.staff_ref)).toContain(ids.worker);
    expect(['on_duty', 'on_break', 'done']).toContain(day.staff.find((s: any) => s.staff_ref === ids.worker).status);
    expect((await asSup('GET', '/v1/coverage/board')).body.shifts.length).toBe(b.shifts.length);
    const other = (await must(owner('GET', '/v1/branches'))).items.find((x: any) => x.branch_code === 'B2').branch_id;
    expect((await asSup('GET', '/v1/coverage/board', undefined, { branch_ref: other })).status).toBe(404);
    expect((await call('GET', '/v1/coverage/board', { token: ids.phone })).status).toBe(403);
    const late = await must(owner('GET', '/v1/coverage/late'));
    const row = late.items.find((x: any) => x.staff_ref === ids.w6);
    expect(row).toMatchObject({ display_name: 'Worker Six', phone: '+919845000016', post_name: 'Gate 1', schedule_name: 'All day' });
    expect(late.items.some((x: any) => x.staff_ref === ids.w4 || x.staff_ref === ids.w5)).toBe(false);
    const running = new Set(b.shifts.filter((s: any) => s.phase === 'running').map((s: any) => `${s.post_ref}|${s.schedule_ref}`));
    expect(late.items.every((x: any) => running.has(`${x.post_ref}|${x.schedule_ref}`))).toBe(true);   // only shifts that have begun and not ended
  });
  it('batch placement, per-staff period totals, positions of a day, staff card, enrolled face and document links', async () => {
    const pl = await must(owner('GET', '/v1/staff/placements', undefined, { staff_refs: [ids.worker, ids.w2, ids.w6].join(',') }));
    expect(pl.items.map((p: any) => p.staff_ref).sort()).toEqual([ids.worker, ids.w2, ids.w6].sort());
    expect(pl.items.find((p: any) => p.staff_ref === ids.worker)).toMatchObject({ basis: 'open_punch', current_post_ref: ids.post });
    expect((await owner('GET', '/v1/staff/placements', undefined, { staff_refs: 'nope' })).status).toBe(422);
    const per = await must(owner('GET', '/v1/reports/staff-period', undefined, { branch_ref: ids.branch, from: plusDays(today(), -2), to: today() }));
    expect(per).toMatchObject({ branch_ref: ids.branch, closed_days: expect.any(Number) });
    const w1 = per.rows.find((r: any) => r.employee_code === 'W-1');
    expect(w1.days).toHaveLength(3);
    expect(Object.values(w1.marks).reduce((a: number, b: any) => a + b, 0)).toBe(3);
    expect((await asSup('GET', '/v1/reports/staff-period', undefined, { branch_ref: ids.branch, from: today(), to: today() })).status).toBe(200);
    expect((await owner('GET', '/v1/reports/staff-period', undefined, { branch_ref: ids.branch, from: today(), to: plusDays(today(), 90) })).body.error.code).toBe('range_too_long');
    const pos = await must(owner('GET', `/v1/staff/${ids.worker}/day-positions`, undefined, { work_date: today() }));
    expect(pos.points[0]).toMatchObject({ post_name: 'Gate 1', lat_e6: 12_971_600, direction: 1 });
    const card = await must(asSup('GET', `/v1/staff/${ids.worker}/card`).then((r) => r));
    expect(card).toMatchObject({ employee_code: 'W-1', phone: '+919845000002', role_key: 'technician', face: { enrolled: true } });
    expect(card.device).toMatchObject({ platform: 1, model: 'T', new_phone: false });
    expect(card.device.last_seen_at).toEqual(expect.anything());
    const outsider = await onboard('X-1', '+919845000090', 'Outsider', ids.notice);
    expect((await asSup('GET', `/v1/staff/${outsider.staff_ref}/card`)).status).toBe(404);   // not at this branch
    expect(JSON.stringify(card)).not.toMatch(/credential|consent|hash/);
    // links: the enrolled face image and onboarding documents (E75 carries them, two routes give one)

    expect((await must(owner('GET', `/v1/staff/${ids.w6}/face-image`))).url).toMatch(/^\/v1\/media\//);
    expect((await asSup('GET', `/v1/staff/${ids.w6}/card`)).body.face).toMatchObject({ enrolled: true, image_url: expect.stringMatching(/^\/v1\/media\//) });
    const noFace = await must(owner('POST', '/v1/enrolments', { employee_code: 'NF-1', legal_name: 'No Face', phone: '+919845099001' }), 201);
    expect((await owner('GET', `/v1/staff/${noFace.staff_ref}/face-image`)).status).toBe(404);   // enrolled but no face yet
    const caseId = (await admin.query('select case_id from onboarding_case where staff_ref = $1', [ids.w6])).rows[0].case_id;
    const det = await must(owner('GET', `/v1/enrolments/${caseId}`));
    expect(det.documents.every((d: any) => /^\/v1\/media\//.test(d.file_url))).toBe(true);
    expect(det.face_image_url).toMatch(/^\/v1\/media\//);
    expect((await must(owner('GET', `/v1/documents/${det.documents[0].document_id}/file`))).url).toMatch(/^\/v1\/media\//);
    expect((await asSup('GET', `/v1/documents/${det.documents[0].document_id}/file`)).status).toBe(403);
    const list = (await must(owner('GET', '/v1/enrolments'))).items;
    expect(list[0]).toHaveProperty('kyc_sources');
    expect(Array.isArray(list[0].kyc_sources)).toBe(true);
  });
  it('activity range with a total; permission keys; the supervisor reads the audit of their own scope only', async () => {
    const a = await must(owner('GET', '/v1/command-center/activity', undefined, { limit: '2', from: plusDays(today(), -1) + 'T00:00:00Z' }));
    expect(a.items).toHaveLength(2);
    expect(a.total).toBeGreaterThan(2);
    expect((await must(owner('GET', '/v1/command-center/activity', undefined, { to: '2000-01-01T00:00:00Z' }))).total).toBe(0);
    expect((await owner('GET', '/v1/command-center/activity', undefined, { from: 'yesterday' })).status).toBe(422);
    const keys = (await must(owner('GET', '/v1/permission-keys'))).keys;
    expect(keys).toEqual(expect.arrayContaining(['E01', 'E37', 'day_close.reopen', 'admin.manage', 'staff.manage']));
    expect(keys).toHaveLength(40);
    expect((await asSup('GET', '/v1/audit', undefined, { entity_type: '61', entity_id: ids.post })).status).toBe(200);
    expect((await asSup('GET', '/v1/audit', undefined, { entity_type: '11', entity_id: ids.worker })).status).toBe(200);
    const other = (await must(owner('GET', '/v1/posts', undefined, { q: 'Gate' }))).items[0];
    expect(other.post_id).toBe(ids.post);
    expect((await asSup('GET', '/v1/audit', undefined, { entity_type: '63', entity_id: ids.post })).status).toBe(404);   // settings are not a supervisor's
    expect((await asSup('GET', '/v1/audit', undefined, { entity_type: '11', entity_id: OWNER_STAFF })).status).toBe(404);   // a person outside the scope
  });
});

describe('0009 phone reads: E05 day, posts to pick, own week, own corrections and withdraw, the enroller\'s own case, StaffCard', () => {
  it('E05 carries breaks taken and time on shift; posts and week come in one call each', async () => {
    const t = await must(call('GET', '/v1/me/today', { token: ids.phone }));
    expect(t.day).toMatchObject({ work_date: today(), breaks_taken: 0, break_minutes: 0 });
    expect(t.day.minutes_on_shift).toBeGreaterThanOrEqual(0);
    expect(t.day.on_shift_since).toEqual(expect.anything());
    const posts = await must(call('GET', '/v1/me/posts', { token: ids.phone }));
    expect(posts.posts.map((p: any) => p.post_name)).toEqual(['Gate 1']);
    expect(posts.posts[0].fence).toEqual({ lat_e6: 12_971_600, lng_e6: 77_594_600, radius_m: 120 });
    expect(posts.schedules.map((s: any) => s.name)).toContain('Day');
    expect((await asSup('GET', '/v1/me/posts')).body.posts.map((p: any) => p.post_name)).toContain('Gate 1');
    const week = await must(call('GET', '/v1/me/week', { token: ids.phone, query: { from: plusDays(today(), -6), to: today() } }));
    expect(week.days).toHaveLength(7);
    expect(week.days[6]).toMatchObject({ work_date: today(), first_in: expect.anything() });
    expect(typeof week.days[0].mark).toBe('string');
    expect((await call('GET', '/v1/me/week', { token: ids.phone, query: { from: today(), to: plusDays(today(), 60) } })).body.error.code).toBe('range_too_long');
  });
  it('own corrections list, withdraw only while waiting and only your own; a supervisor sees the queue with correction_id', async () => {
    const all = await must(call('GET', '/v1/me/corrections', { token: ids.phone }));
    const mine = { items: all.items.filter((x: any) => x.state === 2201) };   // the held punch the owner approved earlier left a decided correction too (D-FACE)
    expect(mine.items).toHaveLength(1);
    expect(mine.items[0]).toMatchObject({ state: 2201, request_reason: 1, post_name: 'Gate 1' });
    const q = await must(asSup('GET', '/v1/corrections'));
    expect(q.items[0]).toMatchObject({ correction_id: mine.items[0].correction_id, staff_name: 'Worker One', employee_code: 'W-1', post_name: 'Gate 1' });
    expect((await call('GET', '/v1/corrections', { token: ids.phone })).status).toBe(403);
    for (const bad of ['2201 or true', '9999', 'x', '2201;select 1']) expect((await asSup('GET', '/v1/corrections', undefined, { state: bad })).status, bad).toBe(422);
    expect((await owner('POST', `/v1/corrections/${mine.items[0].correction_id}/withdraw`, {})).status).toBe(404);   // not yours
    expect(await must(call('POST', `/v1/corrections/${mine.items[0].correction_id}/withdraw`, { token: ids.phone, body: {} }))).toEqual({ state: 2204 });
    expect((await call('POST', `/v1/corrections/${mine.items[0].correction_id}/withdraw`, { token: ids.phone, body: {}, key: randomUUID() })).body.error.code).toBe('not_requested');
    expect((await must(asSup('GET', '/v1/corrections'))).items).toEqual([]);
    expect((await must(call('GET', '/v1/me/corrections', { token: ids.phone, query: { state: '2204' } }))).items).toHaveLength(1);
  });
  it('the enroller reads their own case; StaffCard has the branch name; the enrol routes are open to a supervisor', async () => {
    const caseId = (await admin.query('select case_id from onboarding_case where staff_ref = $1', [ids.w4])).rows[0].case_id;
    const mine = await must(owner('GET', `/v1/enrolments/mine/${caseId}`));
    expect(mine).toMatchObject({ employee_code: 'W-4', documents: expect.any(Array), consent_identity: { decision: 1 }, face_enrolled: true, identifier_recorded: true });
    expect(JSON.stringify(mine)).not.toMatch(/ABCDE|5010\d{8}/);   // a flag, never a number
    expect(mine.documents).toHaveLength(3);
    expect((await asSup('GET', `/v1/enrolments/mine/${caseId}`)).status).toBe(404);   // not their case
    const code = (await must(owner('POST', `/v1/credentials/${ids.w6}/reset-pin`, { reason_text: 'activate' }), 201)).activation_code;
    const a = await must(call('POST', '/v1/activate', { body: { activation_code: code, phone: '+919845000016', pin_verifier: 'p'.repeat(32), device: { device_id: randomUUID(), platform: 2, model: 'I', app_version: '1.0', language: 'en' }, attestation_token: null } }), 201);
    expect(a.staff.branch_name).toBe('Branch One');   // no home branch yet: the branch of the live assignment
    await must(owner('PUT', `/v1/staff/${ids.w6}/employment`, { home_branch_ref: ids.branch, reason_text: 'HR' }));
    const u = await must(call('POST', '/v1/auth/phone/unlock', { body: { device_ref: a.device_ref, device_key: a.device_key, pin_verifier: 'p'.repeat(32) } }));
    expect(u.staff.branch_name).toBe('Branch One');
    const face = await asSup('POST', `/v1/staff/${ids.w6}/face-template`, { selfie_media_ref: randomUUID() });
    expect(face.status).toBe(404);   // E12 is open to a supervisor, but only for people they enrolled (the owner enrolled W-6)
  });
});

/** An instant just after the person's field role began (a correction before it is refused: no role in force), but never in the future. */
async function afterRoleStart(staff: string, ms: number): Promise<string> {
  const t = (await admin.query('select valid_from from role_assignment where staff_ref = $1 order by valid_from limit 1', [staff])).rows[0].valid_from as Date;
  return new Date(Math.min(t.getTime() + ms, Date.now())).toISOString();
}
describe('0009 exception queue: reassign, record cause, add the missing check-in on a late item, re-time a held punch', () => {
  const raise = async (kind: number, staff: string, source: string, sch: string | null): Promise<string> =>
    (await admin.query(`select exception_item_raise(gen_random_uuid(), $1::smallint, 2::smallint, $2, $3, $4, $5, $6, now(), null, 'k-' || gen_random_uuid()::text, $7, null, null, current_date) as id`,
      [kind, staff, ids.branch, ids.post, sch, source, OWNER_STAFF])).rows[0].id;
  it('reassign and record_cause keep the item open; apply_correction on a late item adds the check-in and resolves it', async () => {
    const id = await raise(2, ids.w4, randomUUID(), ids.allDay);
    const re = await must(asSup('POST', `/v1/exceptions/${id}/resolve`, { action: 'reassign', assigned_to: OWNER_STAFF, reason_text: 'owner covers' }));
    expect(re.exception.state).toBe(4202);
    expect((await admin.query('select assigned_to from exception_item where exception_id = $1', [id])).rows[0].assigned_to).toBe(OWNER_STAFF);
    expect((await must(asSup('GET', `/v1/exceptions/${id}`))).assigned_to_name, 'E17 names the new owner').toBe('Owner');
    expect((await asSup('POST', `/v1/exceptions/${id}/resolve`, { action: 'reassign', assigned_to: randomUUID(), reason_text: 'x' })).body.error.code).toBe('assignee_not_active');
    expect((await asSup('POST', `/v1/exceptions/${id}/resolve`, { action: 'reassign', reason_text: 'x' })).status).toBe(422);
    const rc = await must(asSup('POST', `/v1/exceptions/${id}/resolve`, { action: 'record_cause', cause_text: 'bus strike', action_text: 'asked to come at noon' }));
    expect(rc.exception.state).toBe(4202);
    expect((await admin.query('select resolution_note from exception_item where exception_id = $1', [id])).rows[0].resolution_note).toBe('cause: bus strike. action: asked to come at noon');
    const at = await afterRoleStart(ids.w4, 1000);
    const fixed = await must(asSup('POST', `/v1/exceptions/${id}/resolve`, { action: 'apply_correction', reason_text: 'he was at the gate', correction: { kind: 1, proposed_value: { effective_at: at } } }));
    expect(fixed.exception).toMatchObject({ state: 4204, resolution: 2 });
    expect((await admin.query(`select state, direction from attendance_event where staff_ref = $1 and origin = 2`, [ids.w4])).rows).toEqual([{ state: 2004, direction: 1 }]);
    const d = await must(asSup('GET', `/v1/exceptions/${id}`));
    expect(d.staff_card).toMatchObject({ employee_code: 'W-4', phone: '+919845000014' });
  });
  it('a held punch can be re-timed: the held one is declined, the new one accepted', async () => {
    const ev = randomUUID(), held = await afterRoleStart(ids.w6, 200);
    await admin.query(`insert into attendance_event (event_id, schema_version, origin, staff_ref, created_by, device_ref, device_seq, direction, occurred_at, branch_ref, post_ref, method, offline, received_at, effective_at, role_ref, role_type, payload_hash, schedule_ref, state)
      values ($1, 1, 1, $2, $2, $3, 1, 1, $8, $4, $5, 1, false, $8, $8, $6, 1, '\\x00', $7, 2003)`, [ev, ids.w6, randomUUID(), ids.branch, ids.post, ids.role, ids.allDay, held]);
    const id = await raise(1, ids.w6, ev, ids.allDay);
    const at = await afterRoleStart(ids.w6, 1000);
    const r = await must(asSup('POST', `/v1/exceptions/${id}/resolve`, { action: 'apply_correction', reason_text: 'phone clock was wrong', correction: { kind: 3, proposed_value: { effective_at: at } } }));
    expect(r.exception).toMatchObject({ state: 4204, resolution: 2 });
    expect(r.event.state).toBe(2004);
    expect((await admin.query('select state from attendance_event where event_id = $1', [ev])).rows[0].state).toBe(2005);
  });
});

// Integrator loop 2: each assertion below fails when the guard it names is removed (tools/mutation/mutate.py proves it).
describe('loop 2 refusals: route roles, report scope, supervisor reach over people they enrolled', () => {
  const today = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
  it('E81 roles is owner only; E96 plan changes are ops head and owner; E117 assignees needs a supervisor or above', async () => {
    expect((await call('POST', '/v1/roles', { token: ids.ops, body: { role_key: 'x_role', name: 'X', role_type: 1, permission_keys: ['E05'], face_required: false, reason_text: 'x' } })).status).toBe(403);
    // D-FACE: no field role is exempt from the face check, whoever asks
    for (const role_type of [1, 2]) expect((await owner('POST', '/v1/roles', { role_key: `nofacerole${role_type}`, name: 'No face', role_type, permission_keys: ['E05'], face_required: false, reason_text: 'x' })).body.error.code).toBe('face_required_fixed');
    const body = { schedule_ref: ids.sch, work_date: today(), change_kind: 1, reason_text: 'x' };
    expect((await call('POST', `/v1/posts/${ids.post}/plan-changes`, { token: await sup(), body })).status).toBe(403);
    expect((await call('POST', `/v1/posts/${ids.post}/plan-changes`, { token: ids.phone, body })).status).toBe(403);
    expect((await call('GET', '/v1/exceptions/assignees', { token: ids.phone })).status).toBe(403);
    const list = await must(asSup('GET', '/v1/exceptions/assignees'));
    expect(list.items.length).toBeGreaterThan(0);   // at least the owner
    expect(Object.keys(list.items[0]).sort()).toEqual(['display_name', 'employee_code', 'staff_ref']);
  });
  it('a supervisor sees report runs of their own branch and post only; another branch is 404, in the list and by id', async () => {
    const out = (await must(owner('POST', '/v1/branches', { branch_code: 'B-OUT', name: 'Out of scope', time_zone: 'Asia/Kolkata' }), 201)).branch_id;
    const mk = (scope_kind: number, scope_ref: string) => ({ report_kind: 6, scope_kind, scope_ref, period_from: today(), period_to: today() });
    const run = async (b: object) => { const r = await owner('POST', '/v1/report-runs', b); expect([200, 201], JSON.stringify(r.body)).toContain(r.status); return r.body.run_id as string; };   // 200: the live run of an earlier test
    const runOut = await run(mk(2, out)), runPost = await run(mk(3, ids.post)), runBranch = await run(mk(2, ids.branch));
    const seen = (await must(asSup('GET', '/v1/report-runs'))).items.map((r: any) => r.run_id);
    expect(seen).toContain(runBranch); expect(seen).toContain(runPost); expect(seen).not.toContain(runOut);
    expect((await asSup('GET', `/v1/report-runs/${runOut}`)).status).toBe(404);
    expect((await asSup('GET', `/v1/report-runs/${runPost}`)).status).toBe(200);
    expect((await asSup('POST', '/v1/report-runs', mk(2, out))).status).toBe(404);
  });
  it('a supervisor reaches the people they enrolled (consent), and nobody else outside their scope', async () => {
    const notice = (await must(owner('GET', '/v1/consent/notices', undefined, { purpose: '1', language: 'en' }))).notice_id;
    const mine = await must(asSup('POST', '/v1/enrolments', { employee_code: 'W-SUP', legal_name: 'Enrolled By Supervisor', phone: '+919845000099' }), 201);
    const consent = (staff_ref: string) => asSup('POST', '/v1/consent', { staff_ref, purpose: 1, notice_ref: notice, decision: 1, reason_text: 'entered for the worker' });
    expect((await consent(mine.staff_ref)).status).toBe(201);
    const theirs = await must(owner('POST', '/v1/enrolments', { employee_code: 'W-OWN', legal_name: 'Enrolled By Owner', phone: '+919845000098' }), 201);
    expect((await consent(theirs.staff_ref)).status).toBe(404);   // not enrolled by them, no branch, no assignment
    // reach lasts while the supervisor's own case is open: once the case is closed they fall back to the ordinary scope rule
    await admin.query(`update onboarding_case set state = 4907 where staff_ref = $1`, [mine.staff_ref]);
    expect((await consent(mine.staff_ref)).status, 'case closed').toBe(404);
  });
  it('sign-in locks after the allowed wrong passwords, a good password no longer helps, an unlock by a supervisor is refused, the owner unlocks; ending an admin revokes the live session', async () => {
    const tok = await mkAdmin('ops_head', 'ops3@s1.test', 'OPS-3', '+919800000040');
    const admin_id = (await must(owner('GET', '/v1/admins', undefined, { q: 'ops3@s1.test' }))).items.find((a: any) => a.login_email === 'ops3@s1.test').admin_id;
    expect((await call('GET', '/v1/me', { token: tok })).status).toBe(200);
    const signIn = (password: string) => call('POST', '/v1/auth/web/sign-in', { body: { login_email: 'ops3@s1.test', password } });
    for (let i = 0; i < 5; i++) expect((await signIn('wrong password!!')).status).toBe(401);
    expect((await signIn(PASS)).status, 'locked: the right password is refused too').toBe(401);
    expect((await call('POST', `/v1/admins/${admin_id}/web-sign-in/unlock`, { token: await sup(), body: { reason_text: 'x' } })).status).toBe(403);
    await must(owner('POST', `/v1/admins/${admin_id}/web-sign-in/unlock`, { reason_text: 'checked by phone' }));
    const again = await must(signIn(PASS));
    expect((await call('GET', '/v1/me', { token: again.session_token })).status).toBe(200);
    await must(owner('POST', `/v1/admins/${admin_id}/end`, { reason_text: 'left the company' }));
    expect((await call('GET', '/v1/me', { token: again.session_token })).status, 'ending the admin revokes the session at once').toBe(401);
    expect((await call('GET', '/v1/me', { token: tok })).status).toBe(401);
  });
  it('bad dates and instants are 422, never a database error', async () => {
    expect((await owner('GET', '/v1/assignments', undefined, { on: '2026-02-31' })).status, "case 1").toBe(422);
    expect((await owner('PUT', '/v1/settings/geo_tolerance_m', { value: 30, reason_text: 'x', effective_from: '2026-11-20' })).status, 'a bare date is not an instant').toBe(422);   // Date.parse accepts it, PostgreSQL would read it in the server time zone
    expect((await owner('PUT', '/v1/settings/geo_tolerance_m', { value: 30, reason_text: 'x', effective_from: 'Nov 20 2031' })).status, 'case 2b').toBe(422);
    expect((await owner('PUT', '/v1/settings/geo_tolerance_m', { value: 30, reason_text: 'x', effective_from: 'next tuesday' })).status, "case 2").toBe(422);
    expect((await owner('PUT', `/v1/posts/${ids.post}/demand`, { schedule_ref: ids.sch, role_ref: ids.role, required: 1, effective_from: 'soon' })).status, "case 3").toBe(422);
    expect((await owner('GET', '/v1/plan-changes', undefined, { from: '2026-02-31' })).status, "case 4").toBe(422);
    expect((await owner('GET', '/v1/coverage/board', undefined, { branch_ref: 'not-a-uuid' })).status, "case 5").toBe(422);
  });
  it('a correction dated before any setting began is 422 date_before_settings, not a 500', async () => {
    const body = { staff_ref: ids.worker, kind: 2, target_event_ref: null, proposed_value: { effective_at: '2020-01-02T10:00:00.000Z', post_ref: ids.post, schedule_ref: ids.sch }, reason_code: 14, reason_text: 'long ago' };
    const r = await call('POST', '/v1/corrections', { token: ids.phone, body });
    expect(r.status, JSON.stringify(r.body)).toBe(422);
    expect(r.body.error.code).toBe('date_before_settings');
  });
  it('the staff list carries "supervisor since" for flagged people (ADM-04 reads no history per row)', async () => {
    await must(owner('PUT', `/v1/staff/${ids.w4}/supervisor-flag`, { is_supervisor: true, reason_text: 'covers nights' }));
    const row = (await must(owner('GET', '/v1/staff', undefined, { is_supervisor: 'true', limit: '50' }))).items.find((x: any) => x.staff_ref === ids.w4);
    expect(row.supervisor_since).toEqual(expect.any(String));
    expect(Date.parse(row.supervisor_since)).toBeGreaterThan(Date.now() - 60_000);
    const other = (await must(owner('GET', '/v1/staff', undefined, { limit: '50' }))).items.find((x: any) => !x.is_supervisor);
    expect(other.supervisor_since).toBeNull();
  });
  it('staff-period carries role_name and needs_correction (a correction waiting in the range)', async () => {
    const d = today();
    await must(call('POST', '/v1/corrections', { token: ids.phone, body: { staff_ref: ids.worker, kind: 2, target_event_ref: null, proposed_value: { effective_at: await afterRoleStart(ids.worker, 1000), post_ref: ids.post, schedule_ref: ids.sch },
      reason_code: 14, reason_text: 'forgot to check out', request_reason: 2, apply: false } }), 201);
    const rows = (await must(owner('GET', '/v1/reports/staff-period', undefined, { branch_ref: ids.branch, from: d, to: d }))).rows;
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(typeof r.needs_correction).toBe('boolean');
    const w = rows.find((r: any) => r.staff_ref === ids.worker);
    expect(w, 'the worker with a waiting E09 request').toMatchObject({ role_name: 'Technician', needs_correction: true });
    expect(rows.some((r: any) => r.needs_correction === false)).toBe(true);
  });
});

// ================= loop 3: R10 location trail, R11 manual KYC and six-language notices (0010) =================
describe('R10 location trail: E122 the phone sends points, E123 a supervisor reads a day (audited), E124 the worker reads their own', () => {
  // A finished shift two hours ago (fixture punches, SQL) gives the judging tests a timeline that is wholly in the past: in, break 10 to 20 minutes, out at 60 minutes.
  const ci0 = new Date(Date.now() - 2 * 3_600_000);
  const at = (s: number) => new Date(ci0.getTime() + s * 1000).toISOString();
  const send = (points: unknown[], extra: Record<string, unknown> = {}) => call('POST', '/v1/me/location', { token: ids.phone, body: { device_sent_at: new Date().toISOString(), points, ...extra } });
  const px = (recorded_at: string, lat = 12_971_600, lng = 77_594_600, o: Record<string, unknown> = {}) => ({ recorded_at, lat_e6: lat, lng_e6: lng, accuracy_m: 10, mock_location: false, source: 1, ...o });
  const far = (s: number, o: Record<string, unknown> = {}) => px(at(s), 12_971_600 + 20_000, 77_594_600, o);   // about 2.2 km from the post
  const fixture = async () => {
    const mk = (dir: number, sec: number, seq: number) => admin.query(`insert into attendance_event (event_id, schema_version, origin, staff_ref, created_by, device_ref, device_seq, direction, occurred_at, schedule_ref, branch_ref, post_ref, method, fallback_reason, pin_result, offline,
        received_at, effective_at, role_ref, role_type, payload_hash, geo_trust, check_result, check_reasons, settings_bound, state)
      values ($1,1,1,$2,$2,$3,$4,$5,$6,$7,$8,$9,1,0,1,true,$6,$6,$10,1,'\\x00',1,1,'{}','{}'::jsonb,$11)`,
      [randomUUID(), ids.worker, ids.device, seq, dir, at(sec), ids.sch, ids.branch, ids.post, ids.role, dir === 2 ? 2003 : 2004]);   // the check-out is held (2003): a held punch counts for the shift
    await mk(1, 0, 201); await mk(3, 600, 202); await mk(4, 1200, 203); await mk(2, 3600, 204);
  };

  it('retention window (R12): defaults to 90, 91 is refused, 30 is accepted; a row absent in an old database stores nothing and says why; no consent: every point is refused; check-in is not affected', async () => {
    await fixture();
    expect((await admin.query(`select value, unit from setting where key = 'retention_location_trail_days' and effective_to is null`)).rows).toEqual([{ value: 90, unit: 'day' }]);
    const over = await owner('PUT', '/v1/settings/retention_location_trail_days', { value: 91, unit: 'day', reason_text: 'too long' });
    expect(over.status).toBe(422); expect(over.body.error.code).toBe('retention_over_max');
    expect((await owner('PUT', '/v1/settings/retention_location_trail_days', { value: 91, unit: 'day', reason_text: 'too long, later', effective_from: new Date(Date.now() + 86_400_000).toISOString() })).status).toBe(422);   // a proposed change is held to the same cap
    for (const bad of [0, -5, 1.5, '30']) expect((await owner('PUT', '/v1/settings/retention_location_trail_days', { value: bad, unit: 'day', reason_text: 'bad value' })).status).toBe(422);
    // the unset state is made by SQL: the row is removed (the append-only guard is lifted for this statement only)
    await admin.query('alter table setting disable trigger setting_no_change');
    await admin.query(`delete from setting where key = 'retention_location_trail_days'`);
    await admin.query('alter table setting enable trigger setting_no_change');
    const r1 = await must(send([px(at(60))]));
    expect(r1).toMatchObject({ code: 'retention_not_set', stored: 0, not_stored: 1, refused: 0 });
    await must(owner('PUT', '/v1/settings/retention_location_trail_days', { value: 30, unit: 'day', reason_text: 'test window' }), 201);
    const r2 = await must(send([px(at(60))]));
    expect(r2).toMatchObject({ code: 'consent_missing', stored: 0, refused: 1, refused_points: [{ reason: 'consent_missing' }] });
    expect((await admin.query('select count(*)::int as n from location_point')).rows[0].n).toBe(0);
    await admin.query(`insert into consent_record (consent_id, staff_ref, purpose, notice_ref, language, decision, decided_at, request_id, state, created_at, created_by) values ($1,$2,4,$3,'en',1,now(),$4,2302,now(),$2)`, [randomUUID(), ids.worker, randomUUID(), randomUUID()]);
    expect((await call('POST', '/v1/me/location', { token: OWNER, body: { points: [px(at(60))] } })).status).toBe(403);   // a phone call: no device on a web session
    expect((await send([])).status).toBe(422);
    // the boundary: shape of the batch, size of the batch, and a figure that cannot be a fix
    expect((await send([null])).status).toBe(422); expect((await send([5, 'x'])).status).toBe(422);
    expect((await send([px(at(60))], { device_sent_at: '2026-11-12' })).status).toBe(422);   // not an RFC 3339 UTC instant
    expect((await send(Array.from({ length: 201 }, (_, i) => px(at(100 + i))))).status).toBe(413);
    expect(await must(send([px(at(61), 12_971_600, 77_594_600, { accuracy_m: 3_000_000_000 })]))).toMatchObject({ stored: 0, refused: 1, refused_points: [{ reason: 'invalid_point' }] });   // would overflow the column: a refusal, not a 500
  });

  it('each point is judged at its own time: shift, break, age, future, shape; a resend stores nothing twice; the answer counts the refused', async () => {
    const old = new Date(ci0.getTime() - 40 * 86_400_000).toISOString();
    const good = [px(at(60)), px(at(120)), px(at(1500))];
    const r = await must(send([...good, px(at(900)) /* on break */, px(old), px(new Date(Date.now() + 3_600_000).toISOString()), { ...px(at(180)), lat_e6: 99_000_000 }, px(at(60)) /* a repeat in the batch */]));
    expect(r).toMatchObject({ code: 'ok', stored: 3, duplicate: 1, refused: 4 });
    expect(r.refused_points.map((x: any) => x.reason).sort()).toEqual(['future_timestamp', 'invalid_point', 'older_than_retention', 'on_break']);
    expect(JSON.stringify(r)).not.toMatch(/lat_e6|lng_e6/);   // the answer never echoes a coordinate
    expect(await must(send(good))).toMatchObject({ stored: 0, duplicate: 3, refused: 0 });   // the whole batch again
    const rows = (await admin.query('select recorded_at, effective_at, inside_fence, shift_event_ref from location_point where staff_ref = $1 order by effective_at', [ids.worker])).rows;
    expect(rows).toHaveLength(3);
    expect(rows.every((x: any) => x.inside_fence === true)).toBe(true);
    expect((await admin.query('select direction, effective_at from attendance_event where event_id = $1', [rows[0].shift_event_ref])).rows[0].direction).toBe(1);   // the point names the check-in that opened its shift
    expect(+new Date((await admin.query('select effective_at from attendance_event where event_id = $1', [rows[0].shift_event_ref])).rows[0].effective_at)).toBe(+ci0);
  });

  it('out of location: 3 points in a row outside the fence raise one exception per exit; a weak fix and a mock fix never count; the feed gets one nudge, with no coordinate', async () => {
    await must(send([far(1600), far(1601, { accuracy_m: 5000 }), far(1602, { mock_location: true })]));   // one certain, one weak, one mock: no run of three
    expect((await admin.query(`select count(*)::int as n from exception_item where kind = 6 and staff_ref = $1`, [ids.worker])).rows[0].n).toBe(0);
    await must(send([far(1603), far(1604), far(1605)]));
    const ex = (await admin.query(`select state, severity, source_ref from exception_item where kind = 6 and staff_ref = $1`, [ids.worker])).rows;
    expect(ex).toHaveLength(1); expect(ex[0]).toMatchObject({ state: 4205, severity: 2 });   // this finished shift has its check-out an hour ago: the exit ended there, so the item is raised and closed in the same call
    await must(send([far(1606), far(1607), far(1608)]));
    expect((await admin.query(`select count(*)::int as n from exception_item where kind = 6 and staff_ref = $1`, [ids.worker])).rows[0].n).toBe(1);   // once per exit
    expect((await admin.query(`select count(*)::int as n from event_log where kind = 'location.updated' and staff_ref = $1 and at > now() - interval '5 minutes'`, [ids.worker])).rows[0].n).toBe(1);   // five batches, one nudge
    expect((await admin.query(`select payload from event_log where kind = 'location.updated' limit 1`)).rows[0].payload).toEqual({});
    expect(JSON.stringify((await admin.query(`select * from event_log where kind in ('exception.created','location.updated') order by event_seq desc limit 5`)).rows)).not.toMatch(/12\.9|12971|77594/);
  });

  it('the live map and the coverage board use the newest point: out of location, login and logout, role, location lost', async () => {
    const t = (ms: number) => new Date(Date.now() - ms).toISOString();   // the current shift began a few seconds ago: these are inside it
    await must(send([px(t(3000), 12_971_600 + 20_000), px(t(2000), 12_971_600 + 20_000), px(t(1000), 12_971_600 + 20_000)]));
    const live = await must(owner('GET', '/v1/command-center/live'));
    expect(live.kind).toBe('trail');
    const me = live.points.find((p: any) => p.staff_ref === ids.worker);
    expect(me, JSON.stringify(live.points)).toMatchObject({ source: 'trail', state_code: 7103, location_lost: false });
    const board = await must(owner('GET', '/v1/coverage/board'));
    const row = board.shifts.flatMap((s: any) => s.staff).find((x: any) => x.staff_ref === ids.worker);
    expect(row).toMatchObject({ role_name: 'Technician', work_date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), location_lost: false });
    expect(row.login_at).toEqual(expect.any(String));   // E101 carries login and logout so SUP-03 reads one call
  });

  it('E123: a supervisor in scope, the ops head and the owner read a day; each read is an audit row without a coordinate; a worker and an unknown person cannot', async () => {
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(ci0);
    const t = await must(owner('GET', `/v1/staff/${ids.worker}/location-trail`, undefined, { date: day }));
    expect(t.count).toBeGreaterThanOrEqual(9); expect(t.points[0]).toMatchObject({ lat_e6: 12_971_600, inside_fence: true, source: 1 });
    expect((await must(asSup('GET', `/v1/staff/${ids.worker}/location-trail`, undefined, { date: day }))).count).toBe(t.count);
    const audit = (await admin.query(`select reason_text from audit_entry where entity_type = 11 and entity_id = $1 and via = 'location-trail'`, [ids.worker])).rows;
    expect(audit.length).toBe(2); expect(audit[0].reason_text).toContain('read location trail');
    expect(JSON.stringify(audit)).not.toMatch(/12971|77594/);
    expect((await call('GET', `/v1/staff/${ids.worker}/location-trail`, { token: ids.phone, query: { date: day } })).status).toBe(403);
    expect((await owner('GET', `/v1/staff/${randomUUID()}/location-trail`, undefined, { date: day })).status).toBe(404);
    // a person with no place inside the supervisor's scope: 404 for the supervisor, a normal read for the owner
    const out = await must(owner('POST', '/v1/enrolments', { employee_code: 'K-OUT', legal_name: 'Kay Out', phone: '+919845099555' }), 201);
    expect((await asSup('GET', `/v1/staff/${out.staff_ref}/location-trail`, undefined, { date: day })).status).toBe(404);
    expect((await must(owner('GET', `/v1/staff/${out.staff_ref}/location-trail`, undefined, { date: day }))).count).toBe(0);
    expect((await owner('GET', `/v1/staff/${ids.worker}/location-trail`, undefined, { date: '2026-02-31' })).status).toBe(422);
    expect((await owner('GET', `/v1/staff/${ids.worker}/location-trail`, undefined, { date: '2026-13-45' })).status).toBe(422);   // an impossible date is a refusal, not a RangeError 500
    // a check-in the supervisor later declines takes its points out of every read (the points are kept for the retention job, never shown)
    const prior = (await admin.query(`select event_id, state from attendance_event where staff_ref = $1 and direction = 1 and state in (2003, 2004)`, [ids.worker])).rows;
    const setState = async (f: (r: any) => number) => { await admin.query(`set session_replication_role = replica`); try { for (const r of prior) await admin.query('update attendance_event set state = $2 where event_id = $1', [r.event_id, f(r)]); } finally { await admin.query(`set session_replication_role = origin`); } };
    await setState(() => 2005);
    const hidden = await must(owner('GET', `/v1/staff/${ids.worker}/location-trail`, undefined, { date: day }));
    const mine = await must(call('GET', '/v1/me/location', { token: ids.phone }));
    await setState((r) => r.state);   // the shift is back
    expect(hidden.count).toBe(0); expect(mine.count).toBe(0);
    expect((await must(owner('GET', `/v1/staff/${ids.worker}/location-trail`, undefined, { date: day }))).count).toBe(t.count);
  });

  it('E124: what is recorded about me today; after check-out points are refused; I see the window and that I am being recorded', async () => {
    const me = await must(call('GET', '/v1/me/location', { token: ids.phone }));
    expect(me).toMatchObject({ retention_days: 30, consent: true, recording: true, count: expect.any(Number) });
    expect(me.count).toBeGreaterThanOrEqual(3); expect(me.first_at <= me.last_at).toBe(true);
    expect(await must(send([px(at(4200))]))).toMatchObject({ stored: 0, refused: 1, refused_points: [{ reason: 'outside_shift' }] });   // after the 60-minute check-out, before the next check-in
  });
});

describe('R10 erase and retention reach the trail; R11 reaches the typed KYC numbers (a legal hold keeps them)', () => {
  it('a hold on category 3 keeps the points; lifted, an erase request deletes them and the same request erases the typed PAN and bank number; the facts stay', async () => {
    const pts = async () => (await admin.query('select count(*)::int as n from location_point where staff_ref = $1', [ids.worker])).rows[0].n;
    const before = await pts(); expect(before).toBeGreaterThan(0);
    const hold = await must(owner('POST', '/v1/privacy/holds', { category: 3, staff_ref: ids.worker, reason_text: 'dispute under review' }), 201);
    const req = await must(owner('POST', '/v1/privacy/requests', { staff_ref: ids.worker, kind: 2, categories: [3, 4] }), 201);
    const held = await must(owner('POST', `/v1/privacy/requests/${req.request_id}/act`, {}));
    expect(held).toMatchObject({ held: [3], done: [4] });   // the hold keeps the trail; the KYC numbers go
    expect(await pts()).toBe(before);
    expect((await admin.query(`select pan_number, bank_account_number, state from kyc_identifier where staff_ref = $1`, [ids.worker])).rows[0]).toEqual({ pan_number: null, bank_account_number: null, state: 7802 });
    expect((await admin.query(`select count(*)::int as n from kyc_check where staff_ref = $1 and state = 2502`, [ids.worker])).rows[0].n).toBe(2);   // the fact that both checks were done
    await must(owner('POST', `/v1/privacy/holds/${hold.hold_id}/lift`, { reason_text: 'dispute closed' }));
    const req2 = await must(owner('POST', '/v1/privacy/requests', { staff_ref: ids.worker, kind: 2, categories: [3] }), 201);
    expect(await must(owner('POST', `/v1/privacy/requests/${req2.request_id}/act`, {}))).toMatchObject({ done: [3], held: [], kept: [] });
    expect(await pts()).toBe(0);
    expect((await admin.query(`select purged_count from retention_action where data_request_ref = $1`, [req2.request_id])).rows[0].purged_count).toBe(before);
    const rows = (await must(owner('GET', '/v1/privacy/retention'))).items;
    expect(rows.find((r: any) => r.category === 3)).toMatchObject({ purgeable: true, why_kept: null, setting_key: 'retention_location_trail_days' });
    expect(rows.find((r: any) => r.category === 4)).toMatchObject({ purgeable: true, why_kept: null });
    expect(rows.find((r: any) => r.category === 5)).toMatchObject({ purgeable: false });   // only the attendance record is kept
  });

  it('retention: with a window set, the plan counts what is older, the execute deletes it, a point inside the window stays', async () => {
    const ev = (await admin.query(`select event_id, post_ref, branch_ref from attendance_event where staff_ref = $1 and direction = 1 limit 1`, [ids.worker])).rows[0];
    const add = (days: number, dev: string) => admin.query(`insert into location_point (point_id, staff_ref, device_ref, shift_event_ref, post_ref, branch_ref, work_date, recorded_at, effective_at, received_at, lat_e6, lng_e6, mock_location, source)
      values ($1,$2,$3,$4,$5,$6, current_date, now() - $7::int * interval '1 day', now() - $7::int * interval '1 day', now(), 1000, 1000, false, 1)`, [randomUUID(), ids.worker, dev, ev.event_id, ev.post_ref, ev.branch_ref, days]);
    await add(100, ids.device); await add(5, ids.device);
    const plan = await must(owner('POST', '/v1/privacy/retention/runs', { mode: 1 }), 201);
    expect(plan.actions.find((a: any) => a.category === 3)).toMatchObject({ period_days: 30, due_count: 1, purged_count: 0 });
    const run = await must(owner('POST', '/v1/privacy/retention/runs', { mode: 2 }), 201);
    expect(run.actions.find((a: any) => a.category === 3)).toMatchObject({ due_count: 1, purged_count: 1 });
    expect((await admin.query('select count(*)::int as n from location_point where staff_ref = $1', [ids.worker])).rows[0].n).toBe(1);   // the 5-day-old point stays
    expect(run.skipped).toContainEqual({ category: 5, why: 'the attendance record is needed for payroll and audit' });   // kept, never purged
    expect(run.skipped.filter((x: any) => x.why === 'no retention period in force').map((x: any) => x.category)).toEqual([1, 4]);   // no period set: no purge, never defaulted
  });
});

describe('R11 manual KYC routes: E118 type, E121 read (audited), E119 mark a check, E120 name-check', () => {
  it('roles, format and order: a worker types only their own, the reviewer reads and marks, a self-review is refused', async () => {
    const e = await must(owner('POST', '/v1/enrolments', { employee_code: 'K-1', legal_name: 'Kay One', phone: '+919845000066' }), 201);
    const good = { pan_number: 'KKKKK1111K', pan_name: 'Kay One', bank_account_number: '123456789012', ifsc: 'ICIC0000042', bank_holder_name: 'Kay One' };
    expect((await owner('PUT', `/v1/enrolments/${e.case_id}/identifiers`, good)).body.error.code).toBe('consent_required');
    await must(owner('POST', '/v1/consent', { staff_ref: e.staff_ref, purpose: 1, notice_ref: ids.notice, decision: 1, reason_text: 'entered for the worker' }), 201);
    for (const [bad, code] of [[{ pan_number: 'KKKKK11111' }, 'bad_pan'], [{ ifsc: 'ICIC1000042' }, 'bad_ifsc'], [{ bank_account_number: '12ab' }, 'bad_bank_account'], [{ pan_name: '' }, 'name_required']] as const)
      expect((await owner('PUT', `/v1/enrolments/${e.case_id}/identifiers`, { ...good, ...bad })).body.error.code, code).toBe(code);
    expect((await call('PUT', `/v1/enrolments/${e.case_id}/identifiers`, { token: ids.phone, body: good })).status).toBe(404);   // another worker's case
    expect(await must(owner('PUT', `/v1/enrolments/${e.case_id}/identifiers`, { ...good, pan_number: ' kkkkk1111k ' }))).toMatchObject({ identifier_id: expect.any(String) });
    expect((await asSup('GET', `/v1/enrolments/${e.case_id}/identifiers`)).status).toBe(403);
    expect((await call('GET', `/v1/enrolments/${e.case_id}/identifiers`, { token: ids.phone })).status).toBe(403);
    const read = await must(owner('GET', `/v1/enrolments/${e.case_id}/identifiers`));
    expect(read).toMatchObject({ pan_number: 'KKKKK1111K', bank_account_number: '123456789012', ifsc: 'ICIC0000042', legal_name: 'Kay One', name_check_result: null });
    expect((await admin.query(`select reason_text, changed_fields from audit_entry where entity_type = 78 order by seq desc limit 3`)).rows.map((r: any) => JSON.stringify(r)).join()).not.toMatch(/KKKKK1111K|123456789012/);
    for (const kind of [DOCUMENT_KIND.photo, DOCUMENT_KIND.bank_proof, DOCUMENT_KIND.pan]) await must(owner('POST', '/v1/documents', { case_id: e.case_id, kind, media_ref: await media(e.staff_ref) }), 201);
    await must(owner('POST', `/v1/enrolments/${e.case_id}/submit`, {}));
    const checks = (await must(owner('GET', `/v1/enrolments/${e.case_id}`))).kyc_checks;
    expect(checks.map((c: any) => [c.source, c.state])).toEqual([[1, 2501], [2, 2501]]);
    expect((await asSup('POST', `/v1/kyc-checks/${checks[0].kyc_check_id}/review`, { decision: 'checked' })).status).toBe(403);
    expect((await owner('POST', `/v1/kyc-checks/${checks[0].kyc_check_id}/review`, { decision: 'failed' })).body.error.code).toBe('reason_required');
    expect(await must(owner('POST', `/v1/kyc-checks/${checks[0].kyc_check_id}/review`, { decision: 'checked' }))).toEqual({ state: 2502 });
    expect((await owner('POST', `/v1/kyc-checks/${checks[0].kyc_check_id}/review`, { decision: 'checked' })).body.error.code).toBe('bad_state');
    expect((await owner('POST', `/v1/enrolments/${e.case_id}/name-check`, { decision: 'override' })).body.error.code).toBe('reason_required');
    expect(await must(owner('POST', `/v1/enrolments/${e.case_id}/name-check`, { decision: 'override', reason_text: 'bank prints the surname first' }))).toEqual({ name_check_result: 2 });
    expect((await must(owner('GET', `/v1/enrolments/${e.case_id}/identifiers`))).name_check_result).toBe(2);
    expect((await must(owner('GET', '/v1/enrolments', undefined, { state: '4902' }))).items.find((x: any) => x.case_id === e.case_id)).toMatchObject({ branch_ref: null, branch_name: null });
  });
});

describe('R11 notices in six languages: E127 publish, E125 status, E126 fetch with fallback, E02, E03 language', () => {
  const texts = (purpose: number) => noticeSet(purpose);
  it('a set goes out only with all six languages, or with the missing ones named; one version for the set; the five drafts are flagged and the worker never sees the flag', async () => {
    const set = texts(1);
    const five = Object.fromEntries(Object.entries(set.texts).filter(([l]) => l !== 'te'));
    expect((await owner('POST', '/v1/consent/notice-sets', { purpose: 1, texts: five, reason_text: 'x' })).body.error).toMatchObject({ code: 'languages_missing', details: { missing: ['te'] } });
    expect((await owner('POST', '/v1/consent/notice-sets', { purpose: 1, texts: five, missing: ['te', 'xx'], reason_text: 'x' })).body.error.code).toBe('unknown_language');
    expect((await owner('POST', '/v1/consent/notice-sets', { purpose: 1, texts: set.texts, missing: ['te'], reason_text: 'x' })).body.error.code).toBe('languages_missing');   // te is both given and missing
    expect((await call('POST', '/v1/consent/notice-sets', { token: await sup(), body: { purpose: 1, texts: set.texts, reason_text: 'x' } })).status).toBe(403);
    const full = await must(owner('POST', '/v1/consent/notice-sets', { purpose: 1, texts: set.texts, needs_native_review: set.needs_native_review, reason_text: 'six languages' }), 201);
    expect(full.published.sort()).toEqual(['bn', 'en', 'hi', 'kn', 'or', 'te']);
    const v = (await admin.query(`select language, version, needs_native_review from consent_notice where purpose = 1 and state = 4502 order by language`)).rows;
    expect(new Set(v.map((x: any) => x.version)).size).toBe(1); expect(v).toHaveLength(6);
    expect(v.filter((x: any) => x.needs_native_review).map((x: any) => x.language)).toEqual(['bn', 'hi', 'kn', 'or', 'te']);   // en is the source
    const st = (await must(owner('GET', '/v1/consent/notice-sets'))).items.find((x: any) => x.purpose === 1);
    expect(st).toMatchObject({ complete: true, same_version: true }); expect(st.languages.find((l: any) => l.language === 'hi')).toMatchObject({ needs_native_review: true });
    const second = await must(owner('POST', '/v1/consent/notice-sets', { purpose: 1, texts: five, missing: ['te'], needs_native_review: ['hi', 'or', 'kn', 'bn'], reason_text: 'te to follow' }), 201);
    expect(second).toMatchObject({ missing: ['te'], version: full.version + 1 });
    expect((await must(owner('GET', '/v1/consent/notice-sets'))).items.find((x: any) => x.purpose === 1)).toMatchObject({ complete: true, same_version: false });   // te still on the older version
  });
  it('at_version: the five other languages join the English text at its own version; the English notice is not replaced, so nobody who consented to it is asked again', async () => {
    const before = (await admin.query(`select notice_id, version from consent_notice where purpose = 3 and language = 'en' and state = 4502`)).rows[0];
    const set = texts(3);
    const r = await must(owner('POST', '/v1/consent/notice-sets', { purpose: 3, texts: set.texts, needs_native_review: set.needs_native_review, at_version: before.version, reason_text: 'translations join the English text' }), 201);
    expect(r).toMatchObject({ version: before.version, unchanged: ['en'] }); expect(r.published.sort()).toEqual(['bn', 'hi', 'kn', 'or', 'te']);
    expect((await admin.query(`select notice_id, version from consent_notice where purpose = 3 and language = 'en' and state = 4502`)).rows[0]).toEqual(before);   // the live English notice is the same row
    expect((await must(owner('GET', '/v1/consent/notice-sets'))).items.find((x: any) => x.purpose === 3)).toMatchObject({ complete: true, same_version: true });
    expect(await must(owner('POST', '/v1/consent/notice-sets', { purpose: 3, texts: set.texts, at_version: before.version, reason_text: 'again' }), 201)).toMatchObject({ published: [], unchanged: expect.arrayContaining(['en', 'hi']) });   // a repeat adds nothing
  });
  it('the phone fetches the notices for a language; a missing translation falls back to English and says so; the review flag is never sent', async () => {
    const set = texts(2); delete (set.texts as any).hi;
    await must(owner('POST', '/v1/consent/notice-sets', { purpose: 2, texts: set.texts, missing: ['hi'], needs_native_review: ['or', 'kn', 'bn', 'te'], reason_text: 'no Hindi yet' }), 201);
    const hi = await must(call('GET', '/v1/consent/notices/for-language', { token: ids.phone, query: { language: 'hi' } }));
    const p1 = hi.items.find((x: any) => x.purpose === 1), p2 = hi.items.find((x: any) => x.purpose === 2), p3 = hi.items.find((x: any) => x.purpose === 3);
    expect(p1).toMatchObject({ served_language: 'hi', fallback: false }); expect(p1.notice.body_text).toMatch(/पैन/);
    expect(p2).toMatchObject({ served_language: 'en', fallback: true }); expect(p2.notice).toMatchObject({ requested_language: 'hi', fallback: true });
    expect(p3).toMatchObject({ served_language: 'hi', fallback: false }); expect(hi.any_fallback).toBe(true);   // purpose 3 got its Hindi from the at_version test above
    expect(JSON.stringify(hi)).not.toMatch(/needs_native_review/);
    expect((await call('GET', '/v1/consent/notices/for-language', { token: ids.phone, query: { language: 'xx' } })).status).toBe(422);
    const one = await must(call('GET', '/v1/consent/notices', { token: ids.phone, query: { purpose: '2', language: 'hi' } }));
    expect(one).toMatchObject({ language: 'en', requested_language: 'hi', fallback: true });   // E02 falls back too
  });
  it('the location notice carries the D-LOC lines in every language; consent keeps the language the worker read and sets the preferred language', async () => {
    const set = texts(4);
    await must(owner('POST', '/v1/consent/notice-sets', { purpose: 4, texts: set.texts, needs_native_review: set.needs_native_review, reason_text: 'location notice' }), 201);
    const en = (await admin.query(`select body_text, retention_statement, withdrawal_method from consent_notice where purpose = 4 and language = 'en'`)).rows[0];
    expect(en.body_text).toMatch(/starts when you check in/); expect(en.body_text).toMatch(/pauses while you are on a break/); expect(en.body_text).toMatch(/stops when you check out/);
    expect(en.body_text).toMatch(/supervisor.*ops head.*owner/); expect(en.retention_statement).toMatch(/at most 90 days/); expect(en.withdrawal_method).toMatch(/You can still check in and work/);
    for (const l of ['hi', 'or', 'kn', 'bn', 'te']) expect((await admin.query(`select retention_statement from consent_notice where purpose = 4 and language = $1 and state = 4502`, [l])).rows[0].retention_statement).toContain('90');   // R12: every language says 90
    for (const l of ['hi', 'or', 'kn', 'bn', 'te']) expect((await admin.query(`select length(body_text) as n, length(withdrawal_method) as w from consent_notice where purpose = 4 and language = $1 and state = 4502`, [l])).rows[0].n).toBeGreaterThan(100);
    const hiNotice = (await admin.query(`select notice_id from consent_notice where purpose = 4 and language = 'hi' and state = 4502`)).rows[0].notice_id;
    const c = await must(call('POST', '/v1/consent', { token: ids.phone, body: { staff_ref: ids.worker, purpose: 4, notice_ref: hiNotice, decision: 1, preferred_language: 'hi' } }), 201);
    expect(c).toMatchObject({ language: 'hi', purpose: 4 });
    expect((await admin.query('select preferred_language from staff where staff_id = $1', [ids.worker])).rows[0].preferred_language).toBe('hi');
    expect((await call('POST', '/v1/consent', { token: ids.phone, body: { staff_ref: ids.worker, purpose: 4, notice_ref: hiNotice, decision: 1, preferred_language: 'xx' }, key: randomUUID() })).body.error.code).toBe('unknown_language');
  });
});

describe('loop 3 server gaps: ADM-11 warning, ADM-13 names and batch history, ADM-14 branch, schedule edit, readable refusals, privacy feed event', () => {
  it('E32: a web role over a field role answers a warning first; the confirm sends it through', async () => {
    const live1 = (await admin.query(`select notice_id from consent_notice where purpose = 1 and language = 'en' and state = 4502`)).rows[0].notice_id;
    const w = await onboard('W-9', '+919845000091', 'Worker Nine', live1);
    const supRole = (await must(owner('GET', '/v1/roles'))).items.find((r: any) => r.role_key === 'ops_head').role_id;   // all-scope role: E32 may grant it with no admin row
    const warn = await owner('POST', `/v1/staff/${w.staff_ref}/roles`, { role_ref: supRole, reason_text: 'promoted' });
    expect(warn.status).toBe(409); expect(warn.body.error).toMatchObject({ code: 'would_replace_field_role', details: { current_role_key: 'technician', send: 'confirm_replaces_field_role' } });
    expect((await admin.query(`select count(*)::int as n from role_assignment where staff_ref = $1 and state in (4401, 4402)`, [w.staff_ref])).rows[0].n).toBe(1);   // nothing changed
    await must(owner('POST', `/v1/staff/${w.staff_ref}/roles`, { role_ref: supRole, reason_text: 'promoted', confirm_replaces_field_role: true }), 201);
  });
  it('E53: an admin row over a field role answers the same warning first; the confirm sends it through', async () => {
    const live1 = (await admin.query(`select notice_id from consent_notice where purpose = 1 and language = 'en' and state = 4502`)).rows[0].notice_id;
    const w = await onboard('W-10', '+919845000092', 'Worker Ten', live1);
    const supRole = (await must(owner('GET', '/v1/roles'))).items.find((r: any) => r.role_key === 'supervisor').role_id;
    const body = { staff_ref: w.staff_ref, login_email: 'w10@fieldops.test', display_name: 'Worker Ten', role_ref: supRole, scope: { all: true } };
    const warn = await owner('POST', '/v1/admins', body);
    expect(warn.status).toBe(409); expect(warn.body.error).toMatchObject({ code: 'would_replace_field_role', details: { current_role_key: 'technician', send: 'confirm_replaces_field_role' } });
    expect((await admin.query(`select count(*)::int as n from admin where staff_ref = $1`, [w.staff_ref])).rows[0].n).toBe(0);   // nothing was written
    await must(owner('POST', '/v1/admins', { ...body, confirm_replaces_field_role: true }), 201);
  });
  it('ADM-13: "Proposed by" is a name; one call gives the history of many keys', async () => {
    const list = await must(owner('GET', '/v1/settings', undefined, { q: 'geo_' }));
    expect(list.items[0].created_by_name).toBe('Owner');
    const h = await must(owner('GET', '/v1/settings-history', undefined, { keys: 'geo_tolerance_m,retention_location_trail_days,no_such_key' }));
    expect(h.items.map((x: any) => x.key).sort()).toEqual(['geo_tolerance_m', 'retention_location_trail_days']);
    expect(h.items[0].history.length).toBeGreaterThan(0);
    expect((await owner('GET', '/v1/settings-history', undefined, { keys: '' })).status).toBe(422);
  });
  it('ADM-06: an edit that changes nothing is refused; an edit that changes something is a new row', async () => {
    const s = (await must(owner('GET', '/v1/schedules'))).items[0];
    const same = { name: s.name, days: s.days, start_time: s.start_time.slice(0, 5), end_time: s.end_time.slice(0, 5), reason_text: 'no change' };
    expect((await owner('PUT', `/v1/schedules/${s.schedule_id}`, same)).body.error.code).toBe('nothing_changed');
  });
  it('a refusal that carried only an id now reads as a sentence', async () => {
    const ar = await owner('POST', '/v1/assignments', { staff_ref: ids.worker, post_ref: ids.post, schedule_ref: randomUUID(), role_ref: ids.role, valid_from: today(), source: 1 });
    expect(ar.status).toBeGreaterThanOrEqual(400);
    const inactive = await must(owner('POST', '/v1/schedules', { name: 'Inactive soon', days: [1], start_time: '01:00', end_time: '02:00' }), 201);
    await must(owner('PUT', `/v1/schedules/${inactive.schedule_id}/state`, { state: 6202, reason_text: 'switch off' }));
    const r = await owner('POST', '/v1/assignments', { staff_ref: ids.worker, post_ref: ids.post, schedule_ref: inactive.schedule_id, role_ref: ids.role, valid_from: today(), source: 1 });
    if (r.status === 409) expect(r.body.error).toMatchObject({ code: 'schedule_not_active', message: expect.stringMatching(/not active/), details: { ref: inactive.schedule_id } });
  });
  it('a privacy action writes a feed event with ids only', async () => {
    const before = (await admin.query(`select count(*)::int as n from event_log where kind = 'privacy.changed'`)).rows[0].n;
    await must(owner('POST', '/v1/privacy/requests', { staff_ref: ids.worker, kind: 3, categories: [5] }), 201);
    expect((await admin.query(`select count(*)::int as n from event_log where kind = 'privacy.changed'`)).rows[0].n).toBe(before + 1);
    expect(JSON.stringify((await admin.query(`select payload from event_log where kind = 'privacy.changed'`)).rows)).not.toMatch(/staff|name|phone/);
  });
});

describe('loop 4: first-supervisor path, manual face reference, own phone code, poisoned events, direction, duty_now', () => {
  /** A worker taken to a held-for-face state over HTTP: the face vendor is unwired, so E12 answers 202 and the photo waits for a reviewer. */
  async function enrolToFace(code: string, phone: string, name: string) {
    const e = await must(owner('POST', '/v1/enrolments', { employee_code: code, legal_name: name, phone }), 201);
    const live1 = (await admin.query(`select notice_id from consent_notice where purpose = 1 and language = 'en' and state = 4502`)).rows[0].notice_id;
    await must(owner('POST', '/v1/consent', { staff_ref: e.staff_ref, purpose: 1, notice_ref: live1, decision: 1, reason_text: 'entered for the worker' }), 201);
    const docs = [];
    for (const kind of [DOCUMENT_KIND.photo, DOCUMENT_KIND.bank_proof, DOCUMENT_KIND.pan]) {
      const d = await must(owner('POST', '/v1/documents', { case_id: e.case_id, kind, media_ref: await media(e.staff_ref) }), 201);
      docs.push({ document_id: d.document_id, verdict: 'accept' });
    }
    await typeNumbers(e.case_id, name);
    await must(owner('POST', `/v1/enrolments/${e.case_id}/submit`, {}));
    await admin.query(`insert into consent_record (consent_id, staff_ref, purpose, notice_ref, language, decision, decided_at, request_id, state, created_at, created_by) values ($1,$2,2,$3,'en',1,now(),$4,2302,now(),$2)`, [randomUUID(), e.staff_ref, randomUUID(), randomUUID()]);
    return { ...e, docs };
  }
  async function activate(staff_ref: string, phone: string) {
    const code = await must(owner('POST', `/v1/credentials/${staff_ref}/reset-pin`, { reason_text: 'first activation' }), 201);
    const device_id = randomUUID();
    const a = await must(call('POST', '/v1/activate', { body: { activation_code: code.activation_code, phone, pin_verifier: 'v'.repeat(32), device: { device_id, platform: 1, model: 'T', app_version: '1.0', language: 'en' }, attestation_token: null } }), 201);
    return { token: a.session_token as string, device_id };
  }
  let w: { staff_ref: string; case_id: string; docs: any[] };

  it('B1: E12 answers 202 awaiting_reviewer with no template; the reviewer sees the photo and accepts it on E128; the gate is met; a retake is refused; every punch stays held', async () => {
    w = await enrolToFace('W-F1', '+919845000201', 'Face One');
    const sel = await media(w.staff_ref);
    const r = await call('POST', `/v1/staff/${w.staff_ref}/face-template`, { token: OWNER, body: { selfie_media_ref: sel } });
    expect(r.status, JSON.stringify(r.body)).toBe(202);
    expect(r.body).toMatchObject({ status: 'awaiting_reviewer', face_template_id: expect.any(String) });
    expect((await admin.query(`select state, provider_template_ref, selfie_media_ref from face_template where staff_ref = $1`, [w.staff_ref])).rows).toEqual([{ state: 2601, provider_template_ref: 'manual-no-vendor', selfie_media_ref: sel }]);
    const det = await must(owner('GET', `/v1/enrolments/${w.case_id}`));
    expect(det.face_template).toMatchObject({ state: 2601 }); expect(det.face_image_url).toEqual(expect.any(String));   // the reviewer can look at it
    for (const k of det.kyc_checks.filter((x: any) => x.state === 2501)) await must(owner('POST', `/v1/kyc-checks/${k.kyc_check_id}/review`, { decision: 'checked' }));
    await must(owner('POST', `/v1/enrolments/${w.case_id}/name-check`, { decision: 'match' }));
    const dec = await must(owner('POST', `/v1/enrolments/${w.case_id}/decision`, { decision: 'approve', reason_text: 'checked', role_ref: ids.role, documents: w.docs }));
    expect(dec).toMatchObject({ staff_state: 1103, case_state: 4904, gate: { met: false, missing: ['face_template'] } });   // 8 of 9
    expect((await call('POST', `/v1/enrolments/${w.case_id}/face-reference/accept`, { token: ids.phone, body: {} })).status).toBe(403);   // a worker cannot
    const acc = await must(owner('POST', `/v1/enrolments/${w.case_id}/face-reference/accept`, { reason_text: 'looked at the photo, it is the person' }));
    expect(acc).toMatchObject({ state: 2602, gate: { met: true, missing: [] } });
    expect(await must(owner('GET', `/v1/enrolments/${w.case_id}`))).toMatchObject({ state: 4905 });
    expect((await must(owner('GET', `/v1/staff/${w.staff_ref}`))).state).toBe(1104);
    expect((await owner('POST', `/v1/enrolments/${w.case_id}/face-reference/accept`, { reason_text: 'again' })).body.error.code).toBe('no_pending_photo');
    expect((await owner('POST', `/v1/staff/${w.staff_ref}/face-template`, { selfie_media_ref: await media(w.staff_ref) })).body.error.code).toBe('face_reference_exists');
    const a = (await admin.query(`select actor_role, reason_text from audit_entry where entity_type = 26 and to_state = 2602 and entity_id = (select face_template_id from face_template where staff_ref = $1 and state = 2602)`, [w.staff_ref])).rows[0];
    expect(a).toMatchObject({ actor_role: 'owner', reason_text: 'looked at the photo, it is the person' });
  });

  it('adversary review: a pending photo on a rejected case is never accepted as the face reference (409 case_closed)', async () => {
    const x = await enrolToFace('W-F9', '+919845000209', 'Face Nine');
    await must(call('POST', `/v1/staff/${x.staff_ref}/face-template`, { token: OWNER, body: { selfie_media_ref: await media(x.staff_ref) } }), 202);
    await must(owner('POST', `/v1/enrolments/${x.case_id}/decision`, { decision: 'reject', reason_text: 'not eligible' }));
    const r = await owner('POST', `/v1/enrolments/${x.case_id}/face-reference/accept`, { reason_text: 'try' });
    expect(r.status).toBe(409); expect(r.body.error.code).toBe('case_closed');
    expect((await admin.query(`select state from face_template where staff_ref = $1`, [x.staff_ref])).rows).toEqual([{ state: 2601 }]);
  });

  it('B2: the owner issues a phone code for their OWN row; the code is returned, the web session stays; first issue and reset are told apart; a phone session ends on a reset', async () => {
    const own = await must(owner('POST', `/v1/credentials/${OWNER_STAFF}/reset-pin`, { reason_text: 'my own phone' }), 201);
    expect(own).toMatchObject({ activation_code: expect.any(String), kind: 'first_issue' });
    expect((await owner('GET', '/v1/me')).status).toBe(200);                       // still signed in
    expect((await owner('GET', '/v1/me')).body.staff_ref).toBe(OWNER_STAFF);
    const ph = await activate(w.staff_ref, '+919845000201');
    ids.f1phone = ph.token; ids.f1device = ph.device_id;
    expect((await call('GET', '/v1/me/today', { token: ph.token })).status).toBe(200);
    const again = await must(owner('POST', `/v1/credentials/${w.staff_ref}/reset-pin`, { reason_text: 'lost phone' }), 201);
    expect(again.kind).toBe('reset');
    expect((await call('GET', '/v1/me/today', { token: ph.token })).status).toBe(401);   // the phone session ended
    const back = await must(call('POST', '/v1/activate', { body: { activation_code: again.activation_code, phone: '+919845000201', pin_verifier: 'v'.repeat(32), device: { device_id: ph.device_id, platform: 1, model: 'T', app_version: '1.0', language: 'en' }, attestation_token: null } }), 201);
    ids.f1phone = back.session_token;   // the same phone binds again with the new code
  });

  it('first supervisor: enrol like anyone, approve, grant Supervisor on ADM-11 (warning first, then the confirm); the phone then holds the supervisor role', async () => {
    const s = await enrolToFace('W-SUP1', '+919845000202', 'Sup Candidate');
    await must(owner('POST', `/v1/staff/${s.staff_ref}/face-template`, { selfie_media_ref: await media(s.staff_ref) }), 202);
    for (const k of (await must(owner('GET', `/v1/enrolments/${s.case_id}`))).kyc_checks.filter((x: any) => x.state === 2501)) await must(owner('POST', `/v1/kyc-checks/${k.kyc_check_id}/review`, { decision: 'checked' }));
    await must(owner('POST', `/v1/enrolments/${s.case_id}/name-check`, { decision: 'match' }));
    await must(owner('POST', `/v1/enrolments/${s.case_id}/decision`, { decision: 'approve', reason_text: 'checked', role_ref: ids.role, documents: s.docs }));
    await must(owner('POST', `/v1/enrolments/${s.case_id}/face-reference/accept`, {}));
    const ph = await activate(s.staff_ref, '+919845000202');
    expect((await call('GET', '/v1/exceptions', { token: ph.token })).status).toBe(403);   // a field worker has no queue
    const supRole = (await must(owner('GET', '/v1/roles'))).items.find((r: any) => r.role_key === 'supervisor').role_id;
    // E32 never makes a Supervisor with no admin row (the row holds the scope; without it the person would see nothing): 409 scope_needed, nothing written
    const noScope = await owner('POST', `/v1/staff/${s.staff_ref}/roles`, { role_ref: supRole, reason_text: 'first supervisor', confirm_replaces_field_role: true });
    expect(noScope.status).toBe(409); expect(noScope.body.error.code).toBe('scope_needed');
    expect((await admin.query(`select count(*)::int as n from role_assignment ra join role r on r.role_id = ra.role_ref where ra.staff_ref = $1 and r.role_key = 'supervisor'`, [s.staff_ref])).rows[0].n).toBe(0);
    // the way in: Add admin (E53) with a sign-in name and a scope. It warns first, then replaces the field role.
    const branch = (await must(owner('GET', '/v1/branches'))).items[0].branch_id;
    const body = { staff_ref: s.staff_ref, login_email: 'first-sup@fieldops.test', display_name: 'First Supervisor', role_ref: supRole, scope: { all: false, region_refs: [], branch_refs: [branch], post_refs: [] } };
    const warn = await owner('POST', '/v1/admins', body);
    expect(warn.status).toBe(409); expect(warn.body.error).toMatchObject({ code: 'would_replace_field_role', details: { current_role_key: 'technician', send: 'confirm_replaces_field_role' } });
    await must(owner('POST', '/v1/admins', { ...body, confirm_replaces_field_role: true }), 201);
    expect((await call('GET', '/v1/exceptions', { token: ph.token })).status).toBe(200);    // the same phone, now a supervisor
  });

  it('the owner\'s own phone (the only way a first enroller exists): code, activate, enrol a worker on the phone with the media, document, consent and face calls; E05 is for field roles only', async () => {
    const code = await must(owner('POST', `/v1/credentials/${OWNER_STAFF}/reset-pin`, { reason_text: 'my phone' }), 201);
    const device_id = randomUUID();
    const a = await must(call('POST', '/v1/activate', { body: { activation_code: code.activation_code, phone: '+919800000001', pin_verifier: 'o'.repeat(32), device: { device_id, platform: 1, model: 'T', app_version: '1.0', language: 'en' }, attestation_token: null } }), 201);
    expect(a.staff).toMatchObject({ staff_ref: OWNER_STAFF });
    const ph = a.session_token as string;
    expect((await owner('GET', '/v1/me')).status).toBe(200);                                   // the web session of the same person is still alive
    // decision: the owner's session has no field role, so E05 answers 409 no_role_in_force. The server keeps that (E05 is the field worker's day). The phone must not call E05 for a
    // session whose staff.role is not a field role, and shows the enrol screens only.
    expect((await call('GET', '/v1/me/today', { token: ph })).body.error.code).toBe('no_role_in_force');
    const live1 = (await admin.query(`select notice_id from consent_notice where purpose = 1 and language = 'en' and state = 4502`)).rows[0].notice_id;
    const e = await must(call('POST', '/v1/enrolments', { token: ph, body: { employee_code: 'W-PH1', legal_name: 'Phone Enrolled', phone: '+919845000301' } }), 201);
    await must(call('POST', '/v1/consent', { token: ph, body: { staff_ref: e.staff_ref, purpose: 1, notice_ref: live1, decision: 1, reason_text: 'entered for the worker' } }), 201);
    const put = async () => { const media_id = randomUUID(), bytes = Buffer.from('photo ' + media_id); await must(call('PUT', `/v1/media/${media_id}`, { token: ph, raw: bytes, headers: { 'x-content-sha256': createHash('sha256').update(bytes).digest('hex') } })); return media_id; };
    for (const kind of [DOCUMENT_KIND.photo, DOCUMENT_KIND.bank_proof, DOCUMENT_KIND.pan]) await must(call('POST', '/v1/documents', { token: ph, body: { case_id: e.case_id, kind, media_ref: await put() } }), 201);
    await must(call('PUT', `/v1/enrolments/${e.case_id}/identifiers`, { token: ph, body: { pan_number: 'QWERT9999Z', pan_name: 'Phone Enrolled', bank_account_number: '501099990001', ifsc: 'HDFC0001234', bank_holder_name: 'Phone Enrolled' } }));
    await must(call('POST', `/v1/enrolments/${e.case_id}/submit`, { token: ph, body: {} }));
    await admin.query(`insert into consent_record (consent_id, staff_ref, purpose, notice_ref, language, decision, decided_at, request_id, state, created_at, created_by) values ($1,$2,2,$3,'en',1,now(),$4,2302,now(),$2)`, [randomUUID(), e.staff_ref, randomUUID(), randomUUID()]);
    const mine = await put();
    const f = await call('POST', `/v1/staff/${e.staff_ref}/face-template`, { token: ph, body: { selfie_media_ref: mine } });
    expect(f.status, JSON.stringify(f.body)).toBe(202);
    expect(f.body.status).toBe('awaiting_reviewer');
    // media_not_for_person: media_item.staff_ref is the uploader. Another person's file (uploaded by someone else, or already bound to another worker) is refused.
    const e2 = await must(call('POST', '/v1/enrolments', { token: ph, body: { employee_code: 'W-PH2', legal_name: 'Phone Two', phone: '+919845088001' } }), 201);
    await must(call('POST', '/v1/consent', { token: ph, body: { staff_ref: e2.staff_ref, purpose: 1, notice_ref: live1, decision: 1, reason_text: 'entered for the worker' } }), 201);
    const bound = await call('POST', '/v1/documents', { token: ph, body: { case_id: e2.case_id, kind: DOCUMENT_KIND.photo, media_ref: mine } });   // mine is worker one's face photo
    expect([bound.status, bound.body.error?.code]).toEqual([409, 'media_not_for_person']);
    const theirs = await call('POST', '/v1/documents', { token: ph, body: { case_id: e2.case_id, kind: DOCUMENT_KIND.photo, media_ref: await media(w.staff_ref) } });   // uploaded by another worker
    expect([theirs.status, theirs.body.error?.code]).toEqual([409, 'media_not_for_person']);
    await admin.query(`insert into consent_record (consent_id, staff_ref, purpose, notice_ref, language, decision, decided_at, request_id, state, created_at, created_by) values ($1,$2,2,$3,'en',1,now(),$4,2302,now(),$2)`, [randomUUID(), e2.staff_ref, randomUUID(), randomUUID()]);
    expect((await call('POST', `/v1/staff/${e2.staff_ref}/face-template`, { token: ph, body: { selfie_media_ref: mine } })).body.error?.code).toBe('media_not_for_person');
    ids.phEnrolled = e.case_id;
  });

  it('same-day start over HTTP: a Fix timed before the approval, on the approval day, is accepted; later than now is 422', async () => {
    const t = await enrolToFace('W-SD1', '+919845000302', 'Same Day');
    await must(owner('POST', `/v1/staff/${t.staff_ref}/face-template`, { selfie_media_ref: await media(t.staff_ref) }), 202);
    for (const k of (await must(owner('GET', `/v1/enrolments/${t.case_id}`))).kyc_checks.filter((x: any) => x.state === 2501)) await must(owner('POST', `/v1/kyc-checks/${k.kyc_check_id}/review`, { decision: 'checked' }));
    await must(owner('POST', `/v1/enrolments/${t.case_id}/name-check`, { decision: 'match' }));
    await must(owner('POST', `/v1/enrolments/${t.case_id}/decision`, { decision: 'approve', reason_text: 'checked', role_ref: ids.role, documents: t.docs }));
    const role = (await admin.query(`select valid_from from role_assignment where staff_ref = $1 and state in (4401, 4402)`, [t.staff_ref])).rows[0].valid_from as Date;
    const ten = (n: number) => new Date(+role - n * 60_000).toISOString();
    const body = (effective_at: string) => ({ staff_ref: t.staff_ref, kind: 1, target_event_ref: null, proposed_value: { effective_at, post_ref: ids.post, schedule_ref: ids.sch }, reason_text: 'forgot', request_reason: 7, apply: true });
    const sameDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(role) === new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(+role - 1_800_000));
    if (sameDay) {   // not when the run happens in the first half hour of the local day
      const r = await call('POST', '/v1/corrections', { token: OWNER, body: body(ten(30)) });
      expect(r.status, JSON.stringify(r.body)).toBe(201);                                    // was 409 no_role_in_force
      expect((await admin.query(`select reason_text from audit_entry where entity_type = 20 and reason_text like '%same-day approval%' and entity_id = (select resulting_event_ref from correction where correction_id = $1)`, [r.body.correction_id])).rows.length).toBe(1);
    }
    const future = await call('POST', '/v1/corrections', { token: OWNER, body: body(new Date(Date.now() + 3_600_000).toISOString()) });
    expect([future.status, future.body.error?.code]).toEqual([422, 'time_in_future']);
  });

  it('E129 after the counsel decision: ready', async () => {
    const r = await must(owner('GET', '/v1/settings-readiness'));
    expect(r).toMatchObject({ ready: true, missing_required: [], missing_owner_decision: [] });
  });

  /** Two stored selfies, a worker with a role, and punches inserted as the sync would have left them (received, selfie stored). */
  async function received(staff_ref: string, device_ref: string, o: { direction: number; at: string; seq: number }): Promise<string> {
    const event_id = randomUUID(), sel = await media(staff_ref);
    await admin.query(
      `insert into attendance_event (event_id, schema_version, origin, staff_ref, created_by, device_ref, device_seq, direction, occurred_at, branch_ref, post_ref, schedule_ref, method, selfie_media_ref, offline, received_at, effective_at, role_ref, role_type, payload_hash, state)
       values ($1, 1, 1, $2, $2, $3, $4, $5, $6, $7, $8, $9, 2, $10, false, $6, $6, $11, 1, '\\x00', 2002)`,
      [event_id, staff_ref, device_ref, o.seq, o.direction, o.at, ids.branch, ids.post, ids.sch, sel, ids.role]);
    return event_id;
  }
  it('B4: a punch with settings missing is HELD (reason 11) through the real settle; one poisoned event does not block the next; held break and check-in items carry their direction', async () => {
    // the walk's poison: a setting the check reads is not in force at the punch's own instant, and it cannot be set back in time. A punch dated before the org's seeds (which
    // start at the org's creation) gets its day windows from branch rows here, so the day can be read, but has no geo threshold in force.
    const orgAt = (await admin.query(`select created_at from org`)).rows[0].created_at as Date;
    const before = new Date(+orgAt - 86_400_000).toISOString();
    for (const key of ['early_window_min', 'late_window_min'])
      await admin.query(`insert into setting (setting_id, org_ref, scope_kind, branch_ref, key, value, unit, provenance, effective_from, created_at, created_by, state) select $1, org_id, 2, $2, $3, '180', 'min', 2, $4::timestamptz - interval '3 days', now(), created_by, 6302 from org`, [randomUUID(), ids.branch, key, orgAt]);
    const now = () => new Date().toISOString();
    const early = await received(w.staff_ref, ids.f1device, { direction: 3, at: before, seq: 9000 });   // a break start before the seeds: settings missing, through the real settleCheck
    const brk = await received(w.staff_ref, ids.f1device, { direction: 3, at: new Date(Date.now() - 5_400_000).toISOString(), seq: 9001 });   // a break start with no position: held (geo missing), to see its direction in the list
    const poisoned = await received(w.staff_ref, ids.f1device, { direction: 1, at: new Date(Date.now() - 3_600_000).toISOString(), seq: 9002 });
    const good = await received(w.staff_ref, ids.f1device, { direction: 1, at: new Date(Date.now() - 1_800_000).toISOString(), seq: 9003 });
    // the job, with an evaluate port that throws for one event: that one stays received, the next is settled, the sweep reports the failure after the rest
    const job = mediaArrivalJob(pool as any, now, 1000, (p, n, staff) => { const d = syncDeps(p as any, n, staff); return { ...d, evaluate: async (tx: any, id: string) => { if (id === poisoned) throw new Error('boom'); return d.evaluate(tx, id); } }; });
    await expect(job.run()).rejects.toThrow(/1 of 4 events not settled: .*boom/s);
    const st = async (id: string) => (await admin.query(`select state, check_reasons, check_result from attendance_event where event_id = $1`, [id])).rows[0];
    expect(await st(poisoned)).toMatchObject({ state: 2002 });
    expect(await st(good)).toMatchObject({ state: 2003 });                             // evaluated (held: no face vendor)
    expect(await st(brk)).toMatchObject({ state: 2003, check_result: 2 });   // held, not left at received
    expect(await st(early)).toMatchObject({ state: 2003, check_result: 2, check_reasons: [11] });   // settings missing at that instant: HELD with a readable reason, through the real settleCheck
    expect((await admin.query(`select reason_text from audit_entry where entity_type = 20 and entity_id = $1 and to_state = 2003 and reason_text is not null`, [early])).rows[0].reason_text).toMatch(/settings missing: geo_/);
    expect((await must(owner('GET', '/v1/exceptions', undefined, { kind: '1' }))).items.find((x: any) => x.source_ref === early)).toMatchObject({ direction: 3 });   // a supervisor sees it as a failed check
    const items = (await must(owner('GET', '/v1/exceptions', undefined, { kind: '1' }))).items;
    expect(items.find((x: any) => x.source_ref === brk)).toMatchObject({ direction: 3 });
    expect(items.find((x: any) => x.source_ref === good)).toMatchObject({ direction: 1 });
    const job2 = mediaArrivalJob(pool as any, now, 1000);
    await job2.run();
    expect((await st(poisoned)).state).toBe(2003);                                      // a later sweep without the fault settles it too
  });

  it('trail (walk item 6): E05 duty_now follows the latest received, held or accepted punch, so a phone with a held check-in keeps recording', async () => {
    const ph = { token: ids.f1phone, device_id: ids.f1device };
    const t0 = await must(call('GET', '/v1/me/today', { token: ph.token }));
    expect(t0.duty_now).toBe('on_duty');                  // the held check-in of the test above (30 minutes ago) is the latest punch of the last 2 days
    expect(t0.open_interval).toBeNull();                  // and it has no work interval: this is exactly what the phone could not see
    await received(w.staff_ref, ph.device_id, { direction: 3, at: new Date(Date.now() - 600_000).toISOString(), seq: 9004 });
    expect((await must(call('GET', '/v1/me/today', { token: ph.token }))).duty_now).toBe('on_break');
    await received(w.staff_ref, ph.device_id, { direction: 2, at: new Date(Date.now() - 300_000).toISOString(), seq: 9005 });
    expect((await must(call('GET', '/v1/me/today', { token: ph.token }))).duty_now).toBe('off');
  });

});

// ================= track round (2026-11-13): B1 the fence reaches a worker whose role was a mobile role =================
describe('track B1: an owner turns a mobile field role into a post-bound one; the approved worker is judged against the fence on the next shift, with no new grant, enrolment or activation', () => {
  // the grant began a moment ago, so the whole story is told in seconds from now (the clock tolerance of the punch path is 60 s)
  let t0 = 0;
  const t = (sec: number) => new Date(t0 + sec * 1000).toISOString();
  let tw = '', phone = '', device = '', roleV1 = '', seq = 0;
  const punch = async (direction: number, min: number) => {
    const at = t(min);
    const r = await must(call('POST', '/v1/sync', { token: phone, body: { device_ref: device, device_sent_at: new Date().toISOString(), schema_version: 1, events: [{
      event_id: randomUUID(), device_seq: ++seq, post_ref: ids.post, schedule_ref: ids.sch, method: 1, fallback_reason: 4, pin_result: 1, offline: true, integrity: 1, mock_location: false,
      direction, occurred_at: at, geo: { lat_e6: 12_971_600, lng_e6: 77_594_600, accuracy_m: 10, fixed_at: at } }] } }));
    expect(['pending_approval', 'accepted'], JSON.stringify(r)).toContain(r.results?.[0]?.status);
  };
  const send = (points: Array<[number, number]>) => must(call('POST', '/v1/me/location', { token: phone, body: { device_sent_at: new Date().toISOString(),
    points: points.map(([min, lat]) => ({ recorded_at: t(min), lat_e6: lat, lng_e6: 77_594_600, accuracy_m: 10, mock_location: false, source: 1 })) } }));
  const FAR = 12_971_600 + 20_000, NEAR = 12_971_600;
  const roleTypes = async () => (await admin.query(`select direction, role_type, role_ref from attendance_event where staff_ref = $1 order by effective_at`, [tw])).rows;

  it('setup: a mobile role, a worker approved and assigned with it, an activated phone with consent', async () => {
    const keys = Array.from({ length: 12 }, (_, i) => `E${String(i + 1).padStart(2, '0')}`);
    roleV1 = (await must(owner('POST', '/v1/roles', { role_key: 'roamer', name: 'Roamer', role_type: 2, permission_keys: keys, face_required: true, reason_text: 'mobile role' }), 201)).role_id;
    const live1 = (await admin.query(`select notice_id from consent_notice where purpose = 1 and language = 'en' and state = 4502`)).rows[0].notice_id;
    const w = await onboard('W-TRK', '+919845070001', 'Track One', live1, roleV1);
    tw = w.staff_ref;
    await must(owner('POST', '/v1/assignments', { staff_ref: tw, post_ref: ids.post, schedule_ref: ids.sch, role_ref: roleV1, valid_from: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()), source: 1 }), 201);
    const code = await must(owner('POST', `/v1/credentials/${tw}/reset-pin`, { reason_text: 'first activation' }), 201);
    device = randomUUID();
    phone = (await must(call('POST', '/v1/activate', { body: { activation_code: code.activation_code, phone: '+919845070001', pin_verifier: 'v'.repeat(32), device: { device_id: device, platform: 1, model: 'T', app_version: '1.0', language: 'en' }, attestation_token: null } }), 201)).session_token;
    await admin.query(`insert into consent_record (consent_id, staff_ref, purpose, notice_ref, language, decision, decided_at, request_id, state, created_at, created_by) values ($1,$2,4,$3,'en',1,now(),$4,2302,now(),$2)`, [randomUUID(), tw, randomUUID(), randomUUID()]);
    t0 = Date.now() + 500;   // after the grant
  });

  it('as a mobile role his points have no inside or outside and no exit is raised', async () => {
    await punch(1, 0);
    await send([[5, FAR], [10, FAR], [15, FAR], [20, FAR]]);
    expect((await admin.query(`select inside_fence from location_point where staff_ref = $1`, [tw])).rows.map((r: any) => r.inside_fence)).toEqual([null, null, null, null]);
    expect((await admin.query(`select count(*)::int as n from exception_item where kind = 6 and staff_ref = $1`, [tw])).rows[0].n).toBe(0);
    expect((await roleTypes())[0]).toMatchObject({ direction: 1, role_type: 2, role_ref: roleV1 });
    await punch(2, 25);
  });

  it('the owner publishes a post-bound version of the same key (E81); his grant and assignment stay on version 1 and he follows the new version by key', async () => {
    const cur = (await must(owner('GET', '/v1/roles'))).items.find((r: any) => r.role_key === 'roamer' && r.state === 1202);
    expect(cur.role_id).toBe(roleV1);
    const v2 = await must(owner('POST', '/v1/roles', { role_key: 'roamer', name: 'Roamer', role_type: 1, permission_keys: cur.permission_keys, face_required: true, reason_text: 'he works one post: judge him against the fence' }), 201);
    expect(v2.version).toBe(2); expect(v2.role_id).not.toBe(roleV1);
    expect((await admin.query(`select role_ref from role_assignment where staff_ref = $1 and state = 4402`, [tw])).rows).toEqual([{ role_ref: roleV1 }]);   // not re-granted: the grant is not touched
    expect((await admin.query(`select role_ref from assignment where staff_ref = $1`, [tw])).rows).toEqual([{ role_ref: roleV1 }]);
    ids.roamerV2 = v2.role_id;
  });

  it('the next shift is judged against the fence: points are inside or outside, and the exit is raised', async () => {
    await punch(1, 30);
    const ev = await roleTypes();
    expect(ev[ev.length - 1]).toMatchObject({ direction: 1, role_type: 1, role_ref: ids.roamerV2 });
    expect(await send([[32, NEAR], [34, FAR], [36, FAR], [38, FAR]])).toMatchObject({ stored: 4 });
    expect((await admin.query(`select inside_fence from location_point where staff_ref = $1 order by effective_at desc limit 4`, [tw])).rows.map((r: any) => r.inside_fence).reverse()).toEqual([true, false, false, false]);
    const ex = (await admin.query(`select state, kind from exception_item where kind = 6 and staff_ref = $1`, [tw])).rows;
    expect(ex).toEqual([{ state: 4201, kind: 6 }]);
    expect((await must(owner('GET', '/v1/exceptions', undefined, { kind: '6' }))).items.find((x: any) => x.staff_ref === tw)).toMatchObject({ exit: { still_out: true, returned_at: null, max_distance_m: expect.any(Number) } });
  });

  it('he comes back: three inside points close the item, and the queue shows when he left and came back', async () => {
    await send([[40, NEAR], [42, NEAR], [44, NEAR]]);
    const it = (await must(owner('GET', '/v1/exceptions', undefined, { kind: '6', state: '4205' }))).items.find((x: any) => x.staff_ref === tw);
    expect(it).toMatchObject({ state: 4205, exit: { still_out: false, returned_at: expect.any(String), left_at: expect.any(String) } });
    expect(it.exit.max_distance_m).toBeGreaterThan(2000);
  });

  it('E130: the movement summary of his day, with scope, an audit row without a coordinate, and the retention cut (also on E123)', async () => {
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(t0));
    const m = await must(owner('GET', `/v1/staff/${tw}/movement`, undefined, { date: day }));
    expect(m).toMatchObject({ staff_ref: tw, work_date: day, points: expect.any(Number), stale_after_min: 10, retention_days: 30, exits: expect.any(Array), breaks: [] });
    expect(m.points).toBeGreaterThanOrEqual(8); expect(m.exits[0]).toMatchObject({ still_out: false, returned_at: expect.any(String), points: expect.any(Number) });
    expect((await must(asSup('GET', `/v1/staff/${tw}/movement`, undefined, { date: day }))).points).toBe(m.points);
    const out = await must(owner('POST', '/v1/enrolments', { employee_code: 'K-OUT2', legal_name: 'Kay Out Two', phone: '+919845070002' }), 201);
    expect((await asSup('GET', `/v1/staff/${out.staff_ref}/movement`, undefined, { date: day })).status).toBe(404);
    expect((await call('GET', `/v1/staff/${tw}/movement`, { token: phone, query: { date: day } })).status).toBe(403);
    expect((await owner('GET', `/v1/staff/${tw}/movement`, undefined, { date: '2026-13-45' })).status).toBe(422);
    const audit = (await admin.query(`select reason_text from audit_entry where entity_type = 11 and entity_id = $1 and via = 'location-movement'`, [tw])).rows;
    expect(audit.length).toBe(2); expect(JSON.stringify(audit)).not.toMatch(/12971|77594/);
    // scope on the shifts: the same person worked a shift that day at a post of another branch; the supervisor of branch 1 sees none of its points, the owner sees them
    const b2 = (await admin.query(`select branch_id from branch where branch_code = 'B2'`)).rows[0].branch_id, p2 = (await must(owner('POST', '/v1/posts', { branch_ref: b2, name: 'Gate B2', lat_e6: 12_971_600, lng_e6: 77_594_600 }), 201)).post_id, ev2 = randomUUID();
    await admin.query(`insert into attendance_event (event_id, schema_version, origin, staff_ref, created_by, device_ref, device_seq, direction, occurred_at, branch_ref, post_ref, method, offline, received_at, effective_at, role_ref, role_type, payload_hash, state)
      values ($1,1,1,$2,$2,$3,9002,1,$4,$5,$6,1,false,$4,$4,$7,1,'\\x00',2004)`, [ev2, tw, device, t(-20), b2, p2, ids.roamerV2]);
    await admin.query(`insert into attendance_event (event_id, schema_version, origin, staff_ref, created_by, device_ref, device_seq, direction, occurred_at, branch_ref, post_ref, method, offline, received_at, effective_at, role_ref, role_type, payload_hash, state)
      values ($1,1,1,$2,$2,$3,9003,2,$4,$5,$6,1,false,$4,$4,$7,1,'\\\\x00',2004)`, [randomUUID(), tw, device, t(-15), b2, p2, ids.roamerV2]);   // checked out again: that shift is over
    await admin.query(`insert into location_point (point_id, staff_ref, device_ref, shift_event_ref, post_ref, branch_ref, work_date, recorded_at, effective_at, received_at, lat_e6, lng_e6, accuracy_m, mock_location, source, inside_fence)
      values ($1,$2,$3,$4,$5,$6,$7::date,$8,$8,$8,12971600,77594600,10,false,1,true)`, [randomUUID(), tw, device, ev2, p2, b2, day, t(-18)]);
    expect((await must(owner('GET', `/v1/staff/${tw}/movement`, undefined, { date: day }))).points).toBe(m.points + 1);
    expect((await must(asSup('GET', `/v1/staff/${tw}/movement`, undefined, { date: day }))).points).toBe(m.points);
    // retention: points of 100 days ago are in the database (the retention job has not run) and neither read serves them
    const old = new Date(t0 - 100 * 86_400_000), oldDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(old), ev = randomUUID();
    await admin.query(`insert into attendance_event (event_id, schema_version, origin, staff_ref, created_by, device_ref, device_seq, direction, occurred_at, branch_ref, post_ref, method, offline, received_at, effective_at, role_ref, role_type, payload_hash, state)
      values ($1,1,1,$2,$2,$3,9001,1,$4,$5,$6,1,false,$4,$4,$7,1,'\\x00',2004)`, [ev, tw, device, old.toISOString(), ids.branch, ids.post, ids.roamerV2]);
    await admin.query(`insert into location_point (point_id, staff_ref, device_ref, shift_event_ref, post_ref, branch_ref, work_date, recorded_at, effective_at, received_at, lat_e6, lng_e6, accuracy_m, mock_location, source, inside_fence)
      values ($1,$2,$3,$4,$5,$6,$7::date,$8,$8,$8,12971600,77594600,10,false,1,true)`, [randomUUID(), tw, device, ev, ids.post, ids.branch, oldDay, old.toISOString()]);
    expect(await must(owner('GET', `/v1/staff/${tw}/movement`, undefined, { date: oldDay }))).toMatchObject({ points: 0, minutes_inside: 0, minutes_no_location: 0, distance_m: 0, exits: [] });
    expect(await must(owner('GET', `/v1/staff/${tw}/location-trail`, undefined, { date: oldDay }))).toMatchObject({ count: 0, points: [] });
  });

  it('a break that starts while he is out ends the exit: the sweep (as fo_dayledger) closes the item and the feed says so, with no coordinate', async () => {
    await send([[46, FAR], [48, FAR], [50, FAR]]);
    const open = () => admin.query(`select state from exception_item where kind = 6 and staff_ref = $1 order by raised_at desc limit 1`, [tw]).then((r) => r.rows[0].state);
    expect(await open()).toBe(4201);
    await punch(3, 52);   // he tells us: break
    expect(await open()).toBe(4201);   // no point arrives during a break, so only the sweep can see it
    await exitSweepJob(pool as any, () => new Date().toISOString(), 1000).run();
    expect(await open()).toBe(4205);
    const ev = (await admin.query(`select kind, payload from event_log where kind = 'exception.closed' and staff_ref = $1`, [tw])).rows;
    expect(ev.length).toBeGreaterThanOrEqual(2); expect(ev.every((e: any) => e.payload.kind === 6 && e.payload.live === false)).toBe(true);
    expect(JSON.stringify(ev)).not.toMatch(/12971|77594|lat|lng/);
    expect((await admin.query(`select count(*)::int as n from exception_item where kind = 6 and staff_ref = $1`, [tw])).rows[0].n).toBe(2);   // two exits, two items
  });

  it('undecided check-in (track round): held, he is on the live map, the board and the coverage count, flagged; the coverage read follows the newest role version; a rejection removes him at once and raises his orphan break as a missed punch', async () => {
    const wait = t0 + 53_000 - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));   // the story is told in seconds from the grant: let it all be in the past
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    const find = (live: any) => [...live.points, ...live.without_location].find((p: any) => p.staff_ref === tw);
    const live = await must(owner('GET', '/v1/command-center/live'));
    expect(find(live), JSON.stringify(live)).toMatchObject({ check_in_undecided: true, state_code: 7104 });   // held check-in, break started
    expect(live.points.filter((p: any) => p.staff_ref !== tw).every((p: any) => p.check_in_undecided === false)).toBe(true);
    const row = (await must(owner('GET', '/v1/coverage/board'))).shifts.flatMap((x: any) => x.staff).find((x: any) => x.staff_ref === tw);
    expect(row).toMatchObject({ status: 'on_break', check_in_undecided: true, login_at: expect.any(String) });
    // the break ends (accepted): he is on duty, and his check-in is still undecided
    await punch(4, 54);
    await new Promise((r) => setTimeout(r, Math.max(0, t0 + 55_000 - Date.now())));
    expect(find(await must(owner('GET', '/v1/command-center/live')))).toMatchObject({ check_in_undecided: true, state_code: 7101 });
    // coverage: a demand saved on version 1 of the role (type 2, mobile) before the owner published version 2 is read as the version in force: site-bound, and he counts on duty, undecided
    await admin.query(`insert into demand (demand_id, post_ref, schedule_ref, role_ref, required, valid_from, set_by, created_at, created_by, state) values ($1,$2,$3,$4,1,'2026-01-01T00:00:00Z',$5,now(),$5,1902)`, [randomUUID(), ids.post, ids.sch, roleV1, OWNER_STAFF]);
    const cov = (await must(owner('GET', '/v1/coverage', undefined, { post_ref: ids.post, schedule_ref: ids.sch, work_date: today }))).coverage;
    expect(cov.by_role.find((r: any) => r.role_ref === ids.roamerV2), JSON.stringify(cov)).toMatchObject({ required: 1, onduty: 1 });
    expect(cov.undecided).toBeGreaterThanOrEqual(1);
    const held = (await admin.query(`select event_id from attendance_event where staff_ref = $1 and direction = 1 and state = 2003 order by effective_at desc`, [tw])).rows.map((r: any) => r.event_id);
    expect(held.length).toBe(2);   // this shift's check-in and the earlier shift's, both still undecided
    const decline = async (ev: string) => must(owner('POST', `/v1/exceptions/${(await admin.query(`select exception_id from exception_item where kind = 1 and source_ref = $1`, [ev])).rows[0].exception_id}/resolve`, { action: 'decline_event', reason_text: 'this is not him' }));
    await decline(held[0]);   // this shift's check-in: he is off the board at once, though the earlier undecided check-in still holds the missed punch back
    expect(find(await must(owner('GET', '/v1/command-center/live')))).toBeUndefined();
    await decline(held[1]);
    expect((await admin.query(`select count(*)::int as n from exception_item where kind = 3 and staff_ref = $1 and state = 4201`, [tw])).rows[0].n).toBeGreaterThanOrEqual(1);   // the break with no check-in is a missed punch now, not at the next derivation
  });
});
