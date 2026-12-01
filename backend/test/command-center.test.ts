// C12 pure tests. No database. The database tests are in command-center-db.test.ts.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { presenceCode, buildOverview, buildLive, buildStaffDay, inScope, isOffline, locationLost, staffPresence } from '../src/modules/commandcenter/service';
import { createHub, parseNudge, sseFrame, startFeed, FEED_CHANNEL } from '../src/modules/commandcenter/feed';
import { getOverview, getActivity, getStaffDay, getStaffPresence, getStream, COMMAND_CENTER_ROUTES } from '../src/modules/commandcenter/routes';
import { LIVE_PRESENCE_STATE, PLACES } from '../src/shared/state-codes';
import type { ActivityRow, Caller, PresenceRow, ScopeLabel, Snapshot } from '../src/modules/commandcenter/types';

const AS_OF = '2026-11-12T10:00:00.000Z';
const scope: ScopeLabel = { region_ref: null, branch_ref: null, post_ref: null, post_count: 1, limited_by_caller: false };
const P = (o: Partial<PresenceRow>): PresenceRow => ({ staff_ref: 's', post_ref: 'p1', schedule_ref: 'sc', on_break: false, last_event_ref: 'e', last_at: '2026-11-12T09:00:00.000Z',
  geo_inside: true, role_type: 1, lat_e6: 12000000, lng_e6: 77000000, accuracy_m: 10, last_seen_at: '2026-11-12T09:59:00.000Z', offline_after_s: 600,
  trail_at: null, trail_lat_e6: null, trail_lng_e6: null, trail_accuracy_m: null, trail_inside: null, stale_after_min: null, trail_expected: false, since: '2026-11-12T08:00:00.000Z', undecided: false, ...o });
const snap = (o: Partial<Snapshot>): Snapshot => ({ as_of: AS_OF, total: 0, presence: [], roster: [], shortage: null, ot_staff: 0, ...o });
const tileOf = (s: Snapshot, id: string) => buildOverview(s, scope).tiles.find(t => t.id === id)!;

describe('R10 location trail on the live board', () => {
  const T = '2026-11-12T09:58:00.000Z';
  it('the newest trail point is the position and beats the older punch', () => {
    const b = buildLive(snap({ presence: [P({ staff_ref: 'a', trail_at: T, trail_lat_e6: 12000500, trail_lng_e6: 77000500, trail_accuracy_m: 7, trail_inside: true })] }), scope);
    expect(b.points[0]).toMatchObject({ source: 'trail', lat_e6: 12000500, lng_e6: 77000500, accuracy_m: 7, position_at: T, age_s: 120, location_lost: false });
  });
  it('a trail point older than the last punch does not beat it', () => {
    const b = buildLive(snap({ presence: [P({ staff_ref: 'a', trail_at: '2026-11-12T08:00:00.000Z', trail_lat_e6: 1, trail_lng_e6: 1, trail_inside: true })] }), scope);
    expect(b.points[0]).toMatchObject({ source: 'punch', lat_e6: 12000000 });
  });
  it('the newest evidence decides out of location: a trail point outside the fence, after a punch inside', () => {
    expect(presenceCode(P({ trail_at: T, trail_inside: false, geo_inside: true }), AS_OF)).toBe(7103);
    expect(presenceCode(P({ trail_at: T, trail_inside: true, geo_inside: false }), AS_OF)).toBe(7101);
  });
  it('location lost: expected, on duty, not on break, no point for the stale-after minutes; never when no trail is expected', () => {
    const base = { trail_expected: true, stale_after_min: 10, since: '2026-11-12T08:00:00.000Z' };
    expect(locationLost(P({ ...base, trail_at: '2026-11-12T09:45:00.000Z' }), AS_OF)).toBe(true);    // 15 minutes
    expect(locationLost(P({ ...base, trail_at: '2026-11-12T09:55:00.000Z' }), AS_OF)).toBe(false);   // 5 minutes
    expect(locationLost(P({ ...base, trail_at: null }), AS_OF)).toBe(true);                          // none since the shift began two hours ago
    expect(locationLost(P({ ...base, trail_at: '2026-11-12T09:00:00.000Z', on_break: true }), AS_OF)).toBe(false);
    expect(locationLost(P({ ...base, trail_expected: false }), AS_OF)).toBe(false);                  // no consent or no retention window: nothing to lose
    expect(locationLost(P({ ...base, stale_after_min: null }), AS_OF)).toBe(false);
  });
});

describe('presence classification', () => {
  it('C08 on break wins over everything', () => expect(presenceCode(P({ on_break: true, geo_inside: false, last_seen_at: null }), AS_OF)).toBe(7104));
  it('outside the fence is out of location for a site-bound role', () => expect(presenceCode(P({ geo_inside: false }), AS_OF)).toBe(7103));
  it('a mobile role is never out of location', () => expect(presenceCode(P({ geo_inside: false, role_type: 2 }), AS_OF)).toBe(7101));
  it('C08 on duty inside the fence is on duty', () => expect(presenceCode(P({}), AS_OF)).toBe(7101));
  it('no latest event still counts as on duty', () => expect(presenceCode(P({ last_event_ref: null, last_at: null, geo_inside: null, role_type: null }), AS_OF)).toBe(7101));
  it('offline: last sync older than offline_after_s, or none; it outranks out of location (rule 12 item 41)', () => {
    expect(presenceCode(P({ last_seen_at: '2026-11-12T09:50:00.000Z' }), AS_OF)).toBe(7101);                      // exactly 600 s: not yet
    expect(presenceCode(P({ last_seen_at: '2026-11-12T09:49:59.000Z', geo_inside: false }), AS_OF)).toBe(LIVE_PRESENCE_STATE.on_duty_offline);
    expect(presenceCode(P({ last_seen_at: null }), AS_OF)).toBe(7102);
  });
  it('offline_after_s unset: nobody is offline', () => {
    expect(isOffline({ last_seen_at: null, offline_after_s: null }, AS_OF)).toBe(false);
    expect(presenceCode(P({ last_seen_at: null, offline_after_s: null }), AS_OF)).toBe(7101);
  });
});

describe('the nine tiles', () => {
  it('are nine, in reference order, with the on-break tile at 7104', () => {
    const t = buildOverview(snap({}), scope).tiles;
    expect(t.map(x => x.id)).toEqual(['total', 'on_duty', 'on_duty_offline', 'out_of_location', 'on_break', 'yet_to_login', 'todays_shift', 'shortage', 'ot']);
    expect(t.find(x => x.id === 'on_break')!.state_code).toBe(LIVE_PRESENCE_STATE.on_break);
    expect(t.every(x => x.source.length > 0)).toBe(true);
  });
  it('presence tiles partition the staff on duty (invariant)', () => {
    const presence = [P({ staff_ref: 'a' }), P({ staff_ref: 'b', on_break: true }), P({ staff_ref: 'c', geo_inside: false }), P({ staff_ref: 'd' }), P({ staff_ref: 'e', last_seen_at: null })];
    const s = snap({ total: 5, presence });
    const sum = ['on_duty', 'on_duty_offline', 'out_of_location', 'on_break'].reduce((a, id) => a + (tileOf(s, id).value ?? 0), 0);
    expect(sum).toBe(presence.length);
    expect(tileOf(s, 'on_break').value).toBe(1); expect(tileOf(s, 'out_of_location').value).toBe(1); expect(tileOf(s, 'on_duty').value).toBe(2);
    expect(tileOf(s, 'on_duty_offline')).toMatchObject({ value: 1, status: 'attention' });
  });
  it('on duty offline is setting_missing, not a zero, while offline_after_s is unset', () => {
    const t = tileOf(snap({ presence: [P({ offline_after_s: null })] }), 'on_duty_offline');
    expect(t.value).toBeNull(); expect(t.status).toBe('setting_missing');
  });
  it('an empty board is no_data, never a green zero', () => {
    expect(tileOf(snap({}), 'total').status).toBe('no_data'); expect(tileOf(snap({}), 'total').value).toBeNull();
    expect(tileOf(snap({}), 'shortage').status).toBe('no_data'); expect(tileOf(snap({}), 'shortage').value).toBeNull();
  });
  it('shortage shows the C08 sum and is attention above zero', () => {
    const presence = [P({ staff_ref: 'a' }), P({ staff_ref: 'b', on_break: true })];
    expect(tileOf(snap({ total: 2, presence, shortage: { required: 3, short: 2, instances: 1 } }), 'shortage')).toMatchObject({ value: 2, status: 'attention' });
  });
  it('shortage is All staffed (0, ok) when demand is met', () => {
    const s = snap({ total: 1, presence: [P({})], shortage: { required: 1, short: 0, instances: 1 } });
    expect(tileOf(s, 'shortage')).toMatchObject({ value: 0, status: 'ok', note: 'All staffed' });
  });
  it('no running shift with site-bound demand gives no_data even with staff on duty', () => {
    expect(tileOf(snap({ total: 1, presence: [P({})], shortage: null }), 'shortage').status).toBe('no_data');
  });
  it('yet to login counts shifts running with no check-in, not leave, not ended shifts', () => {
    const roster = [
      { staff_ref: 'a', in_progress: true, logged_in: false, on_leave: false, window_missing: false },
      { staff_ref: 'b', in_progress: true, logged_in: true, on_leave: false, window_missing: false },
      { staff_ref: 'c', in_progress: true, logged_in: false, on_leave: true, window_missing: false },
      { staff_ref: 'd', in_progress: false, logged_in: false, on_leave: false, window_missing: false },
      { staff_ref: 'a', in_progress: true, logged_in: false, on_leave: false, window_missing: false },
    ];
    expect(tileOf(snap({ roster }), 'yet_to_login').value).toBe(1);
    expect(tileOf(snap({ roster }), 'todays_shift').value).toBe(3); // a, b, d (c is on leave)
  });
  it('yet to login reports setting_missing when the early window is unset', () => {
    const t = tileOf(snap({ roster: [{ staff_ref: 'a', in_progress: true, logged_in: false, on_leave: false, window_missing: true }] }), 'yet_to_login');
    expect(t).toMatchObject({ value: null, status: 'setting_missing' });
  });
});

describe('live board', () => {
  it('a punch with no coordinates goes to without_location, never 0,0', () => {
    const b = buildLive(snap({ presence: [P({ staff_ref: 'a' }), P({ staff_ref: 'b', lat_e6: null, lng_e6: null })] }), scope);
    expect(b.points.map(x => x.staff_ref)).toEqual(['a']); expect(b.without_location.map(x => x.staff_ref)).toEqual(['b']);
    expect(b.kind).toBe('trail'); expect(b.points[0]!.source).toBe('punch'); expect(b.counts).toEqual({ '7101': 2, '7102': 0, '7103': 0, '7104': 0 });
  });
  it('age_s is whole seconds since the punch, never negative', () => {
    const b = buildLive(snap({ presence: [P({ last_at: '2026-11-12T09:59:30.900Z' }), P({ staff_ref: 'z', last_at: '2026-11-12T10:05:00.000Z' })] }), scope);
    expect(b.points.map(x => x.age_s)).toEqual([29, 0]);
  });
});

describe('scope cut for the feed', () => {
  const posts = new Set(['p1']); const branches = new Set(['b1']);
  it('post in scope', () => expect(inScope({ post_ref: 'p1', branch_ref: 'b1' }, posts, branches)).toBe(true));
  it('post out of scope even when the branch is in scope', () => expect(inScope({ post_ref: 'p2', branch_ref: 'b1' }, posts, branches)).toBe(false));
  it('no post: branch decides', () => { expect(inScope({ post_ref: null, branch_ref: 'b1' }, posts, branches)).toBe(true); expect(inScope({ post_ref: null, branch_ref: null }, posts, branches)).toBe(false); });
});

const row = (seq: number, post: string | null): ActivityRow => ({ event_seq: seq, at: AS_OF, kind: 'attendance.accepted', word: 'Punch counted', entity_type: 20, entity_id: 'x', staff_ref: 's', display_name: 'S', branch_ref: 'b1', post_ref: post, payload: {} });
const sink = () => { const w: string[] = []; return { w, write: (c: string) => { w.push(c); }, end: () => {} }; };

describe('live feed', () => {
  it('parses a nudge and survives garbage', () => {
    expect(parseNudge('{"seq": 7}')).toEqual({ seq: 7 }); expect(parseNudge('nope')).toEqual({ seq: null }); expect(parseNudge(undefined)).toEqual({ seq: null });
  });
  it('frames an SSE message', () => expect(sseFrame('board', { a: 1 }, 5)).toBe('id: 5\nevent: board\ndata: {"a":1}\n\n'));
  it('sends each subscriber only rows in its scope, and a board nudge', async () => {
    const all = [row(1, 'p1'), row(2, 'p2')];
    const hub = createHub(async (after) => all.filter(r => r.event_seq > after), 0);
    const a = sink(), b = sink();
    hub.subscribe({ posts: new Set(['p1']), branches: new Set(['b1']) }, a); hub.subscribe({ posts: new Set(['p9']), branches: new Set(['b9']) }, b);
    await hub.nudge({ seq: 2 });
    expect(a.w.join('')).toContain('id: 1'); expect(a.w.join('')).not.toContain('id: 2'); expect(a.w.join('')).toContain('event: board');
    expect(b.w).toEqual([]); expect(hub.cursor()).toBe(2);
  });
  it('reads once per burst and never repeats a row', async () => {
    let calls = 0; const all = [row(1, 'p1')];
    const hub = createHub(async (after) => { calls++; return all.filter(r => r.event_seq > after); }, 0);
    const a = sink(); hub.subscribe({ posts: new Set(['p1']), branches: new Set() }, a);
    await Promise.all([hub.nudge({ seq: null }), hub.nudge({ seq: null }), hub.nudge({ seq: null })]);
    await hub.nudge({ seq: null });
    expect(a.w.filter(c => c.includes('event: activity')).length).toBe(1); expect(calls).toBeGreaterThanOrEqual(2);
  });
  it('tells clients to re-read when the listener is lost', () => {
    const hub = createHub(async () => [], 0); const a = sink(); hub.subscribe({ posts: new Set(), branches: new Set() }, a); hub.lost();
    expect(a.w[0]).toContain('event: reset');
  });
  it('startFeed listens on the channel, nudges on its messages only, and reports a lost connection', async () => {
    const sqls: string[] = []; const h: Record<string, (m?: any) => void> = {}; let nudges = 0; let lostCalls = 0;
    const l = { query: async (s: string) => { sqls.push(s); }, on: (ev: string, fn: any) => { h[ev] = fn; } };
    const hub = { subscribe: () => () => {}, nudge: async () => { nudges++; }, lost: () => {}, cursor: () => 0 };
    const stop = await startFeed(l as any, hub, () => { lostCalls++; }, 60_000);
    expect(sqls).toEqual([`listen ${FEED_CHANNEL}`]);
    h.notification({ channel: 'other', payload: '{}' }); h.notification({ channel: FEED_CHANNEL, payload: '{"seq":3}' });
    expect(nudges).toBe(1); h.end(); expect(lostCalls).toBe(1); stop();
  });
});

describe('handlers', () => {
  const pool = { connect: async () => { throw new Error('db must not be touched'); } };
  const deps = { pool: pool as any, now: () => new Date(AS_OF) };
  const caller = (role: any): Caller => ({ staff_ref: 'x', role, post_scope: 'all' });
  it('a role outside owner, ops head, supervisor gets 403', async () => expect((await getOverview(deps, caller('guard'), {}) as any).status).toBe(403));
  it('a bad uuid, limit or after gets 422 before the database is touched', async () => {
    expect((await getOverview(deps, caller('owner'), { post_ref: 'nope' }) as any).status).toBe(422);
    expect((await getActivity(deps, caller('owner'), { limit: '0' }) as any).status).toBe(422);
    expect((await getActivity(deps, caller('owner'), { limit: '201' }) as any).status).toBe(422);
    expect((await getActivity(deps, caller('owner'), { after: 'x' }) as any).status).toBe(422);
  });
  it('a database failure is 503, not a zero', async () => expect(await getOverview(deps, caller('owner'), {})).toEqual({ status: 503, body: { error: 'board_unavailable' } }));
  it('the stream needs a hub', async () => expect((await getStream(deps, caller('owner'), {}) as any).status).toBe(503));
  it('routes are six GETs with ids E41 to E46', () => {
    expect(COMMAND_CENTER_ROUTES.map(r => r.id)).toEqual(['E41', 'E42', 'E43', 'E44', 'E45', 'E46']); expect(COMMAND_CENTER_ROUTES.every(r => r.method === 'GET')).toBe(true);
  });
  it('staff presence and staff day check their query before the database is touched', async () => {
    const u = '00000000-0000-4000-8000-000000000001';
    expect((await getStaffPresence(deps, caller('owner'), {}) as any).status).toBe(422);
    expect((await getStaffPresence(deps, caller('owner'), { staff_refs: `${u},nope` }) as any).status).toBe(422);
    expect((await getStaffPresence(deps, caller('owner'), { staff_refs: Array(201).fill(u).join(',') }) as any).status).toBe(422);
    expect((await getStaffDay(deps, caller('owner'), { staff_ref: u, work_date: '12/11/2026' }) as any).status).toBe(422);
    expect((await getStaffDay(deps, caller('guard'), { staff_ref: u, work_date: '2026-11-12' }) as any).status).toBe(403);
  });
});

describe('staff presence for the users list (K10)', () => {
  const R = (staff_ref: string, o: object = {}) => ({ staff_ref, in_progress: true, logged_in: false, on_leave: false, window_missing: false, ...o });
  it('live, not active, no shift, on leave, gone home and not yet in each get one code', () => {
    const s = snap({ presence: [P({ staff_ref: 'live' })],
      roster: [R('late'), R('gone', { logged_in: true }), R('leave', { on_leave: true }), R('inactive')] });
    const out = staffPresence(s, [{ staff_ref: 'live', state: 1104 }, { staff_ref: 'inactive', state: 1106 }, { staff_ref: 'none', state: 1104 },
      { staff_ref: 'leave', state: 1104 }, { staff_ref: 'gone', state: 1104 }, { staff_ref: 'late', state: 1104 }]);
    expect(out.map(x => x.presence_code)).toEqual([7101, LIVE_PRESENCE_STATE.no_shift_today, 7106, 7106, LIVE_PRESENCE_STATE.off_duty, 7105]);
  });
});

describe('staff day (K09)', () => {
  const I = (start_at: string, end_at: string | null, state: number) => ({ start_at, end_at, state });
  it('login, logout and duration from closed intervals; superseded rows are ignored', () => {
    const d = buildStaffDay('s', '2026-11-12', AS_OF, [I('2026-11-12T08:55:00.000Z', '2026-11-12T12:00:00.000Z', 2102),
      I('2026-11-12T13:00:00.000Z', '2026-11-12T18:00:00.000Z', 2102), I('2026-11-12T07:00:00.000Z', '2026-11-12T08:00:00.000Z', 2104)]);
    expect(d).toMatchObject({ login_at: '2026-11-12T08:55:00.000Z', logout_at: '2026-11-12T18:00:00.000Z', duration_min: 545, on_shift: false });
  });
  it('an open interval: no logout yet, duration runs to as_of', () => {
    expect(buildStaffDay('s', '2026-11-12', AS_OF, [I('2026-11-12T08:15:00.000Z', null, 2101)])).toMatchObject({ logout_at: null, duration_min: 105, on_shift: true });
  });
  it('no interval: all null; distance, time outside and tasks are named as not available, never zero', () => {
    const d = buildStaffDay('s', '2026-11-12', AS_OF, []);
    expect(d).toMatchObject({ login_at: null, logout_at: null, duration_min: null });
    expect(d.not_available.map(x => x.figure)).toEqual(['distance', 'time_outside_post_area', 'tasks_done']);
  });
});

describe('state codes in the SQL (E1)', () => {
  it('every state literal in repo.ts is a real code in shared/state-codes.ts', () => {
    const src = readFileSync(new URL('../src/modules/commandcenter/repo.ts', import.meta.url), 'utf8');
    const used = new Set<number>();
    for (const m of src.matchAll(/state (?:=|in) \(?([0-9, ]+)\)?/g)) for (const n of m[1].split(',')) if (n.trim()) used.add(Number(n));
    const known = new Set(Object.values(PLACES).flatMap(p => Object.values(p.states) as number[]));
    expect([...used].sort()).toEqual([1104, 1802, 1803, 1902, 1903, 2003, 2004, 2101, 2102, 2103, 2105, 2302, 2803, 2806, 3001, 3002, 3003, 3004, 6001, 6101, 6201]);
    for (const n of used) expect(known.has(n)).toBe(true);
  });
});
