import { check as geoCheck } from './geo';
import { makeKyc, type KycVendor } from './kyc';
import { makeFace, type FaceVendor } from './face';
import { makeAttest, type AttestVendor } from './device-attest';
import { liveKyc } from './vendors/kyc.live';
import { liveFace } from './vendors/face.live';
import { liveAttest } from './vendors/attest.live';
import type { Settings } from './settings';
import type { ConsentGate, ResultStore } from './deps';
import type { GeoCheckIn, GeoCheckOut } from './types';

export * from './types';
export { missingSettings, loadSettings, REQUIRED_FOR_GO_LIVE, VENDOR_ONLY_KEYS } from './settings';
export type { Settings, SettingKey, Queryable } from './settings';
export { pgConsentGate } from './deps';
export type { ConsentGate, ResultStore, ConsentPurpose } from './deps';
export { fenceFromPost } from './geo';
export { NeedsLiveWireError } from './needs-live-wire';

export interface Adapters {
  kyc: ReturnType<typeof makeKyc>;
  face: ReturnType<typeof makeFace>;
  geo: { check: (i: GeoCheckIn) => GeoCheckOut };
  device: ReturnType<typeof makeAttest>;
}

// Wires wrappers to vendors. Tests pass fakes from __tests__/fakes.ts. Production uses buildProdAdapters.
export function buildAdapters(v: { kyc: KycVendor; face: FaceVendor; attest: AttestVendor },
  s: Settings, consent: ConsentGate, store: ResultStore, now: () => string = () => new Date().toISOString()): Adapters {
  return {
    kyc: makeKyc(v.kyc, s, consent, store, now),
    face: makeFace(v.face, s, consent, store),
    geo: { check: (i) => geoCheck(i, s) },
    device: makeAttest(v.attest, s, now),
  };
}

// The only production vendor choice. Every vendor body throws NeedsLiveWireError until D1, D2, D3 are decided.
// Replace a line here only when its live file is filled in. This file imports nothing from __tests__.
export const buildProdAdapters = (s: Settings, consent: ConsentGate, store: ResultStore, now?: () => string): Adapters =>
  buildAdapters({ kyc: liveKyc, face: liveFace, attest: liveAttest }, s, consent, store, now);
