// The settings reader the modules without one of their own are given (rule 6, rule 11 item 9): the row in force at `at`,
// picked by effective_from and effective_to, never by state. A branch row beats the org row. undefined = no row in force.
import type { Tx, Uuid, Instant } from '../modules/platform/audit';
import { ASSIGNMENT_STATE } from '../shared/state-codes';

/** shortcut: one org per database (the S1 pilot). Upgrade by passing the staff's org when a second org is created. */
export async function soleOrg(tx: Tx): Promise<Uuid | null> {
  const r = await tx.query<{ org_id: Uuid }>('select org_id from org order by org_id limit 2');
  return r.rows.length === 1 ? r.rows[0]!.org_id : null;
}

/** The org a staff member works for: the home branch's org, else the org of the branch of a live assignment, else the sole org. */
export async function orgOfStaff(tx: Tx, staff_ref: Uuid): Promise<Uuid | null> {
  const r = await tx.query<{ org_ref: Uuid }>(
    `select b.org_ref from staff s join branch b on b.branch_id = s.home_branch_ref where s.staff_id = $1
     union all
     (select b.org_ref from assignment a join post p on p.post_id = a.post_ref join branch b on b.branch_id = p.branch_ref
       where a.staff_ref = $1 and a.state = any($2::int[]) order by a.valid_from desc limit 1)
     limit 1`, [staff_ref, [ASSIGNMENT_STATE.proposed, ASSIGNMENT_STATE.confirmed]]);
  return r.rows[0]?.org_ref ?? soleOrg(tx);
}

export async function settingAt(tx: Tx, a: { key: string; at: Instant; org_ref?: Uuid | null; branch_ref?: Uuid | null }): Promise<unknown> {
  const org = a.org_ref ?? (a.branch_ref
    ? (await tx.query<{ org_ref: Uuid }>('select org_ref from branch where branch_id = $1', [a.branch_ref])).rows[0]?.org_ref ?? null
    : await soleOrg(tx));
  if (!org) return undefined;
  const r = await tx.query<{ value: unknown }>(
    `select value from setting
      where key = $1 and org_ref = $2 and (branch_ref is null or branch_ref = $3)
        and effective_from <= $4::timestamptz and (effective_to is null or effective_to > $4::timestamptz)
      order by (branch_ref is null), effective_from desc limit 1`, [a.key, org, a.branch_ref ?? null, a.at]);
  return r.rows[0]?.value;
}

/** A whole-number setting, or null while unset (C02 SyncSettings shape). */
export async function intSettingAt(tx: Tx, a: { key: string; at: Instant; org_ref?: Uuid | null; branch_ref?: Uuid | null }): Promise<number | null> {
  const v = await settingAt(tx, a);
  return typeof v === 'number' && Number.isSafeInteger(v) ? v : null;
}

/** The settings the trail reads for one person (R10): all keys are whole numbers; null = no row in force. geo_tolerance_m is 0 while unset. */
export async function trailSettings(tx: Tx, staff_ref: Uuid, at: Instant) {
  const org_ref = await orgOfStaff(tx, staff_ref);
  const n = (key: string) => intSettingAt(tx, { key, at, org_ref });
  return { retention_days: await n('retention_location_trail_days'), tolerance_ms: await n('clock_skew_tolerance_ms'), geo_tolerance_m: (await n('geo_tolerance_m')) ?? 0,
    out_points: await n('location_out_of_post_points'), stale_after_min: await n('location_stale_after_min') };
}
