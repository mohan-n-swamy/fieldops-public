// Read-only SQL over the C01 tables. This module writes nothing and creates nothing. Connect as fo_commandcenter.
// $1 is always as_of (timestamptz), $2 the post ids in scope. "Today" is the branch-local date of as_of (E4: instants are UTC, days are local).
import { getCoverage, getPresence } from '../coverage'; // C08 public index: the one presence and coverage rule (rule 9 item 6)
import { eventWord } from '../platform/eventkinds';     // C02: the one list of event_log kinds and their words (K07)
import type { ActivityRow, Caller, DayInterval, PostRow, Pool, PresenceRow, Queryable, RosterRow, ScopeLabel, ScopeQuery, Shortage, Snapshot, Uuid } from './types';

/** All reads of one request see one state of the database. */
export async function withSnapshot<T>(pool: Pool, fn: (db: Queryable) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('begin isolation level repeatable read read only');
    const out = await fn(c);
    await c.query('commit');
    return out;
  } catch (e) {
    try { await c.query('rollback'); } catch { /* the connection is already gone */ }
    throw e;
  } finally { c.release(); }
}

// Shift instances: (assignment or demand) x schedule x local date. The day before counts while an overnight shift is still running.
const INSTANCE_TIMES = `
  (dd.day + s.start_time) at time zone b.time_zone as planned_start,
  (dd.day + s.end_time + case when s.crosses_midnight then interval '1 day' else interval '0' end) at time zone b.time_zone as planned_end`;
const DAYS = `cross join lateral (values (($1::timestamptz at time zone b.time_zone)::date), ((($1::timestamptz at time zone b.time_zone)::date) - 1)) dd(day)`;
const DAY_OK = `extract(isodow from dd.day)::int = any(s.days)`;

/** Resolve the filter to posts. Unknown ref, or a post outside the caller's scope: scope_not_found (404, lld 8). */
export async function findPosts(db: Queryable, caller: Caller, q: ScopeQuery): Promise<{ ok: true; posts: PostRow[]; scope: ScopeLabel } | { ok: false; code: 'scope_not_found' }> {
  const known = await db.query<{ ok: boolean }>(
    `select (($1::uuid is null or exists (select 1 from region where region_id = $1))
         and ($2::uuid is null or exists (select 1 from branch where branch_id = $2))
         and ($3::uuid is null or exists (select 1 from post where post_id = $3))) as ok`,
    [q.region_ref ?? null, q.branch_ref ?? null, q.post_ref ?? null]);
  if (!known.rows[0].ok) return { ok: false, code: 'scope_not_found' };
  if (q.post_ref && caller.post_scope !== 'all' && !caller.post_scope.includes(q.post_ref)) return { ok: false, code: 'scope_not_found' };
  const r = await db.query<PostRow>(
    `select p.post_id, p.branch_ref, b.time_zone
       from post p join branch b on b.branch_id = p.branch_ref
      where p.state = 6101 and b.state = 6001
        and ($1::uuid is null or b.region_ref = $1) and ($2::uuid is null or p.branch_ref = $2) and ($3::uuid is null or p.post_id = $3)
        and ($4::uuid[] is null or p.post_id = any($4))
      order by p.post_id`,
    [q.region_ref ?? null, q.branch_ref ?? null, q.post_ref ?? null, caller.post_scope === 'all' ? null : caller.post_scope]);
  if (q.post_ref && r.rows.length === 0) return { ok: false, code: 'scope_not_found' };
  return { ok: true, posts: r.rows, scope: { region_ref: q.region_ref ?? null, branch_ref: q.branch_ref ?? null, post_ref: q.post_ref ?? null, post_count: r.rows.length, limited_by_caller: caller.post_scope !== 'all' } };
}

export async function loadSnapshot(db: Queryable, posts: PostRow[], as_of: string): Promise<Snapshot> {
  if (posts.length === 0) return { as_of, total: 0, presence: [], roster: [], shortage: null, ot_staff: 0 };
  const ids = posts.map(p => p.post_id);
  const a = [as_of, ids];

  const assigned = await db.query<{ staff_ref: Uuid }>(
    `select distinct a.staff_ref from assignment a
       join staff st on st.staff_id = a.staff_ref and st.state = 1104
       join post p on p.post_id = a.post_ref join branch b on b.branch_id = p.branch_ref
      where a.post_ref = any($2) and a.state in (1802, 1803)
        and a.valid_from <= ($1::timestamptz at time zone b.time_zone)::date
        and (a.valid_to is null or a.valid_to >= ($1::timestamptz at time zone b.time_zone)::date)`, a);

  // On duty and on break are C08's (rule 9 item 6), cut by work date there. This adds only the latest accepted punch since the
  // interval started, for the fence result and the map.
  const live = await getPresence(db, { post_refs: ids, as_of });
  // last_seen_at: newest heartbeat of any of the staff's devices (C02 sync, rule 12 item 41). offline_after_s: the row in force at as_of
  // for the post's branch, branch row first; the dates pick the row, never state (rule 11 item 9).
  const last = await db.query<Omit<PresenceRow, 'post_ref' | 'schedule_ref' | 'on_break' | 'undecided'>>(
    `select x.staff_ref, le.event_id as last_event_ref, le.effective_at as last_at, le.geo_inside, le.role_type, le.lat_e6, le.lng_e6, le.accuracy_m,
            (select max(d.last_seen_at) from device d where d.staff_ref = x.staff_ref) as last_seen_at, oa.secs as offline_after_s,
            tp.trail_at, tp.trail_lat_e6, tp.trail_lng_e6, tp.trail_accuracy_m, tp.trail_inside, st2.mins as stale_after_min,
            (ret.days is not null and exists (select 1 from consent_record c where c.staff_ref = x.staff_ref and c.purpose = 4 and c.state = 2302 and (c.expires_at is null or c.expires_at > $1::timestamptz))) as trail_expected
       from unnest($2::uuid[], $3::timestamptz[], $4::uuid[]) as x(staff_ref, start_at, post_ref)
       join post p on p.post_id = x.post_ref join branch b on b.branch_id = p.branch_ref
       left join lateral (
         select e.* from attendance_event e
          where e.staff_ref = x.staff_ref and e.state = 2004 and e.effective_at >= x.start_at and e.effective_at <= $1::timestamptz
          order by e.effective_at desc, e.event_id desc limit 1) le on true
       left join lateral (
         select (st.value #>> '{}')::int as secs from setting st
          where st.key = 'offline_after_s' and st.org_ref = b.org_ref and (st.scope_kind = 1 or st.branch_ref = b.branch_id)
            and st.effective_from <= $1::timestamptz and (st.effective_to is null or st.effective_to > $1::timestamptz)
          order by st.scope_kind desc limit 1) oa on true
       left join lateral (   -- R10: the newest location point of this shift (the trail), which beats the last punch as the person's position
         select lp.effective_at as trail_at, lp.lat_e6 as trail_lat_e6, lp.lng_e6 as trail_lng_e6, lp.accuracy_m as trail_accuracy_m, lp.inside_fence as trail_inside
           from location_point lp where lp.staff_ref = x.staff_ref and lp.effective_at >= x.start_at and lp.effective_at <= $1::timestamptz
          order by lp.effective_at desc limit 1) tp on true
       left join lateral (
         select (st.value #>> '{}')::int as mins from setting st
          where st.key = 'location_stale_after_min' and st.org_ref = b.org_ref and (st.scope_kind = 1 or st.branch_ref = b.branch_id)
            and st.effective_from <= $1::timestamptz and (st.effective_to is null or st.effective_to > $1::timestamptz)
          order by st.scope_kind desc limit 1) st2 on true
       left join lateral (
         select (st.value #>> '{}')::int as days from setting st
          where st.key = 'retention_location_trail_days' and st.org_ref = b.org_ref and st.branch_ref is null
            and st.effective_from <= $1::timestamptz and (st.effective_to is null or st.effective_to > $1::timestamptz) limit 1) ret on true`,
    [as_of, live.map(p => p.staff_ref), live.map(p => p.start_at), live.map(p => p.post_ref)]);
  const byStaff = new Map(last.rows.map(r => [r.staff_ref, r]));
  const presence: PresenceRow[] = live
    .map(p => { const l = byStaff.get(p.staff_ref)!; return { ...l, role_type: l.role_type ?? (p.role_type as 1 | 2 | null), staff_ref: p.staff_ref, post_ref: p.post_ref, schedule_ref: p.schedule_ref, on_break: p.presence === 'on_break', since: p.start_at, undecided: p.undecided }; })
    .sort((x, y) => (x.staff_ref < y.staff_ref ? -1 : x.staff_ref > y.staff_ref ? 1 : 0));

  const roster = await db.query<RosterRow>(
    `select i.staff_ref,
            ($1::timestamptz >= i.planned_start and $1::timestamptz < i.planned_end) as in_progress,
            coalesce(i.early_window_min, ew.mins) is not null and exists (
              select 1 from attendance_event e
               where e.staff_ref = i.staff_ref and e.direction = 1 and e.state in (2003, 2004)
                 and e.effective_at >= i.planned_start - make_interval(mins => coalesce(i.early_window_min, ew.mins))
                 and e.effective_at <= $1::timestamptz) as logged_in,
            exists (select 1 from leave_request l
                     where l.staff_ref = i.staff_ref and l.state in (2803, 2806) and not l.half_day
                       and l.from_date <= i.day and l.to_date >= i.day) as on_leave,
            coalesce(i.early_window_min, ew.mins) is null as window_missing
       from (
         select a.staff_ref, a.post_ref, p.branch_ref, dd.day, s.early_window_min, (($1::timestamptz at time zone b.time_zone)::date) as loc_today, ${INSTANCE_TIMES}
           from assignment a
           join staff st on st.staff_id = a.staff_ref and st.state = 1104
           join schedule s on s.schedule_id = a.schedule_ref and s.state = 6201
           join post p on p.post_id = a.post_ref join branch b on b.branch_id = p.branch_ref
           ${DAYS}
          where a.post_ref = any($2) and a.state in (1802, 1803)
            and a.valid_from <= dd.day and (a.valid_to is null or a.valid_to >= dd.day) and ${DAY_OK}
       ) i
       left join lateral (
         select (st.value #>> '{}')::int as mins from setting st   -- the dates pick the row; state is a display cache (rule 11 item 9)
          where st.key = 'early_window_min'
            and st.effective_from <= $1::timestamptz and (st.effective_to is null or st.effective_to > $1::timestamptz)
            and st.org_ref = (select b2.org_ref from branch b2 where b2.branch_id = i.branch_ref)
            and (st.scope_kind = 1 or st.branch_ref = i.branch_ref)
          order by st.scope_kind desc limit 1) ew on true
      where i.day = i.loc_today or $1::timestamptz < i.planned_end
      order by i.staff_ref`, a);

  // Shifts running now with demand in force: states 1902 and 1903 by validity window (rule 9 item 6; a future-dated change leaves today's row in 1903).
  // C08 getCoverage judges each shift. Mobile-only or empty demand gives required null there and is skipped.
  const shifts = await db.query<{ post_ref: Uuid; schedule_ref: Uuid; work_date: string }>(
    `select distinct x.post_ref, x.schedule_ref, to_char(x.day, 'YYYY-MM-DD') as work_date from (
       select d.post_ref, d.schedule_ref, dd.day, ${INSTANCE_TIMES}
         from demand d
         join schedule s on s.schedule_id = d.schedule_ref and s.state = 6201
         join post p on p.post_id = d.post_ref join branch b on b.branch_id = p.branch_ref
         ${DAYS}
        where d.post_ref = any($2) and d.state in (1902, 1903) and d.valid_from <= $1::timestamptz and (d.valid_to is null or d.valid_to > $1::timestamptz) and ${DAY_OK}
     ) x where x.planned_start <= $1::timestamptz and $1::timestamptz < x.planned_end
     order by 1, 2, 3`, a);
  let required = 0, short = 0, instances = 0;
  for (const sh of shifts.rows) {
    const c = await getCoverage(db, { ...sh, as_of });
    if (c.required === null || c.short === null) continue;
    required += c.required; short += c.short; instances++;
  }
  const shortage: Shortage | null = instances === 0 ? null : { required, short, instances };

  const ot = await db.query<{ n: number }>(
    `select count(distinct o.staff_ref)::int as n from overtime_record o
       join lateral (select 1 from work_interval w join post p on p.post_id = w.post_ref join branch b on b.branch_id = p.branch_ref
                      where w.interval_id = any(o.interval_refs) and w.post_ref = any($2)
                        and o.work_date = ($1::timestamptz at time zone b.time_zone)::date limit 1) x on true
      where o.state in (3001, 3002, 3003, 3004)`, a);

  const total = new Set([...assigned.rows.map(r => r.staff_ref), ...presence.map(p => p.staff_ref)]).size;
  return { as_of, total, presence, roster: roster.rows, shortage, ot_staff: ot.rows[0].n };
}

/**
 * event_log rows, newest first, cut to the posts and branches given. after: only rows newer than that event_seq. before: only rows older (the next page).
 * from, to: the instant range [from, to). total: how many rows match scope and range, whatever after, before and limit say (the screen's "n events").
 */
export interface ActivityRange { after?: number | null; before?: number | null; from?: string | null; to?: string | null }
export async function loadActivity(db: Queryable, posts: Uuid[], branches: Uuid[], after: number | null, limit: number, range: ActivityRange = {}): Promise<{ items: ActivityRow[]; total: number }> {
  // location.updated (R10) is a nudge to re-read the map, not a line of the events log
  const filter = `l.kind <> 'location.updated' and (l.post_ref = any($1) or (l.post_ref is null and l.branch_ref = any($2))) and ($3::timestamptz is null or l.at >= $3) and ($4::timestamptz is null or l.at < $4)`;
  const r = await db.query<Omit<ActivityRow, 'word'> & { event_seq: string }>(
    `select l.event_seq, l.at, l.kind, l.entity_type, l.entity_id, l.staff_ref, st.display_name, l.branch_ref, l.post_ref, l.payload
       from event_log l left join staff st on st.staff_id = l.staff_ref
      where ($5::bigint is null or l.event_seq > $5) and ($6::bigint is null or l.event_seq < $6) and ${filter}
      order by l.event_seq desc limit $7`, [posts, branches, range.from ?? null, range.to ?? null, after, range.before ?? null, limit]);
  const t = await db.query<{ n: string }>(`select count(*) as n from event_log l where ${filter}`, [posts, branches, range.from ?? null, range.to ?? null]);
  return { items: r.rows.map(x => ({ ...x, event_seq: Number(x.event_seq), word: eventWord(x.kind, x.payload) })), total: Number(t.rows[0].n) };
}

/** The feed hub reads every new row once, then cuts per subscriber in memory (service.inScope). Oldest first. */
export async function loadActivityAfter(db: Queryable, after: number, limit: number): Promise<ActivityRow[]> {
  const r = await db.query<Omit<ActivityRow, 'word'> & { event_seq: string }>(
    `select l.event_seq, l.at, l.kind, l.entity_type, l.entity_id, l.staff_ref, st.display_name, l.branch_ref, l.post_ref, l.payload
       from event_log l left join staff st on st.staff_id = l.staff_ref where l.event_seq > $1 order by l.event_seq asc limit $2`, [after, limit]);
  return r.rows.map(x => ({ ...x, event_seq: Number(x.event_seq), word: eventWord(x.kind, x.payload) }));
}

/** K10: staff rows (id, state) for the users list. Unknown ids are left out. */
export async function loadStaffStates(db: Queryable, staff_refs: Uuid[]): Promise<Array<{ staff_ref: Uuid; state: number }>> {
  const r = await db.query<{ staff_ref: Uuid; state: number }>(
    `select staff_id as staff_ref, state from staff where staff_id = any($1::uuid[]) order by staff_id`, [staff_refs]);
  return r.rows;
}

/** K09: the staff member's work_interval rows of one work date at posts in scope (C07 writes them; superseded rows are left out). */
export async function loadDayIntervals(db: Queryable, staff_ref: Uuid, work_date: string, posts: Uuid[]): Promise<DayInterval[]> {
  const iso = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;
  const r = await db.query<DayInterval>(
    `select to_char(start_at at time zone 'UTC', ${iso}) as start_at, to_char(end_at at time zone 'UTC', ${iso}) as end_at, state from work_interval
      where staff_ref = $1 and work_date = $2::date and post_ref = any($3::uuid[]) and state in (2101, 2102, 2103, 2105) order by start_at`, [staff_ref, work_date, posts]);
  return r.rows;
}

export async function maxEventSeq(db: Queryable): Promise<number> {
  const r = await db.query<{ n: string | null }>('select max(event_seq) as n from event_log');
  return r.rows[0].n === null ? 0 : Number(r.rows[0].n);
}
