// The report-centre kinds slice-1 data can answer (REP-01), each as rows for one CSV. Reads only (fo_reader grants); the day marks come from C07 branchPeriod.
// Overtime (2), movement-order overdue (5) and visit (12) need slice-3 tables and are refused by the caller. Payroll (7) is exportPayroll.
import { branchPeriod, type Deps as LedgerDeps } from '../dayledger';
import { dutySegments, movementForDay } from '../attendance';
import { roleVersionInForce } from '../identity';
import { ATTENDANCE_EVENT_STATE as EV, CHECK_RESULT, DEMAND_STATE, DIRECTION, EXCEPTION_ITEM_STATE as EXS, EXCEPTION_KIND, EXCEPTION_RESOLUTION, ORIGIN, REPORT_KIND, REPORT_SCOPE } from '../../shared/state-codes';
import { markWord } from './rules';
import type { LocalDate, TrailSettingsReader, Tx, Uuid } from './types';

export const S1_KINDS: readonly number[] = [REPORT_KIND.attendance_grid, REPORT_KIND.daily_absent, REPORT_KIND.missing_on_duty, REPORT_KIND.shift, REPORT_KIND.attendance_detail,
  REPORT_KIND.absentee, REPORT_KIND.understaffed, REPORT_KIND.shortage, REPORT_KIND.late, REPORT_KIND.movement_summary, REPORT_KIND.exceptions_summary, REPORT_KIND.coverage_by_post];
export const NEEDS_SLICE_3: readonly number[] = [REPORT_KIND.ot, REPORT_KIND.mo_overdue, REPORT_KIND.visit];
const ABSENT = new Set([3, 13]);   // DAY_MARK A and UA
export interface Table { header: string[]; rows: string[][] }
export interface Scope { scope_kind: number; scope_ref: Uuid | null }

interface Br { branch_id: Uuid; name: string; time_zone: string }
async function branchesOf(tx: Tx, s: Scope): Promise<Br[]> {
  if (s.scope_kind === REPORT_SCOPE.org) return (await tx.query<Br>('select branch_id, name, time_zone from branch where state = 6001 order by branch_code')).rows;
  if (s.scope_kind === REPORT_SCOPE.branch) return (await tx.query<Br>('select branch_id, name, time_zone from branch where branch_id = $1', [s.scope_ref])).rows;
  return (await tx.query<Br>('select b.branch_id, b.name, b.time_zone from post p join branch b on b.branch_id = p.branch_ref where p.post_id = $1', [s.scope_ref])).rows;
}
const people = async (tx: Tx, ids: Uuid[]) =>
  new Map((await tx.query<{ staff_id: Uuid; employee_code: string; display_name: string }>('select staff_id, employee_code, display_name from staff where staff_id = any($1::uuid[])', [ids])).rows.map((r) => [r.staff_id, r]));
const addDays = (d: LocalDate, n: number): LocalDate => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const dates = (from: LocalDate, to: LocalDate): LocalDate[] => { const o: LocalDate[] = []; for (let d = from; d <= to; d = addDays(d, 1)) o.push(d); return o; };
const postFilter = (s: Scope) => (s.scope_kind === REPORT_SCOPE.post ? s.scope_ref : null);

/** Day-mark kinds (grid, detail, absent, missing on duty, absentee, late-by-mark are not here): rows per branch from the one day-ledger read. */
async function marks(tx: Tx, l: LedgerDeps, s: Scope, from: LocalDate, to: LocalDate) {
  const out: Array<{ branch: Br; lines: Awaited<ReturnType<typeof branchPeriod>>['lines'] }> = [];
  for (const branch of await branchesOf(tx, s)) out.push({ branch, lines: (await branchPeriod(tx, l, { branch_ref: branch.branch_id, from, to })).lines });
  return out;
}

export async function buildTable(tx: Tx, l: LedgerDeps, cfg: TrailSettingsReader, kind: number, s: Scope, from: LocalDate, to: LocalDate): Promise<Table | { error: string }> {
  const K = REPORT_KIND;
  const markKinds: number[] = [K.attendance_grid, K.attendance_detail, K.daily_absent, K.missing_on_duty, K.absentee];
  if (markKinds.includes(kind) && s.scope_kind === REPORT_SCOPE.post) return { error: 'scope_not_supported' };
  if (kind === K.attendance_grid) {
    const days = dates(from, to), rows: string[][] = [];
    for (const { branch, lines } of await marks(tx, l, s, from, to)) {
      const p = await people(tx, [...new Set(lines.map((x) => x.staff_ref))]);
      const by = new Map<Uuid, Map<LocalDate, string>>();
      for (const x of lines) (by.get(x.staff_ref) ?? by.set(x.staff_ref, new Map()).get(x.staff_ref)!).set(x.work_date, markWord(x.mark));
      for (const [staff, m] of [...by].sort((a, b) => p.get(a[0])!.employee_code.localeCompare(p.get(b[0])!.employee_code)))
        rows.push([branch.name, p.get(staff)!.employee_code, p.get(staff)!.display_name, ...days.map((d) => m.get(d) ?? ''), String([...m.values()].filter((v) => v === 'P').length)]);
    }
    return { header: ['branch', 'employee_code', 'name', ...days, 'present_days'], rows };
  }
  if (kind === K.attendance_detail) {
    const rows: string[][] = [];
    for (const { branch, lines } of await marks(tx, l, s, from, to)) {
      const p = await people(tx, [...new Set(lines.map((x) => x.staff_ref))]);
      const iv = new Map((await tx.query<{ staff_ref: Uuid; work_date: string; first_in: Date; last_out: Date | null; late: number | null; early: number | null }>(
        `select staff_ref, work_date::text, min(start_at) as first_in, max(end_at) as last_out, max(late_minutes) as late, max(early_leave_minutes) as early from work_interval
          where branch_ref = $1 and work_date between $2::date and $3::date and state <> 2104 group by staff_ref, work_date`, [branch.branch_id, from, to])).rows.map((r) => [`${r.staff_ref}:${r.work_date}`, r]));
      // breaks, held and corrected punches of the day, from the punches themselves (a break start up to its end, or up to the check-out)
      const day = new Map<string, { breaks: number; break_min: number; held: number; corrected: number; open: number | null }>();   // held: check_result 2 (needs approval) stays on a punch after a person approves it
      for (const e of (await tx.query<{ staff_ref: Uuid; d: string; direction: number; at: Date; check_result: number | null; origin: number }>(
        `select e.staff_ref, (e.effective_at at time zone $4)::date::text as d, e.direction, e.effective_at as at, e.check_result, e.origin from attendance_event e
          where e.branch_ref = $1 and e.state in (${EV.pending_approval}, ${EV.accepted}) and (e.effective_at at time zone $4)::date between $2::date and $3::date order by e.staff_ref, e.effective_at`, [branch.branch_id, from, to, branch.time_zone])).rows) {
        const k = `${e.staff_ref}:${e.d}`, c = day.get(k) ?? day.set(k, { breaks: 0, break_min: 0, held: 0, corrected: 0, open: null }).get(k)!, at = new Date(e.at).getTime();
        if (e.check_result === CHECK_RESULT.needs_approval) c.held++;
        if (e.origin === ORIGIN.correction) c.corrected++;
        if (e.direction === DIRECTION.break_start) { c.breaks++; c.open = at; }
        else if ((e.direction === DIRECTION.break_end || e.direction === DIRECTION.out) && c.open !== null) { c.break_min += Math.round((at - c.open) / 60_000); c.open = null; }
      }
      for (const x of lines.sort((a, b) => p.get(a.staff_ref)!.employee_code.localeCompare(p.get(b.staff_ref)!.employee_code) || (a.work_date < b.work_date ? -1 : 1))) {
        const i = iv.get(`${x.staff_ref}:${x.work_date}`), d = day.get(`${x.staff_ref}:${x.work_date}`);
        rows.push([branch.name, p.get(x.staff_ref)!.employee_code, p.get(x.staff_ref)!.display_name, x.work_date, markWord(x.mark), i ? new Date(i.first_in).toISOString() : '', i?.last_out ? new Date(i.last_out).toISOString() : '', String(x.worked_minutes), i?.late != null ? String(i.late) : '',
          i?.early != null ? String(i.early) : '', String(d?.breaks ?? 0), String(d?.break_min ?? 0), String(d?.held ?? 0), String(d?.corrected ?? 0)]);
      }
    }
    return { header: ['branch', 'employee_code', 'name', 'work_date', 'mark', 'first_in', 'last_out', 'worked_minutes', 'late_minutes', 'early_leave_minutes', 'breaks', 'break_minutes', 'held_punches', 'corrected_punches'], rows };
  }
  if (kind === K.daily_absent || kind === K.missing_on_duty || kind === K.absentee) {
    const rows: string[][] = [];
    for (const { branch, lines } of await marks(tx, l, s, from, to)) {
      const p = await people(tx, [...new Set(lines.map((x) => x.staff_ref))]);
      const per = new Map<Uuid, LocalDate[]>();
      for (const x of lines) if (ABSENT.has(x.mark)) (per.get(x.staff_ref) ?? per.set(x.staff_ref, []).get(x.staff_ref)!).push(x.work_date);
      for (const [staff, ds] of [...per].sort((a, b) => p.get(a[0])!.employee_code.localeCompare(p.get(b[0])!.employee_code))) {
        ds.sort();
        const who = [branch.name, p.get(staff)!.employee_code, p.get(staff)!.display_name];
        if (kind === K.daily_absent) for (const d of ds) rows.push([...who, d]);
        else if (kind === K.absentee) rows.push([...who, String(ds.length), ds[0]!, ds[ds.length - 1]!]);
        else {   // a run of two or more days in a row
          let run: LocalDate[] = [];
          const flush = () => { if (run.length >= 2) rows.push([...who, run[0]!, run[run.length - 1]!, String(run.length)]); run = []; };
          for (const d of ds) { if (run.length && addDays(run[run.length - 1]!, 1) !== d) flush(); run.push(d); }
          flush();
        }
      }
    }
    const header = kind === K.daily_absent ? ['branch', 'employee_code', 'name', 'work_date'] : kind === K.absentee ? ['branch', 'employee_code', 'name', 'absent_days', 'first_absent', 'last_absent'] : ['branch', 'employee_code', 'name', 'from', 'to', 'days_in_a_row'];
    return { header, rows };
  }
  const branches = (await branchesOf(tx, s)).map((b) => b.branch_id), post = postFilter(s);
  if (kind === K.movement_summary) return movementTable(tx, l, cfg, branches, post, from, to);
  if (kind === K.exceptions_summary) return exceptionsTable(tx, branches, post, from, to);
  if (kind === K.late) {
    const r = await tx.query(`select b.name as branch, st.employee_code, st.display_name, i.work_date::text, p.name as post, sc.name as schedule, i.late_minutes
        from work_interval i join staff st on st.staff_id = i.staff_ref join post p on p.post_id = i.post_ref join branch b on b.branch_id = i.branch_ref left join schedule sc on sc.schedule_id = i.schedule_ref
       where i.branch_ref = any($1::uuid[]) and ($4::uuid is null or i.post_ref = $4) and i.work_date between $2::date and $3::date and i.state <> 2104 and coalesce(i.late_minutes, 0) > 0
       order by i.work_date, st.employee_code`, [branches, from, to, post]);
    return { header: ['branch', 'employee_code', 'name', 'work_date', 'post', 'schedule', 'late_minutes'], rows: r.rows.map((x) => [x.branch, x.employee_code, x.display_name, x.work_date, x.post, x.schedule ?? '', String(x.late_minutes)]) };
  }
  // shift report, understaffed list and shortage: one row per post, schedule and date the schedule runs.
  // required = demand_required over the site-bound roles with demand in force that day; present = distinct staff with a work interval that day; assigned = live assignments covering the day.
  const r = await tx.query<{ branch: string; post: string; schedule: string; d: string; required: number | null; assigned: number; present: number; post_id: Uuid; schedule_id: Uuid; w_start: Date; w_end: Date }>(
    `select b.name as branch, p.name as post, s.name as schedule, g.d::text as d, p.post_id, s.schedule_id,
       ((g.d + s.start_time) at time zone b.time_zone) as w_start, ((g.d + s.end_time + case when s.crosses_midnight then interval '1 day' else interval '0' end) at time zone b.time_zone) as w_end,
       (select sum(demand_required(x, g.d))::int from demand x join role ro on ro.role_id = x.role_ref ${roleVersionInForce(['role_type'], null, 'ro')}
         where x.post_ref = p.post_id and x.schedule_ref = s.schedule_id and coalesce(cur.role_type, ro.role_type) = 1 and x.state in (${DEMAND_STATE.active}, ${DEMAND_STATE.superseded})
           and x.valid_from < (g.d + 1)::timestamp at time zone b.time_zone and (x.valid_to is null or x.valid_to > g.d::timestamp at time zone b.time_zone)) as required,
       (select count(distinct a.staff_ref)::int from assignment a where a.post_ref = p.post_id and a.schedule_ref = s.schedule_id and a.state in (1802, 1803)
           and a.valid_from <= g.d and (a.valid_to is null or a.valid_to >= g.d)) as assigned,
       (select count(distinct i.staff_ref)::int from work_interval i where i.post_ref = p.post_id and i.schedule_ref = s.schedule_id and i.work_date = g.d and i.state <> 2104) as present
     from post p join branch b on b.branch_id = p.branch_ref cross join (select gs::date as d from generate_series($2::date, $3::date, interval '1 day') gs) g
       join schedule s on s.state in (6201, 6203) and extract(isodow from g.d)::int = any(s.days)
     where p.branch_ref = any($1::uuid[]) and ($4::uuid is null or p.post_id = $4) and p.state = 6101
       and (exists (select 1 from demand x where x.post_ref = p.post_id and x.schedule_ref = s.schedule_id and x.state in (${DEMAND_STATE.active}, ${DEMAND_STATE.superseded}))
            or exists (select 1 from assignment a where a.post_ref = p.post_id and a.schedule_ref = s.schedule_id and a.state in (1802, 1803)))
     order by b.name, p.name, s.name, g.d`, [branches, from, to, post]);
  if (kind === K.coverage_by_post) {
    const out: string[][] = [];
    for (const x of r.rows) {
      const m = x.required === null ? null : await shortMinutes(tx, l, x.post_id, x.schedule_id, x.d, new Date(x.w_start).getTime(), new Date(x.w_end).getTime(), x.required);
      out.push([x.branch, x.post, x.schedule, x.d, x.required === null ? '' : String(x.required), String(x.assigned), String(x.present), x.required === null ? '' : String(Math.max(0, x.required - x.present)), m === null ? '' : String(m)]);
    }
    return { header: ['branch', 'post', 'schedule', 'work_date', 'required', 'assigned', 'present', 'short_by', 'short_minutes'], rows: out };
  }
  if (kind === K.shift) return { header: ['branch', 'post', 'schedule', 'work_date', 'assigned', 'logged_in', 'required'], rows: r.rows.map((x) => [x.branch, x.post, x.schedule, x.d, String(x.assigned), String(x.present), x.required === null ? '' : String(x.required)]) };
  const short = r.rows.filter((x) => x.required !== null).map((x) => ({ ...x, req: x.required!, gap: Math.max(0, x.required! - x.present) }));
  if (kind === K.understaffed) return { header: ['branch', 'post', 'schedule', 'work_date', 'required', 'present', 'short_by'], rows: short.filter((x) => x.gap > 0).map((x) => [x.branch, x.post, x.schedule, x.d, String(x.req), String(x.present), String(x.gap)]) };
  const sum = new Map<string, { branch: string; post: string; schedule: string; req: number; present: number; gap: number }>();
  for (const x of short) { const k = `${x.post}|${x.schedule}|${x.branch}`; const c = sum.get(k) ?? { branch: x.branch, post: x.post, schedule: x.schedule, req: 0, present: 0, gap: 0 }; c.req += x.req; c.present += Math.min(x.present, x.req); c.gap += x.gap; sum.set(k, c); }
  return { header: ['branch', 'post', 'schedule', 'required_total', 'present_total', 'shortage_total'], rows: [...sum.values()].map((c) => [c.branch, c.post, c.schedule, String(c.req), String(c.present), String(c.gap)]) };
}

// ---- track round: movement, exceptions and coverage by post ----
/** One row per person and day (the movement summary: points, minutes inside, outside and with no location, distance) and one row per exit from the post area. */
async function movementTable(tx: Tx, l: LedgerDeps, cfg: TrailSettingsReader, branches: Uuid[], post: Uuid | null, from: LocalDate, to: LocalDate): Promise<Table | { error: string }> {
  const header = ['branch', 'employee_code', 'name', 'work_date', 'row', 'first_point_at', 'last_point_at', 'points', 'minutes_inside', 'minutes_outside', 'minutes_unjudged', 'minutes_no_location', 'distance_m', 'exits', 'left_at', 'returned_at', 'max_distance_m', 'exit_points'];
  const days = (await tx.query<{ branch: string; branch_id: Uuid; staff_ref: Uuid; employee_code: string; display_name: string; d: string }>(
    `select distinct b.name as branch, b.branch_id, e.staff_ref, st.employee_code, st.display_name, (e.effective_at at time zone b.time_zone)::date::text as d
       from attendance_event e join branch b on b.branch_id = e.branch_ref join staff st on st.staff_id = e.staff_ref
      where e.direction = ${DIRECTION.in} and e.state in (${EV.received}, ${EV.pending_approval}, ${EV.accepted}) and e.branch_ref = any($1::uuid[]) and ($4::uuid is null or e.post_ref = $4)
        and (e.effective_at at time zone b.time_zone)::date between $2::date and $3::date order by 1, 4, 6`, [branches, from, to, post])).rows;
  const now = l.now().toISOString(), rows: string[][] = [], cache = new Map<Uuid, Awaited<ReturnType<TrailSettingsReader>>>();
  for (const x of days) {
    const k = cache.get(x.staff_ref) ?? cache.set(x.staff_ref, await cfg(tx, x.staff_ref, now)).get(x.staff_ref)!;   // the screen's reader (E130): one figure for one person and day
    if (k.stale_after_min === null) return { error: 'setting_missing' };   // a gap cannot be told without location_stale_after_min
    const m = await movementForDay(tx, { staff_ref: x.staff_ref, work_date: x.d, now, ...k, stale_after_min: k.stale_after_min, visible: (s) => branches.includes(s.branch_ref) && (post === null || s.post_ref === post) });
    const who = [x.branch, x.employee_code, x.display_name, x.d];
    rows.push([...who, 'day', m.first_point_at ?? '', m.last_point_at ?? '', String(m.points), String(m.minutes_inside), String(m.minutes_outside), String(m.minutes_unjudged), String(m.minutes_no_location), String(m.distance_m), String(m.exits.length), '', '', '', '']);
    for (const e of m.exits) rows.push([...who, 'exit', '', '', '', '', '', '', '', '', '', e.left_at, e.returned_at ?? 'still out', String(e.max_distance_m), String(e.points)]);
  }
  return { header, rows };
}
const words = (o: Record<string, number>) => new Map(Object.entries(o).map(([k, v]) => [v, k.replace(/_/g, ' ')]));
const KIND_WORD = words(EXCEPTION_KIND), RESOLUTION_WORD = words(EXCEPTION_RESOLUTION);
/** Exceptions raised in the period, counted by day, kind, post and person, with how each ended. Handling time (raised to closed, in minutes) is given for every kind except a geo exit: there resolved_at is
 *  when the worker came back, so raised to resolved_at is how long he was out. That figure goes in the minutes_out columns and the minutes_to_close columns stay empty for exit rows. */
async function exceptionsTable(tx: Tx, branches: Uuid[], post: Uuid | null, from: LocalDate, to: LocalDate): Promise<Table> {
  const r = await tx.query<{ branch: string; post: string | null; employee_code: string | null; display_name: string | null; d: string; kind: number; state: number; resolution: number | null; n: number; avg_min: string | null; max_min: string | null }>(
    `select b.name as branch, p.name as post, st.employee_code, st.display_name, (x.raised_at at time zone b.time_zone)::date::text as d, x.kind, x.state, x.resolution, count(*)::int as n,
            round(avg(extract(epoch from x.resolved_at - x.raised_at) / 60) filter (where x.resolved_at is not null))::text as avg_min, round(max(extract(epoch from x.resolved_at - x.raised_at) / 60))::text as max_min
       from exception_item x join branch b on b.branch_id = x.branch_ref left join post p on p.post_id = x.post_ref left join staff st on st.staff_id = x.staff_ref
      where x.branch_ref = any($1::uuid[]) and ($4::uuid is null or x.post_ref = $4) and (x.raised_at at time zone b.time_zone)::date between $2::date and $3::date
      group by b.name, p.name, st.employee_code, st.display_name, 5, x.kind, x.state, x.resolution order by 5, b.name, p.name, st.employee_code, x.kind, x.state`, [branches, from, to, post]);
  const outcome = (state: number, resolution: number | null) => state === EXS.resolved ? `resolved: ${RESOLUTION_WORD.get(resolution ?? 0) ?? ''}` : state === EXS.auto_cleared ? 'cleared by the system' : state === EXS.dismissed ? 'dismissed' : state === EXS.escalated ? 'open, escalated' : 'open';
  return { header: ['branch', 'post', 'employee_code', 'name', 'date', 'kind', 'outcome', 'count', 'avg_minutes_to_close', 'max_minutes_to_close', 'avg_minutes_out', 'max_minutes_out'],
    rows: r.rows.map((x) => { const exit = x.kind === EXCEPTION_KIND.geo_exit;
      return [x.branch, x.post ?? '', x.employee_code ?? '', x.display_name ?? '', x.d, KIND_WORD.get(x.kind) ?? String(x.kind), outcome(x.state, x.resolution), String(x.n),
        exit ? '' : x.avg_min ?? '', exit ? '' : x.max_min ?? '', exit ? x.avg_min ?? '' : '', exit ? x.max_min ?? '' : '']; }) };
}

/** Person-minutes below the required strength inside the shift window: each minute counts required minus the people on duty then (an interval less its breaks). */
async function shortMinutes(tx: Tx, l: LedgerDeps, post_id: Uuid, schedule_id: Uuid, d: string, w0: number, w1: number, required: number): Promise<number> {
  const end = Math.min(w1, l.now().getTime());   // the part of the shift still to come is not short yet
  if (end <= w0) return 0;
  const iv = (await tx.query<{ staff_ref: Uuid; start_at: Date; end_at: Date | null }>(
    'select staff_ref, start_at, end_at from work_interval where post_ref = $1 and schedule_ref = $2 and work_date = $3::date and state <> 2104', [post_id, schedule_id, d])).rows;
  const brk = (await tx.query<{ staff_ref: Uuid; direction: number; at: Date }>(
    `select staff_ref, direction, effective_at as at from attendance_event where staff_ref = any($1::uuid[]) and direction in (${DIRECTION.break_start}, ${DIRECTION.break_end}) and state in (${EV.pending_approval}, ${EV.accepted}) and effective_at between $2::timestamptz and $3::timestamptz order by effective_at`,
    [[...new Set(iv.map((x) => x.staff_ref))], new Date(w0 - 86_400_000).toISOString(), new Date(w1 + 86_400_000).toISOString()])).rows;
  const present: Array<{ from: number; to: number }> = [];
  for (const x of iv) {
    const a = new Date(x.start_at).getTime(), b = x.end_at ? new Date(x.end_at).getTime() : null;
    const breaks: Array<{ start: number; end: number | null }> = [];
    for (const e of brk) { if (e.staff_ref !== x.staff_ref) continue; const t = new Date(e.at).getTime(); if (t < a || (b !== null && t > b)) continue; if (e.direction === 3) breaks.push({ start: t, end: null }); else if (breaks.length && breaks[breaks.length - 1]!.end === null) breaks[breaks.length - 1]!.end = t; }
    present.push(...dutySegments(breaks, b, a));
  }
  let short = 0;
  for (let m = w0; m < end; m += 60_000) short += Math.max(0, required - present.filter((g) => g.from <= m && m < g.to).length);
  return short;
}
