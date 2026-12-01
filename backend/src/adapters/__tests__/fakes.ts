// TEST ONLY. Fixed answers for the vendor interfaces. No file outside __tests__ may import this one (a test checks it).
// A fake can return a pass. Production code can not, so it lives here and never in src/adapters.
import type { KycVendor, KycVendorOut } from '../kyc';
import type { FaceVendor, FaceVendorMatch } from '../face';
import type { AttestVendor } from '../device-attest';
import type { FaceEnrollOut } from '../types';
import type { ConsentGate, ResultStore } from '../deps';
import type { Settings, SettingKey } from '../settings';

export const fakeKyc = (answer: KycVendorOut): KycVendor => ({ lookup: async () => answer });
export const fakeFace = (
  match: FaceVendorMatch,
  enroll: Exclude<FaceEnrollOut, { status: 'blocked_no_consent' | 'unavailable' }> = { status: 'enrolled', template_ref: 'fake-template', quality: 9000 },
): FaceVendor => ({ enroll: async () => enroll, match: async () => match });
export const fakeAttest = (answer: 'trusted' | 'flagged'): AttestVendor => ({ verify: async () => answer });
export const fakeConsent = (granted: boolean): ConsentGate => ({ isGranted: async () => granted });
export const fakeSettings = (nums: Partial<Record<SettingKey, number>>, lists: Partial<Record<SettingKey, string[]>> = {},
  strs: Partial<Record<SettingKey, string>> = {}): Settings => ({
  num: (k) => nums[k], list: (k) => lists[k], str: (k) => strs[k],
});
export class MemoryResultStore implements ResultStore {
  private m = new Map<string, unknown>();
  async get(k: string) { return this.m.get(k); }
  async put(k: string, v: unknown) { this.m.set(k, v); }
}
