// The phone's calls and answers. The SERVER shape wins: shared shapes come from backend/src/shared/wire.ts.
// Only what wire.ts does not carry yet is declared here: the E02/E03 consent bodies (C03 getNotice and postConsent, field for field).
import type { NoticeLang, ExceptionDetail, StaffCardView, ActivateBody, ActivateResponse, ApiRole, DeviceInfo, DeviceSettings, PhoneSessionIssued, StaffCard, Uuid } from '@backend/shared/wire';

export type { ActivateBody, ActivateResponse, DeviceInfo, DeviceSettings, PhoneSessionIssued, StaffCard };

export const PATH = {
  activate: '/v1/activate',              // E01, no session
  unlock: '/v1/auth/phone/unlock',       // E51, no session: renews the phone session
  signOut: '/v1/auth/sign-out',          // E52
  notice: '/v1/consent/notices',         // E02
  noticesFor: '/v1/consent/notices/for-language', // E126: all purposes in one language
  consent: '/v1/consent',                // E03
  today: '/v1/me/today',                 // E05
  corrections: '/v1/corrections',        // E09
  exceptions: '/v1/exceptions',          // E16, E17 at /{id}, E18 at /{id}/resolve
  board: '/v1/coverage/board',           // E101
  assignees: '/v1/exceptions/assignees', // E117
  mePosts: '/v1/me/posts',               // E112
  meHours: '/v1/me/hours',               // E08
  meWeek: '/v1/me/week',                 // E113
  meCorrections: '/v1/me/corrections',   // E110; withdraw is E111 at /v1/corrections/{id}/withdraw
  enrolments: '/v1/enrolments',          // E04, E11 at /{id}/submit
  enrolmentsMine: '/v1/enrolments/mine', // E89, E114 at /{case_id}
  documents: '/v1/documents',            // E10
  location: '/v1/me/location',           // E122 (POST a batch of points), E124 (GET what is recorded about me today)
} as const;

/** What the phone says about itself: the wire DeviceInfo plus two local facts that feed the integrity flag. device_id is minted once on the phone. */
export interface PhoneInfo extends DeviceInfo { os_version: string | null; rooted: boolean; emulator: boolean }

/** The server's role_key as an ApiRole: the same one-line rule as the server's apiRoleOf. Anything else is a field worker. */
export const apiRole = (role_key: string | null): ApiRole => (role_key === 'owner' || role_key === 'ops_head' || role_key === 'supervisor' ? role_key : 'field_worker');

/** What the phone keeps in the secure store. Only hashes live on the server; the device key goes back to it only on E51. */
export interface DeviceSession { session_token: string; expires_at: string; staff_ref: Uuid; actor_role: ApiRole; device_ref: Uuid; device_key: string; branch_name?: string | null }

/** E02 200 body: C03 LiveNotice. */
export interface LiveNotice {
  notice_id: Uuid; purpose: number; language: string; version: number; body_text: string; data_items: string[];
  retention_statement: string; withdrawal_method: string; grievance_contact: string;
}
/** E03 body: C03 postConsent. purpose is CONSENT_PURPOSE, decision is CONSENT_DECISION. */
export interface ConsentBody { staff_ref: Uuid; purpose: number; notice_ref: Uuid | null; decision: number; reason_text?: string; preferred_language?: NoticeLang }
/** E03 201 body: C03 ConsentRow. */
export interface ConsentRow { consent_id: Uuid; staff_ref: Uuid; purpose: number; notice_ref: Uuid; language: string; decision: number; state: number }

export type ExceptionDetailCard = ExceptionDetail;
