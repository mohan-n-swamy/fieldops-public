import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, requireLimits, type ApiReq, type ApiRes } from '../src/api/http';
import { createServer } from '../src/api/server';

let open: ReturnType<typeof createServer> | null = null;
afterEach(async () => { await new Promise<void>(r => (open ? open.close(() => r()) : r())); open = null; });
async function start(dispatch: (r: ApiReq) => Promise<ApiRes>) {
  open = createServer(dispatch);
  await new Promise<void>(r => open!.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(open!.address() as AddressInfo).port}`;
}

describe('node adapter', () => {
  it('passes method, path, query and headers in, and the status, headers and JSON body out', async () => {
    const seen: any[] = [];
    const url = await start(async r => { seen.push([r.method, r.path, r.query.get('a'), r.headers['x-t']]); return { status: 201, body: { ok: 1 }, headers: { 'Idempotent-Replay': 'true' } }; });
    const res = await fetch(`${url}/v1/x?a=b`, { method: 'POST', headers: { 'x-t': 'z' }, body: 'hi' });
    expect(res.status).toBe(201);
    expect(res.headers.get('idempotent-replay')).toBe('true');
    expect(await res.json()).toEqual({ ok: 1 });
    expect(seen).toEqual([['POST', '/v1/x', 'b', 'z']]);
  });
  it('readBody past the limit is 413 body_too_large', async () => {
    const url = await start(async r => {
      try { await r.readBody(10); return { status: 200, body: {} }; }
      catch (e) { const a = e as ApiError; return { status: a.status, body: { code: a.code } }; }
    });
    const res = await fetch(`${url}/v1/x`, { method: 'POST', body: 'x'.repeat(5000) });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ code: 'body_too_large' });
  });
  it('a stream response is sent as text/event-stream and its cleanup runs when the client leaves', async () => {
    const cleanup = vi.fn();
    const url = await start(async () => ({ status: 200, stream: write => { write(': connected\n\n'); return cleanup; } }));
    const ac = new AbortController();
    const res = await fetch(`${url}/v1/feed`, { signal: ac.signal });
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    const reader = res.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(': connected\n\n');
    ac.abort();
    await vi.waitFor(() => expect(cleanup).toHaveBeenCalledTimes(1));
  });
});

describe('requireLimits', () => {
  it('names each unset limit and tells the integrator to STOP', () => {
    expect(() => requireLimits({ json_bytes: null, media_bytes: 5, heartbeat_s: 5 })).toThrow(/json_bytes/);
    expect(() => requireLimits({ json_bytes: 5, media_bytes: 0, heartbeat_s: null })).toThrow(/media_bytes, heartbeat_s/);
    expect(requireLimits({ json_bytes: 5, media_bytes: 9, heartbeat_s: 15 })).toEqual({ json_bytes: 5, media_bytes: 9, heartbeat_s: 15 });
  });
});
