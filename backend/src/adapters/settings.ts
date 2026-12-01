// Reads the C01 `setting` table (0001_core.sql, key/value rows, effective-dated). This file invents no value.
// A key with no row effective at the asked instant reads as undefined. Every wrapper treats undefined as "cannot decide".
export type SettingKey =
  | 'adapter_deadline_ms' | 'face_match_min' | 'kyc_match_min' | 'kyc_near_min' | 'name_noise_tokens'
  | 'geo_accuracy_max_m' | 'geo_tolerance_m' | 'geo_fix_max_age_s' | 'geo_max_speed_mps'
  | 'kyc_retry_budget' | 'face_api_endpoint' | 'kyc_api_endpoint';

export interface Settings {
  num(key: SettingKey): number | undefined;
  list(key: SettingKey): string[] | undefined;
  str(key: SettingKey): string | undefined;
}

// Vendor-only (C01 VENDOR_ONLY_SETTING_KEYS, all six). NEEDS_LIVE_WIRE. Never seeded.
export const VENDOR_ONLY_KEYS: SettingKey[] = ['face_match_min', 'kyc_match_min', 'kyc_near_min', 'kyc_retry_budget', 'face_api_endpoint', 'kyc_api_endpoint'];
const STRING_KEYS: SettingKey[] = ['face_api_endpoint', 'kyc_api_endpoint'];
// Open (C01 OPEN_SETTING_KEYS). No reference value exists. Mohan or the ops head sets them on ADM-13.
export const OPEN_KEYS: SettingKey[] = [
  'adapter_deadline_ms', 'name_noise_tokens', 'geo_accuracy_max_m', 'geo_tolerance_m', 'geo_fix_max_age_s', 'geo_max_speed_mps',
];
// Unset blocks go-live, not build (lld section 12, item 1).
export const REQUIRED_FOR_GO_LIVE: SettingKey[] = [...VENDOR_ONLY_KEYS, ...OPEN_KEYS];

export function missingSettings(s: Settings): SettingKey[] {
  return REQUIRED_FOR_GO_LIVE.filter((k) => (k === 'name_noise_tokens' ? s.list(k) : STRING_KEYS.includes(k) ? s.str(k) : s.num(k)) === undefined);
}

// Minimal shape of a `pg` Client or Pool. The caller connects with the module's own DB role (SELECT only is needed).
export interface Queryable { query(text: string, params?: unknown[]): Promise<{ rows: any[] }> }

// Loads the value of every adapter key that is effective at `at` (E4 instant, RFC 3339 UTC).
// Callers pass the record's own date (the event's effective_at), so a changed setting never recomputes a closed day (contract rule 6).
// A branch row beats the org row for the same key. Nothing is cached across calls.
export async function loadSettings(db: Queryable, org_ref: string, branch_ref: string | null, at: string): Promise<Settings> {
  const { rows } = await db.query(
    `select distinct on (key) key, value from setting
      where org_ref = $1 and key = any($2) and effective_from <= $4::timestamptz
        and (effective_to is null or effective_to > $4::timestamptz)
        and (branch_ref is null or branch_ref = $3)
      order by key, (branch_ref is null), effective_from desc`,
    [org_ref, REQUIRED_FOR_GO_LIVE, branch_ref, at]);
  const v = new Map<string, unknown>(rows.map((r: { key: string; value: unknown }) => [r.key, r.value]));
  return {
    num: (k) => { const x = v.get(k); return typeof x === 'number' && Number.isSafeInteger(x) ? x : undefined; },
    list: (k) => { const x = v.get(k); return Array.isArray(x) && x.every((t) => typeof t === 'string') ? (x as string[]) : undefined; },
    str: (k) => { const x = v.get(k); return typeof x === 'string' && x !== '' ? x : undefined; },
  };
}

// Runs a vendor call under the deadline. Any throw (including NeedsLiveWireError from an unwired vendor), rejection, timeout
// or unset deadline gives undefined, and the caller turns undefined into its own 'unavailable'. Nothing escapes (lld 5.1 rule 1).
export async function underDeadline<T>(s: Settings, call: () => Promise<T>): Promise<T | undefined> {
  const ms = s.num('adapter_deadline_ms');
  if (ms === undefined) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      call(),
      new Promise<undefined>((res) => { timer = setTimeout(() => res(undefined), ms); }),
    ]);
  } catch {
    return undefined;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
