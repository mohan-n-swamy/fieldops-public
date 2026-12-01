// Live feed. Postgres LISTEN/NOTIFY is a nudge, the event_log table is the truth: on every nudge the hub reads the rows after its cursor.
// A missed NOTIFY costs delay, never data. Nothing here writes to the database.
import { inScope } from './service';
import type { ActivityRow, Uuid } from './types';

/** The channel. C01 0007's event_log_feed trigger (C09's fo_feed_notify) sends on it after each event_log insert; its payload
 *  carries seq plus ids, and only seq is read here. NOTIFY is delivered at commit, so a rolled-back write sends nothing. */
export const FEED_CHANNEL = 'fo_cc_feed';
export interface Nudge { seq: number | null }
export function parseNudge(payload: string | undefined): Nudge {
  try { const j = JSON.parse(payload ?? ''); return { seq: Number.isInteger(j?.seq) ? j.seq : null }; } catch { return { seq: null }; }
}

export interface Sink { write(chunk: string): void; end(): void }
/** One Server-Sent Events frame. */
export function sseFrame(event: string, data: unknown, id?: number): string {
  return (id === undefined ? '' : `id: ${id}\n`) + `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export interface Subscriber { posts: ReadonlySet<Uuid>; branches: ReadonlySet<Uuid> }
export interface Hub {
  subscribe(sub: Subscriber, sink: Sink): () => void;
  nudge(n: Nudge): Promise<void>;
  /** The listener connection dropped: messages may be missed. Tell every client to re-read. */
  lost(): void;
  cursor(): number;
}

/** readAfter(seq, limit) returns event_log rows after seq, oldest first (repo.loadActivityAfter). */
export function createHub(readAfter: (seq: number, limit: number) => Promise<ActivityRow[]>, startSeq: number, batch = 500): Hub {
  const subs = new Map<Sink, Subscriber>();
  let cursor = startSeq; let running = false; let again = false;
  const drop = (sink: Sink) => { subs.delete(sink); };
  const send = (sink: Sink, frame: string) => { try { sink.write(frame); } catch { drop(sink); } };

  async function pump(): Promise<void> {
    if (running) { again = true; return; } // one reader at a time; a nudge during a read triggers one more read
    running = true;
    try {
      do {
        again = false;
        let rows: ActivityRow[];
        do {
          rows = await readAfter(cursor, batch);
          for (const r of rows) {
            cursor = Math.max(cursor, r.event_seq);
            if (r.kind !== 'location.updated') for (const [sink, sub] of subs) if (inScope(r, sub.posts, sub.branches)) send(sink, sseFrame('activity', r, r.event_seq));
          }
          if (rows.length > 0) for (const [sink, sub] of subs) if (rows.some(r => inScope(r, sub.posts, sub.branches))) send(sink, sseFrame('board', { reread: 'overview' }));
        } while (rows.length === batch);
      } while (again);
    } finally { running = false; }
  }
  return {
    subscribe(sub, sink) { subs.set(sink, sub); return () => drop(sink); },
    nudge: () => pump(),
    lost() { for (const [sink] of subs) send(sink, sseFrame('reset', { reread: 'all' })); },
    cursor: () => cursor,
  };
}

export interface Listener {
  query(sql: string): Promise<unknown>;
  on(ev: 'notification', fn: (m: { channel: string; payload?: string }) => void): unknown;
  on(ev: 'error' | 'end', fn: () => void): unknown;
}
/** Use a dedicated connection, not a pooled one: LISTEN lives on one session. onLost: the caller reconnects and calls startFeed again.
 *  tickMs is an engineering limit (a safety read in case a NOTIFY is missed), not a business setting. The caller passes it; there is no default. */
export async function startFeed(l: Listener, hub: Hub, onLost: () => void, tickMs: number): Promise<() => void> {
  l.on('notification', m => { if (m.channel === FEED_CHANNEL) void hub.nudge(parseNudge(m.payload)).catch(() => hub.lost()); });
  const lost = () => { clearInterval(timer); hub.lost(); onLost(); };
  l.on('error', lost); l.on('end', lost);
  await l.query(`listen ${FEED_CHANNEL}`);
  const timer = setInterval(() => { void hub.nudge({ seq: null }).catch(() => hub.lost()); }, tickMs);
  return () => clearInterval(timer);
}
