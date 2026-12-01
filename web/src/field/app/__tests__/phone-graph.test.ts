// The whole phone graph, built by composePhone exactly as App.tsx builds it. Only the native Expo modules and the server are fakes.
// Real code under test: C16 compose, providers and http; C10 capture, sync, status, today, native/device.ts and native/sqliteOutbox.ts;
// C02 outbox.ts (SQLite through node:sqlite) and outboxRules.ts; C06 recordPunch; C11 exceptionQueueModel.
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/field/platform/secureStore', async () => (await import('./nativeFakes')).secureStoreFake);
vi.mock('@/field/platform/sqlite', async () => (await import('./nativeFakes')).sqliteFake);
vi.mock('@/field/platform/kvStore', async () => ({ default: (await import('./nativeFakes')).kvFake }));
vi.mock('@/field/platform/crypto', async () => (await import('./nativeFakes')).cryptoFake);
vi.mock('@/field/platform/media', async () => { const f = await import('./nativeFakes'); return { ...f.imagePickerFake, File: f.FileFake }; });
vi.mock('@/field/platform/location', async () => (await import('./nativeFakes')).locationFake);
vi.mock('@/field/platform/taskManager', async () => (await import('./nativeFakes')).taskManagerFake);
vi.mock('@/field/platform/device', async () => (await import('./nativeFakes')).deviceFake);
vi.mock('@/field/platform/netinfo', async () => ({ default: (await import('./nativeFakes')).netInfoFake }));

import { AUDIT_REASON, CONSENT_DECISION, CONSENT_PURPOSE, CORRECTION_KIND, DIRECTION, INTEGRITY } from '@backend/shared/state-codes';
import { composePhone, type Phone } from '../compose';
import { tabsFor } from '../model';
import { KEY, pinVerifier } from '../providers';
import { say } from '../messages';
import { INVITE, INVITE_SUP, IDS, fakeServer, world } from './nativeFakes';

const server = fakeServer();
let clock = new Date('2026-11-11T03:29:00Z');
let phone: Phone;
let pinEntry: string | null = '135790';                 // what the fake PIN prompt types (test input only)
const BASE = 'https://api.fieldops.test';
const CFG = { pinLength: 6, appVersion: '0.1.0' };         // test input only; production reads EXPO_PUBLIC_PIN_LENGTH               // test input only; production reads EXPO_PUBLIC_API_BASE_URL

async function view() { return (await phone.todayState())!; }
/** FA-04 "Save my choices": face, location, documents, each granted. Checks the fix is withheld until location is granted. */
async function grantAll() {
  const face = await phone.loadNotice(CONSENT_PURPOSE.face_match, 'en');
  expect(face.ok).toBe(true);
  expect((await phone.saveConsent(CONSENT_PURPOSE.face_match, face.ok ? face.notice.notice_id : null, CONSENT_DECISION.granted)).ok).toBe(true);
  expect(phone.route()).toBe('consent');                              // location still undecided
  expect(await phone.ports.geo.getFix()).toBeNull();                   // nothing is collected until Agree (FA-04)
  for (const p of [CONSENT_PURPOSE.location_at_punch, CONSENT_PURPOSE.location_trail, CONSENT_PURPOSE.document_storage]) {
    expect((await phone.saveConsent(p, IDS.notice, CONSENT_DECISION.granted)).ok).toBe(true);
  }
  expect(await phone.ports.geo.getFix()).not.toBeNull();
}

describe('phone composition root: activate, set PIN, today, punch offline, sync, break', () => {
  it('refuses to start without the deploy inputs', async () => {
    await expect(composePhone({ ...CFG, baseUrl: '', timeoutMs: 1000, fetch: server.fetch, now: () => clock })).rejects.toThrow(/EXPO_PUBLIC_API_BASE_URL/);
    await expect(composePhone({ ...CFG, baseUrl: BASE, timeoutMs: 0, fetch: server.fetch, now: () => clock })).rejects.toThrow(/TIMEOUT/);
  });

  it('builds the graph and starts at activation', async () => {
    phone = await composePhone({ ...CFG, baseUrl: BASE, timeoutMs: 1000, fetch: server.fetch, now: () => clock });
    phone.setPinPrompt(async () => pinEntry);
    expect(phone.route()).toBe('activate');
    expect(phone.device).toMatchObject({ platform: 1, rooted: false, emulator: false });
    expect(await phone.ports.integrity.read()).toBe(INTEGRITY.unknown);   // never trusted without the D3 vendor
  });

  it('activate: weak PINs and a wrong code are refused; the right ones store the session and a local PIN hash, never the PIN', async () => {
    expect(await phone.activate(INVITE.phone, INVITE.code, '123456', '123456')).toEqual({ ok: false, problems: ['straight_run'] });
    expect(await phone.activate(INVITE.phone, INVITE.code, '000000', '000000')).toEqual({ ok: false, problems: ['same_digit'] });
    expect(await phone.activate(INVITE.phone, INVITE.code, '13579', '13579')).toEqual({ ok: false, problems: ['length'] });
    expect(await phone.activate(INVITE.phone, INVITE.code, '135790', '135791')).toEqual({ ok: false, problems: ['mismatch'] });
    expect(server.log.filter(l => l.path === '/v1/activate')).toHaveLength(0);          // nothing weak reaches the server
    expect(await phone.activate(INVITE.phone, 'wrong', '135790', '135790')).toEqual({ ok: false, code: 'link_invalid' });
    expect(say('link_invalid')).toMatch(/did not match.*with \+91/);
    server.ctl.taken = 1;                                                               // E01 device_taken: the phone mints a new device id and tries once more
    const a = await phone.activate(INVITE.phone, INVITE.code, '135790', '135790');
    expect(a).toMatchObject({ ok: true, staff: { display_name: 'Staff member A', role: 'field_worker' } });
    const sends = server.log.filter(l => l.path === '/v1/activate').map(l => l.body as Record<string, any>);
    const sent = sends.at(-1)!;
    expect(sends.at(-2)!.device.device_id).not.toBe(sent.device.device_id);
    expect(Object.keys(sent).sort()).toEqual(['activation_code', 'attestation_token', 'device', 'phone', 'pin_verifier']);
    expect(sent.pin_verifier).toBe(await pinVerifier(sent.device.device_id, '135790'));
    expect(sent.pin_verifier).not.toContain('135790');
    expect(sent.device).toMatchObject({ platform: 1, app_version: '0.1.0' });
    expect(sent.attestation_token).toBeNull();
    const s = JSON.parse(world.secure.get(KEY.session)!);
    expect(Object.keys(s).sort()).toEqual(['actor_role', 'device_key', 'device_ref', 'expires_at', 'session_token', 'staff_ref']);
    expect(s.device_ref).toBe(sent.device.device_id);
    expect([...world.kv.values()].join('')).not.toContain(s.session_token);
    const rec = JSON.parse(world.secure.get(KEY.pin)!);
    expect(Object.keys(rec).sort()).toEqual(['hash', 'salt']);
    expect([...world.secure.values()].join('')).not.toContain('135790');
    expect(phone.settings.wire()).toMatchObject({ pin_length: 6, pin_max_failures: 3 });
    expect(phone.route()).toBe('consent');
  });

  it('consent: E02 notice, E03 per purpose; no location fix before Agree; then the field tabs', async () => {
    await grantAll();
    expect(server.log.find(l => l.path === '/v1/consent')!.headers['Idempotency-Key']).toMatch(/^[0-9a-f-]{36}$/);
    expect(phone.route()).toBe('field_tabs');
    expect(tabsFor('field_worker').map(t => t.label)).toEqual(['Today', 'Tasks', 'Leave', 'Hours']);
  });

  it('load today: off duty, check in offered, shift bound from E05', async () => {
    const t = await phone.loadToday();
    expect(t!.cached).toBe(false);
    expect(t!.screen).toMatchObject({ mode: 'off', primary: DIRECTION.in, secondary: null, shift: { post: 'Post 1', branch: 'Branch North', radius_m: 300 } });
    expect(t!.screen.readiness).toEqual({ face: 'granted', network: 'online' });
  });

  it('punch offline: the check-in waits in the SQLite outbox with its selfie, nothing reaches the server', async () => {
    world.setOnline(false);
    clock = new Date('2026-11-11T03:31:00Z');
    expect((await phone.loadToday())!.cached).toBe(true);           // offline: Today opens from the cache
    const before = server.log.length;
    const out = await phone.punch(DIRECTION.in);
    expect(out).toMatchObject({ ok: true, device_seq: 1 });
    expect(server.log.length).toBe(before);
    const rows = await phone.ports.outbox.list();
    expect(rows.map(r => [r.status, r.payload.direction, r.payload.offline, r.payload.method])).toEqual([['pending', 1, true, 2]]);
    expect(rows[0]!.payload).toMatchObject({ post_ref: IDS.post, schedule_ref: IDS.schedule, assignment_ref: IDS.assignment, geo: { lat_e6: 12971600, lng_e6: 77594600, accuracy_m: 8 } });
    expect(await phone.ports.outbox.listMedia()).toHaveLength(1);
    const t = await view();
    expect(t.screen).toMatchObject({ mode: 'on_duty', primary: DIRECTION.out, secondary: DIRECTION.break_start, sync: { headline: 'waiting_to_send', waiting: 2 } });
  });

  it('come online: the reconnect runs C10 runSync, the selfie uploads, the row is acked and Today reloads', async () => {
    world.setOnline(true);
    await phone.idle();
    expect(server.events.map(e => [e.device_seq, e.direction, e.offline])).toEqual([[1, 1, true]]);
    expect(server.media.size).toBe(1);
    expect(world.files.size).toBe(0);                                  // the selfie file is deleted once the server holds it
    expect(await phone.ports.outbox.listMedia()).toHaveLength(0);
    const rows = await phone.ports.outbox.list();
    expect(rows.map(r => [r.status, r.last_result?.state])).toEqual([['acked', 2004]]);   // the answer at send time was 2002 (received, waiting on media); the sync then read the server's state (E08), which cleared it, so Today does not stay "waiting"
    const t = (await phone.loadToday())!;
    expect(t.screen).toMatchObject({ mode: 'on_duty', primary: DIRECTION.out, secondary: DIRECTION.break_start });
    expect(t.today.open_interval).not.toBeNull();
  });

  it('start and end a break: no selfie, fallback 4, sent at once, Today follows', async () => {
    clock = new Date('2026-11-11T07:00:00Z');
    expect(await phone.punch(DIRECTION.break_start)).toMatchObject({ ok: true, device_seq: 2 });
    await phone.idle();
    let t = await view();
    expect(t.screen).toMatchObject({ mode: 'on_break', primary: DIRECTION.break_end, secondary: null, break_started_at: '2026-11-11T07:00:00.000Z' });
    clock = new Date('2026-11-11T07:30:00Z');
    expect(await phone.punch(DIRECTION.break_end)).toMatchObject({ ok: true, device_seq: 3 });
    await phone.idle();
    t = await view();
    expect(t.screen).toMatchObject({ mode: 'on_duty', primary: DIRECTION.out, secondary: DIRECTION.break_start, break_started_at: null });
    const brk = server.events.filter(e => e.direction === DIRECTION.break_start || e.direction === DIRECTION.break_end);
    expect(brk.map(e => [e.direction, e.fallback_reason, e.selfie_media_ref, e.method])).toEqual([[3, 4, null, 1], [4, 4, null, 1]]);
    expect(world.shots).toBe(1);                                       // only the check-in opened the camera
  });

  it('a failed send is tried again after the sync_backoff delay C10 hands back', async () => {
    server.ctl.failSync = 1;
    clock = new Date('2026-11-11T08:00:00Z');
    expect(await phone.punch(DIRECTION.break_start)).toMatchObject({ ok: true, device_seq: 4 });
    await phone.idle();
    expect(server.events.some(e => e.device_seq === 4)).toBe(false);   // first try answered 503
    await new Promise(r => setTimeout(r, 60));                         // sync_backoff [20, 40] ms (test input)
    await phone.idle();
    expect(server.events.some(e => e.device_seq === 4)).toBe(true);
    expect(await phone.punch(DIRECTION.break_end)).toMatchObject({ ok: true, device_seq: 5 });
    await phone.idle();
    expect((await view()).screen.mode).toBe('on_duty');
  });

  it('an expired session asks for the PIN, checks it on the phone, then renews through E51; two calls share one renewal', async () => {
    let asked = 0; phone.setPinPrompt(async () => { asked++; return pinEntry; });
    server.expireAccess();
    const t = await phone.loadToday();
    expect(t!.cached).toBe(false);
    const unlock = server.log.filter(l => l.path === '/v1/auth/phone/unlock');
    expect(unlock).toHaveLength(1);
    const s = phone.session.get()!;
    expect(unlock[0]!.body).toEqual({ device_ref: s.device_ref, device_key: s.device_key, pin_verifier: await pinVerifier(s.device_ref, '135790') });
    server.expireAccess();
    const [a, b] = await Promise.all([phone.http.get('/v1/me/today'), phone.http.get('/v1/me/today')]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(server.log.filter(l => l.path === '/v1/auth/phone/unlock')).toHaveLength(2);   // one more, not two
    expect(asked).toBe(2);
  });

  it('a wrong PIN at renewal is refused on the phone and never reaches E51; cancel keeps the session', async () => {
    const before = server.log.filter(l => l.path === '/v1/auth/phone/unlock').length;
    server.expireAccess();
    pinEntry = '999999';
    expect((await phone.http.get('/v1/me/today')).status).toBe(401);
    pinEntry = null;
    expect((await phone.http.get('/v1/me/today')).status).toBe(401);
    expect(server.log.filter(l => l.path === '/v1/auth/phone/unlock')).toHaveLength(before);
    expect(phone.session.get()).not.toBeNull();
    expect(world.secure.get(KEY.pinLock)).toBe('1');      // the wrong entry counted once toward the lockout
    pinEntry = '135790';
    expect((await phone.http.get('/v1/me/today')).status).toBe(200);
    expect(world.secure.get(KEY.pinLock)).toBe('0');      // a right entry clears it
  });

  it('offline: the PIN is checked on the phone with no network, and GPS plus PIN punches when face consent is declined', async () => {
    world.setOnline(false);
    expect(await phone.pins.check('000111', 3)).toBe('wrong');
    expect(await phone.pins.check('135790', 3)).toBe('ok');
    phone.consent.record(CONSENT_PURPOSE.face_match, CONSENT_DECISION.declined);
    const before = server.log.length;
    clock = new Date('2026-11-11T08:30:00Z');
    expect(await phone.punch(DIRECTION.break_start)).toMatchObject({ ok: true });
    expect(server.log.length).toBe(before);
    const last = (await phone.ports.outbox.list()).at(-1)!;
    expect(last.payload).toMatchObject({ method: 1, selfie_media_ref: null });
    expect(last.payload.geo).not.toBeNull();
    expect(await phone.punch(DIRECTION.break_end)).toMatchObject({ ok: true });
    phone.consent.record(CONSENT_PURPOSE.face_match, CONSENT_DECISION.granted);
    world.setOnline(true);
    await phone.idle();
  });

  it('raise a correction (FA-03, E09): the worker asks, apply is false, an Idempotency-Key is sent', async () => {
    const r = await phone.requestCorrection({ kind: CORRECTION_KIND.add_missed_out, target_event_ref: null, proposed_value: { effective_at: '2026-11-10T12:30:00.000Z' }, reason_code: AUDIT_REASON.other, reason_text: 'forgot to check out' });
    expect(r.ok).toBe(true);
    const sent = server.log.filter(l => l.path === '/v1/corrections').at(-1)!;
    expect(sent.body).toMatchObject({ staff_ref: IDS.staff, apply: false, kind: CORRECTION_KIND.add_missed_out });
    expect(sent.headers['Idempotency-Key']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('wrong PINs count for the server and lock the PIN at pin_max_failures; a sync does not unlock it', async () => {
    pinEntry = '999999';
    expect(await phone.punch(DIRECTION.out)).toEqual({ ok: false, reason: 'pin_wrong' });
    expect(await phone.ports.device.pinFailures()).toBe(1);
    await phone.punch(DIRECTION.out);
    await phone.punch(DIRECTION.out);                                   // third wrong try: pin_max_failures is 3 (test input)
    expect((await view()).screen).toMatchObject({ pin_locked: true, primary: null, secondary: null });
    expect(await phone.ports.device.pinFailures()).toBe(3);
    await phone.ports.device.consumePinFailures(3);                    // what a good sync does with the sent count
    expect((await view()).screen.pin_locked).toBe(true);
    pinEntry = '135790';
    expect(await phone.punch(DIRECTION.out)).toEqual({ ok: false, code: 'pin_locked' });
    expect(await phone.signOut()).toEqual({ ok: true });              // nothing unsent, so sign out is allowed
    expect(phone.route()).toBe('activate');
  });

  it('a new activation clears the last worker: a supervisor activates with a PIN, consents, and gets the supervisor tabs', async () => {
    const a = await phone.activate(INVITE_SUP.phone, INVITE_SUP.code, '246813', '246813');
    expect(a).toMatchObject({ ok: true, staff: { role: 'supervisor' } });
    expect(server.log.filter(l => l.path === '/v1/activate').every(l => !('Idempotency-Key' in l.headers))).toBe(true);
    expect(world.secure.get(KEY.pinLock)).toBe('0');                    // the old PIN and its lock are gone
    expect(await phone.ports.device.pinFailures()).toBe(0);
    expect(phone.route()).toBe('consent');                              // the old worker's consent is gone
    await grantAll();
    expect(phone.route()).toBe('supervisor_tabs');
    expect(await phone.todayState()).toBeNull();                        // the old worker's cached shift is gone
  });

  it('a supervisor phone never asks E05 (409 no_role_in_force by design) and cannot punch', async () => {
    const before = server.log.filter(l => l.path === '/v1/me/today').length;
    expect(await phone.loadToday()).toBeNull();
    expect(server.log.filter(l => l.path === '/v1/me/today').length).toBe(before);
    expect(await phone.punch(DIRECTION.in)).toEqual({ ok: false, code: 'today_not_loaded' });
  });

  it('ADM-01 face (E12 after loop 4): 202 awaiting_reviewer is a success; retake, an active reference and an odd answer are named', async () => {
    const staff = '3f0e0000-0000-4000-8000-000000000002';
    expect(await phone.enrolFace(staff)).toEqual({ ok: true, json: { status: 'awaiting_reviewer' } });
    server.ctl.face = 'enrolled'; expect(await phone.enrolFace(staff)).toEqual({ ok: true, json: { status: 'enrolled' } });
    server.ctl.face = 'retake'; expect(await phone.enrolFace(staff)).toEqual({ ok: false, code: 'face_retake' });
    server.ctl.face = 'exists'; expect(await phone.enrolFace(staff)).toEqual({ ok: false, code: 'face_reference_exists' });
    server.ctl.face = 'awaiting';
    expect(server.log.filter(l => l.path === `/v1/staff/${staff}/face-template`)).toHaveLength(4);
  });

  it('ADM-01 enrol (D-KYC): the typed PAN and bank numbers go to E118 as a JSON PUT with an Idempotency-Key; the notices come in the chosen language', async () => {
    const body = { pan_number: 'ABCDE1234F', pan_name: 'Asha Rao', bank_account_number: '123456789012', ifsc: 'SBIN0001234', bank_holder_name: 'Asha Rao' };
    expect(await phone.putIdentifiers('3f0e0000-0000-4000-8000-000000000001', body)).toEqual({ ok: true });
    const put = server.log.filter(l => l.method === 'PUT' && l.path.endsWith('/identifiers')).at(-1)!;
    expect(put.path).toBe('/v1/enrolments/3f0e0000-0000-4000-8000-000000000001/identifiers');
    expect(put.body).toEqual(body); expect(put.headers['Idempotency-Key']).toMatch(/^[0-9a-f-]{36}$/);
    server.ctl.noTranslation.add('or');
    const or = await phone.loadNoticesFor('or');
    expect(or.ok && or.data.any_fallback && or.data.items.every(i => i.fallback && i.served_language === 'en')).toBe(true);   // a missing translation is the English text, flagged
    const hi = await phone.loadNoticesFor('hi');
    expect(hi.ok && hi.data.items.map(i => i.purpose)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(server.log.filter(l => l.path === '/v1/consent/notices/for-language').map(l => l.method)).toEqual(['GET', 'GET']);
  });

  it('exception queue (SUP-02): E16 list, then E18 resolve through C11 with a reason and one Idempotency-Key', async () => {
    const l = await phone.listExceptions();
    expect(l.ok && l.list.items.map(i => i.exception_id)).toEqual([IDS.exception]);
    const item = l.ok ? l.list.items[0]! : null;
    expect(await phone.resolveException(item!, 'dismiss', '   ')).toEqual({ ok: false, code: 'not_allowed_or_no_reason' });
    const r = await phone.resolveException(item!, 'dismiss', 'raised in error');
    expect(r.ok).toBe(true);
    const sent = server.log.filter(l => l.path === `/v1/exceptions/${IDS.exception}/resolve`);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toEqual({ action: 'dismiss', reason_text: 'raised in error' });
    const after = await phone.listExceptions();
    expect(after.ok && after.list.items).toEqual([]);
  });

  it('a server lock (E51 locked) locks the phone PIN too', async () => {
    server.expireAccess(); server.lockServer();
    pinEntry = '246813';
    expect((await phone.http.get('/v1/exceptions')).status).toBe(401);
    expect(phone.pins.locked(3)).toBe(true);
    phone.stop();
  });
});
