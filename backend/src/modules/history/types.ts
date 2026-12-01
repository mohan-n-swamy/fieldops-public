// History / sync module (C02). Types and ports. A port is a function slot that another component fills.
// C02 owns: audit_entry, event_log, outbox writes. It does NOT own attendance_event (C06 writes it, BACKEND-CONTRACT rule 3).
import type { Tx, Uuid, Instant } from '../platform/audit';
import type { SystemActorName } from '../platform/actors';
export type { Tx, Uuid, Instant };

export type SyncStatus = 'accepted' | 'pending_approval' | 'received_awaiting_media' | 'rejected_invalid';
export interface EventResult {
  event_id: string | null; status: SyncStatus; state: number | null;
  duplicate?: boolean; reasons?: number[]; code?: string;
}

/** Group C of attendance_event (lld 3.1, C01 0003). Written once by the check run, through C01 attendance_event_set_check. */
export interface GroupC {
  geo_radius_m: number | null; geo_distance_m: number | null; geo_inside: boolean | null; geo_trust: number | null;
  face_score: number | null; face_liveness: number | null; template_ref: Uuid | null;
  check_result: 1 | 2; check_reasons: number[];
  note?: string;   // a line for the audit row of the check (the missing setting key)
  settings_bound: Record<string, Uuid>;   // rule 6: {"<setting key>": "<setting_id>"} for every threshold the check read. A JSON object, never null.
}

/** Every attendance_event column the sync run sets on insert (groups A and B, state 2002). Names equal C01 schema.ts. */
export interface ReceivedRow {
  event_id: Uuid; schema_version: number; origin: 1; staff_ref: Uuid; created_by: Uuid;
  device_ref: Uuid; device_seq: number; direction: number; occurred_at: Instant;
  assignment_ref: Uuid | null; schedule_ref: Uuid | null; branch_ref: Uuid; post_ref: Uuid; off_plan_reason: string | null;
  lat_e6: number | null; lng_e6: number | null; accuracy_m: number | null; geo_fixed_at: Instant | null;
  method: number; fallback_reason: number; pin_result: number | null; selfie_media_ref: Uuid | null;
  mock_location: boolean; integrity: number; offline: boolean; sync_attempts: number;
  received_at: Instant; clock_offset_ms: number | null; clock_skew: boolean; effective_at: Instant;
  role_ref: Uuid; role_type: number; payload_hash: Buffer; state: 2002;
}

/** Filled by C06's attendance repo (the table's one writer). Runs on the tx handle it is given. */
export interface AttendanceStore {
  byEventId(tx: Tx, event_id: Uuid): Promise<{ state: number; payload_hash: Buffer; check_reasons: number[] } | null>;
  seqSeen(tx: Tx, a: { device_ref: Uuid; device_seq: number }): Promise<boolean>;
  deviceSeqs(tx: Tx, device_ref: Uuid): Promise<number[]>;
  insertReceived(tx: Tx, row: ReceivedRow): Promise<void>;
  applyCheck(tx: Tx, a: { event_id: Uuid; group_c: GroupC; to_state: 2003 | 2004 }): Promise<void>;
}

/** Open setting keys (C01 OPEN_SETTING_KEYS), read effective at the batch's server time. null = not set yet. */
export interface SyncSettings { clock_skew_tolerance_ms: number | null; sync_batch_max: number | null }

export interface RaiseArg {
  kind: 1 | 4 | 5;                    // EXCEPTION_KIND: failed_check, sync_conflict, late_sync_after_close
  source_ref: Uuid; staff_ref: Uuid; branch_ref: Uuid; post_ref: Uuid; schedule_ref: Uuid | null;
  raised_at: Instant;
  idempotency_key: string;            // sync:<kind>:<event_id>. A retried raise must not add a second row (rule 8).
  // K16, kind 4 only: the punch first write wins keeps, and the one the conflict sets aside (null when the resend was never stored).
  kept_event_ref?: Uuid | null;
  superseded_event_ref?: Uuid | null;
}

export interface SyncDeps {
  withTx<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
  now(): Instant;                                                    // server clock, injected
  store: AttendanceStore;                                            // C06
  loadSettings(tx: Tx, at: Instant): Promise<SyncSettings>;          // config module; effective-dated read
  systemActor(tx: Tx, name: SystemActorName): Promise<Uuid>;         // platform/actors.ts systemActor; the sync uses the row 'sync'
  postBranch(tx: Tx, post_ref: Uuid): Promise<{ branch_ref: Uuid } | null>;   // config module read
  staffRole(tx: Tx, a: { staff_ref: Uuid; at: Instant }): Promise<{ role_ref: Uuid; role_type: 1 | 2 }>;   // identity module
  mediaPresent(tx: Tx, media_ref: Uuid): Promise<boolean>;           // platform/media.ts isStored
  evaluate(tx: Tx, event_id: Uuid): Promise<GroupC>;                 // C06 evaluateStored: reads the 2002 row, runs evaluatePunch (lld 6), writes nothing
  closedDay(tx: Tx, a: { effective_at: Instant; post_ref: Uuid; schedule_ref: Uuid | null }):
    Promise<{ day_closed: boolean; period_exported: boolean }>;      // day-ledger / reporting
  raiseException(tx: Tx, a: RaiseArg): Promise<void>;                // day-ledger API -> exception_item_raise()
  recompute(tx: Tx, a: { staff_ref: Uuid; effective_at: Instant }): Promise<void>;   // day-ledger
}

export interface SyncBatch {
  device_ref: Uuid; device_sent_at: Instant; schema_version: number;
  attestation_token?: string; pin_failures_since_last?: number; events: any[];
}
export interface SyncResponse {
  server_now: Instant; results: EventResult[]; ack_through_seq: number; media_needed: Uuid[];
}

// Event log kinds the sync writes. The full list, with the word each shows as, is platform/eventkinds.ts (K07).
export const SYNC_EVENT_KIND = {
  received: 'attendance.received', accepted: 'attendance.accepted',
  needs_approval: 'attendance.needs_approval', adjustment: 'attendance.adjustment',
} as const;
