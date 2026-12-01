// The phone composition root. composePhone builds every provider, binds C10's Ports with no adapter, and returns the
// actions the screen containers call. App.tsx and the graph test call the same function, so what is tested is what runs.
// It imports no react-native module, so vitest loads it with only the native Expo modules faked.
import * as Crypto from '@/field/platform/crypto';
import Storage from '@/field/platform/kvStore';
import { ATTENDANCE_EVENT_STATE, CONSENT_DECISION, CONSENT_PURPOSE, CORRECTION_STATE, DIRECTION } from '@backend/shared/state-codes';
import type { Direction } from '@backend/shared/attendance-event';
import type { IdentifierBody, NoticeLang, NoticesForLanguage, OwnLocationToday, AssigneeRow, CoverageBoard, CorrectionCreate, CorrectionDecisionBody, CorrectionQueueRow, DocumentBody, EnrolBody, ExceptionItem, ExceptionList, ExceptionQuery, HoursResponse, MeWeek, MePosts, MediaStored, MyEnrolmentDetail, MyEnrolmentRow, OwnCorrectionRow, Page, QueueAction, ResolveBody, TodayResponse } from '@backend/shared/wire';
import { capturePunch, runSync, syncStatus, todayView, type Ports, type PunchOutcome, type SyncStatus, type TodayView } from '../checkin';
import { captureSelfie, files, geo, newEventId } from '../checkin/native/device';
import { sqliteOutbox } from '../checkin/native/sqliteOutbox';
import { initOutbox } from '../outbox/outbox';
import { captureEveryS, trailPlan, type PermState, type TrailPlan, type TrailStatus } from '../location/trailRules';
import { sendTrail } from '../location/trailSend';
export type { TrailStatus };
import { initTrailStore, trailStore } from '../location/trailStore';
import { tracker } from '../location/native/tracker';
import { isLang } from './lang';
import { faceAnswer } from '../supervisor/enrolRules';
import { buildResolveRequest, forget, idempotencyKey } from '../supervisor/exceptionQueueModel';
import type { DeviceSettingsWire } from './providers';
import { PATH, type ExceptionDetailCard, type ActivateBody, type ActivateResponse, type ConsentBody, type ConsentRow, type DeviceSession, type LiveNotice, type PhoneSessionIssued, type StaffCard, apiRole } from './api';
import { makeHttp, type Http } from './http';
import { canPunch, pinProblems, rootRoute, todayScreen, type PinProblem, type RootRoute, type TodayScreen } from './model';
import {
  attestationToken, clearWorker, consentStore, deviceProvider, integrityPort, netProvider, outboxOwner, pinPort, pinStore, pinVerifier, sessionStore,
  settingsStore,
} from './providers';

export interface PhoneConfig {
  pinLength: number;                           // deploy input EXPO_PUBLIC_PIN_LENGTH: the PIN is set before E01, which is where pin_length would come from (missing_for_others)
  appVersion: string;
  baseUrl: string; timeoutMs: number;          // deploy inputs, no default (App.tsx reads them; STOP if unset)
  fetch: typeof fetch;
  now: () => Date;                             // the phone clock, read in one place
}
export type Fail = { ok: false; code: string };
export interface TodayState { today: TodayResponse; view: TodayView; screen: TodayScreen; status: SyncStatus; cached: boolean }

const LANG_KEY = 'fieldops.lang';              // the notice language the worker last chose (D-LANG); the server keeps it too, as staff.preferred_language
const TODAY_CACHE = 'fieldops.today';          // last E05 answer in the expo-sqlite kv store, so Today opens offline. Not a secret.
const errCode = (json: unknown, status: number) => (json as { error?: { code?: string } } | null)?.error?.code ?? `http_${status}`;

export async function composePhone(cfg: PhoneConfig) {
  // https only. Plain http is allowed for a dev server on this machine (the web preview and the end-to-end run).
  if (!/^(https:\/\/\S+|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/\S*)?)$/.test(cfg.baseUrl)) throw new Error('deploy input missing: EXPO_PUBLIC_API_BASE_URL (https)');
  if (!Number.isInteger(cfg.pinLength) || cfg.pinLength <= 0) throw new Error('deploy input missing: EXPO_PUBLIC_PIN_LENGTH');
  if (!Number.isInteger(cfg.timeoutMs) || cfg.timeoutMs <= 0) throw new Error('deploy input missing: EXPO_PUBLIC_HTTP_TIMEOUT_MS');

  initOutbox();                                // C02: creates outbox and media_outbox, puts in-flight rows back to pending
  initTrailStore();                            // D-LOC: the location points waiting to be sent, in the same file
  const session = sessionStore();
  const settings = settingsStore();
  const consent = consentStore();
  const pins = pinStore();
  const device = await deviceProvider(session, cfg.appVersion);
  const net = await netProvider();
  const signedOut = new Set<() => void>();
  const http: Http = makeHttp({ baseUrl: cfg.baseUrl, timeoutMs: cfg.timeoutMs, fetch: cfg.fetch, session, renew: () => renew() });

  let skipFace = false;
  // The PIN prompt the navigator registers (App.tsx). Until then a PIN cannot be asked, so a punch is cancelled.
  let askPin: () => Promise<string | null> = async () => null;
  const pinMax = () => settings.wire()?.pin_max_failures ?? 0;   // no settings means not activated: 0 locks, so nothing punches

  const ports: Ports = {
    // FA-04: location is collected only after Agree. Without it the fix is null and the server sends the punch to review.
    geo: { getFix: () => (consent.decision(CONSENT_PURPOSE.location_at_punch) === CONSENT_DECISION.granted ? geo.getFix() : Promise.resolve(null)) },
    files, newEventId, now: cfg.now,
    pin: pinPort(pins, pinMax, () => askPin()),
    face: { consent: () => (skipFace ? 'declined' : consent.face()), captureSelfie },   // skipFace: the worker chose the PIN on FA-02
    integrity: integrityPort(device.info),
    net: net.port,
    device: device.port,
    http,
    settings: { load: () => settings.load() },
    outbox: sqliteOutbox,
  };

  // ---- first run ----
  function route(): RootRoute {
    const s = session.get();
    const consent_due = consent.face() === 'none' || consent.decision(CONSENT_PURPOSE.location_at_punch) === null
      || (s?.actor_role === 'field_worker' && consent.decision(CONSENT_PURPOSE.location_trail) === null);   // D-LOC: a field role is asked about the trail too, also when it activated before 0010
    return rootRoute({ signed_in: s !== null && pins.isSet(), role: s?.actor_role ?? null, consent_due });
  }

  const sessionOf = (a: { session_token: string; expires_at: string; staff_ref: string; staff: StaffCard }, old: Pick<DeviceSession, 'device_ref' | 'device_key'>): DeviceSession =>
    ({ session_token: a.session_token, expires_at: a.expires_at, staff_ref: a.staff_ref, actor_role: apiRole(a.staff.role), device_ref: old.device_ref, device_key: old.device_key, branch_name: a.staff.branch_name });

  /** E51: the session ended (401). Ask for the PIN, check it on the phone first (works with no network), then renew on the server.
   *  A server 'locked' locks the phone's PIN too. A server refusal of the device itself signs the phone out; the outbox is kept. */
  async function renew(): Promise<boolean> {
    const s = session.get();
    if (s === null || !net.port.online()) return false;
    const entry = await askPin();
    if (entry === null || (await pins.check(entry, pinMax())) !== 'ok') return false;
    let r;
    try { r = await http.post(PATH.unlock, { device_ref: s.device_ref, device_key: s.device_key, pin_verifier: await pinVerifier(device.info.device_id, entry) }); }
    catch { return false; }
    if (r.status === 200) {
      const a = r.json as PhoneSessionIssued;
      session.save(sessionOf(a, s));
      if (a.device_settings?.pin_max_failures != null) settings.save(a.device_settings as DeviceSettingsWire);
      return true;
    }
    const code = errCode(r.json, r.status);
    if (code === 'locked') pins.lockNow(pinMax());
    else if (r.status === 401 || r.status === 403) { await session.clear(); void reconcileTrail(); for (const f of signedOut) f(); }
    return false;
  }

  /** FA-05: number, code and the new PIN together, because E01 needs the pin_verifier. The PIN is also kept as a salted hash for the offline check. */
  async function activate(phone: string, activation_code: string, pin: string, again: string): Promise<{ ok: true; staff: StaffCard } | { ok: false; code: string } | { ok: false; problems: PinProblem[] }> {
    const problems = pinProblems(pin, again, cfg.pinLength);
    if (problems.length) return { ok: false, problems };
    let attestation: string | null = null;
    try { attestation = await attestationToken(); } catch { attestation = null; }   // NEEDS_LIVE_WIRE until D3
    const send = async () => http.post(PATH.activate, {
      activation_code: activation_code.trim(), phone: phone.trim(), pin_verifier: await pinVerifier(device.info.device_id, pin),
      device: { device_id: device.info.device_id, platform: device.info.platform, model: device.info.model, app_version: device.info.app_version, language: device.info.language },
      attestation_token: attestation,
    } satisfies ActivateBody);   // no Idempotency-Key: the answer holds a device key and a token, so it is never stored or replayed
    let r;
    try { r = await send(); } catch { return { ok: false, code: 'network' }; }
    if (r.status !== 200 && r.status !== 201 && errCode(r.json, r.status) === 'device_taken') { device.rotate(); r = await send(); }
    if (r.status !== 200 && r.status !== 201) return { ok: false, code: errCode(r.json, r.status) };
    const a = r.json as ActivateResponse;
    if (!a.staff || a.device_settings?.pin_length == null || a.device_settings.pin_max_failures == null) return { ok: false, code: 'settings_missing' };
    if (a.device_settings.pin_length !== cfg.pinLength) return { ok: false, code: 'pin_length_mismatch' };   // the PIN was checked at the build's length; the server's setting differs, so nothing is stored
    const unsent = (await sqliteOutbox.list()).some(x => x.status === 'pending' || x.status === 'inflight');
    const owner = outboxOwner.get();
    if (unsent && owner !== null && owner !== a.staff_ref) return { ok: false, code: 'unsent_punches_of_another_worker' };
    await clearWorker(consent);
    trailStore.clear(); trailStore.clearLastAt(); trailStore.clearSend(); trailStore.setServerStop(null);   // another worker's points are never sent under this one
    today = null;
    Storage.removeItemSync(TODAY_CACHE);
    session.save(sessionOf(a, a));
    if (isLang(a.staff.preferred_language)) Storage.setItemSync(LANG_KEY, a.staff.preferred_language); else Storage.removeItemSync(LANG_KEY);
    settings.save(a.device_settings as DeviceSettingsWire);
    await pins.set(pin);
    outboxOwner.set(a.staff_ref);
    return { ok: true, staff: a.staff };
  }

  async function loadNotice(purpose: number, language: string): Promise<{ ok: true; notice: LiveNotice } | Fail> {
    const r = await http.get(PATH.notice, { purpose: String(purpose), language });
    return r.status === 200 ? { ok: true, notice: r.json as LiveNotice } : { ok: false, code: errCode(r.json, r.status) };
  }

  /** E126: every purpose in one language. A language with no translation comes back as the English text with fallback true. */
  async function loadNoticesFor(language: NoticeLang): Promise<{ ok: true; data: NoticesForLanguage } | Fail> {
    const r = await http.get(PATH.noticesFor, { language });
    return r.status === 200 ? { ok: true, data: r.json as NoticesForLanguage } : { ok: false, code: errCode(r.json, r.status) };
  }
  const preferredLanguage = (): NoticeLang => { try { const v = Storage.getItemSync(LANG_KEY); return isLang(v) ? v : 'en'; } catch { return 'en'; } };

  /** E03. For the worker's own phone it also records the choice locally. `assisted` (ADM-01): a supervisor enters it for the worker being enrolled; nothing local changes. */
  async function saveConsent(purpose: number, notice_ref: string | null, decision: number, assisted?: { staff_ref: string; reason_text: string }, language?: NoticeLang): Promise<{ ok: true; row: ConsentRow } | Fail> {
    const s = session.get();
    if (s === null) return { ok: false, code: 'not_activated' };
    const body: ConsentBody = { staff_ref: assisted?.staff_ref ?? s.staff_ref, purpose, notice_ref, decision, ...(assisted ? { reason_text: assisted.reason_text } : {}), ...(language ? { preferred_language: language } : {}) };
    const r = await http.post(PATH.consent, body, { 'Idempotency-Key': Crypto.randomUUID() });
    if (r.status !== 200 && r.status !== 201) return { ok: false, code: errCode(r.json, r.status) };
    if (!assisted) { consent.record(purpose, decision); if (language) Storage.setItemSync(LANG_KEY, language); if (purpose === CONSENT_PURPOSE.location_trail) await reconcileTrail(); }
    return { ok: true, row: r.json as ConsentRow };
  }

  async function signOut(): Promise<{ ok: true } | Fail> {
    const unsent = (await sqliteOutbox.list()).filter(x => x.status === 'pending' || x.status === 'inflight').length;
    if (unsent > 0) return { ok: false, code: 'unsent_punches' };   // the punches would be lost or sent under the next worker
    await flushTrail();                                                    // the points up to now go first; whatever stays is erased with the sign-out
    if (net.port.online()) { try { await http.post(PATH.signOut, undefined); } catch { /* the server session ends by expiry */ } }   // E52, best effort
    await session.clear();
    trailStore.clear(); trailStore.clearLastAt(); trailStore.clearSend(); await reconcileTrail();   // D-LOC: tracking stops at sign-out
    return { ok: true };
  }

  // ---- field worker: Today, punch, break, sync ----
  let today: TodayResponse | null = (() => { try { const v = Storage.getItemSync(TODAY_CACHE); return v ? JSON.parse(v) as TodayResponse : null; } catch { return null; } })();

  async function todayState(cached: boolean): Promise<TodayState | null> {
    if (today === null) return null;
    const rows = await sqliteOutbox.list();
    const now = cfg.now().toISOString();
    const view = todayView(today, rows, now);
    const status = syncStatus(rows, await sqliteOutbox.listMedia());
    const lastIn = [...rows].reverse().find(r => r.payload.direction === DIRECTION.in && r.status !== 'parked');
    const screen = todayScreen(view, today, status, {
      pin_locked: pins.locked(pinMax()), online: net.port.online(), face_consent: consent.face(), checked_in_at: lastIn?.payload.occurred_at ?? today.day?.on_shift_since ?? null,
    });
    return { today, view, screen, status, cached };
  }

  /** A stored answer 2002 (received) or 2003 (held) never changes by itself. After an office decision the phone reads the state the server holds for its own punches (E08) and stores it,
   *  so Today, the Check-in review row and the duty state agree with the office. One read, and only when such an answer is stored. */
  async function settleStored(): Promise<void> {
    const undecided: number[] = [ATTENDANCE_EVENT_STATE.received, ATTENDANCE_EVENT_STATE.pending_approval];
    const open = (await sqliteOutbox.list()).filter(r => r.status === 'acked' && r.last_result && undecided.includes(r.last_result.state ?? 0));
    if (!open.length) return;
    const day = (iso: string, d: number) => new Date(Date.parse(iso) + d * 86_400_000).toISOString().slice(0, 10);
    const at = open.map(r => r.payload.occurred_at).sort();
    const h = await http.get(PATH.meHours, { from: day(at[0]!, -1), to: day(at[at.length - 1]!, 1) });
    if (h.status !== 200) return;
    const state = new Map((h.json as HoursResponse).events.map(e => [e.event_id, e.state]));
    for (const r of open) { const now = state.get(r.event_id); if (now !== undefined && now !== r.last_result!.state) await sqliteOutbox.setStatus(r.event_id, 'acked', { last_result: { ...r.last_result!, state: now } }); }
  }

  /** E05 when online, else the cached answer. null: never loaded on this phone and offline. */
  async function loadToday(): Promise<TodayState | null> {
    // E05 answers 409 no_role_in_force to a phone with no field role (owner, ops head, supervisor): it is not asked.
    const me = session.get();
    if (net.port.online() && me !== null && canPunch(me.actor_role)) {
      try {
        const r = await http.get(PATH.today);
        if (r.status === 200) {
          today = r.json as TodayResponse;
          Storage.setItemSync(TODAY_CACHE, JSON.stringify(today));
          await settleStored().catch(() => { /* the stored answer stays until the next read */ });
          await refreshRecording(); await reconcileTrail();
          return todayState(false);
        }
      } catch { /* network dropped mid-call: fall back to the cache */ }
    }
    await reconcileTrail();
    return todayState(true);
  }

  let syncing: Promise<unknown> = Promise.resolve();
  /** C10 runSync (the one sync client, C10 contract fact 9), then E05 again so todayView sees the new ack_through_seq. */
  // One sync at a time. A failed run does not stop later ones. C10 hands back the next try from the sync_backoff ladder;
  // this is the only place that schedules it (C10 contract fact 7). Reconnect and each punch also start a sync.
  let retry: ReturnType<typeof setTimeout> | null = null;
  function sync(opts?: { backoff?: boolean }) {
    const run = syncing.catch(() => null).then(async () => {
      if (session.get() === null || !net.port.online()) return null;
      const r = await runSync(ports);
      if (r.events.status === 'sent') await loadToday();
      if (r.events.status === 'sent' || r.events.status === 'idle') await flushTrail(opts?.backoff !== true);   // punches first: the server judges a point against the punches it already holds
      if (r.events.status === 'retry_later' && r.events.next_delay_ms !== null) {
        if (retry) clearTimeout(retry);
        retry = setTimeout(() => { retry = null; void sync(); }, r.events.next_delay_ms);
      }
      return r;
    });
    syncing = run;
    return run;
  }
  net.onReconnect(() => { void sync(); });

  /** One punch: C10 capturePunch (GPS, PIN, selfie, outbox), then a sync if online. Check in and out run from FA-02; breaks from Today. */
  async function punch(direction: Direction, mobile?: { post_ref: string | null; off_plan_reason: string | null }, opts?: { usePin?: boolean }): Promise<PunchOutcome | Fail> {
    const st = await todayState(true);
    if (st === null) return { ok: false, code: 'today_not_loaded' };
    if (st.screen.pin_locked) return { ok: false, code: 'pin_locked' };
    // A mobile worker names the post at check in; a break or check out stays on the post of the open interval.
    const lastRow = [...(await sqliteOutbox.list())].reverse().find(r => r.status !== 'parked');
    skipFace = opts?.usePin === true;
    let out: PunchOutcome;
    try { out = await capturePunch({
      direction, view: st.view, role_type: st.today.staff.role_type, face_required: true,   // D-FACE: every field role is face-checked; the server ignores staff.face_required
      post_ref: mobile?.post_ref ?? (direction === DIRECTION.in ? null : lastRow?.payload.post_ref ?? null), off_plan_reason: mobile?.off_plan_reason ?? null,
    }, ports); } finally { skipFace = false; }
    if (out.ok) { await reconcileTrail(); void sync(); }   // check-in starts the trail, break start pauses it, break end resumes it, check-out stops it
    return out;
  }

  // ---- D-LOC: continuous location through the shift (R10). The rules are in location/trailRules.ts; this is the wiring. ----
  // Start at check-in (accepted or held), pause at break start, resume at break end, stop at check-out and at sign-out; never without the trail consent.
  // Points go to a phone-local outbox (the native task writes them) and are sent in batches after the punches, resent offline, dropped when the server refuses.
  let trailPerm: 'ok' | 'no_permission' | 'unavailable' | null = null;   // only decides whether to ask again; what Today shows is read from the OS (tracker.os)
  let trailRunning = false, trailEvery = 0, lastAction: TrailPlan['action'] = 'stop';
  let trailTimer: ReturnType<typeof setInterval> | null = null, trailTimerEvery = 0;
  let trailStatusNow: TrailStatus = { plan: { action: 'stop', why: 'off_shift' }, perm: null, gps_on: null, running: null, battery_ok: false, waiting: 0, last_at: null, started_at: null, every_s: 0, send: null, now_ms: 0 };
  let trailChain: Promise<unknown> = Promise.resolve();
  const reconcileTrail = (): Promise<TrailStatus> => (trailChain = trailChain.catch(() => null).then(doReconcileTrail)) as Promise<TrailStatus>;
  async function doReconcileTrail(): Promise<TrailStatus> {
    const s = session.get();
    const st = await todayState(true);
    const plan = trailPlan({
      signed_in: s !== null, field_role: s?.actor_role === 'field_worker', duty: st === null || st.view.blocked !== null ? 'off' : st.view.duty,
      consent: consent.decision(CONSENT_PURPOSE.location_trail) === CONSENT_DECISION.granted, server_stop: trailStore.serverStop(),
    });
    const every = captureEveryS(st?.today.location_capture_every_s);
    if (plan.action === 'run') {
      // After a refusal by the OS the phone does not ask again on every screen load; it asks again at the next start (a new check-in).
      if (trailPerm === 'no_permission' && ['always', 'while_in_use'].includes((await tracker.os()).perm)) trailPerm = null;   // the worker fixed it in the settings: start now, no new dialog
      const retryable = trailPerm === null || trailPerm === 'ok' || lastAction !== 'run';
      if (retryable && (!trailRunning || trailEvery !== every)) {
        const r = await tracker.start(every);
        trailPerm = r === 'started' ? 'ok' : r; trailRunning = r === 'started'; trailEvery = every;
      }
    } else {
      await tracker.stop();            // also when this app instance never started it: a service from before a restart must not outlive the shift
      trailRunning = false; trailEvery = 0; if (plan.action === 'stop') trailPerm = null;
    }
    lastAction = plan.action;
    if (trailTimer !== null && (!trailRunning || trailTimerEvery !== every)) { clearInterval(trailTimer); trailTimer = null; }   // a changed interval re-arms the sending timer too
    if (trailRunning && trailTimer === null) { trailTimer = setInterval(() => { void sync({ backoff: true }); }, every * 1000); trailTimerEvery = every; }
    return refreshTrailStatus(plan, every);
  }
  /** E122 in batches of at most 200, oldest first (location/trailSend.ts, the same code the background task runs). Called by sync() after the punches went. force: skip the backoff wait. */
  async function flushTrail(force = true): Promise<void> {
    if (session.get() === null || !net.port.online() || trailStore.serverStop() !== null) return;
    const out = await sendTrail(trailStore, body => http.post(PATH.location, body), () => cfg.now().getTime(), force);
    if (out === 'stopped') await reconcileTrail();
  }
  /** E124: what the server records about me today. When a stop code is set, this is also how the phone learns it may record again. */
  async function myLocationToday(): Promise<{ ok: true; data: OwnLocationToday } | Fail> {
    const r = await read<OwnLocationToday>(PATH.location);
    if (r.ok && r.data.recording && trailStore.serverStop() !== null) { trailStore.setServerStop(null); void reconcileTrail(); }
    return r;
  }
  async function refreshRecording() { if (trailStore.serverStop() !== null) await myLocationToday(); }
  let lastPlan: { plan: TrailPlan; every: number } = { plan: trailStatusNow.plan, every: 0 };
  /** The status row on Today: the OS answer (permission, location switch, task started) beside the buffer and the task's own writes. Nothing here comes from a flag the screen sets. */
  async function refreshTrailStatus(plan: TrailPlan = lastPlan.plan, every: number = lastPlan.every): Promise<TrailStatus> {
    lastPlan = { plan, every };
    const os = plan.action === 'stop' ? { perm: null, gps_on: null, running: null } : await tracker.os();
    trailStatusNow = { plan, perm: os.perm, gps_on: os.gps_on, running: os.running, battery_ok: trailStore.batteryOk(), waiting: trailStore.count(), last_at: trailStore.lastAt(),
      started_at: trailStore.startedAt(), every_s: every, send: trailStore.lastSend(), now_ms: cfg.now().getTime() };
    return trailStatusNow;
  }
  const trailStatus = (): TrailStatus => ({ ...trailStatusNow, waiting: trailStore.count(), last_at: trailStore.lastAt(), send: trailStore.lastSend(), battery_ok: trailStore.batteryOk(), now_ms: cfg.now().getTime() });
  /** "Allow all the time" step. Returns the permission as the OS now reports it, and restarts the recorder if it can run now. */
  async function trailAskAlways(): Promise<PermState> { const p = await tracker.askAlways(); trailPerm = null; await reconcileTrail(); return p; }
  async function trailBatteryDone(done: boolean): Promise<void> { trailStore.setBatteryOk(done); await refreshTrailStatus(); }

  // ---- supervisor: exception queue (SUP-02) over C09 E16 and E18 with C11's phone model ----
  const keys = new Map<string, string>();
  async function listExceptions(q: ExceptionQuery = {}): Promise<{ ok: true; list: ExceptionList } | Fail> {
    const query = Object.fromEntries(Object.entries(q).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)]));
    const r = await http.get(PATH.exceptions, query);
    return r.status === 200 ? { ok: true, list: r.json as ExceptionList } : { ok: false, code: errCode(r.json, r.status) };
  }
  async function resolveException(item: ExceptionItem, action: QueueAction, reason_text: string, correction?: ResolveBody['correction'], extra?: Pick<ResolveBody, 'assigned_to' | 'cause_text' | 'action_text'>) {
    const req = buildResolveRequest(item, action, reason_text, idempotencyKey(keys, item.exception_id, action, () => Crypto.randomUUID()), correction, undefined, extra);
    if (req === null) return { ok: false as const, code: 'not_allowed_or_no_reason' };
    const r = await http.post(req.path, req.body, req.headers);
    if (r.status === 200 || r.status === 201) { forget(keys, item.exception_id, action); return { ok: true as const, json: r.json }; }
    return { ok: false as const, code: errCode(r.json, r.status) };
  }


  // ---- generic read: one place for the status check ----
  async function read<T>(path: string, query?: Record<string, string>): Promise<{ ok: true; data: T } | Fail> {
    if (!net.port.online()) return { ok: false, code: 'network' };
    try { const r = await http.get(path, query); return r.status === 200 ? { ok: true, data: r.json as T } : { ok: false, code: errCode(r.json, r.status) }; }
    catch { return { ok: false, code: 'network' }; }
  }
  async function send(path: string, body: unknown, ok: number[] = [200, 201]): Promise<{ ok: true; json: unknown } | Fail> {
    try { const r = await http.post(path, body, { 'Idempotency-Key': Crypto.randomUUID() }); return ok.includes(r.status) ? { ok: true, json: r.json } : { ok: false, code: errCode(r.json, r.status) }; }
    catch { return { ok: false, code: 'network' }; }
  }

  // ---- supervisor extras: SUP-01 board, SUP-02 detail, waiting corrections (E19) ----
  const coverageBoard = (branch_ref?: string) => read<CoverageBoard>(PATH.board, branch_ref ? { branch_ref } : undefined);
  const assignees = () => read<{ items: AssigneeRow[] }>(PATH.assignees);
  const mePosts = () => read<MePosts>(PATH.mePosts);
  const exceptionDetail = (id: string) => read<ExceptionDetailCard>(`${PATH.exceptions}/${id}`);
  const waitingCorrections = (staff_ref?: string) => read<Page<CorrectionQueueRow>>(PATH.corrections, { state: String(CORRECTION_STATE.requested), ...(staff_ref ? { staff_ref } : {}) });
  const decideCorrection = (id: string, body: CorrectionDecisionBody) => send(`${PATH.corrections}/${id}/decision`, body);

  // ---- FA-03: the week, own requests, withdraw ----
  const meWeek = (from: string, to: string) => read<MeWeek>(PATH.meWeek, { from, to });
  const meHours = (from: string, to: string) => read<HoursResponse>(PATH.meHours, { from, to });
  const myCorrections = () => read<Page<OwnCorrectionRow>>(PATH.meCorrections);
  const withdrawCorrection = (id: string) => send(`${PATH.corrections}/${id}/withdraw`, {});

  // ---- ADM-01: supervisor-assisted enrolment (E04, E03, E07, E10, E12, E11, E89, E114) ----
  const createEnrolment = (b: EnrolBody) => send(PATH.enrolments, b) as Promise<{ ok: true; json: { case_id: string; staff_ref: string } } | Fail>;
  const myEnrolments = () => read<Page<MyEnrolmentRow>>(PATH.enrolmentsMine);
  const myEnrolment = (case_id: string) => read<MyEnrolmentDetail>(`${PATH.enrolmentsMine}/${case_id}`);
  /** A photo from the camera, then E07 (bytes + hash), then `then(media_id)`. The camera stand-in is the same one the punch uses. */
  async function captureAndUpload(staff_ref: string, then: (media_id: string) => Promise<{ ok: true; json?: unknown } | Fail>): Promise<{ ok: true; json?: unknown } | Fail> {
    const c = await captureSelfie();
    if (!c.ok) return { ok: false, code: c.reason };
    const bytes = await files.read(c.path);
    if (bytes === null) return { ok: false, code: 'capture_failed' };
    let r;
    try { r = await http.put(`/v1/media/${c.media_id}`, bytes, { 'X-Content-SHA256': c.sha256 }); } catch { return { ok: false, code: 'network' }; }
    if (r.status !== 200 || !(r.json as MediaStored).matches) return { ok: false, code: errCode(r.json, r.status) };
    void staff_ref;
    const out = await then(c.media_id);
    await files.remove(c.path);
    return out;
  }
  const addDocument = (staff_ref: string, b: Omit<DocumentBody, 'media_ref'>) => captureAndUpload(staff_ref, async media_ref => {
    const r = await send(PATH.documents, { ...b, media_ref } satisfies DocumentBody); return r.ok ? { ok: true as const } : r;
  });
  const enrolFace = (staff_ref: string) => captureAndUpload(staff_ref, async selfie_media_ref => {
    // 202 {status:'awaiting_reviewer'}: the photo is stored as a pending reference and a reviewer accepts it (E128). A vendor, once wired, answers 201 {status:'enrolled'}.
    const r = await send(`/v1/staff/${staff_ref}/face-template`, { selfie_media_ref }, [200, 201, 202]);
    if (!r.ok) return r;
    const a = faceAnswer(r.json);
    return a === 'retake' ? { ok: false as const, code: 'face_retake' } : a === 'unknown' ? { ok: false as const, code: 'face_unknown' } : { ok: true as const, json: { status: a } };
  });
  /** E118: the typed PAN and bank numbers, before submit. Replacing a set is allowed while the case is open. */
  async function putIdentifiers(case_id: string, b: IdentifierBody): Promise<{ ok: true } | (Fail & { field?: string })> {
    let r; try { r = await http.putJson(`${PATH.enrolments}/${case_id}/identifiers`, b, { 'Idempotency-Key': Crypto.randomUUID() }); } catch { return { ok: false, code: 'network' }; }
    if (r.status === 200 || r.status === 201) return { ok: true };
    return { ok: false, code: errCode(r.json, r.status), field: (r.json as { error?: { details?: { field?: string } } } | null)?.error?.details?.field };
  }
  const submitEnrolment = (case_id: string) => send(`${PATH.enrolments}/${case_id}/submit`, {});

  // ---- FA-03 "Raise a correction" over C09 E09 ----
  async function requestCorrection(body: Omit<CorrectionCreate, 'staff_ref' | 'apply'>): Promise<{ ok: true; json: unknown } | Fail> {
    const s = session.get();
    if (s === null) return { ok: false, code: 'not_activated' };
    const r = await http.post(PATH.corrections, { ...body, staff_ref: s.staff_ref, apply: false } satisfies CorrectionCreate, { 'Idempotency-Key': Crypto.randomUUID() });
    return r.status === 201 || r.status === 200 ? { ok: true, json: r.json } : { ok: false, code: errCode(r.json, r.status) };
  }

  void reconcileTrail();   // a service left running by an earlier start must follow today's facts

  return {
    ports, http, session, settings, consent, pins, device: device.info,
    online: () => net.port.online(),
    setPinPrompt(f: () => Promise<string | null>) { askPin = f; },
    onSignedOut(f: () => void) { signedOut.add(f); },
    webUrl: (path: string) => cfg.baseUrl + path,   // the web app is served by the same server (WEB_DIR); SUP-01 links to its planner and report pages
    branchName: () => session.get()?.branch_name ?? null,
    route, activate, saveConsent, signOut,
    loadToday, todayState: () => todayState(true), punch, sync, idle: () => syncing,
    listExceptions, resolveException, requestCorrection,
    coverageBoard, assignees, mePosts, exceptionDetail, waitingCorrections, decideCorrection, meWeek, meHours, myCorrections, withdrawCorrection,
    createEnrolment, myEnrolments, myEnrolment, addDocument, enrolFace, submitEnrolment, putIdentifiers, loadNotice, loadNoticesFor, preferredLanguage,
    reconcileTrail, trailStatus, refreshTrailStatus, trailAskAlways, trailBatteryDone, myLocationToday,
    FACE_PURPOSE: CONSENT_PURPOSE.face_match,
    stop: () => { net.stop(); if (retry) clearTimeout(retry); if (trailTimer) clearInterval(trailTimer); },
  };
}
export type Phone = Awaited<ReturnType<typeof composePhone>>;
