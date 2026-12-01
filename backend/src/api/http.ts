// Tiny router and dispatcher. No framework: one function in, one function out, so tests need no server.
// This folder is the HTTP shell over the rule-4 modules, not a module: it owns no table except api_idempotency.
import { createHash } from 'node:crypto';
import { canonicalJson } from '../modules/history/reconcile';
import type { ErrorEnvelope, Principal, Scope, Uuid } from '../shared/wire';
import type { Act, Ports, Session, Tx, TxKind } from './ports';
import { ROUTE_ROLES, isUuid, type PublicRouteId, type RouteId } from './rules';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details: Record<string, unknown> = {}) { super(message); }
}
export type ApiRes =
  | { status: number; body: unknown; headers?: Record<string, string> }
  | { status: 200; stream: (write: (chunk: string) => void) => () => void };   // returns its cleanup
export interface ApiReq {
  method: string; path: string; query: URLSearchParams; headers: Record<string, string | undefined>;
  readBody(limit: number): Promise<Buffer>;                                     // throws ApiError 413 past the limit
}
export interface Ctx {
  session: Session; principal: Principal; scope: Scope; act: Act; params: Record<string, string>; query: URLSearchParams;
  body: unknown; raw: Buffer | null; headers: Record<string, string | undefined>; tx: Tx;
}
export interface Route {
  id: RouteId; method: 'GET' | 'POST' | 'PUT'; pattern: string;
  body: 'none' | 'json' | 'bytes';
  deviceOnly: boolean;       // field-app token required
  idempotent: boolean;       // needs Idempotency-Key (every POST/PUT except E06, E07, E52; lld 8). Must use a write tx: dayledger, roster, identity or reporting.
  tx: TxKind | 'none';       // 'none': the port opens its own transactions (E06, E07) or none is needed (E39)
  secret?: string[];         // response keys never stored in api_idempotency (one-time tokens); an idempotent replay answers them as null
  run(c: Ctx): Promise<ApiRes>;
}
/** A route with no session (C03 sign-in, set password, activation, PIN unlock). No Idempotency-Key and no api_idempotency row: the body
 *  carries a password, a one-time token or a PIN verifier. One identity transaction: a RETURNED refusal commits (the failure count of a
 *  refused sign-in or unlock is kept), a thrown one rolls back. */
export interface PublicCtx { params: Record<string, string>; query: URLSearchParams; body: unknown; headers: Record<string, string | undefined>; tx: Tx }
export interface PublicRoute {
  id: PublicRouteId; method: 'POST'; pattern: string; public: true; body: 'json'; tx: 'identity';
  run(c: PublicCtx): Promise<ApiRes>;
}
export type AnyRoute = Route | PublicRoute;
/** Engineering limits, not business settings: the integrator passes them at start-up. There is no default. */
export interface Limits { json_bytes: number; media_bytes: number; heartbeat_s: number }

export function requireLimits(l: { json_bytes: number | null; media_bytes: number | null; heartbeat_s: number | null }): Limits {
  const pos = (n: number | null): n is number => n !== null && Number.isInteger(n) && n > 0;
  const miss = (Object.keys(l) as Array<keyof typeof l>).filter(k => !pos(l[k]));
  if (miss.length) throw new Error(`api limits not set: ${miss.join(', ')} must be positive integers. STOP: the integrator passes them; do not invent one.`);
  return l as Limits;
}

/** C02 CorrectionEventError (a correction dated before the staff member's role began): the caller's input is wrong, so 409, not 500. Matched by name: the API layer imports no module. */
const isNoRole = (e: unknown): e is Error => e instanceof Error && e.name === 'CorrectionEventError';
// A day-ledger read that finds no setting row in force on the asked date (a request dated before the org's settings begin): the date is the caller's input, so 422.
const isNoSetting = (e: unknown): e is Error => e instanceof Error && e.name === 'DayLedgerError' && (e as Error & { code?: string }).code === 'setting_missing';
export function errorRes(e: unknown): { status: number; body: ErrorEnvelope } {
  if (isNoSetting(e)) return { status: 422, body: { error: { code: 'date_before_settings', message: 'no setting was in force on that date', details: {} } } };
  if (isNoRole(e)) return { status: 409, body: { error: { code: 'no_role_in_force', message: 'no field role was in force for this staff member at that time', details: {} } } };
  if (e instanceof ApiError) return { status: e.status, body: { error: { code: e.code, message: e.message, details: e.details } } };
  return { status: 500, body: { error: { code: 'internal', message: 'internal error', details: {} } } };
}

function match(pattern: string, path: string): Record<string, string> | null {
  const a = pattern.split('/'), b = path.split('/');
  if (a.length !== b.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < a.length; i++) {
    if (a[i]!.startsWith(':')) { if (!b[i]) return null; params[a[i]!.slice(1)] = decodeURIComponent(b[i]!); }
    else if (a[i] !== b[i]) return null;
  }
  return params;
}

const NO_TX: Tx = { query: () => Promise.reject(new Error('this route has no transaction')) };

const WRITE_TX: ReadonlySet<string> = new Set(['dayledger', 'roster', 'identity', 'reporting', 'config', 'onboarding']);
const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

async function jsonBody(req: ApiReq, limit: number): Promise<unknown> {
  const buf = await req.readBody(limit);
  if (buf.length === 0) return undefined;
  try { return JSON.parse(buf.toString('utf8')); } catch { throw new ApiError(400, 'invalid_json', 'body is not valid JSON'); }
}

export function makeDispatcher(ports: Ports, routes: AnyRoute[], limits: Limits, onError: (e: unknown) => void) {
  for (const r of routes) if (!('public' in r) && r.idempotent && !WRITE_TX.has(r.tx)) throw new Error(`route ${r.id}: an idempotent route must run on a write connection (dayledger, roster, identity or reporting)`);
  return async function dispatch(req: ApiReq): Promise<ApiRes> {
    try {
      let route: AnyRoute | undefined, params: Record<string, string> = {};
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = match(r.pattern, req.path);
        if (m) { route = r; params = m; break; }
      }
      if (!route) throw new ApiError(404, 'not_found', 'no such route');
      if ('public' in route) { // no session: the route mints one, or sets the password one needs
        const p = route, body = await jsonBody(req, limits.json_bytes);
        return await ports.withTx(p.tx, tx => p.run({ params, query: req.query, body, headers: req.headers, tx }));
      }
      const session = await ports.authenticate(req.headers['authorization']);
      if (!session) throw new ApiError(401, 'unauthorized', 'sign in again');
      if (!ROUTE_ROLES[route.id].includes(session.role)) throw new ApiError(403, 'forbidden', 'this role may not call this');
      if (route.deviceOnly && !session.device_ref) throw new ApiError(403, 'forbidden', 'this call needs the field app');

      let body: unknown, raw: Buffer | null = null;
      if (route.body === 'json') body = await jsonBody(req, limits.json_bytes);
      else if (route.body === 'bytes') raw = await req.readBody(limits.media_bytes);

      const scope = await ports.scopeFor(session);
      const principal: Principal = { actor_id: session.staff_ref, actor_role: session.role, scope };
      const r = route;
      const run = (tx: Tx, request_id: Uuid | null) => r.run({
        session, principal, scope, params, query: req.query, body, raw, headers: req.headers, tx,
        act: { actor: session.staff_ref, actor_role: session.role, via: `api:${r.id}`, request_id },
      });
      if (r.tx === 'none') return await run(NO_TX, null);
      if (!r.idempotent) return await ports.withTx(r.tx, tx => run(tx, null));

      const key = req.headers['idempotency-key'];
      if (!isUuid(key)) throw new ApiError(400, 'idempotency_key_required', 'send Idempotency-Key: <uuid>');
      const hash = createHash('sha256').update(canonicalJson({ m: req.method, p: req.path, b: body ?? null })).digest();
      // The key row and the business write share one transaction: a failed request (any throw) stores nothing.
      return await ports.withTx(r.tx, async tx => {
        await tx.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`api:${key}:${session.staff_ref}`]);
        const prev = (await tx.query<{ request_hash: Buffer; response_status: number; response_body: unknown }>(
          'select request_hash, response_status, response_body from api_idempotency where idem_key = $1 and actor_ref = $2',
          [key, session.staff_ref])).rows[0];
        if (prev) {
          if (!hash.equals(Buffer.from(prev.request_hash))) throw new ApiError(422, 'idempotency_key_reused', 'this key was used for a different request');
          return { status: prev.response_status, body: prev.response_body, headers: { 'Idempotent-Replay': 'true' } };
        }
        const res = await run(tx, key);
        if (!('body' in res)) throw new Error(`route ${r.id} is idempotent and must return JSON`);
        // A refusal a handler RETURNS (not throws) commits what the module wrote but stores no key row, so a retry runs again.
        // Only E21 does this: C07 closeDay raises the unpaired exceptions it refuses on, and their ids must survive for the retry.
        if (res.status >= 300) return res;
        // A one-time token in the answer (link_token, activation_code) is never stored: the stored copy holds null in its place.
        const stored = r.secret && isObj(res.body) ? { ...res.body, ...Object.fromEntries(r.secret.map(k => [k, null])) } : res.body;
        await tx.query(
          'insert into api_idempotency (idem_key, actor_ref, route_id, request_hash, response_status, response_body, created_at) values ($1,$2,$3,$4,$5,$6,$7)',
          [key, session.staff_ref, r.id, hash, res.status, JSON.stringify(stored), ports.now()]);
        return res;
      });
    } catch (e) {
      if (!(e instanceof ApiError) && !isNoRole(e) && !isNoSetting(e)) onError(e);
      const r = errorRes(e);
      return { status: r.status, body: r.body };
    }
  };
}
