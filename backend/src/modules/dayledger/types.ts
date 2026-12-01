// Day ledger types. Shapes follow lld 7.1 and 7.4 with the R9 renames (site -> branch + post, shift -> schedule + work date).
// No state code is declared here (BACKEND-CONTRACT rule 5). Codes come from backend/src/shared/state-codes.ts.
import type { DIRECTION } from '../../shared/state-codes';

export type Uuid = string;
export type Instant = string;   // RFC 3339, UTC (E4)
export type LocalDate = string; // YYYY-MM-DD in the branch time zone
export type Direction = (typeof DIRECTION)[keyof typeof DIRECTION];

export interface Tx { query<T = any>(sql: string, params?: unknown[]): Promise<{ rows: T[]; rowCount?: number | null }> }

/** One accepted or not-yet-accepted attendance_event, as read from C01's table. */
export interface Ev {
  event_id: Uuid; direction: Direction; effective_at: Instant; device_seq: number | null;
  branch_ref: Uuid; post_ref: Uuid; schedule_ref: Uuid | null; state: number;
}

/** One planned shift: (assignment, schedule, local work date). Derived in SQL from assignment + schedule + post + branch.time_zone. */
export interface PlanInstance {
  assignment_ref: Uuid; schedule_ref: Uuid; post_ref: Uuid; branch_ref: Uuid; work_date: LocalDate;
  planned_start: Instant; planned_end: Instant;
  early_window_min: number | null; late_window_min: number | null; // schedule override; null = use the setting row
  state: number;
}

export interface WorkedCtx {
  tz: string;                 // branch time zone (IANA)
  plan: PlanInstance[];       // local dates date-1 .. date+1
  early_window_min: number;   // setting row in force at the work date (rule 6)
  late_window_min: number;
}

export interface Interval {
  in_event_ref: Uuid; out_event_ref: Uuid | null; start_at: Instant; end_at: Instant | null;
  worked_minutes: number | null; // closed only; break time is not work (C01 difference 7)
  branch_ref: Uuid; post_ref: Uuid; schedule_ref: Uuid | null; work_date: LocalDate;
  state: number;                 // WORK_INTERVAL_STATE open, closed or missing_out
  late_minutes: number | null; early_leave_minutes: number | null; roster_delta_minutes: number | null;
}

export type UnpairedWhy = 'orphan_out' | 'duplicate_in' | 'orphan_break';
/** kept_event_ref: for duplicate_in, the in-event the interval kept (K16); null for the other two. */
export interface Unpaired { event_ref: Uuid; why: UnpairedWhy; branch_ref: Uuid; post_ref: Uuid; schedule_ref: Uuid | null; kept_event_ref: Uuid | null }

export interface WorkedDay {
  work_date: LocalDate; intervals: Interval[]; unpaired: Unpaired[];
  worked_minutes: number; // sum over closed intervals only
  derivation_version: 1;
}

export interface LeaveOnDay { leave_request_ref: Uuid; leave_type: number; half_day: boolean }

/** mark is a DAY_MARK code. WO (weekly off), UA (unassigned) and FD (future day) are never stored: no day_mark row (K11). */
export interface DayMarkOut { mark: number; needs_correction: boolean; excused: boolean; leave_request_ref: Uuid | null }

/** Facts about a date that are not work, leave or holiday (K11). weekly_off: its ISO weekday is in setting weekly_off_days. future: after today in the branch zone. */
export interface DayFacts { weekly_off: boolean; future: boolean }
