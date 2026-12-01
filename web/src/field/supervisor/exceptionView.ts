// SUP-02 rules (A1): which evidence rows a kind shows, and which server call each of the three buttons makes. Pure.
// The server decides every rule; this only maps the mock's Approve, Fix and Reject onto the actions the server offers for the kind.
import { CHECK_REASON, CORRECTION_KIND, EXCEPTION_KIND } from '@backend/shared/state-codes';
import type { CorrectionQueueRow, ExceptionDetail, QueueAction, ResolveBody, StaffCardView } from '@backend/shared/wire';
import { actionAllowed } from '@backend/modules/dayledger/queue/actions';

export type Button = 'approve' | 'fix' | 'reject';
export type Outcome = 'mark_coming' | 'mark_excused' | 'mark_absent';
export type Plan =
  | { via: 'queue'; action: QueueAction; correction?: ResolveBody['correction'] }
  | { via: 'correction'; correction_id: string; decision: 'approve' | 'reject' };

/** The mock's means line under the buttons, per kind. */
export const MEANS: Record<number, string> = {
  [EXCEPTION_KIND.late_login]: 'After the call, pick the outcome. Approve closes the item with that outcome. Fix records a check-in time instead. Reject dismisses an item raised in error. Each adds an entry with the reason.',
  [EXCEPTION_KIND.missed_punch]: 'Approve accepts the time the staff member asked for. Fix enters a different time. Reject refuses the request. Each adds an entry with the reason; the original punch stays.',
  [EXCEPTION_KIND.failed_check]: 'Approve or Reject the punch with a reason. Fix records a corrected time. Each adds a decision entry; the original punch stays.',
};
export const FIX_LABEL: Record<number, string> = {
  [EXCEPTION_KIND.late_login]: 'Corrected check-in time', [EXCEPTION_KIND.missed_punch]: 'Corrected check-out time', [EXCEPTION_KIND.failed_check]: 'Corrected punch time',
};
const FIX_KIND: Record<number, 1 | 2 | 3> = { [EXCEPTION_KIND.late_login]: CORRECTION_KIND.add_missed_in, [EXCEPTION_KIND.missed_punch]: CORRECTION_KIND.add_missed_out, [EXCEPTION_KIND.failed_check]: CORRECTION_KIND.change_time, [EXCEPTION_KIND.late_sync_after_close]: CORRECTION_KIND.add_missed_in };

/** Which of Approve, Fix, Reject a kind shows. Fix needs apply_correction on the kind; Approve needs an outcome, a held punch or a waiting request. */
export function buttonsFor(kind: number, waiting: CorrectionQueueRow | null): Button[] {
  const out: Button[] = [];
  if (kind === EXCEPTION_KIND.late_login || kind === EXCEPTION_KIND.failed_check || (kind === EXCEPTION_KIND.missed_punch && waiting)) out.push('approve');
  if (actionAllowed('apply_correction', kind) && FIX_KIND[kind] !== undefined) out.push('fix');
  out.push('reject');
  return out;
}

/** The call a button makes. null: the button cannot act yet (late item without an outcome, Fix without a time). */
export function planFor(kind: number, b: Button, o: { outcome: Outcome | null; fixAt: string | null; waiting: CorrectionQueueRow | null }): Plan | null {
  if (b === 'fix') return o.fixAt && FIX_KIND[kind] !== undefined ? { via: 'queue', action: 'apply_correction', correction: { kind: FIX_KIND[kind]!, proposed_value: { effective_at: o.fixAt } } } : null;
  if (kind === EXCEPTION_KIND.missed_punch && o.waiting) return { via: 'correction', correction_id: o.waiting.correction_id, decision: b === 'approve' ? 'approve' : 'reject' };
  if (b === 'reject') return { via: 'queue', action: kind === EXCEPTION_KIND.failed_check ? 'decline_event' : 'dismiss' };
  if (kind === EXCEPTION_KIND.late_login) return o.outcome ? { via: 'queue', action: o.outcome } : null;
  return kind === EXCEPTION_KIND.failed_check ? { via: 'queue', action: 'approve_event' } : null;
}

export type Evidence = Array<[string, string, boolean?]>;
const ev = (d: ExceptionDetail | null, k: string): unknown => d?.event?.[k];
const num = (v: unknown): number | null => (typeof v === 'number' ? v : null);
const DIRECTION_WORD: Record<number, string> = { 1: 'Check-in', 2: 'Check-out', 3: 'Break start', 4: 'Break end' };   // the E16 item direction; unknown is just "Punch"
const rel = (n: number) => (n === 0 ? 'on start' : n > 0 ? `${n} min after start` : `${-n} min before start`);

/** The Time, Location, Face check, Device, Request and Source rows. What the server did not send is left out, never guessed. */
export function evidenceFor(kind: number, d: ExceptionDetail | null, card: StaffCardView | null, o: { late_minutes: number | null; waiting: CorrectionQueueRow | null; hhmm: (iso: string) => string; lastSeen: (iso: string) => string; startDelta: number | null; direction?: number | null }): Evidence {
  const rows: Evidence = [];
  const at = ev(d, 'effective_at');
  if (kind === EXCEPTION_KIND.late_login) {
    rows.push(['Time', o.late_minutes !== null ? `No check-in yet. ${o.late_minutes} min past shift start` : 'No check-in yet', true], ['Location', 'No position: no punch received']);
  } else if (kind === EXCEPTION_KIND.missed_punch) {
    rows.push(['Time', 'Check-in recorded. No check-out', true]);
  } else if (typeof at === 'string') {
    // "min after start" compares with the shift start, so it fits a check-in only
    rows.push(['Time', `${DIRECTION_WORD[o.direction ?? 0] ?? 'Punch'} ${o.hhmm(at)}${o.startDelta !== null && o.direction === 1 ? `, ${rel(o.startDelta)}` : ''}`]);
  }
  const inside = ev(d, 'geo_inside'), dist = num(ev(d, 'geo_distance_m')), rad = num(ev(d, 'geo_radius_m'));
  if (kind !== EXCEPTION_KIND.late_login && kind !== EXCEPTION_KIND.missed_punch && (typeof inside === 'boolean' || dist !== null))
    rows.push(['Location', `${inside === false ? 'Outside' : 'Inside'} the post area.${dist !== null ? ` ${dist} m from the centre` : ''}${rad !== null ? `, radius ${rad} m` : ''}`, inside === false]);
  if (kind === EXCEPTION_KIND.failed_check) {
    const reasons = (ev(d, 'check_reasons') as number[] | undefined) ?? [];
    const score = num(ev(d, 'face_score'));
    if (reasons.includes(CHECK_REASON.settings_missing)) rows.push(['Check', 'Settings were missing when the punch was made, so it could not be checked', true]);
    if (reasons.includes(CHECK_REASON.face_unavailable_required)) rows.push(['Face check', 'Could not run. The PIN was used', true]);
    else if (reasons.includes(CHECK_REASON.face_fail)) rows.push(['Face check', 'Did not match the enrolled face', true]);
    else if (score !== null) rows.push(['Face check', 'Matched']);
  }
  if (card) rows.push(['Device', !card.device ? 'No phone registered' : card.device.new_phone ? 'New phone, not yet registered' : `Registered phone${card.device.last_seen_at ? `, last seen ${o.lastSeen(card.device.last_seen_at)}` : ''}`, !card.device || card.device.new_phone]);
  if (o.waiting) rows.push(['Request', `Staff member asked to add ${o.waiting.kind === CORRECTION_KIND.add_missed_out ? 'check-out' : 'a punch'}${o.waiting.proposed_value?.effective_at ? ` ${o.hhmm(o.waiting.proposed_value.effective_at)}` : ''}. Their reason: ${o.waiting.reason_text}`, true]);
  rows.push(['Source', kind === EXCEPTION_KIND.late_login ? 'Raised by the system at the late threshold' : kind === EXCEPTION_KIND.missed_punch ? 'Raised by the system after the shift ended' : 'Raised by the system from the punch check']);
  return rows;
}
