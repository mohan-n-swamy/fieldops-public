import { describe, expect, it } from 'vitest';
import { distanceM } from './geo';

describe('distanceM', () => {
  it('is 0 at the same point and about 111 m per 0.001 degree of latitude', () => {
    const p = { lat_e6: 12_971_600, lng_e6: 77_594_600 };
    expect(distanceM(p, p)).toBe(0);
    expect(distanceM(p, { ...p, lat_e6: p.lat_e6 + 1000 })).toBeGreaterThan(110);
    expect(distanceM(p, { ...p, lat_e6: p.lat_e6 + 1000 })).toBeLessThan(112);
  });
});
