// The phone's HTTP client: base URL and timeout from the deploy inputs, bearer from the secure store, one retry, one renewal.
// It is a structural superset of C10 Ports.http (post, put), so C10 takes it with no adapter.
import type { Ports } from '../checkin';
import { PATH } from './api';
import type { SessionStore } from './providers';

export interface HttpRes { status: number; json: unknown }
type C10Http = Ports['http'];
export interface Http extends C10Http {
  get(path: string, query?: Record<string, string>): Promise<HttpRes>;
  post(path: string, body: unknown, headers?: Record<string, string>): Promise<HttpRes>;
  putJson(path: string, body: unknown, headers?: Record<string, string>): Promise<HttpRes>;   // E118: a JSON body (put() is the E07 bytes upload)
}
export interface HttpConfig {
  baseUrl: string;                 // deploy input EXPO_PUBLIC_API_BASE_URL, no default
  timeoutMs: number;               // deploy input EXPO_PUBLIC_HTTP_TIMEOUT_MS, no default (engineering limit, as C15 decision 10)
  fetch: typeof fetch;
  session: SessionStore;
  renew: () => Promise<boolean>;   // E51 with the PIN (compose.ts). false: no new session, the call stays 401
}

const RETRY_STATUS = [502, 503, 504];

export function makeHttp(c: HttpConfig): Http {
  async function once(method: string, path: string, body: unknown, headers: Record<string, string>): Promise<HttpRes> {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), c.timeoutMs);
    try {
      const h: Record<string, string> = { Accept: 'application/json', ...headers };
      const token = c.session.get()?.session_token;
      if (token) h.Authorization = `Bearer ${token}`;
      let payload: string | Uint8Array | undefined;
      if (body instanceof Uint8Array) { payload = body; h['Content-Type'] = 'application/octet-stream'; }
      else if (body !== undefined) { payload = JSON.stringify(body); h['Content-Type'] = 'application/json'; }
      const r = await c.fetch(c.baseUrl + path, { method, headers: h, body: payload as BodyInit | undefined, signal: ac.signal });
      const text = await r.text();
      let json: unknown = null;
      try { json = text ? JSON.parse(text) : null; } catch { json = null; }   // a non-JSON body (captive portal): C10 treats it as a failed try
      return { status: r.status, json };
    } finally { clearTimeout(timer); }
  }

  // One renewal at a time: two calls that hit 401 together share one PIN prompt and one E51.
  let renewing: Promise<boolean> | null = null;
  const renewOnce = () => (renewing ??= c.renew().finally(() => { renewing = null; }));

  // Retry once only where a repeat is safe: a GET, or a write that carries an Idempotency-Key. E06 and E07 are not retried
  // here: C10 owns their backoff and treats a throw as a network failure.
  async function call(method: string, path: string, body: unknown, headers: Record<string, string>): Promise<HttpRes> {
    const safe = method === 'GET' || 'Idempotency-Key' in headers;
    const used = c.session.get()?.session_token;
    let res: HttpRes;
    try { res = await once(method, path, body, headers); }
    catch (e) { if (!safe) throw e; res = await once(method, path, body, headers); }
    if (safe && RETRY_STATUS.includes(res.status)) res = await once(method, path, body, headers);
    if (res.status === 401 && path !== PATH.unlock && path !== PATH.activate) {
      const current = c.session.get()?.session_token;   // another call may have refreshed while this one was out
      if ((current !== undefined && current !== used) || await renewOnce()) res = await once(method, path, body, headers);
    }
    return res;
  }

  return {
    get: (path, query) => call('GET', query ? `${path}?${new URLSearchParams(query).toString()}` : path, undefined, {}),
    post: (path, body, headers = {}) => call('POST', path, body, headers),
    put: (path, body, headers) => call('PUT', path, body, headers),
    putJson: (path, body, headers = {}) => call('PUT', path, body, headers),
  };
}
