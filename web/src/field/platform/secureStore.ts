// Session, PIN hash, and device-key storage.
// Inside android-shell APK: stored in private Android SharedPreferences via FieldOpsAndroid.
// In browser/PWA/Playwright: stored in localStorage under fieldops.secure.<key> (preserves phonecheck compatibility).
import { androidBridge } from './bridge';

const k = (key: string) => 'fieldops.secure.' + key;

export function getItem(key: string): string | null {
  const br = androidBridge();
  if (br) {
    try { return br.secureGet(key); } catch { return null; }
  }
  try { return globalThis.localStorage?.getItem(k(key)) ?? null; } catch { return null; }
}

export function setItem(key: string, v: string): void {
  const br = androidBridge();
  if (br) {
    try {
      br.secureSet(key, v);
      if (key === 'fieldops.session') {
        const parsed = JSON.parse(v) as { session_token?: string };
        if (parsed.session_token) br.updateSessionToken(parsed.session_token);
      }
      return;
    } catch { /* fall through */ }
  }
  try { globalThis.localStorage?.setItem(k(key), v); } catch { /* private mode */ }
}

export const getItemAsync = async (key: string): Promise<string | null> => getItem(key);
export const setItemAsync = async (key: string, v: string): Promise<void> => setItem(key, v);

export async function deleteItemAsync(key: string): Promise<void> {
  const br = androidBridge();
  if (br) {
    try {
      br.secureDelete(key);
      if (key === 'fieldops.session') br.updateSessionToken('');
      return;
    } catch { /* fall through */ }
  }
  try { globalThis.localStorage?.removeItem(k(key)); } catch { /* ignore */ }
}
