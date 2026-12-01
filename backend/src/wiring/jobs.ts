// Background jobs the specs name that have an entry point today. Each run is one sweep; a sweep never overlaps itself.
// The intervals are engineering limits passed at start-up (like C09 heartbeat_s and C12 tickMs), with no default.
import { settleCheck } from '../modules/history/service';
import { mediaWaitExpired } from '../modules/history/reconcile';
import { autoClear, dayledgerDeps, LATE_LOGIN_JOB, moveException, raiseLateLogins } from '../modules/dayledger';
import { shiftsWithOpenExit, syncExits } from '../modules/attendance';
import { markNoShow, type Deps as RosterBase } from '../modules/coverage';
import { fireDueSchedules, type Deps as ReportDeps } from '../modules/reporting';
import { escalateOverdue, readEscalationRule } from '../modules/dayledger/queue';
import { STORED_STATES, systemActor, type Instant, type Uuid } from '../modules/platform';
import { ATTENDANCE_EVENT_STATE } from '../shared/state-codes';
import { withRole, type Pool } from './db';
import { syncDeps } from './deps';
import { safeError } from '../shared/logsafe';
import { intSettingAt, orgOfStaff, soleOrg, trailSettings } from './settings';

export interface Job { name: string; every_ms: number; run(): Promise<void> }

/** C02 media arrival (lld 9.2 steps 6 to 8, lld 6): an event that waited in received for its selfie is checked once the selfie is
 *  stored, or once media_wait_budget_s has passed since it was received (then C06 evaluates it with the face unavailable).
 *  The budget is an open setting: unset means keep waiting (C02 mediaWaitExpired). shortcut: at most 100 events a sweep. */
export const mediaArrivalJob = (pool: Pool, now: () => Instant, every_ms: number, depsFor: typeof syncDeps = syncDeps): Job => ({
  name: 'history.media_arrival', every_ms,
  run: async () => {
    const at = now();
    const waiting = await withRole(pool, 'fo_reader', async (tx) => {
      const rows = (await tx.query<{ event_id: Uuid; staff_ref: Uuid; received_at: Date; stored: boolean }>(
        `select e.event_id, e.staff_ref, e.received_at, exists (select 1 from media_item m where m.media_id = e.selfie_media_ref and m.state = any($2::int[])) as stored
           from attendance_event e where e.state = $1 and e.selfie_media_ref is not null order by e.received_at limit 100`,
        [ATTENDANCE_EVENT_STATE.received, STORED_STATES])).rows;
      const due: typeof rows = [];
      for (const x of rows) {
        const budget = x.stored ? null : await intSettingAt(tx, { key: 'media_wait_budget_s', at, org_ref: await orgOfStaff(tx, x.staff_ref) });
        if (x.stored || mediaWaitExpired(new Date(x.received_at).toISOString(), at, budget)) due.push(x);
      }
      return due;
    });
    const failed: string[] = [];
    for (const x of waiting) {
      const deps = depsFor(pool, now, x.staff_ref);
      try { await deps.withTx(async (tx) => {
        await tx.query('select pg_advisory_xact_lock(hashtextextended($1::text, 0))', [`staff:${x.staff_ref}`]); // the same lock as C02 processOne
        const ev = (await tx.query<{ event_id: Uuid; staff_ref: Uuid; branch_ref: Uuid; post_ref: Uuid; schedule_ref: Uuid | null; effective_at: Date; state: number }>(
          'select event_id, staff_ref, branch_ref, post_ref, schedule_ref, effective_at, state from attendance_event where event_id = $1', [x.event_id])).rows[0];
        if (!ev || ev.state !== ATTENDANCE_EVENT_STATE.received) return; // a sync of the same event settled it first
        await settleCheck(deps, tx, { ...ev, effective_at: new Date(ev.effective_at).toISOString() }, at);
      }); } catch (e) { failed.push(`${x.event_id}: ${safeError(e)}`); }   // one bad event must not block the ones behind it (walk B4: 101 identical errors)
    }
    if (failed.length > 0) throw new Error(`media arrival: ${failed.length} of ${waiting.length} events not settled: ${failed.slice(0, 3).join(' | ')}`);   // reported by startJobs after the others were settled
  },
});

/** C11 K02: move open exceptions past their escalation time to escalated, through C07 moveException, as the dayledger system actor. */
export const escalationJob = (pool: Pool, now: () => Instant, every_ms: number): Job => ({
  name: 'dayledger.escalation', every_ms,
  run: async () => {
    await withRole(pool, 'fo_dayledger', (tx) => escalateOverdue(tx, {
      now: () => new Date(now()), moveException, rule: readEscalationRule, actor: (t) => systemActor(t, 'dayledger') }));
  },
});

/** C07 late login (exception kind 2, lld 7.5): one sweep over today's and yesterday's shifts, as fo_dayledger. */
export const lateLoginJob = (pool: Pool, now: () => Instant, every_ms: number): Job => ({
  name: LATE_LOGIN_JOB, every_ms,
  run: async () => { await withRole(pool, 'fo_dayledger', (tx) => raiseLateLogins(tx, dayledgerDeps, { at: now() })); },
});

/** R10: an exit from the post area ends when the worker starts a break or checks out, and no point arrives after either. This sweep closes those items (it never raises one), as fo_dayledger. At most 200 shifts a sweep. */
export const exitSweepJob = (pool: Pool, now: () => Instant, every_ms: number): Job => ({
  name: 'attendance.exit_sweep', every_ms,
  run: async () => {
    await withRole(pool, 'fo_dayledger', async (tx) => {
      const at = now();
      await syncExits(tx, { shifts: await shiftsWithOpenExit(tx, 200), now: at, raise: false, settingsOf: (staff) => trailSettings(tx, staff, at),
        close: (t, id, when) => autoClear(t, { ...dayledgerDeps, now: () => new Date(when) }, id, 'back in the post area, on a break, or checked out') });
    });
  },
});

/**
 * Roster (0009): mark a no-show. A confirmed assignment whose shift began `no_show_after_min` or more minutes ago today (branch local), with no punch, no work interval,
 * no approved leave and no "not running" date change, becomes a one-day 1804 row (C08 markNoShow cuts the range around it), so coverage shows the gap and a
 * replacement can name the row in replaces_assignment_ref. The setting is open: unset means the job marks nothing. Runs as fo_roster. At most 100 a sweep.
 */
export const noShowJob = (pool: Pool, now: () => Instant, deps: RosterBase, every_ms: number): Job => ({
  name: 'roster.no_show', every_ms,
  run: async () => {
    const at = now();
    await withRole(pool, 'fo_roster', async (tx) => {
      const org = await soleOrg(tx);
      const mins = org ? await intSettingAt(tx, { key: 'no_show_after_min', at, org_ref: org }) : null;
      if (mins === null) return;
      const rows = (await tx.query<{ assignment_ref: Uuid; work_date: string }>(
        `select a.assignment_id as assignment_ref, d.day::text as work_date
           from assignment a join post p on p.post_id = a.post_ref join branch b on b.branch_id = p.branch_ref join schedule s on s.schedule_id = a.schedule_ref
           cross join lateral (select (($1::timestamptz at time zone b.time_zone)::date) as day) d
          where a.state = 1802 and a.valid_from <= d.day and (a.valid_to is null or a.valid_to >= d.day) and extract(isodow from d.day)::int = any(s.days)
            and (d.day + s.start_time) at time zone b.time_zone + make_interval(mins => $2::int) <= $1::timestamptz
            and not exists (select 1 from work_interval i where i.staff_ref = a.staff_ref and i.work_date = d.day and i.state <> 2104)
            and not exists (select 1 from attendance_event e where e.staff_ref = a.staff_ref and e.state in (2002, 2003, 2004) and (e.effective_at at time zone b.time_zone)::date = d.day)
            and not exists (select 1 from leave_request l where l.staff_ref = a.staff_ref and l.state = 2803 and d.day between l.from_date and l.to_date)
            and not exists (select 1 from plan_change c where c.post_ref = a.post_ref and c.schedule_ref = a.schedule_ref and c.work_date = d.day and c.change_kind = 1 and c.state = 7701)
          order by a.assignment_id limit 100`, [at, mins])).rows;
      if (rows.length === 0) return;
      const actor = await systemActor(tx, 'dayledger');
      for (const r of rows) {
        try {   // a savepoint per row: one refusal (a race with a punch) must not roll back the others
          await tx.query('savepoint ns');
          await markNoShow(tx, deps, { assignment_ref: r.assignment_ref, work_date: r.work_date, reason_text: `no check-in ${mins} minutes after the shift began`, actor_id: actor, actor_role: 'system', as_of: at });
          await tx.query('release savepoint ns');
        } catch { await tx.query('rollback to savepoint ns'); }
      }
    });
  },
});

/** Report schedules (0009): fire each due schedule through C17 runReport, as fo_reporting. Reports go to the same blob store as the payroll export. */
export const reportScheduleJob = (pool: Pool, now: () => Instant, deps: ReportDeps, every_ms: number): Job => ({
  name: 'reports.schedules', every_ms,
  run: async () => { await withRole(pool, 'fo_reporting', (tx) => fireDueSchedules(tx, deps, now())); },
});

/**
 * Two server processes may run the same sweep at once (a second host, a restart overlapping the old process). Not every sweep is safe that way: report schedules fire a due
 * schedule once only if one process reads it, and the no-show and late-login sweeps raise rows two processes would race to write. So each sweep holds a PostgreSQL
 * session advisory lock (key = the job name) on a connection of its own while it runs; a process that does not get the lock skips that turn. A crashed process frees it.
 */
export const exclusive = (pool: Pool, j: Job): Job => ({
  ...j,
  run: async () => {
    const c = await pool.connect();
    try {
      const got = (await c.query<{ ok: boolean }>('select pg_try_advisory_lock(hashtextextended($1::text, 0)) as ok', [`job:${j.name}`])).rows[0]!.ok;
      if (!got) return;
      try { await j.run(); } finally { await c.query('select pg_advisory_unlock(hashtextextended($1::text, 0))', [`job:${j.name}`]); }
    } finally { c.release(); }
  },
});

/** Runs each job every every_ms, one run at a time per job. A failed run is reported and the next one still runs. Returns stop(). */
export function startJobs(jobs: Job[], onError: (job: string, e: unknown) => void): () => void {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  let stopped = false;
  for (const j of jobs) {
    if (!Number.isInteger(j.every_ms) || j.every_ms <= 0) throw new Error(`job ${j.name}: every_ms must be a positive integer. STOP: the integrator passes it.`);
    const tick = async () => {
      try { await j.run(); } catch (e) { onError(j.name, e); }
      if (!stopped) timers.set(j.name, setTimeout(tick, j.every_ms));
    };
    timers.set(j.name, setTimeout(tick, j.every_ms));
  }
  return () => { stopped = true; for (const t of timers.values()) clearTimeout(t); };
}
