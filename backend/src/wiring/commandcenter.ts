// C12 command center, mounted next to C09 (C12 DEPS: "C09 mounts the routes"; C09 has no slot for them, so the composition root does).
// C12 reads on duty and on break only through C08 getPresence and getCoverage (rule 9 item 6); its pool runs as fo_commandcenter.
import { ApiError, errorRes, type ApiReq, type ApiRes, type Ports } from '../api';
import {
  COMMAND_CENTER_ROUTES, createHub, getActivity, getLive, getOverview, getStaffDay, getStaffPresence, getStream, loadActivityAfter, maxEventSeq,
  withSnapshot, type Caller, type Deps as CcDeps, type Hub, type Pool as CcPool, type Queryable, type Reply,
} from '../modules/commandcenter';
import type { Uuid } from '../modules/platform';
import { withRole, type Pool } from './db';

const HANDLERS = { getOverview, getLive, getActivity, getStream, getStaffPresence, getStaffDay } as const;
const PREFIX = '/v1/command-center/';

/** C12's Pool: each connection runs as fo_commandcenter (SELECT only) for its whole session, and gives the role back on release. */
export function commandCenterPool(pool: Pool): CcPool {
  return {
    connect: async () => {
      const c = await pool.connect();
      await c.query(`select set_config('role', 'fo_commandcenter', false)`);
      return { query: c.query.bind(c) as Queryable['query'], release: () => { void c.query('reset role').catch(() => undefined).finally(() => c.release()); } };
    },
  };
}

/** C12's hub, started at the newest event_log row so a new subscriber gets only what happens next. */
export async function commandCenterHub(cc: CcPool): Promise<Hub> {
  const start = await withSnapshot(cc, maxEventSeq);
  return createHub((seq, limit) => withSnapshot(cc, (db) => loadActivityAfter(db, seq, limit)), start);
}

/** The C12 caller from the C09 session and C03 scope: posts in scope are the scope's posts plus every post of its branches. */
async function callerOf(pool: Pool, ports: Ports, authorization: string | undefined): Promise<Caller> {
  const s = await ports.authenticate(authorization);
  if (!s) throw new ApiError(401, 'unauthorized', 'sign in again');
  if (s.role === 'field_worker') throw new ApiError(403, 'forbidden', 'this role may not call this');
  const scope = await ports.scopeFor(s);
  if (scope.all) return { staff_ref: s.staff_ref, role: s.role, post_scope: 'all' };
  const posts = await withRole(pool, 'fo_reader', async (tx) => (await tx.query<{ post_id: Uuid }>(
    'select post_id from post where branch_ref = any($1::uuid[]) or post_id = any($2::uuid[]) order by post_id', [scope.branch_refs, scope.post_refs])).rows);
  return { staff_ref: s.staff_ref, role: s.role, post_scope: posts.map((p) => p.post_id) };
}

const toApi = (r: Reply): ApiRes => ('stream' in r
  ? { status: 200, stream: (write) => r.stream({ write, end: () => undefined }) }
  : { status: r.status, body: r.body });

/** One dispatcher for the process: /v1/command-center/* goes to C12, everything else to C09. */
export function withCommandCenter(pool: Pool, ports: Ports, deps: CcDeps, c09: (r: ApiReq) => Promise<ApiRes>, onError: (e: unknown) => void) {
  return async function dispatch(req: ApiReq): Promise<ApiRes> {
    if (!req.path.startsWith(PREFIX)) return c09(req);
    try {
      const route = COMMAND_CENTER_ROUTES.find((x) => x.method === req.method && x.path === req.path);
      if (!route) throw new ApiError(404, 'not_found', 'no such route');
      const caller = await callerOf(pool, ports, req.headers['authorization']);
      return toApi(await HANDLERS[route.handler](deps, caller, Object.fromEntries(req.query)));
    } catch (e) { // the same envelope and error report as C09's dispatcher
      if (!(e instanceof ApiError)) onError(e);
      const r = errorRes(e);
      return { status: r.status, body: r.body };
    }
  };
}

