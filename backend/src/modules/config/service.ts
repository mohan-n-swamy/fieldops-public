// Config module (C01 owner of org, region, branch, post, schedule, setting; DB role fo_config). Every write runs on the caller's transaction
// and writes its audit row in it (rule 3). A refusal is RETURNED before the first write, so the caller may commit or roll back freely.
// Naming follows the schema (R9): branch and post, no site; a shift is (schedule, date), so there is no shift row to write.
import { randomUUID } from 'node:crypto';
import { appendAudit, type ActorRole, type Instant, type Tx, type Uuid } from '../platform/audit';
import { OPEN_SETTING_KEYS, SEEDED_SETTING_KEYS } from '../../db/schema';
import { AUDIT_REASON, BRANCH_STATE, ORG_STATE, POST_STATE, REGION_STATE, SCHEDULE_STATE, SETTING_STATE, placeOf } from '../../shared/state-codes';

export interface By { actor_id: Uuid; actor_role: ActorRole; via: string; at: Instant }
export type Fail = { ok: false; code: string; status: 404 | 409 | 422 };
const fail = (code: string, status: Fail['status'] = 422): Fail => ({ ok: false, code, status });

/** Vendor-only keys are NEEDS_LIVE_WIRE: nobody sets them through the product (C01 VENDOR_ONLY_SETTING_KEYS). */
export const VENDOR_ONLY_KEYS: ReadonlySet<string> = new Set(['face_match_min', 'kyc_match_min', 'kyc_near_min', 'kyc_retry_budget', 'face_api_endpoint', 'kyc_api_endpoint']);

/** Keys a rule reads today (rule 6 registry minus the four S3 keys), plus the retention periods and the no-show window. E37 refuses any other key. */
export const NOT_BUILT_KEYS: ReadonlySet<string> = new Set(['auto_inactivity_enabled', 'auto_inactivity_days', 'ot_same_site_24h_min', 'ot_same_site_36h_min']);
const READ_KEYS: ReadonlySet<string> = new Set([...SEEDED_SETTING_KEYS, ...OPEN_SETTING_KEYS, 'no_show_after_min']);
// ---- what each key means for a blank install (loop 4, walk B3/B5). One list the readiness read (E129) and the tests walk. ----
export type SettingNeed = 'required' | 'owner_decision' | 'optional_off' | 'vendor' | 'not_built' | 'unread';
/** required: a punch, a sync, a job or the gate fails or misbehaves without it; 0007/0008/0010/0011 seed it. owner_decision: not defaulted on purpose.
 *  optional_off: unset has a documented meaning (off_means). vendor/not_built/unread: the server refuses (vendor_only_key, rule_not_built) or no rule reads it. */
export const OPTIONAL_OFF: Readonly<Record<string, string>> = {
  no_show_after_min: 'no-show marking stays off (it changes assignments, so the owner opts in)',
  day_close_open_exceptions: 'a day closes with open exceptions carried, each with a reason',
  retention_face_template_days: 'face templates are kept until erased', retention_selfie_days: 'selfies are kept until erased',
  retention_kyc_identifier_days: 'PAN and bank numbers are kept until erased', retention_attendance_days: 'attendance records are kept until erased',
};
export const OWNER_DECISION: Readonly<Record<string, string>> = { notice_live_requires_counsel: 'consent notices cannot go live until the owner says whether counsel must read them first' };
export const UNREAD_KEYS: ReadonlySet<string> = new Set(['late_grace', 'onboarding_required_kyc_sources']);   // accepted by E37, read by no rule
export const BLOCKS: Readonly<Record<string, string>> = {
  clock_skew_tolerance_ms: 'every phone punch is held "clock differs"', geo_tolerance_m: 'a punch cannot be checked against its post',
  geo_accuracy_max_m: 'a punch cannot be checked against its post', geo_fix_max_age_s: 'a punch cannot be checked against its post', geo_max_speed_mps: 'a punch cannot be checked against its post',
  adapter_deadline_ms: 'a vendor call (face, KYC) is never tried', name_noise_tokens: 'the KYC name comparison cannot run', media_wait_budget_s: 'a punch whose selfie never arrives waits for ever',
  exception_due_minutes: 'exceptions get no due time and "extend" is refused',
};
export function settingNeed(key: string): SettingNeed {
  if (VENDOR_ONLY_KEYS.has(key)) return 'vendor';
  if (NOT_BUILT_KEYS.has(key)) return 'not_built';
  if (key in OPTIONAL_OFF) return 'optional_off';
  if (key in OWNER_DECISION) return 'owner_decision';
  if (UNREAD_KEYS.has(key)) return 'unread';
  return 'required';
}
/** Every key ADM-13 may show: the registry, the retention periods, the no-show window. */
export const ALL_SETTING_KEYS: readonly string[] = [...new Set([...SEEDED_SETTING_KEYS, ...OPEN_SETTING_KEYS, ...VENDOR_ONLY_KEYS, ...NOT_BUILT_KEYS, 'no_show_after_min',
  'retention_face_template_days', 'retention_selfie_days', 'retention_location_trail_days', 'retention_kyc_identifier_days', 'retention_attendance_days'])].sort();

/** R12: the location trail is kept at most 90 days (default 90, an org may set it shorter). */
export const LOCATION_TRAIL_MAX_DAYS = 90;
export const RETENTION_KEY = /^retention_(face_template|selfie|location_trail|kyc_identifier|attendance)_days$/;

const PLACE = { org: placeOf(ORG_STATE.active), region: placeOf(REGION_STATE.active), branch: placeOf(BRANCH_STATE.active), post: placeOf(POST_STATE.active),
  schedule: placeOf(SCHEDULE_STATE.active), setting: placeOf(SETTING_STATE.in_force) };
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

async function audit(tx: Tx, by: By, entity_type: number, entity_id: Uuid, a: { from?: number | null; to?: number | null; text: string; fields?: Record<string, { old: unknown; new: unknown }> }, request_id: Uuid | null): Promise<void> {
  await appendAudit(tx, { entity_type, entity_id, actor_id: by.actor_id, actor_role: by.actor_role, via: by.via, at: by.at, reason_code: AUDIT_REASON.other,
    reason_text: a.text, from_state: a.from ?? null, to_state: a.to ?? null, changed_fields: a.fields ?? null, request_id });
}
const diff = (old: Record<string, unknown>, now: Record<string, unknown>) =>
  Object.fromEntries(Object.keys(now).filter((k) => JSON.stringify(old[k]) !== JSON.stringify(now[k])).map((k) => [k, { old: old[k] ?? null, new: now[k] }]));

/** shortcut: one org per database (the pilot, same as wiring/settings soleOrg); upgrade by passing the org in when a second org exists. */
export async function soleOrg(tx: Tx): Promise<Uuid | null> {
  const r = await tx.query<{ org_id: Uuid }>('select org_id from org order by org_id limit 2');
  return r.rows.length === 1 ? r.rows[0]!.org_id : null;
}
const validZone = (z: unknown): z is string => { if (typeof z !== 'string' || z === '') return false; try { new Intl.DateTimeFormat('en', { timeZone: z }); return true; } catch { return false; } };

// ---- org (bootstrap only) ----
export async function createOrg(tx: Tx, by: By, i: { org_code: string; name: string; default_time_zone: string }): Promise<{ ok: true; org_id: Uuid } | Fail> {
  if ((await tx.query('select 1 from org limit 1')).rows.length > 0) return fail('org_exists', 409);
  if (!text(i.org_code) || !text(i.name)) return fail('invalid_input');
  if (!validZone(i.default_time_zone)) return fail('bad_time_zone');
  const org_id = randomUUID();
  // Owner default: the org is dated the start of the previous local day. seed_org_defaults puts every default in force from org.created_at, and the day
  // ledger reads windows from the start of the work date, so a default dated "now" would make the first day of the install fail with setting_missing.
  await tx.query(`insert into org (org_id, org_code, name, default_time_zone, created_at, created_by, state)
    values ($1,$2,$3,$4,(date_trunc('day', $5::timestamptz at time zone $4) - interval '1 day') at time zone $4,$6,$7)`,
    [org_id, i.org_code.trim(), i.name.trim(), i.default_time_zone, by.at, by.actor_id, ORG_STATE.active]);
  await audit(tx, by, PLACE.org, org_id, { to: ORG_STATE.active, text: 'org created' }, null);
  await tx.query('select seed_org_defaults($1, $2)', [org_id, by.actor_id]);   // rule 6 defaults, in force from the org's created_at
  return { ok: true, org_id };
}

// ---- region ----
export interface RegionIn { region_key: string; name: string; parent_region_ref?: Uuid | null; lead_supervisor_ref?: Uuid | null }
async function regionCycle(tx: Tx, id: Uuid, parent: Uuid | null): Promise<boolean> {
  for (let cur = parent, n = 0; cur && n < 32; n++) {
    if (cur === id) return true;
    cur = (await tx.query<{ p: Uuid | null }>('select parent_region_ref as p from region where region_id = $1', [cur])).rows[0]?.p ?? null;
  }
  return false;
}
async function refsOk(tx: Tx, parent: Uuid | null | undefined, lead: Uuid | null | undefined): Promise<Fail | null> {
  if (parent && (await tx.query('select 1 from region where region_id = $1', [parent])).rows.length === 0) return fail('unknown_region');
  if (lead && (await tx.query('select 1 from staff where staff_id = $1', [lead])).rows.length === 0) return fail('unknown_staff');
  return null;
}
export async function createRegion(tx: Tx, by: By, i: RegionIn, request_id: Uuid | null): Promise<{ ok: true; region_id: Uuid } | Fail> {
  if (!text(i.region_key) || !text(i.name)) return fail('invalid_input');
  const org = await soleOrg(tx); if (!org) return fail('org_missing', 409);
  const bad = await refsOk(tx, i.parent_region_ref, i.lead_supervisor_ref); if (bad) return bad;
  if ((await tx.query('select 1 from region where region_key = $1', [i.region_key.trim()])).rows.length > 0) return fail('region_key_taken', 409);
  const region_id = randomUUID();
  await tx.query(`insert into region (region_id, org_ref, region_key, name, parent_region_ref, lead_supervisor_ref, created_at, created_by, state) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [region_id, org, i.region_key.trim(), i.name.trim(), i.parent_region_ref ?? null, i.lead_supervisor_ref ?? null, by.at, by.actor_id, REGION_STATE.active]);
  await audit(tx, by, PLACE.region, region_id, { to: REGION_STATE.active, text: 'region created' }, request_id);
  return { ok: true, region_id };
}
export async function updateRegion(tx: Tx, by: By, id: Uuid, p: Partial<Omit<RegionIn, 'region_key'>> & { state?: number; reason_text?: string }, request_id: Uuid | null): Promise<{ ok: true; changed: boolean } | Fail> {
  const old = (await tx.query('select name, parent_region_ref, lead_supervisor_ref, state from region where region_id = $1 for update', [id])).rows[0];
  if (!old) return fail('not_found', 404);
  const now = { name: p.name !== undefined ? text(p.name) : old.name, parent_region_ref: p.parent_region_ref !== undefined ? p.parent_region_ref : old.parent_region_ref,
    lead_supervisor_ref: p.lead_supervisor_ref !== undefined ? p.lead_supervisor_ref : old.lead_supervisor_ref, state: p.state ?? old.state };
  if (!now.name) return fail('invalid_input');
  if (!Object.values(REGION_STATE).includes(now.state)) return fail('bad_state');
  if (await regionCycle(tx, id, now.parent_region_ref)) return fail('region_cycle');
  const bad = await refsOk(tx, now.parent_region_ref, now.lead_supervisor_ref); if (bad) return bad;
  const fields = diff(old, now);
  if (Object.keys(fields).length === 0) return { ok: true, changed: false };
  await tx.query('update region set name=$2, parent_region_ref=$3, lead_supervisor_ref=$4, state=$5 where region_id=$1', [id, now.name, now.parent_region_ref, now.lead_supervisor_ref, now.state]);
  await audit(tx, by, PLACE.region, id, { from: old.state, to: now.state, text: text(p.reason_text) ?? 'region edited', fields }, request_id);
  return { ok: true, changed: true };
}

// ---- branch ----
export interface BranchIn { branch_code: string; name: string; region_ref?: Uuid | null; time_zone: string; address?: string | null; notes?: string | null;
  client_label?: string | null; contract_label?: string | null; lat_e6?: number | null; lng_e6?: number | null; default_schedule_ref?: Uuid | null }
async function branchExtrasOk(tx: Tx, i: Pick<BranchIn, 'lat_e6' | 'lng_e6' | 'default_schedule_ref'>): Promise<Fail | null> {
  if ((i.lat_e6 == null) !== (i.lng_e6 == null)) return fail('position_incomplete');
  if (i.lat_e6 != null && (!isInt(i.lat_e6) || !isInt(i.lng_e6) || Math.abs(i.lat_e6) > 90_000_000 || Math.abs(i.lng_e6!) > 180_000_000)) return fail('bad_position');
  if (i.default_schedule_ref && (await tx.query('select 1 from schedule where schedule_id = $1 and state in (6201, 6202)', [i.default_schedule_ref])).rows.length === 0) return fail('unknown_schedule');
  return null;
}
export async function createBranch(tx: Tx, by: By, i: BranchIn, request_id: Uuid | null): Promise<{ ok: true; branch_id: Uuid } | Fail> {
  if (!text(i.branch_code) || !text(i.name)) return fail('invalid_input');
  if (!validZone(i.time_zone)) return fail('bad_time_zone');
  const org = await soleOrg(tx); if (!org) return fail('org_missing', 409);
  const bad = (await refsOk(tx, i.region_ref, null)) ?? (await branchExtrasOk(tx, i)); if (bad) return bad;
  if ((await tx.query('select 1 from branch where branch_code = $1', [i.branch_code.trim()])).rows.length > 0) return fail('branch_code_taken', 409);
  const branch_id = randomUUID();
  await tx.query(`insert into branch (branch_id, org_ref, branch_code, name, region_ref, time_zone, address, notes, created_at, created_by, state, client_label, contract_label, lat_e6, lng_e6, default_schedule_ref)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
    [branch_id, org, i.branch_code.trim(), i.name.trim(), i.region_ref ?? null, i.time_zone, text(i.address), text(i.notes), by.at, by.actor_id, BRANCH_STATE.active,
     text(i.client_label), text(i.contract_label), i.lat_e6 ?? null, i.lng_e6 ?? null, i.default_schedule_ref ?? null]);
  await audit(tx, by, PLACE.branch, branch_id, { to: BRANCH_STATE.active, text: 'branch created' }, request_id);
  return { ok: true, branch_id };
}
/** time_zone is not editable: every past work date was derived with it (lld 7.1). */
export async function updateBranch(tx: Tx, by: By, id: Uuid, p: Partial<Omit<BranchIn, 'branch_code' | 'time_zone'>> & { state?: number; reason_text?: string }, request_id: Uuid | null): Promise<{ ok: true; changed: boolean } | Fail> {
  const old = (await tx.query('select name, region_ref, address, notes, state, client_label, contract_label, lat_e6, lng_e6, default_schedule_ref from branch where branch_id = $1 for update', [id])).rows[0];
  if (!old) return fail('not_found', 404);
  const now = { name: p.name !== undefined ? text(p.name) : old.name, region_ref: p.region_ref !== undefined ? p.region_ref : old.region_ref,
    address: p.address !== undefined ? text(p.address) : old.address, notes: p.notes !== undefined ? text(p.notes) : old.notes, state: p.state ?? old.state,
    client_label: p.client_label !== undefined ? text(p.client_label) : old.client_label, contract_label: p.contract_label !== undefined ? text(p.contract_label) : old.contract_label,
    lat_e6: p.lat_e6 !== undefined ? p.lat_e6 : old.lat_e6, lng_e6: p.lng_e6 !== undefined ? p.lng_e6 : old.lng_e6,
    default_schedule_ref: p.default_schedule_ref !== undefined ? p.default_schedule_ref : old.default_schedule_ref };
  if (!now.name) return fail('invalid_input');
  if (!Object.values(BRANCH_STATE).includes(now.state)) return fail('bad_state');
  const bad = (await refsOk(tx, now.region_ref, null)) ?? (await branchExtrasOk(tx, now)); if (bad) return bad;
  const fields = diff(old, now);
  if (Object.keys(fields).length === 0) return { ok: true, changed: false };
  await tx.query('update branch set name=$2, region_ref=$3, address=$4, notes=$5, state=$6, client_label=$7, contract_label=$8, lat_e6=$9, lng_e6=$10, default_schedule_ref=$11 where branch_id=$1',
    [id, now.name, now.region_ref, now.address, now.notes, now.state, now.client_label, now.contract_label, now.lat_e6, now.lng_e6, now.default_schedule_ref]);
  await audit(tx, by, PLACE.branch, id, { from: old.state, to: now.state, text: text(p.reason_text) ?? 'branch edited', fields }, request_id);
  return { ok: true, changed: true };
}

// ---- post and its geo-fence (E25). The fence is edited in place; every edit writes an audit row with old and new (0001 comment). ----
export interface PostIn { branch_ref: Uuid; name: string; description?: string | null; lat_e6: number; lng_e6: number; geo_radius_m?: number | null }
const isInt = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n);
function fenceOk(lat: unknown, lng: unknown, r: unknown): Fail | null {
  if (!isInt(lat) || lat < -90_000_000 || lat > 90_000_000) return fail('bad_lat');
  if (!isInt(lng) || lng < -180_000_000 || lng > 180_000_000) return fail('bad_lng');
  if (!isInt(r) || r <= 0) return fail('bad_radius');
  return null;
}
/** The setting in force now (org scope), as a whole number, or null. Used to pre-fill what the form leaves out. */
async function orgNumber(tx: Tx, key: string, at: Instant): Promise<number | null> {
  const r = await tx.query<{ value: unknown }>(`select value from setting where key = $1 and branch_ref is null and effective_from <= $2::timestamptz and (effective_to is null or effective_to > $2::timestamptz) order by effective_from desc limit 1`, [key, at]);
  const v = r.rows[0]?.value;
  return typeof v === 'number' && Number.isSafeInteger(v) ? v : null;
}
export async function createPost(tx: Tx, by: By, i: PostIn, request_id: Uuid | null): Promise<{ ok: true; post_id: Uuid } | Fail> {
  if (!text(i.name)) return fail('invalid_input');
  const b = (await tx.query<{ state: number }>('select state from branch where branch_id = $1', [i.branch_ref])).rows[0];
  if (!b) return fail('unknown_branch');
  if (b.state !== BRANCH_STATE.active) return fail('branch_not_active', 409);
  const radius = i.geo_radius_m ?? await orgNumber(tx, 'post_geo_radius_m', by.at);   // 0001: the form is pre-filled from this setting
  const bad = fenceOk(i.lat_e6, i.lng_e6, radius); if (bad) return bad.code === 'bad_radius' && i.geo_radius_m == null ? fail('radius_required') : bad;
  if ((await tx.query('select 1 from post where branch_ref = $1 and lower(name) = lower($2)', [i.branch_ref, i.name.trim()])).rows.length > 0) return fail('post_name_taken', 409);
  const post_id = randomUUID();
  await tx.query(`insert into post (post_id, branch_ref, name, description, lat_e6, lng_e6, geo_radius_m, created_at, created_by, state) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [post_id, i.branch_ref, i.name.trim(), text(i.description), i.lat_e6, i.lng_e6, radius, by.at, by.actor_id, POST_STATE.active]);
  await audit(tx, by, PLACE.post, post_id, { to: POST_STATE.active, text: 'post created', fields: { fence: { old: null, new: { lat_e6: i.lat_e6, lng_e6: i.lng_e6, geo_radius_m: radius } } } }, request_id);
  return { ok: true, post_id };
}
export async function updatePost(tx: Tx, by: By, id: Uuid, p: Partial<Omit<PostIn, 'branch_ref'>> & { state?: number; reason_text?: string }, request_id: Uuid | null): Promise<{ ok: true; changed: boolean } | Fail> {
  const old = (await tx.query('select branch_ref, name, description, lat_e6, lng_e6, geo_radius_m, state from post where post_id = $1 for update', [id])).rows[0];
  if (!old) return fail('not_found', 404);
  const now = { name: p.name !== undefined ? text(p.name) : old.name, description: p.description !== undefined ? text(p.description) : old.description,
    lat_e6: p.lat_e6 ?? old.lat_e6, lng_e6: p.lng_e6 ?? old.lng_e6, geo_radius_m: p.geo_radius_m ?? old.geo_radius_m, state: p.state ?? old.state };
  if (!now.name) return fail('invalid_input');
  if (!Object.values(POST_STATE).includes(now.state)) return fail('bad_state');
  const bad = fenceOk(now.lat_e6, now.lng_e6, now.geo_radius_m); if (bad) return bad;
  if (now.name.toLowerCase() !== String(old.name).toLowerCase() &&
      (await tx.query('select 1 from post where branch_ref = $1 and lower(name) = lower($2)', [old.branch_ref, now.name])).rows.length > 0) return fail('post_name_taken', 409);
  const fields = diff(old, now);
  if (Object.keys(fields).length === 0) return { ok: true, changed: false };
  await tx.query('update post set name=$2, description=$3, lat_e6=$4, lng_e6=$5, geo_radius_m=$6, state=$7 where post_id=$1',
    [id, now.name, now.description, now.lat_e6, now.lng_e6, now.geo_radius_m, now.state]);
  await audit(tx, by, PLACE.post, id, { from: old.state, to: now.state, text: text(p.reason_text) ?? 'post edited', fields }, request_id);
  return { ok: true, changed: true };
}

// ---- schedule (E26). Only state may change on a row (0001 guard): an edit is a new row that supersedes the old one (E5). ----
export interface ScheduleIn { name: string; days: number[]; start_time: string; end_time: string; late_threshold_min?: number | null; early_window_min?: number | null; late_window_min?: number | null }
function scheduleOk(i: ScheduleIn): Fail | null {
  if (!text(i.name)) return fail('invalid_input');
  if (!Array.isArray(i.days) || i.days.length < 1 || i.days.length > 7 || !i.days.every((d) => isInt(d) && d >= 1 && d <= 7) || new Set(i.days).size !== i.days.length) return fail('bad_days');
  if (!TIME.test(i.start_time) || !TIME.test(i.end_time)) return fail('bad_time');
  if (i.start_time === i.end_time) return fail('bad_time');
  for (const k of ['late_threshold_min', 'early_window_min', 'late_window_min'] as const) if (i[k] != null && (!isInt(i[k]) || (i[k] as number) < 0)) return fail('bad_' + k);
  return null;
}
async function insertSchedule(tx: Tx, by: By, org: Uuid, i: ScheduleIn, supersedes: Uuid | null): Promise<{ ok: true; schedule_id: Uuid } | Fail> {
  const late = i.late_threshold_min ?? await orgNumber(tx, 'schedule_late_threshold_min', by.at);   // 0001: the form is pre-filled from this setting
  if (late === null) return fail('late_threshold_required');
  const schedule_id = randomUUID();
  await tx.query(`insert into schedule (schedule_id, org_ref, name, days, start_time, end_time, crosses_midnight, late_threshold_min, early_window_min, late_window_min, supersedes_schedule_ref, created_at, created_by, state)
    values ($1,$2,$3,$4::smallint[],$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
    [schedule_id, org, i.name.trim(), [...i.days].sort(), i.start_time, i.end_time, i.end_time <= i.start_time, late, i.early_window_min ?? null, i.late_window_min ?? null, supersedes, by.at, by.actor_id, SCHEDULE_STATE.active]);
  return { ok: true, schedule_id };
}
export async function createSchedule(tx: Tx, by: By, i: ScheduleIn, request_id: Uuid | null): Promise<{ ok: true; schedule_id: Uuid } | Fail> {
  const bad = scheduleOk(i); if (bad) return bad;
  const org = await soleOrg(tx); if (!org) return fail('org_missing', 409);
  const r = await insertSchedule(tx, by, org, i, null);
  if (r.ok) await audit(tx, by, PLACE.schedule, r.schedule_id, { to: SCHEDULE_STATE.active, text: 'schedule created' }, request_id);
  return r;
}
/** Edit = new row. The old row moves to superseded (6203). Assignments and demand keep pointing at the old row until they are re-made on the new one. */
export async function supersedeSchedule(tx: Tx, by: By, id: Uuid, i: ScheduleIn, request_id: Uuid | null, reason_text: string | null = null): Promise<{ ok: true; schedule_id: Uuid; superseded_ref: Uuid } | Fail> {
  const why = reason_text?.trim() ? `: ${reason_text.trim()}` : '';
  const bad = scheduleOk(i); if (bad) return bad;
  const old = (await tx.query<{ org_ref: Uuid; state: number; name: string; days: number[]; start_time: string; end_time: string; late_threshold_min: number; early_window_min: number | null; late_window_min: number | null }>(
    `select org_ref, state, name, days, to_char(start_time, 'HH24:MI') as start_time, to_char(end_time, 'HH24:MI') as end_time, late_threshold_min, early_window_min, late_window_min from schedule where schedule_id = $1 for update`, [id])).rows[0];
  if (!old) return fail('not_found', 404);
  if (old.state !== SCHEDULE_STATE.active && old.state !== SCHEDULE_STATE.inactive) return fail('not_editable', 409);
  // an edit that changes nothing would only make a new row and move nobody: refuse it
  if (old.name === i.name.trim() && [...old.days].sort().join() === [...i.days].sort().join() && old.start_time === i.start_time.slice(0, 5) && old.end_time === i.end_time.slice(0, 5)
      && old.late_threshold_min === (i.late_threshold_min ?? old.late_threshold_min) && old.early_window_min === (i.early_window_min ?? null) && old.late_window_min === (i.late_window_min ?? null)) return fail('nothing_changed', 422);
  const r = await insertSchedule(tx, by, old.org_ref, i, id);
  if (!r.ok) return r;
  await tx.query('update schedule set state = $2 where schedule_id = $1', [id, SCHEDULE_STATE.superseded]);
  await audit(tx, by, PLACE.schedule, id, { from: old.state, to: SCHEDULE_STATE.superseded, text: `schedule replaced by ${r.schedule_id}${why}` }, request_id);
  await audit(tx, by, PLACE.schedule, r.schedule_id, { to: SCHEDULE_STATE.active, text: `schedule edited, replaces ${id}${why}` }, request_id);
  return { ok: true, schedule_id: r.schedule_id, superseded_ref: id };
}
export async function setScheduleState(tx: Tx, by: By, id: Uuid, to: number, reason_text: string | null, request_id: Uuid | null): Promise<{ ok: true; changed: boolean } | Fail> {
  if (![SCHEDULE_STATE.active, SCHEDULE_STATE.inactive, SCHEDULE_STATE.archived].includes(to as never)) return fail('bad_state');
  const old = (await tx.query<{ state: number }>('select state from schedule where schedule_id = $1 for update', [id])).rows[0];
  if (!old) return fail('not_found', 404);
  if (old.state === to) return { ok: true, changed: false };
  if (old.state === SCHEDULE_STATE.superseded || old.state === SCHEDULE_STATE.archived) return fail('not_editable', 409);
  await tx.query('update schedule set state = $2 where schedule_id = $1', [id, to]);
  await audit(tx, by, PLACE.schedule, id, { from: old.state, to, text: text(reason_text) ?? 'schedule state changed' }, request_id);
  return { ok: true, changed: true };
}

// ---- setting (E37). New effective-dated row; the old row is closed at the same instant and moves to superseded (rule 6, 0001 comment). ----
/** effective_from later than now: a proposed change (ADM-13 "Save as proposed"). The row in force keeps running until then; one change may wait per key and scope. */
export interface SettingIn { key: string; value: unknown; unit?: string | null; branch_ref?: Uuid | null; reason_text: string; effective_from?: Instant | null }
const jsonKind = (v: unknown): string => (Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v);
export async function putSetting(tx: Tx, by: By, i: SettingIn, request_id: Uuid | null): Promise<{ ok: true; setting_id: Uuid; superseded_ref: string | null; effective_from: Instant } | Fail> {
  if (typeof i.key !== 'string' || !/^[a-z][a-z0-9_]{2,60}$/.test(i.key)) return fail('bad_key');
  if (VENDOR_ONLY_KEYS.has(i.key)) return fail('vendor_only_key', 409);
  if (NOT_BUILT_KEYS.has(i.key)) return fail('rule_not_built', 409);   // nothing reads it until slice 3: a saved value would change nothing
  if (!READ_KEYS.has(i.key) && !RETENTION_KEY.test(i.key)) return fail('unknown_key');
  if (!text(i.reason_text)) return fail('reason_required');
  if (!['number', 'boolean', 'string', 'array'].includes(jsonKind(i.value))) return fail('bad_value');
  if (i.key === 'retention_location_trail_days') {
    if (typeof i.value !== 'number' || !Number.isInteger(i.value) || i.value < 1) return fail('bad_value');
    if (i.value > LOCATION_TRAIL_MAX_DAYS) return fail('retention_over_max');   // R12
  }
  const org = await soleOrg(tx); if (!org) return fail('org_missing', 409);
  const branch = i.branch_ref ?? null;
  if (branch && (await tx.query('select 1 from branch where branch_id = $1', [branch])).rows.length === 0) return fail('unknown_branch');
  const T = (await tx.query<{ t: string }>('select now()::text as t')).rows[0]!.t;   // the database clock, microseconds kept: the guard compares against now()
  await tx.query('select pg_advisory_xact_lock(hashtextextended($1::text, 0))', [`setting:${i.key}:${branch ?? 'org'}`]);
  const cur = (await tx.query<{ setting_id: Uuid; value: unknown; unit: string; too_soon: boolean; scheduled: boolean }>(
    `select setting_id, value, unit, effective_from >= now() as too_soon, effective_from > now() as scheduled from setting where org_ref = $1 and key = $2 and branch_ref is not distinct from $3::uuid and effective_to is null
      order by effective_from desc limit 1`, [org, i.key, branch])).rows[0];
  const anyRow = cur ?? (await tx.query<{ unit: string; value: unknown }>('select unit, value from setting where org_ref = $1 and key = $2 order by effective_from desc limit 1', [org, i.key])).rows[0];
  if (anyRow && jsonKind(anyRow.value) !== jsonKind(i.value)) return fail('value_type_changed');
  const unit = text(i.unit) ?? anyRow?.unit ?? null;
  if (!unit) return fail('unit_required');
  if (cur?.scheduled) return fail('change_already_scheduled', 409);
  let from = T;
  if (i.effective_from != null) {
    const t = Date.parse(i.effective_from);
    if (Number.isNaN(t)) return fail('bad_instant');
    if (t > Date.now() + 366 * 86_400_000) return fail('too_far');
    if ((await tx.query<{ later: boolean }>('select $1::timestamptz > now() as later', [i.effective_from])).rows[0]!.later) from = i.effective_from;
  }
  const proposed = from !== T;
  if (cur?.too_soon && !proposed) return fail('too_soon', 409);   // the old row must have lived some time (effective_to > effective_from)
  const setting_id = randomUUID();
  // A proposed change closes the row in force at the new row's start and leaves it in force (6302) until then; an immediate one also moves it to superseded.
  if (cur) await tx.query('update setting set effective_to = $2, state = $3 where setting_id = $1', [cur.setting_id, from, proposed ? SETTING_STATE.in_force : SETTING_STATE.superseded]);
  await tx.query(`insert into setting (setting_id, org_ref, scope_kind, branch_ref, key, value, unit, provenance, effective_from, supersedes_setting_ref, note, created_at, created_by, state)
    values ($1,$2,$3,$4,$5,$6::jsonb,$7,2,$8,$9,$10,$11,$12,$13)`,
    [setting_id, org, branch ? 2 : 1, branch, i.key, JSON.stringify(i.value), unit, from, cur?.setting_id ?? null, i.reason_text.trim(), T, by.actor_id, proposed ? SETTING_STATE.scheduled : SETTING_STATE.in_force]);
  if (cur && !proposed) await audit(tx, by, PLACE.setting, cur.setting_id, { from: SETTING_STATE.in_force, to: SETTING_STATE.superseded, text: `setting ${i.key} replaced by ${setting_id}` }, request_id);
  await audit(tx, by, PLACE.setting, setting_id, { to: proposed ? SETTING_STATE.scheduled : SETTING_STATE.in_force, text: i.reason_text.trim(), fields: { value: { old: cur?.value ?? null, new: i.value } } }, request_id);
  return { ok: true, setting_id, superseded_ref: cur?.setting_id ?? null, effective_from: from };
}

/**
 * ADM-13 / ADM-19: decide a proposed setting (E37 with a later effective_from). Approve is recorded in the audit trail; the row still starts at its date.
 * Reject withdraws it: the proposed row is closed at its own start (an empty range, so it was never in force) and the row it was going to replace is open
 * again (0009 section 7 lets a close that has not taken effect be undone). Readers pick by dates, so any read after the call sees the old value, and the key
 * can be changed again at once. Both rows get an audit entry. restored_ref is the row in force again (null when the key had no earlier row).
 */
export async function decideProposedSetting(tx: Tx, by: By, setting_id: Uuid, decision: 'approve' | 'reject', reason_text: string, request_id: Uuid | null):
  Promise<{ ok: true; decision: 'approve' | 'reject'; restored_ref: Uuid | null } | Fail> {
  if (!text(reason_text)) return fail('reason_required');
  const r = (await tx.query<{ key: string; supersedes_setting_ref: Uuid | null; proposed: boolean; effective_to: string | null; effective_from: string }>(
    `select key, supersedes_setting_ref, effective_from > now() as proposed, effective_to, effective_from from setting where setting_id = $1 for update`, [setting_id])).rows[0];
  if (!r) return fail('not_found', 404);
  if (!r.proposed || r.effective_to !== null) return fail('not_proposed', 409);
  if (decision === 'approve') {
    await audit(tx, by, PLACE.setting, setting_id, { from: SETTING_STATE.scheduled, to: SETTING_STATE.scheduled, text: `approved: ${reason_text.trim()}` }, request_id);
    return { ok: true, decision, restored_ref: null };
  }
  await tx.query('update setting set effective_to = effective_from, state = $2 where setting_id = $1', [setting_id, SETTING_STATE.superseded]);
  await audit(tx, by, PLACE.setting, setting_id, { from: SETTING_STATE.scheduled, to: SETTING_STATE.superseded, text: `rejected: ${reason_text.trim()}` }, request_id);
  let restored: Uuid | null = null;
  if (r.supersedes_setting_ref) {
    const back = await tx.query('update setting set effective_to = null, state = $3 where setting_id = $1 and effective_to = $2 returning setting_id', [r.supersedes_setting_ref, r.effective_from, SETTING_STATE.in_force]);
    if (back.rows.length === 1) {
      restored = r.supersedes_setting_ref;
      await audit(tx, by, PLACE.setting, restored, { from: SETTING_STATE.in_force, to: SETTING_STATE.in_force, text: `open again: proposed change ${setting_id} rejected` }, request_id);
    }
  }
  return { ok: true, decision, restored_ref: restored };
}
