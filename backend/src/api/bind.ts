// Binds the ports to the owner modules (rule 3, rule 11). One request = one transaction. Each port runs as its owner's DB role
// inside that transaction (SET LOCAL ROLE), so a C06 write runs as fo_attendance and a C07 write as fo_dayledger, and any
// throw rolls back every write of the request together, including the api_idempotency row.
import {
  authenticate, canReopen, identityPort, loadActor, postActivate, postAdmin, postAdminEnd, postDeviceReset, postPhoneUnlock, postPinReset,
  postSetPassword, postSignOut, postWebSignIn, postWebSignInReset, postWebSignInUnlock, putAdminRole, putAdminScope, type IdentityRouteDeps,
} from '../modules/identity';
import { correctionReasons, dayledgerDeps, dayMarksFor, DayLedgerError, DAY_MARK_RANGE_MAX, openInterval, syncConflicts } from '../modules/dayledger';
import { assign, CoverageError, coverageText, endAssignment, getAssignment, todayFor, type RosterDeps } from '../modules/coverage';
import { attendanceStore, dutyNow, exitViews } from '../modules/attendance';
import { trailSettings } from '../wiring/settings';
import { ackThrough } from '../modules/history/reconcile';
import { getExceptionDetail, listExceptions, resolveException, QueueAbort, type AttendancePort, type DayLedgerPort, type Deps as QueueDeps } from '../modules/dayledger/queue';
import { EXCEPTION_KIND } from '../shared/state-codes';
import type { Instant, Principal, Scope, TodayResponse, TodayShift, Uuid } from '../shared/wire';
import { ApiError } from './http';
import { todayDay } from './phone-reads';
import type { Ports, RouteExtras, Session, Tx, TxKind } from './ports';

/** The NOLOGIN group of each owner (C01 0001). The API login role is a NOINHERIT member of these, so it can do nothing until a role is set. */
export const OWNER_ROLE = {
  reader: 'fo_reader', dayledger: 'fo_dayledger', attendance: 'fo_attendance',
  history: 'fo_history',   // E07 media receipt (C02 receiveMedia, rule 12 item 18)
  roster: 'fo_roster',     // E28 (C08 assign, endAssignment)
  identity: 'fo_identity', // sessions, sign-in, phone and admin calls (C03)
  reporting: 'fo_reporting', // E23 payroll export (C17, 0008 section 12)
  config: 'fo_config',       // E24 to E26, E37 (config module)
  onboarding: 'fo_onboarding', // E04, E10 to E12, E14, E15 (C05)
} as const;
export type Owner = keyof typeof OWNER_ROLE;
/** The role a route's transaction starts as. */
export const TX_ROLE: Record<TxKind, string> = {
  read: OWNER_ROLE.reader, dayledger: OWNER_ROLE.dayledger, roster: OWNER_ROLE.roster, identity: OWNER_ROLE.identity, reporting: OWNER_ROLE.reporting,
  config: OWNER_ROLE.config, onboarding: OWNER_ROLE.onboarding, attendance: OWNER_ROLE.attendance,
};

/** A pg PoolClient fits. */
export interface PgClient extends Tx { release(): void }

/** Ports.withTx. begin, set the role, run, commit. On any throw: rollback, release, rethrow the same error. */
export function makeWithTx(connect: () => Promise<PgClient>): Ports['withTx'] {
  return async (kind, fn) => {
    const c = await connect();
    try {
      await c.query('begin');
      await c.query(`select set_config('role', $1, true)`, [TX_ROLE[kind]]);
      const r = await fn(c);
      await c.query('commit');
      return r;
    } catch (e) {
      await c.query('rollback').catch(() => undefined); // the first error is the one the caller needs
      throw e;
    } finally {
      c.release();
    }
  };
}

/** Wraps a port so it runs as its owner's role, then gives the transaction its previous role back.
 *  On a throw the role is left as is: the request transaction rolls back, and that undoes SET LOCAL too. */
export function asOwner<A extends unknown[], R>(owner: Owner, f: (tx: Tx, ...a: A) => Promise<R>): (tx: Tx, ...a: A) => Promise<R> {
  return async (tx, ...a) => {
    const prev = (await tx.query<{ r: string }>('select current_user as r')).rows[0]!.r;
    await tx.query(`select set_config('role', $1, true)`, [OWNER_ROLE[owner]]);
    const r = await f(tx, ...a);
    await tx.query(`select set_config('role', $1, true)`, [prev]);
    return r;
  };
}

/** A number setting in force at `at` (rule 6, rule 11 item 9): picked by effective_from and effective_to, never by state.
 *  A branch row beats the org row. null = unset. */
export async function settingNumberAt(tx: Tx, a: { key: string; branch_ref: Uuid; at: Instant }): Promise<number | null> {
  const r = await tx.query<{ value: unknown }>(
    `select s.value from setting s join branch b on b.branch_id = $2
      where s.key = $1 and s.org_ref = b.org_ref and (s.branch_ref is null or s.branch_ref = $2)
        and s.effective_from <= $3::timestamptz and (s.effective_to is null or s.effective_to > $3::timestamptz)
      order by (s.branch_ref is null), s.effective_from desc limit 1`, [a.key, a.branch_ref, a.at]);
  const v = r.rows[0]?.value;
  return typeof v === 'number' && Number.isSafeInteger(v) ? v : null;
}

/** A caller C03 cannot resolve sees nothing (fails closed). */
const NO_SCOPE: Scope = { all: false, branch_refs: [], post_refs: [] };

/** Ports.scopeFor and Ports.canReopen from C03 (rule 11 item 4). */
export function bindIdentity(a: { withTx: Ports['withTx']; now: () => Instant }): Pick<Ports, 'scopeFor' | 'canReopen'> {
  return {
    scopeFor: (s: Session) => a.withTx('read', async tx => (await loadActor(tx, s.staff_ref, a.now()))?.scope ?? NO_SCOPE),
    canReopen: async (tx: Tx, s: Session) => {
      const actor = await loadActor(tx, s.staff_ref, a.now());
      return actor !== null && canReopen(tx, actor);
    },
  };
}

/** C11's queue takes supervisors and up; ROUTE_ROLES already refuses a field worker, this is the type-level guard. */
function queueCaller(p: Principal): Parameters<typeof listExceptions>[1] {
  if (p.actor_role === 'field_worker') throw new ApiError(403, 'forbidden', 'this role may not call this');
  return { actor_id: p.actor_id, actor_role: p.actor_role, scope: p.scope };
}

/** R10: a geo_exit item (kind 6) carries when he left, when he came back (or that he is still out) and how far, read from the shift's stored points. */
async function withExit(tx: Tx, items: Array<{ exception_id: Uuid; kind: number; source_ref: Uuid; exit?: unknown }>, at: Instant): Promise<void> {
  const exits = items.filter((i) => i.kind === EXCEPTION_KIND.geo_exit);
  if (exits.length === 0) return;
  const v = await exitViews(tx, exits, (staff) => trailSettings(tx, staff, at));
  for (const i of exits) i.exit = v.get(i.exception_id) ?? null;
}

/** Ports.exceptions from C11, with C07 (moveException, correct, isDayClosed) as fo_dayledger and C06 moveEvent as fo_attendance.
 *  exception_due_minutes is read by dates for the exception's branch; an exception with no branch reads as unset (422). */
export function bindQueue(a: {
  now: () => Date;
  dayledger: DayLedgerPort;                // C07 index.ts (rule 11 item 2)
  attendance: AttendancePort;              // C06 index.ts moveEvent (rule 11 item 1)
  signSelfieUrl?: QueueDeps['signSelfieUrl'];
}): Ports['exceptions'] {
  const deps: QueueDeps = {
    now: a.now,
    dayledger: {
      moveException: asOwner('dayledger', a.dayledger.moveException),
      correct: asOwner('dayledger', a.dayledger.correct),
      isDayClosed: asOwner('dayledger', a.dayledger.isDayClosed),
      ...(a.dayledger.recompute ? { recompute: asOwner('dayledger', a.dayledger.recompute) } : {}),
    },
    attendance: { moveEvent: asOwner('attendance', a.attendance.moveEvent) },
    dueMinutes: (tx, x) => (x.branch_ref ? settingNumberAt(tx, { key: 'exception_due_minutes', branch_ref: x.branch_ref, at: x.at }) : Promise.resolve(null)),
    ...(a.signSelfieUrl ? { signSelfieUrl: a.signSelfieUrl } : {}),
  };
  return {
    // not async: queueCaller refuses a field worker with a throw, as before
    list: (tx, p, q) => listExceptions(tx, queueCaller(p), q).then(async (r) => { if (r.ok) await withExit(tx, r.body.items, a.now().toISOString()); return r; }),
    detail: (tx, p, id) => getExceptionDetail(tx, deps, queueCaller(p), id).then(async (r) => { if (r.ok) await withExit(tx, [r.body.exception], a.now().toISOString()); return r; }),
    resolve: async (tx, p, id, b, request_id) => {
      try {
        return await resolveException(tx, deps, queueCaller(p), id, b, request_id);
      } catch (e) {
        // A refusal after the first write: rethrow so the request transaction rolls back, then answer with its fail.
        if (e instanceof QueueAbort) throw new ApiError(e.fail.status, e.fail.code, e.fail.message);
        throw e;
      }
    },
  };
}

/** Ports.authenticate from C03 (session check). One short fo_identity transaction, because the check may slide a web session's idle
 *  window. C15 main.ts binds it: `bindAuthenticate({ withTx: makeWithTx(() => pool.connect()), now })`. */
export function bindAuthenticate(a: { withTx: Ports['withTx']; now: () => Instant }): Ports['authenticate'] {
  return (authorization) => a.withTx('identity', (tx) => authenticate(tx, authorization, a.now()));
}

/** RouteExtras.identity from C03's handlers, each on the request transaction (fo_identity). A session route resolves the C03 Actor
 *  (role and permission keys); a session whose staff has no usable role now is 403. */
export function bindIdentityRoutes(a: { now: () => Instant }): RouteExtras['identity'] {
  const d = (tx: Tx): IdentityRouteDeps => ({ db: { tx: (fn) => fn(tx) }, now: a.now });
  const actor = async (tx: Tx, s: Session) => {
    const x = await loadActor(tx, s.staff_ref, a.now());
    if (!x) throw new ApiError(403, 'forbidden', 'no usable role');
    return x;
  };
  return {
    signIn: (tx, b) => postWebSignIn(d(tx), b),
    setPassword: (tx, b) => postSetPassword(d(tx), null, b),
    activate: (tx, b) => postActivate(d(tx), b),
    unlock: (tx, b) => postPhoneUnlock(d(tx), b),
    signOut: (tx, h) => postSignOut(d(tx), h),
    pinReset: async (tx, s, rid, staff_ref, b) => postPinReset(d(tx), await actor(tx, s), rid, staff_ref, b),
    deviceReset: async (tx, s, rid, device_ref, b) => postDeviceReset(d(tx), await actor(tx, s), rid, device_ref, b),
    createAdmin: async (tx, s, rid, b) => postAdmin(d(tx), await actor(tx, s), rid, b),
    setAdminRole: async (tx, s, rid, id, b) => putAdminRole(d(tx), await actor(tx, s), rid, id, b),
    setAdminScope: async (tx, s, rid, id, b) => putAdminScope(d(tx), await actor(tx, s), rid, id, b),
    endAdmin: async (tx, s, rid, id, b) => postAdminEnd(d(tx), await actor(tx, s), rid, id, b),
    resetWebSignIn: async (tx, s, rid, id, b) => postWebSignInReset(d(tx), await actor(tx, s), rid, id, b),
    unlockWebSignIn: async (tx, s, rid, id, b) => postWebSignInUnlock(d(tx), await actor(tx, s), rid, id, b),
  };
}

/** RouteExtras.dayLedger from C07 (rule 13 still open 5). Reads only, on the read transaction. An unknown branch is 404. */
export function bindDayLedgerReads(): RouteExtras['dayLedger'] {
  const nf = async <T>(f: () => Promise<T>): Promise<T> => {
    try { return await f(); } catch (e) {
      if (e instanceof DayLedgerError && e.code === 'branch_not_found') throw new ApiError(404, 'not_found', 'not found');
      throw e;
    }
  };
  return {
    rangeMax: DAY_MARK_RANGE_MAX,
    correctionReasons: (tx, x) => nf(() => correctionReasons(tx, x)),
    syncConflicts: (tx, x) => nf(() => syncConflicts(tx, x)),
    dayMarksFor: (tx, x) => nf(() => dayMarksFor(tx, dayledgerDeps, x)),
  };
}

/** The default third argument of buildRoutes: the real C03 and C07 bindings. */
export const bindExtras = (now: () => Instant): RouteExtras => ({ identity: bindIdentityRoutes({ now }), dayLedger: bindDayLedgerReads() });

/** Ports.today (E05, rule 12 item 39). Shifts are C08 todayFor (open_break from C08 getPresence); the staff block is C03;
 *  geo_tolerance_m is the setting in force now at the first shift's branch; ack_through_seq is C02 ackThrough over C06 deviceSeqs. */
export function bindToday(a: { now: () => Instant }): Ports['today'] {
  return async (tx, who) => {
    const at = a.now();
    const staff = await identityPort.getStaff(tx, who.staff_ref);
    if (!staff) throw new ApiError(404, 'not_found', 'staff not found');
    const role = await identityPort.staffRole(tx, who.staff_ref, at);
    if (!role || role.role_type === null) throw new ApiError(409, 'no_role_in_force', 'no field role is in force for this staff member');
    const shifts: TodayShift[] = await todayFor(tx, { staff_ref: who.staff_ref, at }); // compile-time check: C08 TodayShift fits wire.ts
    const branch_ref = shifts[0]?.branch.branch_ref;
    const out: TodayResponse = {
      server_now: at,
      staff: { staff_ref: who.staff_ref, state: staff.state, role_type: role.role_type, role_ref: role.role_ref, face_required: true },   // D-FACE: every field role; the role column is ignored
      geo_tolerance_m: branch_ref ? await settingNumberAt(tx, { key: 'geo_tolerance_m', branch_ref, at }) : null,
      location_capture_every_s: branch_ref ? await settingNumberAt(tx, { key: 'location_capture_every_s', branch_ref, at }) : null,   // R10: how often the phone takes a fix while on shift
      shifts,
      open_interval: await openInterval(tx, { staff_ref: who.staff_ref, at }), // C07: today's or yesterday's open interval only
      duty_now: await dutyNow(tx, who.staff_ref, at),   // loop 4: includes a check-in that is still received or held, which has no interval yet
      ack_through_seq: ackThrough(0, await attendanceStore.deviceSeqs(tx, who.device_ref)),
      day: await todayDay(tx, who.staff_ref, at),   // breaks taken and time on shift (0009)
    };
    return out;
  };
}

/** C08 refusals as HTTP answers. Each is thrown before C08's first write, so the request rolls back nothing of value. */
const ROSTER_STATUS: Record<string, number> = {
  not_found: 422, not_deployable: 409, on_approved_leave: 409, overlap: 409, ends_not_live: 409, not_live: 409, end_not_before_current_end: 409,
  not_proposed: 409, no_show_not_possible: 409, change_exists: 409,
};
async function roster<T>(f: () => Promise<T>): Promise<T> {
  try { return await f(); } catch (e) {
    if (e instanceof CoverageError) { const t = coverageText(e); throw new ApiError(ROSTER_STATUS[e.code] ?? 422, e.code, t.message, t.details); }
    throw e;
  }
}
const writer = (r: string) => { if (r === 'field_worker') throw new ApiError(403, 'forbidden', 'this role may not call this'); return r as 'owner' | 'ops_head' | 'supervisor'; };

/** Ports.roster from C08 (rule 12 item 38). deps.deployable is the C05 deploy gate, bound by the composition root (C15). */
export function bindRoster(a: { deps: RosterDeps; now: () => Instant }): Ports['roster'] {
  return {
    get: (tx, id) => getAssignment(tx, id),
    assign: (tx, act, b) => roster(() => assign(tx, a.deps, { ...b, as_of: a.now(), actor_id: act.actor, actor_role: writer(act.actor_role), request_id: act.request_id })),
    end: (tx, act, id, b) => roster(() => endAssignment(tx, a.deps, { assignment_ref: id, ...b, as_of: a.now(), actor_id: act.actor, actor_role: writer(act.actor_role), request_id: act.request_id })),
  };
}
