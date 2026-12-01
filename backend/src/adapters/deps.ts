import type { Queryable } from './settings';
import type { Uuid } from './types';
import { CONSENT_DECISION, CONSENT_PURPOSE, CONSENT_RECORD_STATE } from '../shared/state-codes';

export type ConsentPurpose = 'identity' | 'face';

// Consent gate: only a consent_record of this staff, for this purpose, in 2302 granted, not expired, returns true (lld 5.1).
export interface ConsentGate {
  isGranted(staff_ref: Uuid, consent_ref: Uuid, purpose: ConsentPurpose): Promise<boolean>;
}

// Idempotency store: a repeat call reads the stored result (lld 5.1 last row).
// The persistent version needs the kyc_check table. That table is not in the C01 registry (C01 "Read this first"), so it is NOT built here.
export interface ResultStore {
  get(key: string): Promise<unknown | undefined>;
  put(key: string, value: unknown): Promise<void>;
}

const PURPOSE_CODE: Record<ConsentPurpose, number> = { identity: CONSENT_PURPOSE.identity_check, face: CONSENT_PURPOSE.face_match };

// Read-only over C01 consent_record (written by C03). A withdrawal moves the row out of 2302, so 2302 is the whole test.
export function pgConsentGate(db: Queryable, now: () => string = () => new Date().toISOString()): ConsentGate {
  return {
    async isGranted(staff_ref, consent_ref, purpose) {
      const { rows } = await db.query(
        `select 1 from consent_record
          where consent_id = $1 and staff_ref = $2 and purpose = $3 and state = $4 and decision = $6
            and (expires_at is null or expires_at > $5::timestamptz)`,
        [consent_ref, staff_ref, PURPOSE_CODE[purpose], CONSENT_RECORD_STATE.granted, now(), CONSENT_DECISION.granted]);
      return rows.length === 1;
    },
  };
}
