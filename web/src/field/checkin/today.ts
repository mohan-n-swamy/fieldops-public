import { ASSIGNMENT_STATE, ATTENDANCE_EVENT_STATE, DIRECTION, STAFF_STATE } from '@backend/shared/state-codes';
import type { Direction, Instant, Uuid } from '@backend/shared/attendance-event';
import type { OpenBreak, OutboxRow, TodayResponse, TodayShift } from './types';

const UNRESOLVED_STATES: number[] = [ATTENDANCE_EVENT_STATE.received, ATTENDANCE_EVENT_STATE.pending_approval];
const ASSIGNED_STATES: number[] = [ASSIGNMENT_STATE.confirmed, ASSIGNMENT_STATE.fulfilled];

export type Blocked = 'staff_not_active' | 'no_assignment';
/** off: no open interval. on_duty: checked in. on_break: checked in, a break_start with no break_end (rule 10 item 3). */
export type DutyState = 'off' | 'on_duty' | 'on_break';
export interface TodayView {
  as_of: Instant;
  blocked: Blocked | null;
  duty: DutyState;
  next_direction: Direction | null;       // the main button: 1 check in, 2 check out, 4 end break. null = no button
  break_direction: 3 | null;              // the second button while on duty: 3 start break. null = no break button
  open_break: OpenBreak | null;           // the break in progress: a local break_start, else the server's (TodayShift.open_break)
  shift: TodayShift | null;               // the shift the punch will carry. null for a mobile role
  needs_post_pick: boolean;               // mobile role: worker picks the post (S05)
  shifts: TodayShift[];                   // assigned shifts (confirmed or fulfilled), in server order
  plan_post_refs: Uuid[];                 // posts in the day's plan
  unresolved_count: number;               // local rows waiting on a manager or on media
}
export interface ShiftKey { post_ref: Uuid; schedule_ref: Uuid | null }

// Rows that change what the button does: not parked, and either newer than the server's ack, or acked, still unresolved
// (2002 or 2003) and the newest event the server holds. Any later stored event retires an older unresolved row.
function active(rows: OutboxRow[], ack: number): OutboxRow[] {
  return rows.filter(r => r.status !== 'parked'
    && (r.device_seq > ack || (r.device_seq === ack && r.status === 'acked' && r.last_result !== null && UNRESOLVED_STATES.includes(r.last_result.state ?? 0))));
}

export function assigned(shifts: TodayShift[]): TodayShift[] {
  return shifts.filter(s => ASSIGNED_STATES.includes(s.assignment_state));
}

/** What a local event leaves the worker in. in and break_end: on duty. out: off. break_start: on break. */
const DUTY_AFTER: Record<Direction, DutyState> = {
  [DIRECTION.in]: 'on_duty', [DIRECTION.out]: 'off', [DIRECTION.break_start]: 'on_break', [DIRECTION.break_end]: 'on_duty',
};

// A schedule is a reusable pattern, so a shift is matched on post plus schedule, never on schedule alone.
// Without a match, time decides (rule 10 item 2): the assigned shift whose [planned_start, planned_end) holds `now`,
// else the next one to start, else the one that ended last.
export function pickShift(shifts: TodayShift[], prefer: ShiftKey | null, now: Instant): TodayShift | null {
  const ok = assigned(shifts);
  const pref = prefer ? ok.find(s => s.post.post_ref === prefer.post_ref && s.schedule_ref === prefer.schedule_ref) : undefined;
  if (pref) return pref;
  const t = Date.parse(now);
  const start = (s: TodayShift) => Date.parse(s.planned_start), end = (s: TodayShift) => Date.parse(s.planned_end);
  const by = (k: (s: TodayShift) => number, asc: boolean) => (a: TodayShift, b: TodayShift) => (asc ? k(a) - k(b) : k(b) - k(a));
  return ok.find(s => start(s) <= t && t < end(s))
    ?? ok.filter(s => start(s) > t).sort(by(start, true))[0]
    ?? ok.filter(s => end(s) <= t).sort(by(end, false))[0]
    ?? null;
}

export function todayView(today: TodayResponse, rows: OutboxRow[], now: Instant): TodayView {
  const live = active(rows, today.ack_through_seq).sort((a, b) => a.device_seq - b.device_seq);
  const last = live.length ? live[live.length - 1] : null;
  const serverBreak = today.shifts.find(s => s.open_break !== null)?.open_break ?? null;
  // No live local row: the server's duty_now decides (it counts a held check-in; open_interval is null while one is held). open_interval only for an older server.
  const duty: DutyState = last ? DUTY_AFTER[last.payload.direction] : today.duty_now ?? (today.open_interval === null ? 'off' : serverBreak ? 'on_break' : 'on_duty');
  const open_break: OpenBreak | null = duty !== 'on_break' ? null
    : last && last.payload.direction === DIRECTION.break_start ? { started_at: last.payload.occurred_at } : serverBreak;
  const mobile = today.staff.role_type === 2;
  // The open interval's post and schedule: the newest local row that is not an out (in, break_start or break_end).
  const prefer = last && duty !== 'off' ? { post_ref: last.payload.post_ref, schedule_ref: last.payload.schedule_ref } : null;
  const shift = mobile ? null : pickShift(today.shifts, prefer, now);
  const mine = assigned(today.shifts);
  const plan = [...new Set(mine.map(s => s.post.post_ref))];
  const unresolved_count = live.filter(r => r.status === 'acked').length;
  const base = { as_of: now, duty, open_break, shift, shifts: mine, needs_post_pick: mobile, plan_post_refs: plan, unresolved_count };
  const none = { ...base, next_direction: null, break_direction: null };
  if (today.staff.state !== STAFF_STATE.active) return { ...none, blocked: 'staff_not_active' };
  if (!mobile && shift === null) return { ...none, blocked: 'no_assignment' };
  const next: Direction = duty === 'off' ? DIRECTION.in : duty === 'on_duty' ? DIRECTION.out : DIRECTION.break_end;
  return { ...base, blocked: null, next_direction: next, break_direction: duty === 'on_duty' ? DIRECTION.break_start : null };
}
