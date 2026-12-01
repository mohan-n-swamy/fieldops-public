import type { ApiRole, Instant, Uuid } from '@backend/shared/wire';

export interface StoredSession { token: string; expires_at: Instant; staff_ref: Uuid; role: ApiRole | null; name: string | null }
const KEY = 'fieldops-web-session';

/** The bearer token lives in memory and in sessionStorage (so a reload keeps the sign-in, a closed tab does not). */
export class SessionStore {
  private cur: StoredSession | null = null;
  private subs = new Set<() => void>();
  constructor(private storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null = safeStorage()) {
    try { const raw = storage?.getItem(KEY); if (raw) this.cur = JSON.parse(raw) as StoredSession; } catch { this.cur = null; }
  }
  get(): StoredSession | null { return this.cur; }
  token(): string | null { return this.cur?.token ?? null; }
  set(s: StoredSession): void { this.cur = s; try { this.storage?.setItem(KEY, JSON.stringify(s)); } catch { /* storage blocked: memory only */ } this.subs.forEach(f => f()); }
  clear(): void { this.cur = null; try { this.storage?.removeItem(KEY); } catch { /* ignore */ } this.subs.forEach(f => f()); }
  subscribe(f: () => void): () => void { this.subs.add(f); return () => { this.subs.delete(f); }; }
}
function safeStorage() { try { return window.sessionStorage; } catch { return null; } }
