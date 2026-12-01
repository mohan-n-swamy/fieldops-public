import { describe, expect, it } from 'vitest';
import type { LocationPointIn } from '@backend/shared/wire';
import { sendTrail, type SendStore } from './trailSend';
import { TRAIL_BATCH_MAX, trailBackoffMs } from './trailRules';

// An in-memory buffer with the same rules as trailStore: recorded_at is the key, oldest first, remove by key.
function fakeStore(n: number) {
  const rows = new Map<string, LocationPointIn>();
  const add = (i: number) => { const at = new Date(Date.UTC(2026, 10, 12, 0, 0, i)).toISOString(); rows.set(at, { recorded_at: at, lat_e6: 12_000_000 + i, lng_e6: 77_000_000, accuracy_m: 8 }); };
  for (let i = 0; i < n; i++) add(i);
  let state = { failures: 0, next_at: 0 }, last: { ok: boolean; status: number | null } | null = null, lease = 0, stop: string | null = null;
  const store: SendStore = {
    list: limit => [...rows.values()].sort((a, b) => a.recorded_at.localeCompare(b.recorded_at)).slice(0, limit),
    remove: ids => ids.forEach(i => rows.delete(i)),
    clear: () => rows.clear(),
    setServerStop: v => { stop = v; },
    lock: (now, until) => (lease > now ? false : (lease = until, true)),
    unlock: () => { lease = 0; },
    sendState: () => state,
    setSendState: s => { state = { failures: s.failures, next_at: s.next_at }; last = { ok: s.ok, status: s.status }; },
  };
  return { store, rows, add, get state() { return state; }, get last() { return last; }, get stop() { return stop; }, get lease() { return lease; } };
}
const ok = { status: 200, json: { code: 'ok', stored: 1, duplicate: 0, refused: 0, not_stored: 0, refused_points: [] } };

describe('trail buffer send', () => {
  it('sends oldest first in batches of at most 200 and empties the buffer', async () => {
    const f = fakeStore(450); const calls: string[][] = [];
    const out = await sendTrail(f.store, async b => { calls.push(b.points.map(p => p.recorded_at)); return ok; }, () => 1_000, false);
    expect(out).toBe('sent');
    expect(calls.map(c => c.length)).toEqual([200, 200, 50]);
    expect(calls.flat()).toEqual([...calls.flat()].sort());                 // in order
    expect(new Set(calls.flat()).size).toBe(450);                           // each point once
    expect(f.rows.size).toBe(0); expect(TRAIL_BATCH_MAX).toBe(200);
    expect(f.last).toEqual({ ok: true, status: 200 });
  });

  it('a failure mid-batch keeps that batch and everything after it, loses nothing, and backs off', async () => {
    const f = fakeStore(450); let n = 0; const seen: string[] = [];
    const out = await sendTrail(f.store, async b => { if (++n === 2) throw new Error('network'); b.points.forEach(p => seen.push(p.recorded_at)); return ok; }, () => 5_000, false);
    expect(out).toBe('retry');
    expect(f.rows.size).toBe(250);                                           // batch 1 went and was removed, 2 and 3 wait
    expect(f.state).toEqual({ failures: 1, next_at: 5_000 + trailBackoffMs(1) });
    expect(f.last).toEqual({ ok: false, status: null });
    expect(f.lease).toBe(0);                                                 // the lease is released on failure
    // the next try sends exactly the rest, no point twice
    const out2 = await sendTrail(f.store, async b => { b.points.forEach(p => seen.push(p.recorded_at)); return ok; }, () => 5_000 + trailBackoffMs(1), false);
    expect(out2).toBe('sent');
    expect(seen).toHaveLength(450); expect(new Set(seen).size).toBe(450);
    expect(f.state.failures).toBe(0);
  });

  it('waits out the backoff unless forced, and the wait grows with each failure', async () => {
    const f = fakeStore(3); let t = 0; let calls = 0;
    const down = async () => { calls++; return { status: 503, json: null }; };
    await sendTrail(f.store, down, () => t, false);                          // failure 1
    expect(await sendTrail(f.store, down, () => t + 29_999, false)).toBe('backoff');
    t = 30_000; await sendTrail(f.store, down, () => t, false);              // failure 2
    expect(f.state).toEqual({ failures: 2, next_at: 30_000 + 60_000 });
    expect(calls).toBe(2);
    await sendTrail(f.store, down, () => t + 1, true);                       // forced: a reconnect does not wait
    expect(calls).toBe(3); expect(f.rows.size).toBe(3);
  });

  it('401, 429 and 5xx keep the points; a 422 drops the batch; 200 with a refusal is final', async () => {
    for (const status of [401, 429, 500]) { const f = fakeStore(2); await sendTrail(f.store, async () => ({ status, json: null }), () => 0, true); expect(f.rows.size).toBe(2); }
    const bad = fakeStore(2); await sendTrail(bad.store, async () => ({ status: 422, json: { error: { code: 'invalid' } } }), () => 0, true); expect(bad.rows.size).toBe(0);
    const refused = fakeStore(2); await sendTrail(refused.store, async () => ({ status: 200, json: { code: 'ok', stored: 0, duplicate: 0, refused: 2, not_stored: 0, refused_points: [] } }), () => 0, true); expect(refused.rows.size).toBe(0);
  });

  it('a server stop code clears the buffer and records the stop', async () => {
    const f = fakeStore(5);
    expect(await sendTrail(f.store, async () => ({ status: 200, json: { code: 'consent_missing' } }), () => 0, true)).toBe('stopped');
    expect(f.rows.size).toBe(0); expect(f.stop).toBe('consent_missing');
  });

  it('a point added while a send is out is sent once, in the next batch, not lost', async () => {
    const f = fakeStore(3); const seen: string[] = [];
    await sendTrail(f.store, async b => { b.points.forEach(p => seen.push(p.recorded_at)); if (seen.length === 3) f.add(100); return ok; }, () => 0, true);
    expect(seen).toHaveLength(4); expect(new Set(seen).size).toBe(4); expect(f.rows.size).toBe(0);
  });

  it('two senders do not overlap: the lease holder sends, the other says busy', async () => {
    const f = fakeStore(3); let inner: string | null = null;
    await sendTrail(f.store, async () => { inner = await sendTrail(f.store, async () => ok, () => 10, true); return ok; }, () => 10, true);
    expect(inner).toBe('busy');
  });

  it('does nothing and keeps the state when the buffer is empty', async () => {
    const f = fakeStore(0);
    expect(await sendTrail(f.store, async () => { throw new Error('must not be called'); }, () => 0, true)).toBe('nothing');
    expect(f.last).toBeNull();
  });
});
