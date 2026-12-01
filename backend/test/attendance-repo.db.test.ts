// Real Postgres with the C01 migrations applied. Proves C06's SQL runs as DB role fo_attendance against the frozen schema:
// the AttendanceStore calls C02 makes (insert, reads, the check write through attendance_event_set_check), moveEvent and
// addCorrectionEvent called as fo_dayledger (C07's role), and the refusal of everything else.
// Needs DATABASE_URL (C01 helpers.ts). The test plays C02's part of the sequence by hand: insert, evaluate, apply.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import { connect, errCode, fixtures, type Fx } from './helpers';
import { addCorrectionEvent, CorrectionEventError, evaluateStored, moveEvent, type Deps } from '../src/modules/attendance/service';
import { attendanceRepo } from '../src/modules/attendance/repo';
import { SettingMissing } from '../src/modules/attendance/settings';
import type { ReceivedRow } from '../src/modules/history/types';

let db: Client;
beforeAll(async () => { db = await connect(); });
afterAll(async () => { await db.end(); });

const deps: Deps = {
  deviceState: async () => 4102,
  faceTemplate: async () => ({ template_ref: '00000000-0000-4000-8000-0000000000a8' }),
  faceMatch: async () => ({ pass: true, score: 9000, liveness: 'pass', reason: 'ok' }),
};

// Test-only setting values. NOT production values.
async function seedSettings(f: Fx, withTolerance = true) {
  const rows: Array<[string, unknown, string]> = [['geo_accuracy_max_m', 50, 'm'], ['geo_fix_max_age_s', 30, 's'], ['geo_max_speed_mps', 100, 'm']];
  if (withTolerance) rows.push(['geo_tolerance_m', 20, 'm']);
  for (const [key, value, unit] of rows) {
    await db.query(
      `insert into setting (setting_id, org_ref, scope_kind, key, value, unit, provenance, effective_from, created_at, created_by, state)
       values ($1, $2, 1, $3, $4::jsonb, $5, 2, '2020-01-01T00:00:00Z', now(), $6, 6302)`,
      [randomUUID(), f.org, key, JSON.stringify(value), unit, f.actor]);
  }
}
// The fixture schedule runs Mon-Wed (C01 helpers.ts). Schedule rows are frozen (C01 guard), so the punches use a fixed Wednesday.
const AT = '2026-11-11T10:00:00.000Z';
async function plan(f: Fx) {
  await db.query(
    `insert into assignment (assignment_id, staff_ref, post_ref, schedule_ref, role_ref, valid_from, assigned_by, source, created_at, created_by, state)
     values ($1,$2,$3,$4,$5, '2026-01-01', $6, 1, now(), $6, 1802)`, [randomUUID(), f.staff, f.post, f.schedule, f.role, f.actor]);
}
/** C03's row: the staff holds the fixture role from 2026-01-01. Written as the owner, before the role switch. */
async function grantRole(f: Fx) {
  await db.query(
    `insert into role_assignment (role_assignment_id, staff_ref, role_ref, valid_from, granted_by, reason, request_id, created_at, created_by, state)
     values ($1, $2, $3, '2026-01-01T00:00:00Z', $4, 'fixture', $5, now(), $4, 4402)`, [randomUUID(), f.staff, f.role, f.actor, randomUUID()]);
}
const who = (f: Fx) => ({ actor_id: f.actor, actor_role: 'supervisor' as const, via: 'test' });
const role = async () => (await db.query('select current_user as r')).rows[0].r;
// The row C02's processOne builds (its ReceivedRow), at the fixture post.
function row(f: Fx, over: Partial<ReceivedRow> = {}): ReceivedRow {
  const at = AT;
  return { event_id: randomUUID(), schema_version: 1, origin: 1, staff_ref: f.staff, created_by: f.staff, device_ref: randomUUID(), device_seq: 1,
    direction: 1, occurred_at: at, assignment_ref: null, schedule_ref: f.schedule, branch_ref: f.branch, post_ref: f.post, off_plan_reason: null,
    lat_e6: 12000000, lng_e6: 77000000, accuracy_m: 10, geo_fixed_at: at, method: 2, fallback_reason: 0, pin_result: 1, selfie_media_ref: randomUUID(),   // D-FACE: every field role punches with a face
   
    mock_location: false, integrity: 1, offline: false, sync_attempts: 0, received_at: at, clock_offset_ms: 0, clock_skew: false, effective_at: at,
    role_ref: f.role, role_type: 1, payload_hash: Buffer.from('00', 'hex'), state: 2002, ...over };
}
async function settle(r: ReceivedRow) {
  await attendanceRepo.insertReceived(db as any, r);
  const g = await evaluateStored(db as any, deps, r.event_id);
  await attendanceRepo.applyCheck(db as any, { event_id: r.event_id, group_c: g, to_state: g.check_result === 1 ? 2004 : 2003 });
  return g;
}

describe('C06 repo against the C01 schema, as role fo_attendance', () => {
  it('stores at 2002, evaluates, applies, lands in 2004 with group C written, and answers C02 reads', async () => {
    await db.query('begin');
    try {
      const f = await fixtures(db); await seedSettings(f); await plan(f);
      const r = row(f);
      await db.query('set local role fo_attendance');
      expect(await settle(r)).toMatchObject({ check_result: 1, check_reasons: [] });
      const got = (await db.query('select state, check_result, geo_inside, geo_trust, geo_radius_m, geo_distance_m, branch_ref from attendance_event where event_id=$1', [r.event_id])).rows[0];
      expect(got).toMatchObject({ state: 2004, check_result: 1, geo_inside: true, geo_trust: 1, geo_radius_m: 300, geo_distance_m: 0, branch_ref: f.branch });
      const ids = (await db.query('select key, setting_id from setting where org_ref = $1', [f.org])).rows;
      expect((await db.query('select settings_bound from attendance_event where event_id=$1', [r.event_id])).rows[0].settings_bound)
        .toEqual(Object.fromEntries(ids.map((x: any) => [x.key, x.setting_id]))); // rule 6: the rows the check read
      expect(await attendanceRepo.byEventId(db as any, r.event_id)).toMatchObject({ state: 2004, check_reasons: [] });
      expect(await attendanceRepo.seqSeen(db as any, { device_ref: r.device_ref, device_seq: 1 })).toBe(true);
      expect(await attendanceRepo.deviceSeqs(db as any, r.device_ref)).toEqual([1]);
    } finally { await db.query('rollback'); }
  });

  it('an unplanned punch is stored and goes to 2003 with code 9', async () => {
    await db.query('begin');
    try {
      const f = await fixtures(db); await seedSettings(f); // no assignment
      const r = row(f);
      await db.query('set local role fo_attendance');
      expect(await settle(r)).toMatchObject({ check_result: 2, check_reasons: [9] });
      expect((await db.query('select state from attendance_event where event_id=$1', [r.event_id])).rows[0].state).toBe(2003);
    } finally { await db.query('rollback'); }
  });

  it('with the tolerance setting unset, evaluateStored answers HELD with reason settings_missing (loop 4, walk B4) and writes nothing itself', async () => {
    await db.query('begin');
    try {
      const f = await fixtures(db); await seedSettings(f, false); await plan(f);
      const r = row(f);
      await db.query('set local role fo_attendance');
      await attendanceRepo.insertReceived(db as any, r);
      const out = await evaluateStored(db as any, deps, r.event_id);
      expect(out).toMatchObject({ check_result: 2, check_reasons: [11], settings_bound: {} });
      expect(out.note).toMatch(/settings missing: geo_/);
      expect((await db.query('select state, check_result from attendance_event where event_id=$1', [r.event_id])).rows[0]).toMatchObject({ state: 2002, check_result: null });   // evaluateStored writes nothing
      await attendanceRepo.applyCheck(db as any, { event_id: r.event_id, group_c: out, to_state: 2003 });   // C02 settleCheck stores the held result: the database accepts it
      expect((await db.query('select state, check_result, check_reasons, geo_trust, settings_bound from attendance_event where event_id=$1', [r.event_id])).rows[0])
        .toMatchObject({ state: 2003, check_result: 2, check_reasons: [11], geo_trust: 0, settings_bound: {} });
    } finally { await db.query('rollback'); }
  });

  it('after the check, no direct UPDATE or DELETE works, and the C01 move refuses an illegal arrow', async () => {
    await db.query('begin');
    try {
      const f = await fixtures(db); await seedSettings(f); await plan(f);
      const r = row(f);
      await db.query('set local role fo_attendance');
      await settle(r);
      expect(await errCode(db, 'update attendance_event set check_result = 2 where event_id = $1', [r.event_id])).toBe('42501');
      expect(await errCode(db, 'update attendance_event set lat_e6 = 1 where event_id = $1', [r.event_id])).toBe('42501');
      expect(await errCode(db, 'delete from attendance_event where event_id = $1', [r.event_id])).toBe('42501');
      expect(await errCode(db, 'update attendance_event set state = 2002 where event_id = $1', [r.event_id])).toBe('42501'); // no UPDATE grant
      expect(await errCode(db, 'select attendance_event_move($1, 2004, 2002)', [r.event_id])).toBe('23514');                  // guard: illegal arrow
      expect(await errCode(db, `select attendance_event_set_check($1, 2004, 1, 1, true, 1::smallint, null, null, null, 1::smallint, '{}', '{}')`, [r.event_id]))
        .toBeNull(); // compare-and-set: the row left 2002, so it returns false and changes nothing
      expect((await db.query('select state, geo_radius_m from attendance_event where event_id=$1', [r.event_id])).rows[0]).toEqual({ state: 2004, geo_radius_m: 300 });
    } finally { await db.query('rollback'); }
  });
});

describe('C06 writes called by C07 as fo_dayledger (rule 11 item 1)', () => {
  it('moveEvent switches to fo_attendance, moves 2003 to 2004 with an audit row, and gives the role back', async () => {
    await db.query('begin');
    try {
      const f = await fixtures(db); await seedSettings(f);
      const r = row(f);
      await db.query('set local role fo_attendance');
      await settle(r); // unplanned: 2003
      await db.query('set local role fo_dayledger');
      expect(await errCode(db, 'select attendance_event_move($1, 2003, 2004)', [r.event_id])).toBe('42501'); // fo_dayledger alone may not
      await moveEvent(db as any, { event_id: r.event_id, from: 2003, to: 2004, actor_id: f.actor, actor_role: 'supervisor', via: 'test',
        reason_code: 5, reason_text: 'seen at the post' });
      expect(await role()).toBe('fo_dayledger');
      expect((await db.query('select state from attendance_event where event_id=$1', [r.event_id])).rows[0].state).toBe(2004);
      expect((await db.query('select from_state, to_state, reason_code from audit_entry where entity_id = $1', [r.event_id])).rows)
        .toEqual([{ from_state: 2003, to_state: 2004, reason_code: 5 }]);
      await expect(moveEvent(db as any, { event_id: r.event_id, from: 2003, to: 2004, actor_id: f.actor, actor_role: 'supervisor', via: 'test',
        reason_code: 5, reason_text: 'again' })).rejects.toThrow(/not in 2003/);
    } finally { await db.query('rollback'); }
  });

  it('addCorrectionEvent writes one accepted origin 2 event per correction_id, as fo_attendance, and gives the role back', async () => {
    await db.query('begin');
    try {
      const f = await fixtures(db); await grantRole(f);
      await db.query('set local role fo_dayledger');
      const correction_id = randomUUID();
      const a = { correction_id, staff_ref: f.staff, branch_ref: f.branch, post_ref: f.post, schedule_ref: f.schedule, direction: 2,
        occurred_at: '2026-11-11T17:00:00.000Z', who: who(f) };
      const one = await addCorrectionEvent(db as any, a);
      expect(await role()).toBe('fo_dayledger');
      expect(await addCorrectionEvent(db as any, a)).toEqual(one); // idempotent on correction_id
      const ev = (await db.query(`select origin, state, direction, check_result, geo_trust, settings_bound, correction_ref, method, device_ref,
        role_ref, created_by, effective_at = occurred_at as same from attendance_event where correction_ref = $1`, [correction_id])).rows;
      expect(ev).toEqual([{ origin: 2, state: 2004, direction: 2, check_result: 1, geo_trust: 0, settings_bound: {}, correction_ref: correction_id,
        method: null, device_ref: null, role_ref: f.role, created_by: f.actor, same: true }]);
      expect((await db.query('select to_state, reason_code from audit_entry where entity_id = $1', [one.event_id])).rows)
        .toEqual([{ to_state: 2004, reason_code: 7 }]);
    } finally { await db.query('rollback'); }
  });

  it('same-day start: a correction timed before the approval, on the approval day, takes the role of that approval and says so; an earlier day is still refused', async () => {
    await db.query('begin');
    try {
      const f = await fixtures(db);   // the fixture branch is in UTC; the person is approved at 13:40 UTC on 2026-11-12
      await db.query(`insert into role_assignment (role_assignment_id, staff_ref, role_ref, valid_from, granted_by, reason, request_id, created_at, created_by, state)
        values ($1, $2, $3, '2026-11-12T13:40:30Z', $4, 'approved', $5, now(), $4, 4402)`, [randomUUID(), f.staff, f.role, f.actor, randomUUID()]);
      await db.query('set local role fo_dayledger');
      const base = { staff_ref: f.staff, branch_ref: f.branch, post_ref: f.post, schedule_ref: f.schedule, direction: 1, who: who(f) };
      const correction_id = randomUUID();
      const r = await addCorrectionEvent(db as any, { ...base, correction_id, occurred_at: '2026-11-12T13:10:00.000Z' });   // really started at 13:10
      const ev = (await db.query('select role_ref, state, effective_at from attendance_event where event_id = $1', [r.event_id])).rows[0];
      expect(ev).toMatchObject({ role_ref: f.role, state: 2004 });
      expect((await db.query('select reason_text from audit_entry where entity_id = $1', [r.event_id])).rows[0].reason_text).toMatch(/no role was in force at 2026-11-12T13:10:00.000Z, the role from the same-day approval at 2026-11-12T13:40:30.000Z was used/);
      await expect(addCorrectionEvent(db as any, { ...base, correction_id: randomUUID(), occurred_at: '2026-11-11T13:10:00.000Z' })).rejects.toBeInstanceOf(CorrectionEventError);   // the day before: refused
    } finally { await db.query('rollback'); }
  });

  it('addCorrectionEvent refuses a staff with no role in force and writes nothing', async () => {
    await db.query('begin');
    try {
      const f = await fixtures(db); // no role_assignment
      await db.query('set local role fo_dayledger');
      await expect(addCorrectionEvent(db as any, { correction_id: randomUUID(), staff_ref: f.staff, branch_ref: f.branch, post_ref: f.post,
        schedule_ref: null, direction: 1, occurred_at: AT, who: who(f) })).rejects.toBeInstanceOf(CorrectionEventError);
    } finally { await db.query('rollback'); }
  });
});

describe('roleAt follows the newest version of the role key (track B1)', () => {
  it('a grant on version 1 (mobile) is read as version 2 (post-bound) from the instant version 2 was published, and as version 1 before it', async () => {
    await db.query('begin');
    try {
      const f = await fixtures(db), v2 = randomUUID(), from = '2026-01-01T00:00:00Z';
      const v1 = randomUUID(), key = 'roam_' + v1.slice(0, 8);
      await db.query(`insert into role (role_id, role_key, name, role_type, permission_keys, version, created_at, created_by, state) values ($1,$2,'fx',2,'{E06}',1,'2026-01-01T00:00:00Z',$3,1202)`, [v1, key, f.actor]);
      await db.query(`insert into role_assignment (role_assignment_id, staff_ref, role_ref, valid_from, granted_by, reason, request_id, created_at, created_by, state) values ($1,$2,$3,$4,$5,'fx',$6,now(),$5,4402)`, [randomUUID(), f.staff, v1, from, f.actor, randomUUID()]);
      await db.query(`update role set state = 1204 where role_id = $1`, [v1]);
      await db.query(`insert into role (role_id, role_key, name, role_type, permission_keys, version, created_at, created_by, state) values ($1,$2,'fx',1,'{E06}',2,'2026-06-01T00:00:00Z',$3,1202)`, [v2, key, f.actor]);
      expect(await attendanceRepo.roleAt(db as never, f.staff, '2026-03-01T00:00:00Z')).toEqual({ role_ref: v1, role_type: 2 });
      expect(await attendanceRepo.roleAt(db as never, f.staff, '2026-07-01T00:00:00Z')).toEqual({ role_ref: v2, role_type: 1 });
    } finally { await db.query('rollback'); }
  });
});
