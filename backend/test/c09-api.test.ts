import { describe, expect, it, vi } from 'vitest';
import { CORRECTION_STATE, DAY_CLOSE_STATE, EXCEPTION_ITEM_STATE, EXCEPTION_KIND } from '../src/shared/state-codes';
import { ASG, BR, BR2, COR, DC, DEV, EXC, KEY, KEY2, OPS, POST, POST2, SCH, SUP, W, makeKit } from './c09-testkit';

const exc = (o: Record<string, unknown> = {}) => ({ exception_id: EXC, kind: EXCEPTION_KIND.failed_check, state: EXCEPTION_ITEM_STATE.raised, staff_ref: W, branch_ref: BR, post_ref: POST, source_ref: '00000000-0000-4000-8000-0000000000e9', ...o });
const cor = (o: Record<string, unknown> = {}) => ({ correction_id: COR, staff_ref: W, state: CORRECTION_STATE.requested, inside_closed_day: false, ...o });
const newCorrection = { staff_ref: W, kind: 2, proposed_value: { effective_at: '2026-11-12T13:02:00Z' }, reason_code: 14, reason_text: 'forgot to tap out' };
const resolveBody = { action: 'dismiss', reason_text: 'x' };

describe('gate: route, auth, role', () => {
  it('unknown path is 404 not_found', async () => {
    const { call } = makeKit();
    expect((await call('GET', '/v1/nope', { token: 'Bearer ops' })).status).toBe(404);
  });
  it('no token is 401', async () => {
    const { call } = makeKit();
    expect((await call('GET', '/v1/exceptions')).status).toBe(401);
  });
  it('a field worker may not read the exception queue', async () => {
    const { call } = makeKit();
    const r = await call('GET', '/v1/exceptions', { token: 'Bearer worker' });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('forbidden');
  });
  it('E05 needs the field app: a web session gets 403', async () => {
    const { call } = makeKit();
    expect((await call('GET', '/v1/me/today', { token: 'Bearer ops' })).status).toBe(403);
  });
  it('E05 returns the today body for a device, on a read transaction', async () => {
    const { call, ports, txKinds } = makeKit();
    const r = await call('GET', '/v1/me/today', { token: 'Bearer worker' });
    expect(r.status).toBe(200);
    expect(ports.today).toHaveBeenCalledWith(expect.anything(), { staff_ref: W, device_ref: DEV });
    expect(txKinds).toEqual(['read']);
  });
  it('bad JSON is 400 invalid_json', async () => {
    const { call } = makeKit();
    const r = await call('POST', '/v1/corrections', { token: 'Bearer worker', key: KEY, body: '{nope' });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('invalid_json');
  });
  it('an unexpected throw is a bare 500 and reaches onError', async () => {
    const { call, onError } = makeKit({ today: async () => { throw new Error('db password is hunter2'); } } as any);
    const r = await call('GET', '/v1/me/today', { token: 'Bearer worker' });
    expect(r.status).toBe(500);
    expect(JSON.stringify(r.body)).not.toContain('hunter2');
    expect(onError).toHaveBeenCalledTimes(1);
  });
});

describe('a correction dated before the role began', () => {
  it('is 409 no_role_in_force, not a 500, and is not reported as a server error', async () => {
    const { call, onError } = makeKit({ today: async () => { throw Object.assign(new Error('no_role_in_force: x'), { name: 'CorrectionEventError' }); } } as any);
    const r = await call('GET', '/v1/me/today', { token: 'Bearer worker' });
    expect([r.status, r.body.error.code]).toEqual([409, 'no_role_in_force']);
    expect(onError).not.toHaveBeenCalled();
  });
});

describe('idempotency', () => {
  it('a POST without Idempotency-Key is 400', async () => {
    const { call } = makeKit();
    const r = await call('POST', '/v1/corrections', { token: 'Bearer worker', body: newCorrection });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('idempotency_key_required');
  });
  it('the same key and body runs once, on the dayledger connection, and replays the stored answer', async () => {
    const { call, ports, txKinds } = makeKit();
    const a = await call('POST', '/v1/corrections', { token: 'Bearer worker', key: KEY, body: newCorrection });
    const b = await call('POST', '/v1/corrections', { token: 'Bearer worker', key: KEY, body: newCorrection });
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(b.body).toEqual(a.body);
    expect((b as any).headers['Idempotent-Replay']).toBe('true');
    expect(ports.corrections.create).toHaveBeenCalledTimes(1);
    expect(txKinds).toEqual(['dayledger', 'dayledger']);
  });
  it('the same key with a different body is 422 idempotency_key_reused', async () => {
    const { call } = makeKit();
    await call('POST', '/v1/corrections', { token: 'Bearer worker', key: KEY, body: newCorrection });
    const r = await call('POST', '/v1/corrections', { token: 'Bearer worker', key: KEY, body: { ...newCorrection, reason_text: 'other' } });
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('idempotency_key_reused');
  });
  it('a failed request stores no key', async () => {
    const { call, queries, ports } = makeKit();
    ports.exceptions.resolve.mockResolvedValue({ ok: false, status: 409, code: 'state_changed', message: 'exception changed; reload it' });
    const r = await call('POST', `/v1/exceptions/${EXC}/resolve`, { token: 'Bearer sup', key: KEY2, body: resolveBody });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('state_changed');
    expect(queries.some(q => q.startsWith('insert into api_idempotency'))).toBe(false);
  });
});

describe('E09 corrections', () => {
  it('a worker cannot raise one for someone else', async () => {
    const { call } = makeKit();
    expect((await call('POST', '/v1/corrections', { token: 'Bearer worker', key: KEY, body: { ...newCorrection, staff_ref: SUP } })).status).toBe(403);
  });
  it('a worker cannot send apply', async () => {
    const { call } = makeKit();
    expect((await call('POST', '/v1/corrections', { token: 'Bearer worker', key: KEY, body: { ...newCorrection, apply: true } })).status).toBe(403);
  });
  it('a supervisor cannot apply a correction to self', async () => {
    const { call } = makeKit();
    const r = await call('POST', '/v1/corrections', { token: 'Bearer sup', key: KEY, body: { ...newCorrection, staff_ref: SUP, apply: true } });
    expect(r.body.error.code).toBe('self_action');
  });
  it('a supervisor gets 404 for staff whose places are outside the scope', async () => {
    const { call } = makeKit();
    expect((await call('POST', '/v1/corrections', { token: 'Bearer sup', key: KEY, body: { ...newCorrection, staff_ref: OPS } })).status).toBe(404);
  });
  it('a supervisor may apply for staff in scope', async () => {
    const { call, ports } = makeKit();
    const r = await call('POST', '/v1/corrections', { token: 'Bearer sup', key: KEY, body: { ...newCorrection, apply: true } });
    expect(r.status).toBe(201);
    expect(ports.corrections.create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ actor: SUP, request_id: KEY, via: 'api:E09' }), expect.objectContaining({ apply: true }));
  });
});

describe('E16 to E19', () => {
  it('E16: a branch outside scope is 404; a post is checked through its branch', async () => {
    const { call } = makeKit();
    expect((await call('GET', '/v1/exceptions', { token: 'Bearer sup', query: { branch_ref: BR2 } })).status).toBe(404);
    expect((await call('GET', '/v1/exceptions', { token: 'Bearer sup', query: { post_ref: POST2 } })).status).toBe(404);
    expect((await call('GET', '/v1/exceptions', { token: 'Bearer sup', query: { post_ref: POST } })).status).toBe(200);
  });
  it('E16: the queue gets the Principal built from the session and scope', async () => {
    const { call, ports } = makeKit();
    expect((await call('GET', '/v1/exceptions', { token: 'Bearer sup' })).status).toBe(200);
    expect(ports.exceptions.list).toHaveBeenCalledWith(expect.anything(), { actor_id: SUP, actor_role: 'supervisor', scope: { all: false, branch_refs: [BR], post_refs: [] } }, {});
  });
  it('E17: a queue refusal (out of scope) is passed on as 404', async () => {
    const { call } = makeKit();
    const r = await call('GET', `/v1/exceptions/${EXC}`, { token: 'Bearer sup' });
    expect(r.status).toBe(404);
    expect(r.body.error.code).toBe('not_found');
  });
  it('E18: the queue refusal self_action is passed on as 403', async () => {
    const { call, ports } = makeKit();
    ports.exceptions.resolve.mockResolvedValue({ ok: false, status: 403, code: 'self_action', message: 'you cannot decide your own item' });
    const r = await call('POST', `/v1/exceptions/${EXC}/resolve`, { token: 'Bearer sup', key: KEY, body: resolveBody });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('self_action');
  });
  it('E18: a valid body reaches the queue with the Idempotency-Key as request_id, on the dayledger connection', async () => {
    const { call, ports, txKinds } = makeKit();
    const r = await call('POST', `/v1/exceptions/${EXC}/resolve`, { token: 'Bearer sup', key: KEY, body: { action: 'approve_event', reason_text: 'saw him at the gate' } });
    expect(r.status).toBe(200);
    expect(ports.exceptions.resolve).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ actor_id: SUP }), EXC, { action: 'approve_event', reason_text: 'saw him at the gate' }, KEY);
    expect(txKinds).toEqual(['dayledger']);
  });
  it('E18: a bad body is 422 before the queue is called', async () => {
    const { call, ports } = makeKit();
    const r = await call('POST', `/v1/exceptions/${EXC}/resolve`, { token: 'Bearer sup', key: KEY, body: { action: 'dismiss' } });
    expect(r.body.error.code).toBe('reason_required');
    expect(ports.exceptions.resolve).not.toHaveBeenCalled();
  });
  it('E19: approving inside a closed day without the reopen permission is 403 and decides nothing', async () => {
    const { call, ports } = makeKit();
    ports.corrections.get.mockResolvedValue(cor({ inside_closed_day: true }));
    const r = await call('POST', `/v1/corrections/${COR}/decision`, { token: 'Bearer sup', key: KEY, body: { decision: 'approve', reason_text: 'ok' } });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('reopen_not_permitted');
    expect(ports.corrections.decide).not.toHaveBeenCalled();
  });
  it('E19: rejecting inside a closed day needs no reopen permission', async () => {
    const { call, ports } = makeKit();
    ports.corrections.get.mockResolvedValue(cor({ inside_closed_day: true }));
    expect((await call('POST', `/v1/corrections/${COR}/decision`, { token: 'Bearer sup', key: KEY, body: { decision: 'reject', reason_text: 'no' } })).status).toBe(200);
  });
  it('E19: a correction that is already decided is 409', async () => {
    const { call, ports } = makeKit();
    ports.corrections.get.mockResolvedValue(cor({ state: CORRECTION_STATE.approved }));
    expect((await call('POST', `/v1/corrections/${COR}/decision`, { token: 'Bearer sup', key: KEY, body: { decision: 'approve', reason_text: 'ok' } })).status).toBe(409);
  });
});

describe('E20 to E22 day close (by branch)', () => {
  const body = { date: '2026-11-12', branch_ref: BR };
  it('E21: a supervisor may not close a day', async () => {
    const { call } = makeKit();
    expect((await call('POST', '/v1/day-close', { token: 'Bearer sup', key: KEY, body })).status).toBe(403);
  });
  it('E21: uncarried open exceptions give 409 with the list, and nothing is stored', async () => {
    const { call, ports, queries } = makeKit();
    ports.dayClose.close.mockResolvedValue({ ok: false, code: 'exceptions_not_carried', open: [exc()] });
    const r = await call('POST', '/v1/day-close', { token: 'Bearer ops', key: KEY, body });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('exceptions_not_carried');
    expect(r.body.error.details.open).toHaveLength(1);
    expect(queries.some(q => q.startsWith('insert into api_idempotency'))).toBe(false);
  });
  it('E21: the refusal is returned, so the request commits what C07 raised, and the same key runs again', async () => {
    const { call, ports } = makeKit();
    ports.dayClose.close.mockResolvedValueOnce({ ok: false, code: 'exceptions_not_carried', open: [exc()] });
    expect((await call('POST', '/v1/day-close', { token: 'Bearer ops', key: KEY, body })).status).toBe(409);
    expect((await call('POST', '/v1/day-close', { token: 'Bearer ops', key: KEY, body })).status).toBe(200);
    expect(ports.dayClose.close).toHaveBeenCalledTimes(2);
  });
  it('E21: a good close returns the day_close and counts', async () => {
    const { call } = makeKit();
    const r = await call('POST', '/v1/day-close', { token: 'Bearer ops', key: KEY, body });
    expect(r.status).toBe(200);
    expect(r.body.day_close.state).toBe(DAY_CLOSE_STATE.closed);
  });
  it('E20: preview merges the query with the port result', async () => {
    const { call } = makeKit();
    const r = await call('GET', '/v1/day-close', { token: 'Bearer ops', query: { date: '2026-11-12', branch_ref: BR } });
    expect(r.body).toMatchObject({ date: '2026-11-12', branch_ref: BR, counts: { present: 1 } });
  });
  it('E22: without the reopen permission is 403', async () => {
    const { call, ports } = makeKit();
    ports.dayClose.get.mockResolvedValue({ day_close_id: DC, branch_ref: BR, state: DAY_CLOSE_STATE.closed });
    const r = await call('POST', `/v1/day-close/${DC}/reopen`, { token: 'Bearer ops', key: KEY, body: { reason_text: 'late punch' } });
    expect(r.body.error.code).toBe('reopen_not_permitted');
    expect(ports.canReopen).toHaveBeenCalledWith(expect.anything(), { staff_ref: OPS, role: 'ops_head', device_ref: null }); // C03 canReopen(tx, actor) behind it
  });
  it('E22: a day that is not closed is 409; a permitted reopen of a closed one is 200', async () => {
    const { call, ports } = makeKit({ canReopen: async () => true } as any);
    ports.dayClose.get.mockResolvedValueOnce({ day_close_id: DC, branch_ref: BR, state: DAY_CLOSE_STATE.open });
    expect((await call('POST', `/v1/day-close/${DC}/reopen`, { token: 'Bearer ops', key: KEY, body: { reason_text: 'x' } })).status).toBe(409);
    ports.dayClose.get.mockResolvedValueOnce({ day_close_id: DC, branch_ref: BR, state: DAY_CLOSE_STATE.closed });
    expect((await call('POST', `/v1/day-close/${DC}/reopen`, { token: 'Bearer ops', key: KEY2, body: { reason_text: 'x' } })).status).toBe(200);
  });
});

describe('E06, E07, E38, E39', () => {
  const batch = { device_ref: '00000000-0000-4000-8000-0000000000d1', device_sent_at: '2026-11-12T03:30:01Z', schema_version: 1, events: [], attestation_token: 't' };
  it('E06: a bad batch shape is 422; a good one passes the body and the token identity to processBatch', async () => {
    const { call, ports } = makeKit();
    expect((await call('POST', '/v1/sync', { token: 'Bearer worker', body: { events: 'x' } })).status).toBe(422);
    const r = await call('POST', '/v1/sync', { token: 'Bearer worker', body: batch });
    expect(r.status).toBe(200);
    expect(ports.sync).toHaveBeenCalledWith({ device_ref: batch.device_ref, staff_ref: W }, batch);
  });
  it('E06: start-break and end-break are events with direction 3 and 4 in the same batch (rule 10 item 3)', async () => {
    const { call, ports } = makeKit();
    const ev = (direction: number) => ({ event_id: '00000000-0000-4000-8000-0000000000e3', device_seq: 7, direction, occurred_at: '2026-11-12T03:29:40Z' });
    const b = { ...batch, events: [ev(3), ev(4)] };
    const r = await call('POST', '/v1/sync', { token: 'Bearer worker', body: b });
    expect(r.status).toBe(200);
    expect(ports.sync).toHaveBeenCalledWith({ device_ref: batch.device_ref, staff_ref: W }, b);
  });
  it('E07: needs a 64-hex X-Content-SHA256 and passes the bytes', async () => {
    const { call, ports } = makeKit();
    const id = '00000000-0000-4000-8000-0000000000aa';
    expect((await call('PUT', `/v1/media/${id}`, { token: 'Bearer worker', raw: Buffer.from('x'), headers: { 'x-content-sha256': 'zz' } })).status).toBe(422);
    const sha = 'a'.repeat(64);
    const r = await call('PUT', `/v1/media/${id}`, { token: 'Bearer worker', raw: Buffer.from('x'), headers: { 'x-content-sha256': sha } });
    expect(r.status).toBe(200);
    expect(ports.media.store).toHaveBeenCalledWith({ media_id: id, staff_ref: W, sha256: sha, bytes: Buffer.from('x') });
  });
  it('E38: a post outside scope is 404; in scope passes (post, schedule, work_date, as_of) to coverage and returns on_break', async () => {
    const { call, ports } = makeKit();
    const q = { post_ref: POST2, schedule_ref: SCH, work_date: '2026-11-12' };
    expect((await call('GET', '/v1/coverage', { token: 'Bearer sup', query: q })).status).toBe(404);
    const r = await call('GET', '/v1/coverage', { token: 'Bearer sup', query: { ...q, post_ref: POST } });
    expect(r.status).toBe(200);
    expect(ports.coverage).toHaveBeenCalledWith(expect.anything(), { post_ref: POST, schedule_ref: SCH, work_date: '2026-11-12', as_of: '2026-11-12T03:30:00Z' });
    expect(r.body).toMatchObject({ post_ref: POST, coverage: { status: 'short', on_break: 1 } });
  });
  it('E39: opens a stream scoped to the caller, pings on the heartbeat, and cleans up', async () => {
    vi.useFakeTimers();
    try {
      const { call, ports, feedOff } = makeKit();
      const r: any = await call('GET', '/v1/feed', { token: 'Bearer sup' });
      const out: string[] = [];
      const cleanup = r.stream((s: string) => out.push(s));
      expect(ports.feed.subscribe).toHaveBeenCalledWith({ all: false, branch_refs: [BR], post_refs: [] }, expect.any(Function));
      vi.advanceTimersByTime(15_000);
      expect(out).toEqual([': ping\n\n']);
      cleanup();
      vi.advanceTimersByTime(30_000);
      expect(out).toHaveLength(1);
      expect(feedOff).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });
});

describe('E28 roster (C08 assign and endAssignment)', () => {
  const body = { staff_ref: W, post_ref: POST, schedule_ref: SCH, role_ref: SCH, valid_from: '2026-11-16' };
  it('a field worker may not roster; a supervisor rosters at a post of the branch in scope, on the roster connection', async () => {
    const { call, ports, txKinds } = makeKit();
    expect((await call('POST', '/v1/assignments', { token: 'Bearer worker', key: KEY, body })).status).toBe(403);
    const r = await call('POST', '/v1/assignments', { token: 'Bearer sup', key: KEY, body });
    expect(r.status).toBe(201);
    expect(txKinds).toEqual(['roster']);
    expect(ports.roster.assign).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ actor: SUP, via: 'api:E28', request_id: KEY }),
      { ...body, valid_to: null, source: 1, replaces_assignment_ref: null, ends_assignment_ref: null, reason_text: null });
  });
  it('a post outside scope is 404, rostering yourself is 403, a bad body is 422', async () => {
    const { call } = makeKit();
    expect((await call('POST', '/v1/assignments', { token: 'Bearer sup', key: KEY, body: { ...body, post_ref: POST2 } })).status).toBe(404);
    expect((await call('POST', '/v1/assignments', { token: 'Bearer sup', key: KEY, body: { ...body, staff_ref: SUP } })).body.error.code).toBe('self_action');
    expect((await call('POST', '/v1/assignments', { token: 'Bearer sup', key: KEY2, body: { ...body, valid_from: '16 Nov' } })).status).toBe(422);
  });
  it('end needs a reason (K06) and passes it to C08', async () => {
    const { call, ports } = makeKit();
    const path = `/v1/assignments/${ASG}/cancel`;
    const no = await call('POST', path, { token: 'Bearer sup', key: KEY, body: { end_date: '2026-11-20' } });
    expect(no.body.error.code).toBe('reason_required');
    const r = await call('POST', path, { token: 'Bearer sup', key: KEY2, body: { end_date: '2026-11-20', reason_text: 'contract ended' } });
    expect(r.status).toBe(200);
    expect(ports.roster.end).toHaveBeenCalledWith(expect.anything(), expect.anything(), ASG, { end_date: '2026-11-20', reason_code: 14, reason_text: 'contract ended' });
    expect((await call('POST', `/v1/assignments/${COR}/cancel`, { token: 'Bearer sup', key: KEY, body: { end_date: '2026-11-20', reason_text: 'x' } })).status).toBe(404);
  });
});

// ---- pass 5: sessions, sign-in, phone, admin rows (C03), day-ledger reads (C07), K15 request_reason ----
const refusal = (status: number, code: string) => ({ status, body: { error: { code, message: code, details: {} } } });
const U9 = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('C03 routes with no session (E01, E31, E50, E51)', () => {
  it('E31 needs no token, runs on an identity transaction, and a refused sign-in is returned, so it commits', async () => {
    const { call, x, txKinds, commits, queries } = makeKit();
    x.identity.signIn.mockResolvedValue(refusal(401, 'bad_credentials'));
    const r = await call('POST', '/v1/auth/web/sign-in', { key: KEY, body: { login_email: 'a@example.test', password: 'pw' } });
    expect(r.status).toBe(401);
    expect(r.body.error.code).toBe('bad_credentials');
    expect(txKinds).toEqual(['identity']);
    expect(commits).toEqual(['identity']);                          // the failure count C03 wrote is kept
    expect(queries.some(q => q.includes('api_idempotency'))).toBe(false); // no key row, even with an Idempotency-Key header
  });
  it('E50 set password: a refusal is thrown, so the transaction rolls back', async () => {
    const { call, x, commits } = makeKit();
    x.identity.setPassword.mockResolvedValue(refusal(409, 'link_invalid'));
    const r = await call('POST', '/v1/auth/web/set-password', { body: { link_token: 'x', password: 'a long enough password' } });
    expect(r.status).toBe(409);
    expect(commits).toEqual([]);
  });
  it('E01 checks the body before C03: a bad device id is 422 and C03 is not called', async () => {
    const { call, x } = makeKit();
    const body = { activation_code: 'c', phone: '+919800000001', pin_verifier: 'v'.repeat(32), attestation_token: null,
      device: { device_id: 'not-a-uuid', platform: 1, app_version: '1.0.0', model: null, language: null } };
    const r = await call('POST', '/v1/activate', { body });
    expect(r.status).toBe(422);
    expect(r.body.error.details).toEqual({ field: 'device.device_id' });
    expect(x.identity.activate).not.toHaveBeenCalled();
    expect((await call('POST', '/v1/activate', { body: { ...body, device: { ...body.device, device_id: DEV } } })).status).toBe(200);
  });
  it('E51 PIN unlock: a refusal commits (failure count); no token needed', async () => {
    const { call, x, commits } = makeKit();
    x.identity.unlock.mockResolvedValue(refusal(423, 'locked'));
    const r = await call('POST', '/v1/auth/phone/unlock', { body: { device_ref: DEV, device_key: 'k', pin_verifier: 'v'.repeat(32) } });
    expect(r.status).toBe(423);
    expect(commits).toEqual(['identity']);
  });
});

describe('session routes: sign-out, phone reset, admin rows', () => {
  it('E52 sign-out needs a session and hands C03 the bearer header', async () => {
    const { call, x } = makeKit();
    expect((await call('POST', '/v1/auth/sign-out')).status).toBe(401);
    expect((await call('POST', '/v1/auth/sign-out', { token: 'Bearer worker' })).status).toBe(200);
    expect(x.identity.signOut.mock.calls[0][1]).toBe('Bearer worker');
  });
  it('E53 stores its answer with link_token null; the first answer has the token, a replay answers null', async () => {
    const { call, x, store } = makeKit();
    x.identity.createAdmin.mockResolvedValue({ status: 201, body: { ok: true, admin_id: U9(5), link_token: 'one-time-secret', expires_at: '2026-11-13T03:30:00Z' } });
    const body = { staff_ref: SUP, login_email: 's@example.test', display_name: 'S', role_ref: U9(6), scope: { all: false, branch_refs: [BR] } };
    const a = await call('POST', '/v1/admins', { token: 'Bearer ops', key: KEY, body });
    const b = await call('POST', '/v1/admins', { token: 'Bearer ops', key: KEY, body });
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(a.body.link_token).toBe('one-time-secret');
    expect(b.body.link_token).toBeNull();
    expect(JSON.stringify([...store.values()])).not.toContain('one-time-secret');
    expect(x.identity.createAdmin).toHaveBeenCalledTimes(1);
    expect(x.identity.createAdmin.mock.calls[0][3]).toEqual({ ...body, scope: { all: false, region_refs: [], branch_refs: [BR], post_refs: [] } });
  });
  it('admin and phone-reset routes: a supervisor is 403 before C03; no key is 400; a bad id is 404; no reason is 422', async () => {
    const { call, x } = makeKit();
    expect((await call('POST', `/v1/credentials/${W}/reset-pin`, { token: 'Bearer sup', key: KEY, body: { reason_text: 'x' } })).status).toBe(403);
    expect((await call('POST', `/v1/credentials/${W}/reset-pin`, { token: 'Bearer ops', body: { reason_text: 'x' } })).status).toBe(400);
    expect((await call('POST', '/v1/credentials/nope/reset-pin', { token: 'Bearer ops', key: KEY, body: { reason_text: 'x' } })).status).toBe(404);
    const r = await call('POST', `/v1/devices/${DEV}/reset`, { token: 'Bearer ops', key: KEY2, body: { reason_text: ' ' } });
    expect([r.status, r.body.error.code]).toEqual([422, 'reason_required']);
    expect(x.identity.pinReset).not.toHaveBeenCalled();
    expect(x.identity.deviceReset).not.toHaveBeenCalled();
  });
  it('a C03 refusal on an admin route rolls back and stores no key row', async () => {
    const { call, x, commits, store } = makeKit();
    x.identity.endAdmin.mockResolvedValue(refusal(409, 'last_owner'));
    const r = await call('POST', `/v1/admins/${U9(5)}/end`, { token: 'Bearer ops', key: KEY, body: { reason_text: 'leaving' } });
    expect([r.status, r.body.error.code]).toEqual([409, 'last_owner']);
    expect(commits).toEqual([]);
    expect(store.size).toBe(0);
  });
});

describe('E47 to E49: C07 reads', () => {
  it('E47 correction reasons: a worker reads only a branch of their own places; a supervisor only their scope', async () => {
    const { call, x } = makeKit();
    expect((await call('GET', '/v1/correction-reasons', { token: 'Bearer worker', query: { branch_ref: BR } })).status).toBe(200);
    expect((await call('GET', '/v1/correction-reasons', { token: 'Bearer worker', query: { branch_ref: BR2 } })).status).toBe(404);
    expect((await call('GET', '/v1/correction-reasons', { token: 'Bearer sup', query: { branch_ref: BR2 } })).status).toBe(404);
    expect(x.dayLedger.correctionReasons).toHaveBeenCalledTimes(1);
    expect(x.dayLedger.correctionReasons.mock.calls[0][1]).toEqual({ branch_ref: BR, at: '2026-11-12T03:30:00Z' });
  });
  it('E48 sync conflicts: ops head and owner, in scope', async () => {
    const { call } = makeKit();
    expect((await call('GET', '/v1/sync-conflicts', { token: 'Bearer sup', query: { branch_ref: BR, date: '2026-11-12' } })).status).toBe(403);
    expect((await call('GET', '/v1/sync-conflicts', { token: 'Bearer ops', query: { branch_ref: BR, date: '2026-11-12' } })).body)
      .toEqual({ branch_ref: BR, date: '2026-11-12', conflicts: [] });
  });
  it('E49 day marks: a worker reads only self; the range is checked before C07', async () => {
    const { call, x } = makeKit();
    const q = (o: Record<string, string>) => ({ staff_ref: W, branch_ref: BR, from: '2026-11-01', to: '2026-11-30', ...o });
    expect((await call('GET', '/v1/day-marks', { token: 'Bearer worker', query: q({}) })).status).toBe(200);
    expect((await call('GET', '/v1/day-marks', { token: 'Bearer worker', query: q({ staff_ref: SUP }) })).status).toBe(404);
    expect((await call('GET', '/v1/day-marks', { token: 'Bearer sup', query: q({}) })).status).toBe(200);         // W is in SUP's branch
    expect((await call('GET', '/v1/day-marks', { token: 'Bearer sup', query: q({ staff_ref: OPS }) })).status).toBe(404); // OPS sits in BR2
    const long = await call('GET', '/v1/day-marks', { token: 'Bearer worker', query: q({ to: '2027-01-02' }) });
    expect([long.status, long.body.error.code]).toEqual([422, 'range_too_long']);
    expect((await call('GET', '/v1/day-marks', { token: 'Bearer worker', query: q({ to: '2026-10-31' }) })).status).toBe(422);
    expect(x.dayLedger.dayMarksFor).toHaveBeenCalledTimes(2);
  });
});

describe('E18 request_reason (K15)', () => {
  it('a CORRECTION_REASON code reaches the queue; any other number is 422', async () => {
    const { call, ports } = makeKit();
    const body = { action: 'apply_correction', reason_text: 'was at the gate', request_reason: 2, correction: { kind: 2, proposed_value: { effective_at: '2026-11-12T13:02:00Z' } } };
    expect((await call('POST', `/v1/exceptions/${EXC}/resolve`, { token: 'Bearer sup', key: KEY, body })).status).toBe(200);
    expect(ports.exceptions.resolve.mock.calls[0][3]).toMatchObject({ request_reason: 2 });
    const bad = await call('POST', `/v1/exceptions/${EXC}/resolve`, { token: 'Bearer sup', key: KEY2, body: { ...body, request_reason: 99 } });
    expect([bad.status, bad.body.error.details]).toEqual([422, { field: 'request_reason' }]);
  });
  it('a pick other than `other` may come with no typed text; `other` or no pick still needs it', async () => {
    const { call, ports } = makeKit();
    const body = { action: 'apply_correction', reason_text: ' ', correction: { kind: 2, proposed_value: { effective_at: '2026-11-12T13:02:00Z' } } };
    expect((await call('POST', `/v1/exceptions/${EXC}/resolve`, { token: 'Bearer sup', key: KEY, body: { ...body, request_reason: 2 } })).status).toBe(200);
    expect(ports.exceptions.resolve.mock.calls[0][3]).toMatchObject({ reason_text: '', request_reason: 2 });
    const other = await call('POST', `/v1/exceptions/${EXC}/resolve`, { token: 'Bearer sup', key: KEY2, body: { ...body, request_reason: 7 } });
    expect([other.status, other.body.error.code]).toEqual([422, 'reason_required']);
  });
});
