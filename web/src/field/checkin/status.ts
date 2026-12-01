import { ATTENDANCE_EVENT_STATE } from '@backend/shared/state-codes';
import type { Direction, Instant, Uuid } from '@backend/shared/attendance-event';
import { phoneSyncLabel, type PhoneSyncLabel } from '../outbox/outboxRules';
import type { MediaRow, OutboxRow } from './types';

/** C02's five sync labels (K20): queued, sending, sent, held_for_review, refused. Declared once, in outboxRules.ts. */
export type ItemLabel = PhoneSyncLabel;
export interface StatusItem {
  event_id: Uuid; device_seq: number; direction: Direction; occurred_at: Instant;
  label: ItemLabel; state: number; reasons: number[]; code?: string;
}
export interface SyncStatus {
  headline: 'all_synced' | 'waiting_to_send' | 'waiting_for_manager' | 'needs_support';
  counts: { pending: number; inflight: number; acked: number; parked: number };
  media: { waiting: number; parked: number };
  items: StatusItem[];                    // what S07 lists: everything except events already counted
}

// An acked row the server counted (2004) has nothing left to show, so S07 does not list it.
const counted = (r: OutboxRow): boolean => r.status === 'acked' && r.last_result?.state === ATTENDANCE_EVENT_STATE.accepted;

// 2001 queued exists only on the phone (lld 4.1), so rows not yet acked report 2001.
export function syncStatus(rows: OutboxRow[], media: MediaRow[]): SyncStatus {
  const counts = { pending: 0, inflight: 0, acked: 0, parked: 0 };
  const items: StatusItem[] = [];
  for (const r of rows) {
    counts[r.status]++;
    if (counted(r)) continue;
    const l = phoneSyncLabel(r.status, r.last_result?.state ?? null);
    items.push({
      event_id: r.event_id, device_seq: r.device_seq, direction: r.payload.direction, occurred_at: r.payload.occurred_at,
      label: l, state: r.last_result?.state ?? ATTENDANCE_EVENT_STATE.queued, reasons: r.last_result?.reasons ?? [],
      ...(r.last_result?.code ? { code: r.last_result.code } : {}),
    });
  }
  const mw = media.filter(m => m.status === 'pending' || m.status === 'inflight').length;
  const mp = media.filter(m => m.status === 'parked').length;
  const headline = counts.parked + mp > 0 ? 'needs_support'
    : counts.pending + counts.inflight + mw > 0 ? 'waiting_to_send'
    : items.some(i => i.label === 'held_for_review') ? 'waiting_for_manager' : 'all_synced';
  return { headline, counts, media: { waiting: mw, parked: mp }, items };
}

export interface ReviewLine { state: 'Held' | 'Waiting' | 'Clear'; tone: 'warning' | 'success'; why: string }
/** The Check-in review row on Today. Clear only when no punch of the phone is held (2003) or still received (2002); a punch the server has not cleared never reads as Clear. */
export function reviewLine(items: StatusItem[]): ReviewLine {
  if (items.some(i => i.label === 'held_for_review')) return { state: 'Held', tone: 'warning', why: 'One of your punches is waiting for a supervisor to decide it.' };
  if (items.some(i => i.label === 'sent' && i.state === ATTENDANCE_EVENT_STATE.received)) return { state: 'Waiting', tone: 'warning', why: 'One of your punches is saved but not cleared yet. If it stays so, a supervisor decides it.' };
  return { state: 'Clear', tone: 'success', why: 'None of your punches is waiting for a supervisor.' };
}

/** True while a punch of the phone is not settled: a photo still to send, or an answer of received (2002) or held (2003). Today polls only while this holds. */
export function punchUnsettled(st: SyncStatus): boolean {
  return st.media.waiting > 0 || st.items.some(i => i.label === 'held_for_review' || (i.label === 'sent' && i.state === ATTENDANCE_EVENT_STATE.received));
}
