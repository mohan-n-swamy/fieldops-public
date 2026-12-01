import type { FaceVendor } from '../face';
import { NeedsLiveWireError } from '../needs-live-wire';

// NEEDS_LIVE_WIRE: D2 (face vendor, and whether it runs on device or on server) is not decided.
// STOP: do not fill this in until Mohan decides D2 and the endpoint and key exist. Map vendor scores to basis points 0..10000 inside this file.
// It throws. It never returns a match, a template or a score.
export const liveFace: FaceVendor = {
  async enroll() { throw new NeedsLiveWireError('face vendor (D2)'); },
  async match() { throw new NeedsLiveWireError('face vendor (D2)'); },
};
