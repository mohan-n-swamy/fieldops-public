// Shared types. Verbatim from lld.md section 5. No vendor word appears in this file.
export type Uuid = string;
export type Score = number;      // integer basis points 0..10000
export type Instant = string;    // RFC 3339 UTC

// ---- kyc (D1) ----
export type KycSource = 'pan' | 'bank_penny_drop' | 'aadhaar_digilocker' | 'epfo';
export interface KycVerifyNameIn {
  staff_ref: Uuid;
  consent_ref: Uuid;
  source: KycSource;
  claimed_name: string;
  evidence_ref: Uuid;
}
export type KycVerifyNameOut =
  | { result: 'match' | 'near' | 'mismatch'; score: Score; provider_ref: string; checked_at: Instant; masked: string }
  | { result: 'not_found'; provider_ref: string; checked_at: Instant }
  | { result: 'blocked_no_consent' }
  | { result: 'unavailable' };

// ---- face (D2) ----
export interface FaceEnrollIn { staff_ref: Uuid; consent_ref: Uuid; selfie_media_ref: Uuid }
export type FaceEnrollOut =
  | { status: 'enrolled'; template_ref: string; quality: Score }
  | { status: 'retake'; reason: 'no_face' | 'multiple_faces' | 'low_quality' | 'liveness_fail' }
  | { status: 'blocked_no_consent' }
  | { status: 'unavailable' };
export interface FaceMatchIn { staff_ref: Uuid; template_ref: string; selfie_media_ref: Uuid }
export interface FaceMatchOut {
  pass: boolean;
  score: Score | null;
  liveness: 'pass' | 'fail' | 'not_run';
  reason: 'ok' | 'below_threshold' | 'liveness_fail' | 'no_face' | 'no_template' | 'unavailable';
}

// ---- geo (D3) ----
export interface GeoFence { geofence_ref: Uuid; kind: 'circle'; center_lat_e6: number; center_lng_e6: number;
                            radius_m: number; tolerance_m: number }
export interface GeoCheckIn {
  fence: GeoFence | null;
  lat_e6: number | null; lng_e6: number | null; accuracy_m: number | null; fixed_at: Instant | null;
  mock_location: boolean; integrity: 1 | 2 | 3;
  prev: { lat_e6: number; lng_e6: number; at: Instant } | null;
  at: Instant;
}
export interface GeoCheckOut {
  inside: boolean | null;
  trust: 'ok' | 'low' | 'bad';
  reasons: Array<'missing' | 'invalid_coordinates' | 'mock_location' | 'integrity_flagged'
                 | 'low_accuracy' | 'stale_fix' | 'implausible_jump'>;
}

// ---- device.attest (D3) ----
export interface AttestIn { platform: 'android' | 'ios'; token: string; nonce: string }
export type AttestOut = { integrity: 'trusted' | 'flagged'; checked_at: Instant } | { integrity: 'unknown' };
