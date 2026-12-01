import type { KycVendor } from '../kyc';
import { NeedsLiveWireError } from '../needs-live-wire';

// NEEDS_LIVE_WIRE: D1 (identity vendor) is not decided. No vendor name, URL or key is written here.
// STOP: do not fill this in until Mohan decides D1, the endpoint is set as a setting, and the key exists in the platform secret store.
// It throws. It never returns a pass, a fake name or a default.
export const liveKyc: KycVendor = {
  async lookup() { throw new NeedsLiveWireError('kyc vendor (D1)'); },
};
