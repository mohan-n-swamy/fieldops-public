// SSE live feed (E39), fed by Postgres LISTEN on the one feed channel. The feed is a nudge, not a log: event_log is the record.
// A missed message costs one stale screen, so there is no replay. Clients re-read on `resync` and on reconnect.
import type { FeedMessage, Scope } from '../shared/wire';
import { inScope, isUuid } from './rules';

/** The one feed channel. C12 (modules/commandcenter/feed.ts) listens on the same name. The sender is the event_log
 *  insert trigger in C01 migration 0007_s1_support.sql (this spec, "Schema request to C01"). This module only LISTENs. */
export const FEED_CHANNEL = 'fo_cc_feed';

export function parseFeed(payload: string | undefined): FeedMessage | null {
  if (!payload) return null;
  let j: any;
  try { j = JSON.parse(payload); } catch { return null; }
  if (!j || !Number.isInteger(j.seq) || typeof j.kind !== 'string' || !Number.isInteger(j.entity_type) || !isUuid(j.entity_id)) return null;
  const ref = (v: unknown) => (isUuid(v) ? v : null);
  return { seq: j.seq, kind: j.kind, entity_type: j.entity_type, entity_id: j.entity_id,
           staff_ref: ref(j.staff_ref), branch_ref: ref(j.branch_ref), post_ref: ref(j.post_ref) };
}

interface Sub { scope: Scope; write: (chunk: string) => void }
export class FeedHub {
  private subs = new Set<Sub>();

  subscribe(scope: Scope, write: (chunk: string) => void): () => void {
    const s: Sub = { scope, write };
    this.subs.add(s);
    write(': connected\n\n');
    return () => { this.subs.delete(s); };
  }

  /** Returns true when the payload was a valid message. Sends it only to subscribers whose scope holds its branch or post. */
  ingest(payload: string | undefined): boolean {
    const m = parseFeed(payload);
    if (!m) return false;
    this.send(`id: ${m.seq}\nevent: ${m.kind}\ndata: ${JSON.stringify(m)}\n\n`, s => inScope(s.scope, m));
    return true;
  }

  /** The listener connection dropped, so messages may be missed: tell every client to re-read. */
  resyncAll(): void { this.send('event: resync\ndata: {}\n\n', () => true); }

  private send(frame: string, want: (s: Sub) => boolean): void {
    for (const s of [...this.subs]) {
      if (!want(s)) continue;
      try { s.write(frame); } catch { this.subs.delete(s); }
    }
  }
  get size(): number { return this.subs.size; }
}

// The part of pg.Client used here.
export interface PgListenClient {
  query(sql: string): Promise<unknown>;
  on(ev: 'notification', cb: (m: { channel: string; payload?: string }) => void): unknown;
  on(ev: 'error' | 'end', cb: () => void): unknown;
}
/** Use a dedicated connection, not a pooled one (LISTEN lives on one session). LISTEN needs no table grant.
 *  onLost: the caller reconnects and calls startFeed again, or ends the process. */
export async function startFeed(c: PgListenClient, hub: FeedHub, onLost: () => void): Promise<void> {
  c.on('notification', m => { if (m.channel === FEED_CHANNEL) hub.ingest(m.payload); });
  const lost = () => { hub.resyncAll(); onLost(); };
  c.on('error', lost);
  c.on('end', lost);
  await c.query(`listen ${FEED_CHANNEL}`);
}
