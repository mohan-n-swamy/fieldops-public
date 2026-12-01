import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import { connect, fixtures, insertEvent, errCode, type Fx } from './helpers';
import { appendAudit } from '../src/modules/platform/audit';
import { appendEventLog } from '../src/modules/platform/eventlog';
import { enqueueOutbox } from '../src/modules/platform/outbox';
import { claimDue, markDispatched, markFailed } from '../src/modules/history/repo';
import { isStored, receiveMedia, systemActor, SystemActorMissing, type BlobStore } from '../src/modules/platform';
import { processBatch } from '../src/modules/history/service';
import { testDeps, wireEvent, passC, type Knobs } from './c02-fakes';

// DATABASE_URL: an EMPTY scratch database with every C01 migration (0001 to 0008) applied (see C01 COMMANDS). STOP if unset.
let c: Client;
let fx: Fx;
const actors = { sync: randomUUID(), check: randomUUID() };     // test input only
const device = randomUUID();
const knobs = (p: Partial<Knobs> = {}): Knobs => ({ group_c: passC, day_closed: false, period_exported: false, media_present: true,
  tolerance_ms: 5000, batch_max: null, ...p });
const batch = (events: any[]) => ({ device_ref: device, device_sent_at: '2026-11-12T03:30:01Z', schema_version: 1, events });
const auth = () => ({ device_ref: device, staff_ref: fx.staff });
const count = async (sql: string, p: unknown[] = []) => Number((await c.query(sql, p)).rows[0].n);

beforeAll(async () => { c = await connect(); });
afterAll(async () => { await c.end(); });
beforeEach(async () => { await c.query('begin'); fx = await fixtures(c); await c.query('set local role fo_attendance'); });
afterEach(async () => { await c.query('rollback'); });

describe('writers run in the caller transaction, as a module role', () => {
  it('appendAudit gives seq 1 then 2 per entity, as fo_attendance', async () => {
    const e = randomUUID();
    expect(await appendAudit(c, { entity_type: 20, entity_id: e, actor_id: actors.sync, actor_role: 'system', via: 'sync', reason_code: 2 })).toBe(1);
    expect(await appendAudit(c, { entity_type: 20, entity_id: e, actor_id: actors.check, actor_role: 'system', via: 'check', reason_code: 3 })).toBe(2);
  });
  it('the table CHECK refuses reason 5 without text', async () => {
    expect(await errCode(c, `insert into audit_entry(entity_type,entity_id,seq,at,actor_id,actor_role,via,reason_code) values(20,$1,1,now(),$2,'system','x',5)`,
      [randomUUID(), actors.sync])).toBe('23514');
  });
  it('appendEventLog returns an increasing event_seq', async () => {
    const a = await appendEventLog(c, { kind: 'attendance.received', entity_type: 20, entity_id: randomUUID(), actor_id: actors.sync, payload: { n: 1 } });
    const b = await appendEventLog(c, { kind: 'attendance.accepted', entity_type: 20, entity_id: randomUUID(), actor_id: actors.sync });
    expect(b).toBeGreaterThan(a);
  });
  it('enqueueOutbox is idempotent on dedupe_key', async () => {
    const o = { topic: 'notification.push', dedupe_key: 'k-' + randomUUID(), payload: { a: 1 }, created_by: actors.sync };
    expect((await enqueueOutbox(c, o)).inserted).toBe(true);
    expect(await enqueueOutbox(c, o)).toEqual({ outbox_id: null, inserted: false });
    expect(await count('select count(*) n from outbox where dedupe_key = $1', [o.dedupe_key])).toBe(1);
  });
  it('a business write and its audit row roll back together', async () => {
    await c.query('savepoint s');
    const id = randomUUID();
    await c.query('reset role'); await insertEvent(c, fx, id); await c.query('set local role fo_attendance');
    await appendAudit(c, { entity_type: 20, entity_id: id, actor_id: actors.sync, actor_role: 'system', via: 'sync', reason_code: 2 });
    await c.query('rollback to savepoint s');
    expect(await count('select (select count(*) from attendance_event where event_id = $1) + (select count(*) from audit_entry where entity_id = $1) n', [id])).toBe(0);
  });
});

describe('personal staff fields never reach history (rule 11 item 3)', () => {
  it('appendAudit stores a personal field as {"changed": true}; the C01 CHECK would refuse the value', async () => {
    const e = randomUUID();
    await appendAudit(c, { entity_type: 11, entity_id: e, actor_id: actors.sync, actor_role: 'system', via: 'test', reason_code: 1,
      changed_fields: { phone: { old: '9000000001', new: '9000000002' }, state: { old: 1103, new: 1104 } } });
    expect((await c.query('select changed_fields from audit_entry where entity_id = $1', [e])).rows[0].changed_fields)
      .toEqual({ phone: { changed: true }, state: { old: 1103, new: 1104 } });
    expect(await errCode(c, `insert into audit_entry (entity_type, entity_id, seq, at, actor_id, actor_role, via, reason_code, changed_fields)
      values (11, $1, 2, now(), $2, 'system', 'x', 1, '{"phone": {"old": "1", "new": "2"}}')`, [e, actors.sync])).toBe('23514');
  });
  it('appendEventLog masks a personal field in the payload', async () => {
    const e = randomUUID();
    await appendEventLog(c, { kind: 'staff.changed', entity_type: 11, entity_id: e, actor_id: actors.sync, payload: { legal_name: 'x', state: 1104 } });
    expect((await c.query('select payload from event_log where entity_id = $1', [e])).rows[0].payload).toEqual({ legal_name: { changed: true }, state: 1104 });
  });
});

describe('system actors and media receipt (rule 11 items 3 and 6)', () => {
  it('systemActor reads the seeded row by name and refuses a name with no row', async () => {
    const id = await systemActor(c, 'dayledger');
    expect(id).toBe((await c.query(`select actor_id from system_actor where name = 'dayledger'`)).rows[0].actor_id);
    await expect(systemActor(c, 'no_such_job' as never)).rejects.toBeInstanceOf(SystemActorMissing); // never an invented id
  });
  it('receiveMedia stores once as fo_history, isStored sees it, a repeat puts nothing, a bad hash stores nothing', async () => {
    await c.query('reset role'); await c.query('set local role fo_history');
    const put: string[] = [];
    const blobs: BlobStore = { put: async id => { put.push(id); return `test-store/${id}`; } };   // test stand-in for the storage vendor
    const bytes = Buffer.from('selfie bytes');
    const sha = createHash('sha256').update(bytes).digest('hex');
    const m = randomUUID();
    expect(await isStored(c, m)).toBe(false);
    expect(await receiveMedia(c, blobs, { media_id: m, staff_ref: fx.staff, sha256: sha, bytes })).toEqual({ media_id: m, state: 5002, stored_sha256: sha, matches: true });
    expect(await isStored(c, m)).toBe(true);
    expect(await receiveMedia(c, blobs, { media_id: m, staff_ref: fx.staff, sha256: sha, bytes })).toMatchObject({ state: 5002, matches: true });
    expect(put).toEqual([m]);
    const bad = randomUUID();
    expect(await receiveMedia(c, blobs, { media_id: bad, staff_ref: fx.staff, sha256: sha, bytes: Buffer.from('other') }))
      .toMatchObject({ media_id: bad, state: 5001, matches: false });
    expect(await isStored(c, bad)).toBe(false);
    expect(put).toEqual([m]);
  });
});

describe('outbox dispatcher, as fo_history', () => {
  async function seed(): Promise<string> {
    const r = await enqueueOutbox(c, { topic: 'notification.push', dedupe_key: 'd-' + randomUUID(), payload: {}, created_by: actors.sync });
    await c.query('reset role'); await c.query('set local role fo_history');
    return r.outbox_id!;
  }
  const state = async (id: string) => (await c.query('select state, attempts from outbox where outbox_id = $1', [id])).rows[0];
  it('claims a due row and marks it dispatched', async () => {
    const id = await seed();
    expect((await claimDue(c, 10)).map(r => r.outbox_id)).toContain(id);
    await markDispatched(c, id);
    expect((await state(id)).state).toBe(7202);
    expect((await claimDue(c, 10)).map(r => r.outbox_id)).not.toContain(id);
  });
  it('a failure with a retry time is failed, counted, and due again later', async () => {
    const id = await seed();
    await markFailed(c, id, 'boom', '2099-01-01T00:00:00Z');
    expect(await state(id)).toEqual({ state: 7203, attempts: 1 });
    expect((await claimDue(c, 10)).map(r => r.outbox_id)).not.toContain(id);
  });
  it('a failure with no retry time is parked', async () => {
    const id = await seed();
    await markFailed(c, id, 'boom', null);
    expect((await state(id)).state).toBe(7204);
  });
});

describe('processBatch against the frozen schema', () => {
  it('a new passing event is accepted at 2004 with sync and check history', async () => {
    const { deps, log } = testDeps(c, fx, knobs(), actors);
    const ev = wireEvent(fx, 1);
    const r = await processBatch(deps, auth(), batch([ev]));
    expect(r.results[0]).toMatchObject({ event_id: ev.event_id, status: 'accepted', state: 2004, duplicate: false });
    expect(r.ack_through_seq).toBe(1);
    expect((await c.query('select state, check_result, branch_ref from attendance_event where event_id = $1', [ev.event_id])).rows[0])
      .toEqual({ state: 2004, check_result: 1, branch_ref: fx.branch });
    const h = (await c.query('select seq, via, reason_code, from_state, to_state from audit_entry where entity_id = $1 order by seq', [ev.event_id])).rows;
    expect(h).toEqual([{ seq: 1, via: 'sync', reason_code: 2, from_state: null, to_state: 2002 }, { seq: 2, via: 'check', reason_code: 3, from_state: 2002, to_state: 2004 }]);
    expect(await count(`select count(*) n from event_log where entity_id = $1`, [ev.event_id])).toBe(2);
    expect(log.recomputed).toBe(1);
    expect(log.raised).toEqual([]);
  });
  it('a failing check lands at 2003 and raises kind 1', async () => {
    const { deps, log } = testDeps(c, fx, knobs({ group_c: { ...passC, check_result: 2, geo_inside: false, check_reasons: [1] } }), actors);
    const ev = wireEvent(fx, 1);
    const r = await processBatch(deps, auth(), batch([ev]));
    expect(r.results[0]).toMatchObject({ status: 'pending_approval', state: 2003, reasons: [1] });
    expect(log.raised.map(a => [a.kind, a.idempotency_key])).toEqual([[1, `sync:1:${ev.event_id}`]]);
    expect(log.recomputed).toBe(0);
  });
  it('sending the same batch again adds no row, no history, and says duplicate', async () => {
    const { deps } = testDeps(c, fx, knobs(), actors);
    const b = batch([wireEvent(fx, 1)]);
    await processBatch(deps, auth(), b);
    const before = await count(`select (select count(*) from audit_entry where entity_id = $1) + (select count(*) from event_log where entity_id = $1) n`, [b.events[0].event_id]);
    const again = await processBatch(deps, auth(), { ...b, events: [{ ...b.events[0], sync_attempts: 4 }] });   // a retry bumps sync_attempts only
    expect(again.results[0]).toMatchObject({ status: 'accepted', state: 2004, duplicate: true });
    expect(await count(`select count(*) n from attendance_event where event_id = $1`, [b.events[0].event_id])).toBe(1);
    expect(await count(`select (select count(*) from audit_entry where entity_id = $1) + (select count(*) from event_log where entity_id = $1) n`, [b.events[0].event_id])).toBe(before);
  });
  it('same event_id with a changed payload keeps the first write and raises kind 4', async () => {
    const { deps, log } = testDeps(c, fx, knobs(), actors);
    const ev = wireEvent(fx, 1);
    await processBatch(deps, auth(), batch([ev]));
    const r = await processBatch(deps, auth(), batch([{ ...ev, direction: 2 }]));
    expect(r.results[0]).toMatchObject({ duplicate: true, state: 2004 });
    expect((await c.query('select direction from attendance_event where event_id = $1', [ev.event_id])).rows[0].direction).toBe(1);
    expect(log.raised.map(a => a.kind)).toEqual([4]);
  });
  it('same device_seq under a new event_id stores both and raises kind 4', async () => {
    const { deps, log } = testDeps(c, fx, knobs(), actors);
    const a = wireEvent(fx, 1), b = wireEvent(fx, 1);
    const r = await processBatch(deps, auth(), batch([a, b]));
    expect(r.results.map(x => x.status)).toEqual(['accepted', 'accepted']);
    expect(await count('select count(*) n from attendance_event where device_ref = $1', [device])).toBe(2);
    expect(log.raised.filter(x => x.kind === 4).map(x => x.source_ref)).toEqual([b.event_id]);
  });
  it('a break event (direction 3) is stored', async () => {
    const { deps } = testDeps(c, fx, knobs(), actors);
    const r = await processBatch(deps, auth(), batch([wireEvent(fx, 1, { direction: 3 })]));
    expect(r.results[0].status).toBe('accepted');
  });
  it('late after day close: stored and checked, kind 5, adjustment history, no recompute', async () => {
    const { deps, log } = testDeps(c, fx, knobs({ day_closed: true }), actors);
    const ev = wireEvent(fx, 1);
    const r = await processBatch(deps, auth(), batch([ev]));
    expect(r.results[0]).toMatchObject({ status: 'accepted', state: 2004 });
    expect(log.raised.map(a => a.kind)).toEqual([5]);
    expect(log.recomputed).toBe(0);
    const h = (await c.query('select reason_code, reason_text from audit_entry where entity_id = $1 and reason_code = 12', [ev.event_id])).rows;
    expect(h).toEqual([{ reason_code: 12, reason_text: 'event arrived after day close' }]);
    expect(await count(`select count(*) n from event_log where entity_id = $1 and kind = 'attendance.adjustment'`, [ev.event_id])).toBe(1);
  });
  it('late after export says so in the history text', async () => {
    const { deps } = testDeps(c, fx, knobs({ day_closed: true, period_exported: true }), actors);
    const ev = wireEvent(fx, 1);
    await processBatch(deps, auth(), batch([ev]));
    expect((await c.query('select reason_text from audit_entry where entity_id = $1 and reason_code = 12', [ev.event_id])).rows[0].reason_text)
      .toBe('event arrived after the period was exported');
  });
  it('a selfie that has not arrived leaves the event at 2002 and asks for the media', async () => {
    const { deps } = testDeps(c, fx, knobs({ media_present: false }), actors);
    const media = randomUUID();
    const r = await processBatch(deps, auth(), batch([wireEvent(fx, 1, { method: 2, selfie_media_ref: media })]));
    expect(r.results[0]).toMatchObject({ status: 'received_awaiting_media', state: 2002 });
    expect(r.media_needed).toEqual([media]);
  });
  it('tolerance not set flags clock skew and does not move effective_at', async () => {
    const { deps } = testDeps(c, fx, knobs({ tolerance_ms: null }), actors);
    const ev = wireEvent(fx, 1);
    await processBatch(deps, auth(), batch([ev]));
    const row = (await c.query('select clock_skew, clock_offset_ms, effective_at = occurred_at as same from attendance_event where event_id = $1', [ev.event_id])).rows[0];
    expect(row).toEqual({ clock_skew: true, clock_offset_ms: null, same: true });
  });
  it('an unknown post, an unknown schedule and a malformed event are rejected, nothing stored, batch goes on', async () => {
    const { deps } = testDeps(c, fx, knobs(), actors);
    const good = wireEvent(fx, 3);
    const r = await processBatch(deps, auth(), batch([
      wireEvent(fx, 1, { post_ref: randomUUID() }), wireEvent(fx, 2, { schedule_ref: randomUUID() }), good, { ...wireEvent(fx, 4), direction: 9 }]));
    expect(r.results.map(x => x.code ?? x.status)).toEqual(['unknown_post', 'unknown_ref', 'accepted', 'bad_direction']);
    expect(await count('select count(*) n from attendance_event where device_ref = $1', [device])).toBe(1);
  });
  it('a batch for another device is rejected', async () => {
    const { deps } = testDeps(c, fx, knobs(), actors);
    const r = await processBatch(deps, auth(), { ...batch([wireEvent(fx, 1)]), device_ref: randomUUID() });
    expect(r.results[0]).toMatchObject({ status: 'rejected_invalid', code: 'device_mismatch' });
  });
  it('sync_batch_max answers only the first events, in device_seq order', async () => {
    const { deps } = testDeps(c, fx, knobs({ batch_max: 2 }), actors);
    const r = await processBatch(deps, auth(), batch([wireEvent(fx, 3), wireEvent(fx, 1), wireEvent(fx, 2)]));
    expect(r.results).toHaveLength(2);
    expect(r.ack_through_seq).toBe(2);
  });
  it('ack_through_seq stops at a gap', async () => {
    const { deps } = testDeps(c, fx, knobs(), actors);
    const r = await processBatch(deps, auth(), batch([wireEvent(fx, 1), wireEvent(fx, 2), wireEvent(fx, 4)]));
    expect(r.ack_through_seq).toBe(2);
  });
});
