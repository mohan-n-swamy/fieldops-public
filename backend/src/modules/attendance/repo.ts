// The only writer of attendance_event (BACKEND-CONTRACT rule 3). work_interval is C07's (rule 9 item 5).
// It implements C02's AttendanceStore (rule 9 item 4). Other modules reach it only as `attendanceStore`, re-exported by service.ts.
// It writes rows C01 created. It runs DDL never. Connect as DB role fo_attendance: INSERT only. No role holds UPDATE on the table:
// state and group C change only through C01's SECURITY DEFINER functions attendance_event_set_check and attendance_event_move.
import { roleVersionInForce } from '../identity';
import type { AttendanceStore, GroupC, ReceivedRow } from '../history/types';
import { ATTENDANCE_EVENT_STATE, ROLE_ASSIGNMENT_STATE } from '../../shared/state-codes';
import { SCHEMA_VERSION } from '../../shared/attendance-event';
import type { EventAB, Instant, PlanAssignment, Tx, Uuid } from './types';

export const EVENT_COLS = [
  'event_id', 'schema_version', 'origin', 'staff_ref', 'created_by', 'device_ref', 'device_seq', 'direction', 'occurred_at',
  'assignment_ref', 'schedule_ref', 'branch_ref', 'post_ref', 'off_plan_reason', 'lat_e6', 'lng_e6', 'accuracy_m', 'geo_fixed_at',
  'method', 'fallback_reason', 'pin_result', 'selfie_media_ref', 'mock_location', 'integrity', 'offline', 'sync_attempts',
  'received_at', 'clock_offset_ms', 'clock_skew', 'effective_at', 'role_ref', 'role_type', 'payload_hash', 'state',
] as const; // the same 34 columns as C02's ReceivedRow

export interface PostInfo { branch_ref: Uuid; org_ref: Uuid; time_zone: string; lat_e6: number; lng_e6: number; geo_radius_m: number }
export type StoredEvent = EventAB & { state: number; check_result: number | null; device_ref: Uuid | null };

const iso = (v: unknown): string | null => (v === null || v === undefined ? null : new Date(v as string | Date).toISOString());

export const attendanceRepo = {
  async postInfo(tx: Tx, post_ref: Uuid): Promise<PostInfo | null> {
    const r = await tx.query<PostInfo>(
      `select p.branch_ref, b.org_ref, b.time_zone, p.lat_e6, p.lng_e6, p.geo_radius_m
         from post p join branch b on b.branch_id = p.branch_ref where p.post_id = $1`, [post_ref]);
    return r.rows[0] ?? null;
  },

  // ---- C02 AttendanceStore: the sync procedure reaches attendance_event only through these five ----
  async byEventId(tx: Tx, event_id: Uuid): Promise<{ state: number; payload_hash: Buffer; check_reasons: number[] } | null> {
    const r = await tx.query<{ state: number; payload_hash: Buffer; check_reasons: number[] }>(
      'select state, payload_hash, check_reasons from attendance_event where event_id = $1', [event_id]);
    return r.rows[0] ?? null;
  },

  async seqSeen(tx: Tx, a: { device_ref: Uuid; device_seq: number }): Promise<boolean> {
    const r = await tx.query('select 1 from attendance_event where device_ref = $1 and device_seq = $2 limit 1', [a.device_ref, a.device_seq]);
    return r.rows.length > 0;
  },

  async deviceSeqs(tx: Tx, device_ref: Uuid): Promise<number[]> {
    const r = await tx.query<{ device_seq: string }>('select device_seq from attendance_event where device_ref = $1 order by device_seq', [device_ref]);
    return r.rows.map(x => Number(x.device_seq));
  },

  async insertReceived(tx: Tx, row: ReceivedRow): Promise<void> {
    const ph = EVENT_COLS.map((_, i) => `$${i + 1}`).join(',');
    await tx.query(`insert into attendance_event (${EVENT_COLS.join(',')}) values (${ph})`, EVENT_COLS.map(c => row[c]));
  },

  async get(tx: Tx, event_id: Uuid): Promise<StoredEvent | null> {
    const r = (await tx.query<any>('select * from attendance_event where event_id = $1', [event_id])).rows[0];
    if (!r) return null;
    return {
      event_id: r.event_id, origin: r.origin, staff_ref: r.staff_ref, direction: r.direction, method: r.method,
      fallback_reason: r.fallback_reason, branch_ref: r.branch_ref, post_ref: r.post_ref, schedule_ref: r.schedule_ref,
      assignment_ref: r.assignment_ref, off_plan_reason: r.off_plan_reason,
      lat_e6: r.lat_e6, lng_e6: r.lng_e6, accuracy_m: r.accuracy_m, geo_fixed_at: iso(r.geo_fixed_at),
      mock_location: r.mock_location, integrity: r.integrity, selfie_media_ref: r.selfie_media_ref,
      effective_at: iso(r.effective_at)!, clock_skew: r.clock_skew, role_type: r.role_type, role_ref: r.role_ref,
      state: r.state, check_result: r.check_result, device_ref: r.device_ref,
    };
  },

  /** Group C, settings_bound and the move out of 2002, through C01 attendance_event_set_check (compare-and-set on 2002). C02's argument shape. */
  async applyCheck(tx: Tx, a: { event_id: Uuid; group_c: GroupC; to_state: 2003 | 2004 }): Promise<void> {
    const c = a.group_c;
    const r = await tx.query<{ ok: boolean }>(
      `select attendance_event_set_check($1::uuid, $2::integer, $3::integer, $4::integer, $5::boolean, $6::smallint, $7::integer,
              $8::smallint, $9::uuid, $10::smallint, $11::smallint[], $12::jsonb) as ok`,
      [a.event_id, a.to_state, c.geo_radius_m, c.geo_distance_m, c.geo_inside, c.geo_trust, c.face_score, c.face_liveness,
       c.template_ref, c.check_result, c.check_reasons, JSON.stringify(c.settings_bound)]);
    if (!r.rows[0]?.ok) throw new Error(`attendance_event ${a.event_id} is not in 2002`);
  },

  /** State move through C01 attendance_event_move (compare-and-set). The C01 guard refuses an illegal arrow with 23514. */
  async move(tx: Tx, event_id: Uuid, from: number, to: number): Promise<void> {
    const r = await tx.query<{ ok: boolean }>('select attendance_event_move($1::uuid, $2::integer, $3::integer) as ok', [event_id, from, to]);
    if (!r.rows[0]?.ok) throw new Error(`attendance_event ${event_id} is not in ${from}`);
  },

  // ---- origin 2 (corrections, rule 11 item 1). Only addCorrectionEvent in service.ts calls these. ----
  async byCorrection(tx: Tx, correction_id: Uuid): Promise<Uuid | null> {
    const r = await tx.query<{ event_id: Uuid }>(
      'select event_id from attendance_event where correction_ref = $1 and origin = 2 order by received_at limit 1', [correction_id]);
    return r.rows[0]?.event_id ?? null;
  },

  /** The staff's role in force at `at`: the active role_assignment whose window covers it, at the newest version of that role key published by `at` (same read as C03 staffRole). */
  async roleAt(tx: Tx, staff_ref: Uuid, at: Instant): Promise<{ role_ref: Uuid; role_type: number } | null> {
    const r = await tx.query<{ role_ref: Uuid; role_type: number }>(
      `select coalesce(cur.role_id, r.role_id) as role_ref, coalesce(cur.role_type, r.role_type) as role_type
         from role_assignment ra join role r on r.role_id = ra.role_ref
         ${roleVersionInForce(['role_type'], '$2::timestamptz')}
        where ra.staff_ref = $1 and ra.state = $3 and ra.valid_from <= $2 and (ra.valid_to is null or ra.valid_to > $2)
          and r.role_type is not null
        limit 1`, [staff_ref, at, ROLE_ASSIGNMENT_STATE.active]);
    return r.rows[0] ?? null;
  },

  /** Same-day start (walk 2026-11-12): the staff member's FIRST field role grant, when it began later than `at` on the same local day of the branch zone.
   *  A correction timed after the shift start but before the approval instant has no role in force at `at`; this is the role the person was approved with that day. */
  async firstRoleSameDay(tx: Tx, staff_ref: Uuid, at: Instant, branch_ref: Uuid): Promise<{ role_ref: Uuid; role_type: number; valid_from: Instant } | null> {
    const r = await tx.query<{ role_ref: Uuid; role_type: number; valid_from: Date }>(
      `select ra.role_ref, r.role_type, ra.valid_from from role_assignment ra join role r on r.role_id = ra.role_ref join branch b on b.branch_id = $3
        where ra.staff_ref = $1 and r.role_type is not null and ra.state in (4401, 4402, 4403, 4404) and ra.valid_from > $2
          and (ra.valid_from at time zone b.time_zone)::date = ($2::timestamptz at time zone b.time_zone)::date
          and not exists (select 1 from role_assignment e join role er on er.role_id = e.role_ref where e.staff_ref = $1 and er.role_type is not null and e.valid_from <= $2)
        order by ra.valid_from limit 1`, [staff_ref, at, branch_ref]);
    return r.rows[0] ? { ...r.rows[0], valid_from: new Date(r.rows[0].valid_from).toISOString() } : null;
  },

  /** lld 8.2 E19: origin 2, method null, check_result 1, geo_trust 0, settings_bound {} (no threshold was read), born accepted. */
  async insertCorrectionEvent(tx: Tx, e: { event_id: Uuid; staff_ref: Uuid; created_by: Uuid; direction: number; occurred_at: Instant;
    schedule_ref: Uuid | null; branch_ref: Uuid; post_ref: Uuid; role_ref: Uuid; role_type: number; payload_hash: Buffer;
    correction_ref: Uuid; supersedes_event_ref: Uuid | null }): Promise<void> {
    await tx.query(
      `insert into attendance_event (event_id, schema_version, origin, staff_ref, created_by, direction, occurred_at, schedule_ref, branch_ref,
              post_ref, offline, received_at, effective_at, role_ref, role_type, payload_hash, geo_trust, check_result, check_reasons,
              settings_bound, correction_ref, supersedes_event_ref, state)
       values ($1, $2, 2, $3, $4, $5, $6, $7, $8, $9, false, now(), $6, $10, $11, $12, 0, 1, '{}', '{}'::jsonb, $13, $14, $15)`,
      [e.event_id, SCHEMA_VERSION, e.staff_ref, e.created_by, e.direction, e.occurred_at, e.schedule_ref, e.branch_ref, e.post_ref,
       e.role_ref, e.role_type, e.payload_hash, e.correction_ref, e.supersedes_event_ref, ATTENDANCE_EVENT_STATE.accepted]);
  },

  async staffState(tx: Tx, staff_ref: Uuid): Promise<number> {
    const r = await tx.query<{ state: number }>('select state from staff where staff_id = $1', [staff_ref]);
    if (!r.rows[0]) throw new Error(`staff ${staff_ref} not found`);
    return r.rows[0].state;
  },

  async roleFaceRequired(tx: Tx, role_ref: Uuid): Promise<boolean> {
    const r = await tx.query<{ face_required: boolean }>('select face_required from role where role_id = $1', [role_ref]);
    if (!r.rows[0]) throw new Error(`role ${role_ref} not found`);
    return r.rows[0].face_required;
  },

  /** Last accepted fix before this event, for the implausible-jump rule. */
  async prevFix(tx: Tx, staff_ref: Uuid, before: Instant): Promise<{ lat_e6: number; lng_e6: number; at: Instant } | null> {
    const r = await tx.query<any>(
      `select lat_e6, lng_e6, effective_at from attendance_event
        where staff_ref = $1 and state = 2004 and lat_e6 is not null and lng_e6 is not null and effective_at < $2
        order by effective_at desc, device_seq desc limit 1`, [staff_ref, before]);
    const x = r.rows[0];
    return x ? { lat_e6: x.lat_e6, lng_e6: x.lng_e6, at: iso(x.effective_at)! } : null;
  },

  /** Confirmed (1802) assignments in force on the event's local day in the branch time zone. A schedule that crosses midnight also covers the day before. */
  async assignmentsOn(tx: Tx, staff_ref: Uuid, effective_at: Instant, time_zone: string): Promise<PlanAssignment[]> {
    const r = await tx.query<PlanAssignment>(
      `with d as (select (($2::timestamptz) at time zone $3)::date as day)
       select a.assignment_id as assignment_ref, a.schedule_ref, a.post_ref, a.state
         from assignment a join schedule s on s.schedule_id = a.schedule_ref, d
        where a.staff_ref = $1 and a.state = 1802
          and ( (a.valid_from <= d.day and (a.valid_to is null or a.valid_to >= d.day)
                 and extract(isodow from d.day)::smallint = any(s.days))
             or (s.crosses_midnight and a.valid_from <= d.day - 1 and (a.valid_to is null or a.valid_to >= d.day - 1)
                 and extract(isodow from d.day - 1)::smallint = any(s.days)) )`,
      [staff_ref, effective_at, time_zone]);
    return r.rows;
  },
};
export type AttendanceRepo = typeof attendanceRepo;
/** Compile-time proof that the repo is C02's port (rule 9 item 4). tsc fails here if either side drifts. */
export const attendanceStore: AttendanceStore = attendanceRepo;
