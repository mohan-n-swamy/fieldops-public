// Pure phone-outbox rules. No Expo imports, so they run under plain vitest.
import { ATTENDANCE_EVENT_STATE as ES } from '@backend/shared/state-codes';

export type SyncStatus = 'accepted' | 'pending_approval' | 'received_awaiting_media' | 'rejected_invalid';
export interface SyncResult { event_id: string | null; status: SyncStatus; duplicate?: boolean }
/** The phone outbox row status (column outbox.status). */
export type OutboxStatus = 'pending' | 'inflight' | 'acked' | 'parked';

// K20: the five labels the today screen (FA-01) and the sync sheet (S07) show. A label is derived on the phone from the outbox
// status and the server state in last_result; it is never stored or sent, so it is a word, not a state code (E1 covers stored states).
export type PhoneSyncLabel = 'queued' | 'sending' | 'sent' | 'held_for_review' | 'refused';
export const PHONE_SYNC_WORD: Record<PhoneSyncLabel, string> = {
  queued: 'Queued', sending: 'Sending', sent: 'Sent', held_for_review: 'Held for review', refused: 'Refused',
};
/**
 * pending: queued (2001 lives only on the phone). inflight: sending. parked (rejected_invalid, never stored): refused.
 * acked: 2003 held for review; 2005 declined is refused; 2002 received, 2004 accepted, 2006 superseded or no state: sent.
 */
export function phoneSyncLabel(status: OutboxStatus, state: number | null): PhoneSyncLabel {
  if (status === 'pending') return 'queued';
  if (status === 'inflight') return 'sending';
  if (status === 'parked') return 'refused';
  if (state === ES.pending_approval) return 'held_for_review';
  if (state === ES.declined) return 'refused';
  return 'sent';
}

// lld 9.4: every status except rejected_invalid is an ack. Nothing is deleted before an ack.
export function statusAfterResult(r: Pick<SyncResult, 'status'>): 'acked' | 'parked' {
  return r.status === 'rejected_invalid' ? 'parked' : 'acked';
}

// device_seq only goes up (lld 3.7). Taking the larger of both stores means a crash between the
// outbox write and the secure-store write can never reuse a number.
export function nextSeq(secureSeq: number | null, outboxMax: number | null): number {
  return Math.max(secureSeq ?? 0, outboxMax ?? 0) + 1;
}

// Open setting key sync_backoff (no value in the reference). The lld gives no shape. Assumed: a ladder of delays in ms
// by attempt index, the last value repeats. Mohan confirms the shape (open question 3). null = no automatic retry timer;
// the caller then retries only on app foreground or a connectivity change.
export function nextDelayMs(attempts: number, backoff: number[] | null): number | null {
  if (!backoff || backoff.length === 0) return null;
  return backoff[Math.min(Math.max(attempts, 0), backoff.length - 1)] ?? null; // ?? null: noUncheckedIndexedAccess (C13)
}
