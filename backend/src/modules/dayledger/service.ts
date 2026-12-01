// Day ledger service: the public API of module dayledger (rule 4). Other modules call index.ts, never repo.ts.
// The caller owns the transaction. Every state move writes its history row (C02 appendAudit) in the same tx (E5); every
// exception and day-close change also appends an event_log row (C02 appendEventLog) for the live feed (rule 11 item 2).
// attendance_event is never written here: corrections call C06 addCorrectionEvent and moveEvent (rule 11 item 1).
import { appendAudit, type ActorRole } from '../platform/audit';
import { appendEventLog } from '../platform/eventlog';
import { systemActor } from '../platform/actors';
import { addCorrectionEvent, moveEvent } from '../attendance';
import {
  ASSIGNMENT_STATE, ATTENDANCE_EVENT_STATE as ES, AUDIT_REASON as AR, CORRECTION_KIND, CORRECTION_STATE as COR, DAY_CLOSE_STATE as DC, DAY_MARK,
  DAY_MARK_STATE as DM, DIRECTION, EXCEPTION_ITEM_STATE as EX, EXCEPTION_KIND as K, EXCEPTION_RESOLUTION as RES, WORK_INTERVAL_STATE as WI,
  placeOf,
} from '../../shared/state-codes';
import type { CorrectionRow, DayCloseCounts, DayCloseRow as DayCloseWire, ExceptionRow } from '../../shared/wire';
import { liveCheckInOn } from './queue/repo';
import { dayledgerRepo as repo, type BranchInfo, type DayMarkRow, type EventRow, type StateTable } from './repo';
import {
  DERIVATION_VERSION, MOVES, SEVERITY, UNSTORED_MARKS, addDays, checkCorrect, dayMark, diffIntervals, eventWorkDate, exceptionKey, isWeeklyOff,
  localDate, reasonList, reasonText, targetStateOk, validateCorrection, workedDay, type CorrectCheck, type CorrectionCheck, type CorrectionRequest,
} from './rules';
import type { DayMarkOut, Ev, Instant, LeaveOnDay, LocalDate, PlanInstance, Tx, Uuid, WorkedCtx, WorkedDay } from './types';

export type { ActorRole };
export interface Who { actor_id: Uuid; actor_role: ActorRole; via: string }
export interface Reason { code: number; text?: string }

/**
 * What index.ts binds: the clock, the id minter and C03's reopen check. C02 (audit, event log, system actor) and C06
 * (addCorrectionEvent, moveEvent) are called directly, by their rule 11 names. A missing port is a STOP, never a stub in src.
 */
export interface Deps {
  now(): Date;
  newId(): Uuid;
  canReopen(tx: Tx, actor_id: Uuid): Promise<boolean>;                       // C03 canReopen (rule 11 item 4). false refuses.
}

export class DayLedgerError extends Error {
  constructor(public code: 'illegal_move' | 'state_changed' | 'branch_not_found' | 'post_not_found' | 'setting_missing', msg: string) {
    super(`${code}: ${msg}`); this.name = 'DayLedgerError';
  }
}

const iso = (d: Date): Instant => d.toISOString();
const SYS_RULE: Reason = { code: AR.system_rule };
const sysWho = async (tx: Tx): Promise<Who> => ({ actor_id: await systemActor(tx, 'dayledger'), actor_role: 'system', via: 'dayledger' });

// ==== history and feed rows ============================================================================================
/** event_log kinds this module writes (C02 SYNC_EVENT_KIND style). Only exception and day-close rows go to the feed. */
export const FEED_KIND: Partial<Record<StateTable, { created: string; moved: string }>> = {
  exception_item: { created: 'exception.created', moved: 'exception.moved' },
  day_close: { created: 'day_close.created', moved: 'day_close.moved' },
};
type Place = { staff_ref?: unknown; branch_ref?: unknown; post_ref?: unknown };
const ref = (v: unknown): Uuid | null => (typeof v === 'string' ? v : null);

/** One event_log row with branch_ref and post_ref set (rule 11 item 2). A day close has no post, so its post_ref is null. */
async function feed(tx: Tx, table: StateTable, id: Uuid, from: number | null, to: number, who: Who, row: Place, request_id: Uuid | null, extra: Record<string, unknown> = {}): Promise<void> {
  const k = FEED_KIND[table];
  if (!k) return;
  await appendEventLog(tx, { kind: from === null ? k.created : k.moved, entity_type: placeOf(to), entity_id: id, actor_id: who.actor_id,
    staff_ref: ref(row.staff_ref), branch_ref: ref(row.branch_ref), post_ref: ref(row.post_ref), request_id, payload: { from, to, ...extra } });
}

/** Update with the `state = from` guard, write the audit row and the feed row. false = no row matched, nothing written. */
async function writeMove(tx: Tx, table: StateTable, id: Uuid, from: number, to: number, who: Who, reason: Reason,
  set: Record<string, unknown>, request_id: Uuid | null): Promise<boolean> {
  const clean = Object.fromEntries(Object.entries(set).filter(([, v]) => v !== undefined));
  const row = await repo.move(tx, table, id, from, to, clean);
  if (!row) return false;
  const cols = Object.keys(clean);
  await appendAudit(tx, { entity_type: placeOf(to), entity_id: id, actor_id: who.actor_id, actor_role: who.actor_role, via: who.via,
    reason_code: reason.code, reason_text: reason.text ?? null, from_state: from, to_state: to, request_id,
    changed_fields: cols.length ? Object.fromEntries(cols.map(c => [c, { old: null, new: clean[c] }])) : null });
  await feed(tx, table, id, from, to, who, row, request_id);
  return true;
}

/** The one door for every state move here (E1, E5): check the move, update, write the history row. */
export async function moveState(tx: Tx, table: StateTable, id: Uuid, from: number, to: number, who: Who, reason: Reason,
  set: Record<string, unknown> = {}, request_id: Uuid | null = null): Promise<void> {
  if (!(MOVES[from] ?? []).includes(to)) throw new DayLedgerError('illegal_move', `${table} ${from} -> ${to}`);
  if (!(await writeMove(tx, table, id, from, to, who, reason, set, request_id))) throw new DayLedgerError('state_changed', `${table} ${id} is not in ${from}`);
}
async function created(tx: Tx, table: StateTable, id: Uuid, to: number, who: Who, reason: Reason, place: Place = {}, request_id: Uuid | null = null, extra: Record<string, unknown> = {}): Promise<void> {
  await appendAudit(tx, { entity_type: placeOf(to), entity_id: id, actor_id: who.actor_id, actor_role: who.actor_role, via: who.via,
    reason_code: reason.code, reason_text: reason.text ?? null, from_state: null, to_state: to, request_id });
  await feed(tx, table, id, null, to, who, place, request_id, extra);
}

// ==== exception_item: the only door (rule 8) =========================================================================
export interface RaiseArgs {
  kind: number; source_ref: Uuid; staff_ref: Uuid | null; branch_ref: Uuid | null; post_ref: Uuid | null; schedule_ref: Uuid | null;
  idempotency_key?: string; // C01 format '<kind>:<source_ref>:<version>'. Omitted: built here from the cause history.
  actor_id?: Uuid;          // omitted: the dayledger system actor
  kept_event_ref?: Uuid | null;       // K16, kind 4 only: the punch that was kept
  superseded_event_ref?: Uuid | null; // K16, kind 4 only: the punch the conflict sets aside (null when it was never stored)
  work_date?: LocalDate | null;       // kind 2 only (request R10): the shift's local work date; source_ref is then the assignment
  raised_at?: Instant;                // omitted: now. Kind 6 (an exit): the first outside point's time. due_by counts from it.
  feed_payload?: Record<string, unknown>;   // merged into the exception.created feed row beside {from, to} (kind 6: kind and live)
}
/**
 * Raise once. Any writing module may call it in its own transaction: it goes through C01 exception_item_raise (SECURITY DEFINER),
 * so the caller's role needs no INSERT on exception_item. A retried raise returns the existing item and writes no history.
 * due_by = raised_at + setting exception_due_minutes (open key). Unset: due_by is null and the item is still raised.
 */
export async function raise(tx: Tx, d: Deps, a: RaiseArgs): Promise<{ exception_id: Uuid; created: boolean }> {
  const severity = SEVERITY[a.kind];
  if (severity === undefined) throw new Error(`unknown exception kind ${a.kind}`);
  const key = a.idempotency_key ?? exceptionKey(a.kind, a.source_ref, (await repo.closedCauseCount(tx, a.kind, a.source_ref)) + 1);
  if (key.trim() === '') throw new Error('idempotency_key is empty');
  const now = a.raised_at ? new Date(a.raised_at) : d.now();
  let due_by: Instant | null = null;
  const b = a.branch_ref ? await repo.branch(tx, a.branch_ref) : null;
  if (b) {
    const s = (await repo.settingsAt(tx, { org_ref: b.org_ref, branch_ref: b.branch_ref, keys: ['exception_due_minutes'], at: iso(now) }))
      .get('exception_due_minutes');
    if (typeof s?.value === 'number') due_by = iso(new Date(now.getTime() + s.value * 60_000));
  }
  const who: Who = a.actor_id ? { actor_id: a.actor_id, actor_role: 'system', via: 'dayledger' } : await sysWho(tx);
  const id = d.newId();
  const got = await repo.raise(tx, { id, kind: a.kind, severity, staff_ref: a.staff_ref, branch_ref: a.branch_ref, post_ref: a.post_ref,
    schedule_ref: a.schedule_ref, source_ref: a.source_ref, raised_at: iso(now), due_by, key, actor: who.actor_id,
    kept: a.kept_event_ref ?? null, superseded: a.superseded_event_ref ?? null, work_date: a.work_date ?? null });
  if (got !== id) return { exception_id: got, created: false };
  await created(tx, 'exception_item', id, EX.raised, who, SYS_RULE, a, null, a.feed_payload);
  return { exception_id: id, created: true };
}

/** The columns an exception move may set (C11 E18). resolution_note is the action's reason text. */
export interface ExceptionSet { assigned_to?: Uuid; resolution?: number; resolved_by?: Uuid; resolved_at?: Instant; resolution_note: string; due_by?: Instant }
/**
 * Rule 11 item 2. Moves exception_item from `from` to `to` with a `state = from` guard; `to` equal to `from` records a note
 * (C11 mark_coming). Writes the audit row (entity 42, with request_id) and the event_log row. Returns false, and writes
 * nothing, when no row matched. An arrow lld 4.1 does not have throws DayLedgerError('illegal_move').
 */
export async function moveException(tx: Tx, a: {
  exception_id: Uuid; from: number; to: number; who: Who; reason_code: number; reason_text: string; request_id: Uuid | null; set: ExceptionSet;
}): Promise<boolean> {
  if (a.to !== a.from && !(MOVES[a.from] ?? []).includes(a.to)) throw new DayLedgerError('illegal_move', `exception_item ${a.from} -> ${a.to}`);
  return writeMove(tx, 'exception_item', a.exception_id, a.from, a.to, a.who, { code: a.reason_code, text: a.reason_text }, { ...a.set }, a.request_id);
}

export type TransitionFail = 'not_found' | 'illegal_move' | 'resolution_required' | 'note_required';
/**
 * open (assign), escalate, resolve, auto-clear, dismiss. A retry of a move that already happened returns replay: true.
 * resolve needs a resolution (EXCEPTION_RESOLUTION) and a note. dismiss needs a note.
 */
export async function transitionException(tx: Tx, d: Deps, a: {
  exception_id: Uuid; to: number; who: Who; reason: Reason; resolution?: number; note?: string; assigned_to?: Uuid;
}): Promise<{ ok: true; replay: boolean } | { ok: false; code: TransitionFail }> {
  const row = await repo.exceptionForUpdate(tx, a.exception_id);
  if (!row) return { ok: false, code: 'not_found' };
  if (row.state === a.to) return { ok: true, replay: true };
  if (!(MOVES[row.state] ?? []).includes(a.to)) return { ok: false, code: 'illegal_move' };
  const note = a.note?.trim() ?? '';
  const done = { resolved_by: a.who.actor_id, resolved_at: iso(d.now()) };
  let set: Record<string, unknown> = {};
  if (a.to === EX.resolved) {
    if (!a.resolution || !Object.values(RES).includes(a.resolution as never)) return { ok: false, code: 'resolution_required' };
    if (!note) return { ok: false, code: 'note_required' };
    set = { ...done, resolution: a.resolution, resolution_note: note };
  } else if (a.to === EX.dismissed) {
    if (!note) return { ok: false, code: 'note_required' };
    set = { ...done, resolution: RES.dismissed, resolution_note: note };
  } else if (a.to === EX.auto_cleared) {
    set = done;
  } else if (a.to === EX.open && a.assigned_to) {
    set = { assigned_to: a.assigned_to };
  }
  await moveState(tx, 'exception_item', a.exception_id, row.state, a.to, a.who, a.reason, set);
  return { ok: true, replay: false };
}

/** Auto-clear one open exception by the system (the move a late-login item makes when it clears itself: 4205). A dismissed, resolved or cleared item is left as it is. Returns true when it moved. */
export async function autoClear(tx: Tx, d: Deps, exception_id: Uuid, text: string): Promise<boolean> {
  const t = await transitionException(tx, d, { exception_id, to: EX.auto_cleared, who: await sysWho(tx), reason: { code: AR.system_rule, text } });
  return t.ok && !t.replay;
}

// ==== one staff-day ===================================================================================================
/** lld 7.1 window: [date - 1 day, date + 2 days) UTC. */
export function windowOf(date: LocalDate): { from: Instant; to: Instant } {
  return { from: `${addDays(date, -1)}T00:00:00.000Z`, to: `${addDays(date, 2)}T00:00:00.000Z` };
}
const WINDOW_KEYS = ['early_window_min', 'late_window_min'] as const; // seeded 180 / 180 (C01 seed, reference_default)

interface Day { events: Ev[]; ctx: WorkedCtx; bound: Record<string, Uuid>; leave: LeaveOnDay | null; holiday: boolean; undecidedIn: boolean }
// shortcut: settings and holidays are read for the branch that asked (the event's or the close's), not the anchor branch. Upgrade when one staff-day spans branches with different setting rows.
async function loadDay(tx: Tx, staff_ref: Uuid, date: LocalDate, b: BranchInfo): Promise<Day> {
  const at = await repo.localMidnight(tx, date, b.time_zone);
  const s = await repo.settingsAt(tx, { org_ref: b.org_ref, branch_ref: b.branch_ref, keys: [...WINDOW_KEYS], at });
  const bound: Record<string, Uuid> = {};
  const n: Record<string, number> = {};
  for (const k of WINDOW_KEYS) {
    const row = s.get(k);
    if (typeof row?.value !== 'number') throw new DayLedgerError('setting_missing', k);
    bound[k] = row.setting_id; n[k] = row.value;
  }
  const { from, to } = windowOf(date);
  const ctx: WorkedCtx = { tz: b.time_zone, plan: await repo.plan(tx, staff_ref, date), early_window_min: n.early_window_min!, late_window_min: n.late_window_min! };
  return {
    events: await repo.events(tx, staff_ref, from, to), ctx,
    // shortcut: any undecided check-in of the work date counts, not only one before the orphan. Upgrade if a late held check-in must not mask an earlier orphan.
    undecidedIn: (await repo.undecidedIns(tx, staff_ref, from, to)).some(e => eventWorkDate(e, ctx) === date),
    bound, leave: await repo.leaveOn(tx, staff_ref, date), holiday: await repo.holidayOn(tx, b.org_ref, date),
  };
}

async function persistIntervals(tx: Tx, d: Deps, a: { staff_ref: Uuid; date: LocalDate; wd: WorkedDay; bound: Record<string, Uuid>;
  supersedeFrozen: boolean; who: Who; reason: Reason }): Promise<number> {
  const ops = diffIntervals(await repo.storedIntervals(tx, a.staff_ref, a.date), a.wd.intervals, a.supersedeFrozen);
  for (const o of ops) {
    if (o.op === 'supersede') {
      await moveState(tx, 'work_interval', o.interval_id, o.from, WI.superseded, a.who, a.reason);
    } else if (o.op === 'fill') {
      const x = o.d;
      await moveState(tx, 'work_interval', o.interval_id, WI.open, x.state, a.who, a.reason, {
        out_event_ref: x.out_event_ref, end_at: x.end_at, worked_minutes: x.worked_minutes,
        early_leave_minutes: x.early_leave_minutes, roster_delta_minutes: x.roster_delta_minutes });
    } else {
      const id = d.newId();
      await repo.insertInterval(tx, { id, staff_ref: a.staff_ref, d: o.d, supersedes: o.supersedes, at: iso(d.now()), by: a.who.actor_id,
        version: DERIVATION_VERSION, settings_bound: a.bound });
      await created(tx, 'work_interval', id, o.d.state, a.who, a.reason);
    }
  }
  return ops.length;
}

/** Unpaired work (lld 7.5): a 2103 interval, an orphan out or an orphan break raise kind 3; a duplicate in raises kind 4. */
async function raiseUnpaired(tx: Tx, d: Deps, staff_ref: Uuid, wd: WorkedDay, undecidedIn: boolean): Promise<{ outstanding3: Set<Uuid>; raised: Uuid[] }> {
  const outstanding3 = new Set<Uuid>();
  const raised: Uuid[] = [];
  for (const i of wd.intervals) {
    if (i.state !== WI.missing_out) continue;
    outstanding3.add(i.in_event_ref);
    raised.push((await raise(tx, d, { kind: K.missed_punch, source_ref: i.in_event_ref, staff_ref, branch_ref: i.branch_ref,
      post_ref: i.post_ref, schedule_ref: i.schedule_ref })).exception_id);
  }
  for (const u of wd.unpaired) {
    // A received or held check-in may still pair with this break or out; if it is rejected the next derivation raises it.
    if (undecidedIn && (u.why === 'orphan_break' || u.why === 'orphan_out')) continue;
    const kind = u.why === 'duplicate_in' ? K.sync_conflict : K.missed_punch;
    if (kind === K.missed_punch) outstanding3.add(u.event_ref);
    raised.push((await raise(tx, d, { kind, source_ref: u.event_ref, staff_ref, branch_ref: u.branch_ref, post_ref: u.post_ref,
      schedule_ref: u.schedule_ref, ...(kind === K.sync_conflict ? { kept_event_ref: u.kept_event_ref, superseded_event_ref: u.event_ref } : {}) })).exception_id);
  }
  return { outstanding3, raised };
}

/** The staff-day belongs to the branch of its earliest interval, else of its earliest planned shift that date (lld 7.4 anchor). */
function anchorOf(wd: WorkedDay, plan: PlanInstance[], date: LocalDate): { branch_ref: Uuid; post_ref: Uuid; schedule_ref: Uuid | null } | null {
  const i = wd.intervals[0];
  if (i) return { branch_ref: i.branch_ref, post_ref: i.post_ref, schedule_ref: i.schedule_ref };
  const p = plan.find(x => x.work_date === date);
  return p ? { branch_ref: p.branch_ref, post_ref: p.post_ref, schedule_ref: p.schedule_ref } : null;
}

function sameMark(r: DayMarkRow, n: Omit<DayMarkRow, 'day_mark_id' | 'state'>): boolean {
  const kb = (o: Record<string, Uuid>) => JSON.stringify(Object.keys(o).sort().map(k => [k, o[k]]));
  return r.mark === n.mark && r.branch_ref === n.branch_ref && r.post_ref === n.post_ref && r.schedule_ref === n.schedule_ref
    && r.leave_request_ref === n.leave_request_ref && r.worked_minutes === n.worked_minutes && r.needs_correction === n.needs_correction
    && r.excused === n.excused && kb(r.settings_bound) === kb(n.settings_bound);
}

/**
 * Write the day_mark row (rule 3: C07 is its writer). It binds the setting rows in force at the work date (rule 6).
 * Same result: no write. Changed: the live row moves to 6703 and a new 6701 row supersedes it. An unstored mark (WO, UA, FD): the live row moves to 6703.
 * A frozen row (6702, closed day) changes only on a re-close (supersedeFrozen).
 */
async function writeDayMark(tx: Tx, d: Deps, a: { staff_ref: Uuid; date: LocalDate; out: DayMarkOut; wd: WorkedDay;
  anchor: ReturnType<typeof anchorOf>; bound: Record<string, Uuid>; supersedeFrozen: boolean; who: Who; reason: Reason }): Promise<Uuid | null> {
  const live = await repo.liveDayMark(tx, a.staff_ref, a.date);
  if (live && live.state === DM.frozen && !a.supersedeFrozen) return live.day_mark_id;
  const next = UNSTORED_MARKS.includes(a.out.mark) ? null : {
    mark: a.out.mark, branch_ref: a.anchor?.branch_ref ?? null, post_ref: a.anchor?.post_ref ?? null, schedule_ref: a.anchor?.schedule_ref ?? null,
    leave_request_ref: a.out.leave_request_ref, worked_minutes: a.wd.worked_minutes, needs_correction: a.out.needs_correction,
    excused: a.out.excused, settings_bound: a.bound,
  };
  if (live && next && sameMark(live, next)) return live.day_mark_id;
  if (live) await moveState(tx, 'day_mark', live.day_mark_id, live.state, DM.superseded, a.who, a.reason);
  if (!next) return null;
  const id = d.newId();
  await repo.insertDayMark(tx, { day_mark_id: id, staff_ref: a.staff_ref, work_date: a.date, ...next, version: DERIVATION_VERSION,
    supersedes: live?.day_mark_id ?? null, at: iso(d.now()), by: a.who.actor_id });
  await created(tx, 'day_mark', id, DM.computed, a.who, a.reason);
  return id;
}

export interface RecomputeArgs { staff_ref: Uuid; branch_ref: Uuid; date: LocalDate; who: Who; reason: Reason }
/**
 * Recompute one staff-day from accepted events: intervals, unpaired exceptions, kind-3 self-clear, day_mark.
 * A day whose branch close is 4303 is not touched (lld 9.2 step 7); only closeDay after a reopen changes it.
 */
export async function recomputeDay(tx: Tx, d: Deps, a: RecomputeArgs): Promise<{ wd: WorkedDay; changed: number; day_mark_id: Uuid | null } | { skipped: 'day_closed' }> {
  const b = await repo.branch(tx, a.branch_ref);
  if (!b) throw new DayLedgerError('branch_not_found', a.branch_ref);
  if (await repo.dayIsClosed(tx, a.branch_ref, a.date)) return { skipped: 'day_closed' };
  const day = await loadDay(tx, a.staff_ref, a.date, b);
  const wd = workedDay(day.events, a.date, day.ctx);
  const changed = await persistIntervals(tx, d, { staff_ref: a.staff_ref, date: a.date, wd, bound: day.bound, supersedeFrozen: false, who: a.who, reason: a.reason });
  const { outstanding3 } = await raiseUnpaired(tx, d, a.staff_ref, wd, day.undecidedIn);

  // A correction that closes the gap clears the kind-3 item (lld 7.5). Only events of this work date are judged.
  const mine = day.events.filter(e => eventWorkDate(e, day.ctx) === a.date).map(e => e.event_id);
  if (mine.length) {
    const open = await repo.openKind(tx, K.missed_punch, a.staff_ref, mine);
    const sys = open.length ? await sysWho(tx) : null;
    for (const x of open) {
      if (!outstanding3.has(x.source_ref)) await transitionException(tx, d, { exception_id: x.exception_id, to: EX.auto_cleared, who: sys!, reason: SYS_RULE });
    }
  }
  const plan = day.ctx.plan.filter(p => p.work_date === a.date);
  const out = dayMark(wd, plan, day.leave, day.holiday);
  const day_mark_id = await writeDayMark(tx, d, { staff_ref: a.staff_ref, date: a.date, out, wd, anchor: anchorOf(wd, plan, a.date),
    bound: day.bound, supersedeFrozen: false, who: a.who, reason: a.reason });
  return { wd, changed, day_mark_id };
}

/** Work date of an instant for a staff at a post: the planned shift's date (windows from settings), else the local date. */
export async function workDateOf(tx: Tx, a: { staff_ref: Uuid; post_ref: Uuid; schedule_ref: Uuid | null; at: Instant }): Promise<{ b: BranchInfo; date: LocalDate } | null> {
  const b = await repo.branchOfPost(tx, a.post_ref);
  if (!b) return null;
  const d0 = localDate(a.at, b.time_zone);
  const day = await loadDay(tx, a.staff_ref, d0, b);
  return { b, date: eventWorkDate({ effective_at: a.at, schedule_ref: a.schedule_ref }, day.ctx) };
}

/** Fills C02 sync step 7 (lld 9.2): is the event's work date closed at its branch? C02 raises kind 5 when true. */
export async function closedDay(tx: Tx, a: { staff_ref: Uuid; post_ref: Uuid; schedule_ref: Uuid | null; effective_at: Instant }): Promise<{ day_closed: boolean }> {
  const w = await workDateOf(tx, { ...a, at: a.effective_at });
  return { day_closed: w ? await repo.dayIsClosed(tx, w.b.branch_ref, w.date) : false };
}

/**
 * Rule 11 item 2. True when the branch's day holding `at` is closed (4303). Day close is per branch (rule 9 item 11).
 * shortcut: the day is the local date of `at` in the branch time zone; a night-shift punch after midnight is judged on the
 * next date. Upgrade by passing staff and schedule when a caller needs the shift's own work date (closedDay does that).
 */
export async function isDayClosed(tx: Tx, a: { branch_ref: Uuid; at: Instant }): Promise<boolean> {
  const b = await repo.branch(tx, a.branch_ref);
  if (!b) throw new DayLedgerError('branch_not_found', a.branch_ref);
  return repo.dayIsClosed(tx, a.branch_ref, localDate(a.at, b.time_zone));
}

/** Fills C02 sync step 8: after an event reaches 2004, recompute its work date and its local date (they differ on night shifts). */
export async function recomputeForEvent(tx: Tx, d: Deps, a: { staff_ref: Uuid; post_ref: Uuid; schedule_ref: Uuid | null; effective_at: Instant; who: Who }) {
  const w = await workDateOf(tx, { ...a, at: a.effective_at });
  if (!w) throw new DayLedgerError('post_not_found', a.post_ref);
  const dates = [...new Set([w.date, localDate(a.effective_at, w.b.time_zone)])].sort();
  const out = [];
  for (const date of dates) out.push(await recomputeDay(tx, d, { staff_ref: a.staff_ref, branch_ref: w.b.branch_ref, date, who: a.who, reason: { code: AR.sync_receive } }));
  return out;
}

// ==== day close, scoped to a branch (rule 9 item 11) ==================================================================
export interface Counts { present: number; absent: number; leave: number; ot_flagged: number }
export interface CloseArgs { date: LocalDate; branch_ref: Uuid; carry: Array<{ exception_ref: Uuid; reason_text: string }>; who: Who }
export type CloseResult =
  | { ok: true; replay: boolean; day_close_id: Uuid; version: number; counts: Counts; open_exception_count: number }
  | { ok: false; code: 'branch_not_found' | 'close_in_progress' | 'exceptions_not_carried' | 'exceptions_open'; details?: { exception_refs: Uuid[] } };

const lock = (tx: Tx, key: string) => tx.query('select pg_advisory_xact_lock(hashtextextended($1::text, 0))', [key]);
const LEAVE_MARKS: readonly number[] = [DAY_MARK.CL, DAY_MARK.SL, DAY_MARK.EL, DAY_MARK.UL, DAY_MARK.EM, DAY_MARK.CO, DAY_MARK.H];

/**
 * lld E21. Phase 1 reads, derives and raises unpaired exceptions (idempotent, so they stay even when the close is refused:
 * the caller COMMITS a refusal so the retry can name stable ids). Phase 2 writes the close, the intervals (2102 -> 2105),
 * the day marks (6701 -> 6702) and the counts. Open-exception policy: setting day_close_open_exceptions ('carry' | 'block');
 * unset means 'carry' (lld 12 item 3, built meanwhile).
 */
export async function closeDay(tx: Tx, d: Deps, a: CloseArgs): Promise<CloseResult> {
  await lock(tx, `day_close:${a.branch_ref}:${a.date}`);
  const b = await repo.branch(tx, a.branch_ref);
  if (!b) return { ok: false, code: 'branch_not_found' };
  const latest = await repo.latestClose(tx, a.branch_ref, a.date);
  if (latest?.state === DC.closed) {
    return { ok: true, replay: true, day_close_id: latest.day_close_id, version: latest.version,
      counts: latest.counts_at_close as unknown as Counts, open_exception_count: latest.open_exception_count ?? 0 };
  }
  if (latest?.state === DC.closing) return { ok: false, code: 'close_in_progress' };

  const { from, to } = windowOf(a.date);
  const days: Array<{ staff_ref: Uuid; wd: WorkedDay; out: DayMarkOut; anchor: ReturnType<typeof anchorOf>; bound: Record<string, Uuid> }> = [];
  const open = new Set<Uuid>();
  for (const staff_ref of await repo.candidateStaff(tx, a.branch_ref, a.date, from, to)) {
    const day = await loadDay(tx, staff_ref, a.date, b);
    const raw = workedDay(day.events, a.date, day.ctx);
    const plan = day.ctx.plan.filter(p => p.work_date === a.date);
    const anchor = anchorOf(raw, plan, a.date);
    if (anchor?.branch_ref !== a.branch_ref) continue; // belongs to another branch's close
    const wd = { ...raw, intervals: raw.intervals.map(i => (i.state === WI.open ? { ...i, state: WI.missing_out } : i)) }; // 2101 -> 2103 at close
    (await raiseUnpaired(tx, d, staff_ref, wd, day.undecidedIn)).raised.forEach(id => open.add(id));
    days.push({ staff_ref, wd, out: dayMark(wd, plan, day.leave, day.holiday), anchor, bound: day.bound });
  }
  const since = await repo.localMidnight(tx, addDays(a.date, -1), b.time_zone);
  (await repo.openForBranch(tx, a.branch_ref, since)).forEach(id => open.add(id));
  (await repo.carriedBefore(tx, a.branch_ref)).forEach(id => open.delete(id)); // carried once is not asked again
  const openIds = [...open].sort();
  const policy = (await repo.settingsAt(tx, { org_ref: b.org_ref, branch_ref: b.branch_ref, keys: ['day_close_open_exceptions'],
    at: await repo.localMidnight(tx, a.date, b.time_zone) })).get('day_close_open_exceptions')?.value;
  if (openIds.length && policy === 'block') return { ok: false, code: 'exceptions_open', details: { exception_refs: openIds } };
  const reasons = new Map(a.carry.filter(c => c.reason_text.trim() !== '').map(c => [c.exception_ref, c.reason_text] as const));
  const missing = openIds.filter(id => !reasons.has(id));
  if (missing.length) return { ok: false, code: 'exceptions_not_carried', details: { exception_refs: missing } };

  // Phase 2: write.
  const why: Reason = { code: AR.day_close, text: `day close ${a.date}` };
  let row = latest && latest.state === DC.open ? latest : null;
  if (!row) {
    const id = d.newId();
    const version = (latest?.version ?? 0) + 1;
    await repo.insertDayClose(tx, { id, branch_ref: a.branch_ref, date: a.date, version, dv: DERIVATION_VERSION,
      supersedes: latest?.day_close_id ?? null, at: iso(d.now()), by: a.who.actor_id });
    await created(tx, 'day_close', id, DC.open, a.who, why, { branch_ref: a.branch_ref });
    row = { day_close_id: id, version, state: DC.open, counts_at_close: null, open_exception_count: null, supersedes_day_close_ref: latest?.day_close_id ?? null };
  }
  const reclose = row.version > 1; // a close after a reopen may supersede frozen rows
  await moveState(tx, 'day_close', row.day_close_id, DC.open, DC.closing, a.who, why);
  for (const x of days) {
    await persistIntervals(tx, d, { staff_ref: x.staff_ref, date: a.date, wd: x.wd, bound: x.bound, supersedeFrozen: reclose, who: a.who, reason: why });
    for (const id of await repo.closedIntervalIds(tx, x.staff_ref, a.date)) await moveState(tx, 'work_interval', id, WI.closed, WI.day_closed, a.who, why);
    const mark = await writeDayMark(tx, d, { staff_ref: x.staff_ref, date: a.date, out: x.out, wd: x.wd, anchor: x.anchor, bound: x.bound,
      supersedeFrozen: reclose, who: a.who, reason: why });
    const live = mark ? await repo.liveDayMark(tx, x.staff_ref, a.date) : null;
    if (live && live.state === DM.computed) await moveState(tx, 'day_mark', live.day_mark_id, DM.computed, DM.frozen, a.who, why);
  }
  const counts: Counts = {
    present: days.filter(x => x.out.mark === DAY_MARK.P).length,
    absent: days.filter(x => x.out.mark === DAY_MARK.A).length,
    leave: days.filter(x => LEAVE_MARKS.includes(x.out.mark)).length,
    ot_flagged: await repo.otFlagged(tx, days.map(x => x.staff_ref), a.date),
  };
  const carried = openIds.map(id => ({ exception_ref: id, reason: reasons.get(id) }));
  await moveState(tx, 'day_close', row.day_close_id, DC.closing, DC.closed, a.who, why, {
    closed_at: iso(d.now()), closed_by: a.who.actor_id, counts_at_close: JSON.stringify(counts),
    open_exception_count: openIds.length, carried: JSON.stringify(carried) });
  if (row.supersedes_day_close_ref) await moveState(tx, 'day_close', row.supersedes_day_close_ref, DC.reopened, DC.superseded, a.who, why);
  return { ok: true, replay: false, day_close_id: row.day_close_id, version: row.version, counts, open_exception_count: openIds.length };
}

/** lld E22. Old row 4303 -> 4304 with the note; new row version + 1 at 4301. The next close moves the old row to 4305. */
export async function reopenDay(tx: Tx, d: Deps, a: { date: LocalDate; branch_ref: Uuid; reason_text: string; who: Who }):
  Promise<{ ok: true; day_close_id: Uuid; version: number } | { ok: false; code: 'not_closed' | 'reason_required' | 'reopen_not_permitted' }> {
  if (a.reason_text.trim() === '') return { ok: false, code: 'reason_required' };
  if (!(await d.canReopen(tx, a.who.actor_id))) return { ok: false, code: 'reopen_not_permitted' };
  await lock(tx, `day_close:${a.branch_ref}:${a.date}`);
  const latest = await repo.latestClose(tx, a.branch_ref, a.date);
  if (!latest || latest.state !== DC.closed) return { ok: false, code: 'not_closed' };
  const why: Reason = { code: AR.reopen, text: a.reason_text };
  await moveState(tx, 'day_close', latest.day_close_id, DC.closed, DC.reopened, a.who, why, { reopen_note: a.reason_text });
  const id = d.newId();
  await repo.insertDayClose(tx, { id, branch_ref: a.branch_ref, date: a.date, version: latest.version + 1, dv: DERIVATION_VERSION,
    supersedes: latest.day_close_id, at: iso(d.now()), by: a.who.actor_id });
  await created(tx, 'day_close', id, DC.open, a.who, why, { branch_ref: a.branch_ref });
  return { ok: true, day_close_id: id, version: latest.version + 1 };
}

// ==== corrections (lld 3.4, E09, E18 apply_correction, E19) ============================================================
// A correction never edits an event. Its effects go through C06 (rule 11 item 1): a new origin 2 event (addCorrectionEvent) and
// target moves (moveEvent), all in the caller's transaction. The recompute then supersedes old interval rows with new ones.
// A decided correction (2202, 2203) is final: it is never superseded (MOVES; the C01 check ties decision columns to 2202 and 2203).
// A later fix is a new correction on the resulting event. Only a requested one (2201) is superseded (2205) by a newer request.

/** The effects of an approved correction, by kind (lld 8.2 E19). Returns resulting_event_ref. */
async function applyEffects(tx: Tx, e: { correction_id: Uuid; kind: number; staff_ref: Uuid; branch_ref: Uuid; post_ref: Uuid;
  schedule_ref: Uuid | null; at: Instant; target: EventRow | null; who: Who; reason: Reason }): Promise<Uuid> {
  const move = (t: EventRow, to: number) => moveEvent(tx, { event_id: t.event_id, from: t.state, to, actor_id: e.who.actor_id,
    actor_role: e.who.actor_role, via: e.who.via, reason_code: e.reason.code, reason_text: e.reason.text });
  const add = (direction: number, supersedes: Uuid | null) => addCorrectionEvent(tx, { correction_id: e.correction_id, staff_ref: e.staff_ref,
    branch_ref: e.branch_ref, post_ref: e.post_ref, schedule_ref: e.schedule_ref, direction, occurred_at: e.at, who: e.who,
    supersedes_event_ref: supersedes });
  switch (e.kind) {
    case CORRECTION_KIND.add_missed_in: return (await add(DIRECTION.in, null)).event_id;
    case CORRECTION_KIND.add_missed_out: return (await add(DIRECTION.out, null)).event_id;
    case CORRECTION_KIND.change_time: {
      const t = e.target!;
      const r = await add(t.direction, t.event_id);
      await move(t, t.state === ES.pending_approval ? ES.declined : ES.superseded);   // 2003 may only go to accepted or declined (E1)
      return r.event_id;
    }
    case CORRECTION_KIND.approve_failed_check: await move(e.target!, ES.accepted); return e.target!.event_id;
    case CORRECTION_KIND.void: await move(e.target!, ES.declined); return e.target!.event_id;
    default: throw new Error(`unknown correction kind ${e.kind}`);
  }
}

export type CorrectFail = CorrectCheck | 'time_in_future' | 'self_action' | 'target_not_found' | 'target_state' | 'post_not_found' | 'branch_mismatch' | 'closed_day_reopen_required' | 'check_in_exists';
export interface CorrectArgs {
  staff_ref: Uuid; kind: number; target_event_ref: Uuid | null;
  proposed_value: { effective_at?: Instant; post_ref?: Uuid; schedule_ref?: Uuid } | null;
  branch_ref: Uuid; post_ref: Uuid; reason_code: number; reason_text: string; who: Who; request_id: Uuid | null;
  request_reason?: number | null; // CORRECTION_REASON picked on the screen (K15). A pick other than `other` may leave reason_text blank
}
/**
 * Rule 11 item 2: E09 with apply, for all five kinds of lld 8.2 E19. In the caller's transaction it writes the correction
 * (2201, then 2202 with the decision and resulting_event_ref), asks C06 for the event effects, and recomputes the staff-days.
 * Returns ok:false only before its first write. A closed day is refused (409 in C11): reopening is E22, not this path.
 */
/** Engineering limit: a typed correction time may run this far ahead of the server clock (clock jitter). Later is refused, never rolled back a day. */
const FUTURE_SLACK_MS = 60_000;
const isFuture = (d: Deps, at: Instant): boolean => Date.parse(at) > d.now().getTime() + FUTURE_SLACK_MS;
export async function correct(tx: Tx, d: Deps, a: CorrectArgs):
  Promise<{ ok: true; correction_id: Uuid; state: number; resulting_event_ref: Uuid | null } | { ok: false; code: CorrectFail }> {
  const bad = checkCorrect(a);
  if (bad) return { ok: false, code: bad };
  if (a.staff_ref === a.who.actor_id) return { ok: false, code: 'self_action' };
  const target = a.target_event_ref ? await repo.eventById(tx, a.target_event_ref) : null;
  if (a.target_event_ref && (!target || target.staff_ref !== a.staff_ref)) return { ok: false, code: 'target_not_found' };
  if (target && !targetStateOk(a.kind, target.state)) return { ok: false, code: 'target_state' };
  const at = a.proposed_value?.effective_at ?? target!.effective_at;
  if (a.proposed_value?.effective_at && isFuture(d, a.proposed_value.effective_at)) return { ok: false, code: 'time_in_future' };
  const schedule_ref = a.proposed_value?.schedule_ref ?? target?.schedule_ref ?? null;
  const w = await workDateOf(tx, { staff_ref: a.staff_ref, post_ref: a.post_ref, schedule_ref, at });
  if (!w) return { ok: false, code: 'post_not_found' };
  if (w.b.branch_ref !== a.branch_ref) return { ok: false, code: 'branch_mismatch' };
  const tw = target ? await workDateOf(tx, { staff_ref: a.staff_ref, post_ref: target.post_ref, schedule_ref: target.schedule_ref, at: target.effective_at }) : null;
  if (a.kind === CORRECTION_KIND.add_missed_in && await liveCheckInOn(tx, { staff_ref: a.staff_ref, work_date: w.date, schedule_ref })) return { ok: false, code: 'check_in_exists' };
  if (await repo.dayIsClosed(tx, w.b.branch_ref, w.date) || (tw && await repo.dayIsClosed(tx, tw.b.branch_ref, tw.date))) {
    return { ok: false, code: 'closed_day_reopen_required' };
  }

  // first write
  const id = d.newId();
  const now = iso(d.now());
  const text = reasonText(a.request_reason, a.reason_text);
  const reason: Reason = { code: a.reason_code, text };
  await repo.insertCorrection(tx, { id, staff_ref: a.staff_ref, target: a.target_event_ref, kind: a.kind, proposed: a.proposed_value,
    branch_ref: w.b.branch_ref, post_ref: a.post_ref, schedule_ref, work_date: w.date, reason_code: a.reason_code, reason_text: text,
    request_reason: a.request_reason ?? null, by: a.who.actor_id, at: now, inside: false });
  await created(tx, 'correction', id, COR.requested, a.who, reason, {}, a.request_id);
  const resulting = await applyEffects(tx, { correction_id: id, kind: a.kind, staff_ref: a.staff_ref, branch_ref: w.b.branch_ref, post_ref: a.post_ref,
    schedule_ref, at, target, who: a.who, reason });
  await moveState(tx, 'correction', id, COR.requested, COR.approved, a.who, reason,
    { decided_by: a.who.actor_id, decided_at: now, decision_note: text, resulting_event_ref: resulting }, a.request_id);
  const days = new Map<string, { branch_ref: Uuid; date: LocalDate }>([[`${w.b.branch_ref}:${w.date}`, { branch_ref: w.b.branch_ref, date: w.date }]]);
  if (tw) days.set(`${tw.b.branch_ref}:${tw.date}`, { branch_ref: tw.b.branch_ref, date: tw.date });
  for (const x of days.values()) await recomputeDay(tx, d, { staff_ref: a.staff_ref, branch_ref: x.branch_ref, date: x.date, who: a.who, reason });
  return { ok: true, correction_id: id, state: COR.approved, resulting_event_ref: resulting };
}

export type CorrectionFail = CorrectionCheck | 'time_in_future' | 'post_not_found' | 'not_found' | 'not_requested' | 'self_action' | 'reopen_not_permitted' | 'day_not_closed' | 'check_in_exists';

/** E09 request without apply (kinds 1 and 2). The client-minted correction_id is the idempotency key. */
export async function requestCorrection(tx: Tx, d: Deps, r: CorrectionRequest & { who: Who }):
  Promise<{ ok: true; replay: boolean; correction_id: Uuid; inside_closed_day: boolean } | { ok: false; code: CorrectionFail }> {
  const bad = validateCorrection(r);
  if (bad) return { ok: false, code: bad };
  const prior = await repo.correction(tx, r.correction_id, false);
  if (prior) return { ok: true, replay: true, correction_id: prior.correction_id, inside_closed_day: prior.inside_closed_day };
  if (isFuture(d, r.proposed.effective_at)) return { ok: false, code: 'time_in_future' };
  const w = await workDateOf(tx, { staff_ref: r.staff_ref, post_ref: r.proposed.post_ref, schedule_ref: r.proposed.schedule_ref, at: r.proposed.effective_at });
  if (!w) return { ok: false, code: 'post_not_found' };
  if (r.kind === CORRECTION_KIND.add_missed_in && await liveCheckInOn(tx, { staff_ref: r.staff_ref, work_date: w.date, schedule_ref: r.proposed.schedule_ref })) return { ok: false, code: 'check_in_exists' };
  const inside = await repo.dayIsClosed(tx, w.b.branch_ref, w.date); // set by the server, never by the client
  const text = reasonText(r.request_reason, r.reason_text);
  await repo.insertCorrection(tx, { id: r.correction_id, staff_ref: r.staff_ref, target: null, kind: r.kind, proposed: r.proposed, branch_ref: w.b.branch_ref,
    post_ref: r.proposed.post_ref, schedule_ref: r.proposed.schedule_ref, work_date: w.date, reason_code: r.reason_code,
    reason_text: text, request_reason: r.request_reason ?? null, by: r.who.actor_id, at: iso(d.now()), inside });
  await created(tx, 'correction', r.correction_id, COR.requested, r.who, { code: r.reason_code, text });
  for (const old of await repo.openCorrections(tx, r.staff_ref, r.kind, w.date, r.correction_id)) {
    await moveState(tx, 'correction', old, COR.requested, COR.superseded, r.who, { code: AR.other, text: `superseded by correction ${r.correction_id}` });
  }
  return { ok: true, replay: false, correction_id: r.correction_id, inside_closed_day: inside };
}

/**
 * E19 decision in the caller's transaction. Approve inside a closed day reopens it first (permission checked), then applies
 * the effects through C06 in the same transaction and recomputes. Reject changes nothing else.
 */
export async function decideCorrection(tx: Tx, d: Deps, a: { correction_id: Uuid; decision: 'approve' | 'reject'; reason_text: string; who: Who }):
  Promise<{ ok: true; state: number; reopened: boolean; resulting_event_ref: Uuid | null } | { ok: false; code: CorrectionFail }> {
  if (a.reason_text.trim() === '') return { ok: false, code: 'reason_required' };
  const c = await repo.correction(tx, a.correction_id, true);
  if (!c) return { ok: false, code: 'not_found' };
  if (c.state !== COR.requested) return { ok: false, code: 'not_requested' };
  if (c.staff_ref === a.who.actor_id) return { ok: false, code: 'self_action' }; // no deciding your own item
  const set = { decided_by: a.who.actor_id, decided_at: iso(d.now()), decision_note: a.reason_text };
  if (a.decision === 'reject') {
    await moveState(tx, 'correction', c.correction_id, COR.requested, COR.rejected, a.who, { code: AR.manager_decline, text: a.reason_text }, set);
    return { ok: true, state: COR.rejected, reopened: false, resulting_event_ref: null };
  }
  const date: LocalDate = c.work_date;
  if (c.kind === CORRECTION_KIND.add_missed_in && await liveCheckInOn(tx, { staff_ref: c.staff_ref, work_date: date, schedule_ref: c.schedule_ref })) return { ok: false, code: 'check_in_exists' };
  const inside = await repo.dayIsClosed(tx, c.branch_ref, date);
  if (inside) {
    const re = await reopenDay(tx, d, { date, branch_ref: c.branch_ref, reason_text: `correction ${c.correction_id}: ${a.reason_text}`, who: a.who });
    if (!re.ok) return { ok: false, code: re.code === 'reopen_not_permitted' ? 'reopen_not_permitted' : 'day_not_closed' };
  }
  const p = (typeof c.proposed_value === 'string' ? JSON.parse(c.proposed_value) : c.proposed_value) as CorrectionRequest['proposed'];
  const reason: Reason = { code: AR.manager_approve, text: a.reason_text };
  const resulting = await applyEffects(tx, { correction_id: c.correction_id, kind: c.kind, staff_ref: c.staff_ref, branch_ref: c.branch_ref,
    post_ref: c.post_ref, schedule_ref: c.schedule_ref, at: p.effective_at, target: null, who: a.who, reason });
  await moveState(tx, 'correction', c.correction_id, COR.requested, COR.approved, a.who, reason,
    { ...set, inside_closed_day: inside, resulting_event_ref: resulting });
  await recomputeDay(tx, d, { staff_ref: c.staff_ref, branch_ref: c.branch_ref, date, who: a.who, reason: { code: AR.correction_applied, text: a.reason_text } });
  return { ok: true, state: COR.approved, reopened: inside, resulting_event_ref: resulting };
}

/** 0009: the worker withdraws their own correction while it waits (2201 to 2204). Nobody else may. */
export async function withdrawCorrection(tx: Tx, _d: Deps, a: { correction_id: Uuid; who: Who }): Promise<{ ok: true; state: number } | { ok: false; code: 'not_found' | 'not_requested' | 'not_yours' }> {
  const c = await repo.correction(tx, a.correction_id, true);
  if (!c || c.staff_ref !== a.who.actor_id) return { ok: false, code: c ? 'not_yours' : 'not_found' };
  if (c.state !== COR.requested) return { ok: false, code: 'not_requested' };
  // the decided_* columns belong to approve and reject (table CHECK); a withdrawal is in the audit row
  await moveState(tx, 'correction', c.correction_id, COR.requested, COR.withdrawn, a.who, { code: AR.other, text: 'withdrawn by the worker' });
  return { ok: true, state: COR.withdrawn };
}

// ==== reads for the screens (K11, K15) ==================================================================================
/** K15: the reason pick list a worker (FA-03) or supervisor (SUP-02) sees, from setting correction_reasons in force at `at`. */
export async function correctionReasons(tx: Tx, a: { branch_ref: Uuid; at: Instant }): Promise<Array<{ code: number; word: string }>> {
  const b = await repo.branch(tx, a.branch_ref);
  if (!b) throw new DayLedgerError('branch_not_found', a.branch_ref);
  return reasonList((await repo.settingsAt(tx, { org_ref: b.org_ref, branch_ref: b.branch_ref, keys: ['correction_reasons'], at: a.at })).get('correction_reasons')?.value);
}

export interface SyncConflictView { exception_id: Uuid; staff_ref: Uuid; state: number; kept_event_ref: Uuid; superseded_event_ref: Uuid | null; raised_at: Instant }
/** K16: the sync conflicts the day-close screen (ADM-16) lists for one branch and work date: kind 4 items whose kept punch took effect on that local date. Writes nothing. */
export async function syncConflicts(tx: Tx, a: { branch_ref: Uuid; date: LocalDate }): Promise<SyncConflictView[]> {
  const b = await repo.branch(tx, a.branch_ref);
  if (!b) throw new DayLedgerError('branch_not_found', a.branch_ref);
  return repo.conflictsForBranch(tx, a.branch_ref, K.sync_conflict,
    await repo.localMidnight(tx, a.date, b.time_zone), await repo.localMidnight(tx, addDays(a.date, 1), b.time_zone));
}

export interface DayMarkView { work_date: LocalDate; mark: number; stored: boolean; needs_correction: boolean; leave_request_ref: Uuid | null }
/** Engineering limit on one read, not a business setting: the longest screen range is a month view. */
export const DAY_MARK_RANGE_MAX = 62;
/**
 * K11: one mark per date in [from, to] for the grid (REP-02), calendar (LV-02), staff day (SUP-04) and my attendance (FA-03).
 * A date with a live day_mark row (6701, 6702) shows the stored mark. Any other date is derived with dayMark and no work: HOL, FD
 * (after today in the branch zone), A (planned), WO (setting weekly_off_days in force on that date, rule 6) or UA. Writes nothing.
 * shortcut: four reads per date; fine for a month of one staff member, batch it when the grid shows a whole branch at once.
 */
export async function dayMarksFor(tx: Tx, d: Deps, a: { staff_ref: Uuid; branch_ref: Uuid; from: LocalDate; to: LocalDate }): Promise<DayMarkView[]> {
  const b = await repo.branch(tx, a.branch_ref);
  if (!b) throw new DayLedgerError('branch_not_found', a.branch_ref);
  const today = localDate(iso(d.now()), b.time_zone);
  const out: DayMarkView[] = [];
  for (let date = a.from; date <= a.to; date = addDays(date, 1)) {
    if (out.length === DAY_MARK_RANGE_MAX) throw new RangeError(`dayMarksFor: more than ${DAY_MARK_RANGE_MAX} days`);
    const live = await repo.liveDayMark(tx, a.staff_ref, date);
    if (live) { out.push({ work_date: date, mark: live.mark, stored: true, needs_correction: live.needs_correction, leave_request_ref: live.leave_request_ref }); continue; }
    const at = await repo.localMidnight(tx, date, b.time_zone);
    const weekly = (await repo.settingsAt(tx, { org_ref: b.org_ref, branch_ref: b.branch_ref, keys: ['weekly_off_days'], at })).get('weekly_off_days')?.value;
    const plan = (await repo.plan(tx, a.staff_ref, date)).filter(p => p.work_date === date);
    const none: WorkedDay = { work_date: date, intervals: [], unpaired: [], worked_minutes: 0, derivation_version: DERIVATION_VERSION };
    const m = dayMark(none, plan, await repo.leaveOn(tx, a.staff_ref, date), await repo.holidayOn(tx, b.org_ref, date),
      { weekly_off: isWeeklyOff(date, weekly), future: date > today });
    out.push({ work_date: date, mark: m.mark, stored: false, needs_correction: m.needs_correction, leave_request_ref: m.leave_request_ref });
  }
  return out;
}

// ==== reads for C09 ports (pass 5: the C15 rule 13 item 16 hand-backs). Each writes nothing and returns the wire.ts shape. ====
const isoRow = <T>(r: Record<string, unknown> | null): T | null =>
  r ? (Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v])) as T) : null;

/** E09 and E19 read one correction (C09 Ports.corrections.get). */
export async function getCorrection(tx: Tx, correction_id: Uuid): Promise<CorrectionRow | null> {
  return isoRow<CorrectionRow>(await repo.correctionView(tx, correction_id));
}
/** E20 to E22 read one day-close row (C09 Ports.dayClose.get). */
export async function getDayClose(tx: Tx, day_close_id: Uuid): Promise<DayCloseWire | null> {
  return isoRow<DayCloseWire>(await repo.dayCloseView(tx, day_close_id));
}
/**
 * E20 preview (C09 Ports.dayClose.preview). Counts are the live day marks (6701, 6702) of the branch and date, counted the way
 * closeDay counts them; ot_flagged counts staff with a live overtime row. open_exceptions: the branch's open items (4201 to 4203).
 * day_close: the newest version for the date, or null. Writes nothing, so it raises nothing (closeDay raises unpaired punches).
 */
export async function previewDayClose(tx: Tx, a: { branch_ref: Uuid; date: LocalDate }):
  Promise<{ counts: DayCloseCounts; open_exceptions: ExceptionRow[]; day_close: DayCloseWire | null }> {
  const counts = await repo.previewCounts(tx, a.branch_ref, a.date, DAY_MARK.P, DAY_MARK.A, LEAVE_MARKS);
  const open_exceptions = (await repo.openExceptionRows(tx, a.branch_ref)).map(r => isoRow<ExceptionRow>(r)!);
  const last = await repo.latestCloseId(tx, a.branch_ref, a.date);
  return { counts, open_exceptions, day_close: last ? await getDayClose(tx, last) : null };
}
/**
 * E05 open_interval: the staff's newest open interval (2101) whose work date is the local date of `at` or the day before, in the
 * interval's branch zone. An older open interval is not today's (it moves to 2103 at that day's close), so it is not shown.
 */
export async function openInterval(tx: Tx, a: { staff_ref: Uuid; at: Instant }): Promise<{ in_event_ref: Uuid; effective_at: Instant } | null> {
  const r = await repo.openIntervalAt(tx, a.staff_ref, a.at);
  return r ? { in_event_ref: r.in_event_ref, effective_at: r.start_at } : null;
}

// ==== branch period (read by C17 reporting, the payroll present/absent export) ===========================================
export interface PeriodLine { staff_ref: Uuid; work_date: LocalDate; mark: number; worked_minutes: number; stored: boolean; needs_correction: boolean }
export interface BranchPeriod { branch_ref: Uuid; from: LocalDate; to: LocalDate; days: Array<{ work_date: LocalDate; closed: boolean }>; lines: PeriodLine[] }
/**
 * One line per staff member of the branch and date in [from, to] (at most DAY_MARK_RANGE_MAX dates). A live day_mark anchored at this
 * branch gives the stored mark and minutes; a live mark anchored at another branch belongs to that branch's period and gives no line here.
 * A date with no live mark is derived as dayMarksFor does (HOL, FD, A, WO, UA; leave), with 0 minutes, unless the staff member's only
 * planned shift that date is at another branch. `days` says which dates are closed (4303). Writes nothing.
 * shortcut: about four reads per unstored staff-day; batch them when one export covers hundreds of staff.
 */
export async function branchPeriod(tx: Tx, d: Deps, a: { branch_ref: Uuid; from: LocalDate; to: LocalDate }): Promise<BranchPeriod> {
  const b = await repo.branch(tx, a.branch_ref);
  if (!b) throw new DayLedgerError('branch_not_found', a.branch_ref);
  const dates: LocalDate[] = [];
  for (let date = a.from; date <= a.to; date = addDays(date, 1)) {
    if (dates.length === DAY_MARK_RANGE_MAX) throw new RangeError(`branchPeriod: more than ${DAY_MARK_RANGE_MAX} days`);
    dates.push(date);
  }
  const closed = new Set(await repo.closedDates(tx, a.branch_ref, a.from, a.to));
  const today = localDate(iso(d.now()), b.time_zone);
  const facts = new Map<LocalDate, { holiday: boolean; weekly_off: boolean; future: boolean }>();
  for (const date of dates) {
    const weekly = (await repo.settingsAt(tx, { org_ref: b.org_ref, branch_ref: b.branch_ref, keys: ['weekly_off_days'],
      at: await repo.localMidnight(tx, date, b.time_zone) })).get('weekly_off_days')?.value;
    facts.set(date, { holiday: await repo.holidayOn(tx, b.org_ref, date), weekly_off: isWeeklyOff(date, weekly), future: date > today });
  }
  const staff = await repo.periodStaff(tx, a.branch_ref, a.from, a.to);
  const stored = new Map((await repo.liveMarks(tx, staff, a.from, a.to)).map(m => [`${m.staff_ref}:${m.work_date}`, m]));
  const lines: PeriodLine[] = [];
  for (const staff_ref of staff) {
    for (const date of dates) {
      const m = stored.get(`${staff_ref}:${date}`);
      if (m) {
        if (m.branch_ref !== null && m.branch_ref !== a.branch_ref) continue;
        lines.push({ staff_ref, work_date: date, mark: m.mark, worked_minutes: m.worked_minutes ?? 0, stored: true, needs_correction: m.needs_correction });
        continue;
      }
      const plan = (await repo.plan(tx, staff_ref, date)).filter(p => p.work_date === date);
      const here = plan.filter(p => p.branch_ref === a.branch_ref);
      if (plan.length && !here.length) continue;
      const f = facts.get(date)!;
      const none: WorkedDay = { work_date: date, intervals: [], unpaired: [], worked_minutes: 0, derivation_version: DERIVATION_VERSION };
      const out = dayMark(none, here, await repo.leaveOn(tx, staff_ref, date), f.holiday, { weekly_off: f.weekly_off, future: f.future });
      lines.push({ staff_ref, work_date: date, mark: out.mark, worked_minutes: 0, stored: false, needs_correction: out.needs_correction });
    }
  }
  return { branch_ref: a.branch_ref, from: a.from, to: a.to, days: dates.map(work_date => ({ work_date, closed: closed.has(work_date) })), lines };
}

// ==== late login (exception kind 2, lld 7.5), a background job ===========================================================
/** The job name C15 registers (C15 Job.name). One sweep per run; a sweep never overlaps itself (C15 startJobs). */
export const LATE_LOGIN_JOB = 'dayledger.late_login';
export interface LateSweep { raised: Uuid[]; cleared: Uuid[]; skipped: Array<{ assignment_ref: Uuid; work_date: LocalDate; why: 'setting_missing' }> }
/**
 * Raise one kind 2 item per confirmed assignment (1802) and work date whose shift started late_threshold_min (the schedule's column)
 * or more before `at` with no accepted check-in (direction 1, state 2004) by the staff member in [planned_start - early window,
 * planned_end). The early window is the schedule's early_window_min, else setting early_window_min in force at the work date (rule 6).
 * Idempotent per assignment and work date: key `2:<assignment_ref>:<work_date>`, source_ref the assignment, work_date set (request R10),
 * so a resolved item is never raised again and two dates of one assignment are two items. Not raised: a closed day, approved leave,
 * an org holiday. Then self-clear (lld 7.5): each open kind 2 item whose shift now has an accepted check-in moves to 4205 auto_cleared.
 * Runs as fo_dayledger with the dayledger system actor. Scans the local today and yesterday of each branch only (a missed run of more
 * than a day raises nothing for the older date: shortcut, widen the scan if the job can stop for longer).
 */
export async function raiseLateLogins(tx: Tx, d: Deps, a: { at: Instant }): Promise<LateSweep> {
  const out: LateSweep = { raised: [], cleared: [], skipped: [] };
  const cands = await repo.lateCandidates(tx, a.at, ASSIGNMENT_STATE.confirmed);
  const since = cands.reduce<LocalDate | null>((m, c) => (m === null || c.work_date < m ? c.work_date : m), null);
  const done = since ? await repo.lateKeys(tx, K.late_login, since) : new Set<string>();
  const early = new Map<string, number | null>();
  const windowFrom = async (c: { org_ref: Uuid; branch_ref: Uuid; time_zone: string; work_date: LocalDate; planned_start: Instant; early_window_min: number | null }) => {
    let m = c.early_window_min;
    if (m === null) {
      const k = `${c.branch_ref}:${c.work_date}`;
      if (!early.has(k)) {
        const s = (await repo.settingsAt(tx, { org_ref: c.org_ref, branch_ref: c.branch_ref, keys: ['early_window_min'],
          at: await repo.localMidnight(tx, c.work_date, c.time_zone) })).get('early_window_min');
        early.set(k, typeof s?.value === 'number' ? s.value : null);
      }
      m = early.get(k)!;
    }
    return m === null ? null : iso(new Date(Date.parse(c.planned_start) - m * 60_000));
  };
  for (const c of cands) {
    const key = `${K.late_login}:${c.assignment_ref}:${c.work_date}`;
    if (done.has(key)) continue;
    if (await repo.dayIsClosed(tx, c.branch_ref, c.work_date)) continue;
    if (await repo.leaveOn(tx, c.staff_ref, c.work_date)) continue;
    if (await repo.holidayOn(tx, c.org_ref, c.work_date)) continue;
    const from = await windowFrom(c);
    if (from === null) { out.skipped.push({ assignment_ref: c.assignment_ref, work_date: c.work_date, why: 'setting_missing' }); continue; }
    if (await repo.hasCheckIn(tx, c.staff_ref, from, c.planned_end, DIRECTION.in)) continue;
    const r = await raise(tx, d, { kind: K.late_login, source_ref: c.assignment_ref, staff_ref: c.staff_ref, branch_ref: c.branch_ref,
      post_ref: c.post_ref, schedule_ref: c.schedule_ref, idempotency_key: key, work_date: c.work_date });
    if (r.created) out.raised.push(r.exception_id);
  }
  const open = await repo.openLate(tx, K.late_login);
  const sys = open.length ? await sysWho(tx) : null;
  for (const x of open) {
    const p = (await repo.plan(tx, x.staff_ref, x.work_date)).find(q => q.assignment_ref === x.source_ref && q.work_date === x.work_date);
    // the person is no longer expected: the assignment was cut (a no-show) or the post was set not running for that date
    if (!p || await repo.notRunning(tx, p.post_ref, p.schedule_ref, x.work_date)) {
      const t = await transitionException(tx, d, { exception_id: x.exception_id, to: EX.auto_cleared, who: sys!, reason: { code: AR.system_rule, text: 'no longer expected on that date' } });
      if (t.ok && !t.replay) out.cleared.push(x.exception_id);
      continue;
    }
    const b = await repo.branch(tx, p.branch_ref);
    const from = b ? await windowFrom({ org_ref: b.org_ref, branch_ref: b.branch_ref, time_zone: b.time_zone, work_date: x.work_date,
      planned_start: p.planned_start, early_window_min: p.early_window_min }) : null;
    if (from === null || !(await repo.hasCheckIn(tx, x.staff_ref, from, p.planned_end, DIRECTION.in))) continue;
    const t = await transitionException(tx, d, { exception_id: x.exception_id, to: EX.auto_cleared, who: sys!, reason: { code: AR.system_rule, text: 'check-in arrived' } });
    if (t.ok && !t.replay) out.cleared.push(x.exception_id);
  }
  return out;
}
