// D-LOC (Mohan, 2026-11-12): location is continuous through the shift for every field role. It starts at check-in (accepted or held), pauses on a break,
// resumes at break end, stops at check-out and at sign-out, and never runs without the location-trail consent. Pure rules (A1): no Expo, no clock read.
import type { LocationBatchResult, LocationPointIn } from '@backend/shared/wire';
import type { DutyState } from '../checkin/today';

// Why these numbers (one line each):
/** A setting of 1 s would flatten the battery; the server asks 60 s. The phone never goes faster than this. */
export const TRAIL_MIN_EVERY_S = 5;
/** E05 sends null with no shift today (a mobile role); the seeded org default is 60 s. Only used when the server says nothing. */
export const TRAIL_FALLBACK_EVERY_S = 60;
/** No distance filter: a worker standing still must still send a point, or the board reads "location lost" after location_stale_after_min. Battery is saved by the interval instead. */
export const TRAIL_DISTANCE_M = 0;
/** High, not Balanced. On Android, Balanced asks the fused provider for PRIORITY_BALANCED_POWER_ACCURACY, which is wifi and cell towers: the Oppo trial stored two points at exactly 100 m.
 *  High is PRIORITY_HIGH_ACCURACY (GPS). With the server subtracting the accuracy from the distance, a 100 m fix says "inside" too often and "outside" never. */
export const TRAIL_ACCURACY = 'high' as const;
/** No point for this many capture intervals while on duty is a problem the worker is told about. */
export const TRAIL_STALL_INTERVALS = 3;
/** E122 takes at most 200 points per call. */
export const TRAIL_BATCH_MAX = 200;
/** A phone offline for a day keeps at most this many points (about 33 h at 60 s); the oldest go first. The server refuses older_than_retention anyway. */
export const TRAIL_QUEUE_CAP = 2000;
/** iOS ignores timeInterval and can deliver faster; a point closer than 80% of the interval to the last kept one is dropped. */
export const TRAIL_THIN = 0.8;

export const captureEveryS = (fromServer: number | null | undefined): number =>
  Math.max(TRAIL_MIN_EVERY_S, Number.isFinite(fromServer) && (fromServer as number) > 0 ? Math.round(fromServer as number) : TRAIL_FALLBACK_EVERY_S);

export type ServerStop = 'retention_not_set' | 'consent_missing';
export interface TrailFacts { signed_in: boolean; field_role: boolean; duty: DutyState; consent: boolean; server_stop: ServerStop | null }
export type TrailWhy = 'recording' | 'on_break' | 'off_shift' | 'no_consent' | 'server_not_set' | 'server_no_consent' | 'not_field_role';
export interface TrailPlan { action: 'run' | 'pause' | 'stop'; why: TrailWhy }

/** The one rule for start, pause, resume and stop. `run` starts or keeps the native task, `pause` and `stop` end it (pause keeps the queue and the shift). */
export function trailPlan(f: TrailFacts): TrailPlan {
  if (!f.signed_in || !f.field_role) return { action: 'stop', why: 'not_field_role' };
  if (!f.consent) return { action: 'stop', why: 'no_consent' };
  if (f.server_stop === 'retention_not_set') return { action: 'stop', why: 'server_not_set' };
  if (f.server_stop === 'consent_missing') return { action: 'stop', why: 'server_no_consent' };
  if (f.duty === 'off') return { action: 'stop', why: 'off_shift' };
  if (f.duty === 'on_break') return { action: 'pause', why: 'on_break' };
  return { action: 'run', why: 'recording' };
}

/** Keep a fix only if it is at least TRAIL_THIN of an interval after the last kept one. */
/** A fix dated more than this far ahead of the phone clock is not kept: it would hold back every real fix until that date. */
export const TRAIL_FUTURE_MS = 5 * 60_000;
export const keepFix = (lastKeptMs: number | null, atMs: number, everyS: number, nowMs: number = Date.now()): boolean =>
  atMs <= nowMs + TRAIL_FUTURE_MS && (lastKeptMs === null || atMs - lastKeptMs >= everyS * 1000 * TRAIL_THIN);

export interface FixIn { lat: number; lng: number; accuracy: number | null | undefined; timestamp: number; mocked?: boolean }
const e6 = (deg: number) => Math.round(deg * 1_000_000);
/** A native fix as the E122 point. A fix with a non-finite or out-of-range coordinate is null (it would be refused invalid_point). */
export function toPoint(f: FixIn): LocationPointIn | null {
  if (![f.lat, f.lng, f.timestamp].every(Number.isFinite) || Math.abs(f.lat) > 90 || Math.abs(f.lng) > 180 || Number.isNaN(new Date(f.timestamp).getTime())) return null;   // the last test: a finite number beyond the Date range would throw in toISOString
  return { recorded_at: new Date(f.timestamp).toISOString(), lat_e6: e6(f.lat), lng_e6: e6(f.lng),
    accuracy_m: f.accuracy != null && Number.isFinite(f.accuracy) && f.accuracy >= 0 ? Math.round(f.accuracy) : null, mock_location: f.mocked === true };
}

export type SendVerdict =
  | { kind: 'done'; drop: 'all'; stop: ServerStop | null }   // 200: every sent point is final (stored, duplicate or refused). A stop code drops them too: nothing was stored.
  | { kind: 'drop_batch' }                                     // 4xx other than 401/429: the batch itself is wrong; resending cannot help
  | { kind: 'retry' };                                         // network, 401 after renewal, 429, 5xx: keep and try on the next turn

/** What to do with a batch after E122 answered. Refused points are final (outside_shift, on_break, older_than_retention, invalid_point, consent_missing, and
 *  future_timestamp: the same recorded_at can never pass, a fixed clock makes new points). */
export function sendVerdict(status: number | null, json: unknown): SendVerdict {
  if (status === null || status === 401 || status === 408 || status === 429 || status >= 500) return { kind: 'retry' };
  if (status !== 200) return { kind: 'drop_batch' };
  const code = (json as Partial<LocationBatchResult> | null)?.code;
  if (code !== 'ok' && code !== 'retention_not_set' && code !== 'consent_missing') return { kind: 'retry' };   // not our API (captive portal): try again later
  return { kind: 'done', drop: 'all', stop: code === 'ok' ? null : code };
}

/** Where location permission stands. always: "Allow all the time". while_in_use: the second Android step is missing. */
export type PermState = 'always' | 'while_in_use' | 'denied' | 'undetermined' | 'unavailable';
type OsPerm = { status: string; granted: boolean } | null | undefined;
/** Map the two expo-location answers (foreground, background) to one state. Background is only asked on Android 10+, and needs foreground first. */
export function permState(fg: OsPerm, bg: OsPerm): PermState {
  if (!fg || !fg.granted) return fg?.status === 'undetermined' ? 'undetermined' : 'denied';
  return bg?.granted ? 'always' : 'while_in_use';
}

/** Delay before the next send try after `failures` failures in a row: 30 s, 1, 2, 5, 10, then 15 min. */
const BACKOFF_S = [30, 60, 120, 300, 600, 900];
export const trailBackoffMs = (failures: number): number => (BACKOFF_S[Math.min(Math.max(failures, 1), BACKOFF_S.length) - 1] ?? 900) * 1000;

/** What the phone knows about the recorder right now, for Today. Everything here is read from the OS, the buffer or the task's own writes. No UI flag. */
export interface TrailStatus {
  plan: TrailPlan;
  perm: PermState | null;            // null: not read yet
  gps_on: boolean | null;
  running: boolean | null;           // the OS says the background task is started
  battery_ok: boolean;               // the worker said battery optimisation is off for this app (Android gives no way to read it)
  waiting: number; last_at: string | null; started_at: string | null; every_s: number;
  send: { at: string; ok: boolean } | null;
  now_ms: number;
}

export interface TrailLine { state: string; tone: 'success' | 'info' | 'warning' | 'danger' | 'neutral'; why: string }
/** The one status line on Today. hhmm formats an instant. Not recording, or no point for 3 intervals, is danger. */
export function trailLine(t: TrailStatus, hhmm: (iso: string) => string): TrailLine {
  switch (t.plan.why) {
    case 'recording': {
      if (t.perm === 'unavailable') return { state: 'Not recording', tone: 'danger', why: 'This build of the app cannot record location in the background.' };
      if (t.perm === 'denied' || t.perm === 'undetermined') return { state: 'Not recording', tone: 'danger', why: 'Location is not allowed for this app. Use the button above to fix it.' };
      if (t.gps_on === false) return { state: 'Not recording', tone: 'danger', why: 'Location is switched off on the phone. Switch it on.' };
      if (t.running === false) return { state: 'Not recording', tone: 'danger', why: 'The recorder is not running. Open the app and wait a few seconds.' };
      const lastMs = t.last_at && t.started_at && Date.parse(t.last_at) >= Date.parse(t.started_at) ? Date.parse(t.last_at) : null;
      const since = lastMs ?? (t.started_at ? Date.parse(t.started_at) : t.now_ms);
      const gap = t.now_ms - since;
      if (gap > TRAIL_STALL_INTERVALS * t.every_s * 1000) {
        const cause = t.perm === 'while_in_use' ? 'Location is not set to Allow all the time.' : !t.battery_ok ? 'The phone may be stopping the app to save battery. Turn off battery optimisation for it.' : 'Check that GPS is on and battery saver is off.';
        return { state: 'No points', tone: 'danger', why: `${lastMs ? `Last point ${hhmm(new Date(lastMs).toISOString())}, ${Math.round(gap / 60000)} min ago.` : 'No point yet.'} ${cause}` };
      }
      if (lastMs === null) return { state: 'Starting', tone: 'info', why: 'Waiting for the first point.' };
      const sent = t.send ? (t.send.ok ? ` Last send worked at ${hhmm(t.send.at)}.` : ` Last send failed at ${hhmm(t.send.at)}. It will try again.`) : '';
      return { state: 'Recording', tone: t.send && !t.send.ok ? 'warning' : 'success',
        why: `Last point ${hhmm(new Date(lastMs).toISOString())}. ${t.waiting} waiting to send.${sent}` };
    }
    case 'on_break': return { state: 'Paused', tone: 'info', why: 'Paused for your break. It starts again when you end the break.' };
    case 'off_shift': return { state: 'Off', tone: 'neutral', why: 'Nothing is recording. It starts when you check in and stops when you check out.' };
    case 'no_consent': return { state: 'Off', tone: 'warning', why: 'You did not agree to location during your shift. You can change this under Consent and notice.' };
    case 'server_not_set': return { state: 'Not recording', tone: 'warning', why: 'The office has not set how long to keep it yet, so nothing is recorded.' };
    case 'server_no_consent': return { state: 'Not recording', tone: 'warning', why: 'The office has no consent from you on record. Open Consent and notice and choose again.' };
    default: return { state: 'Off', tone: 'neutral', why: 'Location during the shift is recorded for field roles only.' };
  }
}

/** What the worker must fix while on duty (run or pause). Recording is only reliable with "Allow all the time" and battery optimisation off. */
export function trailFixes(t: TrailStatus): Array<{ kind: 'permission' | 'battery'; title: string; text: string }> {
  if (t.plan.action === 'stop') return [];
  const out: Array<{ kind: 'permission' | 'battery'; title: string; text: string }> = [];
  if (t.perm !== null && t.perm !== 'always' && t.perm !== 'unavailable') out.push({ kind: 'permission', title: 'Location must be set to Allow all the time',
    text: t.perm === 'while_in_use' ? 'It is set to While using the app. The phone can stop recording when the screen is off.' : 'Location is not allowed for this app, so your trail is not recorded.' });
  if (!t.battery_ok) out.push({ kind: 'battery', title: 'Turn off battery saving for this app', text: 'Your phone may stop the app when the screen is off. The app cannot check this, so it asks you to do it once.' });
  return out;
}
