// The only writer of event_log (the ordered stream behind the live feed CC-01 and the events screen CC-04).
// Runs on the caller's transaction handle. Insert-only: the table has no UPDATE or DELETE for any role.
import { maskPersonal, type Tx, type Uuid, type Instant } from './audit';

export interface EventLogAppend {
  kind: string;                       // dotted lower-case name, e.g. attendance.accepted. Same pattern as the C01 CHECK.
  entity_type: number;                // xx place code
  entity_id: Uuid;
  actor_id: Uuid;
  staff_ref?: Uuid | null;
  branch_ref?: Uuid | null;
  post_ref?: Uuid | null;
  request_id?: Uuid | null;
  payload?: Record<string, unknown>;  // small facts only; no secrets, no selfie, no coordinates. A personal staff field is stored as {"changed": true}
  at?: Instant;                       // omit = database now()
}

export const EVENT_KIND_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

export function validateEventLog(e: EventLogAppend): void {
  if (!EVENT_KIND_PATTERN.test(e.kind)) throw new Error(`event_log: bad kind "${e.kind}"`);
  if (!e.actor_id) throw new Error('event_log: actor_id required');
}

/** Returns event_seq (the global order of the stream). */
export async function appendEventLog(tx: Tx, e: EventLogAppend): Promise<number> {
  validateEventLog(e);
  const r = await tx.query<{ event_seq: string }>(
    `insert into event_log (at, kind, entity_type, entity_id, staff_ref, branch_ref, post_ref, actor_id, request_id, payload)
     values (coalesce($1::timestamptz, now()), $2::text, $3::smallint, $4::uuid, $5::uuid, $6::uuid, $7::uuid, $8::uuid, $9::uuid, $10::jsonb)
     returning event_seq`,
    [e.at ?? null, e.kind, e.entity_type, e.entity_id, e.staff_ref ?? null, e.branch_ref ?? null, e.post_ref ?? null,
     e.actor_id, e.request_id ?? null, JSON.stringify(maskPersonal(e.payload ?? {}))],
  );
  return Number(r.rows[0].event_seq);
}
