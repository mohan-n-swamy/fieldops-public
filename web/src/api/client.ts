import type { ApiRole, MeResponse, SessionIssued, SetPasswordBody, WebSignInBody } from '@backend/shared/wire';
import { ApiError, fromEnvelope } from './errors';
import { SessionStore } from './session';
import { uuidv7 } from './uuid';

export interface WebMe { staff_ref: string; role: ApiRole; display_name?: string | null }
export interface ReqOpts {
  query?: Record<string, string | number | boolean | null | undefined>;
  /** Reuse a key when retrying the SAME write, so the server answers the stored result. Default: a fresh uuid v7 per call. */
  key?: string;
  /** No bearer token and no Idempotency-Key (sign-in, set-password). */
  anon?: boolean;
  /** Writes that take no Idempotency-Key (E52 sign-out). */
  noKey?: boolean;
  signal?: AbortSignal;
}
export interface ClientOpts { base?: string; fetch?: typeof fetch; store?: SessionStore; onUnauthorized?: () => void; newKey?: () => string }

export function createClient(o: ClientOpts = {}) {
  const store = o.store ?? new SessionStore();
  const base = o.base ?? '';
  const doFetch = o.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const newKey = o.newKey ?? (() => uuidv7());

  async function request<T>(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown, opts: ReqOpts = {}): Promise<T> {
    const url = new URL(base + path, 'http://x');
    for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    const headers: Record<string, string> = { accept: 'application/json' };
    const token = opts.anon ? null : store.token();
    if (token) headers.authorization = 'Bearer ' + token;
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (method !== 'GET' && !opts.anon && !opts.noKey) headers['idempotency-key'] = opts.key ?? newKey();
    let res: Response;
    try {
      res = await doFetch(url.pathname + url.search, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: opts.signal });
    } catch (e) {
      if ((e as Error)?.name === 'AbortError') throw e;
      throw new ApiError(0, 'network', 'cannot reach the server');
    }
    const text = await res.text();
    let json: unknown = undefined;
    if (text) { try { json = JSON.parse(text); } catch { json = undefined; } }
    if (!res.ok) {
      const err = fromEnvelope(res.status, json);
      // A 401 on a signed-in call means the session is gone: drop it and send the user to sign-in. A 401 from sign-in itself is just a wrong password.
      if (res.status === 401 && !opts.anon) { store.clear(); o.onUnauthorized?.(); }
      throw err;
    }
    return json as T;
  }

  const api = {
    store, request,
    get: <T>(path: string, query?: ReqOpts['query'], opts?: ReqOpts) => request<T>('GET', path, undefined, { ...opts, query: { ...query, ...opts?.query } }),
    post: <T>(path: string, body?: unknown, opts?: ReqOpts) => request<T>('POST', path, body ?? {}, opts),
    put: <T>(path: string, body?: unknown, opts?: ReqOpts) => request<T>('PUT', path, body ?? {}, opts),
    /** E31. Stores the session, then reads who the caller is (role drives the rail). */
    async signIn(b: WebSignInBody): Promise<void> {
      const s = await request<SessionIssued>('POST', '/v1/auth/web/sign-in', b, { anon: true });
      store.set({ token: s.session_token, expires_at: s.expires_at, staff_ref: s.staff_ref, role: null, name: null });
      try { await api.loadMe(); } catch (e) { if (e instanceof ApiError && e.status === 401) throw e; /* a missing /v1/me leaves role null; the shell falls back to the narrowest rail */ }
    },
    /** E66 GET /v1/me answers MeResponse (role_key, display_name, permission_keys, scope). The role is the same one-line rule as the server's apiRoleOf. */
    async loadMe(): Promise<WebMe> {
      const m = await request<MeResponse>('GET', '/v1/me');
      const me: WebMe = { staff_ref: m.staff_ref, role: m.role_key === 'owner' || m.role_key === 'ops_head' || m.role_key === 'supervisor' ? m.role_key : 'field_worker', display_name: m.display_name };
      const cur = store.get(); if (cur) store.set({ ...cur, role: me.role, name: me.display_name ?? null });
      return me;
    },
    /** E50. */
    setPassword: (b: SetPasswordBody) => request<unknown>('POST', '/v1/auth/web/set-password', b, { anon: true }),
    /** E52. Clears the local session even when the server call fails. */
    async signOut(): Promise<void> {
      try { await request<unknown>('POST', '/v1/auth/sign-out', undefined, { noKey: true }); } catch { /* already signed out or offline */ } finally { store.clear(); }
    },
  };
  return api;
}
export type Client = ReturnType<typeof createClient>;

/** The app's one client. onUnauthorized is wired by AuthProvider. */
let onUnauth: () => void = () => {};
export const setUnauthorizedHandler = (f: () => void) => { onUnauth = f; };
export const api = createClient({ onUnauthorized: () => onUnauth() });
