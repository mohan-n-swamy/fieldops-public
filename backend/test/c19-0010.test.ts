import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import { connect, errCode, fixtures } from './helpers';
import { exclusive, type Job } from '../src/wiring/jobs';
import { ingestPoints } from '../src/modules/attendance/trail';

// 0010 on the real schema (each case in a rolled-back transaction): the trail table is personal data (delete allowed to its owner only), the KYC identifier table is
// constrained at the database as well as at the boundary, the new defaults are seeded, and a sweep runs in one process at a time.
let db: Client;
beforeAll(async () => { db = await connect(); });
afterAll(async () => { await db.end(); });
const inTx = (fn: () => Promise<void>) => async () => { await db.query('begin'); try { await fn(); } finally { await db.query('rollback'); } };

async function shift(f: Awaited<ReturnType<typeof fixtures>>) {
  const device = randomUUID(), event = randomUUID();
  await db.query(`insert into device (device_id, staff_ref, platform, app_version, created_at, created_by, state) values ($1,$2,1,'1',now(),$2,4102)`, [device, f.staff]);
  await db.query(`insert into attendance_event (event_id, schema_version, origin, staff_ref, created_by, device_ref, device_seq, direction, occurred_at, branch_ref, post_ref, method, offline, received_at, effective_at, role_ref, role_type, payload_hash, state)
    values ($1,1,1,$2,$2,$3,1,1,now(),$4,$5,1,false,now(),now(),$6,1,'\\x00',2004)`, [event, f.staff, device, f.branch, f.post, f.role]);
  return { device, event };
}
const point = (f: any, s: any, over: Record<string, unknown> = {}) => {
  const v = { point_id: randomUUID(), at: new Date().toISOString(), lat: 12_000_000, lng: 77_000_000, acc: 10, src: 1, ...over };
  return db.query(`insert into location_point (point_id, staff_ref, device_ref, shift_event_ref, post_ref, branch_ref, work_date, recorded_at, effective_at, received_at, lat_e6, lng_e6, accuracy_m, mock_location, source)
    values ($1,$2,$3,$4,$5,$6,current_date,$7,$7,now(),$8,$9,$10,false,$11)`, [v.point_id, f.staff, s.device, s.event, f.post, f.branch, v.at, v.lat, v.lng, v.acc, v.src]);
};

describe('E122 flood guard: a phone that resends fresh instants in a loop is stopped at the daily cap', () => {
  it('stores up to the cap in any 24 hours and refuses the rest as rate_limited; a point already stored is still a duplicate', inTx(async () => {
    const f = await fixtures(db), s = await shift(f);
    await db.query(`insert into consent_record (consent_id, staff_ref, purpose, notice_ref, language, decision, decided_at, request_id, state, created_at, created_by) values ($1,$2,4,$3,'en',1,now(),$4,2302,now(),$2)`, [randomUUID(), f.staff, randomUUID(), randomUUID()]);
    const base = Date.now() + 600_000, now = new Date(base + 600_000).toISOString();
    const settings = { retention_days: 30, tolerance_ms: 60_000, geo_tolerance_m: 0, out_points: null };
    const pts = (n: number, from = 1) => Array.from({ length: n }, (_, i) => ({ recorded_at: new Date(base + (from + i) * 1000).toISOString(), lat_e6: 12_000_000, lng_e6: 77_000_000 }));
    const run = (points: ReturnType<typeof pts>) => ingestPoints(db as never, { staff_ref: f.staff, device_ref: s.device, device_sent_at: null, now, settings, points, daily_max: 3 });
    const a = await run(pts(5)); expect(a).toMatchObject({ code: 'ok', stored: 3, refused: 2 }); expect(a.refused_points.map((x) => x.reason)).toEqual(['rate_limited', 'rate_limited']);
    const b = await run(pts(1)); expect(b).toMatchObject({ stored: 0, refused: 1 });
    const n = (await db.query('select count(*)::int as n from location_point where staff_ref = $1', [f.staff])).rows[0].n; expect(n).toBe(3);
  }));
});

describe('0010 location_point', () => {
  it('stores a point, refuses a resend of the same device and instant, and bad coordinates, accuracy and source', inTx(async () => {
    const f = await fixtures(db), s = await shift(f), at = '2026-11-12T05:00:00Z';
    await point(f, s, { at });
    for (const bad of [{ at }, { lat: 90_000_001 }, { lng: 180_000_001 }, { acc: -1 }, { src: 4 }]) {
      await db.query('savepoint x');
      await expect(point(f, s, { at: bad.at ?? '2026-11-12T05:00:01Z', ...bad })).rejects.toThrow();
      await db.query('rollback to savepoint x');
    }
  }));
  it('only fo_attendance writes it: insert and delete there, no update anywhere, no other role inserts or deletes; the trail is deletable personal data (retention, erase)', inTx(async () => {
    const f = await fixtures(db), s = await shift(f);
    const priv = async (role: string, p: string) => (await db.query('select has_table_privilege($1, $2, $3) as ok', [role, 'location_point', p])).rows[0].ok;
    for (const role of ['fo_attendance']) { expect(await priv(role, 'INSERT')).toBe(true); expect(await priv(role, 'DELETE')).toBe(true); expect(await priv(role, 'UPDATE')).toBe(false); expect(await priv(role, 'TRUNCATE')).toBe(false); }
    for (const role of ['fo_config', 'fo_identity', 'fo_onboarding', 'fo_roster', 'fo_history', 'fo_dayledger', 'fo_leave', 'fo_reporting', 'fo_ops', 'fo_commandcenter', 'fo_reader']) {
      for (const p of ['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) expect(await priv(role, p), `${role} ${p}`).toBe(false);
      expect(await priv(role, 'SELECT')).toBe(true);
    }
    await point(f, s);
    await db.query('set local role fo_attendance');
    expect((await db.query('delete from location_point where staff_ref = $1', [f.staff])).rowCount).toBe(1);
  }));
});

describe('0010 kyc_identifier', () => {
  it('format is enforced in the database too; an erased row holds no number; one live row per person', inTx(async () => {
    const f = await fixtures(db);
    const c = randomUUID();
    await db.query(`insert into onboarding_case (case_id, staff_ref, enrolled_by, enrolled_via, created_at, created_by, state) values ($1,$2,$2,1,now(),$2,4901)`, [c, f.staff]);
    const sql = `insert into kyc_identifier (identifier_id, staff_ref, case_ref, pan_number, pan_name, bank_account_number, ifsc, bank_holder_name, recorded_at, recorded_by, created_at, created_by, state)
        values ($1,$2,$3,$4,'A',$7,$5,'A',now(),$2,now(),$2,$6)`;
    const args = (o: Record<string, unknown> = {}) => { const v = { pan: 'ABCDE1234F', bank: '501012345678', ifsc: 'HDFC0001234', st: 7801, ...o }; return [randomUUID(), f.staff, c, v.pan, v.ifsc, v.st, v.bank]; };
    expect(await errCode(db, sql, args({ pan: 'abcde1234f' }))).toBe('23514');
    expect(await errCode(db, sql, args({ ifsc: 'HDFC1001234' }))).toBe('23514');
    expect(await errCode(db, sql, args({ bank: '12345' }))).toBe('23514');
    expect(await errCode(db, sql, args({ st: 7802 }))).toBe('23514');   // an erased row may not hold numbers
    await db.query(sql, args());
    expect(await errCode(db, sql, args())).toBe('23505');                // one live row per person
  }));
});

describe('0010 seeds', () => {
  it('a new org gets the three trail defaults and a 90-day location retention window (R12)', inTx(async () => {
    const f = await fixtures(db);
    await db.query('select seed_org_defaults($1, $2)', [f.org, f.actor]);
    const r = await db.query(`select key, value from setting where org_ref = $1 and key in ('location_out_of_post_points','location_stale_after_min','location_capture_every_s','retention_location_trail_days') order by key`, [f.org]);
    expect(r.rows).toEqual([{ key: 'location_capture_every_s', value: 60 }, { key: 'location_out_of_post_points', value: 3 }, { key: 'location_stale_after_min', value: 10 }, { key: 'retention_location_trail_days', value: 90 }]);
  }));
});

describe('F: a sweep runs in one server process at a time (PostgreSQL advisory lock)', () => {
  it('while one process runs the sweep, a second process\'s turn is skipped; the lock is free again after', async () => {
    const pool = { connect: async () => { const c = await connect(); return Object.assign(c, { release: () => void c.end() }) as never; } } as never;
    let running = 0, peak = 0, runs = 0, release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const job: Job = { name: 'test.lock.' + randomUUID(), every_ms: 1, run: async () => { running++; peak = Math.max(peak, running); runs++; await gate; running--; } };
    const a = exclusive(pool, job), b = exclusive(pool, job);   // two "processes" sharing one name
    const first = a.run();
    await new Promise((r) => setTimeout(r, 200));
    await b.run();                                             // the second turn finds the lock taken and returns at once
    expect(runs).toBe(1);
    release(); await first;
    await b.run();                                             // free again
    expect({ runs, peak }).toEqual({ runs: 2, peak: 1 });
  });
});
