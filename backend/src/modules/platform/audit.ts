// The only writer of audit_entry. It runs on the CALLER's transaction handle and connection (BACKEND-CONTRACT rule 3):
// the business write and its audit row commit together or not at all. This file never begins or commits a transaction.
import { AUDIT_REASON } from '../../shared/state-codes';

export type Uuid = string;
export type Instant = string; // RFC 3339 UTC

/** Any pg Client, PoolClient or wrapper that is already inside a transaction. */
export interface Tx { query<T = any>(sql: string, params?: unknown[]): Promise<{ rows: T[] }> }

export type ActorRole = 'owner' | 'ops_head' | 'supervisor' | 'field_worker' | 'system';

export interface AuditAppend {
  entity_type: number;            // xx place code of the entity (20 = attendance_event). Use placeOf(<a state code>).
  entity_id: Uuid;
  actor_id: Uuid;                 // staff, or a system actor id. Never blank.
  actor_role: ActorRole;
  via: string;                    // screen id or job name: sync | check | day_close
  reason_code: number;            // AUDIT_REASON value (lld 4.2)
  reason_text?: string | null;
  from_state?: number | null;
  to_state?: number | null;
  changed_fields?: Record<string, { old: unknown; new: unknown } | { changed: true }> | null;   // a personal staff field is stored as {"changed": true}
  source_event_id?: Uuid | null;
  request_id?: Uuid | null;
  at?: Instant;                   // omit = database now()
}

/** Personal staff fields (C01 0004 CHECK audit_entry_no_personal_values). History never holds their old or new value (rule 11 item 3). */
export const PERSONAL_FIELDS: ReadonlySet<string> = new Set([
  'legal_name', 'display_name', 'phone', 'email', 'date_of_birth', 'gender', 'emergency_contact', 'photo_media_ref', 'bank_account_ref', 'payroll_ref',
]);
/** Each personal key becomes {"changed": true}; every other key is kept as given. Used for audit changed_fields and event_log payload. */
export function maskPersonal<T>(o: Record<string, T>): Record<string, T | { changed: true }> {
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, PERSONAL_FIELDS.has(k) ? { changed: true as const } : v]));
}

// Same set as the CHECK in audit_entry (C01 0004): the human-decision reasons need text.
export const REASON_TEXT_REQUIRED: ReadonlySet<number> = new Set([
  AUDIT_REASON.manager_approve, AUDIT_REASON.manager_decline, AUDIT_REASON.correction_applied, AUDIT_REASON.void,
  AUDIT_REASON.day_close, AUDIT_REASON.reopen, AUDIT_REASON.supervisor_enrol, AUDIT_REASON.late_after_close, AUDIT_REASON.other,
]);

export function validateAudit(a: AuditAppend): void {
  if (!a.actor_id) throw new Error('audit: actor_id required');
  if (!a.via || a.via.trim() === '') throw new Error('audit: via required');
  if (REASON_TEXT_REQUIRED.has(a.reason_code) && !(a.reason_text && a.reason_text.trim().length > 0)) {
    throw new Error(`audit: reason_text required for reason_code ${a.reason_code}`);
  }
}

// Returns the new seq. seq is monotonic per entity; the advisory lock plus the unique key make it safe.
export async function appendAudit(tx: Tx, a: AuditAppend): Promise<number> {
  validateAudit(a);
  await tx.query('select pg_advisory_xact_lock(hashtextextended($1::text, 0))', [`audit:${a.entity_type}:${a.entity_id}`]);
  const r = await tx.query<{ seq: number }>(
    `insert into audit_entry
       (entity_type, entity_id, seq, at, actor_id, actor_role, via, reason_code, reason_text,
        from_state, to_state, changed_fields, source_event_id, request_id)
     select $1::smallint, $2::uuid, coalesce(max(seq), 0) + 1, coalesce($3::timestamptz, now()), $4::uuid, $5::text, $6::text,
            $7::smallint, $8::text, $9::integer, $10::integer, $11::jsonb, $12::uuid, $13::uuid
       from audit_entry where entity_type = $1::smallint and entity_id = $2::uuid
     returning seq`,
    [a.entity_type, a.entity_id, a.at ?? null, a.actor_id, a.actor_role, a.via, a.reason_code,
     a.reason_text ?? null, a.from_state ?? null, a.to_state ?? null,
     a.changed_fields ? JSON.stringify(maskPersonal(a.changed_fields)) : null,
     a.source_event_id ?? null, a.request_id ?? null],
  );
  return r.rows[0].seq;
}
