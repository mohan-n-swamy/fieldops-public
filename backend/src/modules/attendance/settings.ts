// Settings are rows in `setting` (C01), effective-dated (BACKEND-CONTRACT rule 6). The value in force at the event's own
// effective_at is used, so a later change never re-decides a closed punch. No default lives in code.
// The geo keys are read by C04's loadSettings and the fence is built by C04's fenceFromPost (rule 9 item 3).
import { fenceFromPost, loadSettings } from '../../adapters';
import type { GeoFence, Instant, Settings, Tx, Uuid } from './types';

export class SettingMissing extends Error {
  constructor(public key: string) { super(`setting_missing: ${key}`); this.name = 'SettingMissing'; }
}

/** Branch row wins over the org row. Returns null when no row is in force at `at`. */
export async function readSetting(tx: Tx, a: { org_ref: Uuid; branch_ref: Uuid; key: string; at: Instant }): Promise<unknown | null> {
  const r = await tx.query<{ value: unknown }>(
    `select value from setting
      where org_ref = $1 and key = $2 and effective_from <= $4 and (effective_to is null or effective_to > $4)
        and (branch_ref is null or branch_ref = $3)
      order by (branch_ref is not null) desc, effective_from desc limit 1`,
    [a.org_ref, a.key, a.branch_ref, a.at]);
  return r.rows.length ? r.rows[0].value : null;
}

/** settings_bound (rule 6, rule 11 item 1): the setting_id of every row in force at `at` that the check read. Branch row wins. */
export async function settingIds(tx: Tx, a: { org_ref: Uuid; branch_ref: Uuid; keys: readonly string[]; at: Instant }): Promise<Record<string, Uuid>> {
  const r = await tx.query<{ key: string; setting_id: Uuid }>(
    `select distinct on (key) key, setting_id from setting
      where org_ref = $1 and key = any($2::text[]) and effective_from <= $4 and (effective_to is null or effective_to > $4)
        and (branch_ref is null or branch_ref = $3)
      order by key, (branch_ref is not null) desc, effective_from desc`,
    [a.org_ref, a.keys, a.branch_ref, a.at]);
  return Object.fromEntries(r.rows.map(x => [x.key, x.setting_id]));
}

export interface CheckSettings { geo: Settings; fence: GeoFence; allow_any_site: boolean; settings_bound: Record<string, Uuid> }

// C04's check skips a rule whose threshold is unset. The attendance check refuses instead: an open key with no reference value
// blocks the check (decision B3). Mohan or the ops head sets it on ADM-13 before go-live.
const GEO_KEYS = ['geo_accuracy_max_m', 'geo_fix_max_age_s', 'geo_max_speed_mps'] as const;
/** Every setting the check reads. Their ids go in settings_bound. */
const BOUND_KEYS = [...GEO_KEYS, 'geo_tolerance_m', 'allow_any_site'] as const;

export async function loadCheckSettings(tx: Tx, a: { org_ref: Uuid; branch_ref: Uuid; at: Instant;
  post: { post_id: Uuid; lat_e6: number; lng_e6: number; geo_radius_m: number } }): Promise<CheckSettings> {
  const geo = await loadSettings(tx, a.org_ref, a.branch_ref, a.at);
  for (const k of GEO_KEYS) if (geo.num(k) === undefined) throw new SettingMissing(k);
  const fence = fenceFromPost(a.post, geo);
  if (!fence) throw new SettingMissing('geo_tolerance_m'); // C04 rule 7: never pass fence null for a post
  const any = await readSetting(tx, { org_ref: a.org_ref, branch_ref: a.branch_ref, at: a.at, key: 'allow_any_site' }); // seeded false; absent row means false
  const settings_bound = await settingIds(tx, { org_ref: a.org_ref, branch_ref: a.branch_ref, at: a.at, keys: BOUND_KEYS });
  return { geo, fence, allow_any_site: any === true, settings_bound };
}
