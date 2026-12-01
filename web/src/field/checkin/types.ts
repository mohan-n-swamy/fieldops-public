import type {
  DeviceEventPayload, Direction, Instant, Integrity, Uuid,
} from '@backend/shared/attendance-event';
import type { OpenBreak, TodayResponse, TodayShift } from '@backend/shared/wire';
import type { OutboxStatus } from '../outbox/outboxRules';

// ---- E05 GET /v1/me/today: C09 owns the shape (rule 10 item 2, rule 11 item 5). Re-exported, never redeclared.
// TodayShift carries assignment_ref, planned_start, planned_end, open_break, and the fence as lat_e6 and lng_e6.
export type { OpenBreak, TodayResponse, TodayShift };

// ---- E06 POST /v1/sync (lld 9.1, 9.3) --------------------------------------
export interface SyncRequest {
  device_ref: Uuid; device_sent_at: Instant; schema_version: number;
  pin_failures_since_last: number; events: DeviceEventPayload[];
}
export type SyncStatusName = 'accepted' | 'pending_approval' | 'received_awaiting_media' | 'rejected_invalid';
export interface SyncResult {
  event_id: Uuid; status: SyncStatusName; state?: number | null; duplicate?: boolean; reasons?: number[]; code?: string;
}
export interface SyncResponse { server_now: Instant; results: SyncResult[]; ack_through_seq: number; media_needed?: Uuid[] }

// ---- phone outbox (lld 3.7). C02 owns the table, last_result included (rule 12 item 42) ------
export type { OutboxStatus };
export interface LastResult { status: SyncStatusName; state: number | null; reasons: number[]; code?: string }
export interface OutboxRow {
  event_id: Uuid; device_seq: number; payload: DeviceEventPayload; created_at: Instant;
  attempts: number; status: OutboxStatus; last_result: LastResult | null;
}
export interface MediaRow {
  media_id: Uuid; event_id: Uuid; path: string; sha256: string; attempts: number; status: OutboxStatus;
}

// What C10 needs from the phone outbox. nextSeq and enqueue are the rule 9 item 4 pair C06 recordPunch awaits; the rest
// are C10's reads and status moves. Built over C02's tables by native/sqliteOutbox.ts.
export interface OutboxStore {
  nextSeq(): Promise<number>;
  enqueue(row: { event_id: Uuid; device_seq: number; payload: DeviceEventPayload }): Promise<void>;
  list(): Promise<OutboxRow[]>;                                              // ascending device_seq
  setStatus(event_id: Uuid, status: OutboxStatus, patch?: { attempts?: number; last_result?: LastResult }): Promise<void>;
  remove(event_ids: Uuid[]): Promise<void>;
  enqueueMedia(row: MediaRow): Promise<void>;
  listMedia(): Promise<MediaRow[]>;
  setMediaStatus(media_id: Uuid, status: OutboxStatus, attempts?: number): Promise<void>;
  removeMedia(media_id: Uuid): Promise<void>;
}

// ---- ports: the only doors to hardware, network and secure storage ---------
export interface GeoFix { lat_deg: number; lng_deg: number; accuracy_m: number; fixed_at: Instant; mock: boolean }
export type SelfieResult =
  | { ok: true; media_id: Uuid; path: string; sha256: string }
  | { ok: false; reason: 'no_camera' | 'cancelled' | 'capture_failed' };
export interface Ports {
  geo: { getFix(): Promise<GeoFix | null> };
  pin: { verify(): Promise<'ok' | 'wrong' | 'cancelled'> };
  face: { consent(): 'granted' | 'declined' | 'none'; captureSelfie(): Promise<SelfieResult> };
  integrity: { read(): Promise<Integrity> };
  net: { online(): boolean };
  device: { pinFailures(): Promise<number>; addPinFailure(): Promise<void>; consumePinFailures(n: number): Promise<void>; device_ref(): Uuid };
  files: { sha256(path: string): Promise<string | null>; read(path: string): Promise<Uint8Array | null>; remove(path: string): Promise<void> };
  http: {   // Deploy input: the API base URL and the device bearer token live in the implementation, not here. STOP: no URL literal.
    post(path: string, body: unknown): Promise<{ status: number; json: unknown }>;   // throws on network failure
    put(path: string, body: Uint8Array, headers: Record<string, string>): Promise<{ status: number; json: unknown }>;
  };
  settings: { load(): Promise<DeviceSettings> };
  outbox: OutboxStore;
  newEventId: () => Uuid;   // UUIDv7 minter handed to C06 recordPunch (rule 11 item 1). Real one: native/device.ts newEventId
  now: () => Date;
}
// Open settings (not vendor-only): sync_batch_max and sync_backoff_ms. Mohan or ops sets them (lld 12 item 1). undefined = not set.
// STOP: never write a default here or in a call site. The way a phone reads them is not in the lld (E36 is owner-only).
export interface DeviceSettings { sync_batch_max?: number; sync_backoff_ms?: number[] }
export type { Direction };
