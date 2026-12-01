// Pure derivations (A1: code, no model, no clock read, no I/O). as_of is always passed in.
import { LIVE_PRESENCE_STATE, STAFF_STATE, WORK_INTERVAL_STATE } from '../../shared/state-codes';
import type {
  ActivityRow, DayInterval, LiveBoard, LiveCode, LivePoint, Overview, PresenceCode, PresenceRow, RosterRow, ScopeLabel, Snapshot, StaffDay,
  StaffPresence, Tile, TileId,
} from './types';

const SITE_BOUND = 1; // ROLE_TYPE.site_bound

/** Rule 12 item 41: no sync for longer than offline_after_s (or never since the heartbeat exists). Unset setting: nobody is offline. */
export function isOffline(p: Pick<PresenceRow, 'last_seen_at' | 'offline_after_s'>, as_of: string): boolean {
  if (p.offline_after_s === null) return false;
  return p.last_seen_at === null || Date.parse(as_of) - Date.parse(p.last_seen_at) > p.offline_after_s * 1000;
}

/** The tile code of one live staff. On duty and on break are C08's (rule 9 item 6, p.on_break from getPresence).
 *  This splits C08's on duty into on_duty_offline (the phone has not synced for offline_after_s), out_of_location (site-bound role,
 *  latest accepted punch outside the fence) and on_duty. Order: break, offline, out of location, on duty. */
export function presenceCode(p: PresenceRow, as_of: string): LiveCode {
  if (p.on_break) return LIVE_PRESENCE_STATE.on_break;
  if (isOffline(p, as_of)) return LIVE_PRESENCE_STATE.on_duty_offline;
  // R10: the newest evidence decides: a trail point newer than the last punch beats it
  const inside = trailNewer(p) ? p.trail_inside : p.geo_inside;
  if (p.role_type === SITE_BOUND && inside === false) return LIVE_PRESENCE_STATE.out_of_location;
  return LIVE_PRESENCE_STATE.on_duty;
}
/** True when the person's newest trail point is newer than their last accepted punch (or there is no punch). */
export const trailNewer = (p: PresenceRow): boolean => p.trail_at !== null && (p.last_at === null || Date.parse(p.trail_at) > Date.parse(p.last_at));
/** R10 stale-trail signal: a trail is expected, the person is on duty and not on break, and no point for stale_after_min (counted from the shift start when there is none). Not an exception. */
export function locationLost(p: PresenceRow, as_of: string): boolean {
  if (!p.trail_expected || p.on_break || p.stale_after_min === null) return false;
  const since = Math.max(Date.parse(p.since), p.trail_at ? Date.parse(p.trail_at) : 0);
  return Date.parse(as_of) - since > p.stale_after_min * 60_000;
}

const tile = (id: TileId, label: string, value: number | null, status: Tile['status'], state_code: PresenceCode | null, source: string, note: string | null = null): Tile =>
  ({ id, label, value, status, state_code, source, note });

/** The nine reference tiles, in the reference order. */
export function buildOverview(s: Snapshot, scope: ScopeLabel): Overview {
  const cls = s.presence.map(p => presenceCode(p, s.as_of));
  const n = (c: number) => cls.filter(x => x === c).length;
  const offlineMissing = s.presence.some(p => p.offline_after_s === null);
  const expected = new Set(s.roster.filter(r => !r.on_leave).map(r => r.staff_ref));
  const running = s.roster.filter(r => r.in_progress && !r.on_leave);
  const windowMissing = running.some(r => r.window_missing);
  const yet = new Set(running.filter(r => !r.logged_in).map(r => r.staff_ref));
  const sh = s.shortage;
  const empty = s.total === 0 && s.presence.length === 0;
  const tiles: Tile[] = [
    tile('total', 'Total users', empty ? null : s.total, empty ? 'no_data' : 'ok', null,
      'distinct active staff (1104) with a confirmed or fulfilled assignment valid today at a post in scope, plus anyone C08 reports live there'),
    tile('on_duty', 'On duty', n(7101), 'ok', 7101, 'C08 getPresence on_duty (live work_interval on its work date), latest accepted event not outside the fence'),
    tile('on_duty_offline', 'On duty offline', offlineMissing ? null : n(7102), offlineMissing ? 'setting_missing' : n(7102) > 0 ? 'attention' : 'ok', 7102,
      'C08 on duty, and device.last_seen_at (written on every sync) is older than setting offline_after_s, or the phone never synced since',
      offlineMissing ? 'setting offline_after_s is unset for a branch in scope; those staff are counted in the other tiles' : null),
    tile('out_of_location', 'Out of location', n(7103), n(7103) > 0 ? 'attention' : 'ok', 7103,
      'open work_interval, site-bound role, latest accepted event has geo_inside = false (last punch, not a trail)'),
    tile('on_break', 'On break', n(7104), 'ok', 7104, 'C08 getPresence on_break: latest counted break event in the live interval is break_start; an accepted break_end ends it'),
    tile('yet_to_login', 'Yet to login', windowMissing ? null : yet.size, windowMissing ? 'setting_missing' : 'ok', 7105,
      'rostered staff, shift started and not ended, no check-in (2003 or 2004) since the early window opened, not on approved full-day leave',
      windowMissing ? 'setting early_window_min is unset for a branch in scope' : null),
    tile('todays_shift', "Today's shift", expected.size, 'ok', null, 'distinct staff with a shift instance (assignment x schedule x branch-local date) running today, not on approved full-day leave'),
    sh === null
      ? tile('shortage', 'Shortage', null, 'no_data', null, 'sum of C08 getCoverage short over running shifts with site-bound demand in force (1902 or 1903 by window)', 'No active demand for any shift running now. Not shown as zero.')
      : tile('shortage', 'Shortage', sh.short, sh.short > 0 ? 'attention' : 'ok', null, 'sum of C08 getCoverage short over running shifts with site-bound demand in force (1902 or 1903 by window); on break is not on duty', sh.short === 0 ? 'All staffed' : null),
    tile('ot', 'OT today', s.ot_staff, 'ok', null, 'distinct staff with an overtime_record (3001 to 3004) for the branch-local date, found through interval_refs',
      'Counts records the overtime module has written. Zero before that module runs.'),
  ];
  return { as_of: s.as_of, scope, tiles };
}

export function buildLive(s: Snapshot, scope: ScopeLabel): LiveBoard {
  const asOf = Date.parse(s.as_of);
  const points: LivePoint[] = []; const without: LiveBoard['without_location'] = [];
  const counts = { '7101': 0, '7102': 0, '7103': 0, '7104': 0 };
  for (const p of s.presence) {
    const code = presenceCode(p, s.as_of); counts[String(code) as keyof typeof counts]++;
    const lost = locationLost(p, s.as_of);
    // R10: the position is the newest trail point; the last punch is the fallback (a person with no consent, or before the first point)
    const t = trailNewer(p);
    const lat = t ? p.trail_lat_e6 : p.lat_e6, lng = t ? p.trail_lng_e6 : p.lng_e6, at = t ? p.trail_at : p.last_at;
    if (lat === null || lng === null) { without.push({ staff_ref: p.staff_ref, post_ref: p.post_ref, state_code: code, location_lost: lost, check_in_undecided: p.undecided }); continue; } // never 0,0
    const age = at ? Math.max(0, Math.floor((asOf - Date.parse(at)) / 1000)) : null;
    points.push({ staff_ref: p.staff_ref, post_ref: p.post_ref, state_code: code, last_event_ref: p.last_event_ref, last_punch_at: p.last_at, age_s: age, lat_e6: lat, lng_e6: lng,
      accuracy_m: t ? p.trail_accuracy_m : p.accuracy_m, source: t ? 'trail' : 'punch', position_at: at, location_lost: lost, check_in_undecided: p.undecided });
  }
  return { as_of: s.as_of, scope, kind: 'trail', points, without_location: without, counts };
}

/**
 * K10: one presence code per staff for the users list (ADM-03). Live (C08): the live code. Not active (staff state not 1104), or no
 * shift today in scope, or on full-day leave: 7106 no shift today. A shift today, checked in and gone: 7107 off duty. A shift today with
 * no check-in yet, before or after its start: 7105 yet to login. The answer is cut to the caller's posts, like every tile.
 */
export function staffPresence(s: Pick<Snapshot, 'as_of' | 'presence' | 'roster'>, staff: Array<{ staff_ref: string; state: number }>): StaffPresence[] {
  return staff.map(({ staff_ref, state }): StaffPresence => {
    const live = s.presence.find(p => p.staff_ref === staff_ref);
    const shifts: RosterRow[] = s.roster.filter(r => r.staff_ref === staff_ref && !r.on_leave);
    const code: PresenceCode = live ? presenceCode(live, s.as_of)
      : state !== STAFF_STATE.active || shifts.length === 0 ? LIVE_PRESENCE_STATE.no_shift_today
      : shifts.some(r => r.logged_in) ? LIVE_PRESENCE_STATE.off_duty : LIVE_PRESENCE_STATE.yet_to_login;
    return { staff_ref, staff_state: state, presence_code: code };
  });
}

/**
 * K09: login is the start of the first interval of the work date, logout the end of the last one once none is open, duration is
 * logout (or as_of while an interval is open) minus login, in whole minutes (the SUP-04 formula). Superseded intervals are not read.
 * Distance and time outside the post area need positions between punches (owner question O01, not recorded in slice 1); tasks are not built.
 */
export function buildStaffDay(staff_ref: string, work_date: string, as_of: string, rows: DayInterval[]): StaffDay {
  const live = rows.filter(r => r.state !== WORK_INTERVAL_STATE.superseded).sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at));
  const on_shift = live.some(r => r.state === WORK_INTERVAL_STATE.open);
  const login_at = live[0]?.start_at ?? null;
  const last = live[live.length - 1];
  const logout_at = !on_shift && last?.end_at ? last.end_at : null;
  const end = logout_at ?? (on_shift ? as_of : null);
  const duration_min = login_at && end ? Math.max(0, Math.floor((Date.parse(end) - Date.parse(login_at)) / 60_000)) : null;
  return { staff_ref, work_date, as_of, login_at, logout_at, duration_min, on_shift, not_available: [
    { figure: 'distance', why: 'positions between punches are not recorded in slice 1 (owner question O01)' },
    { figure: 'time_outside_post_area', why: 'positions between punches are not recorded in slice 1 (owner question O01); a punch outside the fence is an exception instead' },
    { figure: 'tasks_done', why: 'tasks are not built in slice 1' },
  ] };
}

/** A feed line is visible when its post is in scope, or it has no post and its branch is in scope. */
export function inScope(r: Pick<ActivityRow, 'post_ref' | 'branch_ref'>, posts: ReadonlySet<string>, branches: ReadonlySet<string>): boolean {
  return r.post_ref !== null ? posts.has(r.post_ref) : r.branch_ref !== null && branches.has(r.branch_ref);
}
