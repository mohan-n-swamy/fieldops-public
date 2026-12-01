// Every SQL statement of the reporting module. Writes only report_run (DB role fo_reporting, request R1). Reads staff through fo_reader.
// It never reads day_mark, day_close or work_interval: the day ledger is read through C07's index.ts (branchPeriod). No other module imports this file.
import { REPORT_RUN_STATE as RR } from '../../shared/state-codes';
import type { Instant, LocalDate, ReportRunView, Tx, Uuid } from './types';

const LIVE = [RR.requested, RR.generating, RR.ready, RR.sent];
const EXPORTED = [RR.ready, RR.sent];
const COLS = `run_id, report_kind, scope_kind, scope_ref, period_from::text as period_from, period_to::text as period_to, filters, output_media_ref,
  output_storage_ref, encode(file_hash, 'hex') as file_sha256, row_count, requested_by, requested_at, generated_at, supersedes_run_ref, state, marked_sent_by, marked_sent_at, destination_note`;
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v);
const view = (r: Record<string, unknown> | undefined): ReportRunView | null =>
  r ? ({ ...r, requested_at: iso(r.requested_at), generated_at: iso(r.generated_at), marked_sent_at: iso(r.marked_sent_at) } as ReportRunView) : null;

export const reportingRepo = {
  async liveRun(tx: Tx, a: { kind: number; scope_kind: number; scope_ref: Uuid | null; from: LocalDate; to: LocalDate }): Promise<ReportRunView | null> {
    const r = await tx.query(
      `select ${COLS} from report_run where report_kind = $1 and scope_kind = $2 and scope_ref is not distinct from $3::uuid and period_from = $4::date and period_to = $5::date
          and state = any($6::int[])`, [a.kind, a.scope_kind, a.scope_ref, a.from, a.to, LIVE]);
    return view(r.rows[0]);
  },
  async run(tx: Tx, run_id: Uuid): Promise<ReportRunView | null> {
    return view((await tx.query(`select ${COLS} from report_run where run_id = $1`, [run_id])).rows[0]);
  },
  async employeeCodes(tx: Tx, staff: Uuid[]): Promise<Map<Uuid, string>> {
    const r = await tx.query<{ staff_id: Uuid; employee_code: string }>('select staff_id, employee_code from staff where staff_id = any($1::uuid[])', [staff]);
    return new Map(r.rows.map(x => [x.staff_id, x.employee_code]));
  },
  async insertReady(tx: Tx, a: { run_id: Uuid; kind: number; scope_kind: number; scope_ref: Uuid | null; from: LocalDate; to: LocalDate; filters: unknown;
    by: Uuid; at: Instant; media: Uuid; storage_ref: string; sha256: Buffer; rows: number; trigger: number; supersedes: Uuid | null }): Promise<void> {
    await tx.query(
      `insert into report_run (run_id, report_kind, scope_kind, scope_ref, period_from, period_to, filters, requested_by, requested_at, generated_at,
              output_media_ref, output_storage_ref, file_hash, row_count, trigger_kind, supersedes_run_ref, created_at, created_by, state)
       values ($1, $2, $3, $4, $5::date, $6::date, $7::jsonb, $8, $9, $9, $10, $11, $12, $13, $14, $15, $9, $8, $16)`,
      [a.run_id, a.kind, a.scope_kind, a.scope_ref, a.from, a.to, JSON.stringify(a.filters), a.by, a.at, a.media, a.storage_ref, a.sha256, a.rows,
       a.trigger, a.supersedes, RR.ready]);
  },
  /** state = from guard (E1). false: the row was not in `from`. */
  async move(tx: Tx, run_id: Uuid, from: number, to: number): Promise<boolean> {
    return ((await tx.query('update report_run set state = $3 where run_id = $1 and state = $2 returning run_id', [run_id, from, to])).rows.length) > 0;
  },
  /** A ready or sent export of this branch covers the date, and the date was closed when it was exported (not in open_dates). */
  async exportedOn(tx: Tx, a: { kind: number; scope_kind: number; branch_ref: Uuid; date: LocalDate }): Promise<boolean> {
    const r = await tx.query(
      `select 1 from report_run where report_kind = $1 and scope_kind = $2 and scope_ref = $3 and state = any($5::int[])
          and period_from <= $4::date and period_to >= $4::date and not coalesce(filters->'open_dates', '[]'::jsonb) @> to_jsonb($4::text) limit 1`,
      [a.kind, a.scope_kind, a.branch_ref, a.date, EXPORTED]);
    return r.rows.length > 0;
  },
  /** Mark as sent: ready (3803) to sent (3804), with who, when and where it went. false: the run was not ready. */
  async markSent(tx: Tx, run_id: Uuid, by: Uuid, at: Instant, destination_note: string | null): Promise<boolean> {
    return (await tx.query('update report_run set state = $5, marked_sent_by = $2, marked_sent_at = $3::timestamptz, destination_note = $4 where run_id = $1 and state = $6 returning run_id',
      [run_id, by, at, destination_note, RR.sent, RR.ready])).rows.length > 0;
  },
  // ---- report_schedule (0009) ----
  /** The first instant after `after` that matches the rhythm, at at_time local time in `tz`. */
  async nextRun(tx: Tx, a: { rhythm: number; weekday: number | null; at_time: string; tz: string; after: Instant }): Promise<Instant> {
    const r = await tx.query<{ t: Date }>(
      `select min(t) as t from (select (d::date + $3::time) at time zone $4 as t from generate_series(($5::timestamptz at time zone $4)::date, ($5::timestamptz at time zone $4)::date + 40, interval '1 day') d
         where ($1::int = 1 or ($1::int = 2 and extract(isodow from d)::int = $2::int) or ($1::int = 3 and extract(day from d)::int = 1))) x where t > $5::timestamptz`,
      [a.rhythm, a.weekday, a.at_time, a.tz, a.after]);
    return new Date(r.rows[0]!.t).toISOString();
  },
  /** The time zone a schedule's times are read in: its branch, the post's branch, or the org default. */
  async zoneOf(tx: Tx, scope_kind: number, scope_ref: Uuid | null): Promise<string | null> {
    const q = scope_kind === 2 ? ['select time_zone as z from branch where branch_id = $1', [scope_ref]] : scope_kind === 3 ? ['select b.time_zone as z from post p join branch b on b.branch_id = p.branch_ref where p.post_id = $1', [scope_ref]]
      : ['select default_time_zone as z from org limit 1', []];
    return ((await tx.query<{ z: string }>(q[0] as string, q[1] as unknown[])).rows[0])?.z ?? null;
  },
  async insertSchedule(tx: Tx, a: { id: Uuid; kind: number; scope_kind: number; scope_ref: Uuid | null; rhythm: number; weekday: number | null; at_time: string; next_run_at: Instant; supersedes: Uuid | null; owner: Uuid; by: Uuid; at: Instant }): Promise<void> {
    await tx.query(`insert into report_schedule (report_schedule_id, report_kind, scope_kind, scope_ref, rhythm, weekday, at_time, next_run_at, supersedes_ref, owner_staff_ref, created_at, created_by, state)
      values ($1,$2,$3,$4,$5,$6,$7::time,$8,$9,$10,$11,$12,5401)`, [a.id, a.kind, a.scope_kind, a.scope_ref, a.rhythm, a.weekday, a.at_time, a.next_run_at, a.supersedes, a.owner, a.at, a.by]);
  },
  async scheduleRow(tx: Tx, id: Uuid, lock = false): Promise<{ report_schedule_id: Uuid; report_kind: number; scope_kind: number; scope_ref: Uuid | null; rhythm: number; weekday: number | null; at_time: string; state: number; owner_staff_ref: Uuid } | null> {
    return (await tx.query(`select report_schedule_id, report_kind, scope_kind, scope_ref, rhythm, weekday, to_char(at_time, 'HH24:MI') as at_time, state, owner_staff_ref from report_schedule where report_schedule_id = $1${lock ? ' for update' : ''}`, [id])).rows[0] ?? null;
  },
  async moveSchedule(tx: Tx, id: Uuid, from: number, to: number): Promise<boolean> {
    return (await tx.query('update report_schedule set state = $3 where report_schedule_id = $1 and state = $2 returning report_schedule_id', [id, from, to])).rows.length > 0;
  },
  async dueSchedules(tx: Tx, at: Instant, limit: number): Promise<Array<{ report_schedule_id: Uuid; report_kind: number; scope_kind: number; scope_ref: Uuid | null; rhythm: number; weekday: number | null; at_time: string; owner_staff_ref: Uuid; next_run_at: Instant }>> {
    return (await tx.query(`select report_schedule_id, report_kind, scope_kind, scope_ref, rhythm, weekday, to_char(at_time, 'HH24:MI') as at_time, owner_staff_ref, next_run_at from report_schedule
      where state = 5401 and next_run_at <= $1::timestamptz order by next_run_at limit $2 for update skip locked`, [at, limit])).rows;
  },
  async advanceSchedule(tx: Tx, id: Uuid, next_run_at: Instant, last_run_ref: Uuid | null): Promise<void> {
    await tx.query('update report_schedule set next_run_at = $2, last_run_ref = coalesce($3, last_run_ref) where report_schedule_id = $1', [id, next_run_at, last_run_ref]);
  },
  async localDate(tx: Tx, tz: string, at: Instant): Promise<LocalDate> {
    return (await tx.query<{ d: string }>(`select (($1::timestamptz at time zone $2)::date)::text as d`, [at, tz])).rows[0]!.d;
  },
};
