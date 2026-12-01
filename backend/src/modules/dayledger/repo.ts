// Every SQL statement of the day ledger. Writes only the tables it owns (DB role fo_dayledger): work_interval (rule 9 item 5),
// day_mark, overtime_record, exception_item, correction and day_close (the last two after C01 0007_s1_support.sql).
// Reads other tables through fo_reader. Never writes attendance_event. No other module imports this file (rule 3).
import {
  ASSIGNMENT_STATE as AS, ATTENDANCE_EVENT_STATE as ES, CORRECTION_STATE as COR, DAY_CLOSE_STATE as DC, DAY_MARK_STATE as DM,
  EXCEPTION_ITEM_STATE as EX, HOLIDAY_STATE, LEAVE_REQUEST_STATE as LR, OVERTIME_RECORD_STATE as OT, WORK_INTERVAL_STATE as WI,
} from '../../shared/state-codes';
import type { StoredInterval } from './rules';
import type { Ev, Instant, Interval, LeaveOnDay, LocalDate, PlanInstance, Tx, Uuid } from './types';

const iso = (v: unknown): Instant => new Date(v as string | Date).toISOString();
const OPEN_EX = [EX.raised, EX.open, EX.escalated];
const LIVE_DM = [DM.computed, DM.frozen];
const PLANNED = [AS.confirmed, AS.fulfilled, AS.no_show];

/** Table name and id column for the generic state move. Names come from here only, never from input. */
export const STATE_TABLES = {
  work_interval: 'interval_id', day_mark: 'day_mark_id', exception_item: 'exception_id', correction: 'correction_id', day_close: 'day_close_id',
} as const;
export type StateTable = keyof typeof STATE_TABLES;
/** The only columns a state move may also set, per table. `set` keys reach SQL text, and C11 supplies some, so each is checked here. */
export const MOVE_COLUMNS: Record<StateTable, readonly string[]> = {
  work_interval: ['out_event_ref', 'end_at', 'worked_minutes', 'early_leave_minutes', 'roster_delta_minutes'],
  day_mark: [],
  exception_item: ['resolution', 'resolved_by', 'resolved_at', 'resolution_note', 'assigned_to', 'due_by'],
  correction: ['decided_by', 'decided_at', 'decision_note', 'inside_closed_day', 'resulting_event_ref'],
  day_close: ['closed_at', 'closed_by', 'counts_at_close', 'open_exception_count', 'carried', 'reopen_note'],
};
/** One attendance_event as a correction reads it (SELECT only; C06 writes the table). */
export interface EventRow { event_id: Uuid; staff_ref: Uuid; direction: number; branch_ref: Uuid; post_ref: Uuid; schedule_ref: Uuid | null; effective_at: Instant; state: number }

export interface BranchInfo { branch_ref: Uuid; org_ref: Uuid; time_zone: string }
export interface Bound { setting_id: Uuid; value: unknown }
export interface DayMarkRow {
  day_mark_id: Uuid; mark: number; branch_ref: Uuid | null; post_ref: Uuid | null; schedule_ref: Uuid | null;
  leave_request_ref: Uuid | null; worked_minutes: number | null; needs_correction: boolean; excused: boolean;
  settings_bound: Record<string, Uuid>; state: number;
}
export interface DayCloseRow {
  day_close_id: Uuid; version: number; state: number; counts_at_close: Record<string, number> | null;
  open_exception_count: number | null; supersedes_day_close_ref: Uuid | null;
}

export const dayledgerRepo = {
  /** UPDATE ... SET state (+ listed columns) WHERE id AND state = from. Returns the updated row, or null when it was not in `from`. */
  async move(tx: Tx, table: StateTable, id: Uuid, from: number, to: number, set: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    const cols = Object.keys(set);
    for (const c of cols) if (!MOVE_COLUMNS[table].includes(c)) throw new Error(`${table}: column ${c} may not be set by a state move`);
    const sets = ['state = $3', ...cols.map((c, i) => `${c} = $${i + 4}`)].join(', ');
    const idCol = STATE_TABLES[table];
    const r = await tx.query(`update ${table} set ${sets} where ${idCol} = $1 and state = $2 returning *`, [id, from, to, ...cols.map(c => set[c])]);
    return r.rows[0] ?? null;
  },

  async branch(tx: Tx, branch_ref: Uuid): Promise<BranchInfo | null> {
    const r = await tx.query<BranchInfo>(`select branch_id as branch_ref, org_ref, time_zone from branch where branch_id = $1`, [branch_ref]);
    return r.rows[0] ?? null;
  },
  async branchOfPost(tx: Tx, post_ref: Uuid): Promise<BranchInfo | null> {
    const r = await tx.query<BranchInfo>(
      `select b.branch_id as branch_ref, b.org_ref, b.time_zone from post p join branch b on b.branch_id = p.branch_ref where p.post_id = $1`, [post_ref]);
    return r.rows[0] ?? null;
  },
  /** The instant a local date starts in a zone. Settings bound to a date are the rows in force at this instant (rule 6). */
  async localMidnight(tx: Tx, date: LocalDate, tz: string): Promise<Instant> {
    const r = await tx.query<{ at: Date }>(`select ($1::date::timestamp at time zone $2) as at`, [date, tz]);
    return iso(r.rows[0]!.at);
  },
  /** setting rows in force at `at`. A branch row wins over the org row (same rule as C06 readSetting). */
  async settingsAt(tx: Tx, a: { org_ref: Uuid; branch_ref: Uuid; keys: string[]; at: Instant }): Promise<Map<string, Bound>> {
    const r = await tx.query<{ key: string; setting_id: Uuid; value: unknown }>(
      `select distinct on (key) key, setting_id, value from setting
        where org_ref = $1 and key = any($2::text[]) and (branch_ref is null or branch_ref = $3)
          and effective_from <= $4 and (effective_to is null or effective_to > $4)
        order by key, (branch_ref is not null) desc, effective_from desc`,
      [a.org_ref, a.keys, a.branch_ref, a.at]);
    return new Map(r.rows.map(x => [x.key, { setting_id: x.setting_id, value: x.value }]));
  },

  // ---- reads for one staff-day ----
  async events(tx: Tx, staff_ref: Uuid, from: Instant, to: Instant): Promise<Ev[]> {
    const r = await tx.query<any>(
      `select event_id, direction, effective_at, device_seq, branch_ref, post_ref, schedule_ref, state
         from attendance_event where staff_ref = $1 and state = $4 and effective_at >= $2 and effective_at < $3`,
      [staff_ref, from, to, ES.accepted]);
    return r.rows.map(x => ({
      event_id: x.event_id, direction: x.direction, effective_at: iso(x.effective_at),
      device_seq: x.device_seq === null ? null : Number(x.device_seq), // pg returns bigint as text
      branch_ref: x.branch_ref, post_ref: x.post_ref, schedule_ref: x.schedule_ref, state: x.state,
    }));
  },
  /** Check-ins (direction 1) still waiting for a person: received or held (2002, 2003). They may yet pair with a break or out. */
  async undecidedIns(tx: Tx, staff_ref: Uuid, from: Instant, to: Instant): Promise<Ev[]> {
    const r = await tx.query<any>(
      `select event_id, direction, effective_at, device_seq, branch_ref, post_ref, schedule_ref, state
         from attendance_event where staff_ref = $1 and direction = 1 and state = any($4::int[]) and effective_at >= $2 and effective_at < $3`,
      [staff_ref, from, to, [ES.received, ES.pending_approval]]);
    return r.rows.map(x => ({ event_id: x.event_id, direction: x.direction, effective_at: iso(x.effective_at),
      device_seq: x.device_seq === null ? null : Number(x.device_seq), branch_ref: x.branch_ref, post_ref: x.post_ref, schedule_ref: x.schedule_ref, state: x.state }));
  },
  /** Planned shifts of local dates date-1 .. date+1. The shift is (schedule, date), derived with the post's branch time zone (C01 difference 3). */
  async plan(tx: Tx, staff_ref: Uuid, date: LocalDate): Promise<PlanInstance[]> {
    const r = await tx.query<any>(
      `select a.assignment_id as assignment_ref, a.schedule_ref, a.post_ref, p.branch_ref, d.day::text as work_date,
              ((d.day + s.start_time) at time zone b.time_zone) as planned_start,
              ((d.day + (case when s.crosses_midnight then 1 else 0 end) + s.end_time) at time zone b.time_zone) as planned_end,
              s.early_window_min, s.late_window_min, a.state
         from assignment a
         join schedule s on s.schedule_id = a.schedule_ref
         join post p on p.post_id = a.post_ref
         join branch b on b.branch_id = p.branch_ref
         cross join lateral (select g::date as day from generate_series($2::date - 1, $2::date + 1, interval '1 day') g) d
        where a.staff_ref = $1 and a.state = any($3::int[])
          and a.valid_from <= d.day and (a.valid_to is null or a.valid_to >= d.day)
          and extract(isodow from d.day)::smallint = any(s.days)
        order by planned_start, a.assignment_id`,
      [staff_ref, date, PLANNED]);
    return r.rows.map(x => ({ ...x, planned_start: iso(x.planned_start), planned_end: iso(x.planned_end) }));
  },
  async leaveOn(tx: Tx, staff_ref: Uuid, date: LocalDate): Promise<LeaveOnDay | null> {
    const r = await tx.query<LeaveOnDay>(
      `select leave_request_id as leave_request_ref, leave_type, half_day from leave_request
        where staff_ref = $1 and state = any($3::int[]) and from_date <= $2::date and to_date >= $2::date
        order by created_at limit 1`, [staff_ref, date, [LR.approved, LR.taken]]);
    return r.rows[0] ?? null;
  },
  async holidayOn(tx: Tx, org_ref: Uuid, date: LocalDate): Promise<boolean> {
    const r = await tx.query(`select 1 from holiday where org_ref = $1 and holiday_date = $2::date and state = $3`, [org_ref, date, HOLIDAY_STATE.active]);
    return r.rows.length > 0;
  },

  // ---- work_interval (written here since rule 9 item 5) ----
  async storedIntervals(tx: Tx, staff_ref: Uuid, date: LocalDate): Promise<StoredInterval[]> {
    const r = await tx.query<StoredInterval>(
      `select interval_id, in_event_ref, out_event_ref, worked_minutes, state from work_interval where staff_ref = $1 and work_date = $2::date`,
      [staff_ref, date]);
    return r.rows;
  },
  /** settings_bound: the setting_id of each window row the derivation used (rule 6, rule 11 item 2). Never null. */
  async insertInterval(tx: Tx, a: { id: Uuid; staff_ref: Uuid; d: Interval; supersedes: Uuid | null; at: Instant; by: Uuid; version: number;
    settings_bound: Record<string, Uuid> }): Promise<void> {
    const d = a.d;
    await tx.query(
      `insert into work_interval (interval_id, staff_ref, in_event_ref, out_event_ref, start_at, end_at, worked_minutes, branch_ref, post_ref,
              schedule_ref, work_date, late_minutes, early_leave_minutes, roster_delta_minutes, derivation_version, settings_bound,
              supersedes_interval_ref, created_at, created_by, state)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::date,$12,$13,$14,$15,$16::jsonb,$17,$18,$19,$20)`,
      [a.id, a.staff_ref, d.in_event_ref, d.out_event_ref, d.start_at, d.end_at, d.worked_minutes, d.branch_ref, d.post_ref,
       d.schedule_ref, d.work_date, d.late_minutes, d.early_leave_minutes, d.roster_delta_minutes, a.version, JSON.stringify(a.settings_bound),
       a.supersedes, a.at, a.by, d.state]);
  },
  async eventById(tx: Tx, id: Uuid): Promise<EventRow | null> {
    const r = await tx.query<any>(
      `select event_id, staff_ref, direction, branch_ref, post_ref, schedule_ref, effective_at, state from attendance_event where event_id = $1`, [id]);
    const x = r.rows[0];
    return x ? { ...x, effective_at: iso(x.effective_at) } : null;
  },
  async closedIntervalIds(tx: Tx, staff_ref: Uuid, date: LocalDate): Promise<Uuid[]> {
    const r = await tx.query<{ interval_id: Uuid }>(
      `select interval_id from work_interval where staff_ref = $1 and work_date = $2::date and state = $3`, [staff_ref, date, WI.closed]);
    return r.rows.map(x => x.interval_id);
  },

  // ---- day_mark ----
  async liveDayMark(tx: Tx, staff_ref: Uuid, date: LocalDate): Promise<DayMarkRow | null> {
    const r = await tx.query<DayMarkRow>(
      `select day_mark_id, mark, branch_ref, post_ref, schedule_ref, leave_request_ref, worked_minutes, needs_correction, excused,
              settings_bound, state
         from day_mark where staff_ref = $1 and work_date = $2::date and state = any($3::int[])`, [staff_ref, date, LIVE_DM]);
    return r.rows[0] ?? null;
  },
  async insertDayMark(tx: Tx, a: Omit<DayMarkRow, 'state'> & { staff_ref: Uuid; work_date: LocalDate; version: number;
    supersedes: Uuid | null; at: Instant; by: Uuid }): Promise<void> {
    await tx.query(
      `insert into day_mark (day_mark_id, staff_ref, work_date, mark, branch_ref, post_ref, schedule_ref, leave_request_ref, worked_minutes,
              needs_correction, excused, derivation_version, settings_bound, supersedes_day_mark_ref, created_at, created_by, state)
       values ($1,$2,$3::date,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14,$15,$16,$17)`,
      [a.day_mark_id, a.staff_ref, a.work_date, a.mark, a.branch_ref, a.post_ref, a.schedule_ref, a.leave_request_ref, a.worked_minutes,
       a.needs_correction, a.excused, a.version, JSON.stringify(a.settings_bound), a.supersedes, a.at, a.by, DM.computed]);
  },

  // ---- exception_item ----
  /** C01 exception_item_raise(): SECURITY DEFINER, inserts 4201 once, returns the existing row on a retry. Runs as the caller's role. */
  /** kept and superseded (K16, kind 4 only) go to the two columns of request R3; work_date (kind 2 only) is request R10, the 15-argument form. */
  async raise(tx: Tx, a: { id: Uuid; kind: number; severity: number; staff_ref: Uuid | null; branch_ref: Uuid | null; post_ref: Uuid | null;
    schedule_ref: Uuid | null; source_ref: Uuid; raised_at: Instant; due_by: Instant | null; key: string; actor: Uuid;
    kept: Uuid | null; superseded: Uuid | null; work_date: LocalDate | null }): Promise<Uuid> {
    const r = await tx.query<{ id: Uuid }>(
      `select exception_item_raise($1::uuid, $2::smallint, $3::smallint, $4::uuid, $5::uuid, $6::uuid, $7::uuid, $8::uuid,
                                   $9::timestamptz, $10::timestamptz, $11::text, $12::uuid, $13::uuid, $14::uuid, $15::date) as id`,
      [a.id, a.kind, a.severity, a.staff_ref, a.branch_ref, a.post_ref, a.schedule_ref, a.source_ref, a.raised_at, a.due_by, a.key, a.actor,
       a.kept, a.superseded, a.work_date]);
    return r.rows[0]!.id;
  },
  /** Earlier items of the same cause that are already closed. The next raise of that cause takes version count + 1. */
  async closedCauseCount(tx: Tx, kind: number, source_ref: Uuid): Promise<number> {
    const r = await tx.query<{ n: number }>(
      `select count(*)::int as n from exception_item where kind = $1 and source_ref = $2 and not (state = any($3::int[]))`, [kind, source_ref, OPEN_EX]);
    return r.rows[0]!.n;
  },
  async exceptionForUpdate(tx: Tx, id: Uuid): Promise<{ exception_id: Uuid; state: number; resolution: number | null } | null> {
    const r = await tx.query(`select exception_id, state, resolution from exception_item where exception_id = $1 for update`, [id]);
    return (r.rows[0] as any) ?? null;
  },
  async openKind(tx: Tx, kind: number, staff_ref: Uuid, sources: Uuid[]): Promise<Array<{ exception_id: Uuid; source_ref: Uuid; state: number }>> {
    const r = await tx.query<any>(
      `select exception_id, source_ref, state from exception_item
        where kind = $1 and staff_ref = $2 and state = any($3::int[]) and source_ref = any($4::uuid[])`, [kind, staff_ref, OPEN_EX, sources]);
    return r.rows;
  },
  /** Open items of a branch raised from the start of the day before `date` (exception_item has no work date column). */
  async openForBranch(tx: Tx, branch_ref: Uuid, since: Instant): Promise<Uuid[]> {
    const r = await tx.query<{ exception_id: Uuid }>(
      `select exception_id from exception_item where branch_ref = $1 and state = any($2::int[]) and raised_at >= $3`, [branch_ref, OPEN_EX, since]);
    return r.rows.map(x => x.exception_id);
  },
  /** K16: conflict items of a branch whose kept punch took effect in [from, to). The links are C01 request R3. */
  async conflictsForBranch(tx: Tx, branch_ref: Uuid, kind: number, from: Instant, to: Instant): Promise<Array<{
    exception_id: Uuid; staff_ref: Uuid; state: number; kept_event_ref: Uuid; superseded_event_ref: Uuid | null; raised_at: Instant }>> {
    const r = await tx.query<any>(
      `select x.exception_id, x.staff_ref, x.state, x.kept_event_ref, x.superseded_event_ref, x.raised_at
         from exception_item x join attendance_event k on k.event_id = x.kept_event_ref
        where x.branch_ref = $1 and x.kind = $2 and k.effective_at >= $3 and k.effective_at < $4
        order by x.raised_at, x.exception_id`, [branch_ref, kind, from, to]);
    return r.rows.map((x: any) => ({ ...x, raised_at: iso(x.raised_at) }));
  },

  // ---- day_close (C01 0007_s1_support.sql, schema request below) ----
  async latestClose(tx: Tx, branch_ref: Uuid, date: LocalDate): Promise<DayCloseRow | null> {
    const r = await tx.query<DayCloseRow>(
      `select day_close_id, version, state, counts_at_close, open_exception_count, supersedes_day_close_ref
         from day_close where branch_ref = $1 and work_date = $2::date order by version desc limit 1`, [branch_ref, date]);
    return r.rows[0] ?? null;
  },
  async dayIsClosed(tx: Tx, branch_ref: Uuid, date: LocalDate): Promise<boolean> {
    const r = await tx.query(`select 1 from day_close where branch_ref = $1 and work_date = $2::date and state = $3`, [branch_ref, date, DC.closed]);
    return r.rows.length > 0;
  },
  async insertDayClose(tx: Tx, a: { id: Uuid; branch_ref: Uuid; date: LocalDate; version: number; dv: number; supersedes: Uuid | null; at: Instant; by: Uuid }): Promise<void> {
    await tx.query(
      `insert into day_close (day_close_id, branch_ref, work_date, version, derivation_version, supersedes_day_close_ref, created_at, created_by, state)
       values ($1,$2,$3::date,$4,$5,$6,$7,$8,$9)`,
      [a.id, a.branch_ref, a.date, a.version, a.dv, a.supersedes, a.at, a.by, DC.open]);
  },
  async carriedBefore(tx: Tx, branch_ref: Uuid): Promise<Uuid[]> {
    const r = await tx.query<{ ref: Uuid }>(
      `select (c->>'exception_ref')::uuid as ref from day_close d, jsonb_array_elements(coalesce(d.carried, '[]'::jsonb)) c where d.branch_ref = $1`,
      [branch_ref]);
    return r.rows.map(x => x.ref);
  },
  /** Staff who may belong to a branch's day: an accepted event at one of its posts in the window, or a planned shift there that date. */
  async candidateStaff(tx: Tx, branch_ref: Uuid, date: LocalDate, from: Instant, to: Instant): Promise<Uuid[]> {
    const r = await tx.query<{ staff_ref: Uuid }>(
      `select staff_ref from attendance_event where branch_ref = $1 and state = $5 and effective_at >= $3 and effective_at < $4
       union
       select a.staff_ref from assignment a join post p on p.post_id = a.post_ref join schedule s on s.schedule_id = a.schedule_ref
        where p.branch_ref = $1 and a.state = any($6::int[]) and a.valid_from <= $2::date and (a.valid_to is null or a.valid_to >= $2::date)
          and extract(isodow from $2::date)::smallint = any(s.days)
       order by 1`,
      [branch_ref, date, from, to, ES.accepted, PLANNED]);
    return r.rows.map(x => x.staff_ref);
  },
  async otFlagged(tx: Tx, staff: Uuid[], date: LocalDate): Promise<number> {
    const r = await tx.query<{ n: number }>(
      `select count(*)::int as n from overtime_record where staff_ref = any($1::uuid[]) and work_date = $2::date and state <> $3`, [staff, date, OT.superseded]);
    return r.rows[0]!.n;
  },

  // ---- correction (C01 0007_s1_support.sql, schema request below) ----
  async correction(tx: Tx, id: Uuid, lock: boolean): Promise<any | null> {
    const r = await tx.query(
      `select correction_id, staff_ref, target_event_ref, kind, proposed_value, branch_ref, post_ref, schedule_ref, work_date::text as work_date,
              decided_by, decision_note, resulting_event_ref, inside_closed_day, state
         from correction where correction_id = $1${lock ? ' for update' : ''}`, [id]); // work_date as text: node-pg turns a date into a local-midnight Date
    return r.rows[0] ?? null;
  },
  async insertCorrection(tx: Tx, a: { id: Uuid; staff_ref: Uuid; target: Uuid | null; kind: number; proposed: unknown; branch_ref: Uuid; post_ref: Uuid;
    schedule_ref: Uuid | null; work_date: LocalDate; reason_code: number; reason_text: string; request_reason: number | null; by: Uuid; at: Instant;
    inside: boolean }): Promise<void> {
    await tx.query(
      `insert into correction (correction_id, staff_ref, target_event_ref, kind, proposed_value, branch_ref, post_ref, schedule_ref, work_date,
              reason_code, reason_text, request_reason, requested_by, requested_at, inside_closed_day, state)
       values ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9::date,$10,$11,$12,$13,$14,$15,$16)`,
      [a.id, a.staff_ref, a.target, a.kind, a.proposed === null ? null : JSON.stringify(a.proposed), a.branch_ref, a.post_ref, a.schedule_ref,
       a.work_date, a.reason_code, a.reason_text, a.request_reason, a.by, a.at, a.inside, COR.requested]);
  },
  async openCorrections(tx: Tx, staff_ref: Uuid, kind: number, date: LocalDate, except: Uuid): Promise<Uuid[]> {
    const r = await tx.query<{ correction_id: Uuid }>(
      `select correction_id from correction where staff_ref = $1 and kind = $2 and work_date = $3::date and state = $4 and correction_id <> $5`,
      [staff_ref, kind, date, COR.requested, except]);
    return r.rows.map(x => x.correction_id);
  },

  // ---- reads for the screens and C09 ports (pass 5 hand-backs from C15 rule 13 item 16). Column lists match wire.ts. ----
  async correctionView(tx: Tx, id: Uuid): Promise<Record<string, unknown> | null> {
    const r = await tx.query(
      `select correction_id, staff_ref, target_event_ref, kind, proposed_value, reason_code, reason_text, requested_by, requested_at,
              decided_by, decided_at, decision_note, resulting_event_ref, inside_closed_day, state
         from correction where correction_id = $1`, [id]);
    return r.rows[0] ?? null;
  },
  async dayCloseView(tx: Tx, id: Uuid): Promise<Record<string, unknown> | null> {
    const r = await tx.query(
      `select day_close_id, work_date::text as date, branch_ref, version, closed_at, closed_by, counts_at_close, open_exception_count, carried,
              derivation_version, reopen_note, supersedes_day_close_ref, state
         from day_close where day_close_id = $1`, [id]);
    return r.rows[0] ?? null;
  },
  /** Open exception items of a branch, any date (the E20 list; exception_item has no work date for most kinds). */
  async openExceptionRows(tx: Tx, branch_ref: Uuid): Promise<Array<Record<string, unknown>>> {
    const r = await tx.query(
      `select exception_id, kind, severity, staff_ref, branch_ref, post_ref, schedule_ref, source_ref, raised_at, due_by, assigned_to,
              resolution, state, resolved_by, resolved_at, resolution_note
         from exception_item where branch_ref = $1 and state = any($2::int[]) order by raised_at, exception_id`, [branch_ref, OPEN_EX]);
    return r.rows;
  },
  /** E20 counts from the day marks derived so far (live 6701 or 6702) at a branch and date. ot_flagged: staff of those marks with overtime. */
  async previewCounts(tx: Tx, branch_ref: Uuid, date: LocalDate, P: number, A: number, leave: readonly number[]): Promise<{ present: number; absent: number; leave: number; ot_flagged: number }> {
    const c = (await tx.query<{ present: number; absent: number; leave: number }>(
      `select count(*) filter (where mark = $3)::int as present, count(*) filter (where mark = $4)::int as absent,
              count(*) filter (where mark = any($5::int[]))::int as leave
         from day_mark where branch_ref = $1 and work_date = $2::date and state = any($6::int[])`, [branch_ref, date, P, A, leave, LIVE_DM])).rows[0]!;
    const ot = (await tx.query<{ n: number }>(
      `select count(distinct o.staff_ref)::int as n from overtime_record o
        where o.work_date = $2::date and o.state <> $3
          and exists (select 1 from day_mark m where m.staff_ref = o.staff_ref and m.work_date = o.work_date and m.branch_ref = $1 and m.state = any($4::int[]))`,
      [branch_ref, date, OT.superseded, LIVE_DM])).rows[0]!.n;
    return { ...c, ot_flagged: ot };
  },
  async latestCloseId(tx: Tx, branch_ref: Uuid, date: LocalDate): Promise<Uuid | null> {
    const r = await tx.query<{ id: Uuid }>(
      'select day_close_id as id from day_close where branch_ref = $1 and work_date = $2::date order by version desc limit 1', [branch_ref, date]);
    return r.rows[0]?.id ?? null;
  },
  /** The staff's newest open interval (2101) whose work date is the local date of `at`, or the day before, in that interval's branch zone. */
  async openIntervalAt(tx: Tx, staff_ref: Uuid, at: Instant): Promise<{ in_event_ref: Uuid; start_at: Instant } | null> {
    const r = await tx.query<{ in_event_ref: Uuid; start_at: Date }>(
      `select w.in_event_ref, w.start_at from work_interval w join branch b on b.branch_id = w.branch_ref
        where w.staff_ref = $1 and w.state = $2 and w.work_date >= ($3::timestamptz at time zone b.time_zone)::date - 1
        order by w.start_at desc limit 1`, [staff_ref, WI.open, at]);
    const x = r.rows[0];
    return x ? { in_event_ref: x.in_event_ref, start_at: iso(x.start_at) } : null;
  },

  // ---- branch period (C17 payroll export reads it through service.branchPeriod) ----
  async closedDates(tx: Tx, branch_ref: Uuid, from: LocalDate, to: LocalDate): Promise<LocalDate[]> {
    const r = await tx.query<{ d: string }>(
      `select work_date::text as d from day_close where branch_ref = $1 and work_date between $2::date and $3::date and state = $4 order by 1`,
      [branch_ref, from, to, DC.closed]);
    return r.rows.map(x => x.d);
  },
  /** Staff of a branch in a period: a live day mark anchored there, or a planned assignment at one of its posts. */
  async periodStaff(tx: Tx, branch_ref: Uuid, from: LocalDate, to: LocalDate): Promise<Uuid[]> {
    const r = await tx.query<{ staff_ref: Uuid }>(
      `select staff_ref from day_mark where branch_ref = $1 and work_date between $2::date and $3::date and state = any($4::int[])
       union
       select a.staff_ref from assignment a join post p on p.post_id = a.post_ref
        where p.branch_ref = $1 and a.state = any($5::int[]) and a.valid_from <= $3::date and (a.valid_to is null or a.valid_to >= $2::date)
       order by 1`, [branch_ref, from, to, LIVE_DM, PLANNED]);
    return r.rows.map(x => x.staff_ref);
  },
  async liveMarks(tx: Tx, staff: Uuid[], from: LocalDate, to: LocalDate): Promise<Array<{ staff_ref: Uuid; work_date: LocalDate; mark: number; branch_ref: Uuid | null;
    worked_minutes: number | null; needs_correction: boolean }>> {
    const r = await tx.query<any>(
      `select staff_ref, work_date::text as work_date, mark, branch_ref, worked_minutes, needs_correction from day_mark
        where staff_ref = any($1::uuid[]) and work_date between $2::date and $3::date and state = any($4::int[])`, [staff, from, to, LIVE_DM]);
    return r.rows;
  },

  // ---- late login (exception kind 2, lld 7.5) ----
  /** Confirmed assignments whose shift on the local today or yesterday (branch zone) started late_threshold_min or more before `at`. */
  async lateCandidates(tx: Tx, at: Instant, confirmed: number): Promise<LateCandidate[]> {
    const r = await tx.query<any>(
      `select a.assignment_id as assignment_ref, a.staff_ref, a.post_ref, a.schedule_ref, p.branch_ref, b.org_ref, b.time_zone, d.day::text as work_date,
              ((d.day + s.start_time) at time zone b.time_zone) as planned_start,
              ((d.day + (case when s.crosses_midnight then 1 else 0 end) + s.end_time) at time zone b.time_zone) as planned_end,
              s.early_window_min
         from assignment a
         join schedule s on s.schedule_id = a.schedule_ref
         join post p on p.post_id = a.post_ref
         join branch b on b.branch_id = p.branch_ref
         cross join lateral (select g::date as day from generate_series(($1::timestamptz at time zone b.time_zone)::date - 1,
                                                                        ($1::timestamptz at time zone b.time_zone)::date, interval '1 day') g) d
        where a.state = $2 and a.valid_from <= d.day and (a.valid_to is null or a.valid_to >= d.day)
          and extract(isodow from d.day)::smallint = any(s.days)
          and not exists (select 1 from plan_change pc where pc.post_ref = a.post_ref and pc.schedule_ref = a.schedule_ref and pc.work_date = d.day and pc.change_kind = 1 and pc.state = 7701)   -- the post does not run that date
          and ((d.day + s.start_time) at time zone b.time_zone) + make_interval(mins => s.late_threshold_min) <= $1::timestamptz
          -- not expected yet: the person was put on this shift, or given their first field role, only AFTER the late threshold had passed (walk 2026-11-12: raised 3 minutes after approval)
          and greatest(a.created_at, coalesce((select min(au.at) from audit_entry au where au.entity_type = 18 and au.entity_id = a.assignment_id and au.to_state = 1802), a.created_at),
                       coalesce((select min(ra.valid_from) from role_assignment ra join role rr on rr.role_id = ra.role_ref where ra.staff_ref = a.staff_ref and rr.role_type is not null), a.created_at))
              <= ((d.day + s.start_time) at time zone b.time_zone) + make_interval(mins => s.late_threshold_min)
        order by planned_start, a.assignment_id`, [at, confirmed]);
    return r.rows.map((x: any) => ({ ...x, planned_start: iso(x.planned_start), planned_end: iso(x.planned_end) }));
  },
  /** A live "not running" plan change (7701, kind 1) for the post, schedule and date. */
  async notRunning(tx: Tx, post_ref: Uuid, schedule_ref: Uuid, work_date: LocalDate): Promise<boolean> {
    return (await tx.query(`select 1 from plan_change where post_ref = $1 and schedule_ref = $2 and work_date = $3::date and change_kind = 1 and state = 7701 limit 1`, [post_ref, schedule_ref, work_date])).rows.length > 0;
  },
  /** A check-in (direction 1) of the staff in [from, to) that is received, held or accepted (2002, 2003, 2004): the person has arrived. A declined one does not count. */
  async hasCheckIn(tx: Tx, staff_ref: Uuid, from: Instant, to: Instant, direction_in: number): Promise<boolean> {
    const r = await tx.query(
      `select 1 from attendance_event where staff_ref = $1 and direction = $2 and state = any($3::int[]) and effective_at >= $4 and effective_at < $5 limit 1`,
      [staff_ref, direction_in, [ES.received, ES.pending_approval, ES.accepted], from, to]);
    return r.rows.length > 0;
  },
  /** Kind 2 items already raised (any state) for work dates on or after `since`: the sweep skips them. */
  async lateKeys(tx: Tx, kind: number, since: LocalDate): Promise<Set<string>> {
    const r = await tx.query<{ k: string }>(`select idempotency_key as k from exception_item where kind = $1 and work_date >= $2::date`, [kind, since]);
    return new Set(r.rows.map(x => x.k));
  },
  async openLate(tx: Tx, kind: number): Promise<Array<{ exception_id: Uuid; source_ref: Uuid; staff_ref: Uuid; work_date: LocalDate; state: number }>> {
    const r = await tx.query<any>(
      `select exception_id, source_ref, staff_ref, work_date::text as work_date, state from exception_item
        where kind = $1 and state = any($2::int[]) and work_date is not null order by raised_at, exception_id`, [kind, OPEN_EX]);
    return r.rows;
  },
};
export type DayledgerRepo = typeof dayledgerRepo;
export interface LateCandidate {
  assignment_ref: Uuid; staff_ref: Uuid; post_ref: Uuid; schedule_ref: Uuid; branch_ref: Uuid; org_ref: Uuid; time_zone: string;
  work_date: LocalDate; planned_start: Instant; planned_end: Instant; early_window_min: number | null;
}
