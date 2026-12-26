import { Client } from 'pg';
import { randomUUID } from 'node:crypto';

export function dbUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required. Set DATABASE_URL to a disposable PostgreSQL connection string before running database tests.');
  return url;
}

export async function connect(): Promise<Client> {
  const c = new Client({ connectionString: dbUrl() });
  await c.connect();
  return c;
}

/** Run sql inside a savepoint and return the error code it raised, or null if it succeeded. The savepoint is always rolled back. */
export async function errCode(db: Client, sql: string, params: unknown[] = []): Promise<string | null> {
  await db.query('savepoint probe');
  try {
    await db.query(sql, params);
    return null;
  } catch (e: any) {
    return e.code ?? 'unknown';
  } finally {
    await db.query('rollback to savepoint probe');
  }
}

export interface Fx { org: string; branch: string; post: string; schedule: string; role: string; staff: string; actor: string }

/** Minimal rows for the foreign keys. Test input only. Call inside a transaction that is rolled back. */
export async function fixtures(db: Client): Promise<Fx> {
  const f: Fx = { org: randomUUID(), branch: randomUUID(), post: randomUUID(), schedule: randomUUID(), role: randomUUID(), staff: randomUUID(), actor: randomUUID() };
  const code = f.org.slice(0, 8);
  await db.query(`insert into org (org_id, org_code, name, default_time_zone, created_at, created_by, state) values ($1, $2, 'fx', 'UTC', '2026-01-01T00:00:00Z', $3, 6501)`, [f.org, code, f.actor]);   // the org's reference settings start at its created_at: a fixed past instant keeps tests that use a fixed NOW from depending on the hour they run
  await db.query(`insert into branch (branch_id, org_ref, branch_code, name, time_zone, created_at, created_by, state) values ($1, $2, $3, 'fx', 'UTC', now(), $4, 6001)`, [f.branch, f.org, code, f.actor]);
  await db.query(`insert into post (post_id, branch_ref, name, lat_e6, lng_e6, geo_radius_m, created_at, created_by, state) values ($1, $2, 'fx', 12000000, 77000000, 300, now(), $3, 6101)`, [f.post, f.branch, f.actor]);
  await db.query(`insert into schedule (schedule_id, org_ref, name, days, start_time, end_time, crosses_midnight, late_threshold_min, created_at, created_by, state) values ($1, $2, 'fx', '{1,2,3}', '09:00', '17:00', false, 100, now(), $3, 6201)`, [f.schedule, f.org, f.actor]);
  await db.query(`insert into role (role_id, role_key, name, role_type, permission_keys, version, created_at, created_by, state) values ($1, $2, 'fx', 1, '{E06}', 1, now(), $3, 1202)`, [f.role, 'fx_' + code, f.actor]);
  await db.query(`insert into staff (staff_id, employee_code, legal_name, display_name, phone, is_supervisor, onboarding_progress, created_at, created_by, state) values ($1, $2, 'fx', 'fx', $2, false, 0, now(), $3, 1104)`, [f.staff, code, f.actor]);
  return f;
}

export async function insertEvent(db: Client, f: Fx, eventId: string, state = 2002): Promise<void> {
  await db.query(
    `insert into attendance_event (event_id, schema_version, origin, staff_ref, created_by, device_ref, device_seq, direction, occurred_at,
       branch_ref, post_ref, method, offline, received_at, effective_at, role_ref, role_type, payload_hash, state)
     values ($1, 1, 1, $2, $2, $3, 1, 1, now(), $4, $5, 1, false, now(), now(), $6, 1, '\\x00', $7)`,
    [eventId, f.staff, randomUUID(), f.branch, f.post, f.role, state],
  );
}
