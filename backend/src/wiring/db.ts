// Connections and module roles for the composition root. One login role (ops makes it) is a NOINHERIT member of the module
// groups below; every transaction sets one of them with SET LOCAL ROLE, so the login role itself can do nothing (C09 decision 12).
import type { PgClient } from '../api/bind';
import type { Tx } from '../modules/platform/audit';

/** Every group the API and job process sets. Ops makes the login role a member of each one. */
export const LOGIN_MEMBER_OF = ['fo_reader', 'fo_dayledger', 'fo_attendance', 'fo_history', 'fo_roster', 'fo_onboarding', 'fo_identity', 'fo_commandcenter', 'fo_reporting', 'fo_config'] as const;
export type ModuleRole = (typeof LOGIN_MEMBER_OF)[number];

/** A pg Pool fits. */
export interface Pool { connect(): Promise<PgClient> }

/** One transaction as `role`: begin, SET LOCAL ROLE, run, commit; on any throw roll back and rethrow the first error. */
export async function withRole<T>(pool: Pool, role: ModuleRole, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query(`select set_config('role', $1, true)`, [role]);
    const r = await fn(c);
    await c.query('commit');
    return r;
  } catch (e) {
    await c.query('rollback').catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}

/** The groups the login role (session_user: a transaction may have SET another role) is not a member of. Empty = ready; buildApp refuses to start otherwise. */
export async function missingMemberships(tx: Tx): Promise<string[]> {
  const r = await tx.query<{ g: string }>(
    `select g from unnest($1::text[]) g where not pg_has_role(session_user, g, 'member') order by g`, [[...LOGIN_MEMBER_OF]]);
  return r.rows.map((x) => x.g);
}
