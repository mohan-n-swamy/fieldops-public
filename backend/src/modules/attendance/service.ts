// Attendance spine, server side. Check-in, check-out, break start and break end all arrive as one event (direction 1 to 4).
// C02 (sync) owns the sequence (rule 9 item 4): structural check, dedup, clock stamp, the per-staff lock, the insert at 2002 through
// attendanceRepo (its AttendanceStore), the history rows, applyCheck and the failed-check exception, in one transaction.
// C06 gives it evaluateStored (C02's `evaluate` port), which writes nothing, moveEvent for later state changes (C11 and C07 call it)
// and addCorrectionEvent for the origin 2 event of a correction (only C07 calls it). Rule 11 item 1.
// A failed check never rejects a punch (lld 0).
import { randomUUID } from 'node:crypto';
import { appendAudit, type ActorRole, type AuditAppend } from '../platform/audit';
import { payloadHash } from '../history/reconcile';
import { ATTENDANCE_EVENT_STATE as ST, AUDIT_REASON, CHECK_REASON, DIRECTION } from '../../shared/state-codes';
import { evaluatePunch } from './evaluatePunch';
import { loadCheckSettings, SettingMissing } from './settings';
import { attendanceRepo, type AttendanceRepo } from './repo';
import type { EvalCtx, FaceMatchOut, Instant, StoredCheck, Tx, Uuid } from './types';

// C02's SyncDeps.store. Re-exported here so no other module imports repo.ts (rule 3).
export { attendanceStore } from './repo';

/** Legal moves, the same arrows the C01 guard trigger enforces (lld 4.1). The database refuses anything else. */
export const EVENT_MOVES: Record<number, number[]> = {
  [ST.received]: [ST.pending_approval, ST.accepted],
  [ST.pending_approval]: [ST.accepted, ST.declined],
  [ST.accepted]: [ST.declined, ST.superseded],
  [ST.declined]: [], [ST.superseded]: [],
};

export class PunchError extends Error {
  constructor(public code: 'illegal_move', msg?: string) { super(msg ?? code); this.name = 'PunchError'; }
}

// Ports of the check run. Other components fill them. C06 only calls them. A missing port is a STOP, never a stub in src.
export interface Deps {
  repo?: AttendanceRepo;
  /** C03: device.state for the device that sent the event (C03 owns the `device` table, C01 0007). */
  deviceState(tx: Tx, device_ref: Uuid): Promise<number | null>;
  /** C05/C04: the staff's active face template, or null. */
  faceTemplate(tx: Tx, staff_ref: Uuid): Promise<{ template_ref: string } | null>;
  /** C04 adapter face.match. Never throws (lld 5.1). The selfie bytes are read by the adapter from media. */
  faceMatch(tx: Tx, a: { staff_ref: Uuid; selfie_media_ref: Uuid }): Promise<FaceMatchOut>;
}

/**
 * C02's `evaluate(tx, event_id)` port, lld 9.2 step 6. Reads the stored 2002 event and returns group C. Writes nothing:
 * C02 calls store.applyCheck, writes the audit and event log rows and raises the failed-check exception.
 * A geo key that is unset does NOT throw (loop 4): the check comes back held with reason settings_missing and a note naming the key.
 */
export async function evaluateStored(tx: Tx, d: Deps, event_id: Uuid): Promise<StoredCheck> {
  const repo = d.repo ?? attendanceRepo;
  const e = await repo.get(tx, event_id);
  if (!e) throw new Error(`attendance_event ${event_id} not found`);
  if (e.state !== ST.received) throw new Error(`attendance_event ${event_id} is not in 2002`);

  const post = await repo.postInfo(tx, e.post_ref);
  if (!post) throw new Error(`post ${e.post_ref} not found`);
  let cs: Awaited<ReturnType<typeof loadCheckSettings>>;
  try {
    cs = await loadCheckSettings(tx, { org_ref: post.org_ref, branch_ref: post.branch_ref, at: e.effective_at,
      post: { post_id: e.post_ref, lat_e6: post.lat_e6, lng_e6: post.lng_e6, geo_radius_m: post.geo_radius_m } });
  } catch (err) {
    // Loop 4 (walk B4): a setting in force at the punch's own instant is missing and cannot be set back in time. The punch is HELD for a person with a reason a
    // supervisor can read, never left at received (that blocked the whole media queue). A supervisor decides it like any held punch.
    if (!(err instanceof SettingMissing)) throw err;
    return { geo_radius_m: null, geo_distance_m: null, geo_inside: null, geo_trust: 0, face_score: null, face_liveness: 3, template_ref: null,
      check_reasons: [CHECK_REASON.settings_missing], check_result: 2, settings_bound: {}, note: `settings missing: ${err.key} was not in force when the punch was made` };
  }
  const isBreak = e.direction === DIRECTION.break_start || e.direction === DIRECTION.break_end;
  const ctx: EvalCtx = {
    staff: { state: await repo.staffState(tx, e.staff_ref) },
    role: { face_required: await repo.roleFaceRequired(tx, e.role_ref) },
    device: e.device_ref ? { state: (await d.deviceState(tx, e.device_ref)) ?? 0 } : null,
    fence: cs.fence,
    template: await d.faceTemplate(tx, e.staff_ref),
    prev: await repo.prevFix(tx, e.staff_ref, e.effective_at),
    assignments: await repo.assignmentsOn(tx, e.staff_ref, e.effective_at, post.time_zone),
    face: e.method === 2 && e.selfie_media_ref && !isBreak ? await d.faceMatch(tx, { staff_ref: e.staff_ref, selfie_media_ref: e.selfie_media_ref }) : null,
    geoSettings: cs.geo,
    allowAnySite: cs.allow_any_site,
  };
  return { ...evaluatePunch(e, ctx), settings_bound: cs.settings_bound };
}

// ---- writes after the sync: moveEvent and addCorrectionEvent (rule 11 item 1) ----------------------------------------
/** The write path's own ports. The default is C02 appendAudit (rule 3: the audit row commits with the move). Tests pass their own. */
export interface WriteDeps { repo?: AttendanceRepo; audit(tx: Tx, a: AuditAppend): Promise<number> }
const WRITE: WriteDeps = { audit: appendAudit };
export interface Who { actor_id: Uuid; actor_role: ActorRole; via: string }

/** The attendance DB role (C01 0001). Its writes on attendance_event run as this role, whoever called. */
export const ATTENDANCE_ROLE = 'fo_attendance';
/**
 * Run fn as fo_attendance inside the caller's transaction, then give the transaction its previous role back (SET LOCAL, the
 * same pattern as C09 asOwner). C07 calls in as fo_dayledger, which holds no right on attendance_event. On a throw the role is
 * left as is: the caller's transaction rolls back, and that undoes SET LOCAL too.
 */
async function asAttendance<T>(tx: Tx, fn: () => Promise<T>): Promise<T> {
  const prev = (await tx.query<{ r: string }>('select current_user as r')).rows[0]!.r;
  if (prev === ATTENDANCE_ROLE) return fn();
  await tx.query(`select set_config('role', $1, true)`, [ATTENDANCE_ROLE]);
  const r = await fn();
  await tx.query(`select set_config('role', $1, true)`, [prev]);
  return r;
}

/**
 * punch.move: the one door for a state change after the check (supervisor approve or decline of a held punch, correction
 * effects). C11 and C07 call it. Runs C01 attendance_event_move (compare-and-set) as fo_attendance and writes the audit row in
 * the caller's transaction (E5). Throws PunchError on an arrow lld 4.1 does not have, and an Error when the row is not in `from`.
 */
export async function moveEvent(tx: Tx, a: {
  event_id: Uuid; from: number; to: number; actor_id: Uuid; actor_role: ActorRole; via: string; reason_code: number; reason_text?: string;
}, d: WriteDeps = WRITE): Promise<void> {
  if (!EVENT_MOVES[a.from]?.includes(a.to)) throw new PunchError('illegal_move', `illegal event move ${a.from} -> ${a.to}`);
  await asAttendance(tx, async () => {
    await (d.repo ?? attendanceRepo).move(tx, a.event_id, a.from, a.to);
    await d.audit(tx, { entity_type: 20, entity_id: a.event_id, actor_id: a.actor_id, actor_role: a.actor_role, via: a.via,
      reason_code: a.reason_code, reason_text: a.reason_text, from_state: a.from, to_state: a.to, source_event_id: a.event_id });
  });
}

export class CorrectionEventError extends Error {
  constructor(public code: 'no_role_in_force', msg: string) { super(`${code}: ${msg}`); this.name = 'CorrectionEventError'; }
}

/**
 * The origin 2 event of an approved correction (lld 8.2 E19, rule 11 item 1). Only C07 calls it, inside its own transaction.
 * Written as fo_attendance, born accepted (2004) with correction_ref set, effective_at = occurred_at (lld 3.1 origin 2).
 * Idempotent on correction_id: a second call returns the first event. role_ref and role_type are the staff's role in force at
 * occurred_at. supersedes_event_ref is set for a change_time (kind 3); C07 moves the old event itself through moveEvent.
 */
export async function addCorrectionEvent(tx: Tx, a: {
  correction_id: Uuid; staff_ref: Uuid; branch_ref: Uuid; post_ref: Uuid; schedule_ref: Uuid | null; direction: number;
  occurred_at: Instant; who: Who; supersedes_event_ref?: Uuid | null;
}, d: WriteDeps = WRITE): Promise<{ event_id: Uuid }> {
  const repo = d.repo ?? attendanceRepo;
  return asAttendance(tx, async () => {
    await tx.query('select pg_advisory_xact_lock(hashtextextended($1::text, 0))', [`correction_event:${a.correction_id}`]);
    const seen = await repo.byCorrection(tx, a.correction_id);
    if (seen) return { event_id: seen };
    let role = await repo.roleAt(tx, a.staff_ref, a.occurred_at);
    // Same-day start: nobody held a field role at occurred_at, but the first one was granted LATER THE SAME LOCAL DAY (the person was approved today and really started
    // earlier). The role the person was approved with is used, and the audit row says so. A date before the approval day stays refused.
    const sameDay = role ? null : await repo.firstRoleSameDay(tx, a.staff_ref, a.occurred_at, a.branch_ref);
    if (!role && sameDay) role = sameDay;
    if (!role) throw new CorrectionEventError('no_role_in_force', `staff ${a.staff_ref} has no role at ${a.occurred_at}`);
    const event_id = randomUUID(); // server-minted: an origin 2 event has no device
    await repo.insertCorrectionEvent(tx, {
      event_id, staff_ref: a.staff_ref, created_by: a.who.actor_id, direction: a.direction, occurred_at: a.occurred_at,
      schedule_ref: a.schedule_ref, branch_ref: a.branch_ref, post_ref: a.post_ref, role_ref: role.role_ref, role_type: role.role_type,
      payload_hash: payloadHash({ correction_id: a.correction_id, staff_ref: a.staff_ref, direction: a.direction, occurred_at: a.occurred_at,
        post_ref: a.post_ref, schedule_ref: a.schedule_ref, supersedes_event_ref: a.supersedes_event_ref ?? null }),
      correction_ref: a.correction_id, supersedes_event_ref: a.supersedes_event_ref ?? null,
    });
    await d.audit(tx, { entity_type: 20, entity_id: event_id, actor_id: a.who.actor_id, actor_role: a.who.actor_role, via: a.who.via,
      reason_code: AUDIT_REASON.correction_applied,
      reason_text: sameDay ? `correction ${a.correction_id}; no role was in force at ${a.occurred_at}, the role from the same-day approval at ${sameDay.valid_from} was used` : `correction ${a.correction_id}`, from_state: null, to_state: ST.accepted,
      source_event_id: event_id });
    return { event_id };
  });
}
