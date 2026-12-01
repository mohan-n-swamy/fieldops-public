import type { FaceEnrollIn, FaceEnrollOut, FaceMatchIn, FaceMatchOut, Score } from './types';
import type { Settings } from './settings';
import { underDeadline } from './settings';
import type { ConsentGate, ResultStore } from './deps';

// Vendor side. Scores are already mapped to integer basis points inside the vendor implementation.
// The vendor never says pass or fail (architecture 2.3, A1).
export type FaceVendorMatch =
  | { ran: true; score: Score; liveness: 'pass' | 'fail' }
  | { ran: false; reason: 'no_face' | 'no_template' };
export interface FaceVendor {
  enroll(i: Pick<FaceEnrollIn, 'staff_ref' | 'selfie_media_ref'>): Promise<Exclude<FaceEnrollOut, { status: 'blocked_no_consent' | 'unavailable' }>>;
  match(i: FaceMatchIn): Promise<FaceVendorMatch>;
}

export function makeFace(vendor: FaceVendor, s: Settings, consent: ConsentGate, store: ResultStore) {
  return {
    async enroll(i: FaceEnrollIn): Promise<FaceEnrollOut> {
      if (!i.consent_ref || !(await consent.isGranted(i.staff_ref, i.consent_ref, 'face'))) return { status: 'blocked_no_consent' };
      const r = await underDeadline(s, () => vendor.enroll(i));
      return r ?? { status: 'unavailable' };
    },

    async match(i: FaceMatchIn): Promise<FaceMatchOut> {
      const key = `face:${i.selfie_media_ref}`;
      const cached = (await store.get(key)) as FaceMatchOut | undefined;
      if (cached) return cached;
      if (!i.template_ref) return { pass: false, score: null, liveness: 'not_run', reason: 'no_template' };
      if (i.template_ref.startsWith('manual-')) return { pass: false, score: null, liveness: 'not_run', reason: 'unavailable' };   // a reference a person accepted: no vendor can match it, a person compares every punch

      const min = s.num('face_match_min');
      if (min === undefined) return { pass: false, score: null, liveness: 'not_run', reason: 'unavailable' };
      const v = await underDeadline(s, () => vendor.match(i));
      if (!v) return { pass: false, score: null, liveness: 'not_run', reason: 'unavailable' };  // not stored

      let out: FaceMatchOut;
      if (!v.ran) out = { pass: false, score: null, liveness: 'not_run', reason: v.reason };
      else if (v.liveness === 'fail') out = { pass: false, score: v.score, liveness: 'fail', reason: 'liveness_fail' };
      else if (v.score < min) out = { pass: false, score: v.score, liveness: 'pass', reason: 'below_threshold' };
      else out = { pass: true, score: v.score, liveness: 'pass', reason: 'ok' };
      await store.put(key, out);
      return out;
    },
  };
}
