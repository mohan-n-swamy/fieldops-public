import type { AttestVendor } from '../device-attest';
import { NeedsLiveWireError } from '../needs-live-wire';

// NEEDS_LIVE_WIRE: D3 (Play Integrity / App Attest verification) is not decided.
// STOP: do not fill this in until Mohan decides D3. It throws. It never returns 'trusted'.
export const liveAttest: AttestVendor = {
  async verify() { throw new NeedsLiveWireError('attest vendor (D3)'); },
};
