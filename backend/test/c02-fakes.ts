// TEST ONLY. Stand-ins for the ports C02 does not own (config, identity, check run, day ledger). Never import this from src.
import { randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import { attendanceStore } from '../src/modules/attendance';
import type { AttendanceStore, SyncDeps, GroupC, RaiseArg } from '../src/modules/history/types';
import type { Fx } from './helpers';

// The attendance store is C06's real repo (rule 9 item 4), so these tests run C06's SQL, not a copy of it.
export const store: AttendanceStore = attendanceStore;

export interface Knobs {
  group_c: GroupC; day_closed: boolean; period_exported: boolean; media_present: boolean;
  tolerance_ms: number | null; batch_max: number | null;
}
export const passC: GroupC = { geo_radius_m: 300, geo_distance_m: 10, geo_inside: true, geo_trust: 1, face_score: null, face_liveness: null,
  template_ref: null, check_result: 1, check_reasons: [], settings_bound: {} };   // test input: a pass that read no threshold

/** Returns deps wired to one client (savepoint per withTx) and a log of port calls. */
export function testDeps(c: Client, fx: Fx, k: Knobs, actors: { sync: string }) {
  const log = { raised: [] as RaiseArg[], recomputed: 0 };
  let n = 0;
  const deps: SyncDeps = {
    async withTx(fn) {
      const sp = 'sp' + n++;
      await c.query(`savepoint ${sp}`);
      try { const r = await fn(c); await c.query(`release savepoint ${sp}`); return r; }
      catch (e) { await c.query(`rollback to savepoint ${sp}`); throw e; }
    },
    now: () => '2026-11-12T03:30:05Z',
    store,
    loadSettings: async () => ({ clock_skew_tolerance_ms: k.tolerance_ms, sync_batch_max: k.batch_max }),
    systemActor: async () => actors.sync,   // the C01 'sync' row is a schema request; tests pass their own id
    postBranch: async (tx, post_ref) => (await tx.query('select branch_ref from post where post_id = $1', [post_ref])).rows[0] ?? null,
    staffRole: async () => ({ role_ref: fx.role, role_type: 1 }),
    mediaPresent: async () => k.media_present,
    evaluate: async () => k.group_c,
    closedDay: async () => ({ day_closed: k.day_closed, period_exported: k.period_exported }),
    raiseException: async (_tx, a) => { log.raised.push(a); },
    recompute: async () => { log.recomputed++; },
  };
  return { deps, log };
}

export const wireEvent = (fx: Fx, device_seq: number, patch: Record<string, unknown> = {}) => ({
  event_id: randomUUID(), device_seq, direction: 1, occurred_at: '2026-11-12T03:29:40Z', post_ref: fx.post, schedule_ref: null,
  assignment_ref: null, method: 1, fallback_reason: 0, pin_result: 1, offline: false, sync_attempts: 0, ...patch,
});
