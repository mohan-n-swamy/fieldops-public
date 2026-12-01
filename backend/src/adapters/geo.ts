import type { GeoCheckIn, GeoCheckOut, GeoFence, Uuid } from './types';
import type { Settings } from './settings';

const R = 6371000; // mean earth radius, metres

export function distanceM(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const rad = (e6: number) => (e6 / 1e6) * Math.PI / 180;
  const dLat = rad(bLat) - rad(aLat), dLng = rad(bLng) - rad(aLng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.min(1, Math.sqrt(h))));
}

/**
 * The ONE rule for "is this trail fix inside or outside the post area" (R10). Pure (A1). out: the fix, minus its own stated error, is still beyond radius + tolerance.
 * in: the fix lies within radius + tolerance and is a good one (error at most half the radius, never asked below 25 m). weak: anything else, a fix with no stated error, and a mock
 * fix; a weak fix is no evidence either way (it neither raises an alarm nor ends one). Used by ingest (location_point.inside_fence: in true, out false, weak null), by exitEpisodes
 * and by the movement summary, so the map colours, the minutes and the exit count cannot disagree about one point.
 * The punch check below answers a different question (is a punch's position trusted as at the post) and stays distance-only.
 */
export type FixKind = 'out' | 'in' | 'weak';
export function classifyFix(p: { dist_m: number; accuracy_m: number | null; mock: boolean }, radius_m: number, tolerance_m: number): FixKind {
  const R = radius_m + tolerance_m;
  if (p.mock || p.accuracy_m === null) return 'weak';
  return p.dist_m - p.accuracy_m > R ? 'out' : p.dist_m <= R && p.accuracy_m <= Math.max(radius_m / 2, 25) ? 'in' : 'weak';
}
/** location_point.inside_fence for a fix kind: true in, false out, null weak (not judged). */
export const insideOf = (k: FixKind): boolean | null => (k === 'in' ? true : k === 'out' ? false : null);

// Pure and synchronous. lld 5.2 rules 1 to 6. A threshold that is unset skips its own rule (go-live is blocked by missingSettings).
export function check(i: GeoCheckIn, s: Settings): GeoCheckOut {
  const reasons: GeoCheckOut['reasons'] = [];
  const outsideDefault = i.fence ? false : null;

  if (i.lat_e6 === null || i.lng_e6 === null) {
    return { inside: outsideDefault, trust: 'bad', reasons: ['missing'] };
  }
  if (Math.abs(i.lat_e6) > 90_000_000 || Math.abs(i.lng_e6) > 180_000_000) {
    return { inside: outsideDefault, trust: 'bad', reasons: ['invalid_coordinates'] };
  }

  let inside: boolean | null = null;
  if (i.fence) {
    const d = distanceM(i.lat_e6, i.lng_e6, i.fence.center_lat_e6, i.fence.center_lng_e6);
    // distance only, accuracy ignored: a punch is trusted or not by trust/reasons (low_accuracy), and the person pressed it. The trail asks "certainly away?" and uses classifyFix.
    inside = d <= i.fence.radius_m + i.fence.tolerance_m;
  }

  if (i.mock_location) reasons.push('mock_location');
  if (i.integrity === 2) reasons.push('integrity_flagged');
  const bad = reasons.length > 0;

  const accMax = s.num('geo_accuracy_max_m');
  if (accMax !== undefined && i.accuracy_m !== null && i.accuracy_m > accMax) reasons.push('low_accuracy');
  const ageMax = s.num('geo_fix_max_age_s');
  if (ageMax !== undefined && i.fixed_at !== null &&
      (Date.parse(i.at) - Date.parse(i.fixed_at)) / 1000 > ageMax) reasons.push('stale_fix');
  const vMax = s.num('geo_max_speed_mps');
  if (vMax !== undefined && i.prev) {
    const dist = distanceM(i.prev.lat_e6, i.prev.lng_e6, i.lat_e6, i.lng_e6);
    const secs = (Date.parse(i.at) - Date.parse(i.prev.at)) / 1000;
    if (secs <= 0 ? dist > 0 : dist / secs > vMax) reasons.push('implausible_jump');
  }

  const trust = bad ? 'bad' : reasons.length > 0 ? 'low' : 'ok';
  return { inside, trust, reasons };
}

// Builds the circle from a C01 `post` row. The post has no tolerance column (C01); it is setting geo_tolerance_m.
// undefined means that setting is unset: the caller reports setting_missing and must NOT treat it as "no fence".
export function fenceFromPost(p: { post_id: Uuid; lat_e6: number; lng_e6: number; geo_radius_m: number }, s: Settings): GeoFence | undefined {
  const tolerance_m = s.num('geo_tolerance_m');
  return tolerance_m === undefined ? undefined
    : { geofence_ref: p.post_id, kind: 'circle', center_lat_e6: p.lat_e6, center_lng_e6: p.lng_e6, radius_m: p.geo_radius_m, tolerance_m };
}
