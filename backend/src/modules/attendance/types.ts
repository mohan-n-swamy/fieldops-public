import type { GeoFence, Settings } from '../../adapters'; // C04 (rule 9 item 3)
import type { Direction, FallbackReason, Instant, Integrity, Method, RoleType, Uuid } from '../../shared/attendance-event';

export type { Uuid, Instant, GeoFence, Settings };
export interface Tx { query<T = any>(sql: string, params?: unknown[]): Promise<{ rows: T[]; rowCount?: number | null }> }

/** Groups A and B of a stored event, as the check run reads them. Instants are RFC 3339 strings (E4). */
export interface EventAB {
  event_id: Uuid; origin: 1 | 2; staff_ref: Uuid; direction: Direction;
  method: Method | null; fallback_reason: FallbackReason;
  branch_ref: Uuid; post_ref: Uuid; schedule_ref: Uuid | null; assignment_ref: Uuid | null; off_plan_reason: string | null;
  lat_e6: number | null; lng_e6: number | null; accuracy_m: number | null; geo_fixed_at: Instant | null;
  mock_location: boolean; integrity: Integrity;
  selfie_media_ref: Uuid | null;
  effective_at: Instant; clock_skew: boolean; role_type: RoleType; role_ref: Uuid;
}

/** Group C as the pure check run computes it (C01 attendance_event columns), without settings_bound (evaluatePunch reads no table). */
export interface CheckOut {
  geo_radius_m: number | null; geo_distance_m: number | null; geo_inside: boolean | null; geo_trust: 0 | 1 | 2 | 3;
  face_score: number | null; face_liveness: 1 | 2 | 3; template_ref: string | null;
  check_reasons: number[]; check_result: 1 | 2;
}
/** What evaluateStored returns: group C plus settings_bound, the setting_id of each threshold the check read (rule 6). C02's GroupC. */
export type StoredCheck = CheckOut & { settings_bound: Record<string, Uuid>; note?: string };

export interface FaceMatchOut {
  pass: boolean;
  score: number | null; // basis points 0..10000
  liveness: 'pass' | 'fail' | 'not_run';
  reason: 'ok' | 'below_threshold' | 'liveness_fail' | 'no_face' | 'no_template' | 'unavailable';
}
export interface PlanAssignment { assignment_ref: Uuid; schedule_ref: Uuid; post_ref: Uuid; state: number }

/** Everything the check run needs, already fetched. evaluatePunch stays pure (A1). */
export interface EvalCtx {
  staff: { state: number };
  role: { face_required: boolean };
  device: { state: number } | null;            // null = device table not readable; treated as not flagged
  fence: GeoFence | null;                      // the post's circle from C04 fenceFromPost, tolerance from the setting
  template: { template_ref: string } | null;
  prev: { lat_e6: number; lng_e6: number; at: Instant } | null;
  assignments: PlanAssignment[];               // confirmed (1802) assignments in force for the event's local day
  face: FaceMatchOut | null;                   // null = face.match not run
  geoSettings: Settings;                       // C04 loadSettings, effective at effective_at; the geo keys are checked set before use
  allowAnySite: boolean;                       // setting allow_any_site effective at effective_at
}
