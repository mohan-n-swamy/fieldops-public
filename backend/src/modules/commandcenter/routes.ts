// Framework-free handlers. C15 mounts them (method, path, handler; BACKEND-CONTRACT rule 13 item 2). They read through a Pool and write nothing.
// Endpoint ids E41 to E46 are new: lld 8.1 stops at E37, and E38 and E39 are taken by C09 (coverage read, SSE feed).
import { buildLive, buildOverview, buildStaffDay, staffPresence } from './service';
import { loadActivity, loadDayIntervals, loadSnapshot, loadStaffStates, findPosts, withSnapshot } from './repo';
import { sseFrame, type Hub, type Sink } from './feed';
import type { ActivityRow, Caller, Pool, ScopeLabel, ScopeQuery } from './types';

export interface Deps { pool: Pool; now: () => Date; hub?: Hub }
export type Reply = { status: number; body: unknown } | { status: 200; stream: (sink: Sink) => () => void };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Page size is an engineering limit, not a business setting. */
export const ACTIVITY_LIMIT = { default: 50, max: 200 } as const;
/** Staff ids in one E45 call: one page of the users list (ADM-03). An engineering limit. */
export const STAFF_PRESENCE_MAX = 200;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const err = (status: number, code: string): Reply => ({ status, body: { error: code } });

export const COMMAND_CENTER_ROUTES = [
  { id: 'E41', method: 'GET', path: '/v1/command-center/overview', handler: 'getOverview' },
  { id: 'E42', method: 'GET', path: '/v1/command-center/live', handler: 'getLive' },
  { id: 'E43', method: 'GET', path: '/v1/command-center/activity', handler: 'getActivity' },
  { id: 'E44', method: 'GET', path: '/v1/command-center/stream', handler: 'getStream' },
  { id: 'E45', method: 'GET', path: '/v1/command-center/staff-presence', handler: 'getStaffPresence' },
  { id: 'E46', method: 'GET', path: '/v1/command-center/staff-day', handler: 'getStaffDay' },
] as const;

function parseScope(q: Record<string, string | undefined>): ScopeQuery | null {
  const out: ScopeQuery = {};
  for (const k of ['region_ref', 'branch_ref', 'post_ref'] as const) {
    const v = q[k]; if (v === undefined || v === '') continue;
    if (!UUID.test(v)) return null; out[k] = v;
  }
  return out;
}
const allowed = (c: Caller) => c.role === 'owner' || c.role === 'ops_head' || c.role === 'supervisor';

async function scoped<T>(deps: Deps, caller: Caller, q: Record<string, string | undefined>,
  run: (db: import('./types').Queryable, posts: import('./types').PostRow[], scope: ScopeLabel, as_of: string) => Promise<T>): Promise<Reply | { value: T }> {
  if (!allowed(caller)) return err(403, 'forbidden');
  const sq = parseScope(q); if (!sq) return err(422, 'bad_query'); // checked before the database is touched
  const as_of = deps.now().toISOString();
  try {
    return await withSnapshot(deps.pool, async db => {
      const f = await findPosts(db, caller, sq);
      if (!f.ok) return err(404, f.code);
      return { value: await run(db, f.posts, f.scope, as_of) };
    });
  } catch { return err(503, 'board_unavailable'); } // a failed read is never shown as zero
}

export async function getOverview(deps: Deps, caller: Caller, q: Record<string, string | undefined>): Promise<Reply> {
  const r = await scoped(deps, caller, q, async (db, posts, scope, as_of) => buildOverview(await loadSnapshot(db, posts, as_of), scope));
  return 'value' in r ? { status: 200, body: r.value } : r;
}
export async function getLive(deps: Deps, caller: Caller, q: Record<string, string | undefined>): Promise<Reply> {
  const r = await scoped(deps, caller, q, async (db, posts, scope, as_of) => buildLive(await loadSnapshot(db, posts, as_of), scope));
  return 'value' in r ? { status: 200, body: r.value } : r;
}

/** Newest first. `after` returns only rows newer than that event_seq. `cursor` in the reply is the highest event_seq seen, to pass back as `after`. */
export async function getActivity(deps: Deps, caller: Caller, q: Record<string, string | undefined>): Promise<Reply> {
  const lim = q.limit === undefined ? ACTIVITY_LIMIT.default : Number(q.limit);
  const after = q.after === undefined ? null : Number(q.after);
  const before = q.before === undefined ? null : Number(q.before);
  const instant = (s: string | undefined) => (s === undefined ? null : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(s) && !Number.isNaN(Date.parse(s)) ? s : false);
  const from = instant(q.from), to = instant(q.to);
  if (!Number.isInteger(lim) || lim < 1 || lim > ACTIVITY_LIMIT.max || (after !== null && (!Number.isInteger(after) || after < 0)) || (before !== null && (!Number.isInteger(before) || before < 0)) || from === false || to === false) return err(422, 'bad_query');
  const r = await scoped(deps, caller, q, async (db, posts, scope) => {
    const { items, total } = await loadActivity(db, posts.map(p => p.post_id), [...new Set(posts.map(p => p.branch_ref))], after, lim, { before, from, to });
    return { scope, items, cursor: items.length ? items[0].event_seq : after, total };
  });
  return 'value' in r ? { status: 200, body: r.value } : r;
}

/** K10, E45: `staff_refs` (comma separated, at most 200) to one presence code each, cut to the caller's posts (a staff with no shift in scope reads 7106). */
export async function getStaffPresence(deps: Deps, caller: Caller, q: Record<string, string | undefined>): Promise<Reply> {
  const ids = (q.staff_refs ?? '').split(',').filter(x => x !== '');
  if (ids.length === 0 || ids.length > STAFF_PRESENCE_MAX || !ids.every(x => UUID.test(x))) return err(422, 'bad_query');
  const r = await scoped(deps, caller, q, async (db, posts, scope, as_of) => {
    const staff = await loadStaffStates(db, ids);
    return { as_of, scope, items: staffPresence(await loadSnapshot(db, posts, as_of), staff) };
  });
  return 'value' in r ? { status: 200, body: r.value } : r;
}

/** K09, E46: login, logout and duration of one staff member's work date at posts in scope; figures with no slice-1 source are named, not zero. */
export async function getStaffDay(deps: Deps, caller: Caller, q: Record<string, string | undefined>): Promise<Reply> {
  if (!q.staff_ref || !UUID.test(q.staff_ref) || !q.work_date || !DATE.test(q.work_date)) return err(422, 'bad_query');
  const staff_ref = q.staff_ref, work_date = q.work_date;
  const r = await scoped(deps, caller, q, async (db, posts, scope, as_of) =>
    ({ scope, ...buildStaffDay(staff_ref, work_date, as_of, await loadDayIntervals(db, staff_ref, work_date, posts.map(p => p.post_id))) }));
  return 'value' in r ? { status: 200, body: r.value } : r;
}

/** Server-Sent Events. The client gets `activity` lines in scope, `board` (re-read E41/E42) and `reset` (re-read everything). */
export async function getStream(deps: Deps, caller: Caller, q: Record<string, string | undefined>): Promise<Reply> {
  if (!deps.hub) return err(503, 'board_unavailable');
  const hub = deps.hub;
  const r = await scoped(deps, caller, q, async (_db, posts) => ({ posts: new Set(posts.map(p => p.post_id)), branches: new Set(posts.map(p => p.branch_ref)) }));
  if (!('value' in r)) return r;
  const sub = r.value;
  return { status: 200, stream: (sink: Sink) => { sink.write(sseFrame('hello', { cursor: hub.cursor() })); return hub.subscribe(sub, sink); } };
}
