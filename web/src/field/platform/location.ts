// Location adapter: delegates background foreground-service tracking + mock-location detection to window.FieldOpsAndroid
// when running inside the Android shell APK, and falls back to navigator.geolocation + timer in browser/PWA/Playwright.
import { androidBridge, runtimePhoneConfig, type NativeFix, type NativeTrailState } from './bridge';
import * as SecureStore from './secureStore';
import { run } from './taskManager';

export const Accuracy = { High: 4, Balanced: 3 } as const;

type PermRes = { granted: boolean; status: 'granted' | 'denied'; canAskAgain?: boolean };
type Pos = { coords: { latitude: number; longitude: number; accuracy: number | null }; timestamp: number; mocked?: boolean };

function readNativeTrail(): NativeTrailState | null {
  const br = androidBridge();
  if (!br) return null;
  try { return JSON.parse(br.getTrailState()) as NativeTrailState; } catch { return null; }
}

const webPerm = (): PermRes => {
  const granted = typeof navigator !== 'undefined' && 'geolocation' in navigator;
  return { granted, status: granted ? 'granted' : 'denied' };
};

export async function getForegroundPermissionsAsync(): Promise<PermRes> {
  const n = readNativeTrail();
  if (n) {
    const granted = n.perm === 'always' || n.perm === 'while_in_use';
    return { granted, status: granted ? 'granted' : 'denied' };
  }
  return webPerm();
}

export async function getBackgroundPermissionsAsync(): Promise<PermRes> {
  const n = readNativeTrail();
  if (n) {
    const granted = n.perm === 'always';
    return { granted, status: granted ? 'granted' : 'denied' };
  }
  return webPerm();
}

export async function requestForegroundPermissionsAsync(): Promise<PermRes> {
  if (androidBridge()) return getForegroundPermissionsAsync();
  return webPerm();
}

export async function requestBackgroundPermissionsAsync(): Promise<PermRes> {
  const br = androidBridge();
  if (br) {
    try { br.requestLocationAlways(); } catch { /* ignore */ }
    return getBackgroundPermissionsAsync();
  }
  return webPerm();
}

export async function hasServicesEnabledAsync(): Promise<boolean> {
  const n = readNativeTrail();
  if (n) return n.gpsOn;
  return true;
}

export function getCurrentPositionAsync(_o?: unknown): Promise<Pos> {
  const br = androidBridge();
  if (br) {
    try {
      const raw = br.getCurrentFix();
      if (raw) {
        const f = JSON.parse(raw) as NativeFix | null;
        if (f && typeof f.lat === 'number' && typeof f.lng === 'number' && Date.now() - f.timestamp < 60_000) {
          return Promise.resolve({ coords: { latitude: f.lat, longitude: f.lng, accuracy: f.accuracy }, timestamp: f.timestamp, mocked: f.mocked === true });
        }
      }
    } catch { /* fall back to WebView geolocation */ }
  }
  return new Promise<Pos>((res, rej) =>
    navigator.geolocation.getCurrentPosition(
      p => res({ coords: { latitude: p.coords.latitude, longitude: p.coords.longitude, accuracy: p.coords.accuracy }, timestamp: p.timestamp, mocked: false }),
      rej,
      { enableHighAccuracy: true, timeout: 15000 },
    ));
}

const timers = new Map<string, ReturnType<typeof setInterval>>();

export async function hasStartedLocationUpdatesAsync(task: string): Promise<boolean> {
  const n = readNativeTrail();
  if (n) return n.running;
  return timers.has(task);
}

export async function stopLocationUpdatesAsync(task: string): Promise<void> {
  const br = androidBridge();
  if (br) {
    try { br.stopTrail(false); } catch { /* ignore */ }
  }
  const t = timers.get(task);
  if (t !== undefined) clearInterval(t);
  timers.delete(task);
}

export interface LocationUpdateOptions {
  accuracy?: number;
  timeInterval?: number;
  distanceInterval?: number;
  deferredUpdatesInterval?: number;
  deferredUpdatesDistance?: number;
  showsBackgroundLocationIndicator?: boolean;
  pausesUpdatesAutomatically?: boolean;
  foregroundService?: { notificationTitle?: string; notificationBody?: string; killServiceOnDestroy?: boolean };
}

export async function startLocationUpdatesAsync(task: string, o: LocationUpdateOptions): Promise<void> {
  const br = androidBridge();
  if (br) {
    const cfg = runtimePhoneConfig();
    let sessionToken = '';
    try {
      const s = SecureStore.getItem('fieldops.session');
      if (s) sessionToken = (JSON.parse(s) as { session_token?: string }).session_token ?? '';
    } catch { /* ignore */ }
    const res = br.startTrail(JSON.stringify({
      apiBaseUrl: cfg.baseUrl,
      sessionToken,
      captureEveryS: Math.max(5, Math.round((o.timeInterval ?? 60000) / 1000)),
      distanceM: o.distanceInterval ?? 0,
    }));
    if (res !== 'started') throw new Error(res || 'unavailable');
    return;
  }
  await stopLocationUpdatesAsync(task);
  const tick = () => {
    void getCurrentPositionAsync().then(
      p => run(task, { locations: [{ ...p, timestamp: Date.now() }] }),
      () => undefined,
    );
  };
  timers.set(task, setInterval(tick, o.timeInterval ?? 60000));
  tick();
}
