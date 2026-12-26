// Races on a real PostgreSQL 16, every request on its own pooled connection, through the real dispatcher. Needs DATABASE_URL: a freshly migrated, disposable database.
// What each race must leave behind is read back from the tables, not from the answers.
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { Client, Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bindAuthenticate, createServer, makeWithTx, type ApiReq } from '../src/api';
import { appendEventLog, receiveMedia } from '../src/modules/platform';
import { DOCUMENT_KIND } from '../src/shared/state-codes';
import { buildApp } from '../src/wiring/app';
import { LOGIN_MEMBER_OF } from '../src/wiring/db';
import { bootstrap } from '../../tools/bootstrap/bootstrap';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is required. Set DATABASE_URL to a disposable PostgreSQL connection string before running database tests.');
const LOGIN = 'conc_api_login', PASS = 'correct horse battery';
let admin: Pool, pool: Pool, app: Awaited<ReturnType<typeof buildApp>>;
let OWNER = '';
const ids: Record<string, string> = {};
const blobs = { put: async (id: string) => `mem://${id}` } as any;   // receiveMedia stores nothing on disk here

async function call(method: string, path: string, o: { token?: string; body?: unknown; query?: Record<string, string>; key?: string } = {}) {
  const buf = o.body === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(o.body));
  const req: ApiReq = { method, path, query: new URLSearchParams(o.query), readBody: async () => buf,
    headers: { ...(o.token ? { authorization: `Bearer ${o.token}` } : {}), 'idempotency-key': o.key ?? randomUUID() } };
  return (await app.dispatch(req)) as { status: number; body: any };
}
const owner = (m: string, p: string, body?: unknown, query?: Record<string, string>) => call(m, p, { token: OWNER, body, query });
const must = async (r: Promise<{ status: number; body: any }>, status = 200) => { const x = await r; expect(x.status, JSON.stringify(x.body)).toBe(status); return x.body; };
const scalar = async (sql: string, p: unknown[] = []) => (await admin.query(sql, p)).rows[0].n as number;

let seq = 0;
async function onboard(code: string, phone: string, name: string): Promise<string> {
  const e = await must(owner('POST', '/v1/enrolments', { employee_code: code, legal_name: name, phone }), 201);
  await must(owner('POST', '/v1/consent', { staff_ref: e.staff_ref, purpose: 1, notice_ref: ids.notice, decision: 1, reason_text: 'entered for the worker' }), 201);
  const docs = [];
  for (const kind of [DOCUMENT_KIND.photo, DOCUMENT_KIND.bank_proof, DOCUMENT_KIND.pan]) {
    const media_id = randomUUID(), bytes = Buffer.from('doc ' + media_id);
    await makeWithTx(() => pool.connect() as any)('read', async (tx) => {
      await tx.query(`select set_config('role', 'fo_history', true)`);
      await receiveMedia(tx, blobs, { media_id, staff_ref: e.staff_ref, sha256: createHash('sha256').update(bytes).digest('hex'), bytes });
    });
    docs.push({ document_id: (await must(owner('POST', '/v1/documents', { case_id: e.case_id, kind, media_ref: media_id }), 201)).document_id, verdict: 'accept' });
  }
  const n = ++seq;
  await must(owner('PUT', `/v1/enrolments/${e.case_id}/identifiers`, { pan_number: `ABCDE${String(1000 + n)}F`, pan_name: name, bank_account_number: `5010${String(10000000 + n)}`, ifsc: 'HDFC0001234', bank_holder_name: name }));
  await must(owner('POST', `/v1/enrolments/${e.case_id}/submit`, {}));
  // D-FACE: a fixture template stands in for the unwired face vendor (SQL)
  const consent = randomUUID();
  await admin.query(`insert into consent_record (consent_id, staff_ref, purpose, notice_ref, language, decision, decided_at, request_id, state, created_at, created_by) values ($1,$2,2,$3,'en',1,now(),$4,2302,now(),$2)`, [consent, e.staff_ref, randomUUID(), randomUUID()]);
  await admin.query(`insert into face_template (face_template_id, staff_ref, consent_ref, selfie_media_ref, provider_template_ref, quality_bp, enrolled_at, enrolled_by, enrolled_via, state) values ($1,$2,$3,$4,'tpl',8000,now(),$2,1,2602)`, [randomUUID(), e.staff_ref, consent, randomUUID()]);
  for (const k of (await must(owner('GET', `/v1/enrolments/${e.case_id}`))).kyc_checks) await must(owner('POST', `/v1/kyc-checks/${k.kyc_check_id}/review`, { decision: 'checked' }));
  await must(owner('POST', `/v1/enrolments/${e.case_id}/name-check`, { decision: 'match' }));
  await must(owner('POST', `/v1/enrolments/${e.case_id}/decision`, { decision: 'approve', reason_text: 'checked', role_ref: ids.role, documents: docs }));
  return e.staff_ref;
}

beforeAll(async () => {
  admin = new Pool({ connectionString: url, max: 4 });
  if ((await admin.query(`select 1 from pg_roles where rolname = $1`, [LOGIN])).rows.length === 0) await admin.query(`create role ${LOGIN} login noinherit`);
  for (const g of LOGIN_MEMBER_OF) await admin.query(`grant ${g} to ${LOGIN}`);
  const o = await bootstrap(admin, { org_code: 'CONC', org_name: 'Concurrency', time_zone: 'Asia/Kolkata', owner_email: 'owner@conc.test', owner_name: 'Owner', owner_phone: '+919800000001', owner_code: 'OWN-1' });
  pool = new Pool({ connectionString: url, max: 20 });
  pool.on('connect', (c) => { void c.query(`set session authorization ${LOGIN}`); });   // the API's NOINHERIT login: nothing works until a transaction sets a module role
  const now = () => new Date().toISOString();
  app = await buildApp({ pool: pool as any, now, authenticate: bindAuthenticate({ withTx: makeWithTx(() => pool.connect() as any), now }), blobs,
    limits: { json_bytes: 1_000_000, media_bytes: 1_000_000, heartbeat_s: 15 }, cc_tick_ms: 60_000, jobs: null,
    onError: (where, e) => { throw Object.assign(new Error(`${where}: ${String(e)}`), { cause: e }); } });
  await must(call('POST', '/v1/auth/web/set-password', { body: { link_token: o.link_token, password: PASS } }));
  OWNER = (await must(call('POST', '/v1/auth/web/sign-in', { body: { login_email: 'owner@conc.test', password: PASS } }))).session_token;

  for (const [k, v, u] of [['geo_accuracy_max_m', 100, 'm'], ['geo_fix_max_age_s', 600, 's'], ['geo_max_speed_mps', 50, 'm'], ['geo_tolerance_m', 25, 'm'], ['clock_skew_tolerance_ms', 60000, 'ms'],
    ['onboarding_required_kyc_sources', [], 'json'], ['notice_live_requires_counsel', false, 'bool']] as const)
    await must(owner('PUT', `/v1/settings/${k}`, { value: v, unit: u, reason_text: 'test' }), 201);
  const n = await must(owner('POST', '/v1/consent/notices', { purpose: 1, language: 'en', body_text: 'N', data_items: ['name'], retention_statement: 'r', withdrawal_method: 'w', grievance_contact: 'g@x.test', counsel_reviewed: true }), 201);
  await must(owner('POST', `/v1/consent/notices/${n.notice_id}/approve`, { reason_text: 'live' }));
  ids.notice = n.notice_id;
  ids.role = (await must(owner('POST', '/v1/roles', { role_key: 'technician', name: 'Technician', role_type: 1, permission_keys: ['E01'], face_required: true, reason_text: 'test' }), 201)).role_id;
  ids.branch = (await must(owner('POST', '/v1/branches', { branch_code: 'C1', name: 'Conc Branch', time_zone: 'Asia/Kolkata' }), 201)).branch_id;
  ids.postA = (await must(owner('POST', '/v1/posts', { branch_ref: ids.branch, name: 'Post A', lat_e6: 12_971_600, lng_e6: 77_594_600, geo_radius_m: 300 }), 201)).post_id;
  ids.postB = (await must(owner('POST', '/v1/posts', { branch_ref: ids.branch, name: 'Post B', lat_e6: 12_981_600, lng_e6: 77_594_600, geo_radius_m: 300 }), 201)).post_id;
  ids.sch = (await must(owner('POST', '/v1/schedules', { name: 'Day', days: [1, 2, 3, 4, 5, 6, 7], start_time: '00:00', end_time: '23:59' }), 201)).schedule_id;
  ids.w1 = await onboard('C-1', '+919845000001', 'Worker One');
  ids.w2 = await onboard('C-2', '+919845000002', 'Worker Two');
  ids.w3 = await onboard('C-3', '+919845000003', 'Worker Three');
});
afterAll(async () => { await pool.end(); await admin.end(); });

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

describe('assignments', () => {
  it('two simultaneous overlapping assignments for one worker: exactly one becomes live, the other is refused', async () => {
    const mk = (post_ref: string) => call('POST', '/v1/assignments', { token: OWNER, body: { staff_ref: ids.w1, post_ref, schedule_ref: ids.sch, role_ref: ids.role, valid_from: today(), valid_to: null, source: 1 } });
    const r = await Promise.all([mk(ids.postA), mk(ids.postB)]);
    expect(r.map((x) => x.status).sort(), JSON.stringify(r.map((x) => x.body))).toEqual([201, 409]);
    expect(await scalar(`select count(*)::int as n from assignment where staff_ref = $1 and state = 1802`, [ids.w1])).toBe(1);
    // a second worker, roles swapped: still exactly one live row
    const mk3 = (post_ref: string) => call('POST', '/v1/assignments', { token: OWNER, body: { staff_ref: ids.w3, post_ref, schedule_ref: ids.sch, role_ref: ids.role, valid_from: today(), valid_to: null, source: 1 } });
    const r2 = await Promise.all([mk3(ids.postB), mk3(ids.postA)]);
    expect(r2.map((x) => x.status).sort(), JSON.stringify(r2.map((x) => x.body))).toEqual([201, 409]);
    expect(await scalar(`select count(*)::int as n from assignment where staff_ref = $1 and state = 1802`, [ids.w3])).toBe(1);
  });
});

describe('idempotency', () => {
  it('two simultaneous requests with the same Idempotency-Key and body: one effect, the same answer', async () => {
    const key = randomUUID(), body = { branch_code: 'IDEM', name: 'Idem Branch', time_zone: 'Asia/Kolkata' };
    const r = await Promise.all([call('POST', '/v1/branches', { token: OWNER, body, key }), call('POST', '/v1/branches', { token: OWNER, body, key })]);
    expect(await scalar(`select count(*)::int as n from branch where branch_code = 'IDEM'`)).toBe(1);
    const ok = r.filter((x) => x.status === 201);
    expect(ok.length, JSON.stringify(r.map((x) => [x.status, x.body]))).toBeGreaterThanOrEqual(1);
    for (const x of r) expect([201, 409]).toContain(x.status);   // the loser may be told the first is still running; it must never create a second branch
    if (ok.length === 2) expect(ok[0]!.body.branch_id).toBe(ok[1]!.body.branch_id);
    const again = await call('POST', '/v1/branches', { token: OWNER, body, key });   // after both finished: the stored answer
    expect([again.status, again.body.branch_id]).toEqual([201, ok[0]!.body.branch_id]);
    expect(await scalar(`select count(*)::int as n from api_idempotency where idem_key = $1`, [key])).toBe(1);
  });
  it('the same key with a different body is refused, not replayed', async () => {
    const key = randomUUID();
    await must(call('POST', '/v1/branches', { token: OWNER, body: { branch_code: 'IDEM2', name: 'A', time_zone: 'Asia/Kolkata' }, key }), 201);
    const r = await call('POST', '/v1/branches', { token: OWNER, body: { branch_code: 'IDEM3', name: 'B', time_zone: 'Asia/Kolkata' }, key });
    expect(r.status).toBeGreaterThanOrEqual(409);
    expect(await scalar(`select count(*)::int as n from branch where branch_code = 'IDEM3'`)).toBe(0);
  });
});

describe('sign-in and phone unlock', () => {
  it('simultaneous web sign-ins of one account both work; simultaneous wrong passwords are all counted', async () => {
    const good = await Promise.all([1, 2, 3, 4].map(() => call('POST', '/v1/auth/web/sign-in', { body: { login_email: 'owner@conc.test', password: PASS } })));
    expect(good.map((x) => x.status)).toEqual([200, 200, 200, 200]);
    expect(new Set(good.map((x) => x.body.session_token)).size).toBe(4);
    for (const g of good) expect((await call('GET', '/v1/me', { token: g.body.session_token })).status).toBe(200);
    const before = await scalar(`select failed_attempts::int as n from credential c join admin a on a.credential_ref = c.credential_id where a.login_email = 'owner@conc.test'`);
    const bad = await Promise.all([1, 2, 3].map(() => call('POST', '/v1/auth/web/sign-in', { body: { login_email: 'owner@conc.test', password: 'wrong password!!' } })));
    expect(bad.map((x) => x.status)).toEqual([401, 401, 401]);
    const after = await scalar(`select failed_attempts::int as n from credential c join admin a on a.credential_ref = c.credential_id where a.login_email = 'owner@conc.test'`);
    expect(after - before).toBe(3);   // no lost update
    await must(call('POST', '/v1/auth/web/sign-in', { body: { login_email: 'owner@conc.test', password: PASS } }));
    expect(await scalar(`select failed_attempts::int as n from credential c join admin a on a.credential_ref = c.credential_id where a.login_email = 'owner@conc.test'`)).toBe(0);
  });
  it('simultaneous phone unlocks with the right PIN both work and leave one live credential row', async () => {
    const code = (await must(owner('POST', `/v1/credentials/${ids.w2}/reset-pin`, { reason_text: 'first activation' }), 201)).activation_code;
    const device_id = randomUUID(), pin_verifier = 'v'.repeat(32);
    const a = await must(call('POST', '/v1/activate', { body: { activation_code: code, phone: '+919845000002', pin_verifier, device: { device_id, platform: 1, model: 'T', app_version: '1.0', language: 'en' }, attestation_token: null } }), 201);
    ids.device = device_id; ids.phone = a.session_token; ids.deviceKey = a.device_key; ids.pin = pin_verifier;
    const u = await Promise.all([1, 2, 3].map(() => call('POST', '/v1/auth/phone/unlock', { body: { device_ref: device_id, device_key: a.device_key, pin_verifier } })));
    expect(u.map((x) => x.status)).toEqual([200, 200, 200]);
    for (const x of u) expect((await call('GET', '/v1/me/today', { token: x.body.session_token })).status).toBe(200);
    expect(await scalar(`select count(*)::int as n from credential where staff_ref = $1 and kind = 1 and state = 4002`, [ids.w2])).toBe(1);   // the first code's credential is superseded, one is live
    const bad = await Promise.all([1, 2].map(() => call('POST', '/v1/auth/phone/unlock', { body: { device_ref: device_id, device_key: a.device_key, pin_verifier: 'w'.repeat(32) } })));
    expect(bad.map((x) => x.status)).toEqual([401, 401]);
    expect(await scalar(`select failed_attempts::int as n from credential where staff_ref = $1 and kind = 1 and state = 4002`, [ids.w2])).toBe(2);
  });
});

describe('sync', () => {
  it('two simultaneous syncs of the same event_id leave one attendance_event row', async () => {
    await must(owner('POST', '/v1/assignments', { staff_ref: ids.w2, post_ref: ids.postA, schedule_ref: ids.sch, role_ref: ids.role, valid_from: today(), valid_to: null, source: 1 }), 201);
    const t = new Date().toISOString(), event_id = randomUUID();
    const body = { device_ref: ids.device, device_sent_at: t, schema_version: 1, events: [{ event_id, device_seq: 1, post_ref: ids.postA, schedule_ref: ids.sch, method: 1, fallback_reason: 4, pin_result: 1, offline: false,
      integrity: 1, mock_location: false, direction: 1, occurred_at: t, geo: { lat_e6: 12_971_600, lng_e6: 77_594_600, accuracy_m: 10, fixed_at: t } }] };
    const r = await Promise.all([1, 2, 3, 4].map(() => call('POST', '/v1/sync', { token: ids.phone, body })));
    for (const x of r) expect(x.status, JSON.stringify(x.body)).toBe(200);
    expect(await scalar(`select count(*)::int as n from attendance_event where event_id = $1`, [event_id])).toBe(1);
    expect(await scalar(`select count(*)::int as n from attendance_event where staff_ref = $1`, [ids.w2])).toBe(1);
    expect(r.filter((x) => x.body.results[0].duplicate === false)).toHaveLength(1);   // exactly one request did the work; the others were told it was a duplicate
  });
});

describe('LISTEN / NOTIFY', () => {
  it('an event_log row inserted on connection A reaches an SSE client fed by the listener connection B', async () => {
    const listener = new Client({ connectionString: url });   // connection B: the dedicated LISTEN session, as main.ts opens it
    await listener.connect();
    await app.listen(listener, () => undefined);
    const server = createServer(app.dispatch).listen(0);
    await once(server, 'listening');
    const port = (server.address() as AddressInfo).port;
    const ctl = new AbortController();
    const res = await fetch(`http://127.0.0.1:${port}/v1/feed`, { headers: { authorization: `Bearer ${OWNER}` }, signal: ctl.signal });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const reader = res.body!.getReader(), dec = new TextDecoder();
    let seen = '';
    const read = (async () => { for (;;) { const { value, done } = await reader.read(); if (done) return; seen += dec.decode(value); if (/event: test\.nudge/.test(seen)) return; } })();
    for (let i = 0; i < 50 && !seen.includes(': connected'); i++) await new Promise((r) => setTimeout(r, 20));
    expect(seen).toContain(': connected');
    const A = await pool.connect();   // connection A: a different session from B
    let seq = 0;
    try {
      await A.query('begin'); await A.query(`set local role fo_history`);
      seq = await appendEventLog(A as any, { kind: 'test.nudge', entity_type: 20, entity_id: randomUUID(), actor_id: randomUUID(), branch_ref: ids.branch, post_ref: ids.postA, payload: {} } as any);
      await A.query('commit');
    } finally { A.release(); }
    await Promise.race([read, new Promise((_, rej) => setTimeout(() => rej(new Error('no SSE frame in 5 s: ' + seen)), 5000))]);
    expect(seen).toMatch(new RegExp(`id: ${seq}\\nevent: test\\.nudge`));
    // a rolled-back insert sends nothing (NOTIFY is delivered at commit)
    const before = seen.length;
    const B = await pool.connect();
    try { await B.query('begin'); await B.query(`set local role fo_history`);
      await appendEventLog(B as any, { kind: 'test.rolledback', entity_type: 20, entity_id: randomUUID(), actor_id: randomUUID(), branch_ref: ids.branch, payload: {} } as any);
      await B.query('rollback'); } finally { B.release(); }
    await new Promise((r) => setTimeout(r, 300));
    expect(seen.slice(before)).not.toContain('test.rolledback');
    ctl.abort(); server.close(); await listener.end();
  });
});

describe('real NOINHERIT module roles', () => {
  const MODULES = ['fo_appender', 'fo_attendance', 'fo_commandcenter', 'fo_config', 'fo_dayledger', 'fo_history', 'fo_identity', 'fo_leave', 'fo_onboarding', 'fo_ops', 'fo_reader', 'fo_reporting', 'fo_roster'];
  const SHARED = new Set(['api_idempotency', 'audit_entry', 'event_log', 'outbox']);   // append-only tables every module writes
  it('every module group exists as NOLOGIN; a login role that holds one still has no powers until it sets that role', async () => {
    const rows = (await admin.query(`select rolname, rolcanlogin from pg_roles where rolname = any($1)`, [MODULES])).rows;
    expect(rows.map((r) => r.rolname).sort()).toEqual([...MODULES].sort());
    expect(rows.every((r) => r.rolcanlogin === false)).toBe(true);
  });
  it('each role, logged in with a password as a NOINHERIT login, can write only its own tables; everything else is permission denied', async () => {
    const tables = (await admin.query(`select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' order by 1`)).rows.map((r) => r.relname as string);
    expect(tables.length).toBeGreaterThan(40);
    const writers = new Map<string, string[]>();
    let denied = 0, allowedOwn = 0;
    for (const role of MODULES) {
      const login = `conc_l_${role.slice(3)}`;
      await admin.query(`drop role if exists ${login}`);
      await admin.query(`create role ${login} login noinherit password 'pw-${login}'`);
      await admin.query(`grant ${role} to ${login}`);
      const u = new URL(url!); u.username = login; u.password = `pw-${login}`;
      const c = new Client({ connectionString: u.toString() });
      await c.connect();
      try {
        // not yet in the module role: the login itself can touch nothing
        await expect(c.query(`insert into branch default values`)).rejects.toMatchObject({ code: '42501' });
        await expect(c.query(`select 1 from staff limit 1`)).rejects.toMatchObject({ code: '42501' });
        for (const t of tables) {
          await c.query('begin'); await c.query(`set local role ${role}`);
          const allowed = (await c.query(`select has_table_privilege($1, 'INSERT') as ok`, [t])).rows[0].ok as boolean;
          await c.query('savepoint s');
          let code = 'none';
          try { await c.query(`insert into ${t} default values`); } catch (e: any) { code = e.code; }
          await c.query('rollback');
          if (allowed) { expect(code, `${role} may write ${t}`).not.toBe('42501'); allowedOwn++; writers.set(t, [...(writers.get(t) ?? []), role]); }
          else { expect(code, `${role} must not write ${t}`).toBe('42501'); denied++; }
        }
        // append-only history: no module can update or delete audit and event rows, whoever owns the insert
        await c.query('begin'); await c.query(`set local role ${role}`);
        for (const t of ['audit_entry', 'event_log']) {
          for (const sql of [`update ${t} set at = at`, `delete from ${t}`]) {
            await c.query('savepoint x');
            await expect(c.query(sql), `${role}: ${sql}`).rejects.toBeDefined();
            await c.query('rollback to savepoint x');
          }
        }
        await c.query('rollback');
      } finally { await c.end(); await admin.query(`drop role if exists ${login}`); }
    }
    for (const [t, w] of writers) {
      if (SHARED.has(t) || t === 'event_log') continue;
      if (t === 'audit_entry' || t === 'outbox' || t === 'api_idempotency') continue;
      expect(w, `single writer for ${t}`).toHaveLength(1);
    }
    expect(denied).toBeGreaterThan(300);
    expect(allowedOwn).toBeGreaterThan(40);
  });
});
