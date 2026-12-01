// Needs DATABASE_URL: a scratch database with C01 migrations 0001 to 0008 applied (0007_s1_support.sql holds
// api_idempotency and the event_log feed trigger this spec requests). This test creates no table.
import type { Client } from 'pg';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asOwner, bindRoster, bindToday, makeWithTx, settingNumberAt } from '../src/api/bind';
import { appendAudit } from '../src/modules/platform/audit';
import { FEED_CHANNEL, parseFeed } from '../src/api/feed';
import { SETTING_PROVENANCE, SETTING_SCOPE, SETTING_STATE } from '../src/shared/state-codes';
import { appendEventLog } from '../src/modules/platform/eventlog';
import { connect, errCode, fixtures } from './helpers';
import { makeKit } from './c09-testkit';

let c: Client;
const got: string[] = [];
beforeAll(async () => {
  c = await connect();
  const t = await c.query(`select to_regclass('public.api_idempotency') as t`);
  if (!t.rows[0].t) throw new Error('STOP: api_idempotency is missing. C01 migration 0007_s1_support.sql is not applied.');
  c.on('notification', m => { if (m.channel === FEED_CHANNEL && m.payload) got.push(m.payload); });
  await c.query(`listen ${FEED_CHANNEL}`);
});
afterAll(async () => { await c?.end(); });

// The real binder over one test connection: begin, set the owner role, commit, or roll back on any throw.
const withTx = makeWithTx(async () => ({ query: (sql: string, p?: unknown[]) => c.query(sql, p as any[]) as any, release: () => undefined }));
const who = async (tx: { query: (s: string) => Promise<{ rows: any[] }> }) => (await tx.query('select current_user as r')).rows[0].r as string;

describe('api_idempotency (C01 0007)', () => {
  it('fo_dayledger stores the answer once, replays it, and refuses the key for another body', async () => {
    const key = randomUUID();
    const body = { staff_ref: '00000000-0000-4000-8000-000000000001', kind: 2, proposed_value: { effective_at: '2026-11-12T13:02:00Z' }, reason_code: 14, reason_text: 'forgot' };
    const { call, ports } = makeKit({ withTx } as any);
    const a = await call('POST', '/v1/corrections', { token: 'Bearer worker', key, body });
    const b = await call('POST', '/v1/corrections', { token: 'Bearer worker', key, body });
    const d = await call('POST', '/v1/corrections', { token: 'Bearer worker', key, body: { ...body, reason_text: 'other' } });
    expect([a.status, b.status, d.status]).toEqual([201, 201, 422]);
    expect(b.body).toEqual(a.body);
    expect(ports.corrections.create).toHaveBeenCalledTimes(1);
    expect((await c.query('select count(*)::int as n from api_idempotency where idem_key = $1', [key])).rows[0].n).toBe(1);
  });
  it('no module role may update or delete a key row', async () => {
    await c.query('begin');
    try {
      await c.query('set local role fo_dayledger');
      expect(await errCode(c, 'update api_idempotency set response_status = 200')).toBe('42501');
      expect(await errCode(c, 'delete from api_idempotency')).toBe('42501');
    } finally { await c.query('rollback'); }
  });
});

describe('bind.ts: one transaction, each port as its owner role (rule 3, rule 11)', () => {
  it('starts as the TxKind role, asOwner switches to fo_attendance and back, and a throw rolls back the writes of both roles', async () => {
    const key = randomUUID(), id = randomUUID();
    const seen: string[] = [];
    const attendanceWrite = asOwner('attendance', async (tx, entity_id: string) => {
      seen.push(await who(tx));
      await appendEventLog(tx, { kind: 'attendance.accepted', entity_type: 20, entity_id, actor_id: randomUUID() }); // as fo_attendance
    });
    await expect(withTx('dayledger', async tx => {
      seen.push(await who(tx));
      await tx.query(`insert into api_idempotency (idem_key, actor_ref, route_id, request_hash, response_status, response_body, created_at)
                      values ($1, $1, 'E18', decode(repeat('00', 32), 'hex'), 200, '{}', now())`, [key]);   // as fo_dayledger
      await attendanceWrite(tx, id);
      seen.push(await who(tx));
      throw new Error('boom');
    })).rejects.toThrow('boom');
    expect(seen).toEqual(['fo_dayledger', 'fo_attendance', 'fo_dayledger']);
    expect((await c.query('select count(*)::int as n from api_idempotency where idem_key = $1', [key])).rows[0].n).toBe(0);
    expect((await c.query('select count(*)::int as n from event_log where entity_id = $1', [id])).rows[0].n).toBe(0);
    expect(await who(c)).not.toMatch(/^fo_/); // SET LOCAL ended with the transaction
  });
  it('a read transaction is fo_reader and cannot write a key row', async () => {
    const code = await withTx('read', async tx => {
      expect(await who(tx)).toBe('fo_reader');
      return errCode(c, `insert into api_idempotency (idem_key, actor_ref, route_id, request_hash, response_status, response_body, created_at)
                         values ($1, $1, 'E18', decode(repeat('00', 32), 'hex'), 200, '{}', now())`, [randomUUID()]);
    });
    expect(code).toBe('42501');
  });
  it('settingNumberAt picks the row by its dates, not its state, and a branch row beats the org row (rule 11 item 9)', async () => {
    await c.query('begin');
    try {
      const f = await fixtures(c);
      const put = (branch: string | null, v: number, from: string, to: string | null, state: number) => c.query(
        `insert into setting (setting_id, org_ref, scope_kind, branch_ref, key, value, unit, provenance, effective_from, effective_to, created_at, created_by, state)
         values ($1, $2, $3, $4, 'exception_due_minutes', $5::jsonb, 'min', $6, $7, $8, now(), $9, $10)`,
        [randomUUID(), f.org, branch ? SETTING_SCOPE.branch : SETTING_SCOPE.org, branch, JSON.stringify(v), SETTING_PROVENANCE.mohan_set, from, to, f.actor, state]);
      // test input only, not product values. The in-force org row is cached as 6303 on purpose: the reader must not look at state.
      await put(null, 15, '2026-01-01T00:00:00Z', '2026-06-01T00:00:00Z', SETTING_STATE.superseded);
      await put(null, 20, '2026-06-01T00:00:00Z', null, SETTING_STATE.superseded);
      const at = (t: string) => settingNumberAt(c, { key: 'exception_due_minutes', branch_ref: f.branch, at: t });
      expect(await at('2026-03-01T00:00:00Z')).toBe(15);
      expect(await at('2026-11-12T03:30:00Z')).toBe(20);
      expect(await at('2025-12-31T00:00:00Z')).toBeNull();
      await put(f.branch, 30, '2026-11-01T00:00:00Z', null, SETTING_STATE.scheduled);
      expect(await at('2026-11-12T03:30:00Z')).toBe(30);
    } finally { await c.query('rollback'); }
  });
});

describe('event_log feed trigger (C01 0007)', () => {
  it('an event_log insert sends one fo_cc_feed message at commit with the row ids', async () => {
    await c.query('begin');
    const f = await fixtures(c);
    const id = randomUUID();
    const seq = await appendEventLog(c, { kind: 'attendance.accepted', entity_type: 20, entity_id: id, actor_id: f.actor, staff_ref: f.staff, branch_ref: f.branch, post_ref: f.post });
    expect(got.some(p => p.includes(id))).toBe(false);  // nothing before commit
    await c.query('commit');
    await expect.poll(() => got.filter(p => p.includes(id)).length).toBe(1);
    expect(parseFeed(got.find(p => p.includes(id)))).toEqual({ seq, kind: 'attendance.accepted', entity_type: 20, entity_id: id, staff_ref: f.staff, branch_ref: f.branch, post_ref: f.post });
  });
  it('a rolled-back insert sends nothing', async () => {
    const id = randomUUID(), later = randomUUID();
    await c.query('begin');
    await appendEventLog(c, { kind: 'attendance.accepted', entity_type: 20, entity_id: id, actor_id: randomUUID() });
    await c.query('rollback');
    await appendEventLog(c, { kind: 'attendance.accepted', entity_type: 20, entity_id: later, actor_id: randomUUID() }); // autocommit
    await expect.poll(() => got.some(p => p.includes(later))).toBe(true); // the later one arrived, so the earlier one would have too
    expect(got.some(p => p.includes(id))).toBe(false);
  });
});

describe('bindToday and bindRoster: the real C08 behind ports.today and ports.roster (no stand-in)', () => {
  it('E28 assign then end as fo_roster, then E05 today lists the shift with its fence and the device ack point', async () => {
    const f = await fixtures(c); // committed: withTx opens its own transactions on this connection
    await c.query(`insert into role_assignment (role_assignment_id, staff_ref, role_ref, valid_from, granted_by, reason, request_id, created_at, created_by, state)
                   values ($1, $2, $3, '2026-01-01', $4, 'test input', $5, now(), $4, 4402)`, [randomUUID(), f.staff, f.role, f.actor, randomUUID()]);
    const now = () => '2026-11-09T10:00:00.000Z'; // a Monday; the fixture schedule runs Mon to Wed 09:00 to 17:00 UTC
    const roster = bindRoster({ now, deps: { audit: appendAudit, newId: randomUUID, deployable: async () => ({ ok: true, missing: [] }) } });
    const act = { actor: f.actor, actor_role: 'ops_head' as const, via: 'api:E28', request_id: randomUUID() };
    const body = { staff_ref: f.staff, post_ref: f.post, schedule_ref: f.schedule, role_ref: f.role, valid_from: '2026-11-09', valid_to: null, source: 1,
                   replaces_assignment_ref: null, ends_assignment_ref: null, reason_text: null };
    const seen: string[] = [];
    const a = await withTx('roster', async tx => { seen.push(await who(tx)); return roster.assign(tx, act, body); });
    expect(seen).toEqual(['fo_roster']);
    const again = await withTx('roster', tx => roster.assign(tx, act, body).catch(e => e));
    expect(again).toMatchObject({ status: 409, code: 'overlap', details: { assignment_refs: [a.assignment_ref] } });
    const dev = randomUUID();
    for (const seq of [1, 2]) await c.query(
      `insert into attendance_event (event_id, schema_version, origin, staff_ref, created_by, device_ref, device_seq, direction, occurred_at, schedule_ref,
         branch_ref, post_ref, method, offline, received_at, effective_at, role_ref, role_type, payload_hash, state)
       values ($1, 1, 1, $2, $2, $3, $4, 1, '2026-11-09T09:00:00Z', $5, $6, $7, 1, false, now(), '2026-11-09T09:00:00Z', $8, 1, '\\x00', 2002)`,
      [randomUUID(), f.staff, dev, seq, f.schedule, f.branch, f.post, f.role]);
    const today = await withTx('read', tx => bindToday({ now })(tx, { staff_ref: f.staff, device_ref: dev }));
    expect(today).toMatchObject({ server_now: now(), staff: { staff_ref: f.staff, role_ref: f.role, role_type: 1 }, ack_through_seq: 2, open_interval: null, geo_tolerance_m: null });
    expect(today.shifts).toEqual([expect.objectContaining({ assignment_ref: a.assignment_ref, work_date: '2026-11-09', planned_start: '2026-11-09T09:00:00.000Z',
      planned_end: '2026-11-09T17:00:00.000Z', post: { post_ref: f.post, name: 'fx', fence: { lat_e6: 12000000, lng_e6: 77000000, radius_m: 300 } }, open_break: null })]);
    const ended = await withTx('roster', tx => roster.end(tx, act, a.assignment_ref, { end_date: '2026-11-20', reason_code: 14, reason_text: 'contract ended' }));
    expect(ended).toEqual({ assignment_ref: a.assignment_ref, state: 1802, valid_to: '2026-11-20' });
    const au = await c.query(`select reason_text, actor_role from audit_entry where entity_type = 18 and entity_id = $1 order by seq`, [a.assignment_ref]);
    expect(au.rows).toEqual([{ reason_text: 'assigned', actor_role: 'ops_head' }, { reason_text: 'contract ended', actor_role: 'ops_head' }]);
  });
});
