// Each module's Deps, built once from its providers (C15). No port here returns a made-up answer: a value with no provider
// yet is a required input of buildDeps, or a NEEDS_LIVE_WIRE throw inside C04's vendor files.
import { randomUUID } from 'node:crypto';
import { buildProdAdapters, loadSettings, pgConsentGate, type Queryable, type ResultStore } from '../adapters';
import { attendanceStore, evaluateStored, type Deps as AttendanceDeps } from '../modules/attendance';
import { dayledgerDeps, closedDay, DayLedgerError, raise, recomputeForEvent, workDateOf } from '../modules/dayledger';
import { periodExported } from '../modules/reporting';
import type { SyncDeps } from '../modules/history/types';
import { identityPort } from '../modules/identity';
import { activeFaceTemplate, isDeployable, media as onboardingMedia, actors as onboardingActors, type Deps as OnboardingDeps } from '../modules/onboarding';
import type { RosterDeps } from '../modules/coverage';
import { appendAudit, systemActor, type Tx, type Uuid, type Instant } from '../modules/platform';
import { isStored } from '../modules/platform';
import { ATTENDANCE_EVENT_STATE } from '../shared/state-codes';
import { withRole, type ModuleRole, type Pool } from './db';
import { intSettingAt, orgOfStaff, settingAt } from './settings';

/** Run f as `role` inside the caller's transaction, then give the transaction its previous role back (C09 asOwner, any group). */
export function asRole<A extends unknown[], R>(role: ModuleRole, f: (tx: Tx, ...a: A) => Promise<R>): (tx: Tx, ...a: A) => Promise<R> {
  return async (tx, ...a) => {
    const prev = (await tx.query<{ r: string }>('select current_user as r')).rows[0]!.r;
    await tx.query(`select set_config('role', $1, true)`, [role]);
    const r = await f(tx, ...a);
    await tx.query(`select set_config('role', $1, true)`, [prev]);
    return r;
  };
}

/** shortcut: no cross-call result cache for C04 (a retried face match calls the vendor again); upgrade with a result table when D2 is decided. */
const callStore = (): ResultStore => { const m = new Map<string, unknown>(); return { get: async (k) => m.get(k), put: async (k, v) => { m.set(k, v); } }; };
/** C04 production adapters for one call, with the settings in force at `at` (rule 6). Vendors throw NEEDS_LIVE_WIRE until D1 and D2. */
async function adaptersAt(db: Queryable & Tx, at: Instant, staff_ref: Uuid) {
  const org = await orgOfStaff(db, staff_ref);
  const unset = { num: () => undefined, list: () => undefined, str: () => undefined };   // no org row: every key reads unset
  const s = org ? await loadSettings(db, org, null, at) : unset;
  return buildProdAdapters(s, pgConsentGate(db, () => at), callStore(), () => at);
}

/** C06 evaluateStored ports: C03 device state, C05 activeFaceTemplate, C04 face.match. */
export const attendanceDeps = (now: () => Instant): AttendanceDeps => {
  return {
    deviceState: identityPort.deviceState,
    // attendance_event.template_ref is a uuid column ("the face template used"): record our face_template_id, never the vendor's text reference.
    faceTemplate: async (tx, staff_ref) => { const t = await activeFaceTemplate(tx, staff_ref); return t ? { template_ref: t.face_template_id } : null; },
    faceMatch: async (tx, a) => {
      const t = await activeFaceTemplate(tx, a.staff_ref);
      if (!t) return { pass: false, score: null, liveness: 'not_run', reason: 'no_template' };
      return (await adaptersAt(tx, now(), a.staff_ref)).face.match({ staff_ref: a.staff_ref, template_ref: t.template_ref, selfie_media_ref: a.selfie_media_ref });
    },
  };
};

/** C05 Deps. C05 runs as fo_onboarding and calls C03 for staff and role writes, so each C03 write runs as fo_identity. The vendor
 *  calls have no transaction: they read settings and consent on their own fo_reader connection. */
export function onboardingDeps(pool: Pool, now: () => Instant): OnboardingDeps {
  const reader = <T>(fn: (tx: Tx) => Promise<T>) => withRole(pool, 'fo_reader', fn);
  return {
    audit: { append: (tx, a) => appendAudit(tx, a) },
    identity: {
      createStaff: asRole('fo_identity', identityPort.createStaff),
      moveStaff: asRole('fo_identity', identityPort.moveStaff),
      setOnboardingProgress: asRole('fo_identity', identityPort.setOnboardingProgress),
      grantRole: asRole('fo_identity', identityPort.grantRole),
    },
    settings: { get: (tx, key, at) => settingAt(tx, { key, at }) },
    media: onboardingMedia,      // C02 isStored (C05 index.ts binding)
    actors: onboardingActors,    // C02 systemActor
    face: { enroll: (i) => reader(async (tx) => (await adaptersAt(tx, now(), i.staff_ref)).face.enroll(i)) },
    now,
  };
}

/** C08 roster ports: C02 appendAudit and the C05 deploy gate (read only, so it runs as the roster transaction's role). */
export const rosterDeps = (onboarding: OnboardingDeps): RosterDeps => ({
  audit: appendAudit,
  newId: randomUUID,
  deployable: (tx, staff_ref) => isDeployable(tx, onboarding, staff_ref),
});

/**
 * C02 SyncDeps for one staff member's events (rule 12 item 40). The sync runs as fo_attendance (C02 decision 3). closedDay,
 * raiseException and recompute are C07's closedDay, raise and recomputeForEvent with these adapters:
 * - closedDay: C07 needs staff_ref, which C02's port does not pass; it is the staff this object was built for.
 *   period_exported is C17 periodExported for the branch and work date C07 workDateOf gives (a provisional date answers false).
 * - raiseException: C07 raise takes no raised_at (it stamps its own clock) and keeps C02's idempotency_key.
 * - recompute: C07 needs post_ref, schedule_ref and who. C02 calls it right after it accepts the event in the same transaction,
 *   so the adapter reads that accepted event back by (staff_ref, effective_at); who is the dayledger system actor. It writes C07
 *   tables, so it runs as fo_dayledger.
 */
export function syncDeps(pool: Pool, now: () => Instant, staff_ref: Uuid): SyncDeps {
  const att = attendanceDeps(now);
  return {
    withTx: (fn) => withRole(pool, 'fo_attendance', fn),
    now,
    store: attendanceStore,
    loadSettings: async (tx, at) => {
      const org_ref = await orgOfStaff(tx, staff_ref);
      return {
        clock_skew_tolerance_ms: await intSettingAt(tx, { key: 'clock_skew_tolerance_ms', at, org_ref }),
        sync_batch_max: await intSettingAt(tx, { key: 'sync_batch_max', at, org_ref }),
      };
    },
    systemActor,
    postBranch: async (tx, post_ref) => (await tx.query<{ branch_ref: Uuid }>('select branch_ref from post where post_id = $1', [post_ref])).rows[0] ?? null,
    staffRole: async (tx, a) => {
      const r = await identityPort.staffRole(tx, a.staff_ref, a.at);
      if (!r || r.role_type === null) throw new Error('no_role_in_force'); // rule 12 item 10; the event is not stored, the phone resends
      return { role_ref: r.role_ref, role_type: r.role_type };
    },
    mediaPresent: isStored,
    evaluate: (tx, event_id) => evaluateStored(tx, att, event_id),
    closedDay: async (tx, a) => {
      try {
        const w = await workDateOf(tx, { staff_ref, post_ref: a.post_ref, schedule_ref: a.schedule_ref, at: a.effective_at });
        return { ...(await closedDay(tx, { ...a, staff_ref })), period_exported: w ? await periodExported(tx, { branch_ref: w.b.branch_ref, date: w.date }) : false };
      } catch (e) {
        // The day windows were not in force at the punch's instant (a punch dated before the org's seeds): no day can have been closed or exported then. Without this the
        // whole settle rolled back and the held punch stayed at received (walk B4, second leg).
        if (e instanceof DayLedgerError && e.code === 'setting_missing') return { day_closed: false, period_exported: false };
        throw e;
      }
    },
    raiseException: asRole('fo_dayledger', async (tx, a) => {
      await raise(tx, dayledgerDeps, { kind: a.kind, source_ref: a.source_ref, staff_ref: a.staff_ref, branch_ref: a.branch_ref,
        post_ref: a.post_ref, schedule_ref: a.schedule_ref, idempotency_key: a.idempotency_key });
    }),
    recompute: asRole('fo_dayledger', async (tx, a) => {
      const ev = (await tx.query<{ post_ref: Uuid; schedule_ref: Uuid | null }>(
        `select post_ref, schedule_ref from attendance_event where staff_ref = $1 and effective_at = $2::timestamptz and state = $3
          order by received_at desc limit 1`, [a.staff_ref, a.effective_at, ATTENDANCE_EVENT_STATE.accepted])).rows[0];
      if (!ev) throw new Error(`recompute: no accepted event of ${a.staff_ref} at ${a.effective_at}`);
      const who = { actor_id: await systemActor(tx, 'dayledger'), actor_role: 'system' as const, via: 'sync' };
      await recomputeForEvent(tx, dayledgerDeps, { staff_ref: a.staff_ref, post_ref: ev.post_ref, schedule_ref: ev.schedule_ref, effective_at: a.effective_at, who });
    }),
  };
}
