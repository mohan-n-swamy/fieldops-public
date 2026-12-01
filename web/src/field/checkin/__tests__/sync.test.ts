import { describe, expect, it } from 'vitest';
import { ATTENDANCE_EVENT_STATE as ES } from '@backend/shared/state-codes';
import { runSync, syncAll, syncOnce, uploadMedia } from '../sync';
import { U, makePorts, row } from './kit';

const ok = (results: any[], ack = 0) => async () => ({ status: 200, json: { server_now: '', results, ack_through_seq: ack } });
const res = (seq: number, status: string, state: number | null, extra: object = {}) => ({ event_id: U(1000 + seq), status, state, duplicate: false, reasons: [], ...extra });

describe('syncOnce', () => {
  it('sends nothing and says which setting is missing when sync_batch_max is unset', async () => {
    const f = makePorts({ settings: {} }); f.rows.push(row(42, 1));
    expect(await syncOnce(f.p)).toEqual({ status: 'setting_missing', missing: ['sync_batch_max'] });
    expect(f.calls.post).toHaveLength(0);
    expect(f.rows[0]!.status).toBe('pending');
  });
  it('is idle with an empty queue', async () => { expect(await syncOnce(makePorts().p)).toEqual({ status: 'idle' }); });
  it('sends payloads exactly as stored, ascending, capped at the batch max', async () => {
    const f = makePorts({ postImpl: ok([res(42, 'accepted', ES.accepted), res(43, 'accepted', ES.accepted)], 43) });
    f.rows.push(row(44, 1), row(42, 1), row(43, 2));
    const o = await syncOnce(f.p);
    const body = f.calls.post[0]!.body;
    expect(body.events.map((e: any) => e.device_seq)).toEqual([42, 43]);
    expect(body.events[0]).toEqual(row(42, 1).payload);
    expect(body).toMatchObject({ device_ref: U(6), schema_version: 1, pin_failures_since_last: 0 });
    expect(o).toMatchObject({ status: 'sent', sent: 2, moved: 2, remaining: 1, ack_through_seq: 43 });
  });
  it('marks accepted, pending_approval and awaiting_media rows acked with the server state', async () => {
    const f = makePorts({ postImpl: ok([res(42, 'accepted', ES.accepted), res(43, 'pending_approval', ES.pending_approval, { reasons: [1, 8] })]) });
    f.rows.push(row(42, 1), row(43, 2));
    await syncOnce(f.p);
    expect(f.rows.map(r => [r.status, r.last_result?.state])).toEqual([['acked', ES.accepted], ['acked', ES.pending_approval]]);
    expect(f.rows[1]!.last_result?.reasons).toEqual([1, 8]);
  });
  it('parks a rejected_invalid row with its code and never resends it', async () => {
    const f = makePorts({ postImpl: ok([res(42, 'rejected_invalid', null, { code: 'bad_direction' })]) });
    f.rows.push(row(42, 1));
    const o = await syncOnce(f.p);
    expect(f.rows[0]).toMatchObject({ status: 'parked', last_result: { code: 'bad_direction' } });
    expect(o).toMatchObject({ parked: 1 });
    expect(await syncOnce(f.p)).toEqual({ status: 'idle' });
  });
  it('a network error leaves the row pending, counts the attempt, and returns the backoff', async () => {
    const f = makePorts({ postImpl: async () => { throw new Error('offline'); } });
    f.rows.push(row(42, 1));
    expect(await syncOnce(f.p)).toEqual({ status: 'retry_later', reason: 'network', next_delay_ms: 10 });
    expect(f.rows[0]).toMatchObject({ status: 'pending', attempts: 1 });
  });
  it('a 5xx leaves the row pending', async () => {
    const f = makePorts({ postImpl: async () => ({ status: 503, json: null }) });
    f.rows.push(row(42, 1));
    expect(await syncOnce(f.p)).toMatchObject({ status: 'retry_later', reason: 'server_error' });
    expect(f.rows[0]!.status).toBe('pending');
  });
  it('a 401 stops, keeps the outbox, and asks to sign in', async () => {
    const f = makePorts({ postImpl: async () => ({ status: 401, json: null }) });
    f.rows.push(row(42, 1));
    expect(await syncOnce(f.p)).toEqual({ status: 'auth_required' });
    expect(f.rows[0]!.status).toBe('pending');
  });
  it('an unset backoff gives next_delay_ms null', async () => {
    const f = makePorts({ settings: { sync_batch_max: 2 }, postImpl: async () => { throw new Error('x'); } });
    f.rows.push(row(42, 1));
    expect(await syncOnce(f.p)).toMatchObject({ next_delay_ms: null });
  });
  it('a row the server did not answer goes back to pending', async () => {
    const f = makePorts({ postImpl: ok([res(42, 'accepted', ES.accepted)]) });
    f.rows.push(row(42, 1), row(43, 2));
    const o = await syncOnce(f.p);
    expect(f.rows[1]!.status).toBe('pending');
    expect(o).toMatchObject({ moved: 1 });
  });
  it('a row stuck inflight after an app kill is sent again with the same event_id', async () => {
    const f = makePorts({ postImpl: ok([res(42, 'accepted', ES.accepted)]) });
    f.rows.push(row(42, 1, { status: 'inflight', attempts: 1 }));
    await syncOnce(f.p);
    expect(f.calls.post[0]!.body.events[0]!.event_id).toBe(U(1042));
    expect(f.rows[0]).toMatchObject({ status: 'acked', attempts: 2 });
  });
  it('after a good sync, drops rows acked earlier and counted, keeps rows still waiting on a manager', async () => {
    const f = makePorts({ postImpl: ok([res(44, 'accepted', ES.accepted)]) });
    f.rows.push(
      row(41, 1, { status: 'acked', last_result: { status: 'accepted', state: ES.accepted, reasons: [] } }),
      row(42, 1, { status: 'acked', last_result: { status: 'pending_approval', state: ES.pending_approval, reasons: [1] } }),
      row(44, 2));
    await syncOnce(f.p);
    expect(f.rows.map(r => r.device_seq)).toEqual([42, 44]);
  });
  it('a stored later event retires an older row waiting on a manager', async () => {
    const f = makePorts({ postImpl: ok([res(41, 'accepted', ES.accepted)], 41) });
    f.rows.push(row(40, 1, { status: 'acked', last_result: { status: 'pending_approval', state: ES.pending_approval, reasons: [1] } }), row(41, 2));
    await syncOnce(f.p);
    expect(f.rows.map(r => r.device_seq)).toEqual([41]);
  });
  it('a 200 that is not our API leaves rows pending and retries later', async () => {
    const f = makePorts({ postImpl: async () => ({ status: 200, json: '<html>sign in to wifi</html>' }) });
    f.rows.push(row(42, 1));
    expect(await syncOnce(f.p)).toMatchObject({ status: 'retry_later', reason: 'server_error' });
    expect(f.rows[0]!.status).toBe('pending');
  });
  it('reports pin failures and then clears only what it sent', async () => {
    const f = makePorts({ postImpl: ok([res(42, 'accepted', ES.accepted)]) });
    f.pin.failures = 2; f.rows.push(row(42, 1));
    await syncOnce(f.p);
    expect(f.calls.post[0]!.body.pin_failures_since_last).toBe(2);
    expect(f.pin.failures).toBe(0);
  });
  it('keeps the pin failure count when the sync fails', async () => {
    const f = makePorts({ postImpl: async () => { throw new Error('x'); } });
    f.pin.failures = 2; f.rows.push(row(42, 1));
    await syncOnce(f.p);
    expect(f.pin.failures).toBe(2);
  });
});

describe('syncAll', () => {
  it('keeps sending until the queue is empty', async () => {
    const f = makePorts({ postImpl: async (_p, b) => ({ status: 200, json: { server_now: '', ack_through_seq: 0, results: b.events.map((e: any) => ({ event_id: e.event_id, status: 'accepted', state: ES.accepted, reasons: [] })) } }) });
    f.rows.push(row(42, 1), row(43, 2), row(44, 1));
    const o = await syncAll(f.p);
    expect(f.calls.post).toHaveLength(2);
    expect(o).toMatchObject({ status: 'sent', remaining: 0 });
    expect(f.rows.every(r => r.status === 'acked')).toBe(true);
  });
  it('stops when a pass moves nothing', async () => {
    const f = makePorts({ postImpl: ok([]) });
    f.rows.push(row(42, 1));
    await syncAll(f.p);
    expect(f.calls.post).toHaveLength(1);
  });
});

describe('uploadMedia', () => {
  const media = (over = {}) => ({ media_id: U(60), event_id: U(1042), path: 'p', sha256: 'aa', attempts: 0, status: 'pending' as const, ...over });
  it('uploads with the sha header, deletes the file and the row on matches:true', async () => {
    const f = makePorts({ files: { p: 'aa' } }); f.media.push(media());
    expect(await uploadMedia(f.p)).toEqual({ status: 'done', uploaded: 1, parked: 0 });
    expect(f.calls.put[0]).toEqual({ path: `/v1/media/${U(60)}`, headers: { 'X-Content-SHA256': 'aa' } });
    expect(f.calls.removed).toEqual(['p']);
    expect(f.media).toHaveLength(0);
  });
  it('parks media when the server hash does not match', async () => {
    const f = makePorts({ files: { p: 'aa' }, putImpl: async () => ({ status: 200, json: { matches: false } }) }); f.media.push(media());
    expect(await uploadMedia(f.p)).toMatchObject({ parked: 1 });
    expect(f.media[0]!.status).toBe('parked');
    expect(f.calls.removed).toEqual([]);
  });
  it('parks media when the file is gone or its hash changed, without calling the server', async () => {
    const f = makePorts({ files: { p: 'bb' } }); f.media.push(media(), media({ media_id: U(61), path: 'gone' }));
    expect(await uploadMedia(f.p)).toMatchObject({ uploaded: 0, parked: 2 });
    expect(f.calls.put).toHaveLength(0);
  });
  it('a network error keeps the media pending and stops', async () => {
    const f = makePorts({ files: { p: 'aa' }, putImpl: async () => { throw new Error('x'); } }); f.media.push(media());
    expect(await uploadMedia(f.p)).toEqual({ status: 'retry_later' });
    expect(f.media[0]!.status).toBe('pending');
  });
});

describe('runSync', () => {
  it('sends events first, then media', async () => {
    const f = makePorts({ files: { p: 'aa' }, postImpl: ok([res(42, 'received_awaiting_media', ES.received)]) });
    f.rows.push(row(42, 1)); f.media.push({ media_id: U(60), event_id: U(1042), path: 'p', sha256: 'aa', attempts: 0, status: 'pending' });
    const r = await runSync(f.p);
    expect(r.events).toMatchObject({ status: 'sent' });
    expect(r.media).toMatchObject({ status: 'done', uploaded: 1 });
  });
  it('does not touch media when the setting is missing', async () => {
    const f = makePorts({ settings: {}, files: { p: 'aa' } }); f.rows.push(row(42, 1));
    f.media.push({ media_id: U(60), event_id: U(1042), path: 'p', sha256: 'aa', attempts: 0, status: 'pending' });
    const r = await runSync(f.p);
    expect(r.events.status).toBe('setting_missing');
    expect(f.calls.put).toHaveLength(0);
  });
});
