// The one list of event_log kinds (K07) and the plain word each shows as in the events log (CC-04). C02 owns the list.
// A writer adds its kind here before it writes it. appendEventLog does not refuse an unlisted kind; eventWord then shows the kind itself.
import { DIRECTION, FALLBACK_REASON } from '../../shared/state-codes';

export interface EventKind { word: string; writer: string; written_in_s1: boolean; note?: string }

export const EVENT_KINDS = {
  'attendance.received': { word: 'Punch received', writer: 'C02 sync', written_in_s1: true },
  'attendance.accepted': { word: 'Punch counted', writer: 'C02 sync', written_in_s1: true,
    note: 'eventWord uses payload.direction: Check-in, Check-in with PIN, Check-out, Break started, Break ended' },
  'attendance.needs_approval': { word: 'Punch held for review', writer: 'C02 sync', written_in_s1: true },
  'attendance.adjustment': { word: 'Punch after day close', writer: 'C02 sync', written_in_s1: true },
  'exception.created': { word: 'Exception raised', writer: 'C07 day ledger', written_in_s1: true,
    note: 'a late check-in would be kind 2 late_login, whose raiser is not in slice 1' },
  'exception.closed': { word: 'Exit ended', writer: 'attendance trail', written_in_s1: true,
    note: 'R10: an exit from the post area ended (back inside, a break started, or check-out). Payload {kind, live: false}; exception.created carries live for an exit still open. No coordinate.' },
  'exception.moved': { word: 'Exception updated', writer: 'C07 day ledger', written_in_s1: true },
  'day_close.created': { word: 'Day close started', writer: 'C07 day ledger', written_in_s1: true },
  'day_close.moved': { word: 'Day close updated', writer: 'C07 day ledger', written_in_s1: true },
  'onboarding.created': { word: 'Enrolment started', writer: 'C05 onboarding', written_in_s1: true },
  'onboarding.moved': { word: 'Enrolment updated', writer: 'C05 onboarding', written_in_s1: true },
  'report_run.created': { word: 'Report run', writer: 'C17 reporting', written_in_s1: true },
  'report_run.moved': { word: 'Report updated', writer: 'C17 reporting', written_in_s1: true },
  'privacy.changed': { word: 'Privacy record updated', writer: 'privacy', written_in_s1: true, note: 'a request, hold or retention run moved; ADM-19 refreshes on it' },
  'location.updated': { word: 'Location updated', writer: 'attendance trail', written_in_s1: true,
    note: 'R10: a nudge that a person\'s last point changed, at most once a minute per person (TRAIL_FEED_MIN_S). Not a line of the events log; the map and board re-read. No coordinate in the payload.' },
  'presence.offline': { word: 'Went offline', writer: 'none', written_in_s1: false,
    note: 'offline is read from device.last_seen_at and offline_after_s (C12); no event row is written' },
  'geo.left_area': { word: 'Left post area', writer: 'none', written_in_s1: false,
    note: 'needs a location trail between punches (owner question O01); a punch outside the fence is held for review instead' },
  'geo.back_in_area': { word: 'Back in post area', writer: 'none', written_in_s1: false, note: 'same as geo.left_area' },
  'task.done': { word: 'Task completed', writer: 'none', written_in_s1: false, note: 'tasks are not built in slice 1' },
  'incident.reported': { word: 'Incident reported', writer: 'none', written_in_s1: false, note: 'incidents are not built in slice 1' },
} as const satisfies Record<string, EventKind>;
export type EventKindName = keyof typeof EVENT_KINDS;

// A check-in made with the PIN because the face check could not be used (lld 4.2 fallback_reason 1, 2, 3). 4 role_exempt is a plain check-in.
const PIN_FALLBACK: readonly number[] = [FALLBACK_REASON.face_fail, FALLBACK_REASON.face_unavailable, FALLBACK_REASON.consent_declined];

/** The word one event_log row shows as. An unlisted kind shows as its own name, so nothing is hidden. */
export function eventWord(kind: string, payload: unknown): string {
  const p = (payload !== null && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
  if (kind === 'attendance.accepted') {
    if (p.direction === DIRECTION.in) return PIN_FALLBACK.includes(p.fallback_reason as number) ? 'Check-in with PIN' : 'Check-in';
    if (p.direction === DIRECTION.out) return 'Check-out';
    if (p.direction === DIRECTION.break_start) return 'Break started';
    if (p.direction === DIRECTION.break_end) return 'Break ended';
  }
  return (EVENT_KINDS as Record<string, EventKind>)[kind]?.word ?? kind;
}
