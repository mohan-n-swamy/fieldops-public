// Non-secret key-value cache (Today cache, preferred language, browser trail metadata).
const k = (key: string) => 'fieldops.kv.' + key;

const Storage = {
  getItemSync(key: string): string | null {
    try { return globalThis.localStorage?.getItem(k(key)) ?? null; } catch { return null; }
  },
  setItemSync(key: string, v: string): void {
    try { globalThis.localStorage?.setItem(k(key), v); } catch { /* private mode */ }
  },
  removeItemSync(key: string): void {
    try { globalThis.localStorage?.removeItem(k(key)); } catch { /* private mode */ }
  },
};

export default Storage;
