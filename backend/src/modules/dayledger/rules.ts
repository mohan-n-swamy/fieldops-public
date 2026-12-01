// Pure rules (A1): no clock, no I/O, no model. Same input, same output.
import {
  ASSIGNMENT_STATE as AS, ATTENDANCE_EVENT_STATE as ES, CORRECTION_KIND, CORRECTION_REASON as CR, CORRECTION_STATE as COR, DAY_CLOSE_STATE as DC,
  DAY_MARK, DAY_MARK_STATE as DM, DIRECTION as D, EXCEPTION_ITEM_STATE as EX, EXCEPTION_KIND as K, EXCEPTION_SEVERITY as SV,
  LEAVE_TYPE as LT, WORK_INTERVAL_STATE as WI,
} from '../../shared/state-codes';
import type {
  DayFacts, DayMarkOut, Ev, Instant, Interval, LeaveOnDay, LocalDate, PlanInstance, Unpaired, UnpairedWhy, Uuid, WorkedCtx, WorkedDay,
} from './types';

export const DERIVATION_VERSION = 1 as const;
const MIN = 60_000;
const t = (i: Instant): number => Date.parse(i);

/** Legal state moves of the five tables this module writes (lld 4.1, C01 place 67). The only local code allowed (rule 5). */
export const MOVES: Record<number, readonly number[]> = {
  [WI.open]: [WI.closed, WI.missing_out], [WI.closed]: [WI.superseded, WI.day_closed], [WI.missing_out]: [WI.superseded],
  [WI.superseded]: [], [WI.day_closed]: [WI.superseded], // day_closed -> superseded only on a re-close after a reopen (decision D4)
  [DM.computed]: [DM.frozen, DM.superseded], [DM.frozen]: [DM.superseded], [DM.superseded]: [],
  [COR.requested]: [COR.approved, COR.rejected, COR.withdrawn, COR.superseded],
  [COR.approved]: [], [COR.rejected]: [], [COR.withdrawn]: [], [COR.superseded]: [],
  [EX.raised]: [EX.open, EX.escalated, EX.resolved, EX.auto_cleared, EX.dismissed],
  [EX.open]: [EX.escalated, EX.resolved, EX.auto_cleared, EX.dismissed],
  [EX.escalated]: [EX.resolved, EX.auto_cleared, EX.dismissed],
  [EX.resolved]: [], [EX.auto_cleared]: [], [EX.dismissed]: [],
  [DC.open]: [DC.closing], [DC.closing]: [DC.closed], [DC.closed]: [DC.reopened], [DC.reopened]: [DC.superseded], [DC.superseded]: [],
};

/** lld 7.5 severity by kind. Kinds 6 and 7 are not in lld 7.5: proposed values, decision D3. */
export const SEVERITY: Record<number, number> = {
  [K.failed_check]: SV.warn, [K.late_login]: SV.warn, [K.missed_punch]: SV.warn,
  [K.sync_conflict]: SV.act_now, [K.late_sync_after_close]: SV.act_now, [K.geo_exit]: SV.warn, [K.post_short]: SV.act_now,
};

/** C01 format '<kind>:<source_ref>:<version>'. version = 1 + the number of earlier closed items of the same cause (a cause that returns is a new item). */
export const exceptionKey = (kind: number, source_ref: Uuid, version: number): string => `${kind}:${source_ref}:${version}`;

/** Local calendar date of an instant in an IANA zone. en-CA prints YYYY-MM-DD. */
export function localDate(at: Instant, tz: string): LocalDate {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at));
}
export function addDays(d: LocalDate, n: number): LocalDate {
  return new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/**
 * The planned shift an instant belongs to: same schedule, inside [planned_start - early window, planned_end + late window],
 * nearest planned_start wins. The windows are the schedule override, else the setting row (C01 schedule comment).
 */
export function instanceOf(at: Instant, schedule_ref: Uuid | null, ctx: WorkedCtx): PlanInstance | null {
  if (schedule_ref === null) return null;
  const x = t(at);
  const hits = ctx.plan.filter(p => p.schedule_ref === schedule_ref
    && x >= t(p.planned_start) - (p.early_window_min ?? ctx.early_window_min) * MIN
    && x <= t(p.planned_end) + (p.late_window_min ?? ctx.late_window_min) * MIN);
  hits.sort((a, b) => Math.abs(x - t(a.planned_start)) - Math.abs(x - t(b.planned_start)) || (a.work_date < b.work_date ? -1 : 1));
  return hits[0] ?? null;
}

/** Rule 4: a planned shift keeps its own work date (night shifts); otherwise the local date of the instant. */
export const eventWorkDate = (e: Pick<Ev, 'effective_at' | 'schedule_ref'>, ctx: WorkedCtx): LocalDate =>
  instanceOf(e.effective_at, e.schedule_ref, ctx)?.work_date ?? localDate(e.effective_at, ctx.tz);

// Rule 2: effective_at, then device_seq (nulls last), then event_id.
function cmp(a: Ev, b: Ev): number {
  const d = t(a.effective_at) - t(b.effective_at);
  if (d !== 0) return d;
  if (a.device_seq !== b.device_seq) {
    if (a.device_seq === null) return 1;
    if (b.device_seq === null) return -1;
    return a.device_seq - b.device_seq;
  }
  return a.event_id < b.event_id ? -1 : a.event_id > b.event_id ? 1 : 0;
}

/**
 * lld 7.1 with C01 difference 7: four directions. Only `out` closes an interval. A break_start .. break_end pair inside an
 * interval is subtracted from its worked minutes and never ends it. A break punch with no open interval, a second break_start,
 * a break_end with no break_start, or a break_start still open when the interval closes is `orphan_break` (kind 3 missed punch).
 * An unclosed break at an `out` is counted as break up to the out, so unproven time is never paid.
 */
export function workedDay(events: Ev[], date: LocalDate, ctx: WorkedCtx): WorkedDay {
  const evs = events.filter(e => e.state === ES.accepted).sort(cmp); // rules 1 and 2
  const all: Interval[] = [];
  const lone: Array<{ ev: Ev; why: UnpairedWhy; kept?: Uuid }> = [];

  const build = (inEv: Ev, outEv: Ev | null, state: number, breakMs: number): Interval => {
    const inst = instanceOf(inEv.effective_at, inEv.schedule_ref, ctx);
    const start_at = inEv.effective_at;
    const end_at = outEv ? outEv.effective_at : null;
    const worked = state === WI.closed && end_at !== null ? Math.max(0, Math.floor((t(end_at) - t(start_at) - breakMs) / MIN)) : null;
    const planned = inst ? Math.floor((t(inst.planned_end) - t(inst.planned_start)) / MIN) : null;
    return {
      in_event_ref: inEv.event_id, out_event_ref: outEv ? outEv.event_id : null, start_at, end_at, worked_minutes: worked,
      branch_ref: inEv.branch_ref, post_ref: inEv.post_ref, schedule_ref: inEv.schedule_ref,
      work_date: inst?.work_date ?? localDate(start_at, ctx.tz), state,
      late_minutes: inst ? Math.max(0, Math.floor((t(start_at) - t(inst.planned_start)) / MIN)) : null, // rule 6
      early_leave_minutes: inst && end_at !== null ? Math.max(0, Math.floor((t(inst.planned_end) - t(end_at)) / MIN)) : null,
      roster_delta_minutes: planned !== null && worked !== null ? worked - planned : null,
    };
  };

  type Cur = { inEv: Ev; breakFrom: Ev | null; breakMs: number };
  const finish = (c: Cur, outEv: Ev | null, state: number): void => {
    let b = c.breakMs;
    if (c.breakFrom) {
      lone.push({ ev: c.breakFrom, why: 'orphan_break' });
      if (outEv) b += t(outEv.effective_at) - t(c.breakFrom.effective_at);
    }
    all.push(build(c.inEv, outEv, state, b));
  };
  const sameShift = (a: Ev, b: Ev): boolean => {
    const ia = instanceOf(a.effective_at, a.schedule_ref, ctx), ib = instanceOf(b.effective_at, b.schedule_ref, ctx);
    if (ia && ib) return ia.schedule_ref === ib.schedule_ref && ia.work_date === ib.work_date;
    return a.post_ref === b.post_ref && localDate(a.effective_at, ctx.tz) === localDate(b.effective_at, ctx.tz);
  };

  let cur: Cur | null = null; // rule 3, one pass
  for (const e of evs) {
    switch (e.direction) {
      case D.in:
        if (cur === null) { cur = { inEv: e, breakFrom: null, breakMs: 0 }; break; }
        if (sameShift(e, cur.inEv)) { lone.push({ ev: e, why: 'duplicate_in', kept: cur.inEv.event_id }); break; }
        finish(cur, null, WI.missing_out); // the earlier in never got its out
        cur = { inEv: e, breakFrom: null, breakMs: 0 };
        break;
      case D.out:
        if (cur === null) { lone.push({ ev: e, why: 'orphan_out' }); break; }
        finish(cur, e, WI.closed);
        cur = null;
        break;
      case D.break_start:
        if (cur === null || cur.breakFrom !== null) { lone.push({ ev: e, why: 'orphan_break' }); break; }
        cur.breakFrom = e;
        break;
      case D.break_end:
        if (cur === null || cur.breakFrom === null) { lone.push({ ev: e, why: 'orphan_break' }); break; }
        cur.breakMs += t(e.effective_at) - t(cur.breakFrom.effective_at);
        cur.breakFrom = null;
        break;
      default: {
        const never: never = e.direction; // C01 CHECK allows 1..4 only
        throw new Error(`unknown direction ${String(never)}`);
      }
    }
  }
  // Still open at the end of the stream: 2101. A running break is normal here and is not flagged. 2103 is set only at day close.
  if (cur !== null) all.push(build(cur.inEv, null, WI.open, 0));

  const intervals = all.filter(i => i.work_date === date); // rule 7
  const unpaired: Unpaired[] = lone.filter(u => eventWorkDate(u.ev, ctx) === date).map(u => ({
    event_ref: u.ev.event_id, why: u.why, branch_ref: u.ev.branch_ref, post_ref: u.ev.post_ref, schedule_ref: u.ev.schedule_ref,
    kept_event_ref: u.kept ?? null,
  }));
  const worked_minutes = intervals.reduce((n, i) => n + (i.state === WI.closed ? i.worked_minutes ?? 0 : 0), 0);
  return { work_date: date, intervals, unpaired, worked_minutes, derivation_version: DERIVATION_VERSION };
}

// ---- diff of derived intervals against stored rows ------------------------------------------------------------
export interface StoredInterval { interval_id: Uuid; in_event_ref: Uuid; out_event_ref: Uuid | null; worked_minutes: number | null; state: number }
export type IntervalOp =
  | { op: 'insert'; d: Interval; supersedes: Uuid | null }
  | { op: 'fill'; interval_id: Uuid; d: Interval }          // same row: 2101 -> 2102 | 2103 (lld 3.3)
  | { op: 'supersede'; interval_id: Uuid; from: number };   // old row -> 2104, always before its replacement insert

/** supersedeFrozen is true only in closeDay of a re-close after a reopen; then a changed 2105 row moves to 2104. */
export function diffIntervals(stored: StoredInterval[], derived: Interval[], supersedeFrozen: boolean): IntervalOp[] {
  const live = new Map(stored.filter(s => s.state !== WI.superseded).map(s => [s.in_event_ref, s] as const));
  const ops: IntervalOp[] = [];
  for (const d of derived) {
    const s = live.get(d.in_event_ref);
    if (!s) { ops.push({ op: 'insert', d, supersedes: null }); continue; }
    live.delete(d.in_event_ref);
    const sameState = s.state === d.state || (s.state === WI.day_closed && d.state === WI.closed);
    if (sameState && s.out_event_ref === d.out_event_ref && s.worked_minutes === d.worked_minutes) continue; // nothing changed
    if (s.state === WI.open) { ops.push({ op: 'fill', interval_id: s.interval_id, d }); continue; }
    if (s.state === WI.day_closed && !supersedeFrozen) continue; // frozen day: leave it
    ops.push({ op: 'supersede', interval_id: s.interval_id, from: s.state });
    ops.push({ op: 'insert', d, supersedes: s.interval_id });
  }
  for (const s of live.values()) { // stored row with no derived twin: its in-event no longer counts on this date
    if (s.state === WI.closed || s.state === WI.missing_out || (s.state === WI.day_closed && supersedeFrozen)) {
      ops.push({ op: 'supersede', interval_id: s.interval_id, from: s.state });
    }
  }
  return ops;
}

// ---- dayMark (lld 7.4 with R9 codes) ----------------------------------------------------------------------------
const LEAVE_MARK: Record<number, number> = {
  [LT.CL]: DAY_MARK.CL, [LT.SL]: DAY_MARK.SL, [LT.EL]: DAY_MARK.EL, [LT.UL]: DAY_MARK.UL,
  [LT.EM]: DAY_MARK.EM, [LT.CO]: DAY_MARK.CO, [LT.HD]: DAY_MARK.H,
};
const PLANNED = [AS.confirmed, AS.fulfilled, AS.no_show] as readonly number[];

/** K11: weekly off, unassigned and future day are read marks, never stored (no day_mark row; C01's check keeps 1..11). */
export const UNSTORED_MARKS: readonly number[] = [DAY_MARK.WO, DAY_MARK.UA, DAY_MARK.FD];
const NO_FACTS: DayFacts = { weekly_off: false, future: false };

/** ISO weekday of a local date: 1 Monday to 7 Sunday (the unit of setting weekly_off_days and schedule.days). */
export const isoWeekday = (d: LocalDate): number => ((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
/** Setting weekly_off_days is a JSON array of ISO weekdays. Unset or malformed: no day is a weekly off. */
export function isWeeklyOff(d: LocalDate, weekly_off_days: unknown): boolean {
  return Array.isArray(weekly_off_days) && weekly_off_days.includes(isoWeekday(d));
}

/**
 * 1 P if any interval is closed (work on a weekly off or a holiday is still P). 2 approved leave: its code (half day or HD: H).
 * 3 P with needs_correction if any interval is open or missing_out. 4 HOL on an active org holiday. 5 FD after today: never
 * absent. 6 A if a shift was planned (1802, 1803, 1804): a planned shift beats the weekly off. 7 WO on a weekly-off weekday.
 * 8 UA: nothing planned on a working day. 5, 7 and 8 are UNSTORED_MARKS (no row). OS (other site) is not derived in S1.
 * excused (lld 7.4 rule 6) has no input here and stays false; the export reads exception_item.resolution = marked_excused itself.
 */
export function dayMark(worked: WorkedDay, plan: Array<{ state: number }>, leave: LeaveOnDay | null, holiday: boolean, facts: DayFacts = NO_FACTS): DayMarkOut {
  const has = (s: number): boolean => worked.intervals.some(i => i.state === s);
  const none = { needs_correction: false, excused: false, leave_request_ref: null };
  if (has(WI.closed)) return { ...none, mark: DAY_MARK.P };
  if (leave) {
    const mark = leave.half_day ? DAY_MARK.H : LEAVE_MARK[leave.leave_type];
    if (mark === undefined) throw new Error(`unknown leave_type ${leave.leave_type}`);
    return { ...none, mark, leave_request_ref: leave.leave_request_ref };
  }
  if (has(WI.open) || has(WI.missing_out)) return { ...none, mark: DAY_MARK.P, needs_correction: true };
  if (holiday) return { ...none, mark: DAY_MARK.HOL };
  if (facts.future) return { ...none, mark: DAY_MARK.FD };
  if (plan.some(p => PLANNED.includes(p.state))) return { ...none, mark: DAY_MARK.A };
  if (facts.weekly_off) return { ...none, mark: DAY_MARK.WO };
  return { ...none, mark: DAY_MARK.UA };
}

// ---- correction reasons a worker or supervisor picks (K15). Not AUDIT_REASON: that list is the system's history reasons. ----
/** The plain word of each CORRECTION_REASON code (C01 enum). Proposed from FA-03; Mohan confirms. */
export const CORRECTION_REASON_WORD: Record<number, string> = {
  [CR.forgot_check_in]: 'Forgot to check in', [CR.forgot_check_out]: 'Forgot to check out', [CR.no_signal]: 'Phone had no signal',
  [CR.phone_problem]: 'App or phone problem', [CR.face_check_failed]: 'Face check failed', [CR.wrong_post]: 'Worked at another post',
  [CR.other]: 'Other',
};
/** The pick list in the order setting correction_reasons gives (seeded owner default: all seven). Unknown codes are dropped; unset: all. */
export function reasonList(setting: unknown): Array<{ code: number; word: string }> {
  const codes = Array.isArray(setting) ? setting.filter((c): c is number => typeof c === 'number' && c in CORRECTION_REASON_WORD)
    : Object.values(CR) as number[];
  return codes.map(code => ({ code, word: CORRECTION_REASON_WORD[code]! }));
}
/** A picked reason other than `other` needs no typed text: its word is stored as reason_text (C01 keeps reason_text non-empty). */
export function reasonText(request_reason: number | null | undefined, text: string): string {
  const typed = (text ?? '').trim();
  if (typed !== '' || request_reason === null || request_reason === undefined || request_reason === CR.other) return typed;
  return CORRECTION_REASON_WORD[request_reason] ?? '';
}
const badPick = (r: number | null | undefined): boolean => r !== null && r !== undefined && !(r in CORRECTION_REASON_WORD);

// ---- correction request check -------------------------------------------------------------------------------------
export interface CorrectionRequest {
  correction_id: Uuid; staff_ref: Uuid; kind: number;
  proposed: { effective_at: Instant; post_ref: Uuid; schedule_ref: Uuid | null };
  reason_code: number; reason_text: string;
  request_reason?: number | null; // CORRECTION_REASON the requester picked (K15). Omitted: typed text only, as before
}
export type CorrectionCheck = 'kind_not_supported' | 'reason_required' | 'bad_reason' | 'bad_effective_at';
/** Kinds 1 add_missed_in and 2 add_missed_out only. RFC 3339 UTC instants only (E4). A pick other than `other` needs no typed text. */
export function validateCorrection(r: CorrectionRequest): CorrectionCheck | null {
  if (r.kind !== CORRECTION_KIND.add_missed_in && r.kind !== CORRECTION_KIND.add_missed_out) return 'kind_not_supported';
  if (badPick(r.request_reason)) return 'bad_reason';
  if (reasonText(r.request_reason, r.reason_text) === '') return 'reason_required';
  if (Number.isNaN(t(r.proposed.effective_at)) || !/Z$/.test(r.proposed.effective_at)) return 'bad_effective_at';
  return null;
}

// ---- correct (rule 11 item 2): all five kinds of lld 8.2 E19 ---------------------------------------------------------
export type CorrectCheck = 'bad_kind' | 'reason_required' | 'bad_reason' | 'target_required' | 'target_not_allowed' | 'bad_effective_at';
const isUtc = (v: unknown): boolean => typeof v === 'string' && /Z$/.test(v) && !Number.isNaN(t(v));
/**
 * Shape of a correction before any read. Kinds 1 and 2 add an event: no target, a UTC effective_at. Kind 3 re-times a target:
 * target and a UTC effective_at. Kinds 4 and 5 act on a target only.
 */
export function checkCorrect(c: { kind: number; target_event_ref: Uuid | null; proposed_value: { effective_at?: Instant } | null; reason_text: string;
  request_reason?: number | null }): CorrectCheck | null {
  if (!(Object.values(CORRECTION_KIND) as number[]).includes(c.kind)) return 'bad_kind';
  if (badPick(c.request_reason)) return 'bad_reason';
  if (reasonText(c.request_reason, c.reason_text) === '') return 'reason_required';
  const add = c.kind === CORRECTION_KIND.add_missed_in || c.kind === CORRECTION_KIND.add_missed_out;
  if (add && c.target_event_ref) return 'target_not_allowed';
  if (!add && !c.target_event_ref) return 'target_required';
  if ((add || c.kind === CORRECTION_KIND.change_time) && !isUtc(c.proposed_value?.effective_at)) return 'bad_effective_at';
  return null;
}
/** The event state each kind acts on (lld 8.2 E19): change_time an accepted event, approve a held one, void either. */
export function targetStateOk(kind: number, state: number): boolean {
  if (kind === CORRECTION_KIND.change_time) return state === ES.accepted || state === ES.pending_approval;   // a held punch can be re-timed: the held one is declined
  if (kind === CORRECTION_KIND.approve_failed_check) return state === ES.pending_approval;
  if (kind === CORRECTION_KIND.void) return state === ES.pending_approval || state === ES.accepted;
  return false;
}
