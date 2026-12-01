import { describe, expect, it, vi } from 'vitest';
import { createClient } from './client';
import { SessionStore } from './session';
import { ApiError, errorMessage } from './errors';
import { parseSse } from './feed';
import { uuidv7 } from './uuid';

const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }; };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const UUID7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('api client', () => {
  it('sends bearer token and a uuid v7 Idempotency-Key on every write, none on a read', async () => {
    const store = new SessionStore(mem()); store.set({ token: 'tok', expires_at: '2026-01-01T00:00:00Z', staff_ref: 's', role: 'owner', name: null });
    const f = vi.fn(async () => json(200, { ok: 1 }));
    const c = createClient({ store, fetch: f as unknown as typeof fetch });
    await c.post('/v1/day-close', { a: 1 });
    await c.put('/v1/thing', { a: 1 });
    await c.get('/v1/exceptions', { kind: 3, cursor: null });
    const calls = f.mock.calls as unknown as Array<[string, RequestInit]>;
    for (const i of [0, 1]) {
      const h = calls[i]![1].headers as Record<string, string>;
      expect(h.authorization).toBe('Bearer tok');
      expect(h['idempotency-key']).toMatch(UUID7);
    }
    expect((calls[0]![1].headers as Record<string, string>)['idempotency-key']).not.toBe((calls[1]![1].headers as Record<string, string>)['idempotency-key']);
    expect((calls[2]![1].headers as Record<string, string>)['idempotency-key']).toBeUndefined();
    expect(calls[2]![0]).toBe('/v1/exceptions?kind=3');
  });

  it('401 on a signed-in call clears the session and calls onUnauthorized; a 401 from sign-in does not', async () => {
    const store = new SessionStore(mem()); store.set({ token: 'tok', expires_at: 'x', staff_ref: 's', role: null, name: null });
    const on = vi.fn();
    const f = vi.fn(async () => json(401, { error: { code: 'unauthorized', message: 'sign in again', details: {} } }));
    const c = createClient({ store, fetch: f as unknown as typeof fetch, onUnauthorized: on });
    await expect(c.get('/v1/exceptions')).rejects.toMatchObject({ status: 401, code: 'unauthorized' });
    expect(store.get()).toBeNull(); expect(on).toHaveBeenCalledTimes(1);

    const f2 = vi.fn(async () => json(401, { error: { code: 'bad_credentials', message: 'x', details: {} } }));
    const c2 = createClient({ store, fetch: f2 as unknown as typeof fetch, onUnauthorized: on });
    await expect(c2.signIn({ login_email: 'a@b.c', password: 'x' })).rejects.toBeInstanceOf(ApiError);
    expect(on).toHaveBeenCalledTimes(1);
    const h = (f2.mock.calls as unknown as Array<[string, RequestInit]>)[0]![1].headers as Record<string, string>;
    expect(h['idempotency-key']).toBeUndefined(); expect(h.authorization).toBeUndefined();
  });

  it('loadMe maps the server MeResponse (role_key) to the four-way role and the display name', async () => {
    for (const [role_key, want] of [['owner', 'owner'], ['ops_head', 'ops_head'], ['supervisor', 'supervisor'], ['technician', 'field_worker']] as const) {
      const store = new SessionStore(mem()); store.set({ token: 't', expires_at: 'x', staff_ref: 's', role: null, name: null });
      const c = createClient({ store, fetch: (async () => json(200, { staff_ref: 's', display_name: 'Pat', role_key, permission_keys: [], scope: { all: true } })) as unknown as typeof fetch });
      expect(await c.loadMe()).toMatchObject({ role: want, display_name: 'Pat' });
      expect(store.get()).toMatchObject({ role: want, name: 'Pat' });
    }
  });

  it('maps typed errors to messages and a network failure to code network', async () => {
    expect(errorMessage(new ApiError(401, 'bad_credentials', 'x'))).toMatch(/do not match/);
    expect(errorMessage(new ApiError(423, 'locked', 'x'))).toMatch(/locked/);
    expect(errorMessage(new ApiError(500, 'internal', 'x'))).toMatch(/server had a problem/);
    expect(errorMessage(new ApiError(409, 'no_show_not_possible', 'no_show_not_possible: the date is outside the assignment'))).toBe('No show not possible: the date is outside the assignment.');
    expect(errorMessage(new ApiError(422, 'schedule_not_active', 'schedule_not_active: f8ec9a87-cbd0-41a8-a10e-687cbc754eee'))).toBe('Schedule not active.');
    expect(errorMessage(new ApiError(409, 'http_409', 'request failed'))).toMatch(/changed since/);
    const c = createClient({ store: new SessionStore(mem()), fetch: (async () => { throw new TypeError('fail'); }) as unknown as typeof fetch });
    await expect(c.get('/v1/x')).rejects.toMatchObject({ code: 'network', status: 0 });
  });

  it('uuidv7 puts the time in the first 48 bits', () => {
    const id = uuidv7(0x0123456789ab, n => new Uint8Array(n));
    expect(id).toMatch(UUID7); expect(id.replace(/-/g, '').slice(0, 12)).toBe('0123456789ab');
  });

  it('parseSse splits frames, keeps the partial tail, ignores comments', () => {
    const p = parseSse(': connected\n\nid: 5\nevent: exception.raised\ndata: {"seq":5}\n\nevent: resync\ndata: {}\n\nid: 6\nda');
    expect(p.events.map(e => e.event)).toEqual(['exception.raised', 'resync']);
    expect(p.events[0]).toMatchObject({ id: '5', data: '{"seq":5}' });
    expect(p.rest).toBe('id: 6\nda');
  });
});
