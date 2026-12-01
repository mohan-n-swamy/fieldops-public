// Sign-in, sessions, phone activation and admin rows through the real dispatcher, the real C03 module and the real session check
// (bind.ts bindAuthenticate, bindExtras), on DATABASE_URL with C01 0001 to 0008 including C03's pass 5 schema request (session table,
// device.key_hash, four owner defaults). It COMMITS rows (a refused sign-in must commit), so point it at a disposable database only.
// It commits no owner role, so C03's bootstrap tests still pass on the same database afterwards.
import type { Client } from 'pg';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bindAuthenticate, bindExtras, bindIdentity, makeWithTx } from '../src/api/bind';
import { createAdmin, createStaff, grantRole, moveStaff, postBranch, seedBaseRoles, staffPlaces, type By } from '../src/modules/identity';
import { AUDIT_REASON, CREDENTIAL_STATE, ROLE_STATE, STAFF_STATE } from '../src/shared/state-codes';
import { connect, fixtures, type Fx } from './helpers';
import { makeKit } from './c09-testkit';

const NOW = '2026-11-12T03:30:00Z'; // the testkit's ports.now
let c: Client;
let f: Fx;
const withTx = makeWithTx(async () => ({ query: (sql: string, p?: unknown[]) => c.query(sql, p as any[]) as any, release: () => undefined }));
const now = () => NOW;
const kit = () => makeKit({
  withTx, now, authenticate: bindAuthenticate({ withTx, now }), scopeFor: bindIdentity({ withTx, now }).scopeFor, places: { postBranch, staffPlaces },
} as any, bindExtras(now));
const sys = (): By => ({ actor_id: f.actor, actor_role: 'system', via: 'c09-session-db', at: NOW });
const role = async (k: string) => (await c.query('select role_id from role where role_key = $1 and state = $2', [k, ROLE_STATE.active])).rows[0].role_id as string;
let n = 0;
async function person(): Promise<{ staff_ref: string; phone: string }> {
  n += 1;
  const phone = `+9170${String(Date.now()).slice(-6)}${String(n).padStart(2, '0')}`;
  return withTx('identity', async (tx) => {
    const r = await createStaff(tx, sys(), { employee_code: `S9-${randomUUID().slice(0, 8)}`, legal_name: 'Test', display_name: 'Test', phone, is_supervisor: false }, { code: AUDIT_REASON.system_rule, text: null });
    if (!r.ok) throw new Error(r.code);
    for (const to of [STAFF_STATE.pending_review, STAFF_STATE.approved_not_deployable, STAFF_STATE.active]) await moveStaff(tx, sys(), r.staff_ref, to, { code: AUDIT_REASON.other, text: 'test step' });
    return { staff_ref: r.staff_ref, phone };
  });
}
const secrets: string[] = [];

beforeAll(async () => {
  c = await connect();
  if (!(await c.query(`select to_regclass('public.session') as t`)).rows[0].t) throw new Error('STOP: the session table is missing. C01 0008 section 10 (C03 pass 5 schema request) is not applied.');
  f = await fixtures(c);
  await c.query('select seed_org_defaults($1, $2)', [f.org, f.actor]);
  await withTx('identity', (tx) => seedBaseRoles(tx, sys()));
});
afterAll(async () => { await c?.end(); });

describe('web sign-in through the dispatcher (E50, E31, E52, E53)', () => {
  it('set password, a refused sign-in commits its count, sign-in mints a session the next call accepts, sign-out ends it', async () => {
    const { call } = kit();
    const admin = await person();
    const email = `ops-${randomUUID()}@example.test`;
    const made = await withTx('identity', async (tx) => createAdmin(tx, sys(), { staff_ref: admin.staff_ref, login_email: email, display_name: 'Ops', role_ref: await role('ops_head'), scope: { all: true }, request_id: randomUUID() }));
    if (!made.ok) throw new Error(made.code);
    secrets.push(made.link_token);
    expect((await call('POST', '/v1/auth/web/set-password', { body: { link_token: made.link_token, password: 'short' } })).status).toBe(422);
    expect((await call('POST', '/v1/auth/web/set-password', { body: { link_token: made.link_token, password: 'correct horse battery' } })).status).toBe(200);
    const bad = await call('POST', '/v1/auth/web/sign-in', { body: { login_email: email, password: 'wrong password' } });
    expect([bad.status, bad.body.error.code]).toEqual([401, 'bad_credentials']);
    const nobody = await call('POST', '/v1/auth/web/sign-in', { body: { login_email: `nobody-${randomUUID()}@example.test`, password: 'wrong password' } });
    expect(nobody.body).toEqual(bad.body); // the same answer: it does not say whether the account exists
    expect((await c.query('select failed_attempts from credential where staff_ref = $1 and kind = 2 and state = $2', [admin.staff_ref, CREDENTIAL_STATE.active])).rows[0].failed_attempts).toBe(1); // committed
    const ok = await call('POST', '/v1/auth/web/sign-in', { body: { login_email: email, password: 'correct horse battery' } });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ staff_ref: admin.staff_ref, expires_at: '2026-11-12T15:30:00.000Z' });
    const token = `Bearer ${ok.body.session_token}`;
    secrets.push(ok.body.session_token);
    expect((await call('GET', '/v1/sync-conflicts', { token, query: { branch_ref: f.branch, date: '2026-11-12' } })).status).toBe(200);

    // E53: an ops head creates a supervisor admin. The link comes back once; the stored answer and a replay hold null.
    const sup = await person();
    const key = randomUUID();
    const body = { staff_ref: sup.staff_ref, login_email: `sup-${randomUUID()}@example.test`, display_name: 'Sup', role_ref: await role('supervisor'), scope: { all: false, branch_refs: [f.branch] } };
    const first = await call('POST', '/v1/admins', { token, key, body });
    expect(first.status).toBe(201);
    expect(first.body.link_token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    secrets.push(first.body.link_token);
    const again = await call('POST', '/v1/admins', { token, key, body });
    expect([again.status, again.body.link_token, (again as { headers?: Record<string, string> }).headers?.['Idempotent-Replay']]).toEqual([201, null, 'true']);
    expect((await c.query('select response_body from api_idempotency where idem_key = $1', [key])).rows[0].response_body.link_token).toBeNull();

    expect((await call('POST', '/v1/auth/sign-out', { token })).status).toBe(200);
    expect((await call('POST', '/v1/auth/sign-out', { token })).status).toBe(401);
    expect((await call('GET', '/v1/sync-conflicts', { token, query: { branch_ref: f.branch, date: '2026-11-12' } })).status).toBe(401);
  });
});

describe('phone through the dispatcher (E34, E01, E51, E33)', () => {
  it('ops issues a code, the phone activates and calls with its session, E33 revokes it; no token reaches api_idempotency', async () => {
    const { call } = kit();
    const ops = await person();
    const email = `ops-${randomUUID()}@example.test`;
    const made = await withTx('identity', async (tx) => createAdmin(tx, sys(), { staff_ref: ops.staff_ref, login_email: email, display_name: 'Ops', role_ref: await role('ops_head'), scope: { all: true }, request_id: randomUUID() }));
    if (!made.ok) throw new Error(made.code);
    secrets.push(made.link_token);
    await call('POST', '/v1/auth/web/set-password', { body: { link_token: made.link_token, password: 'correct horse battery' } });
    const web = await call('POST', '/v1/auth/web/sign-in', { body: { login_email: email, password: 'correct horse battery' } });
    const token = `Bearer ${web.body.session_token}`;
    secrets.push(web.body.session_token);
    const w = await person();
    await withTx('identity', (tx) => grantRole(tx, sys(), { staff_ref: w.staff_ref, role_ref: f.role, valid_from: null, valid_to: null, reason_text: 'guard', request_id: randomUUID() }));
    // E47 and E49 reach C07 for real: the seeded correction_reasons list, and one derived mark per date.
    const reasons = await call('GET', '/v1/correction-reasons', { token, query: { branch_ref: f.branch } });
    expect([reasons.status, reasons.body.reasons.map((r: { code: number }) => r.code)]).toEqual([200, [1, 2, 3, 4, 5, 6, 7]]);
    const marks = await call('GET', '/v1/day-marks', { token, query: { staff_ref: w.staff_ref, branch_ref: f.branch, from: '2026-11-01', to: '2026-11-07' } });
    expect([marks.status, marks.body.marks.length]).toEqual([200, 7]);
    expect((await call('GET', '/v1/day-marks', { token, query: { staff_ref: w.staff_ref, branch_ref: randomUUID(), from: '2026-11-01', to: '2026-11-07' } })).status).toBe(404);
    const issued = await call('POST', `/v1/credentials/${w.staff_ref}/reset-pin`, { token, key: randomUUID(), body: { reason_text: 'first invite' } });
    expect(issued.status).toBe(201);
    secrets.push(issued.body.activation_code);
    const device_id = randomUUID(), pin_verifier = 'pin-verifier-from-the-phone-0002';
    secrets.push(pin_verifier);
    const act = await call('POST', '/v1/activate', { body: { activation_code: issued.body.activation_code, phone: w.phone, pin_verifier, attestation_token: null,
      device: { device_id, platform: 1, model: null, app_version: '1.0.0', language: 'en' } } });
    expect(act.status).toBe(201);
    secrets.push(act.body.session_token, act.body.device_key);
    const phone = `Bearer ${act.body.session_token}`;
    expect((await call('GET', '/v1/correction-reasons', { token: phone, query: { branch_ref: f.branch } })).status).toBe(404); // not one of the worker's places
    const wrong = await call('POST', '/v1/auth/phone/unlock', { body: { device_ref: device_id, device_key: 'not-the-key', pin_verifier } });
    expect([wrong.status, wrong.body.error.code]).toEqual([401, 'bad_credentials']);
    const reset = await call('POST', `/v1/devices/${device_id}/reset`, { token, key: randomUUID(), body: { reason_text: 'phone lost' } });
    expect(reset.status).toBe(201);
    secrets.push(reset.body.activation_code);
    expect((await call('POST', '/v1/auth/sign-out', { token: phone })).status).toBe(401); // revoked by E33
    const dump = JSON.stringify((await c.query('select json_agg(x) as j from api_idempotency x')).rows[0].j);
    for (const s of secrets) expect(dump).not.toContain(s);
    const rows = JSON.stringify((await c.query(`select (select json_agg(x) from session x) as s, (select json_agg(x) from credential x) as c,
      (select json_agg(x) from device x) as d, (select json_agg(x) from audit_entry x) as a`)).rows);
    for (const s of secrets) expect(rows).not.toContain(s);
  });
});
