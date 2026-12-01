// Location trail (R10, D-LOC, 0010). Owner: DB role fo_attendance (location_point). Continuous location through a shift: it starts at check-in, pauses on a break, stops at check-out.
// PERSONAL DATA, not E5 history: nothing here may copy a coordinate into audit_entry, event_log, api_idempotency or exception_item (those are append-only, an erase could not reach them).
// A1: every decision below is a rule in code; no model.
import { classifyFix, distanceM, insideOf } from '../../adapters/geo';
import { appendEventLog, systemActor } from '../platform';
import { ATTENDANCE_EVENT_STATE as ST, CONSENT_RECORD_STATE, DIRECTION, EXCEPTION_ITEM_STATE as EX, EXCEPTION_KIND } from '../../shared/state-codes';
import { stampClock } from './clock';
import type { Instant, Tx, Uuid } from './types';

export type RefuseCode = 'consent_missing' | 'outside_shift' | 'on_break' | 'older_than_retention' | 'future_timestamp' | 'invalid_point' | 'rate_limited';
/** retention_not_set: the org has no retention_location_trail_days, so the server stores nothing (check-in still works). consent_missing: no in-force consent for the whole batch. */
export type BatchCode = 'ok' | 'retention_not_set' | 'consent_missing';
export interface PointIn { recorded_at: Instant; lat_e6: number; lng_e6: number; accuracy_m?: number | null; mock_location?: boolean; source?: number }
export interface TrailSettings {
  retention_days: number | null;      // retention_location_trail_days (R12: default 90, at most 90); null = the row is absent (old database), never defaulted here
  tolerance_ms: number | null;        // clock_skew_tolerance_ms, the one the punch path uses
  geo_tolerance_m: number;            // geo_tolerance_m, 0 when unset
  out_points: number | null;          // location_out_of_post_points
  stale_after_min?: number | null;    // location_stale_after_min: an open exit whose last point is newer than this is "live" in the feed
}
export interface IngestOut {
  code: BatchCode; stored: number; duplicate: number; refused: number; not_stored: number;
  refused_points: Array<{ recorded_at: Instant; reason: RefuseCode }>;   // reason codes only: a refused point is counted, never stored
}
/** At most this many points in one batch (an engineering limit; the phone sends the rest in the next batch). */
export const TRAIL_BATCH_MAX = 200;
/** At most this many points are stored for one person in any 24 hours. The phone floors its interval at 5 s (17,280 a day), so a real phone never meets it; a phone that resends fresh instants in a loop does. */
export const TRAIL_DAILY_MAX = 20_000;
/** The "location changed" feed event is sent at most once per person in this many seconds, so a minute-by-minute trail does not flood the live feed. Decision recorded in OWNER-DEFAULTS.md. */
export const TRAIL_FEED_MIN_S = 60;
export const TRAIL_EVENT_KIND = 'location.updated';

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const isInstant = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(v) && !Number.isNaN(Date.parse(v));
export function validPoint(p: PointIn): boolean {
  return isInstant(p.recorded_at) && isInt(p.lat_e6) && p.lat_e6 >= -90_000_000 && p.lat_e6 <= 90_000_000 && isInt(p.lng_e6) && p.lng_e6 >= -180_000_000 && p.lng_e6 <= 180_000_000
    && (p.accuracy_m === undefined || p.accuracy_m === null || (isInt(p.accuracy_m) && p.accuracy_m >= 0 && p.accuracy_m <= 100_000))   // 100 km: a larger figure is no fix, and the column is a 32-bit integer
    && (p.mock_location === undefined || typeof p.mock_location === 'boolean') && (p.source === undefined || (isInt(p.source) && p.source >= 1 && p.source <= 3));
}

export interface ShiftEvent { event_id: Uuid; direction: number; effective_at: Instant; post_ref: Uuid; branch_ref: Uuid; role_type: number }
/**
 * Pure. Which shift does a point at `at` belong to? The latest punch of the person at or before `at` decides: check-in or break end = on shift (the open shift is the latest
 * check-in); break start = on break; check-out or nothing = outside a shift. `events` is oldest first and holds only punches that count (received, held, accepted).
 */
export function judgeShift(events: ShiftEvent[], at: number): { ok: true; shift: ShiftEvent } | { ok: false; reason: 'outside_shift' | 'on_break' } {
  let last: ShiftEvent | undefined, checkIn: ShiftEvent | undefined;
  for (const e of events) {
    if (Date.parse(e.effective_at) > at) break;
    last = e;
    if (e.direction === DIRECTION.in) checkIn = e;
  }
  if (!last || last.direction === DIRECTION.out || !checkIn) return { ok: false, reason: 'outside_shift' };
  if (last.direction === DIRECTION.break_start) return { ok: false, reason: 'on_break' };
  return { ok: true, shift: checkIn };
}

/** Duty by the same rule as the trail (judgeShift): the latest received, held or accepted punch of the last 2 days decides. E05 sends it as duty_now so a phone whose check-in is
 *  still held (no work interval yet) keeps recording its trail. shortcut: the newest 200 punches in 2 days; a shift is never that long. */
export async function dutyNow(tx: Tx, staff_ref: Uuid, at: Instant): Promise<'on_duty' | 'on_break' | 'off'> {
  const events = (await tx.query<ShiftEvent & { effective_at: Date }>(
    `select event_id, direction, effective_at, post_ref, branch_ref, role_type from attendance_event
      where staff_ref = $1 and state = any($2::int[]) and effective_at <= $3::timestamptz and effective_at >= $3::timestamptz - interval '2 days' order by effective_at desc, received_at desc, event_id desc limit 200`,
    [staff_ref, [ST.received, ST.pending_approval, ST.accepted], at])).rows.map((e) => ({ ...e, effective_at: new Date(e.effective_at).toISOString() })).reverse();
  const j = judgeShift(events, Date.parse(at));
  return j.ok ? 'on_duty' : j.reason === 'on_break' ? 'on_break' : 'off';
}

// ---- exit episodes (R10): one item for each time a worker moves out of the post area without a break ----
export interface ExitPoint { at: number; dist_m: number; accuracy_m: number | null; mock: boolean }
export interface ExitRules { n: number; radius_m: number; tolerance_m: number; breaks: Array<{ start: number; end: number | null }>; check_out: number | null; max_gap_ms?: number }
export interface ExitEpisode { left_at: Instant; returned_at: Instant | null; max_distance_m: number; points: number }
/** Pure. The stretches of duty: between breaks, up to check-out. `closes`: the stretch ends by a break or check-out (not still running). `start` clips the first stretch (the check-in). */
export function dutySegments(breaks: Array<{ start: number; end: number | null }>, check_out: number | null, start = -Infinity): Array<{ from: number; to: number; closes: boolean }> {
  const stop = check_out ?? Infinity, segs: Array<{ from: number; to: number; closes: boolean }> = [];
  let from = start;
  for (const b of [...breaks].filter((x) => x.start < stop).sort((x, y) => x.start - y.start)) {
    if (b.start < from) continue;
    segs.push({ from, to: b.start, closes: true });
    if (b.end === null) return segs;   // still on that break: no stretch after it
    from = b.end;
  }
  segs.push({ from, to: stop, closes: check_out !== null });
  return segs;
}

/**
 * Pure (A1). The shift's stored points IN TIME ORDER (effective_at; arrival order never matters), the break intervals and the check-out time give the exit episodes.
 * Each point is judged by classifyFix (adapters/geo.ts, the one rule that ingest and the movement summary use too): out, in, or weak. A weak fix (a mock fix, no stated error, a poor fix) belongs to no run. An episode starts at the first of `n` certainly-outside points in a row and ends at the first of `n`
 * certainly-inside points in a row (the same n: no flapping at the fence edge), at the start of a break, or at check-out. Points inside a break are not judged.
 */
export function exitEpisodes(points: ExitPoint[], r: ExitRules): ExitEpisode[] {
  if (r.n < 1) return [];
  const pts = [...points].sort((x, y) => x.at - y.at);
  const segs = dutySegments(r.breaks, r.check_out);
  const out: ExitEpisode[] = [];
  const maxGap = r.max_gap_ms ?? 600_000;
  // A weak point is no evidence either way: it neither counts nor breaks a run (review 2026-11-13).
  const kindOf = (p: ExitPoint) => classifyFix(p, r.radius_m, r.tolerance_m);
  for (const g of segs) {
    let outRun: ExitPoint[] = [], inRun: ExitPoint[] = [], ep: ExitPoint[] | null = null, left = 0;
    const emit = (end: number | null, upto: ExitPoint[]) => {
      const far = upto.filter((q) => kindOf(q) === 'out');   // only points that are certainly outside say how far he went
      out.push({ left_at: new Date(left).toISOString(), returned_at: end === null ? null : new Date(end).toISOString(), max_distance_m: Math.max(...far.map((q) => q.dist_m)), points: upto.length });
    };
    for (const p of pts) {
      if (p.at < g.from || p.at >= g.to) continue;
      const kind = kindOf(p);
      if (!ep) {
        if (kind === 'weak') continue;
        if (kind === 'in') { outRun = []; continue; }
        // a run is points close in time: after a silence longer than maxGap the earlier ones are not evidence about now
        outRun = outRun.length && p.at - outRun[outRun.length - 1]!.at > maxGap ? [p] : [...outRun, p];
        if (outRun.length >= r.n) { ep = [...outRun]; left = outRun[0]!.at; inRun = []; }
        continue;
      }
      ep.push(p);
      if (kind === 'weak') continue;
      if (kind === 'out') { inRun = []; continue; }
      inRun = inRun.length && p.at - inRun[inRun.length - 1]!.at > maxGap ? [p] : [...inRun, p];
      if (inRun.length >= r.n) { const back = inRun[0]!.at; emit(back, ep.filter((q) => q.at < back)); ep = null; outRun = []; inRun = []; }
    }
    if (ep) emit(g.closes ? g.to : null, ep);
  }
  return out;
}

/** Closes one exit item with the system actor (the same auto-cleared move a missed-punch item makes when it clears itself). The caller binds it to the day-ledger's role. */
export type CloseExit = (tx: Tx, exception_id: Uuid, at: Instant) => Promise<boolean>;
/** Raises one exit item through the day ledger's own door (audit creation row, due time, feed row, one transaction). The caller binds it to the day-ledger's role. `raised_at` is the exit's start. */
export type RaiseExit = (tx: Tx, a: { kind: number; source_ref: Uuid; staff_ref: Uuid; branch_ref: Uuid; post_ref: Uuid; idempotency_key: string; actor_id: Uuid; raised_at: Instant; feed_payload: Record<string, unknown> }) => Promise<{ exception_id: Uuid; created: boolean }>;   // at: when the exit ended (the return, the break start or the check-out), or now for an item that matches no exit any more
export interface ExitSettings { out_points: number | null; geo_tolerance_m: number; stale_after_min?: number | null }
interface ShiftExits { staff_ref: Uuid; branch_ref: Uuid; post_ref: Uuid; last_point_at: number | null; episodes: ExitEpisode[] }
const OPEN_ITEM: number[] = [EX.raised, EX.open, EX.escalated];
const keyOf = (shift: Uuid, left_at: Instant) => `geo_exit:${shift}:${Date.parse(left_at)}`;
const leftOfKey = (key: string): number => Number(key.split(':')[2]);

/** What a counted check-in knows about its own shift: who, where, its breaks and its check-out (punches that count: received, held, accepted). null: not a counted check-in. */
interface ShiftFacts { staff_ref: Uuid; branch_ref: Uuid; post_ref: Uuid; role_type: number; start: number; breaks: ExitRules['breaks']; check_out: number | null; fence: { lat_e6: number; lng_e6: number; geo_radius_m: number } | null }
async function shiftFacts(tx: Tx, shift: Uuid): Promise<ShiftFacts | null> {
  const sh = (await tx.query<{ staff_ref: Uuid; branch_ref: Uuid; post_ref: Uuid; role_type: number; effective_at: Date }>(
    `select staff_ref, branch_ref, post_ref, role_type, effective_at from attendance_event where event_id = $1 and direction = $2 and state = any($3::int[])`, [shift, DIRECTION.in, [ST.received, ST.pending_approval, ST.accepted]])).rows[0];
  if (!sh) return null;
  const fence = (await tx.query<{ lat_e6: number; lng_e6: number; geo_radius_m: number }>('select lat_e6, lng_e6, geo_radius_m from post where post_id = $1', [sh.post_ref])).rows[0] ?? null;
  const punches = (await tx.query<{ direction: number; effective_at: Date }>(
    `select direction, effective_at from attendance_event where staff_ref = $1 and state = any($2::int[]) and effective_at > $3::timestamptz order by effective_at, received_at, event_id`,
    [sh.staff_ref, [ST.received, ST.pending_approval, ST.accepted], sh.effective_at])).rows;
  const breaks: ExitRules['breaks'] = []; let check_out: number | null = null;
  for (const e of punches) {   // up to this shift's check-out, or the next check-in
    const at = new Date(e.effective_at).getTime();
    if (e.direction === DIRECTION.in) break;
    if (e.direction === DIRECTION.out) { check_out = at; break; }
    if (e.direction === DIRECTION.break_start) breaks.push({ start: at, end: null });
    else if (breaks.length > 0 && breaks[breaks.length - 1]!.end === null) breaks[breaks.length - 1]!.end = at;
  }
  return { staff_ref: sh.staff_ref, branch_ref: sh.branch_ref, post_ref: sh.post_ref, role_type: sh.role_type, start: new Date(sh.effective_at).getTime(), breaks, check_out, fence };
}
interface StoredPoint { at: number; lat_e6: number; lng_e6: number; accuracy_m: number | null; mock: boolean; inside_fence: boolean | null }
async function shiftPoints(tx: Tx, shift: Uuid, since: Instant | null = null): Promise<StoredPoint[]> {
  return (await tx.query<{ effective_at: Date; lat_e6: number; lng_e6: number; accuracy_m: number | null; mock_location: boolean; inside_fence: boolean | null }>(
    `select effective_at, lat_e6, lng_e6, accuracy_m, mock_location, inside_fence from location_point where shift_event_ref = $1 and ($2::timestamptz is null or effective_at >= $2::timestamptz) order by effective_at, point_id`, [shift, since])).rows
    .map((q) => ({ at: new Date(q.effective_at).getTime(), lat_e6: q.lat_e6, lng_e6: q.lng_e6, accuracy_m: q.accuracy_m, mock: q.mock_location, inside_fence: q.inside_fence }));
}

/** The shift's exit episodes from its stored points, its breaks and its check-out. null: not a counted check-in, or no fence. */
async function shiftExits(tx: Tx, shift: Uuid, S: ExitSettings): Promise<ShiftExits | null> {
  const f = await shiftFacts(tx, shift);
  if (!f || !f.fence || S.out_points === null) return null;
  const points = (await shiftPoints(tx, shift)).map((q) => ({ at: q.at, dist_m: distanceM(q.lat_e6, q.lng_e6, f.fence!.lat_e6, f.fence!.lng_e6), accuracy_m: q.accuracy_m, mock: q.mock }));
  return { staff_ref: f.staff_ref, branch_ref: f.branch_ref, post_ref: f.post_ref, last_point_at: points.length ? points[points.length - 1]!.at : null,
    episodes: exitEpisodes(points, { n: S.out_points, radius_m: f.fence.geo_radius_m, tolerance_m: S.geo_tolerance_m, breaks: f.breaks, check_out: f.check_out }) };
}

/**
 * Raise and close the exit items of these shifts from the stored points (compute from points in time order, never from arrival order).
 * Each episode is one exception item keyed by its start; a later or late batch that sees the same episode (the key's start lies inside it) raises nothing.
 * An episode that has ended closes its item through `close`; a dismissed, resolved or already closed item is never touched. `raise: false` only closes (the sweep).
 * The feed gets exception.created (and exception.closed) with `live`: the exit is still open and its last point is newer than stale_after_min. No coordinate.
 */
export async function syncExits(tx: Tx, a: { shifts: Uuid[]; now: Instant; raise: boolean; settingsOf: (staff_ref: Uuid) => Promise<ExitSettings>; close?: CloseExit; open?: RaiseExit }): Promise<{ raised: number; closed: number }> {
  const out = { raised: 0, closed: 0 };
  const nowMs = Date.parse(a.now);
  for (const shift of a.shifts) {
    const staff = (await tx.query<{ staff_ref: Uuid }>('select staff_ref from attendance_event where event_id = $1', [shift])).rows[0]?.staff_ref;
    if (!staff) continue;
    await tx.query('select pg_advisory_xact_lock(hashtextextended($1::text, 0))', [`staff:${staff}`]);   // the lock ingestion holds: the sweep and a batch do not race over one exit
    const S = await a.settingsOf(staff);
    const x = await shiftExits(tx, shift, S);
    if (!x) continue;
    const items = (await tx.query<{ exception_id: Uuid; state: number; idempotency_key: string }>(
      `select exception_id, state, idempotency_key from exception_item where kind = $1 and source_ref = $2 order by raised_at`, [EXCEPTION_KIND.geo_exit, shift])).rows;
    const strict = (i: { idempotency_key: string }, e: ExitEpisode) => { const t = leftOfKey(i.idempotency_key); return t >= Date.parse(e.left_at) && (e.returned_at === null || t < Date.parse(e.returned_at)); };
    // An open item whose start no longer lies inside an exit (a late point, a changed fence or N moved the start) belongs to the first exit that ends after it; it is never raised a second time.
    const loose = (i: { state: number; idempotency_key: string }, e: ExitEpisode) => OPEN_ITEM.includes(i.state) && (e.returned_at === null || Date.parse(e.returned_at) > leftOfKey(i.idempotency_key));
    const claimed = new Set<Uuid>();
    const closeNow = async (item: { exception_id: Uuid; state: number }, at: Instant) => {
      if (!OPEN_ITEM.includes(item.state) || !a.close || !(await a.close(tx, item.exception_id, at))) return;
      item.state = EX.auto_cleared; out.closed++;
      await appendEventLog(tx, { kind: 'exception.closed', entity_type: 42, entity_id: item.exception_id, actor_id: await systemActor(tx, 'sync'), staff_ref: x.staff_ref, branch_ref: x.branch_ref, post_ref: x.post_ref, payload: { kind: EXCEPTION_KIND.geo_exit, live: false }, at: a.now });
    };
    for (const ep of x.episodes) {   // oldest first: an item closes before the next one is raised (one open item per shift)
      let item = items.find((i) => !claimed.has(i.exception_id) && strict(i, ep)) ?? items.find((i) => !claimed.has(i.exception_id) && loose(i, ep));
      const live = ep.returned_at === null && x.last_point_at !== null && S.stale_after_min != null && nowMs - x.last_point_at <= S.stale_after_min * 60_000;
      if (!item && a.raise) {
        if (!a.open) throw new Error('syncExits: raise needs the open port');
        const actor = await systemActor(tx, 'sync'), key = keyOf(shift, ep.left_at);
        // raised_at is the first outside point's own time (the exit started then), not the time the batch arrived. The day ledger writes the audit creation row, the due time and the feed row.
        const r = await a.open(tx, { kind: EXCEPTION_KIND.geo_exit, source_ref: shift, staff_ref: x.staff_ref, branch_ref: x.branch_ref, post_ref: x.post_ref, idempotency_key: key, actor_id: actor, raised_at: ep.left_at,
          feed_payload: { kind: EXCEPTION_KIND.geo_exit, live } });
        item = { exception_id: r.exception_id, state: EX.raised, idempotency_key: key };
        items.push(item);
        if (r.created) out.raised++;   // not created: an open item was already there, nothing new happened
      }
      if (!item) continue;
      claimed.add(item.exception_id);
      if (ep.returned_at) await closeNow(item, ep.returned_at);
    }
    for (const i of items) if (!claimed.has(i.exception_id) && OPEN_ITEM.includes(i.state) && !x.episodes.some((e) => strict(i, e))) await closeNow(i, a.now);   // an open item that no exit matches any more
  }
  return out;
}

/** Shifts that still have an open exit item, oldest first (the sweep closes the ones a break or a check-out has ended). */
export async function shiftsWithOpenExit(tx: Tx, limit: number): Promise<Uuid[]> {
  return (await tx.query<{ s: Uuid }>(`select source_ref as s from exception_item where kind = $1 and state = any($2::int[]) order by raised_at limit $3`, [EXCEPTION_KIND.geo_exit, OPEN_ITEM, limit])).rows.map((x) => x.s);
}

/** E16/E17: what a geo_exit item shows. Read from the stored points, so the figures are the shift's own; null when the points are gone (retention, erase). */
export interface ExitView { left_at: Instant; returned_at: Instant | null; still_out: boolean; max_distance_m: number }
export async function exitViews(tx: Tx, items: Array<{ exception_id: Uuid; source_ref: Uuid }>, settingsOf: (staff_ref: Uuid) => Promise<ExitSettings>): Promise<Map<Uuid, ExitView>> {
  const out = new Map<Uuid, ExitView>(); const cache = new Map<Uuid, ShiftExits | null>();
  for (const it of items) {
    const staff = (await tx.query<{ staff_ref: Uuid }>('select staff_ref from attendance_event where event_id = $1', [it.source_ref])).rows[0]?.staff_ref;
    if (!staff) continue;
    if (!cache.has(it.source_ref)) cache.set(it.source_ref, await shiftExits(tx, it.source_ref, await settingsOf(staff)));
    const key = (await tx.query<{ k: string }>('select idempotency_key as k from exception_item where exception_id = $1', [it.exception_id])).rows[0]?.k;
    const left = key ? leftOfKey(key) : NaN;
    const ep = cache.get(it.source_ref)?.episodes.find((e) => Date.parse(e.left_at) <= left && (e.returned_at === null || left < Date.parse(e.returned_at)));
    if (ep) out.set(it.exception_id, { left_at: ep.left_at, returned_at: ep.returned_at, still_out: ep.returned_at === null, max_distance_m: ep.max_distance_m });
  }
  return out;
}

/**
 * E122: store a batch of points the phone took. Runs inside the per-person lock the punch sync uses, as fo_attendance. Idempotent per device and recorded_at.
 * Each point is judged at its own time against the person's punches, so a late batch is judged by what was true then.
 */
export async function ingestPoints(tx: Tx, a: { staff_ref: Uuid; device_ref: Uuid; device_sent_at: Instant | null; now: Instant; settings: TrailSettings; points: PointIn[]; daily_max?: number; close?: CloseExit; open?: RaiseExit }): Promise<IngestOut> {
  const out: IngestOut = { code: 'ok', stored: 0, duplicate: 0, refused: 0, not_stored: 0, refused_points: [] };
  const { settings: S, now } = a;
  if (S.retention_days === null) { out.code = 'retention_not_set'; out.not_stored = a.points.length; return out; }   // D-LOC: no window, no trail. Check-in is not affected.
  await tx.query('select pg_advisory_xact_lock(hashtextextended($1::text, 0))', [`staff:${a.staff_ref}`]);   // the same lock as the punch sync
  const consent = (await tx.query(
    `select 1 from consent_record where staff_ref = $1 and purpose = 4 and state = $3 and decision = 1 and (expires_at is null or expires_at > $2::timestamptz) limit 1`, [a.staff_ref, now, CONSENT_RECORD_STATE.granted])).rows.length > 0;
  if (!consent) { out.code = 'consent_missing'; out.refused = a.points.length; out.refused_points = a.points.map((p) => ({ recorded_at: p.recorded_at, reason: 'consent_missing' as const })); return out; }

  const tol = S.tolerance_ms;
  const eff = (p: PointIn): number => {
    if (tol === null || !a.device_sent_at) return Date.parse(p.recorded_at);   // phone clock cannot be trusted: no adjustment (a punch is flagged skewed in that case)
    return Date.parse(stampClock({ origin: 1, occurred_at: p.recorded_at, device_sent_at: a.device_sent_at, server_now: now, tolerance_ms: tol }).effective_at);
  };
  const judged = a.points.map((p) => ({ p, at: validPoint(p) ? eff(p) : NaN })).sort((x, y) => (x.at || 0) - (y.at || 0));
  const valid = judged.filter((j) => !Number.isNaN(j.at));
  // shortcut: punches from 2 days before the earliest point to the latest point, at most 2000 newest; a shift is never 2 days long. Upgrade if one can be.
  const events = valid.length === 0 ? [] : (await tx.query<ShiftEvent & { effective_at: Date }>(
    `select event_id, direction, effective_at, post_ref, branch_ref, role_type from attendance_event
      where staff_ref = $1 and state = any($2::int[]) and effective_at <= $3::timestamptz and effective_at >= $4::timestamptz order by effective_at desc, received_at desc, event_id desc limit 2000`,
    [a.staff_ref, [ST.received, ST.pending_approval, ST.accepted], new Date(Math.max(...valid.map((j) => j.at))).toISOString(), new Date(Math.min(...valid.map((j) => j.at)) - 2 * 86_400_000).toISOString()])).rows
    .map((e) => ({ ...e, effective_at: new Date(e.effective_at).toISOString() })).reverse();
  const fences = new Map<Uuid, { lat: number; lng: number; radius: number } | null>();
  const nowMs = Date.parse(now), oldest = nowMs - S.retention_days * 86_400_000;
  const shiftsTouched = new Set<Uuid>(); let newest = 0;
  let room = (a.daily_max ?? TRAIL_DAILY_MAX) - Number((await tx.query<{ n: string }>(`select count(*) as n from location_point where staff_ref = $1 and received_at >= $2::timestamptz`, [a.staff_ref, new Date(nowMs - 86_400_000).toISOString()])).rows[0]!.n);
  const refuse = (p: PointIn, reason: RefuseCode) => { out.refused++; out.refused_points.push({ recorded_at: p.recorded_at, reason }); };

  for (const { p, at } of judged) {
    if (Number.isNaN(at)) { refuse(p, 'invalid_point'); continue; }
    if (at > nowMs + (tol ?? 0)) { refuse(p, 'future_timestamp'); continue; }
    if (at < oldest) { refuse(p, 'older_than_retention'); continue; }
    const j = judgeShift(events, at);
    if (!j.ok) { refuse(p, j.reason); continue; }
    if (room <= 0) { refuse(p, 'rate_limited'); continue; }
    const sh = j.shift;
    if (!fences.has(sh.post_ref)) {
      const f = (await tx.query<{ lat_e6: number; lng_e6: number; geo_radius_m: number }>('select lat_e6, lng_e6, geo_radius_m from post where post_id = $1', [sh.post_ref])).rows[0];
      fences.set(sh.post_ref, f ? { lat: f.lat_e6, lng: f.lng_e6, radius: f.geo_radius_m } : null);
    }
    const f = sh.role_type === 1 ? fences.get(sh.post_ref) ?? null : null;   // only a post-bound role has a fence; a mobile role has no single post
    // inside_fence by the one rule (classifyFix): true in, false certainly out, null weak (not judged) and for a mobile role. Rows stored before this rule keep the value they had.
    const inside = f ? insideOf(classifyFix({ dist_m: distanceM(p.lat_e6, p.lng_e6, f.lat, f.lng), accuracy_m: p.accuracy_m ?? null, mock: p.mock_location ?? false }, f.radius, S.geo_tolerance_m)) : null;
    const r = await tx.query(
      `insert into location_point (point_id, staff_ref, device_ref, shift_event_ref, post_ref, branch_ref, work_date, recorded_at, effective_at, received_at, lat_e6, lng_e6, accuracy_m, mock_location, source, inside_fence)
       select gen_random_uuid(), $1, $2, e.event_id, e.post_ref, e.branch_ref, (e.effective_at at time zone b.time_zone)::date, $3::timestamptz, $4::timestamptz, $5::timestamptz, $6, $7, $8, $9, $10, $11
         from attendance_event e join branch b on b.branch_id = e.branch_ref where e.event_id = $12
       on conflict (device_ref, recorded_at) do nothing returning point_id`,
      [a.staff_ref, a.device_ref, p.recorded_at, new Date(at).toISOString(), now, p.lat_e6, p.lng_e6, p.accuracy_m ?? null, p.mock_location ?? false, p.source ?? 1, inside, sh.event_id]);
    if (r.rows.length === 0) { out.duplicate++; continue; }
    room--; out.stored++; shiftsTouched.add(sh.event_id); newest = Math.max(newest, at);
  }
  if (out.stored === 0) return out;

  // The out-of-location rule (exit episodes): see syncExits. Only a post-bound role has a fence.
  const exitShifts = [...shiftsTouched].filter((id) => events.find((e) => e.event_id === id)?.role_type === 1);
  if (exitShifts.length > 0 && S.out_points !== null) await syncExits(tx, { shifts: exitShifts, now, raise: true, settingsOf: async () => S, close: a.close, open: a.open });

  // The feed: one nudge per person per TRAIL_FEED_MIN_S when the last point changed. No coordinate in the payload: clients re-read.
  const last = (await tx.query<{ at: Date | null }>(`select max(at) as at from event_log where kind = $1 and staff_ref = $2`, [TRAIL_EVENT_KIND, a.staff_ref])).rows[0]?.at;
  if (!last || nowMs - new Date(last).getTime() >= TRAIL_FEED_MIN_S * 1000) {
    const sh = events.find((e) => shiftsTouched.has(e.event_id))!;
    await appendEventLog(tx, { kind: TRAIL_EVENT_KIND, entity_type: 20, entity_id: sh.event_id, actor_id: a.staff_ref, staff_ref: a.staff_ref, branch_ref: sh.branch_ref, post_ref: sh.post_ref, payload: {}, at: now });
  }
  return out;
}

// ---- movement summary (E130) ----
export interface MovePoint { at: number; lat_e6: number; lng_e6: number; accuracy_m: number | null; mock: boolean; inside: boolean | null }
export interface MoveTotals { ms_inside: number; ms_outside: number; ms_unjudged: number; ms_no_location: number; distance_m: number }
/**
 * Pure (A1). Time and distance over the duty stretches of one shift. The time between two points closer than `stale_ms` is credited to the earlier point's side (inside, outside, or
 * unjudged for a mobile role); a longer stretch is a gap: it counts as no location, and no distance is ever added across it. A mock fix is not a position. A hop shorter than the two
 * points' accuracy added together is GPS jitter and adds nothing. The stretch before the first point and after the last one is judged the same way (end: check-out, break start, or `open_end`).
 */
export function movementTotals(points: MovePoint[], segs: Array<{ from: number; to: number; closes: boolean }>, stale_ms: number, open_end: number): MoveTotals {
  const t: MoveTotals = { ms_inside: 0, ms_outside: 0, ms_unjudged: 0, ms_no_location: 0, distance_m: 0 };
  const pts = points.filter((p) => !p.mock).sort((x, y) => x.at - y.at);
  const credit = (p: MovePoint, ms: number) => { if (p.inside === true) t.ms_inside += ms; else if (p.inside === false) t.ms_outside += ms; else t.ms_unjudged += ms; };
  for (const g of segs) {
    const end = g.closes ? g.to : Math.min(g.to, open_end);
    if (!(end > g.from)) continue;
    const here = pts.filter((p) => p.at >= g.from && (g.closes ? p.at < end : p.at <= end));
    const stretch = (from: number, to: number, side?: MovePoint) => { const dt = to - from; if (dt <= 0) return; if (dt > stale_ms) t.ms_no_location += dt; else if (side) credit(side, dt); };
    if (here.length === 0) { stretch(g.from, end); continue; }
    stretch(g.from, here[0]!.at, here[0]);
    for (let i = 0; i + 1 < here.length; i++) {
      const a = here[i]!, b = here[i + 1]!;
      stretch(a.at, b.at, a);
      if (b.at - a.at > stale_ms) continue;   // never across a gap
      const hop = distanceM(a.lat_e6, a.lng_e6, b.lat_e6, b.lng_e6);
      if (hop >= (a.accuracy_m ?? 0) + (b.accuracy_m ?? 0)) t.distance_m += hop;
    }
    stretch(here[here.length - 1]!.at, end, here[here.length - 1]);
  }
  return t;
}

export interface MovementSummary {
  staff_ref: Uuid; work_date: string; as_of: Instant; retention_days: number | null; stale_after_min: number;
  first_point_at: Instant | null; last_point_at: Instant | null; points: number;
  minutes_inside: number; minutes_outside: number; minutes_unjudged: number; minutes_no_location: number; distance_m: number;
  exits: Array<ExitEpisode & { still_out: boolean }>; breaks: Array<{ start_at: Instant; end_at: Instant | null }>;
}
/**
 * One person's day from the stored points of the shifts that began on that branch-local date (a shift whose points the retention window has passed is not served).
 * `visible` is the caller's scope: a supervisor sees only shifts at their own posts. Reads only; the caller writes the audit row.
 */
export async function movementForDay(tx: Tx, a: { staff_ref: Uuid; work_date: string; now: Instant; retention_days: number | null; stale_after_min: number; out_points: number | null; geo_tolerance_m: number;
  visible: (s: { branch_ref: Uuid; post_ref: Uuid }) => boolean }): Promise<MovementSummary> {
  const out: MovementSummary = { staff_ref: a.staff_ref, work_date: a.work_date, as_of: a.now, retention_days: a.retention_days, stale_after_min: a.stale_after_min, first_point_at: null, last_point_at: null, points: 0,
    minutes_inside: 0, minutes_outside: 0, minutes_unjudged: 0, minutes_no_location: 0, distance_m: 0, exits: [], breaks: [] };
  if (a.retention_days === null) return out;   // no window, no trail (D-LOC)
  const nowMs = Date.parse(a.now), cut = nowMs - a.retention_days * 86_400_000;
  const shifts = (await tx.query<{ event_id: Uuid }>(
    `select e.event_id from attendance_event e join branch b on b.branch_id = e.branch_ref
      where e.staff_ref = $1 and e.direction = $2 and e.state = any($3::int[]) and (e.effective_at at time zone b.time_zone)::date = $4::date order by e.effective_at`,
    [a.staff_ref, DIRECTION.in, [ST.received, ST.pending_approval, ST.accepted], a.work_date])).rows;
  const tot: MoveTotals = { ms_inside: 0, ms_outside: 0, ms_unjudged: 0, ms_no_location: 0, distance_m: 0 };
  for (const { event_id } of shifts) {
    const f = await shiftFacts(tx, event_id);
    if (!f || f.start < cut || !a.visible(f)) continue;
    const pts = await shiftPoints(tx, event_id, new Date(cut).toISOString());
    // Judged now by the one rule from the stored coordinates, the fence and the tolerance in force (the stored inside_fence of an older row may differ; a mobile role has no fence: unjudged).
    const fence = f.role_type === 1 ? f.fence : null;
    const ex = pts.map((q) => ({ at: q.at, dist_m: fence ? distanceM(q.lat_e6, q.lng_e6, fence.lat_e6, fence.lng_e6) : 0, accuracy_m: q.accuracy_m, mock: q.mock }));
    const t = movementTotals(pts.map((q, i) => ({ at: q.at, lat_e6: q.lat_e6, lng_e6: q.lng_e6, accuracy_m: q.accuracy_m, mock: q.mock, inside: fence ? insideOf(classifyFix(ex[i]!, fence.geo_radius_m, a.geo_tolerance_m)) : null })),
      dutySegments(f.breaks, f.check_out, f.start), a.stale_after_min * 60_000, Math.min(nowMs, f.start + 86_400_000));
    for (const k of Object.keys(tot) as Array<keyof MoveTotals>) tot[k] += t[k];
    out.points += pts.length;
    if (pts.length) {
      const lo = new Date(pts[0]!.at).toISOString(), hi = new Date(pts[pts.length - 1]!.at).toISOString();
      if (out.first_point_at === null || lo < out.first_point_at) out.first_point_at = lo;
      if (out.last_point_at === null || hi > out.last_point_at) out.last_point_at = hi;
    }
    out.breaks.push(...f.breaks.map((b) => ({ start_at: new Date(b.start).toISOString(), end_at: b.end === null ? null : new Date(b.end).toISOString() })));
    if (fence && a.out_points !== null) {
      const eps = exitEpisodes(ex,
        { n: a.out_points, radius_m: fence.geo_radius_m, tolerance_m: a.geo_tolerance_m, breaks: f.breaks, check_out: f.check_out });
      out.exits.push(...eps.map((e) => ({ ...e, still_out: e.returned_at === null })));
    }
  }
  const min = (ms: number) => Math.round(ms / 60_000);
  return { ...out, minutes_inside: min(tot.ms_inside), minutes_outside: min(tot.ms_outside), minutes_unjudged: min(tot.ms_unjudged), minutes_no_location: min(tot.ms_no_location), distance_m: tot.distance_m };
}

// ---- reads (SELECT only; any role may run them) ----
export interface TrailPoint { branch_ref?: Uuid; post_ref?: Uuid; effective_at: Instant; lat_e6: number; lng_e6: number; accuracy_m: number | null; mock_location: boolean; inside_fence: boolean | null; source: number }
/** One person's points of one branch-local work date, oldest first. The caller writes the audit row: this is surveillance data. */
export async function trailForDay(tx: Tx, staff_ref: Uuid, work_date: string, since: Instant | null = null): Promise<TrailPoint[]> {
  return (await tx.query<TrailPoint & { effective_at: Date }>(
    `select effective_at, lat_e6, lng_e6, accuracy_m, mock_location, inside_fence, source, lp.branch_ref, lp.post_ref from location_point lp where lp.staff_ref = $1 and lp.work_date = $2::date and exists (select 1 from attendance_event e where e.event_id = lp.shift_event_ref and e.state <> ${ST.declined}) and ($3::timestamptz is null or lp.effective_at >= $3::timestamptz) order by effective_at, point_id`, [staff_ref, work_date, since])).rows
    .map((r) => ({ ...r, effective_at: new Date(r.effective_at).toISOString() }));
}
/** The worker's own view of what is recorded about their location today (count, first, last). */
export async function ownTrailToday(tx: Tx, staff_ref: Uuid, since: Instant): Promise<{ count: number; first_at: Instant | null; last_at: Instant | null }> {
  const r = (await tx.query<{ n: string; a: Date | null; b: Date | null }>(
    `select count(*) as n, min(effective_at) as a, max(effective_at) as b from location_point lp where lp.staff_ref = $1 and lp.effective_at >= $2::timestamptz and exists (select 1 from attendance_event e where e.event_id = lp.shift_event_ref and e.state <> ${ST.declined})`, [staff_ref, since])).rows[0]!;
  return { count: Number(r.n), first_at: r.a ? new Date(r.a).toISOString() : null, last_at: r.b ? new Date(r.b).toISOString() : null };
}

// ---- purge (the privacy module calls these through the owner's port) ----
/** Delete a person's points, all of them (erase) or those effective before `cutoff` (retention). Set-based. Returns how many. */
export async function purgeTrail(tx: Tx, staff_ref: Uuid, cutoff: Instant | null): Promise<number> {
  await tx.query('select pg_advisory_xact_lock(hashtextextended($1::text, 0))', [`staff:${staff_ref}`]);   // the lock ingestion holds: an in-flight batch cannot land after an erase
  return (await tx.query(`delete from location_point where staff_ref = $1 and ($2::timestamptz is null or effective_at < $2::timestamptz)`, [staff_ref, cutoff])).rowCount ?? 0;
}
/** How many points a purge would take, and who holds them (for the retention plan). */
export async function trailDue(tx: Tx, staff_ref: Uuid, cutoff: Instant | null): Promise<number> {
  return Number((await tx.query<{ n: string }>(`select count(*) as n from location_point where staff_ref = $1 and ($2::timestamptz is null or effective_at < $2::timestamptz)`, [staff_ref, cutoff])).rows[0]!.n);
}
/** Staff who hold points older than the cutoff, at most `limit`. */
export async function staffWithOldPoints(tx: Tx, cutoff: Instant, limit: number): Promise<Uuid[]> {
  return (await tx.query<{ s: Uuid }>(`select distinct staff_ref as s from location_point where effective_at < $1::timestamptz order by 1 limit $2`, [cutoff, limit])).rows.map((x) => x.s);
}
