// The wire contract of one attendance event, shared by backend and mobile. Types only, plus the two constants below.
// State codes are NOT declared here. They live in backend/src/shared/state-codes.ts (C01). This file only re-exports the one place mobile reads.
export { ATTENDANCE_EVENT_STATE } from './state-codes';

export const SCHEMA_VERSION = 1 as const; // lld section 1 freeze rule; a change is additive and bumps this
export type Uuid = string;
export type Instant = string; // RFC 3339 UTC (E4)

// Enum domains, same values as state-codes.ts DIRECTION, METHOD, FALLBACK_REASON, INTEGRITY, ROLE_TYPE. Plain smallint, never a state.
export type Direction = 1 | 2 | 3 | 4; // in, out, break_start, break_end
export type Method = 1 | 2;             // gps_pin, face
export type FallbackReason = 0 | 1 | 2 | 3 | 4;
export type Integrity = 1 | 2 | 3;
export type RoleType = 1 | 2;           // site_bound, mobile

// What the phone writes (lld 9.1, with R9 post and schedule). The phone sends no branch, role_type, effective_at, state or check result.
export interface DeviceEventPayload {
  event_id: Uuid; device_seq: number; direction: Direction; occurred_at: Instant;
  assignment_ref: Uuid | null; schedule_ref: Uuid | null; post_ref: Uuid;
  off_plan_reason: string | null;
  geo: { lat_e6: number; lng_e6: number; accuracy_m: number; fixed_at: Instant } | null;
  method: Method; fallback_reason: FallbackReason; pin_result: 1;
  selfie_media_ref: Uuid | null;
  mock_location: boolean; integrity: Integrity; offline: boolean; sync_attempts: number;
}
