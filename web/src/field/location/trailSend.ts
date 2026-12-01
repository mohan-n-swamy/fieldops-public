// Sending the buffered points (E122). One function, used by the app (compose.ts) and by the background task (native/task.ts), so a phone with no screen still sends.
// Pure over an injected store and post: no Expo import, so vitest runs it. Points leave the buffer only when the server has answered for them (stored, duplicate or refused).
import type { LocationPointIn } from '@backend/shared/wire';
import { TRAIL_BATCH_MAX, sendVerdict, trailBackoffMs, type ServerStop } from './trailRules';

export interface SendStore {
  list(limit: number): LocationPointIn[];
  remove(recorded_at: string[]): void;
  clear(): void;
  setServerStop(v: ServerStop): void;
  /** Take the send lease until `untilMs`. false: another sender (app or task) holds it. */
  lock(nowMs: number, untilMs: number): boolean;
  unlock(): void;
  sendState(): { failures: number; next_at: number };
  setSendState(s: { failures: number; next_at: number; at: number; ok: boolean; status: number | null }): void;
}
export type SendOutcome = 'nothing' | 'busy' | 'backoff' | 'sent' | 'retry' | 'stopped';
const LEASE_MS = 90_000;
const MAX_BATCHES = 10;

/** force: skip the backoff wait (a punch, a reconnect, the app coming to the front). The task and the timer pass false. */
export async function sendTrail(store: SendStore, post: (body: { device_sent_at: string; points: LocationPointIn[] }) => Promise<{ status: number; json: unknown }>,
  nowMs: () => number, force: boolean): Promise<SendOutcome> {
  const st = store.sendState();
  if (!force && nowMs() < st.next_at) return 'backoff';
  if (store.list(1).length === 0) return 'nothing';
  if (!store.lock(nowMs(), nowMs() + LEASE_MS)) return 'busy';
  try {
    let any = false;
    for (let i = 0; i < MAX_BATCHES; i++) {
      const points = store.list(TRAIL_BATCH_MAX);
      if (points.length === 0) break;
      let res: { status: number; json: unknown } | null = null;
      try { res = await post({ device_sent_at: new Date(nowMs()).toISOString(), points }); } catch { res = null; }
      const v = sendVerdict(res?.status ?? null, res?.json);
      if (v.kind === 'retry') {
        const failures = st.failures + 1;
        store.setSendState({ failures, next_at: nowMs() + trailBackoffMs(failures), at: nowMs(), ok: false, status: res?.status ?? null });
        return 'retry';
      }
      store.remove(points.map(p => p.recorded_at));
      any = true;
      if (v.kind === 'done' && v.stop !== null) { store.setServerStop(v.stop); store.clear(); store.setSendState({ failures: 0, next_at: 0, at: nowMs(), ok: true, status: 200 }); return 'stopped'; }
    }
    if (any) store.setSendState({ failures: 0, next_at: 0, at: nowMs(), ok: true, status: 200 });
    return any ? 'sent' : 'nothing';
  } finally { store.unlock(); }
}
