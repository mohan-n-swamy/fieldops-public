import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Client } from 'pg';
import { randomUUID } from 'node:crypto';
import { connect, errCode, fixtures, insertEvent, type Fx } from './helpers';
import { PLACES } from '../src/shared/state-codes';

const TABLES = [
  'org', 'setting', 'region', 'branch', 'post', 'schedule', 'staff', 'role', 'admin', 'consent_record', 'document',
  'assignment', 'demand', 'attendance_event', 'work_interval', 'audit_entry', 'event_log', 'outbox',
  'day_mark', 'overtime_record', 'exception_item', 'leave_request', 'leave_policy', 'leave_balance', 'holiday', 'movement_order',
  'task', 'task_type', 'location', 'visit', 'incident', 'notification', 'report_run',
  'role_assignment', 'consent_notice', 'credential', 'device', 'onboarding_case', 'kyc_check', 'face_template',
  'correction', 'day_close', 'api_idempotency', 'media_item', 'system_actor', 'session',
  'plan_change', 'data_request', 'legal_hold', 'retention_run', 'retention_action', 'report_schedule',   // 0009
  'location_point', 'kyc_identifier',   // 0010
];
const NO_STATE = ['audit_entry', 'event_log', 'api_idempotency', 'system_actor', 'location_point'];   // location_point (0010): erasable personal data with no lifecycle
const MODULE_ROLES = ['fo_config', 'fo_identity', 'fo_onboarding', 'fo_roster', 'fo_attendance', 'fo_history', 'fo_dayledger', 'fo_leave', 'fo_reporting', 'fo_ops', 'fo_commandcenter'];

let db: Client;
beforeAll(async () => { db = await connect(); });
afterAll(async () => { await db.end(); });

describe('C01 schema shape', () => {
  it('has exactly the 54 registry tables in public', async () => {
    const r = await db.query(`select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`);
    expect(r.rows.map((x) => x.table_name).sort()).toEqual([...TABLES].sort());
  });

  it('no instant is stored without a time zone (E4)', async () => {
    const r = await db.query(`select table_name, column_name from information_schema.columns
      where table_schema = 'public' and data_type = 'timestamp without time zone'`);
    expect(r.rows).toEqual([]);
  });

  it('every *_at column is timestamptz (E4)', async () => {
    const r = await db.query(`select table_name, column_name, data_type from information_schema.columns
      where table_schema = 'public' and column_name like '%\\_at' and table_name in (${TABLES.map((t) => `'${t}'`).join(',')})`);
    expect(r.rows.length).toBeGreaterThan(30);
    for (const c of r.rows) expect(c.data_type, `${c.table_name}.${c.column_name}`).toBe('timestamp with time zone');
  });

  it('no float, numeric or money column (E3)', async () => {
    const r = await db.query(`select table_name, column_name, data_type from information_schema.columns
      where table_schema = 'public' and data_type in ('real', 'double precision', 'numeric', 'money')`);
    expect(r.rows).toEqual([]);
  });

  it('every table except audit_entry, event_log, api_idempotency and system_actor has an integer state with no default (E1)', async () => {
    const r = await db.query(`select table_name, data_type, column_default from information_schema.columns
      where table_schema = 'public' and column_name = 'state'`);
    expect(r.rows.map((x) => x.table_name).sort()).toEqual(TABLES.filter((t) => !NO_STATE.includes(t)).sort());
    for (const c of r.rows) { expect(c.data_type, c.table_name).toBe('integer'); expect(c.column_default, c.table_name).toBeNull(); }
  });

  it('rejects a state code outside the closed set', async () => {
    await db.query('begin');
    try {
      const f = await fixtures(db);
      expect(await errCode(db, `update staff set state = 9999 where staff_id = $1`, [f.staff])).toBe('23514');
      expect(await errCode(db, `update branch set state = 1104 where branch_id = $1`, [f.branch])).toBe('23514');
    } finally { await db.query('rollback'); }
  });

  it('R9 columns exist: post fence, schedule threshold, staff supervisor fields', async () => {
    const r = await db.query(`select table_name, column_name from information_schema.columns where table_schema = 'public'
      and ((table_name = 'post' and column_name in ('lat_e6','lng_e6','geo_radius_m'))
        or (table_name = 'schedule' and column_name in ('days','start_time','end_time','late_threshold_min'))
        or (table_name = 'staff' and column_name in ('is_supervisor','onboarding_progress'))
        or (table_name = 'setting' and column_name in ('key','value','unit','provenance','effective_from','scope_kind'))
        or (table_name = 'exception_item' and column_name = 'kind'))`);
    expect(r.rows.length).toBe(3 + 4 + 2 + 6 + 1); // 0008 dropped staff.current_branch_ref and current_post_ref (K10: derived by C03)
  });
});

const PLACE_OF_TABLE: Record<string, number> = {
  org: 65, region: 46, branch: 60, post: 61, schedule: 62, setting: 63, role: 12, staff: 11, admin: 66, consent_record: 23, document: 24,
  assignment: 18, demand: 19, attendance_event: 20, work_interval: 21, outbox: 72, day_mark: 67, overtime_record: 30, exception_item: 42,
  leave_request: 28, leave_policy: 27, leave_balance: 29, holiday: 68, movement_order: 64, task: 31, task_type: 69, location: 70,
  visit: 32, incident: 33, notification: 56, report_run: 38,
  role_assignment: 44, consent_notice: 45, credential: 40, device: 41, onboarding_case: 49, kyc_check: 25, face_template: 26,
  correction: 22, day_close: 43, media_item: 50, session: 73,
  plan_change: 77, data_request: 74, legal_hold: 75, retention_run: 76, retention_action: 57, report_schedule: 54,   // 0009
  kyc_identifier: 78,   // 0010
};

describe('E1: each state CHECK equals the closed set in shared/state-codes.ts', () => {
  it('matches for all 49 tables that have a state', async () => {
    expect(Object.keys(PLACE_OF_TABLE).length).toBe(49);
    const r = await db.query(`select cl.relname t, pg_get_constraintdef(k.oid) def from pg_constraint k join pg_class cl on cl.oid = k.conrelid
      where k.contype = 'c' and cl.relnamespace = 'public'::regnamespace`);
    for (const [table, xx] of Object.entries(PLACE_OF_TABLE)) {
      const lo = xx * 100, hi = xx * 100 + 99;
      const defs = r.rows.filter((x) => x.t === table && /\bstate\b/.test(x.def) && !/IS (NOT )?NULL/.test(x.def)
        && (x.def.match(/\d{4}/g) ?? []).length > 0 && (x.def.match(/\d{4}/g) as string[]).every((n) => +n >= lo && +n <= hi));
      expect(defs.length, `${table} state check`).toBe(1);
      const nums = (defs[0].def.match(/\d{4}/g) as string[]).map(Number);
      const allowed = /<=/.test(defs[0].def) ? Array.from({ length: nums[1] - nums[0] + 1 }, (_, i) => nums[0] + i) : nums;
      let want = Object.values((PLACES as any)[xx].states) as number[];
      if (table === 'attendance_event') want = want.filter((c) => c !== 2001 && c !== 2007); // 2001 phone only, 2007 reserved
      if (table === 'media_item') want = want.filter((c) => c !== 5001); // 5001 queued is phone only
      expect(allowed.sort(), table).toEqual([...want].sort());
    }
  });
});

const BOUND = '{"geo_accuracy_max_m":"00000000-0000-0000-0000-000000000001"}';

describe('E5: history is append-only in the database', () => {
  it('audit_entry and event_log reject update, delete and truncate even for the owner', async () => {
    await db.query('begin');
    try {
      await db.query(`insert into audit_entry (entity_type, entity_id, seq, at, actor_id, actor_role, via, reason_code, from_state, to_state)
                      values (20, $1, 1, now(), $2, 'system', 'sync', 2, null, 2002)`, [randomUUID(), randomUUID()]);
      await db.query(`insert into event_log (at, kind, entity_type, entity_id, actor_id, payload) values (now(), 'attendance.received', 20, $1, $2, '{}')`, [randomUUID(), randomUUID()]);
      for (const t of ['audit_entry', 'event_log']) {
        expect(await errCode(db, `update ${t} set at = now()`), `${t} update`).toBe('42501');
        expect(await errCode(db, `delete from ${t}`), `${t} delete`).toBe('42501');
        expect(await errCode(db, `truncate ${t}`), `${t} truncate`).toBe('42501');
      }
    } finally { await db.query('rollback'); }
  });

  it('audit_entry needs reason_text for a human-decision reason code', async () => {
    await db.query('begin');
    try {
      expect(await errCode(db, `insert into audit_entry (entity_type, entity_id, seq, at, actor_id, actor_role, via, reason_code)
        values (20, $1, 1, now(), $2, 'supervisor', 'S21', 5)`, [randomUUID(), randomUUID()])).toBe('23514');
    } finally { await db.query('rollback'); }
  });

  it('audit_entry never stores an old or new value of a personal staff field (retention)', async () => {
    await db.query('begin');
    try {
      const ins = (cf: string) => errCode(db, `insert into audit_entry (entity_type, entity_id, seq, at, actor_id, actor_role, via, reason_code, changed_fields)
        values (11, $1, 1, now(), $1, 'system', 'x', 1, $2::jsonb)`, [randomUUID(), cf]);
      expect(await ins('{"phone": {"old": "9000000001", "new": "9000000002"}}'), 'phone value').toBe('23514');
      expect(await ins('{"legal_name": {"new": "A"}}'), 'legal_name value').toBe('23514');
      expect(await ins('{"phone": {"changed": true}}'), 'phone marker').toBeNull();
      expect(await ins('{"is_supervisor": {"old": false, "new": true}}'), 'non-personal value').toBeNull();
    } finally { await db.query('rollback'); }
  });

  it('attendance_event: no delete, no truncate, immutable columns, write-once group C per column, legal state moves only', async () => {
    await db.query('begin');
    try {
      const f = await fixtures(db);
      const id = randomUUID();
      await insertEvent(db, f, id, 2002);
      expect(await errCode(db, `delete from attendance_event where event_id = $1`, [id]), 'delete').toBe('42501');
      expect(await errCode(db, `truncate attendance_event cascade`), 'truncate').toBe('42501');
      expect(await errCode(db, `update attendance_event set direction = 2 where event_id = $1`, [id]), 'immutable column').toBe('42501');
      expect(await errCode(db, `update attendance_event set state = 2006 where event_id = $1`, [id]), 'illegal move 2002 to 2006').toBe('23514');
      // a group C column is write-once even before check_result is set
      await db.query(`update attendance_event set face_score = 9000 where event_id = $1`, [id]);
      expect(await errCode(db, `update attendance_event set face_score = 1000 where event_id = $1`, [id]), 'second write before check').toBe('42501');
      // check_result needs settings_bound (rule 6)
      expect(await errCode(db, `update attendance_event set check_result = 1 where event_id = $1`, [id]), 'check without settings_bound').toBe('23514');
      await db.query(`update attendance_event set geo_inside = true, geo_trust = 1, geo_radius_m = 300, geo_distance_m = 20, check_result = 1,
                      settings_bound = $2::jsonb, state = 2004 where event_id = $1`, [id, BOUND]);
      expect(await errCode(db, `update attendance_event set geo_inside = false where event_id = $1`, [id]), 'group C write-once').toBe('42501');
      expect(await errCode(db, `update attendance_event set check_reasons = '{1}' where event_id = $1`, [id]), 'check_reasons frozen after check').toBe('42501');
      // legal later move
      await db.query(`update attendance_event set state = 2006 where event_id = $1`, [id]);
      expect(await errCode(db, `update attendance_event set state = 2004 where event_id = $1`, [id]), 'superseded is final').toBe('23514');
    } finally { await db.query('rollback'); }
  });

  it('attendance_event keeps a second row with the same (device_ref, device_seq) (C02 defect D1)', async () => {
    await db.query('begin');
    try {
      const f = await fixtures(db);
      const a = randomUUID(), b = randomUUID(), dev = randomUUID();
      const ins = (id: string) => db.query(
        `insert into attendance_event (event_id, schema_version, origin, staff_ref, created_by, device_ref, device_seq, direction, occurred_at,
           branch_ref, post_ref, method, offline, received_at, effective_at, role_ref, role_type, payload_hash, state)
         values ($1, 1, 1, $2, $2, $3, 7, 1, now(), $4, $5, 1, false, now(), now(), $6, 1, '\\x00', 2002)`, [id, f.staff, dev, f.branch, f.post, f.role]);
      await ins(a); await ins(b);
      const n = await db.query(`select count(*)::int n from attendance_event where device_ref = $1 and device_seq = 7`, [dev]);
      expect(n.rows[0].n).toBe(2);
    } finally { await db.query('rollback'); }
  });

  it('accepts break_start and break_end directions (R9 on-break)', async () => {
    await db.query('begin');
    try {
      const f = await fixtures(db);
      await insertEvent(db, f, randomUUID(), 2002);
      expect(await errCode(db, `update attendance_event set direction = 3`)).toBe('42501'); // direction is immutable, so this proves the guard, not the check
      expect(await errCode(db, `insert into attendance_event (event_id, schema_version, origin, staff_ref, created_by, device_ref, device_seq, direction, occurred_at,
         branch_ref, post_ref, method, offline, received_at, effective_at, role_ref, role_type, payload_hash, state)
         values ($1, 1, 1, $2, $2, $3, 2, 3, now(), $4, $5, 1, false, now(), now(), $6, 1, '\\x00', 2002)`, [randomUUID(), f.staff, randomUUID(), f.branch, f.post, f.role])).toBeNull();
      expect(await errCode(db, `insert into attendance_event (event_id, schema_version, origin, staff_ref, created_by, device_ref, device_seq, direction, occurred_at,
         branch_ref, post_ref, method, offline, received_at, effective_at, role_ref, role_type, payload_hash, state)
         values ($1, 1, 1, $2, $2, $3, 3, 5, now(), $4, $5, 1, false, now(), now(), $6, 1, '\\x00', 2002)`, [randomUUID(), f.staff, randomUUID(), f.branch, f.post, f.role])).toBe('23514');
    } finally { await db.query('rollback'); }
  });

  it('api_idempotency is insert-only even for the owner; event_log has the feed trigger', async () => {
    await db.query('begin');
    try {
      const k = randomUUID(), a = randomUUID();
      await db.query(`insert into api_idempotency (idem_key, actor_ref, route_id, request_hash, response_status, response_body, created_at)
        values ($1, $2, 'E09', decode(repeat('00', 32), 'hex'), 200, '{}', now())`, [k, a]);
      expect(await errCode(db, `update api_idempotency set response_status = 201`), 'update').toBe('42501');
      expect(await errCode(db, `delete from api_idempotency`), 'delete').toBe('42501');
      expect(await errCode(db, `insert into api_idempotency (idem_key, actor_ref, route_id, request_hash, response_status, response_body, created_at)
        values ($1, $2, 'E09', decode(repeat('00', 32), 'hex'), 200, '{}', now())`, [k, a]), 'same key and actor').toBe('23505');
      expect(await errCode(db, `insert into api_idempotency (idem_key, actor_ref, route_id, request_hash, response_status, response_body, created_at)
        values ($1, $2, 'E09', decode('00', 'hex'), 500, '{}', now())`, [randomUUID(), a]), 'bad hash and status').toBe('23514');
      const t = await db.query(`select tgname from pg_trigger where tgrelid = 'event_log'::regclass and tgname = 'event_log_feed'`);
      expect(t.rows.length).toBe(1);
      await db.query(`insert into event_log (at, kind, entity_type, entity_id, actor_id, payload) values (now(), 'attendance.accepted', 20, $1, $1, '{}')`, [randomUUID()]);
    } finally { await db.query('rollback'); }
  });
});

describe('E5 guards on 0001 and 0007 rows', () => {
  async function consent(f: Fx, purpose = 1): Promise<string> {
    const id = randomUUID();
    await db.query(`insert into consent_record (consent_id, staff_ref, purpose, notice_ref, language, decision, decided_at, request_id, state, created_at, created_by)
      values ($1, $2, $3, $4, 'en', 1, now(), $5, 2302, now(), $6)`, [id, f.staff, purpose, randomUUID(), randomUUID(), f.actor]);
    return id;
  }

  it('schedule changes state only; post freezes its identity; role and consent_record change state only', async () => {
    await db.query('begin');
    try {
      const f = await fixtures(db);
      expect(await errCode(db, `update schedule set late_threshold_min = 30 where schedule_id = $1`, [f.schedule]), 'schedule value').toBe('42501');
      expect(await errCode(db, `update schedule set days = '{1,2,3,4,5,6,7}' where schedule_id = $1`, [f.schedule]), 'schedule days').toBe('42501');
      expect(await errCode(db, `update schedule set state = 6202 where schedule_id = $1`, [f.schedule]), 'schedule state').toBeNull();
      expect(await errCode(db, `update post set geo_radius_m = 150, name = 'gate 2' where post_id = $1`, [f.post]), 'post fence edit').toBeNull();
      expect(await errCode(db, `update post set branch_ref = branch_ref, created_by = $2 where post_id = $1`, [f.post, randomUUID()]), 'post identity').toBe('42501');
      expect(await errCode(db, `update role set name = 'x' where role_id = $1`, [f.role]), 'role column').toBe('42501');
      const c = await consent(f);
      expect(await errCode(db, `update consent_record set language = 'hi' where consent_id = $1`, [c]), 'consent column').toBe('42501');
      expect(await errCode(db, `update consent_record set state = 2305 where consent_id = $1`, [c]), 'consent state').toBeNull();
      for (const [t, k, v] of [['schedule', 'schedule_id', f.schedule], ['post', 'post_id', f.post], ['role', 'role_id', f.role], ['consent_record', 'consent_id', c]]) {
        expect(await errCode(db, `delete from ${t} where ${k} = $1`, [v]), `${t} delete`).toBe('42501');
      }
      expect(await errCode(db, `truncate schedule cascade`), 'schedule truncate (statement trigger)').toBe('42501');
    } finally { await db.query('rollback'); }
  });

  it('role_assignment, consent_notice, onboarding_case, kyc_check, face_template: frozen columns, write-once columns, no delete', async () => {
    await db.query('begin');
    try {
      const f = await fixtures(db);
      const ra = randomUUID();
      await db.query(`insert into role_assignment (role_assignment_id, staff_ref, role_ref, valid_from, granted_by, reason, request_id, created_at, created_by, state)
        values ($1, $2, $3, now(), $4, 'join', $5, now(), $4, 4402)`, [ra, f.staff, f.role, f.actor, randomUUID()]);
      expect(await errCode(db, `update role_assignment set reason = 'x' where role_assignment_id = $1`, [ra]), 'frozen').toBe('42501');
      expect(await errCode(db, `update role_assignment set valid_to = now(), state = 4404 where role_assignment_id = $1`, [ra]), 'first valid_to').toBeNull();
      await db.query(`update role_assignment set valid_to = now(), state = 4404 where role_assignment_id = $1`, [ra]);
      expect(await errCode(db, `update role_assignment set valid_to = now() + interval '1 day' where role_assignment_id = $1`, [ra]), 'valid_to write-once').toBe('42501');
      expect(await errCode(db, `insert into role_assignment (role_assignment_id, staff_ref, role_ref, valid_from, granted_by, reason, request_id, created_at, created_by, state)
        values ($1, $2, $3, now(), $4, ' ', $5, now(), $4, 4401)`, [randomUUID(), f.staff, f.role, f.actor, randomUUID()]), 'blank reason').toBe('23514');

      const n = randomUUID();
      const notice = (id: string, items: string) => errCode(db, `insert into consent_notice (notice_id, purpose, language, version, body_text, data_items, retention_statement,
        withdrawal_method, grievance_contact, counsel_reviewed, needs_native_review, created_at, created_by, state)
        values ($1, 1, 'en', 1, 'body', $2::jsonb, 'r', 'w', 'g', false, false, now(), $3, 4501)`, [id, items, f.actor]);
      expect(await notice(randomUUID(), '[]'), 'empty data_items').toBe('23514');
      expect(await notice(randomUUID(), '[1]'), 'non-string data_items').toBe('23514');
      expect(await notice(n, '["name","phone"]')).toBeNull();
      await db.query(`insert into consent_notice (notice_id, purpose, language, version, body_text, data_items, retention_statement,
        withdrawal_method, grievance_contact, counsel_reviewed, needs_native_review, created_at, created_by, state)
        values ($1, 1, 'en', 1, 'body', '["name"]', 'r', 'w', 'g', false, false, now(), $2, 4501)`, [n, f.actor]);
      expect(await errCode(db, `update consent_notice set state = 4502 where notice_id = $1`, [n]), 'live needs approval').toBe('23514');
      await db.query(`update consent_notice set effective_from = now(), approved_by = $2, state = 4502 where notice_id = $1`, [n, f.actor]);
      expect(await errCode(db, `update consent_notice set approved_by = $2 where notice_id = $1`, [n, randomUUID()]), 'approved_by write-once').toBe('42501');
      expect(await errCode(db, `update consent_notice set body_text = 'x' where notice_id = $1`, [n]), 'body frozen').toBe('42501');

      const oc = randomUUID();
      await db.query(`insert into onboarding_case (case_id, staff_ref, enrolled_by, enrolled_via, created_at, created_by, state)
        values ($1, $2, $3, 2, now(), $3, 4901)`, [oc, f.staff, f.actor]);
      expect(await errCode(db, `insert into onboarding_case (case_id, staff_ref, enrolled_by, enrolled_via, created_at, created_by, state)
        values ($1, $2, $3, 2, now(), $3, 4901)`, [randomUUID(), f.staff, f.actor]), 'one open case').toBe('23505');
      expect(await errCode(db, `update onboarding_case set reviewed_by = $2 where case_id = $1`, [oc, f.actor]), 'review all or none').toBe('23514');
      expect(await errCode(db, `update onboarding_case set enrolled_via = 1 where case_id = $1`, [oc]), 'frozen').toBe('42501');
      expect(await errCode(db, `update onboarding_case set state = 4902, submitted_at = now() where case_id = $1`, [oc]), 'listed column').toBeNull();

      const c = await consent(f), d = randomUUID();
      await db.query(`insert into document (document_id, owner_kind, owner_ref, kind, media_ref, captured_at, captured_by, captured_via, state)
        values ($1, 1, $2, 4, $3, now(), $4, 2, 2401)`, [d, f.staff, randomUUID(), f.actor]);
      const k = randomUUID();
      await db.query(`insert into kyc_check (kyc_check_id, staff_ref, case_ref, source, consent_ref, evidence_ref, requested_at, created_by, attempts, state)
        values ($1, $2, $3, 1, $4, $5, now(), $6, 0, 2501)`, [k, f.staff, oc, c, d, f.actor]);
      expect(await errCode(db, `update kyc_check set state = 2504 where kyc_check_id = $1`, [k]), 'override needs override_by').toBe('23514');
      expect(await errCode(db, `update kyc_check set source = 2 where kyc_check_id = $1`, [k]), 'frozen').toBe('42501');
      expect(await errCode(db, `update kyc_check set result = 1, score = 9500, checked_at = now(), state = 2502 where kyc_check_id = $1`, [k]), 'listed').toBeNull();

      const ft = randomUUID();
      await db.query(`insert into face_template (face_template_id, staff_ref, consent_ref, selfie_media_ref, provider_template_ref, quality_bp, enrolled_at, enrolled_by, enrolled_via, state)
        values ($1, $2, $3, $4, 'tpl', 8000, now(), $5, 1, 2602)`, [ft, f.staff, await consent(f, 2), randomUUID(), f.actor]);
      expect(await errCode(db, `update face_template set quality_bp = 1 where face_template_id = $1`, [ft]), 'frozen').toBe('42501');
      for (const [t, key, v] of [['role_assignment', 'role_assignment_id', ra], ['consent_notice', 'notice_id', n], ['onboarding_case', 'case_id', oc],
                                 ['kyc_check', 'kyc_check_id', k], ['face_template', 'face_template_id', ft]]) {
        expect(await errCode(db, `delete from ${t} where ${key} = $1`, [v]), `${t} delete`).toBe('42501');
      }
    } finally { await db.query('rollback'); }
  });

  it('system_actor holds the five rule 11/12 jobs and is insert-only; media_item changes state only, as fo_history', async () => {
    const a = await db.query(`select name from system_actor order by name`);
    expect(a.rows.map((x) => x.name)).toEqual(['dayledger', 'onboarding', 'reports', 'retention', 'sync']);
    await db.query('begin');
    try {
      const f = await fixtures(db);
      expect(await errCode(db, `update system_actor set name = 'x' where name = 'reports'`), 'actor update').toBe('42501');
      expect(await errCode(db, `delete from system_actor where name = 'reports'`), 'actor delete').toBe('42501');
      await db.query('set local role fo_history');
      const m = randomUUID();
      const media = (id: string, hash: string) => errCode(db, `insert into media_item (media_id, staff_ref, content_sha256, size_bytes, storage_ref, created_at, created_by, state)
        values ($1, $2, decode($3, 'hex'), 10, 'store/x', now(), $2, 5002)`, [id, f.staff, hash]);
      expect(await media(randomUUID(), 'ab'), 'hash must be 32 bytes').toBe('23514');
      expect(await media(m, 'ab'.repeat(32)), 'fo_history inserts').toBeNull();
      await db.query(`insert into media_item (media_id, staff_ref, content_sha256, size_bytes, storage_ref, created_at, created_by, state)
        values ($1, $2, decode($3, 'hex'), 10, 'store/x', now(), $2, 5002)`, [m, f.staff, 'ab'.repeat(32)]);
      expect(await errCode(db, `update media_item set state = 5001 where media_id = $1`, [m]), 'queued is phone only').toBe('23514');
      expect(await errCode(db, `update media_item set state = 5005 where media_id = $1`, [m]), 'purge keeps the stub').toBeNull();
      expect(await errCode(db, `update media_item set storage_ref = 'y' where media_id = $1`, [m]), 'no column grant').toBe('42501');
      expect(await errCode(db, `delete from media_item where media_id = $1`, [m]), 'media delete').toBe('42501');
      expect(await errCode(db, `insert into system_actor (actor_id, name, created_at) values ($1, 'test_job', now())`, [randomUUID()]), 'fo_history adds an actor').toBeNull();
    } finally { await db.query('rollback'); }
  });

  it('staff: a rehire keeps the phone of an exited row but gets a new employee code; two live rows may not share a phone', async () => {
    await db.query('begin');
    try {
      const f = await fixtures(db);
      const ins = (code: string, state: number, rehireOf: string | null) => errCode(db, `insert into staff (staff_id, employee_code, legal_name, display_name, phone, rehire_of,
        is_supervisor, onboarding_progress, created_at, created_by, state) values ($1, $2, 'x', 'x', '9000000077', $3, false, 0, now(), $4, $5)`,
        [randomUUID(), code, rehireOf, f.actor, state]);
      const old = randomUUID();
      await db.query(`insert into staff (staff_id, employee_code, legal_name, display_name, phone, is_supervisor, onboarding_progress, created_at, created_by, state)
        values ($1, 'E-77', 'x', 'x', '9000000077', false, 0, now(), $2, 1107)`, [old, f.actor]);
      expect(await ins('E-77', 1101, old), 'rehire with the old code').toBe('23505');
      expect(await ins('E-78', 1101, old), 'rehire with a new code').toBeNull();
      await db.query(`insert into staff (staff_id, employee_code, legal_name, display_name, phone, rehire_of, is_supervisor, onboarding_progress, created_at, created_by, state)
        values ($1, 'E-78', 'x', 'x', '9000000077', $2, false, 0, now(), $3, 1101)`, [randomUUID(), old, f.actor]);
      expect(await ins('E-79', 1104, null), 'second live row, same phone').toBe('23505');
    } finally { await db.query('rollback'); }
  });

  it('assignment: no two live rows of one staff member and schedule overlap, whatever the post', async () => {
    await db.query('begin');
    try {
      const f = await fixtures(db);
      const post2 = randomUUID();
      await db.query(`insert into post (post_id, branch_ref, name, lat_e6, lng_e6, geo_radius_m, created_at, created_by, state) values ($1, $2, 'fx2', 12000000, 77000000, 300, now(), $3, 6101)`, [post2, f.branch, f.actor]);
      const ins = (post: string, from: string, to: string | null, state = 1802) => errCode(db, `insert into assignment (assignment_id, staff_ref, post_ref, schedule_ref, role_ref,
        valid_from, valid_to, assigned_by, source, created_at, created_by, state) values ($1, $2, $3, $4, $5, $6::date, $7::date, $8, 1, now(), $8, $9)`,
        [randomUUID(), f.staff, post, f.schedule, f.role, from, to, f.actor, state]);
      await db.query(`insert into assignment (assignment_id, staff_ref, post_ref, schedule_ref, role_ref, valid_from, valid_to, assigned_by, source, created_at, created_by, state)
        values ($1, $2, $3, $4, $5, '2026-11-01', '2026-11-30', $6, 1, now(), $6, 1802)`, [randomUUID(), f.staff, f.post, f.schedule, f.role, f.actor]);
      expect(await ins(post2, '2026-11-15', null), 'other post, overlapping').toBe('23P01');
      expect(await ins(f.post, '2026-11-30', null), 'same last day').toBe('23P01');
      expect(await ins(post2, '2026-12-01', null), 'after the end').toBeNull();
      expect(await ins(post2, '2026-11-15', null, 1805), 'cancelled row is not live').toBeNull();
    } finally { await db.query('rollback'); }
  });
});

const OWN: Record<string, string[]> = {
  fo_config: ['org', 'region', 'branch', 'post', 'schedule', 'setting'],
  fo_identity: ['staff', 'role', 'admin', 'consent_record', 'role_assignment', 'consent_notice', 'credential', 'device', 'session', 'data_request', 'legal_hold', 'retention_run', 'retention_action'], // 0009: privacy tables
  fo_onboarding: ['document', 'onboarding_case', 'kyc_check', 'face_template', 'kyc_identifier'],
  fo_roster: ['assignment', 'demand', 'plan_change'],
  fo_attendance: ['attendance_event', 'location_point'],
  fo_history: ['media_item', 'system_actor'],
  fo_dayledger: ['day_mark', 'overtime_record', 'exception_item', 'work_interval', 'correction', 'day_close'],
  fo_leave: ['leave_policy', 'leave_request', 'leave_balance', 'holiday'],
  fo_reporting: ['movement_order', 'report_run', 'report_schedule'], // report_run: 0008 section 12 (C17 R1)
  fo_ops: ['task_type', 'location', 'visit', 'task', 'incident', 'notification'],
  fo_commandcenter: [],
};
const APPEND = ['audit_entry', 'event_log', 'outbox', 'api_idempotency'];
/** Owned tables whose UPDATE is granted per column (or not at all, for attendance_event). */
const COL_UPDATE: Record<string, { role: string; cols: string[] }> = {
  attendance_event: { role: 'fo_attendance', cols: [] },
  location_point: { role: 'fo_attendance', cols: [] },   // 0010: insert and delete only; the point is never edited
  onboarding_case: { role: 'fo_onboarding', cols: ['state', 'approved_role_ref', 'gate_result', 'submitted_at', 'reviewed_by', 'reviewed_at', 'review_note'] },
  kyc_check: { role: 'fo_onboarding', cols: ['state', 'checked_at', 'provider_ref', 'result', 'score', 'masked', 'attempts', 'override_by', 'override_reason'] },
  face_template: { role: 'fo_onboarding', cols: ['state'] },
  correction: { role: 'fo_dayledger', cols: ['state', 'decided_by', 'decided_at', 'decision_note', 'resulting_event_ref', 'inside_closed_day'] },
  day_close: { role: 'fo_dayledger', cols: ['state', 'closed_at', 'closed_by', 'counts_at_close', 'open_exception_count', 'carried', 'reopen_note'] },
  media_item: { role: 'fo_history', cols: ['state'] },
  system_actor: { role: 'fo_history', cols: [] },
  report_run: { role: 'fo_reporting', cols: ['state', 'marked_sent_by', 'marked_sent_at', 'destination_note'] }, // 0008 section 12 (C17 R1), 0009 mark as sent
};

describe('rule 3: every grant equals the ownership table', () => {
  it('each of 11 module roles holds exactly the privileges the table gives it on all 54 tables', async () => {
    const owned = Object.values(OWN).flat();
    expect(owned.length + APPEND.length).toBe(TABLES.length); // the four append tables have no single owner; every other table has one
    expect(new Set(owned).size).toBe(owned.length);
    let checked = 0;
    const PRIVS = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'];
    for (const role of MODULE_ROLES) {
      const r = await db.query(
        `select t.name as t, p.name as p, has_table_privilege($1, 'public.' || t.name, p.name) as ok
         from unnest($2::text[]) as t(name), unnest($3::text[]) as p(name)`, [role, TABLES, PRIVS]);
      const got = new Map<string, Set<string>>();
      for (const row of r.rows) { checked++; if (row.ok) (got.get(row.t) ?? got.set(row.t, new Set()).get(row.t)!).add(row.p); }
      for (const t of TABLES) {
        const want = new Set<string>(['SELECT']);
        if (OWN[role].includes(t)) { want.add('INSERT'); if (!COL_UPDATE[t]) want.add('UPDATE'); }
        if (APPEND.includes(t) && role !== 'fo_commandcenter') want.add('INSERT');
        if (role === 'fo_history' && t === 'outbox') want.add('UPDATE');
        if (role === 'fo_attendance' && t === 'location_point') want.add('DELETE');   // 0010: personal data, the retention job and an erase delete it
        expect([...(got.get(t) ?? [])].sort(), `${role} on ${t}`).toEqual([...want].sort());
      }
    }
    expect(checked).toBe(11 * 54 * 7);
  });

  it('column UPDATE grants equal the columns each owner listed; attendance_event and system_actor have none', async () => {
    for (const [t, { role, cols }] of Object.entries(COL_UPDATE)) {
      const all = await db.query(`select column_name from information_schema.columns where table_schema = 'public' and table_name = $1`, [t]);
      for (const c of all.rows.map((x) => x.column_name as string)) {
        for (const m of MODULE_ROLES) {
          const r = await db.query(`select has_column_privilege($1, 'public.' || $2, $3, 'UPDATE') as ok`, [m, t, c]);
          expect(r.rows[0].ok, `${m} UPDATE ${t}.${c}`).toBe(m === role && cols.includes(c));
        }
      }
    }
  });

  it('EXECUTE on the SECURITY DEFINER functions is granted only where the table says', async () => {
    const fns: Record<string, string[]> = {
      'attendance_event_set_check(uuid,integer,integer,integer,boolean,smallint,integer,smallint,uuid,smallint,smallint[],jsonb)': ['fo_attendance'],
      'attendance_event_move(uuid,integer,integer)': ['fo_attendance'],
      'seed_org_defaults(uuid,uuid)': ['fo_config'],
      'seed_org_defaults_0007(uuid,uuid)': [], // 0008: reachable only through the wrapper
      'device_touch(uuid,timestamptz)': ['fo_attendance'], // 0008 section 7 (C02 R1)
    };
    for (const [fn, who] of Object.entries(fns)) {
      for (const m of MODULE_ROLES) {
        const r = await db.query(`select has_function_privilege($1, $2, 'EXECUTE') as ok`, [m, fn]);
        expect(r.rows[0].ok, `${m} EXECUTE ${fn}`).toBe(who.includes(m));
      }
    }
  });
});

describe('0008: admin scope, admin guard, one-time link expiry (K03, K04, K05, K10)', () => {
  const adminIns = `insert into admin (admin_id, staff_ref, login_email, display_name, role_ref, scope_all, scope_region_refs, scope_branch_refs, scope_post_refs, created_at, created_by, state)
                    values ($1, $2, $3, 'fx', $4, $5, $6::uuid[], $7::uuid[], '{}', now(), $8, $9)`;
  it('admin has the scope lists and no scope_branch_ref; staff_ref is required; scope_all stands alone', async () => {
    const c = await db.query(`select column_name, is_nullable from information_schema.columns where table_name = 'admin'
      and column_name in ('scope_branch_ref','scope_all','scope_region_refs','scope_branch_refs','scope_post_refs','staff_ref') order by column_name`);
    expect(c.rows).toEqual([
      { column_name: 'scope_all', is_nullable: 'NO' }, { column_name: 'scope_branch_refs', is_nullable: 'NO' },
      { column_name: 'scope_post_refs', is_nullable: 'NO' }, { column_name: 'scope_region_refs', is_nullable: 'NO' },
      { column_name: 'staff_ref', is_nullable: 'NO' },
    ]);
    await db.query('begin');
    try {
      const f = await fixtures(db);
      expect(await errCode(db, adminIns, [randomUUID(), null, 'a@example.test', f.role, false, [], [], f.actor, 6601]), 'no staff').toBe('23502');
      expect(await errCode(db, adminIns, [randomUUID(), f.staff, 'a@example.test', f.role, true, [], [f.branch], f.actor, 6601]), 'all plus a list').toBe('23514');
      expect(await errCode(db, adminIns, [randomUUID(), f.staff, 'a@example.test', f.role, false, [], [f.branch], f.actor, 6601])).toBeNull();
    } finally { await db.query('rollback'); }
  });

  it('one live admin row per staff member; identity columns freeze; no delete; scope and state may change', async () => {
    await db.query('begin');
    try {
      const f = await fixtures(db);
      const id = randomUUID();
      await db.query(adminIns, [id, f.staff, 'b@example.test', f.role, false, [], [f.branch], f.actor, 6602]);
      expect(await errCode(db, adminIns, [randomUUID(), f.staff, 'c@example.test', f.role, false, [], [], f.actor, 6601]), 'second live row').toBe('23505');
      expect(await errCode(db, `update admin set login_email = 'x@example.test' where admin_id = $1`, [id])).toBe('42501');
      expect(await errCode(db, `delete from admin where admin_id = $1`, [id])).toBe('42501');
      await db.query(`update admin set scope_branch_refs = '{}', scope_post_refs = array[$2::uuid], state = 6604 where admin_id = $1`, [id, f.post]);
      expect(await errCode(db, adminIns, [randomUUID(), f.staff, 'c@example.test', f.role, false, [], [], f.actor, 6601]), 'after the old row ended').toBeNull();
    } finally { await db.query('rollback'); }
  });

  it('an issued web sign-in row needs expires_at; a PIN row and an active row do not', async () => {
    await db.query('begin');
    try {
      const f = await fixtures(db);
      const ins = (kind: number, state: number, exp: string | null) => errCode(db,
        `insert into credential (credential_id, staff_ref, kind, secret_hash, set_at, failed_attempts, expires_at, created_at, created_by, state)
         values ($1, $2, $3, 'h', now(), 0, $4, now(), $5, $6)`, [randomUUID(), f.staff, kind, exp, f.actor, state]);
      expect(await ins(2, 4001, null), 'issued link without expiry').toBe('23514');
      expect(await ins(1, 4001, null), 'issued PIN').toBeNull();
      expect(await ins(2, 4001, '2030-01-01T00:00:00Z')).toBeNull();
    } finally { await db.query('rollback'); }
  });

  it('pass 4: device_touch only moves last_seen_at forward; conflict refs are kind 4 only and write-once; request_reason is 1..7', async () => {
    await db.query('begin');
    try {
      const f = await fixtures(db);
      const dev = randomUUID();
      await db.query(`insert into device (device_id, staff_ref, platform, app_version, created_at, created_by, state) values ($1, $2, 1, '1', now(), $3, 4102)`, [dev, f.staff, f.actor]);
      await db.query('set local role fo_attendance');
      expect(await errCode(db, `update device set last_seen_at = now() where device_id = $1`, [dev]), 'no UPDATE grant on device').toBe('42501');
      const touch = `select device_touch($1, $2::timestamptz) ok`;
      expect((await db.query(touch, [dev, '2030-01-02T00:00:00Z'])).rows[0].ok).toBe(true);
      expect((await db.query(touch, [dev, '2030-01-01T00:00:00Z'])).rows[0].ok, 'never backwards').toBe(false);
      expect((await db.query(touch, [randomUUID(), '2030-01-03T00:00:00Z'])).rows[0].ok, 'unknown device').toBe(false);
      await db.query('reset role');
      const kept = randomUUID(); const gone = randomUUID();
      await insertEvent(db, f, kept); await insertEvent(db, f, gone);
      const RAISE = `select exception_item_raise($1::uuid, $2::smallint, 2::smallint, $3::uuid, $4::uuid, $5::uuid, null::uuid, $6::uuid, now(), null::timestamptz, $7::text, $3::uuid, $8::uuid, $9::uuid) id`;
      const args = (kind: number, src: string, k: string | null, s: string | null) => [randomUUID(), kind, f.staff, f.branch, f.post, src, `${kind}:${src}:1`, k, s];
      const id = (await db.query(RAISE, args(4, kept, kept, gone))).rows[0].id;
      expect(await errCode(db, RAISE, args(1, randomUUID(), kept, null)), 'refs on another kind').toBe('23514');
      expect(await errCode(db, RAISE, args(4, randomUUID(), kept, kept)), 'kept and superseded differ').toBe('23514');
      expect(await errCode(db, `update exception_item set superseded_event_ref = null where exception_id = $1`, [id]), 'write-once').toBe('42501');
      const c = await db.query(`select pg_get_constraintdef(oid) d from pg_constraint where conname = 'correction_request_reason'`);
      expect(c.rows[0].d, 'request_reason check').toMatch(/request_reason >= 1\) AND \(request_reason <= 7/);
    } finally { await db.query('rollback'); }
  });
});

describe('rule 3: one writer role per table', () => {
  it('no module role holds DELETE or TRUNCATE on any table', async () => {
    const r = await db.query(`select grantee, table_name, privilege_type from information_schema.role_table_grants
      where table_schema = 'public' and grantee like 'fo\\_%' and privilege_type in ('DELETE', 'TRUNCATE')`);
    // 0010: location_point is personal data, not history; fo_attendance alone may DELETE it (retention and erase)
    expect(r.rows.map((x) => `${x.grantee} ${x.privilege_type} ${x.table_name}`)).toEqual(['fo_attendance DELETE location_point']);
  });

  it('a module role writes its own table and is refused on another module table', async () => {
    await db.query('begin');
    try {
      const f = await fixtures(db);
      await db.query('set local role fo_attendance');
      await insertEvent(db, f, randomUUID(), 2002); // own table: allowed
      expect(await errCode(db, `update staff set display_name = 'x' where staff_id = $1`, [f.staff]), 'attendance cannot write staff').toBe('42501');
      expect(await errCode(db, `insert into day_mark (day_mark_id, staff_ref, work_date, mark, needs_correction, excused, derivation_version, settings_bound, created_at, created_by, state)
        values ($1, $2, current_date, 1, false, false, 1, '{}', now(), $2, 6701)`, [randomUUID(), f.staff]), 'attendance cannot write day_mark').toBe('42501');
      expect(await errCode(db, `update work_interval set state = 2102`), 'attendance cannot write work_interval (rule 9 item 5)').toBe('42501');
      expect((await db.query('select count(*)::int n from staff')).rows[0].n).toBeGreaterThan(0); // SELECT elsewhere is allowed
    } finally { await db.query('rollback'); }
  });

  it('fo_attendance changes attendance_event only through the two functions', async () => {
    await db.query('begin');
    try {
      const f = await fixtures(db);
      const id = randomUUID();
      await insertEvent(db, f, id, 2002);
      await db.query('set local role fo_attendance');
      expect(await errCode(db, `update attendance_event set state = 2003 where event_id = $1`, [id]), 'direct update').toBe('42501');
      const set = `select attendance_event_set_check($1, 2003, 300, 450, false, 1::smallint, null, null, null, 2::smallint, '{1}'::smallint[], $2::jsonb) ok`;
      expect((await db.query(set, [id, BOUND])).rows[0].ok).toBe(true);
      expect((await db.query(set, [id, BOUND])).rows[0].ok, 'second call: row is no longer 2002').toBe(false);
      const move = `select attendance_event_move($1, $2, $3) ok`;
      expect((await db.query(move, [id, 2002, 2004])).rows[0].ok, 'stale from').toBe(false);
      expect((await db.query(move, [id, 2003, 2004])).rows[0].ok).toBe(true);
      expect(await errCode(db, move, [id, 2004, 2002]), 'illegal arrow').toBe('23514');
      const r = await db.query(`select state, check_result, geo_distance_m, settings_bound from attendance_event where event_id = $1`, [id]);
      expect(r.rows[0]).toMatchObject({ state: 2004, check_result: 2, geo_distance_m: 450 });
    } finally { await db.query('rollback'); }
  });

  it('fo_commandcenter is read-only', async () => {
    await db.query('begin');
    try {
      const f = await fixtures(db);
      await db.query('set local role fo_commandcenter');
      expect((await db.query('select count(*)::int n from post')).rows[0].n).toBeGreaterThan(0);
      expect(await errCode(db, `update post set name = 'y' where post_id = $1`, [f.post])).toBe('42501');
      expect(await errCode(db, `insert into audit_entry (entity_type, entity_id, seq, at, actor_id, actor_role, via, reason_code) values (20, $1, 1, now(), $1, 'system', 'x', 1)`, [randomUUID()])).toBe('42501');
    } finally { await db.query('rollback'); }
  });

  it('a business write and its audit row commit together, or both roll back (shared transaction)', async () => {
    const f = { id: randomUUID() };
    await db.query('begin');
    let fx;
    try {
      fx = await fixtures(db);
      await db.query('commit');
    } catch (e) { await db.query('rollback'); throw e; }
    try {
      // rollback case
      await db.query('begin');
      await db.query('set local role fo_attendance');
      await insertEvent(db, fx, f.id, 2002);
      await db.query(`insert into audit_entry (entity_type, entity_id, seq, at, actor_id, actor_role, via, reason_code, to_state) values (20, $1, 1, now(), $2, 'system', 'sync', 2, 2002)`, [f.id, fx.staff]);
      await db.query('rollback');
      const gone = await db.query(`select (select count(*) from attendance_event where event_id = $1)::int e, (select count(*) from audit_entry where entity_id = $1)::int a`, [f.id]);
      expect(gone.rows[0]).toEqual({ e: 0, a: 0 });
      // commit case
      await db.query('begin');
      await db.query('set local role fo_attendance');
      await insertEvent(db, fx, f.id, 2002);
      await db.query(`insert into audit_entry (entity_type, entity_id, seq, at, actor_id, actor_role, via, reason_code, to_state) values (20, $1, 1, now(), $2, 'system', 'sync', 2, 2002)`, [f.id, fx.staff]);
      await db.query('commit');
      const kept = await db.query(`select (select count(*) from attendance_event where event_id = $1)::int e, (select count(*) from audit_entry where entity_id = $1)::int a`, [f.id]);
      expect(kept.rows[0]).toEqual({ e: 1, a: 1 });
    } finally {
      // test rows cannot be deleted (E5 works), so this test leaves one event and one audit row. Use a scratch database.
    }
  });

  it('exception_item_raise lets any writing module raise, once, without INSERT rights', async () => {
    await db.query('begin');
    try {
      const f = await fixtures(db);
      await db.query('set local role fo_attendance');
      expect(await errCode(db, `insert into exception_item (exception_id, kind, severity, source_ref, raised_at, idempotency_key, created_at, created_by, state)
        values ($1, 1, 3, $2, now(), 'k', now(), $2, 4201)`, [randomUUID(), randomUUID()]), 'direct insert refused').toBe('42501');
      const src = randomUUID();
      const call = `select exception_item_raise($1::uuid, 1::smallint, 3::smallint, $2::uuid, $3::uuid, $4::uuid, null::uuid, $5::uuid, now(), null::timestamptz, $6::text, $2::uuid) id`;
      const a = await db.query(call, [randomUUID(), f.staff, f.branch, f.post, src, `1:${src}:1`]);
      const b = await db.query(call, [randomUUID(), f.staff, f.branch, f.post, src, `1:${src}:1`]); // retried raise
      expect(b.rows[0].id).toBe(a.rows[0].id);
      const n = await db.query(`select count(*)::int n from exception_item where source_ref = $1`, [src]);
      expect(n.rows[0].n).toBe(1);
      expect(await errCode(db, `update exception_item set state = 4204`), 'raiser cannot mutate').toBe('42501');
    } finally { await db.query('rollback'); }
  });
});

describe('rule 6: settings are effective-dated, the dates decide, the past is not rewritten', () => {
  const SQL = `insert into setting (setting_id, org_ref, scope_kind, key, value, unit, provenance, effective_from, effective_to, created_at, created_by, state)
     values ($1, $2, 1, 'geo_tolerance_m', $3::jsonb, 'm', 2, $4::timestamptz, $5::timestamptz, now(), $6, 6302)`;
  /** probe: returns the error code and rolls the insert back */
  const put = (id: string, org: string, actor: string, value: string, from: string, to: string | null = null) => errCode(db, SQL, [id, org, value, from, to, actor]);
  /** keep: the row stays for the rest of the test transaction */
  const add = (id: string, org: string, actor: string, value: string, from: string, to: string | null = null) => db.query(SQL, [id, org, value, from, to, actor]);

  it('a setting row changes only state and effective_to; no delete', async () => {
    await db.query('begin');
    try {
      const f = await fixtures(db);
      const id = randomUUID();
      await add(id, f.org, f.actor, '20', '2026-01-01T00:00:00Z');
      expect(await errCode(db, `update setting set value = '30' where setting_id = $1`, [id]), 'value frozen').toBe('42501');
      expect(await errCode(db, `delete from setting where setting_id = $1`, [id]), 'delete').toBe('42501');
      expect(await errCode(db, `update setting set effective_to = '2026-02-01T00:00:00Z' where setting_id = $1`, [id]), 'close in the past').toBe('42501');
      await db.query(`update setting set state = 6303, effective_to = now() + interval '1 day' where setting_id = $1`, [id]);
      expect(await errCode(db, `update setting set effective_to = now() + interval '2 day' where setting_id = $1`, [id]), 'effective_to write-once').toBe('42501');
    } finally { await db.query('rollback'); }
  });

  it('no two rows of one key and scope overlap; no insert starts before the latest row', async () => {
    await db.query('begin');
    try {
      const f = await fixtures(db);
      await add(randomUUID(), f.org, f.actor, '20', '2026-01-01T00:00:00Z', '2026-06-01T00:00:00Z');
      expect(await put(randomUUID(), f.org, f.actor, '25', '2026-03-01T00:00:00Z'), 'overlap').toBe('23P01');
      expect(await put(randomUUID(), f.org, f.actor, '25', '2026-01-01T00:00:00Z', '2026-06-01T00:00:00Z'), 'same window').toBe('23P01');
      await add(randomUUID(), f.org, f.actor, '30', '2026-06-01T00:00:00Z');
      expect(await put(randomUUID(), f.org, f.actor, '30', '2025-01-01T00:00:00Z', '2025-06-01T00:00:00Z'), 'backdated before the latest').toBe('42501');
      // a branch row may overlap the org row of the same key
      expect(await errCode(db, `insert into setting (setting_id, org_ref, scope_kind, branch_ref, key, value, unit, provenance, effective_from, created_at, created_by, state)
        values ($1, $2, 2, $3, 'geo_tolerance_m', '35', 'm', 2, '2026-07-01T00:00:00Z', now(), $4, 6302)`, [randomUUID(), f.org, f.branch, f.actor]), 'branch scope').toBeNull();
    } finally { await db.query('rollback'); }
  });
});
