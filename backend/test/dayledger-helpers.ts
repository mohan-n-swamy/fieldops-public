// Test-only helpers for the day-ledger suites. Rows written here are test input, never production values.
import { randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import type { Fx } from './helpers';
import type { Deps } from '../src/modules/dayledger/service';
import { ASSIGNMENT_STATE, ATTENDANCE_EVENT_STATE, ROLE_ASSIGNMENT_STATE, SETTING_STATE } from '../src/shared/state-codes';

export const DATE = '2026-11-11'; // a Wednesday: the fixture schedule runs Mon-Wed 09:00-17:00, branch time zone UTC
let seq = 0;

/** Deps with a fixed clock. C02 (audit, event log, system actor) and C06 (addCorrectionEvent, moveEvent) run for real. */
export function testDeps(_fx: Fx, over: Partial<Deps> = {}, now = `${DATE}T18:00:00Z`): Deps {
  return { now: () => new Date(now), newId: () => randomUUID(), canReopen: async () => true, ...over };
}

/** Test input rows, written as the table owner before the role switch. The role_assignment is C03's row; C06 reads it for an origin 2 event. */
export async function seedDay(c: Client, fx: Fx): Promise<void> {
  await c.query(`insert into role_assignment (role_assignment_id, staff_ref, role_ref, valid_from, granted_by, reason, request_id, created_at, created_by, state)
                 values ($1, $2, $3, '2026-01-01T00:00:00Z', $4, 'fixture', $5, now(), $4, $6)`,
    [randomUUID(), fx.staff, fx.role, fx.actor, randomUUID(), ROLE_ASSIGNMENT_STATE.active]);
  for (const key of ['early_window_min', 'late_window_min']) {
    await c.query(`insert into setting (setting_id, org_ref, scope_kind, key, value, unit, provenance, effective_from, created_at, created_by, state)
                   values ($1, $2, 1, $3, '180', 'min', 1, '2000-01-01T00:00:00Z', now(), $4, $5)`, [randomUUID(), fx.org, key, fx.actor, SETTING_STATE.in_force]);
  }
  await c.query(`insert into assignment (assignment_id, staff_ref, post_ref, schedule_ref, role_ref, valid_from, assigned_by, source, created_at, created_by, state)
                 values ($1, $2, $3, $4, $5, '2026-01-01', $6, 1, '2026-01-01T00:00:00Z', $6, $7)`, [randomUUID(), fx.staff, fx.post, fx.schedule, fx.role, fx.actor, ASSIGNMENT_STATE.confirmed]);
}
export async function punch(c: Client, fx: Fx, direction: number, at: string, state: number = ATTENDANCE_EVENT_STATE.accepted): Promise<string> {
  const id = randomUUID();
  await c.query(
    `insert into attendance_event (event_id, schema_version, origin, staff_ref, created_by, device_ref, device_seq, direction, occurred_at, schedule_ref,
       branch_ref, post_ref, method, offline, received_at, effective_at, role_ref, role_type, payload_hash, state)
     values ($1, 1, 1, $2, $2, $3, $4, $5, $6, $7, $8, $9, 1, false, $6, $6, $10, 1, '\\x00', $11)`,
    [id, fx.staff, fx.actor, ++seq, direction, at, fx.schedule, fx.branch, fx.post, fx.role, state]);
  return id;
}
