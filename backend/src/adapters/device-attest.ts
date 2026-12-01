import type { AttestIn, AttestOut } from './types';
import type { Settings } from './settings';
import { underDeadline } from './settings';

// The vendor verifies the platform token and nonce. It answers trusted or flagged. Nothing else leaves.
export interface AttestVendor { verify(i: AttestIn): Promise<'trusted' | 'flagged'> }

export function makeAttest(vendor: AttestVendor, s: Settings, now: () => string) {
  return {
    async attest(i: AttestIn): Promise<AttestOut> {
      const v = await underDeadline(s, () => vendor.verify(i));
      return v ? { integrity: v, checked_at: now() } : { integrity: 'unknown' };
    },
  };
}
