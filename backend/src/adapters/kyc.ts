import type { KycVerifyNameIn, KycVerifyNameOut } from './types';
import type { Settings } from './settings';
import { underDeadline } from './settings';
import type { ConsentGate, ResultStore } from './deps';

// What the vendor implementation must provide. It returns the name on the source record, nothing more.
// A raw Aadhaar number never crosses this line (lld 5.2, D1).
export type KycVendorOut =
  | { found: true; registered_name: string; masked: string; provider_ref: string }
  | { found: false; provider_ref: string };
export interface KycVendor { lookup(i: Pick<KycVerifyNameIn, 'source' | 'evidence_ref' | 'claimed_name'>): Promise<KycVendorOut> }

function tokens(name: string, noise: string[]): string[] {
  const drop = new Set(noise.map((t) => t.normalize('NFKC').toLowerCase()));
  return name.normalize('NFKC').toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, '').split(/\s+/).filter((t) => t && !drop.has(t));
}

// lld 5.2 nameMatch. Pure. Returns the score only; thresholds are applied in verifyName.
export function nameScore(claimed: string, registered: string, noise: string[]): number {
  const a = tokens(claimed, noise), b = tokens(registered, noise);
  const used = new Array(b.length).fill(false);
  let matched = 0;
  for (const t of a) {
    const j = b.findIndex((u, k) => !used[k] && (u === t || (t.length === 1 && u.startsWith(t)) || (u.length === 1 && t.startsWith(u))));
    if (j >= 0) { used[j] = true; matched++; }
  }
  const denom = Math.max(a.length, b.length);
  return denom === 0 ? 0 : Math.floor((10000 * matched) / denom);
}

export function makeKyc(vendor: KycVendor, s: Settings, consent: ConsentGate, store: ResultStore, now: () => string) {
  return {
    async verifyName(i: KycVerifyNameIn): Promise<KycVerifyNameOut> {
      if (!i.consent_ref || !(await consent.isGranted(i.staff_ref, i.consent_ref, 'identity'))) return { result: 'blocked_no_consent' };
      const key = `kyc:${i.staff_ref}:${i.source}:${i.evidence_ref}`;
      const cached = (await store.get(key)) as KycVerifyNameOut | undefined;
      if (cached) return cached;

      const matchMin = s.num('kyc_match_min'), nearMin = s.num('kyc_near_min'), noise = s.list('name_noise_tokens');
      if (matchMin === undefined || nearMin === undefined || noise === undefined) return { result: 'unavailable' };

      const v = await underDeadline(s, () => vendor.lookup(i));
      if (!v) return { result: 'unavailable' };           // not stored: a retry must be allowed to call again

      const checked_at = now();
      const out: KycVerifyNameOut = !v.found
        ? { result: 'not_found', provider_ref: v.provider_ref, checked_at }
        : (() => {
            const score = nameScore(i.claimed_name, v.registered_name, noise);
            const result = score >= matchMin ? 'match' : score >= nearMin ? 'near' : 'mismatch';
            return { result, score, provider_ref: v.provider_ref, checked_at, masked: v.masked } as const;
          })();
      await store.put(key, out);
      return out;
    },
  };
}
