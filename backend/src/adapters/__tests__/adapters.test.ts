import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, distanceM, fenceFromPost } from '../geo';
import { nameScore } from '../kyc';
import { buildAdapters, buildProdAdapters, missingSettings, NeedsLiveWireError } from '../index';
import { fakeKyc, fakeFace, fakeAttest, fakeConsent, fakeSettings, MemoryResultStore } from './fakes';
import { liveKyc } from '../vendors/kyc.live';
import { liveFace } from '../vendors/face.live';
import { liveAttest } from '../vendors/attest.live';

// Test-only thresholds. They exist in this test file alone and are never read by production code.
const S = fakeSettings(
  { adapter_deadline_ms: 50, face_match_min: 8000, kyc_match_min: 9000, kyc_near_min: 6000,
    geo_accuracy_max_m: 100, geo_tolerance_m: 20, geo_fix_max_age_s: 60, geo_max_speed_mps: 50, kyc_retry_budget: 3 },
  { name_noise_tokens: ['mr', 'mrs', 'shri'] },
  { face_api_endpoint: 'endpoint-under-test', kyc_api_endpoint: 'endpoint-under-test' }); // test input only, never a real address
const AT = '2026-01-01T10:00:00Z';
const fence = { geofence_ref: 'f', kind: 'circle' as const, center_lat_e6: 12_000_000, center_lng_e6: 77_000_000, radius_m: 100, tolerance_m: 20 };
const base = { fence, lat_e6: 12_000_000, lng_e6: 77_000_000, accuracy_m: 10, fixed_at: AT, mock_location: false, integrity: 1 as const, prev: null, at: AT };
const mk = (o: { kyc?: any; face?: any; attest?: any; consent?: boolean; s?: any } = {}) =>
  buildAdapters({ kyc: o.kyc ?? fakeKyc({ found: true, registered_name: 'Ravi Kumar', masked: 'XXXX1234', provider_ref: 'p1' }),
    face: o.face ?? fakeFace({ ran: true, score: 9000, liveness: 'pass' }), attest: o.attest ?? fakeAttest('trusted') },
    o.s ?? S, fakeConsent(o.consent ?? true), new MemoryResultStore(), () => AT);
const kin = { staff_ref: 's', consent_ref: 'c', source: 'pan' as const, claimed_name: 'Ravi Kumar', evidence_ref: 'e' };
const fin = { staff_ref: 's', template_ref: 't', selfie_media_ref: 'm' };

describe('geo.check', () => {
  it('inside, ok', () => expect(check(base, S)).toEqual({ inside: true, trust: 'ok', reasons: [] }));
  it('outside fence plus tolerance', () => expect(check({ ...base, lat_e6: 12_002_000 }, S).inside).toBe(false)); // ~222 m
  it('null coords: bad, missing', () => expect(check({ ...base, lat_e6: null }, S)).toEqual({ inside: false, trust: 'bad', reasons: ['missing'] }));
  it('null coords, no fence: inside null', () => expect(check({ ...base, fence: null, lng_e6: null }, S).inside).toBeNull());
  it('invalid coords', () => expect(check({ ...base, lat_e6: 91_000_000 }, S).reasons).toEqual(['invalid_coordinates']));
  it('mock location is bad and outranks low', () => {
    const r = check({ ...base, mock_location: true, accuracy_m: 500 }, S);
    expect(r.trust).toBe('bad'); expect(r.reasons).toContain('low_accuracy');
  });
  it('low accuracy is low', () => expect(check({ ...base, accuracy_m: 500 }, S).trust).toBe('low'));
  it('stale fix is low', () => expect(check({ ...base, fixed_at: '2026-01-01T09:00:00Z' }, S).reasons).toEqual(['stale_fix']));
  it('implausible jump is low', () => {
    const r = check({ ...base, prev: { lat_e6: 13_000_000, lng_e6: 77_000_000, at: '2026-01-01T09:59:00Z' } }, S);
    expect(r.reasons).toEqual(['implausible_jump']);
  });
  it('distance is whole metres', () => expect(Number.isInteger(distanceM(12_000_000, 77_000_000, 12_001_000, 77_000_000))).toBe(true));
});

describe('kyc', () => {
  it('nameScore: initial matches', () => expect(nameScore('R Kumar', 'Ravi Kumar', [])).toBe(10000));
  it('nameScore: noise tokens dropped', () => expect(nameScore('Mr Ravi Kumar', 'Ravi Kumar', ['mr'])).toBe(10000));
  it('nameScore: floor of partial', () => expect(nameScore('Ravi Kumar Singh', 'Ravi Kumar', [])).toBe(6666));
  it('match', async () => expect(await mk().kyc.verifyName(kin)).toMatchObject({ result: 'match', score: 10000, masked: 'XXXX1234' }));
  it('near', async () => expect((await mk().kyc.verifyName({ ...kin, claimed_name: 'Ravi Kumar Singh' }) as any).result).toBe('near'));
  it('mismatch', async () => expect((await mk().kyc.verifyName({ ...kin, claimed_name: 'Anil Rao' }) as any).result).toBe('mismatch'));
  it('not_found', async () => expect((await mk({ kyc: fakeKyc({ found: false, provider_ref: 'p' }) }).kyc.verifyName(kin)).result).toBe('not_found'));
  it('no consent: blocked, vendor not called', async () => {
    let called = false;
    const a = mk({ consent: false, kyc: { lookup: async () => { called = true; throw new Error('x'); } } });
    expect(await a.kyc.verifyName(kin)).toEqual({ result: 'blocked_no_consent' }); expect(called).toBe(false);
  });
  it('a plain vendor throw becomes unavailable', async () =>
    expect(await mk({ kyc: { lookup: async () => { throw new Error('x'); } } }).kyc.verifyName(kin)).toEqual({ result: 'unavailable' }));
  it('vendor slower than deadline becomes unavailable', async () => {
    const slow = { lookup: () => new Promise<never>(() => {}) };
    expect(await mk({ kyc: slow }).kyc.verifyName(kin)).toEqual({ result: 'unavailable' });
  });
  it('unset threshold becomes unavailable', async () =>
    expect(await mk({ s: fakeSettings({ adapter_deadline_ms: 50 }) }).kyc.verifyName(kin)).toEqual({ result: 'unavailable' }));
  it('repeat reads stored result', async () => {
    let n = 0;
    const a = mk({ kyc: { lookup: async () => { n++; return { found: true, registered_name: 'Ravi Kumar', masked: 'X', provider_ref: 'p' }; } } });
    await a.kyc.verifyName(kin); await a.kyc.verifyName(kin); expect(n).toBe(1);
  });
});

describe('face', () => {
  it('pass at or above threshold', async () => expect(await mk().face.match(fin)).toEqual({ pass: true, score: 9000, liveness: 'pass', reason: 'ok' }));
  it('below threshold', async () => expect((await mk({ face: fakeFace({ ran: true, score: 7999, liveness: 'pass' }) }).face.match(fin)).reason).toBe('below_threshold'));
  it('liveness fail never passes on a high score', async () =>
    expect(await mk({ face: fakeFace({ ran: true, score: 9999, liveness: 'fail' }) }).face.match(fin)).toMatchObject({ pass: false, reason: 'liveness_fail' }));
  it('no_face', async () => expect(await mk({ face: fakeFace({ ran: false, reason: 'no_face' }) }).face.match(fin)).toMatchObject({ pass: false, score: null, reason: 'no_face' }));
  it('a reference a person accepted (manual-no-vendor) is never sent to a vendor: unavailable, so a person compares every punch', async () => {
    expect(await mk().face.match({ ...fin, template_ref: 'manual-no-vendor' })).toMatchObject({ pass: false, score: null, liveness: 'not_run', reason: 'unavailable' });   // the fake vendor would have passed it at 9000
  });
  it('empty template: no_template', async () => expect((await mk().face.match({ ...fin, template_ref: '' })).reason).toBe('no_template'));
  it('vendor throw: unavailable', async () => {
    const bad = { enroll: async () => { throw new Error('x'); }, match: async () => { throw new Error('x'); } };
    expect(await mk({ face: bad }).face.match(fin)).toEqual({ pass: false, score: null, liveness: 'not_run', reason: 'unavailable' });
  });
  it('unset face_match_min: unavailable', async () =>
    expect((await mk({ s: fakeSettings({ adapter_deadline_ms: 50 }) }).face.match(fin)).reason).toBe('unavailable'));
  it('enroll without consent', async () =>
    expect(await mk({ consent: false }).face.enroll({ staff_ref: 's', consent_ref: 'c', selfie_media_ref: 'm' })).toEqual({ status: 'blocked_no_consent' }));
  it('enroll retake', async () =>
    expect(await mk({ face: fakeFace({ ran: false, reason: 'no_face' }, { status: 'retake', reason: 'low_quality' }) }).face.enroll({ staff_ref: 's', consent_ref: 'c', selfie_media_ref: 'm' })).toEqual({ status: 'retake', reason: 'low_quality' }));
});

describe('device.attest and settings', () => {
  const ain = { platform: 'android' as const, token: 't', nonce: 'n' };
  it('trusted', async () => expect(await mk().device.attest(ain)).toEqual({ integrity: 'trusted', checked_at: AT }));
  it('flagged', async () => expect((await mk({ attest: fakeAttest('flagged') }).device.attest(ain)).integrity).toBe('flagged'));
  it('vendor down: unknown', async () => expect(await mk({ attest: { verify: async () => { throw new Error('x'); } } }).device.attest(ain)).toEqual({ integrity: 'unknown' }));
  it('missingSettings lists every unset key', () => expect(missingSettings(fakeSettings({}))).toHaveLength(12));
  it('missingSettings empty when all set', () => expect(missingSettings(S)).toEqual([]));
});

describe('production adapters (NEEDS_LIVE_WIRE)', () => {
  const prod = () => buildProdAdapters(S, fakeConsent(true), new MemoryResultStore(), () => AT);
  const ain = { platform: 'android' as const, token: 't', nonce: 'n' };
  it('live kyc body throws', async () => { await expect(liveKyc.lookup({ source: 'pan', evidence_ref: 'e', claimed_name: 'x' })).rejects.toThrow(/^NEEDS_LIVE_WIRE/); });
  it('live face body throws on enroll and match', async () => {
    await expect(liveFace.enroll({ staff_ref: 's', selfie_media_ref: 'm' })).rejects.toThrow(/^NEEDS_LIVE_WIRE/);
    await expect(liveFace.match(fin)).rejects.toBeInstanceOf(NeedsLiveWireError);
  });
  it('live attest body throws', async () => { await expect(liveAttest.verify(ain)).rejects.toThrow(/^NEEDS_LIVE_WIRE/); });
  it('prod kyc: unwired vendor gives unavailable, never a match', async () => { expect(await prod().kyc.verifyName(kin)).toEqual({ result: 'unavailable' }); });
  it('prod face: unwired vendor gives unavailable, never a pass', async () => {
    expect(await prod().face.match(fin)).toEqual({ pass: false, score: null, liveness: 'not_run', reason: 'unavailable' });
    expect(await prod().face.enroll({ staff_ref: 's', consent_ref: 'c', selfie_media_ref: 'm' })).toEqual({ status: 'unavailable' });
  });
  it('prod attest: unwired vendor gives unknown, never trusted', async () => { expect(await prod().device.attest(ain)).toEqual({ integrity: 'unknown' }); });
  it('prod with an unset deadline still never passes', async () => {
    const a = buildProdAdapters(fakeSettings({}), fakeConsent(true), new MemoryResultStore());
    expect((await a.face.match(fin)).pass).toBe(false);
  });
  it('no non-test file imports a fake or reaches into __tests__', () => {
    const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? (e.name === '__tests__' ? [] : walk(join(d, e.name))) : e.name.endsWith('.ts') ? [join(d, e.name)] : []);
    const bad = walk(join(__dirname, '..')).filter((f) => /__tests__|fakes|fake\./.test(readFileSync(f, 'utf8').replace(/\/\/.*$/gm, '')));
    expect(bad).toEqual([]);
  });
});

describe('fenceFromPost', () => {
  const post = { post_id: 'p', lat_e6: 12_000_000, lng_e6: 77_000_000, geo_radius_m: 300 };
  it('builds the circle from the post and geo_tolerance_m', () =>
    expect(fenceFromPost(post, S)).toEqual({ geofence_ref: 'p', kind: 'circle', center_lat_e6: 12_000_000, center_lng_e6: 77_000_000, radius_m: 300, tolerance_m: 20 }));
  it('unset geo_tolerance_m: undefined, not a null fence', () => expect(fenceFromPost(post, fakeSettings({}))).toBeUndefined());
});
