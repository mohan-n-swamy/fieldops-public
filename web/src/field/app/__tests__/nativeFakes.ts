// Test only. In-memory stand-ins for the native Expo modules and a small fake of the C09 server, so the graph test runs the
// real C02, C10, C11 and C16 code with no phone. Each stand-in keeps the call shape the real module has.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
type DbSync = InstanceType<typeof DatabaseSync>;
import {
  ATTENDANCE_EVENT_STATE as ES, ASSIGNMENT_STATE, CONSENT_RECORD_STATE, CORRECTION_STATE, DIRECTION, EXCEPTION_ITEM_STATE, EXCEPTION_KIND, MEDIA_ITEM_STATE, STAFF_STATE,
} from '@backend/shared/state-codes';
import type { DeviceEventPayload } from '@backend/shared/attendance-event';
import type { ExceptionItem, TodayResponse } from '@backend/shared/wire';

export const world = {
  secure: new Map<string, string>(),
  kv: new Map<string, string>(),
  files: new Map<string, Uint8Array>(),
  dbs: new Map<string, DbSync>(),
  online: true,
  netListeners: [] as Array<(s: { isConnected: boolean; isInternetReachable: boolean }) => void>,
  fix: { latitude: 12.9716, longitude: 77.5946, accuracy: 8 },   // test input only
  shots: 0,
  // expo-location background updates and expo-task-manager: the test plays the OS and calls the registered task body with a batch of fixes
  bg: { started: false, perm: true, fg: true, gps: true, startCount: 0, stopCount: 0, options: null as null | Record<string, any>, task: null as null | ((b: unknown) => Promise<void> | void) },
  async deliver(fixes: Array<{ at: string; lat?: number; lng?: number; mocked?: boolean }>) {
    await this.bg.task?.({ data: { locations: fixes.map(f => ({ coords: { latitude: f.lat ?? 12.9716, longitude: f.lng ?? 77.5946, accuracy: 5 }, timestamp: Date.parse(f.at), mocked: f.mocked === true })) }, error: null });
  },
  setOnline(on: boolean) { this.online = on; for (const f of this.netListeners) f({ isConnected: on, isInternetReachable: on }); },
};

// ---- expo-secure-store ----
export const secureStoreFake = {
  getItem: (k: string) => world.secure.get(k) ?? null,
  setItem: (k: string, v: string) => { world.secure.set(k, v); },
  getItemAsync: async (k: string) => world.secure.get(k) ?? null,
  deleteItemAsync: async (k: string) => { world.secure.delete(k); },
};

// ---- expo-sqlite over node:sqlite. One database per name: C02 outbox.ts and C10 sqliteOutbox.ts open the same file. ----
type P = Array<string | number | null>;
export const sqliteFake = {
  openDatabaseSync(name: string) {
    let db = world.dbs.get(name);
    if (!db) { db = new DatabaseSync(':memory:'); world.dbs.set(name, db); }
    const d = db;
    return {
      execSync: (sql: string) => { d.exec(sql); },
      runSync: (sql: string, params: P = []) => d.prepare(sql).run(...params),
      getAllSync: (sql: string, params: P = []) => d.prepare(sql).all(...params),
      getFirstSync: (sql: string, params: P = []) => d.prepare(sql).get(...params) ?? null,
    };
  },
};
export const kvFake = {
  getItemSync: (k: string) => world.kv.get(k) ?? null,
  setItemSync: (k: string, v: string) => { world.kv.set(k, v); },
  removeItemSync: (k: string) => world.kv.delete(k),
};

// ---- expo-crypto ----
export const cryptoFake = {
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  digestStringAsync: async (_a: string, s: string) => createHash('sha256').update(s).digest('hex'),
  digest: async (_a: string, b: ArrayBuffer) => { const h = createHash('sha256').update(new Uint8Array(b)).digest(); return h.buffer.slice(h.byteOffset, h.byteOffset + h.byteLength); },
  getRandomBytes: (n: number) => new Uint8Array(randomBytes(n)),
  randomUUID: () => randomUUID(),
  uuidv7: () => randomUUID(),
};

// ---- expo-file-system (File class), expo-image-picker (system camera), expo-location (one foreground fix) ----
export class FileFake {
  constructor(private path: string) {}
  get exists() { return world.files.has(this.path); }
  async arrayBuffer() { const b = world.files.get(this.path)!; return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); }
  delete() { world.files.delete(this.path); }
}
export const imagePickerFake = {
  CameraType: { front: 'front' },
  requestCameraPermissionsAsync: async () => ({ granted: true }),
  launchCameraAsync: async () => {
    const uri = `file:///cache/selfie-${++world.shots}.jpg`;
    world.files.set(uri, new Uint8Array(randomBytes(64)));
    return { canceled: false, assets: [{ uri }] };
  },
};
export const taskManagerFake = {
  defineTask: (_name: string, fn: (b: unknown) => Promise<void> | void) => { world.bg.task = fn; },
  isAvailableAsync: async () => true,
};
export const locationFake = {
  Accuracy: { High: 4, Balanced: 3 },
  requestForegroundPermissionsAsync: async () => ({ granted: world.bg.fg, status: world.bg.fg ? 'granted' : 'denied' }),
  requestBackgroundPermissionsAsync: async () => ({ granted: world.bg.perm, status: world.bg.perm ? 'granted' : 'denied' }),
  getForegroundPermissionsAsync: async () => ({ granted: world.bg.fg, status: world.bg.fg ? 'granted' : 'denied' }),
  getBackgroundPermissionsAsync: async () => ({ granted: world.bg.perm, status: world.bg.perm ? 'granted' : 'denied' }),
  hasServicesEnabledAsync: async () => world.bg.gps,
  hasStartedLocationUpdatesAsync: async () => world.bg.started,
  startLocationUpdatesAsync: async (_n: string, o: Record<string, any>) => { world.bg.started = true; world.bg.options = o; world.bg.startCount++; },
  stopLocationUpdatesAsync: async () => { world.bg.started = false; world.bg.stopCount++; },
  getCurrentPositionAsync: async () => ({ coords: { ...world.fix }, timestamp: Date.parse('2026-11-11T03:29:30Z'), mocked: false }),
};
export const deviceFake = { osName: 'Android', osVersion: '15', modelName: 'Test phone', isDevice: true, isRootedExperimentalAsync: async () => false };
export const netInfoFake = {
  fetch: async () => ({ isConnected: world.online, isInternetReachable: world.online }),
  addEventListener: (f: (s: { isConnected: boolean; isInternetReachable: boolean }) => void) => {
    world.netListeners.push(f);
    return () => { world.netListeners = world.netListeners.filter(x => x !== f); };
  },
};

// ---- a fake C09 server: E01, E51, E52, E02, E03, E05, E06, E07. It keeps only token hashes, as the contract asks. ----
const sha = (s: string | Uint8Array) => createHash('sha256').update(s).digest('hex');
export const IDS = { staff: randomUUID(), supervisor: randomUUID(), exception: randomUUID(), device: randomUUID(), branch: randomUUID(), post: randomUUID(), schedule: randomUUID(), assignment: randomUUID(), role: randomUUID(), notice: randomUUID() };
export const INVITE = { phone: '+910000000001', code: 'test-activation-code-1' };   // test input only
export const INVITE_SUP = { phone: '+910000000002', code: 'test-activation-code-2' };   // test input only

export function fakeServer() {
  const access = new Set<string>();
  const events: Array<DeviceEventPayload & { state: number }> = [];
  const media = new Map<string, string>();     // media_id -> sha256 stored
  const consents: unknown[] = [];
  const identifiers: unknown[] = [];
  const trailPoints: Array<{ recorded_at: string; lat_e6: number; lng_e6: number; mock_location?: boolean }> = [];
  const ctl = { failSync: 0, taken: 0, loc: 'ok' as 'ok' | 'retention_not_set' | 'consent_missing' | 'down', locRefuse: new Set<string>(), recording: true, noTranslation: new Set<string>(), face: 'awaiting' as 'awaiting' | 'enrolled' | 'retake' | 'exists' };                 // answer 503 to the next n sync calls
  const log: Array<{ method: string; path: string; body: unknown; headers: Record<string, string> }> = [];
  type Who = { staff_ref: string; role: 'field_worker' | 'supervisor' };
  const owners = new Map<string, Who>();         // device_ref -> who activated it
  const verifiers = new Map<string, string>();   // device_ref -> the verifier E01 stored (the real server stores its scrypt hash)
  const keys = new Map<string, string>();        // device_ref -> sha256 of the device key
  let unlockFails = 0, locked = false;
  const mint = () => { const t = randomUUID() + randomUUID(); access.add(sha(t)); return t; };
  const card = (w: Who) => ({ staff_ref: w.staff_ref, display_name: w.role === 'supervisor' ? 'Staff member S' : 'Staff member A', role: w.role, is_supervisor: w.role === 'supervisor', preferred_language: null });
  const item: ExceptionItem = {
    exception_id: IDS.exception, kind: EXCEPTION_KIND.late_login, severity: 2, staff_ref: IDS.staff, branch_ref: IDS.branch, post_ref: IDS.post,
    schedule_ref: IDS.schedule, source_ref: IDS.assignment, raised_at: '2026-11-11T04:00:00Z', due_by: null, assigned_to: null, resolution: null,
    state: EXCEPTION_ITEM_STATE.open,
  };
  const settings = { pin_length: 6, sync_batch_max: 50, sync_backoff: [20, 40], pin_max_failures: 3 };   // test input only
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const fail = (status: number, code: string) => json(status, { error: { code, message: code, details: {} } });

  function today(now: string): TodayResponse {
    const live = events.filter(e => e.state === ES.accepted).sort((a, b) => a.device_seq - b.device_seq);
    const lastIn = live.filter(e => e.direction === DIRECTION.in).at(-1);
    const open = lastIn && !live.some(e => e.direction === DIRECTION.out && e.device_seq > lastIn.device_seq) ? lastIn : null;
    const brk = open ? live.filter(e => e.device_seq > open.device_seq && (e.direction === DIRECTION.break_start || e.direction === DIRECTION.break_end)).at(-1) : undefined;
    return {
      server_now: now,
      staff: { staff_ref: IDS.staff, state: STAFF_STATE.active, role_type: 1, role_ref: IDS.role, face_required: true },
      geo_tolerance_m: null,
      shifts: [{
        branch: { branch_ref: IDS.branch, name: 'Branch North' },
        post: { post_ref: IDS.post, name: 'Post 1', fence: { lat_e6: 12971600, lng_e6: 77594600, radius_m: 300 } },
        schedule_ref: IDS.schedule, assignment_state: ASSIGNMENT_STATE.confirmed, assignment_ref: IDS.assignment, work_date: '2026-11-11',
        planned_start: '2026-11-11T03:30:00Z', planned_end: '2026-11-11T12:30:00Z',
        open_break: brk?.direction === DIRECTION.break_start ? { started_at: brk.occurred_at } : null,
      }],
      open_interval: open ? { in_event_ref: open.event_id, effective_at: open.occurred_at } : null,
      ack_through_seq: Math.max(0, ...events.map(e => e.device_seq)),
      location_capture_every_s: 60,
      day: { work_date: '2026-11-11', breaks_taken: 0, break_minutes: 0, minutes_on_shift: 0, on_shift_since: open?.occurred_at ?? null },
    };
  }

  async function handle(url: string, init: RequestInit & { headers: Record<string, string> }): Promise<Response> {
    const u = new URL(url); const method = init.method ?? 'GET'; const h = init.headers;
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
    log.push({ method, path: u.pathname, body, headers: h });
    if (method === 'POST' && u.pathname === '/v1/activate') {
      const sup = body.phone === INVITE_SUP.phone && body.activation_code === INVITE_SUP.code;
      if (!sup && (body.phone !== INVITE.phone || body.activation_code !== INVITE.code)) return fail(401, 'link_invalid');
      if (typeof body.pin_verifier !== 'string' || body.pin_verifier.length < 16) return fail(422, 'bad_pin_verifier');
      if (ctl.taken > 0) { ctl.taken--; return fail(409, 'device_taken'); }
      const w: Who = sup ? { staff_ref: IDS.supervisor, role: 'supervisor' } : { staff_ref: IDS.staff, role: 'field_worker' };
      const key = randomUUID();
      owners.set(body.device.device_id, w); verifiers.set(body.device.device_id, body.pin_verifier); keys.set(body.device.device_id, sha(key)); locked = false;
      return json(201, { staff_ref: w.staff_ref, device_ref: body.device.device_id, device_key: key, session_token: mint(), expires_at: '2026-12-11T00:00:00Z', device_settings: settings, staff: card(w) });
    }
    if (method === 'POST' && u.pathname === '/v1/auth/phone/unlock') {
      const w = owners.get(body.device_ref);
      if (locked) return fail(423, 'locked');
      if (!w) return fail(401, 'bad_credentials');
      if (keys.get(body.device_ref) !== sha(body.device_key ?? '') || verifiers.get(body.device_ref) !== body.pin_verifier) {
        if (++unlockFails >= settings.pin_max_failures) locked = true;
        return fail(401, 'bad_credentials');
      }
      return json(200, { staff_ref: w.staff_ref, session_token: mint(), expires_at: '2026-12-11T00:00:00Z', device_settings: settings, staff: card(w) });
    }
    const tok = (h.Authorization ?? '').replace(/^Bearer /, '');
    if (!access.has(sha(tok))) return fail(401, 'unauthorized');
    if (method === 'POST' && u.pathname === '/v1/auth/sign-out') { access.delete(sha(tok)); return json(200, {}); }
    if (method === 'GET' && u.pathname === '/v1/consent/notices') {
      return json(200, { notice_id: IDS.notice, purpose: Number(u.searchParams.get('purpose')), language: u.searchParams.get('language'), version: 3,
        body_text: 'notice', data_items: ['face template'], retention_statement: 'r', withdrawal_method: 'w', grievance_contact: 'c' });
    }
    if (method === 'GET' && u.pathname === '/v1/consent/notices/for-language') {
      const language = u.searchParams.get('language')!; const fb = ctl.noTranslation.has(language);
      const items = [1, 2, 3, 4, 5, 6].map(purpose => ({ purpose, served_language: fb ? 'en' : language, fallback: fb, notice: { notice_id: `${purpose}0000000-0000-4000-8000-00000000000${language === 'en' ? 1 : 2}`, purpose, language: fb ? 'en' : language, version: 1,
        body_text: `notice ${purpose} in ${fb ? 'en' : language}`, data_items: ['item'], retention_statement: 'r', withdrawal_method: 'w', grievance_contact: 'c', requested_language: language, fallback: fb } }));
      return json(200, { language, items, any_fallback: fb });
    }
    if (method === 'POST' && u.pathname === '/v1/me/location') {
      if (ctl.loc === 'down') return fail(503, 'unavailable');
      if (ctl.loc !== 'ok') return json(200, { code: ctl.loc, stored: 0, duplicate: 0, refused: 0, not_stored: body.points.length, refused_points: [] });
      let stored = 0, duplicate = 0; const refused_points: Array<{ recorded_at: string; reason: string }> = [];
      for (const p of body.points) {
        if (ctl.locRefuse.has(p.recorded_at)) { refused_points.push({ recorded_at: p.recorded_at, reason: 'outside_shift' }); continue; }
        if (trailPoints.some(x => x.recorded_at === p.recorded_at)) duplicate++; else { trailPoints.push(p); stored++; }
      }
      return json(200, { code: 'ok', stored, duplicate, refused: refused_points.length, not_stored: 0, refused_points });
    }
    if (method === 'GET' && u.pathname === '/v1/me/location') {
      return json(200, { as_of: new Date().toISOString(), since: '2026-11-11T00:00:00Z', count: trailPoints.length, first_at: trailPoints[0]?.recorded_at ?? null, last_at: trailPoints.at(-1)?.recorded_at ?? null, retention_days: 30, consent: true, recording: ctl.recording });
    }
    if (method === 'POST' && /^\/v1\/staff\/[^/]+\/face-template$/.test(u.pathname)) {   // E12 after loop 4: 202 awaiting_reviewer, never 201 unavailable
      if (ctl.face === 'exists') return fail(409, 'face_reference_exists');
      if (ctl.face === 'retake') return json(200, { status: 'retake', reason: 'blur' });
      return ctl.face === 'enrolled' ? json(201, { status: 'enrolled', face_template_id: randomUUID() }) : json(202, { status: 'awaiting_reviewer', face_template_id: randomUUID() });
    }
    if (method === 'PUT' && /^\/v1\/enrolments\/[^/]+\/identifiers$/.test(u.pathname)) { identifiers.push(body); return json(200, { identifier_id: randomUUID() }); }
    if (method === 'POST' && u.pathname === '/v1/consent') {
      if (!h['Idempotency-Key']) return fail(400, 'idempotency_key_required');
      consents.push(body);
      return json(201, { consent_id: randomUUID(), staff_ref: body.staff_ref, purpose: body.purpose, notice_ref: body.notice_ref, language: 'en', decision: body.decision, state: CONSENT_RECORD_STATE.granted });
    }
    if (method === 'GET' && u.pathname === '/v1/me/hours') {   // E08: the server's own state of each punch (the phone reads it to settle a stored 2002 or 2003)
      return json(200, { staff_ref: IDS.staff, from: u.searchParams.get('from'), to: u.searchParams.get('to'), total_minutes: 0, intervals: [], events: events.map(e => ({ event_id: e.event_id, direction: e.direction, effective_at: e.occurred_at, post_ref: e.post_ref, state: e.state, offline: e.offline })) });
    }
    if (method === 'GET' && u.pathname === '/v1/me/today') return json(200, today(new Date().toISOString()));
    if (method === 'POST' && u.pathname === '/v1/corrections') {
      if (!h['Idempotency-Key']) return fail(400, 'idempotency_key_required');
      return json(201, { correction: { correction_id: randomUUID(), state: CORRECTION_STATE.requested } });
    }
    if (method === 'GET' && u.pathname === '/v1/exceptions') return json(200, { items: item.state === EXCEPTION_ITEM_STATE.open ? [item] : [], next_cursor: null });
    if (method === 'POST' && u.pathname === `/v1/exceptions/${IDS.exception}/resolve`) {
      if (!h['Idempotency-Key']) return fail(400, 'idempotency_key_required');
      if (!body.reason_text) return fail(422, 'reason_required');
      item.state = EXCEPTION_ITEM_STATE.dismissed;
      return json(200, { exception: { exception_id: item.exception_id, state: item.state, resolution: null } });
    }
    if (method === 'POST' && u.pathname === '/v1/sync') {
      if (ctl.failSync > 0) { ctl.failSync--; return fail(503, 'unavailable'); }
      if (!keys.has(body.device_ref)) return fail(422, 'validation_failed');
      const results = [] as unknown[]; const needed: string[] = [];
      for (const e of body.events as DeviceEventPayload[]) {
        const dup = events.find(x => x.event_id === e.event_id);
        const waits = e.selfie_media_ref !== null && !media.has(e.selfie_media_ref);
        const state = dup ? dup.state : waits ? ES.received : ES.accepted;
        if (!dup) events.push({ ...e, state });
        if (waits && e.selfie_media_ref) needed.push(e.selfie_media_ref);
        results.push({ event_id: e.event_id, status: state === ES.received ? 'received_awaiting_media' : 'accepted', state, duplicate: !!dup });
      }
      return json(200, { server_now: new Date().toISOString(), results, ack_through_seq: Math.max(0, ...events.map(e => e.device_seq)), media_needed: needed });
    }
    if (method === 'PUT' && u.pathname.startsWith('/v1/media/')) {
      const id = u.pathname.split('/').pop()!; const got = sha(init.body as Uint8Array);
      const matches = got === h['X-Content-SHA256'];
      if (matches) { media.set(id, got); for (const e of events) if (e.selfie_media_ref === id && e.state === ES.received) e.state = ES.accepted; }   // C02 settleCheck
      return json(200, { media_id: id, state: MEDIA_ITEM_STATE.stored, stored_sha256: got, matches });
    }
    return fail(404, 'not_found');
  }
  return {
    events, media, consents, identifiers, trailPoints, log, ctl,
    expireAccess: () => access.clear(),
    lockServer: () => { locked = true; },
    fetch: ((url: string, init: RequestInit) => {
      if (!world.online) return Promise.reject(new TypeError('Network request failed'));   // what React Native fetch throws offline
      return handle(url, init as RequestInit & { headers: Record<string, string> });
    }) as unknown as typeof fetch,
  };
}
