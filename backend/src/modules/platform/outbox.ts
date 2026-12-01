// Server-side transactional outbox writer. A module calls this inside its own business transaction;
// the dispatcher (history/repo.ts, role fo_history) sends the row later. Not the phone outbox (mobile/src/outbox).
import { randomUUID } from 'node:crypto';
import { OUTBOX_STATE } from '../../shared/state-codes';
import type { Tx, Uuid, Instant } from './audit';

export interface OutboxEnqueue {
  topic: string;                      // e.g. notification.push
  dedupe_key: string;                 // a retried enqueue with the same key adds nothing
  payload: Record<string, unknown>;
  created_by: Uuid;                   // staff or system actor id
  available_at?: Instant;             // omit = now
}

/** inserted=false means the dedupe_key already existed: the earlier row stays, nothing is sent twice (outbox_id is null). */
export async function enqueueOutbox(tx: Tx, o: OutboxEnqueue): Promise<{ outbox_id: Uuid | null; inserted: boolean }> {
  if (!o.topic.trim() || !o.dedupe_key.trim()) throw new Error('outbox: topic and dedupe_key required');
  const id = randomUUID();
  const r = await tx.query<{ outbox_id: Uuid }>(
    `insert into outbox (outbox_id, topic, dedupe_key, payload, available_at, attempts, created_at, created_by, state)
     values ($1::uuid, $2::text, $3::text, $4::jsonb, coalesce($5::timestamptz, now()), 0, now(), $6::uuid, $7::integer)
     on conflict (dedupe_key) do nothing
     returning outbox_id`,
    [id, o.topic, o.dedupe_key, JSON.stringify(o.payload), o.available_at ?? null, o.created_by, OUTBOX_STATE.pending],
  );
  return r.rows.length === 1 ? { outbox_id: id, inserted: true } : { outbox_id: null, inserted: false };
}
