// Outbox dispatcher SQL. Runs as role fo_history, the only role with UPDATE on outbox (C01 0004). Caller owns the transaction.
// It moves state and counts attempts. It never edits topic, dedupe_key or payload. What "send" means is the caller's job.
// touchDevice and firstEventForSeq run in the sync's transaction as the sync role (fo_attendance).
import { OUTBOX_STATE } from '../../shared/state-codes';
import type { Tx, Uuid, Instant } from './types';

/** Rule 12 item 41: device.last_seen_at moves forward through C01 device_touch() (SECURITY DEFINER; device is C03's table). false = unknown device or not newer. */
export async function touchDevice(tx: Tx, device_ref: Uuid, at: Instant): Promise<boolean> {
  const r = await tx.query<{ moved: boolean }>('select device_touch($1::uuid, $2::timestamptz) as moved', [device_ref, at]);
  return r.rows[0]?.moved === true;
}

/** K16: the punch stored first under this device sequence number, other than the new one. SELECT only (C06 writes the table). */
export async function firstEventForSeq(tx: Tx, a: { device_ref: Uuid; device_seq: number; other_than: Uuid }): Promise<Uuid | null> {
  const r = await tx.query<{ event_id: Uuid }>(
    `select event_id from attendance_event where device_ref = $1::uuid and device_seq = $2::bigint and event_id <> $3::uuid
      order by received_at, event_id limit 1`, [a.device_ref, a.device_seq, a.other_than]);
  return r.rows[0]?.event_id ?? null;
}

export interface DueRow { outbox_id: Uuid; topic: string; payload: Record<string, unknown>; attempts: number }

/** Rows ready to send: pending, or failed and past their retry time. Locks them so two dispatchers never take the same row. */
export async function claimDue(tx: Tx, limit: number): Promise<DueRow[]> {
  const r = await tx.query<DueRow>(
    `select outbox_id, topic, payload, attempts from outbox
      where state in ($1::integer, $2::integer) and available_at <= now()
      order by available_at limit $3::integer for update skip locked`,
    [OUTBOX_STATE.pending, OUTBOX_STATE.failed, limit]);
  return r.rows;
}

export async function markDispatched(tx: Tx, outbox_id: Uuid): Promise<void> {
  await tx.query(`update outbox set state = $2::integer, dispatched_at = now() where outbox_id = $1::uuid`, [outbox_id, OUTBOX_STATE.dispatched]);
}

/** retry_at given: state failed, tried again after that instant. retry_at null: state parked, no automatic retry. */
export async function markFailed(tx: Tx, outbox_id: Uuid, error: string, retry_at: Instant | null): Promise<void> {
  await tx.query(
    `update outbox set state = $2::integer, attempts = attempts + 1, last_error = $3::text,
            available_at = coalesce($4::timestamptz, available_at) where outbox_id = $1::uuid`,
    [outbox_id, retry_at ? OUTBOX_STATE.failed : OUTBOX_STATE.parked, error, retry_at]);
}
