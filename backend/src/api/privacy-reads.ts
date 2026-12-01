// ADM-19 reads (SELECT only, run as fo_reader). The writes are modules/privacy.
import { DATA_CATEGORY, DATA_REQUEST_STATE as DR, LEGAL_HOLD_STATE as LH } from '../shared/state-codes';
import { RETENTION_SETTING } from '../modules/privacy';
import type {
  DataRequestDetail, DataRequestRow, LegalHoldRow, Page, PrivacyOverview, RetentionActionRow, RetentionRow, RetentionRunRow, Uuid,
} from '../shared/wire';
import { ApiError } from './http';
import { pageArgs, paged } from './page';
import type { Tx } from './ports';

const ACTION_COLS = `retention_action_id, run_ref, data_request_ref, category, period_days, cutoff_at, due_count, held_count, purged_count, run_at, outcome, state`;
const KEPT: Record<number, string> = {   // R10, R11: the location trail and the typed KYC numbers can now be erased; only the attendance record is kept
  [DATA_CATEGORY.attendance_record]: 'the attendance record is needed for payroll and audit',
};

export async function privacyOverview(tx: Tx): Promise<PrivacyOverview> {
  const r = (await tx.query(`select
      (select count(*)::int from staff where state = 1104) as active_staff,
      (select count(*)::int from data_request where state in (${DR.logged}, ${DR.in_progress})) as open_requests,
      (select count(*)::int from data_request) as requests_total,
      (select count(*)::int from consent_notice where state = 4501) as draft_notices,
      (select count(*)::int from staff s where s.state = 1104 and not exists (
         select 1 from consent_notice n where n.state = 4502 and not exists (
           select 1 from consent_record c where c.staff_ref = s.staff_id and c.notice_ref = n.notice_id and c.state = 2302))) as on_every_live_notice,
      (select count(*)::int from staff s where s.state = 1104 and exists (
         select 1 from consent_record c join consent_notice n on n.notice_id = c.notice_ref
          where c.staff_ref = s.staff_id and c.state = 2302 and n.state = 4503
            and not exists (select 1 from consent_record c2 where c2.staff_ref = s.staff_id and c2.purpose = c.purpose and c2.state = 2302 and c2.seq > c.seq))) as asked_again,
      (select count(*)::int from legal_hold where state = ${LH.active}) as holds`)).rows[0];
  const held = await holdRecords(tx, null);
  return { active_staff: r.active_staff, open_requests: r.open_requests, requests_total: r.requests_total, on_every_live_notice: r.on_every_live_notice, asked_again: r.asked_again,
    on_hold_records: held, draft_notices: r.draft_notices };
}

/** Records a hold names: the selfies of the staff member (or of everyone, for a whole-category hold) and their face templates. Other categories are not countable in slice 1. */
async function holdRecords(tx: Tx, hold_id: Uuid | null): Promise<number> {
  const rows = (await tx.query<{ category: number; staff_ref: Uuid | null }>(`select category, staff_ref from legal_hold where state = ${LH.active} and ($1::uuid is null or hold_id = $1)`, [hold_id])).rows;
  let n = 0;
  for (const h of rows) n += await records(tx, h.category, h.staff_ref);
  return n;
}
async function records(tx: Tx, category: number, staff_ref: Uuid | null): Promise<number> {
  if (category === DATA_CATEGORY.selfie)
    return (await tx.query<{ n: number }>(`select count(distinct e.selfie_media_ref)::int as n from attendance_event e join media_item i on i.media_id = e.selfie_media_ref where i.state in (5002, 5003, 5004) and ($1::uuid is null or e.staff_ref = $1)`, [staff_ref])).rows[0]!.n;
  if (category === DATA_CATEGORY.face_template)
    return (await tx.query<{ n: number }>(`select count(*)::int as n from face_template where state <> 2605 and ($1::uuid is null or staff_ref = $1)`, [staff_ref])).rows[0]!.n;
  if (category === DATA_CATEGORY.location_trail)
    return (await tx.query<{ n: number }>(`select count(*)::int as n from location_point where ($1::uuid is null or staff_ref = $1)`, [staff_ref])).rows[0]!.n;
  if (category === DATA_CATEGORY.kyc_identifiers)
    return (await tx.query<{ n: number }>(`select count(*)::int as n from kyc_identifier where state = 7801 and ($1::uuid is null or staff_ref = $1)`, [staff_ref])).rows[0]!.n;
  return 0;
}

export async function retentionRows(tx: Tx, now: string, today: string): Promise<RetentionRow[]> {
  const keys = Object.values(RETENTION_SETTING);
  const s = (await tx.query<{ setting_id: Uuid; key: string; value: unknown; effective_from: string; proposed: boolean }>(
    `select setting_id, key, value, effective_from, effective_from > $2::timestamptz as proposed from setting where key = any($1::text[]) and branch_ref is null and (effective_to is null or (effective_to > $2::timestamptz and effective_to > effective_from))
      order by key, effective_from desc`, [keys, now])).rows;
  const out: RetentionRow[] = [];
  for (const category of Object.values(DATA_CATEGORY)) {
    const key = RETENTION_SETTING[category]!;
    const mine = s.filter((x) => x.key === key);
    const row = mine.find((x) => x.proposed) ?? mine[0];
    const inForce = mine.find((x) => !x.proposed);
    const purgeable = category !== DATA_CATEGORY.attendance_record;
    const last = (await tx.query<{ run_at: string | null; state: number }>(`select run_at, state from retention_action where category = $1 and run_ref is not null order by created_at desc limit 1`, [category])).rows[0];
    const holds = (await tx.query<{ staff_ref: Uuid | null }>(`select staff_ref from legal_hold where state = ${LH.active} and category = $1 and (hold_until is null or hold_until >= $2::date)`, [category, today])).rows;
    let hold_count = 0;
    for (const h of holds) hold_count += await records(tx, category, h.staff_ref);
    const days = typeof (inForce ?? row)?.value === 'number' ? ((inForce ?? row)!.value as number) : null;
    out.push({ category, setting_key: key, period_days: typeof row?.value === 'number' ? (row.value as number) : null,
      period_state: !row ? 'none' : row.proposed ? 'proposed' : 'in_force', setting_id: row?.setting_id ?? null, effective_from: row?.effective_from ? new Date(row.effective_from).toISOString() : null,
      purgeable, why_kept: purgeable ? null : KEPT[category] ?? null, due_count: purgeable && days !== null && inForce ? await dueCount(tx, category, days, now) : null,
      hold_count, last_run_at: last?.run_at ? new Date(last.run_at).toISOString() : null, last_run_state: last?.state ?? null });
  }
  return out;
}
async function dueCount(tx: Tx, category: number, days: number, now: string): Promise<number> {
  const cutoff = new Date(Date.parse(now) - days * 86_400_000).toISOString();
  if (category === DATA_CATEGORY.selfie)
    return (await tx.query<{ n: number }>(`select count(distinct e.selfie_media_ref)::int as n from attendance_event e join media_item i on i.media_id = e.selfie_media_ref where i.state in (5002, 5004) and e.effective_at < $1::timestamptz`, [cutoff])).rows[0]!.n;
  if (category === DATA_CATEGORY.location_trail)
    return (await tx.query<{ n: number }>(`select count(*)::int as n from location_point where effective_at < $1::timestamptz`, [cutoff])).rows[0]!.n;
  if (category === DATA_CATEGORY.kyc_identifiers)
    return (await tx.query<{ n: number }>(`select count(*)::int as n from kyc_identifier i join staff st on st.staff_id = i.staff_ref where i.state = 7801 and st.state = 1107 and st.exit_date + $1::int <= $2::date`, [days, now.slice(0, 10)])).rows[0]!.n;
  return (await tx.query<{ n: number }>(`select count(*)::int as n from face_template f join staff st on st.staff_id = f.staff_ref where f.state <> 2605 and st.state = 1107 and st.exit_date + $1::int <= $2::date`, [days, now.slice(0, 10)])).rows[0]!.n;
}

export async function listRuns(tx: Tx, limit: number): Promise<RetentionRunRow[]> {
  const runs = (await tx.query(`select run_id, mode, started_at, finished_at, run_by, state from retention_run order by started_at desc, run_id limit $1`, [limit])).rows;
  const acts = runs.length ? (await tx.query(`select ${ACTION_COLS} from retention_action where run_ref = any($1::uuid[]) order by category`, [runs.map((r) => r.run_id)])).rows : [];
  return runs.map((r) => ({ ...r, actions: acts.filter((a) => a.run_ref === r.run_id) as RetentionActionRow[] }));
}

export async function listRequests(tx: Tx, q: URLSearchParams): Promise<Page<DataRequestRow>> {
  const tab = q.get('tab') ?? 'all', where: string[] = [], params: unknown[] = [];
  if (tab === 'open') where.push(`r.state in (${DR.logged}, ${DR.in_progress})`);
  else if (tab === 'done') where.push(`r.state in (${DR.done}, ${DR.done_in_part})`);
  else if (tab !== 'all') throw new ApiError(422, 'validation_failed', 'tab must be open, done or all', { field: 'tab' });
  const s = q.get('q')?.trim();
  if (s) { params.push(`%${s.replace(/[\\%_]/g, (c) => '\\' + c)}%`); where.push(`(st.display_name ilike $${params.length} or st.employee_code ilike $${params.length})`); }
  return paged<DataRequestRow>(tx, { select: `r.request_id, r.request_no, r.staff_ref, st.display_name as staff_name, st.employee_code, r.kind, r.categories, r.received_at, r.state, r.outcome_note, r.closed_at`,
    from: 'data_request r join staff st on st.staff_id = r.staff_ref', where, params, key: `lpad(r.request_no::text, 9, '0')`, keyType: 'text', id: 'r.request_id', desc: true }, pageArgs(q));
}
export async function requestDetail(tx: Tx, id: Uuid, today: string, sign?: (m: Uuid) => Promise<string | null>): Promise<DataRequestDetail | null> {
  const r = (await tx.query(`select r.request_id, r.request_no, r.staff_ref, st.display_name as staff_name, st.employee_code, r.kind, r.categories, r.received_at, r.state, r.outcome_note, r.closed_at, r.logged_by, r.output_media_ref
      from data_request r join staff st on st.staff_id = r.staff_ref where r.request_id = $1`, [id])).rows[0];
  if (!r) return null;
  const { output_media_ref, ...row } = r;
  const holds = [];
  for (const category of r.categories as number[]) {
    const h = (await tx.query<{ hold_id: Uuid }>(`select hold_id from legal_hold where state = ${LH.active} and category = $1 and (staff_ref is null or staff_ref = $2) and (hold_until is null or hold_until >= $3::date) limit 1`, [category, r.staff_ref, today])).rows[0];
    holds.push({ category, held: !!h, hold_id: h?.hold_id ?? null });
  }
  const actions = (await tx.query(`select ${ACTION_COLS} from retention_action where data_request_ref = $1 order by created_at`, [id])).rows as RetentionActionRow[];
  const consents = (await tx.query(`select purpose, state, decided_at from consent_record where staff_ref = $1 and state in (2302, 2303, 2304) order by purpose`, [r.staff_ref])).rows;
  const record_counts = [];
  for (const category of r.categories as number[]) record_counts.push({ category, records: category === DATA_CATEGORY.selfie || category === DATA_CATEGORY.face_template ? await records(tx, category, r.staff_ref) : null });
  return { ...row, actions, holds, consents, record_counts, file_url: output_media_ref && sign ? await sign(output_media_ref) : null } as DataRequestDetail;
}
export async function listHolds(tx: Tx, q: URLSearchParams): Promise<Page<LegalHoldRow>> {
  const state = q.get('state') === 'all' ? null : q.get('state') === 'lifted' ? LH.lifted : LH.active;
  const p = await paged<Omit<LegalHoldRow, 'record_count'>>(tx, { select: `h.hold_id, h.category, h.staff_ref, st.display_name as staff_name, h.reason_text, h.hold_until::text as hold_until, h.placed_by, h.placed_at, h.state, h.lifted_at, h.lift_reason`,
    from: 'legal_hold h left join staff st on st.staff_id = h.staff_ref', where: state === null ? [] : [`h.state = ${state}`], params: [], key: 'h.placed_at', keyType: 'timestamptz', id: 'h.hold_id', desc: true }, pageArgs(q));
  return { items: await Promise.all(p.items.map(async (h) => ({ ...h, record_count: await records(tx, h.category, h.staff_ref) }))), next_cursor: p.next_cursor };
}
