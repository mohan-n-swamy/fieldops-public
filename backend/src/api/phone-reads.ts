// Phone reads (loop 2): what E05 adds, the posts a worker may pick, the worker's own week, own corrections, and the enroller's own case detail. SELECT only, run as fo_reader.
import { dayledgerDeps, dayMarksFor } from '../modules/dayledger';
import { identityPort } from '../modules/identity';
import { markWord } from '../modules/reporting';
import { ASSIGNMENT_STATE } from '../shared/state-codes';
import type { MeWeek, MobilePostRow, MePosts, MyEnrolmentDetail, OwnCorrectionRow, Page, Scope, Session, TodayDay, Uuid } from '../shared/wire';
import { pageArgs, paged } from './page';
import type { Tx } from './ports';

const LIVE = [ASSIGNMENT_STATE.proposed, ASSIGNMENT_STATE.confirmed];
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : (v as string));
const isoN = (v: unknown) => (v == null ? null : iso(v));

/** E05 `day`: breaks and time on shift for the worker's local date. Time on shift is clock time in the live intervals, less break time. */
export async function todayDay(tx: Tx, staff_ref: Uuid, at: string): Promise<TodayDay> {
  const d = (await tx.query<{ d: string | null }>(`select (($2::timestamptz at time zone coalesce(b.time_zone, o.default_time_zone))::date)::text as d from staff s cross join org o left join branch b on b.branch_id = s.home_branch_ref where s.staff_id = $1`, [staff_ref, at])).rows[0]?.d ?? null;
  if (!d) return { work_date: null, breaks_taken: 0, break_minutes: 0, minutes_on_shift: 0, on_shift_since: null };
  const iv = (await tx.query<{ start_at: Date; end_at: Date | null; state: number }>(`select start_at, end_at, state from work_interval where staff_ref = $1 and work_date = $2::date and state in (2101, 2102) order by start_at`, [staff_ref, d])).rows;
  if (iv.length === 0) return { work_date: d, breaks_taken: 0, break_minutes: 0, minutes_on_shift: 0, on_shift_since: null };
  const first = iv[0]!.start_at;
  const ev = (await tx.query<{ direction: number; at: Date }>(`select direction, effective_at as at from attendance_event where staff_ref = $1 and direction in (3, 4) and state in (2002, 2003, 2004) and effective_at >= $2 and effective_at <= $3::timestamptz order by effective_at, received_at`, [staff_ref, first, at])).rows;
  const now = Date.parse(at);
  let taken = 0, breakMs = 0, openAt: number | null = null;
  for (const e of ev) {
    if (e.direction === 3 && openAt === null) { taken++; openAt = e.at.getTime(); }
    else if (e.direction === 4 && openAt !== null) { breakMs += e.at.getTime() - openAt; openAt = null; }
  }
  if (openAt !== null) breakMs += now - openAt;
  const clockMs = iv.reduce((n, x) => n + ((x.end_at ? x.end_at.getTime() : now) - x.start_at.getTime()), 0);
  const open = iv.find((x) => x.state === 2101);
  return { work_date: d, breaks_taken: taken, break_minutes: Math.floor(breakMs / 60_000), minutes_on_shift: Math.max(0, Math.floor((clockMs - breakMs) / 60_000)), on_shift_since: open ? iso(open.start_at) : null };
}

/** Posts the caller may pick. A mobile-role worker: every active post of the branches they belong to. A site-bound worker: their assigned posts. Supervisor and up: the posts in scope. */
export async function mePosts(tx: Tx, s: Session, scope: Scope, at: string): Promise<MePosts> {
  const cols = `p.post_id as post_ref, p.name as post_name, p.branch_ref, b.name as branch_name, p.lat_e6, p.lng_e6, p.geo_radius_m,
    coalesce((select array_agg(distinct a.schedule_ref) from assignment a where a.post_ref = p.post_id and a.state = any($1::int[]) and (a.valid_to is null or a.valid_to >= current_date - 1)), '{}') as schedule_refs`;
  let rows;
  if (s.role === 'field_worker') {
    const role = await identityPort.staffRole(tx, s.staff_ref, at);
    rows = role?.role_type === 2
      ? (await tx.query(`select ${cols} from post p join branch b on b.branch_id = p.branch_ref where p.state = 6101 and b.state = 6001 and p.branch_ref in (
           select home_branch_ref from staff where staff_id = $2 and home_branch_ref is not null
           union select p2.branch_ref from assignment a2 join post p2 on p2.post_id = a2.post_ref where a2.staff_ref = $2 and a2.state = any($1::int[])) order by b.name, p.name`, [LIVE, s.staff_ref])).rows
      : (await tx.query(`select ${cols} from post p join branch b on b.branch_id = p.branch_ref where p.state = 6101 and p.post_id in (select a.post_ref from assignment a where a.staff_ref = $2 and a.state = any($1::int[])) order by b.name, p.name`, [LIVE, s.staff_ref])).rows;
  } else {
    rows = (await tx.query(`select ${cols} from post p join branch b on b.branch_id = p.branch_ref where p.state = 6101 and ($2::boolean or p.branch_ref = any($3::uuid[]) or p.post_id = any($4::uuid[])) order by b.name, p.name limit 400`,
      [LIVE, scope.all, scope.all ? [] : scope.branch_refs, scope.all ? [] : scope.post_refs])).rows;
  }
  const posts: MobilePostRow[] = rows.map((r) => ({ post_ref: r.post_ref, post_name: r.post_name, branch_ref: r.branch_ref, branch_name: r.branch_name, fence: { lat_e6: r.lat_e6, lng_e6: r.lng_e6, radius_m: r.geo_radius_m }, schedule_refs: r.schedule_refs }));
  const ids = [...new Set(posts.flatMap((p) => p.schedule_refs))];
  const schedules = ids.length ? (await tx.query(`select schedule_id as schedule_ref, name, to_char(start_time, 'HH24:MI') as start_time, to_char(end_time, 'HH24:MI') as end_time, days from schedule where schedule_id = any($1::uuid[]) and state in (6201, 6202) order by start_time, name`, [ids])).rows : [];
  return { posts, schedules };
}

/** FA-03: the worker's own week in one call: the day mark (C07 dayMarksFor, home branch), hours and first and last punch of each day, and whether the day is closed. */
export async function meWeek(tx: Tx, staff_ref: Uuid, from: string, to: string): Promise<MeWeek> {
  const b = (await tx.query<{ branch_ref: Uuid | null }>(`select coalesce(s.home_branch_ref, (select p.branch_ref from assignment a join post p on p.post_id = a.post_ref where a.staff_ref = s.staff_id and a.state = any($2::int[]) order by a.valid_from desc limit 1)) as branch_ref from staff s where s.staff_id = $1`, [staff_ref, LIVE])).rows[0]?.branch_ref ?? null;
  const marks = b ? await dayMarksFor(tx, dayledgerDeps, { staff_ref, branch_ref: b, from, to }) : [];
  const hours = (await tx.query(`select work_date::text as work_date, min(start_at) as first_in, max(end_at) as last_out, coalesce(sum(worked_minutes), 0)::int as minutes, max(late_minutes) as late
      from work_interval where staff_ref = $1 and work_date between $2::date and $3::date and state <> 2104 group by work_date`, [staff_ref, from, to])).rows;
  const closed = b ? new Set((await tx.query<{ d: string }>(`select work_date::text as d from day_close where branch_ref = $1 and work_date between $2::date and $3::date and state = 4303`, [b, from, to])).rows.map((r) => r.d)) : new Set<string>();
  const days: MeWeek['days'] = [];
  for (let d = from; d <= to; d = new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)) {
    const m = marks.find((x) => x.work_date === d), h = hours.find((x) => x.work_date === d);
    days.push({ work_date: d, mark: m ? markWord(m.mark) : null, worked_minutes: h?.minutes ?? 0, first_in: isoN(h?.first_in), last_out: isoN(h?.last_out), late_minutes: h?.late ?? null, closed: closed.has(d) });
  }
  return { from, to, days, total_minutes: days.reduce((n, x) => n + x.worked_minutes, 0) };
}

export async function ownCorrections(tx: Tx, staff_ref: Uuid, q: URLSearchParams): Promise<Page<OwnCorrectionRow>> {
  const params: unknown[] = [staff_ref];
  const where = ['c.staff_ref = $1'];
  const st = q.get('state'); if (st && /^\d{4}$/.test(st)) { params.push(Number(st)); where.push(`c.state = $${params.length}`); }
  return paged<OwnCorrectionRow>(tx, { select: `c.correction_id, c.kind, c.target_event_ref, c.proposed_value, c.reason_text, c.request_reason, c.requested_at, c.state, c.decided_at, c.decision_note, c.work_date::text as work_date, p.name as post_name`,
    from: 'correction c join post p on p.post_id = c.post_ref', where, params, key: 'c.requested_at', keyType: 'timestamptz', id: 'c.correction_id', desc: true }, pageArgs(q));
}

/** ADM-01 on the phone: the enroller reads the case they opened (documents taken, consent, face), so they can finish it. Only their own cases. */
export async function myEnrolmentDetail(tx: Tx, actor: Uuid, case_id: Uuid): Promise<MyEnrolmentDetail | null> {
  const c = (await tx.query(`select c.case_id, c.staff_ref, s.employee_code, s.display_name, c.state, c.review_note, c.submitted_at from onboarding_case c join staff s on s.staff_id = c.staff_ref where c.case_id = $1 and c.enrolled_by = $2`, [case_id, actor])).rows[0];
  if (!c) return null;
  const documents = (await tx.query(`select document_id, kind, state, captured_at from document where owner_kind = 1 and owner_ref = $1 order by kind, captured_at`, [c.staff_ref])).rows.map((d) => ({ ...d, captured_at: iso(d.captured_at) }));
  const consent = (await tx.query(`select state, decision from consent_record where staff_ref = $1 and purpose = 1 order by seq desc limit 1`, [c.staff_ref])).rows[0] ?? null;
  const face = (await tx.query(`select 1 from face_template where staff_ref = $1 and state in (2601, 2602, 2603) limit 1`, [c.staff_ref])).rows.length > 0;
  const ident = (await tx.query(`select 1 from kyc_identifier where staff_ref = $1 and state = 7801 limit 1`, [c.staff_ref])).rows.length > 0;   // no number leaves here: a reopened ADM-01 case only needs to know they are saved
  return { ...c, submitted_at: isoN(c.submitted_at), documents, consent_identity: consent, face_enrolled: face, identifier_recorded: ident };
}
