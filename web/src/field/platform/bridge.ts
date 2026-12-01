// Native bridge contract injected by android-shell (MainActivity.kt) ONLY on the configured server origin.
// Absent in desktop browsers, iPhone Safari PWAs, and Playwright harnesses — every caller falls back cleanly.

export interface NativeDeviceInfo {
  osName: 'Android';
  osVersion: string | null;
  modelName: string | null;
  appVersion: string;
  isDevice: boolean;
  rooted: boolean;
}

export interface NativeTrailState {
  perm: 'always' | 'while_in_use' | 'denied' | 'unavailable';
  gpsOn: boolean;
  batteryExempt: boolean;
  running: boolean;
  waiting: number;
  lastAt: string | null;
  startedAt: string | null;
  serverStop: 'retention_not_set' | 'consent_missing' | null;
  lastSendAt: string | null;
  lastSendOk: boolean | null;
  lastError: string | null;
}

export interface NativeFix {
  lat: number;
  lng: number;
  accuracy: number | null;
  timestamp: number;
  mocked: boolean;
}

export interface FieldOpsAndroidBridge {
  getDeviceInfo(): string;
  secureGet(key: string): string | null;
  secureSet(key: string, value: string): void;
  secureDelete(key: string): void;
  startTrail(configJson: string): string;
  stopTrail(clearBuffer: boolean): void;
  updateSessionToken(sessionToken: string): void;
  getTrailState(): string;
  clearTrailBuffer(): void;
  getCurrentFix(): string;
  requestLocationAlways(): void;
  openLocationSettings(): void;
  openAppSettings(): void;
  requestBatteryExemption(): void;
  getPushToken(): string | null;
}

export interface RuntimePhoneCfg {
  baseUrl: string;
  timeoutMs: number;
  pinLength: number;
  appVersion: string;
  defaultPhone?: boolean;
}

declare global {
  interface Window {
    FieldOpsAndroid?: FieldOpsAndroidBridge;
    __FIELDOPS_PHONE_CFG__?: Partial<RuntimePhoneCfg>;
  }
}

export function androidBridge(): FieldOpsAndroidBridge | null {
  if (typeof window === 'undefined') return null;
  return window.FieldOpsAndroid ?? null;
}

export function runtimePhoneConfig(): RuntimePhoneCfg {
  const winCfg = typeof window !== 'undefined' ? window.__FIELDOPS_PHONE_CFG__ : undefined;
  const envProc = typeof process !== 'undefined' ? process.env : undefined;
  const metaEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
  const origin = typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null'
    ? window.location.origin
    : '';
  const baseUrl = winCfg?.baseUrl
    ?? metaEnv?.VITE_API_BASE_URL
    ?? envProc?.EXPO_PUBLIC_API_BASE_URL
    ?? origin;
  const timeoutRaw = winCfg?.timeoutMs
    ?? Number(metaEnv?.VITE_HTTP_TIMEOUT_MS ?? envProc?.EXPO_PUBLIC_HTTP_TIMEOUT_MS ?? (origin ? 45000 : 0));
  const pinRaw = winCfg?.pinLength
    ?? Number(metaEnv?.VITE_PIN_LENGTH ?? envProc?.EXPO_PUBLIC_PIN_LENGTH ?? 6);
  let appVersion = winCfg?.appVersion ?? metaEnv?.VITE_APP_VERSION ?? '0.3.0';
  const br = androidBridge();
  if (br) {
    try {
      const info = JSON.parse(br.getDeviceInfo()) as Partial<NativeDeviceInfo>;
      if (info.appVersion) appVersion = info.appVersion;
    } catch { /* ignore */ }
  }
  return { baseUrl, timeoutMs: timeoutRaw, pinLength: pinRaw, appVersion, defaultPhone: winCfg?.defaultPhone };
}
