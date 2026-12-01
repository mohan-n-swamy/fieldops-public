// Providers for the phone ports nobody else builds: session, PIN, device, integrity, network, settings and consent.
// Every secret (tokens, the PIN hash) lives only in expo-secure-store (Android Keystore, iOS Keychain). Nothing here logs.
import * as SecureStore from '@/field/platform/secureStore';
import * as Crypto from '@/field/platform/crypto';
import * as Device from '@/field/platform/device';
import NetInfo, { type NetInfoState } from '@/field/platform/netinfo';
import { CONSENT_DECISION, CONSENT_PURPOSE, INTEGRITY } from '@backend/shared/state-codes';
import type { Integrity } from '@backend/shared/attendance-event';
import type { DeviceSettings, Ports } from '../checkin';
import { DEVICE_PLATFORM } from '@backend/shared/state-codes';
import type { DeviceSession, PhoneInfo } from './api';

// What the phone keeps of device_settings: the two PIN numbers are required to work, so activation refuses without them.
export interface DeviceSettingsWire { pin_length: number; sync_batch_max: number | null; sync_backoff: number[] | null; pin_max_failures: number }

// Secure-store keys. fieldops.device_seq belongs to C02 outbox.ts and is not touched here.
export const KEY = {
  session: 'fieldops.session', pin: 'fieldops.pin', pinLock: 'fieldops.pin_lock', pinUnsent: 'fieldops.pin_unsent',
  deviceId: 'fieldops.device_id', consent: 'fieldops.consent', settings: 'fieldops.settings', outboxStaff: 'fieldops.outbox_staff',
} as const;

function readJson<T>(key: string): T | null {
  const v = SecureStore.getItem(key);
  if (v === null) return null;
  try { return JSON.parse(v) as T; } catch { return null; }
}
const writeJson = (key: string, v: unknown) => SecureStore.setItem(key, JSON.stringify(v));
const readInt = (key: string) => Number(SecureStore.getItem(key) ?? '0') || 0;

// ---- session: the E01 / E51 session, its device key, sign out ----
export interface SessionStore {
  get(): DeviceSession | null;
  save(s: DeviceSession): void;
  clear(): Promise<void>;
}
export function sessionStore(): SessionStore {
  let cur = readJson<DeviceSession>(KEY.session);
  return {
    get: () => cur,
    save(s) { writeJson(KEY.session, s); cur = s; },
    async clear() { await SecureStore.deleteItemAsync(KEY.session); cur = null; },
  };
}

// ---- settings: the device_settings the server sent with the session, cached for offline starts ----
export interface SettingsStore { wire(): DeviceSettingsWire | null; save(s: DeviceSettingsWire): void; load(): Promise<DeviceSettings> }
export function settingsStore(): SettingsStore {
  let cur = readJson<DeviceSettingsWire>(KEY.settings);
  return {
    wire: () => cur,
    save(s) { writeJson(KEY.settings, s); cur = s; },
    // C10 reads sync_backoff_ms; the C01 key is sync_backoff (ms). Unset stays undefined, so C10 answers setting_missing.
    async load() { return { sync_batch_max: cur?.sync_batch_max ?? undefined, sync_backoff_ms: cur?.sync_backoff ?? undefined }; },
  };
}

// ---- PIN: set, verify against a salted hash, lock after pin_max_failures wrong tries in a row ----
export interface PinStore {
  isSet(): boolean;
  locked(max: number): boolean;
  set(pin: string): Promise<void>;
  lockNow(max: number): void;                    // the server said locked (E51): the phone locks too
  check(entry: string, max: number): Promise<'ok' | 'wrong' | 'locked'>;
}
interface PinRecord { salt: string; hash: string }
// shortcut: SHA-256 of salt and PIN. A 6-digit PIN falls to brute force if the secure store leaks, so the store and the lockout
// are the protection. Upgrade to a slow KDF if the PIN ever leaves the phone (lld 12 item 5 keeps it on the phone).
const pinHash = (salt: string, pin: string) => Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, `${salt}:${pin}`);
/** E01/E51 pin_verifier: derived from the PIN and the phone's own device id, never the PIN. The server stores only its scrypt hash.
 *  shortcut: one SHA-256 round, so a stolen server hash of a short PIN falls to brute force; upgrade to a slow KDF if lld 12 item 5 moves PIN trust to the server. */
export const pinVerifier = (device_id: string, pin: string) => Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, `fieldops.pin:${device_id}:${pin}`);
const hex = (b: Uint8Array) => [...b].map(x => x.toString(16).padStart(2, '0')).join('');

export function pinStore(): PinStore {
  return {
    isSet: () => SecureStore.getItem(KEY.pin) !== null,
    locked: max => readInt(KEY.pinLock) >= max,
    async set(pin) {
      const salt = hex(Crypto.getRandomBytes(16));
      writeJson(KEY.pin, { salt, hash: await pinHash(salt, pin) } satisfies PinRecord);
      SecureStore.setItem(KEY.pinLock, '0');
    },
    lockNow: max => SecureStore.setItem(KEY.pinLock, String(max)),
    async check(entry, max) {
      const rec = readJson<PinRecord>(KEY.pin);
      const fails = readInt(KEY.pinLock);
      if (rec === null || fails >= max) return 'locked';   // no PIN on this phone counts as locked: activate again
      if ((await pinHash(rec.salt, entry)) === rec.hash) { SecureStore.setItem(KEY.pinLock, '0'); return 'ok'; }
      SecureStore.setItem(KEY.pinLock, String(fails + 1));
      return fails + 1 >= max ? 'locked' : 'wrong';
    },
  };
}

/**
 * C10 Ports.pin. ask() is the PIN prompt the navigator registers; null means the worker closed it.
 * A locked PIN answers 'cancelled' without a prompt: Today already shows the lock and offers no button (model.ts pin_locked).
 * The lockout counter here is separate from C10's since-last-sync counter, so a sync never unlocks the PIN.
 */
export function pinPort(pins: PinStore, maxFailures: () => number, ask: () => Promise<string | null>): Ports['pin'] {
  return {
    async verify() {
      if (pins.locked(maxFailures())) return 'cancelled';
      const entry = await ask();
      if (entry === null) return 'cancelled';
      return (await pins.check(entry, maxFailures())) === 'ok' ? 'ok' : 'wrong';
    },
  };
}

// ---- device: the phone-minted device id (E01 device_id), platform, flags, and C10's PIN-failure counter ----
export interface DeviceProvider { info: PhoneInfo; port: Ports['device']; rotate(): void }
export async function deviceProvider(session: SessionStore, appVersion: string): Promise<DeviceProvider> {
  let device_id = SecureStore.getItem(KEY.deviceId);
  if (device_id === null) { device_id = Crypto.randomUUID(); SecureStore.setItem(KEY.deviceId, device_id); }
  let rooted = false;
  try { rooted = await Device.isRootedExperimentalAsync(); } catch { rooted = false; }
  const info: PhoneInfo = {
    device_id, platform: Device.osName === 'Android' ? DEVICE_PLATFORM.android : DEVICE_PLATFORM.ios, model: Device.modelName ?? null,
    app_version: appVersion, language: null, os_version: Device.osVersion ?? null, rooted, emulator: !Device.isDevice,
  };
  return {
    info,
    // E01 answers device_taken when another person owns this id: the phone mints a new one.
    rotate() { info.device_id = Crypto.randomUUID(); SecureStore.setItem(KEY.deviceId, info.device_id); },

    port: {
      pinFailures: async () => readInt(KEY.pinUnsent),
      addPinFailure: async () => { SecureStore.setItem(KEY.pinUnsent, String(readInt(KEY.pinUnsent) + 1)); },
      consumePinFailures: async n => { SecureStore.setItem(KEY.pinUnsent, String(Math.max(0, readInt(KEY.pinUnsent) - n))); },
      device_ref: () => {
        const s = session.get();
        if (s === null) throw new Error('not_activated');   // C10 syncOnce catches it as a failed send; compose never syncs signed out
        return s.device_ref;
      },
    },
  };
}

// ---- integrity (lld 9.1 "sampled on device") ----
// NEEDS_LIVE_WIRE: device attestation vendor (D3: Play Integrity on Android, App Attest on iOS). STOP: do not fill this in
// until Mohan decides D3. It throws and never returns a token. The server verifies a token through C04 device.attest.
export async function attestationToken(): Promise<string> {
  throw new Error('NEEDS_LIVE_WIRE: device attestation vendor (D3)');
}
/** The phone never claims trusted (1): only the server's check of an attestation token can. Rooted or emulator is flagged (2). */
export function integrityPort(info: PhoneInfo): Ports['integrity'] {
  return { read: async (): Promise<Integrity> => (info.rooted || info.emulator ? INTEGRITY.flagged : INTEGRITY.unknown) };
}

// ---- network: online state, hydrated before the ports are handed out (C10 net.online() is synchronous) ----
export interface NetProvider { port: Ports['net']; onReconnect(f: () => void): void; stop(): void }
const isOnline = (s: NetInfoState) => s.isConnected === true && s.isInternetReachable !== false;
export async function netProvider(): Promise<NetProvider> {
  let online = isOnline(await NetInfo.fetch());
  const subs: Array<() => void> = [];
  const stop = NetInfo.addEventListener(s => {
    const was = online;
    online = isOnline(s);
    if (online && !was) for (const f of subs) f();
  });
  return { port: { online: () => online }, onReconnect: f => { subs.push(f); }, stop };
}

// ---- consent: the worker's last decision per purpose, cached from E03 answers ----
export interface ConsentStore {
  face(): 'granted' | 'declined' | 'none';
  decision(purpose: number): number | null;      // CONSENT_DECISION, null = not asked yet
  record(purpose: number, decision: number): void;
  clear(): Promise<void>;
}
export function consentStore(): ConsentStore {
  let cur = readJson<Record<string, number>>(KEY.consent) ?? {};
  const decision = (purpose: number) => cur[String(purpose)] ?? null;
  return {
    decision,
    face() {
      const d = decision(CONSENT_PURPOSE.face_match);
      return d === null ? 'none' : d === CONSENT_DECISION.granted ? 'granted' : 'declined';   // withdrawn counts as declined
    },
    record(purpose, d) { cur[String(purpose)] = d; writeJson(KEY.consent, cur); },
    async clear() { await SecureStore.deleteItemAsync(KEY.consent); cur = {}; },
  };
}

/** A good E01 binds a worker afresh: the last worker's PIN, lockout, unsent PIN failures and consent go. A re-activation is also
 *  the only way out of a locked PIN (FA-05). The caller checks the outbox first (decision 7). */
export async function clearWorker(consent: ConsentStore): Promise<void> {
  for (const k of [KEY.pin, KEY.pinLock, KEY.pinUnsent]) await SecureStore.deleteItemAsync(k);
  await consent.clear();
}

/** Whose punches are in the outbox. A second worker may not activate while another worker's punches wait to send. */
export const outboxOwner = {
  get: () => SecureStore.getItem(KEY.outboxStaff),
  set: (staff_ref: string) => SecureStore.setItem(KEY.outboxStaff, staff_ref),
};
