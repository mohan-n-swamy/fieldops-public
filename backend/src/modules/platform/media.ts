// Server-side media receipt (rule 11 item 3). C02 is the only writer of media_item (C01 0007), as DB role fo_history.
// The bytes go to a BlobStore the integrator passes in. Its production implementation is the storage vendor's adapter, which
// stays unwired (a vendor-only value) until Mohan names the store. This file holds no endpoint, bucket or key, and never makes up a storage_ref.
import { createHash } from 'node:crypto';
import { MEDIA_ITEM_STATE as M } from '../../shared/state-codes';
import type { Tx, Uuid } from './audit';

/** Where the bytes live. put() returns the storage_ref the row records; it must resolve only once the bytes are durable. */
export interface BlobStore {
  put(media_id: Uuid, bytes: Buffer): Promise<string>;
  /** Deletes the bytes. Absent on a store that cannot (the cloud vendor is NEEDS_LIVE_WIRE): a purge then refuses and the row stays stored. */
  remove?(media_id: Uuid, storage_ref: string): Promise<void>;
}

/** The E07 answer (C09 wire.ts MediaStored). */
export interface MediaReceipt { media_id: Uuid; state: number; stored_sha256: string; matches: boolean }

/** The server holds the bytes: a media_item row in 5002 stored, 5003 held or 5004 archived. 5005 purged keeps only the stub. */
export const STORED_STATES: readonly number[] = [M.stored, M.held, M.archived];

export async function isStored(tx: Tx, media_ref: Uuid): Promise<boolean> {
  const r = await tx.query('select 1 from media_item where media_id = $1 and state = any($2::int[])', [media_ref, STORED_STATES]);
  return r.rows.length > 0;
}

/**
 * E11/E12 ownership. media_item.staff_ref is the UPLOADER (the session that sent E07), not the person pictured: the enroller's phone uploads a worker's photos.
 * So the rule is: uploaded by the actor who attaches it or by the person being enrolled, and not already bound to another person's document, face reference or punch.
 */
export async function mediaFitsPerson(tx: Tx, media_ref: Uuid, a: { staff_ref: Uuid; actor_id: Uuid }): Promise<boolean> {
  const r = await tx.query(
    `select 1 from media_item m where m.media_id = $1 and m.staff_ref = any($2::uuid[])
        and not exists (select 1 from document x where x.media_ref = m.media_id and x.owner_ref <> $3)
        and not exists (select 1 from face_template x where x.selfie_media_ref = m.media_id and x.staff_ref <> $3)
        and not exists (select 1 from attendance_event x where x.selfie_media_ref = m.media_id and x.staff_ref <> $3)`,
    [media_ref, [a.staff_ref, a.actor_id], a.staff_ref]);
  return r.rows.length > 0;
}

/**
 * E07: store one file the phone uploaded. Runs as fo_history in the caller's transaction. Idempotent on media_id: a repeat returns
 * the row already stored and puts nothing. The bytes must hash to the sha256 the phone sent; a mismatch stores nothing and answers
 * 5001 queued, so the phone keeps the file and sends it again.
 */
export async function receiveMedia(tx: Tx, blobs: BlobStore, a: { media_id: Uuid; staff_ref: Uuid; sha256: string; bytes: Buffer }): Promise<MediaReceipt> {
  if (a.bytes.length === 0) throw new Error('media: empty body');
  await tx.query('select pg_advisory_xact_lock(hashtextextended($1::text, 0))', [`media:${a.media_id}`]);
  const sent = a.sha256.toLowerCase();
  const prior = (await tx.query<{ state: number; h: string }>(
    `select state, encode(content_sha256, 'hex') as h from media_item where media_id = $1`, [a.media_id])).rows[0];
  if (prior) return { media_id: a.media_id, state: prior.state, stored_sha256: prior.h, matches: prior.h === sent };
  const got = createHash('sha256').update(a.bytes).digest();
  const hex = got.toString('hex');
  if (hex !== sent) return { media_id: a.media_id, state: M.queued, stored_sha256: hex, matches: false };
  const storage_ref = await blobs.put(a.media_id, a.bytes);
  if (!storage_ref.trim()) throw new Error('media: the blob store returned no storage_ref');
  await tx.query(
    `insert into media_item (media_id, staff_ref, content_sha256, size_bytes, storage_ref, created_at, created_by, state)
     values ($1, $2, $3, $4, $5, now(), $2, $6)`,
    [a.media_id, a.staff_ref, got, a.bytes.length, storage_ref, M.stored]);
  return { media_id: a.media_id, state: M.stored, stored_sha256: hex, matches: true };
}

/**
 * Retention and erasure (ADM-19): delete the bytes, then move the row to 5005 purged (the stub stays). Runs as fo_history. Refuses, and changes nothing, for a
 * row that is held (5003), already purged, missing, or when the store cannot delete: a request must not be marked done while a file is still on disk.
 */
export async function purgeMedia(tx: Tx, blobs: BlobStore, media_id: Uuid): Promise<'purged' | 'already' | 'held' | 'not_found' | 'store_cannot_delete'> {
  await tx.query('select pg_advisory_xact_lock(hashtextextended($1::text, 0))', [`media:${media_id}`]);
  const r = (await tx.query<{ state: number; storage_ref: string }>('select state, storage_ref from media_item where media_id = $1 for update', [media_id])).rows[0];
  if (!r) return 'not_found';
  if (r.state === M.purged) return 'already';
  if (r.state === M.held) return 'held';
  if (!blobs.remove) return 'store_cannot_delete';
  await blobs.remove(media_id, r.storage_ref);
  await tx.query('update media_item set state = $2 where media_id = $1', [media_id, M.purged]);
  return 'purged';
}
