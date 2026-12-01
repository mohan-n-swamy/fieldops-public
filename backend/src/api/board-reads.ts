// Batch and aggregate reads (loop 2): the coverage board, the late list, batch placement, the per-staff period aggregate, positions for a day, the supervisor's staff card,
// the correction queue, the whole-org workforce plan, the report kinds and schedules. SELECT only, run as fo_reader, scope filtered.
// shortcut: the board calls C08 getCoverage, getLate and getPresence once per shift on the request transaction (about ten reads a shift): one definition of
// on duty, short and late for E38, E41 and this board, at the price of a few hundred reads for a very large scope. Batch the loaders when one scope passes 100 shifts.
import { getCoverage, getLate, getPresence } from '../modules/coverage';
import { branchPeriod, dayledgerDeps } from '../modules/dayledger';
import { staffPlacement } from '../modules/identity';
import { markWord } from '../modules/reporting';
import { NEEDS_SLICE_3, S1_KINDS } from '../modules/reporting';
import { ASSIGNMENT_STATE, CORRECTION_STATE, DEMAND_STATE, REPORT_KIND } from '../shared/state-codes';
import type {
  BoardPerson, BoardShift, CorrectionQueueRow, CoverageBoard, DayPositions, LateBoard, LateRow, Page, PlacementBatch, PlanChangeRow, ReportKindRow,
  ReportScheduleRow, Scope, StaffCardView, StaffPeriod, Uuid, WorkforcePlan, WorkforcePlanRow,
} from '../shared/wire';
import { ApiError } from './http';
import { pageArgs, paged, reportScopeSql, scopeSql } from './page';
import type { Tx } from './ports';

const LIVE = [ASSIGNMENT_STATE.proposed, ASSIGNMENT_STATE.confirmed];
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : (v as string));
const isoN = (v: unknown) => (v == null ? null : iso(v));
export const ENGINEERING = { max_shifts: 400, max_staff_ids: 200, new_phone_days: 7, period_days: 62 } as const;

interface ShiftRow { post_ref: Uuid; post_name: string; branch_ref: Uuid; branch_name: string; schedule_ref: Uuid; schedule_name: string; work_date: string; planned_start: Date; planned_end: Date }
/** The shifts of today at the posts in scope (and one that began yesterday and is still running): a schedule that runs that weekday, with demand or a live assignment. */
async function shiftsOf(tx: Tx, scope: Scope, f: { branch_ref: Uuid | null; post_ref: Uuid | null }, as_of: string): Promise<ShiftRow[]> {
  const params: unknown[] = [as_of, f.branch_ref, f.post_ref, LIVE];
  const sc = scopeSql(scope, { branch: 'p.branch_ref', post: 'p.post_id' }, params);
  return (await tx.query<ShiftRow>(`select p.post_id as post_ref, p.name as post_name, p.branch_ref, b.name as branch_name, s.schedule_id as schedule_ref, s.name as schedule_name, g.day::text as work_date,
        (g.day + s.start_time) at time zone b.time_zone as planned_start,
        (g.day + s.end_time + case when s.crosses_midnight then interval '1 day' else interval '0' end) at time zone b.time_zone as planned_end
      from post p join branch b on b.branch_id = p.branch_ref
      cross join lateral (select (($1::timestamptz at time zone b.time_zone)::date - d) as day, d from generate_series(0, 1) d) g
      join schedule s on s.state = 6201 and extract(isodow from g.day)::int = any(s.days)
     where p.state = 6101 and ${sc} and ($2::uuid is null or p.branch_ref = $2) and ($3::uuid is null or p.post_id = $3)
       and (g.d = 0 or (s.crosses_midnight and (g.day + s.end_time + interval '1 day') at time zone b.time_zone > $1::timestamptz))
       and (exists (select 1 from demand x where x.post_ref = p.post_id and x.schedule_ref = s.schedule_id and x.state in (1902, 1903))
            or exists (select 1 from assignment a where a.post_ref = p.post_id and a.schedule_ref = s.schedule_id and a.state = any($4::int[]) and a.valid_from <= g.day and (a.valid_to is null or a.valid_to >= g.day)))
     order by b.name, p.name, planned_start, s.name limit ${ENGINEERING.max_shifts}`, params)).rows;
}
const peopleOf = async (tx: Tx, ids: Uuid[]): Promise<Record<Uuid, BoardPerson>> =>
  Object.fromEntries((await tx.query<BoardPerson>('select staff_id as staff_ref, display_name, employee_code, phone from staff where staff_id = any($1::uuid[])', [ids])).rows.map((r) => [r.staff_ref, r]));

export async function coverageBoard(tx: Tx, scope: Scope, f: { branch_ref: Uuid | null; post_ref: Uuid | null }, as_of: string): Promise<CoverageBoard> {
  const rows = await shiftsOf(tx, scope, f, as_of);
  const posts = [...new Set(rows.map((r) => r.post_ref))];
  const presence = posts.length ? await getPresence(tx, { post_refs: posts, as_of }) : [];
  const asg = rows.length ? (await tx.query<{ post_ref: Uuid; schedule_ref: Uuid; staff_ref: Uuid; assignment_ref: Uuid; work_date: string }>(
    `select a.post_ref, a.schedule_ref, a.staff_ref, a.assignment_id as assignment_ref, d.day::text as work_date from assignment a
       join (select distinct unnest($3::text[])::date as day) d on true
      where a.post_ref = any($1::uuid[]) and a.schedule_ref = any($2::uuid[]) and a.state = 1802 and a.valid_from <= d.day and (a.valid_to is null or a.valid_to >= d.day)`,
    [posts, [...new Set(rows.map((r) => r.schedule_ref))], rows.map((r) => r.work_date)])).rows : [];
  // E101 extras (loop 3): login and logout of the work date, the role name, and the stale-trail signal, in three reads for the whole board (SUP-03 stops reading per person)
  const staffIds = [...new Set(asg.map((a) => a.staff_ref))];
  const day = new Map<string, { login_at: string; logout_at: string | null }>();
  const roleName = new Map<Uuid, string>();
  const lost = new Set<Uuid>();
  if (staffIds.length) {
    for (const r of (await tx.query<{ staff_ref: Uuid; work_date: string; login_at: Date; logout_at: Date | null }>(
      `select staff_ref, work_date::text as work_date, min(start_at) as login_at, case when bool_or(state = 2101) then null else max(end_at) end as logout_at
         from work_interval where staff_ref = any($1::uuid[]) and work_date = any($2::date[]) and state <> 2104 group by staff_ref, work_date`, [staffIds, [...new Set(asg.map((a) => a.work_date))]])).rows)
      day.set(`${r.staff_ref}|${r.work_date}`, { login_at: iso(r.login_at), logout_at: isoN(r.logout_at) });
    for (const r of (await tx.query<{ staff_ref: Uuid; name: string }>(
      `select ra.staff_ref, r.name from role_assignment ra join role r on r.role_id = ra.role_ref where ra.staff_ref = any($1::uuid[]) and ra.state in (4401, 4402)`, [staffIds])).rows) roleName.set(r.staff_ref, r.name);
    // location lost: on duty (not on break), a trail is expected (retention window set, consent in force), no point for location_stale_after_min since the interval began or the last point
    const onDuty = presence.filter((p) => p.presence === 'on_duty');
    if (onDuty.length) for (const r of (await tx.query<{ staff_ref: Uuid }>(
      `select x.staff_ref from unnest($2::uuid[], $3::timestamptz[]) as x(staff_ref, since)
        where exists (select 1 from setting r where r.key = 'retention_location_trail_days' and r.branch_ref is null and r.effective_from <= $1::timestamptz and (r.effective_to is null or r.effective_to > $1::timestamptz))
          and exists (select 1 from consent_record c where c.staff_ref = x.staff_ref and c.purpose = 4 and c.state = 2302 and (c.expires_at is null or c.expires_at > $1::timestamptz))
          and $1::timestamptz - greatest(x.since, coalesce((select max(lp.effective_at) from location_point lp where lp.staff_ref = x.staff_ref and lp.effective_at >= x.since and lp.effective_at <= $1::timestamptz), x.since))
              > make_interval(mins => (select (s.value #>> '{}')::int from setting s where s.key = 'location_stale_after_min' and s.branch_ref is null and s.effective_from <= $1::timestamptz and (s.effective_to is null or s.effective_to > $1::timestamptz) order by s.effective_from desc limit 1))`,
      [as_of, onDuty.map((p) => p.staff_ref), onDuty.map((p) => p.start_at)])).rows) lost.add(r.staff_ref);
  }
  const shifts: BoardShift[] = [];
  const need = new Set<Uuid>();
  for (const r of rows) {
    const k = { post_ref: r.post_ref, schedule_ref: r.schedule_ref, work_date: r.work_date, as_of };
    const coverage = await getCoverage(tx, k), late = await getLate(tx, k);
    const start = iso(r.planned_start), end = iso(r.planned_end);
    const lateIds = new Set(late.late.map((x) => x.staff_ref)), yetIds = new Set(late.yet_to_login.map((x) => x.staff_ref));
    const livePresence = presence.filter((p) => p.post_ref === r.post_ref && p.schedule_ref === r.schedule_ref);
    const live = new Map(livePresence.map((p) => [p.staff_ref, p.presence]));
    const undecided = new Map(livePresence.filter((p) => p.undecided).map((p) => [p.staff_ref, p.start_at]));
    const staff = asg.filter((a) => a.post_ref === r.post_ref && a.schedule_ref === r.schedule_ref && a.work_date === r.work_date).map((a) => {
      need.add(a.staff_ref);
      const status = live.get(a.staff_ref) ?? (lateIds.has(a.staff_ref) ? 'late' : yetIds.has(a.staff_ref) ? 'yet_to_login' : 'done');
      const d = day.get(`${a.staff_ref}|${a.work_date}`);
      return { staff_ref: a.staff_ref, assignment_ref: a.assignment_ref, status, work_date: a.work_date, login_at: d?.login_at ?? undecided.get(a.staff_ref) ?? null, logout_at: d?.logout_at ?? null,
        role_name: roleName.get(a.staff_ref) ?? null, location_lost: lost.has(a.staff_ref), check_in_undecided: undecided.has(a.staff_ref) } as BoardShift['staff'][number];
    });
    shifts.push({ post_ref: r.post_ref, post_name: r.post_name, branch_ref: r.branch_ref, branch_name: r.branch_name, schedule_ref: r.schedule_ref, schedule_name: r.schedule_name, work_date: r.work_date,
      planned_start: start, planned_end: end, phase: Date.parse(as_of) < Date.parse(start) ? 'upcoming' : Date.parse(as_of) < Date.parse(end) ? 'running' : 'ended', coverage, late, staff });
  }
  return { as_of, shifts, people: await peopleOf(tx, [...need]) };
}

export async function lateBoard(tx: Tx, scope: Scope, f: { branch_ref: Uuid | null; post_ref: Uuid | null }, as_of: string): Promise<LateBoard> {
  const rows = (await shiftsOf(tx, scope, f, as_of)).filter((r) => Date.parse(as_of) >= new Date(r.planned_start).getTime() && Date.parse(as_of) < new Date(r.planned_end).getTime());   // a shift that has not begun, or has ended, has no late list
  const items: LateRow[] = [];
  let setting_missing = false;
  const meta = new Map<Uuid, ShiftRow>();
  for (const r of rows) {
    const late = await getLate(tx, { post_ref: r.post_ref, schedule_ref: r.schedule_ref, work_date: r.work_date, as_of });
    if (late.status !== 'ok') { setting_missing = true; continue; }
    for (const [kind, list] of [['late', late.late], ['yet_to_login', late.yet_to_login]] as const)
      for (const e of list) { meta.set(e.assignment_ref, r); items.push({ kind, assignment_ref: e.assignment_ref, staff_ref: e.staff_ref, display_name: '', employee_code: '', phone: null, late_minutes: e.late_minutes, planned_start: e.planned_start,
        post_ref: r.post_ref, post_name: r.post_name, branch_ref: r.branch_ref, schedule_ref: r.schedule_ref, schedule_name: r.schedule_name, work_date: r.work_date }); }
  }
  const people = await peopleOf(tx, items.map((i) => i.staff_ref));
  for (const i of items) { const p = people[i.staff_ref]; if (p) { i.display_name = p.display_name; i.employee_code = p.employee_code; i.phone = p.phone; } }
  items.sort((a, b) => (a.kind === b.kind ? b.late_minutes - a.late_minutes : a.kind === 'late' ? -1 : 1));
  return { as_of, items, setting_missing };
}

/** Placement for up to 200 staff in one call (ADM-03 page). Each is C03 staffPlacement; out of scope staff are left out. */
export async function placements(tx: Tx, scope: Scope, ids: Uuid[], at: string): Promise<PlacementBatch> {
  const ok = scope.all ? ids : (await tx.query<{ staff_id: Uuid }>(`select s.staff_id from staff s where s.staff_id = any($1::uuid[]) and (s.home_branch_ref = any($2::uuid[]) or exists (
      select 1 from assignment x join post p on p.post_id = x.post_ref where x.staff_ref = s.staff_id and x.state = any($4::int[]) and (p.branch_ref = any($2::uuid[]) or p.post_id = any($3::uuid[]))))`,
    [ids, scope.branch_refs, scope.post_refs, LIVE])).rows.map((r) => r.staff_id);
  const items = [];
  for (const id of ok) { const p = await staffPlacement(tx, id, at); if (p) items.push(p); }
  return { items };
}

/** Per-staff totals of the day marks of one branch over [from, to]: the one read the attendance, shift and absence screens aggregate from (C07 branchPeriod). */
export async function staffPeriod(tx: Tx, branch_ref: Uuid, from: string, to: string): Promise<StaffPeriod> {
  const p = await branchPeriod(tx, dayledgerDeps, { branch_ref, from, to });
  const names = new Map((await tx.query<{ staff_id: Uuid; employee_code: string; display_name: string }>('select staff_id, employee_code, display_name from staff where staff_id = any($1::uuid[])', [[...new Set(p.lines.map((l) => l.staff_ref))]])).rows.map((r) => [r.staff_id, r]));
  const refs = [...names.keys()];
  const roles = new Map((await tx.query<{ staff_ref: Uuid; name: string }>(`select ra.staff_ref, r.name from role_assignment ra join role r on r.role_id = ra.role_ref where ra.staff_ref = any($1::uuid[]) and ra.state in (4401, 4402)`, [refs])).rows.map((x) => [x.staff_ref, x.name]));
  const waiting = new Set((await tx.query<{ staff_ref: Uuid }>(`select distinct staff_ref from correction where staff_ref = any($1::uuid[]) and state = 2201 and (proposed_value ->> 'effective_at')::timestamptz >= $2::date - 1 and (proposed_value ->> 'effective_at')::timestamptz < $3::date + 2`, [refs, from, to])).rows.map((x) => x.staff_ref));
  const by = new Map<Uuid, StaffPeriod['rows'][number]>();
  for (const l of p.lines) {
    const n = names.get(l.staff_ref)!;
    const r = by.get(l.staff_ref) ?? { staff_ref: l.staff_ref, employee_code: n.employee_code, display_name: n.display_name, marks: {}, worked_minutes: 0, role_name: roles.get(l.staff_ref) ?? null, needs_correction: waiting.has(l.staff_ref), days: [] };
    const w = markWord(l.mark);
    r.marks[w] = (r.marks[w] ?? 0) + 1; r.worked_minutes += l.worked_minutes; r.days.push({ work_date: l.work_date, mark: w, worked_minutes: l.worked_minutes });
    by.set(l.staff_ref, r);
  }
  const rows = [...by.values()].sort((a, b) => a.employee_code.localeCompare(b.employee_code));
  for (const r of rows) r.days.sort((a, b) => (a.work_date < b.work_date ? -1 : 1));
  const closed = p.days.filter((d) => d.closed).length;
  return { branch_ref, from, to, closed_days: closed, open_days: p.days.length - closed, rows };
}

/** SUP-03 evidence: every punch of one person on one local day with its position, in time order. */
export async function dayPositions(tx: Tx, scope: Scope, staff_ref: Uuid, work_date: string): Promise<DayPositions | null> {
  const params: unknown[] = [staff_ref, work_date];
  const sc = scopeSql(scope, { branch: 'e.branch_ref', post: 'e.post_ref' }, params);
  const known = (await tx.query('select 1 from staff where staff_id = $1', [staff_ref])).rows.length > 0;
  if (!known) return null;
  const rows = (await tx.query(`select e.event_id, e.effective_at as at, e.direction, e.post_ref, p.name as post_name, e.lat_e6, e.lng_e6, e.accuracy_m, e.geo_inside as inside, e.state
      from attendance_event e join post p on p.post_id = e.post_ref join branch b on b.branch_id = e.branch_ref
     where e.staff_ref = $1 and (e.effective_at at time zone b.time_zone)::date = $2::date and e.state in (2003, 2004) and ${sc} order by e.effective_at, e.event_id`, params)).rows;
  if (!scope.all && rows.length === 0 && !(await tx.query(`select 1 from assignment a join post p on p.post_id = a.post_ref where a.staff_ref = $1 and (p.branch_ref = any($2::uuid[]) or p.post_id = any($3::uuid[]))`, [staff_ref, scope.branch_refs, scope.post_refs])).rows.length) return null;
  return { staff_ref, work_date, points: rows.map((r) => ({ ...r, at: iso(r.at) })) };
}

/** A supervisor in scope reads this instead of StaffDetail: phone, state, placement, device facts and the face image, nothing else. */
export async function staffCard(tx: Tx, scope: Scope, staff_ref: Uuid, now: string, sign?: (m: Uuid) => Promise<string | null>): Promise<StaffCardView | null> {
  const s = (await tx.query(`select s.staff_id as staff_ref, s.display_name, s.employee_code, s.phone, s.state, s.is_supervisor, s.home_branch_ref, r.role_key
      from staff s left join role_assignment ra on ra.staff_ref = s.staff_id and ra.state in (4401, 4402) left join role r on r.role_id = ra.role_ref where s.staff_id = $1`, [staff_ref])).rows[0];
  if (!s) return null;
  if (!scope.all) {
    const ok = scope.branch_refs.includes(s.home_branch_ref) || (await tx.query(`select 1 from assignment x join post p on p.post_id = x.post_ref where x.staff_ref = $1 and x.state = any($4::int[]) and (p.branch_ref = any($2::uuid[]) or p.post_id = any($3::uuid[]))`,
      [staff_ref, scope.branch_refs, scope.post_refs, LIVE])).rows.length > 0;
    if (!ok) return null;
  }
  const dev = (await tx.query(`select platform, model, last_seen_at, created_at, (select count(*)::int from device d2 where d2.staff_ref = d.staff_ref and d2.device_id <> d.device_id and d2.created_at < d.created_at) as earlier
      from device d where d.staff_ref = $1 and d.state in (4101, 4102, 4103) order by d.created_at desc limit 1`, [staff_ref])).rows[0];
  const face = (await tx.query(`select state, selfie_media_ref from face_template where staff_ref = $1 and state in (2601, 2602, 2603) order by enrolled_at desc limit 1`, [staff_ref])).rows[0];
  return { staff_ref, display_name: s.display_name, employee_code: s.employee_code, phone: s.phone, state: s.state, role_key: s.role_key ?? null, is_supervisor: s.is_supervisor, placement: await staffPlacement(tx, staff_ref, now),
    device: dev ? { last_seen_at: isoN(dev.last_seen_at), platform: dev.platform, model: dev.model, bound_at: iso(dev.created_at), new_phone: dev.earlier > 0 && Date.parse(now) - new Date(dev.created_at).getTime() < ENGINEERING.new_phone_days * 86_400_000 } : null,
    face: { enrolled: !!face, state: face?.state ?? null, image_url: face && sign ? await sign(face.selfie_media_ref) : null } };
}

/** Staff corrections waiting for a decision (E19 works from correction_id). */
export async function correctionQueue(tx: Tx, scope: Scope, q: URLSearchParams): Promise<Page<CorrectionQueueRow>> {
  const st = q.get('state') === null ? CORRECTION_STATE.requested : Number(q.get('state'));
  if (!Object.values(CORRECTION_STATE).includes(st as never)) throw new ApiError(422, 'validation_failed', 'state must be a CORRECTION_STATE code', { field: 'state' });
  const params: unknown[] = [st];
  const where = ['c.state = $1', scopeSql(scope, { branch: 'c.branch_ref', post: 'c.post_ref' }, params)];
  for (const [k, col] of [['branch_ref', 'c.branch_ref'], ['post_ref', 'c.post_ref'], ['staff_ref', 'c.staff_ref']] as const) {
    const v = q.get(k); if (v) { if (!/^[0-9a-f-]{36}$/i.test(v)) throw new ApiError(422, 'validation_failed', `${k} must be a uuid`, { field: k }); params.push(v); where.push(`${col} = $${params.length}`); }
  }
  return paged<CorrectionQueueRow>(tx, { select: `c.correction_id, c.staff_ref, st.display_name as staff_name, st.employee_code, c.kind, c.target_event_ref, c.proposed_value, c.reason_text, c.request_reason, c.requested_at,
      c.branch_ref, c.post_ref, p.name as post_name, c.work_date::text as work_date, c.inside_closed_day, c.state`,
    from: 'correction c join staff st on st.staff_id = c.staff_ref join post p on p.post_id = c.post_ref', where, params, key: 'c.requested_at', keyType: 'timestamptz', id: 'c.correction_id' }, pageArgs(q));
}

// ---- ADM-07: the whole plan in one read ----
export async function workforcePlan(tx: Tx, scope: Scope, branch_ref: Uuid | null, today: string): Promise<WorkforcePlan> {
  const params: unknown[] = [branch_ref, LIVE];
  const sc = scopeSql(scope, { branch: 'p.branch_ref', post: 'p.post_id' }, params);
  const rows = (await tx.query(`
    with combos as (
      select d.post_ref, d.schedule_ref, d.role_ref from demand d where d.state in (1902, 1901)
      union select a.post_ref, a.schedule_ref, a.role_ref from assignment a where a.state = any($2::int[]) and (a.valid_to is null or a.valid_to >= current_date - 1))
    select p.post_id as post_ref, p.name as post_name, p.branch_ref, b.name as branch_name, s.schedule_id as schedule_ref, s.name as schedule_name, r.role_id as role_ref, r.name as role_name,
           act.demand_id, dr.demand_id as draft_demand_id, act.weekday_required as active_wk, act.required as active_required, dr.weekday_required as draft_wk, dr.required as draft_required, coalesce(dr.sanctioned, act.sanctioned) as sanctioned
      from combos c join post p on p.post_id = c.post_ref join branch b on b.branch_id = p.branch_ref join schedule s on s.schedule_id = c.schedule_ref join role r on r.role_id = c.role_ref
      left join demand act on act.post_ref = c.post_ref and act.schedule_ref = c.schedule_ref and act.role_ref = c.role_ref and act.state = 1902
      left join demand dr on dr.post_ref = c.post_ref and dr.schedule_ref = c.schedule_ref and dr.role_ref = c.role_ref and dr.state = 1901
     where p.state = 6101 and s.state in (6201, 6202) and ($1::uuid is null or p.branch_ref = $1) and ${sc}
     order by b.name, p.name, s.name, r.name`, params)).rows;
  const flat = (wk: Array<number | null> | null, req: number | null): Array<number | null> | null => (wk ? wk : req === null ? null : [1, 2, 3, 4, 5, 6, 7].map(() => req));
  const out: WorkforcePlanRow[] = rows.map((r) => {
    const shown = r.draft_demand_id ? flat(r.draft_wk, r.draft_required) : flat(r.active_wk, r.active_required);
    return { post_ref: r.post_ref, post_name: r.post_name, branch_ref: r.branch_ref, branch_name: r.branch_name, schedule_ref: r.schedule_ref, schedule_name: r.schedule_name, role_ref: r.role_ref, role_name: r.role_name,
      state: r.draft_demand_id ? DEMAND_STATE.draft : r.demand_id ? DEMAND_STATE.active : null, demand_id: r.demand_id, draft_demand_id: r.draft_demand_id, weekday_required: shown,
      weekly_total: shown ? shown.reduce<number>((n, x) => n + (x ?? 0), 0) : null, sanctioned: r.sanctioned };
  });
  const dow = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;   // Monday = 0
  const byBranch = new Map<Uuid, WorkforcePlan['branches'][number]>();
  for (const r of out) {
    const b = byBranch.get(r.branch_ref) ?? { branch_ref: r.branch_ref, branch_name: r.branch_name, posts: 0, rows: 0, today_required: 0, sanctioned: null, weekly_total: 0 };
    b.rows++; b.today_required += r.weekday_required?.[dow] ?? 0; b.weekly_total += r.weekly_total ?? 0;
    if (r.sanctioned !== null) b.sanctioned = (b.sanctioned ?? 0) + r.sanctioned;
    byBranch.set(r.branch_ref, b);
  }
  for (const b of byBranch.values()) b.posts = new Set(out.filter((r) => r.branch_ref === b.branch_ref).map((r) => r.post_ref)).size;
  return { rows: out, branches: [...byBranch.values()], changes: await planChanges(tx, scope, branch_ref, today, null) };
}
export async function planChanges(tx: Tx, scope: Scope, branch_ref: Uuid | null, from: string, to: string | null, withWithdrawn = false): Promise<PlanChangeRow[]> {
  const params: unknown[] = [branch_ref, from, to, withWithdrawn ? [7701, 7702] : [7701]];
  const sc = scopeSql(scope, { branch: 'p.branch_ref', post: 'p.post_id' }, params);
  return (await tx.query(`select c.plan_change_id, c.post_ref, p.name as post_name, p.branch_ref, b.name as branch_name, c.schedule_ref, s.name as schedule_name, c.work_date::text as work_date, c.change_kind,
      to_char(c.end_time, 'HH24:MI') as end_time, c.reason_text, c.created_by, c.created_at, c.state
      from plan_change c join post p on p.post_id = c.post_ref join branch b on b.branch_id = p.branch_ref join schedule s on s.schedule_id = c.schedule_ref
     where c.state = any($4::int[]) and ($1::uuid is null or p.branch_ref = $1) and c.work_date >= $2::date and ($3::date is null or c.work_date <= $3::date) and ${sc} order by c.work_date, b.name, p.name`, params)).rows
    .map((r) => ({ ...r, created_at: iso(r.created_at) }));
}

// ---- REP-01 ----
const KIND_META: Array<[number, string, ReportKindRow['group'], string, string[]]> = [
  [REPORT_KIND.attendance_detail, 'Attendance', 'att', 'Check-in, check-out, hours, late and early, breaks, held and corrected punches per staff member per day', ['csv']],
  [REPORT_KIND.attendance_grid, 'Weekly P/A/L/OT grid', 'att', 'One row per staff member, one cell per day: present, absent, leave or overtime', ['csv']],
  [REPORT_KIND.daily_absent, 'Daily absent', 'att', 'Assigned staff with no check-in on the day', ['csv']],
  [REPORT_KIND.missing_on_duty, 'Missing on duty', 'att', 'Staff absent 2 or more days in a row', ['csv']],
  [REPORT_KIND.absentee, 'Absentee', 'att', 'Absence count per staff member over the period', ['csv']],
  [REPORT_KIND.mo_overdue, 'Movement order overdue', 'ops', 'Staff issued a movement order but not yet deployed', ['csv']],
  [REPORT_KIND.ot, 'Overtime', 'ot', 'Shifts past the overtime threshold, approved or pending', ['csv']],
  [REPORT_KIND.shift, 'Shift report', 'ot', 'Assigned against logged in, per post and shift', ['csv']],
  [REPORT_KIND.understaffed, 'Understaffed list', 'ops', 'Posts short of required strength, with the gap', ['csv']],
  [REPORT_KIND.shortage, 'Shortage', 'ops', 'Required against present per post, summed over the period', ['csv']],
  [REPORT_KIND.visit, 'Visit', 'ops', 'Visits logged per staff member and location', ['csv']],
  [REPORT_KIND.attendance_export, 'Payroll export', 'pay', 'P/A/L/OT and payable hours for a closed period', ['csv']],
  [REPORT_KIND.late, 'Late arrivals', 'att', 'Check-ins after the late threshold, per staff member and day', ['csv']],
  [REPORT_KIND.movement_summary, 'Movement and trail', 'ops', 'Per staff member and day: points, time inside, outside and with no location, distance; one row for each exit from the post area', ['csv']],
  [REPORT_KIND.exceptions_summary, 'Exceptions summary', 'ops', 'Exceptions by day, kind, post and person, with how each ended and how long it took to close (for an exit from the post area: how long the person was out, in its own columns)', ['csv']],
  [REPORT_KIND.coverage_by_post, 'Coverage by post', 'ops', 'Per post, shift and day: required, present, short by, and the minutes below strength', ['csv']],
];
/** The report centre catalogue: every kind the screen lists, whether this slice can run it, and when it last ran. PDF is not built: formats lists csv only. */
export async function reportKinds(tx: Tx, scope: Scope): Promise<ReportKindRow[]> {
  const params: unknown[] = [];
  const last = new Map((await tx.query<{ report_kind: number; at: Date; state: number }>(`select distinct on (report_kind) report_kind, requested_at as at, state from report_run r
      where ${scope.all ? 'true' : `(${reportScopeSql(scope, 'r', params)})`} order by report_kind, requested_at desc`, params)).rows.map((r) => [r.report_kind, r]));
  return KIND_META.map(([kind, name, group, what, formats]) => ({ report_kind: kind, name, group, what, formats,
    available: S1_KINDS.includes(kind) || kind === REPORT_KIND.attendance_export,
    refusal: NEEDS_SLICE_3.includes(kind) ? 'needs_slice_3' : null, last_run_at: isoN(last.get(kind)?.at), last_run_state: last.get(kind)?.state ?? null }));
}
export async function reportSchedules(tx: Tx, scope: Scope, q: URLSearchParams): Promise<Page<ReportScheduleRow>> {
  const params: unknown[] = [];
  const where = [scope.all ? 'true' : `(${reportScopeSql(scope, 's', params)})`];
  if (q.get('all') !== 'true') where.push('s.state <> 5403');
  return paged<ReportScheduleRow>(tx, { select: `s.report_schedule_id, s.report_kind, s.scope_kind, s.scope_ref, coalesce(b.name, p.name) as scope_name, s.rhythm, s.weekday, to_char(s.at_time, 'HH24:MI') as at_time, s.next_run_at,
      s.last_run_ref, (select generated_at from report_run where run_id = s.last_run_ref) as last_run_at, s.owner_staff_ref, s.supersedes_ref, s.state`,
    from: 'report_schedule s left join branch b on s.scope_kind = 2 and b.branch_id = s.scope_ref left join post p on s.scope_kind = 3 and p.post_id = s.scope_ref', where, params, key: 's.created_at', keyType: 'timestamptz', id: 's.report_schedule_id', desc: true }, pageArgs(q));
}
