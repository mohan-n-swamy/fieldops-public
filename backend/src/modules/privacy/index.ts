// Privacy module (ADM-19): data requests, legal holds, retention runs and actions. DB role fo_identity writes data_request, legal_hold, retention_run, retention_action
// (0009). A purge of another owner's table goes through that owner's port (faces: onboarding, files: history); this file writes none of them.
// Four categories can be purged: face template, selfie, location trail (location_point, 0010) and KYC identifiers (kyc_identifier, 0010). The attendance record is kept
// for payroll and audit, so a request names it as kept (never as erased). The coordinates of a punch are part of that record, not of the trail. Nothing erasable is ever
// copied into an append-only table (audit_entry, event_log, api_idempotency, exception_item), which is what makes the erase true.
import { createHash } from 'node:crypto';
import { appendAudit, appendEventLog, type ActorRole, type BlobStore, type Instant, type Tx, type Uuid } from '../platform';
import {
  AUDIT_REASON, CONSENT_DECISION, CONSENT_PURPOSE, DATA_CATEGORY, DATA_REQUEST_KIND, DATA_REQUEST_STATE as DR, LEGAL_HOLD_STATE as LH, RETENTION_ACTION_STATE as RA,
  RETENTION_RUN_MODE, RETENTION_RUN_STATE as RR, placeOf,
} from '../../shared/state-codes';
import { captureConsent } from '../identity';

export type Fail = { ok: false; code: string; status: 404 | 409 | 422 };
const fail = (code: string, status: Fail['status'] = 422): Fail => ({ ok: false, code, status });
export interface By { actor_id: Uuid; actor_role: ActorRole; via: string; at: Instant }
export interface PurgePorts {
  /** onboarding purgeFaceTemplates, run as fo_onboarding. */
  faces(tx: Tx, staff_ref: Uuid, reason: string, by: By): Promise<{ templates: number; selfie_media_refs: Uuid[] }>;
  /** platform purgeMedia, run as fo_history. */
  media(tx: Tx, media_id: Uuid): Promise<'purged' | 'already' | 'held' | 'not_found' | 'store_cannot_delete'>;
  /** attendance trail (location_point), run as fo_attendance: delete a person's points, all (cutoff null) or those before the cutoff. */
  trail: { purge(tx: Tx, staff_ref: Uuid, cutoff: Instant | null): Promise<number>; due(tx: Tx, staff_ref: Uuid, cutoff: Instant | null): Promise<number>; staff(tx: Tx, cutoff: Instant, limit: number): Promise<Uuid[]> };
  /** onboarding purgeIdentifiers, run as fo_onboarding: null the typed PAN and bank values. */
  identifiers(tx: Tx, staff_ref: Uuid, reason: string, by: By): Promise<{ rows: number }>;
}
export interface Deps { newId(): Uuid; blobs: BlobStore; ports: PurgePorts }

/** Category keys of the retention settings: retention_<key>_days. */
export const RETENTION_SETTING: Record<number, string> = {
  [DATA_CATEGORY.face_template]: 'retention_face_template_days', [DATA_CATEGORY.selfie]: 'retention_selfie_days', [DATA_CATEGORY.location_trail]: 'retention_location_trail_days',
  [DATA_CATEGORY.kyc_identifiers]: 'retention_kyc_identifier_days', [DATA_CATEGORY.attendance_record]: 'retention_attendance_days',
};
const PURGEABLE: readonly number[] = [DATA_CATEGORY.face_template, DATA_CATEGORY.selfie, DATA_CATEGORY.location_trail, DATA_CATEGORY.kyc_identifiers];
/** Why a category cannot be erased. Only the attendance record is kept now (R10, R11 made the trail and the KYC numbers erasable). */
const KEPT_WHY: Record<number, string> = {
  [DATA_CATEGORY.attendance_record]: 'the attendance record is needed for payroll and audit',
};
/** The consent purposes a withdrawal of each category ends. */
const PURPOSE_OF: Record<number, number | null> = {
  [DATA_CATEGORY.face_template]: CONSENT_PURPOSE.face_match, [DATA_CATEGORY.selfie]: CONSENT_PURPOSE.face_match,
  [DATA_CATEGORY.location_trail]: CONSENT_PURPOSE.location_trail, [DATA_CATEGORY.kyc_identifiers]: CONSENT_PURPOSE.identity_check, [DATA_CATEGORY.attendance_record]: null,
};

// every privacy write also nudges the live feed (ADM-19 refreshes without a resync); the event holds ids and the kind, never a figure or a person's data
const aud = async (tx: Tx, by: By, entity_type: number, entity_id: Uuid, from: number | null, to: number | null, text: string, request_id: Uuid | null, fields?: Record<string, { old: unknown; new: unknown }>) => {
  await appendEventLog(tx, { kind: 'privacy.changed', entity_type, entity_id, actor_id: by.actor_id, payload: { to_state: to }, at: by.at });
  return appendAudit(tx, { entity_type, entity_id, actor_id: by.actor_id, actor_role: by.actor_role, via: by.via, at: by.at, reason_code: AUDIT_REASON.other, reason_text: text,
    from_state: from, to_state: to, changed_fields: fields ?? null, request_id });
};
const lock = (tx: Tx, key: string) => tx.query('select pg_advisory_xact_lock(hashtextextended($1::text, 0))', [key]);
const validCats = (c: unknown): c is number[] => Array.isArray(c) && c.length >= 1 && new Set(c).size === c.length && c.every((x) => Object.values(DATA_CATEGORY).includes(x as never));

// ---- legal holds ----
/** An active hold on the category that names this staff member or the whole category, not past its date. */
export async function activeHold(tx: Tx, category: number, staff_ref: Uuid | null, today: string): Promise<Uuid | null> {
  const r = await tx.query<{ hold_id: Uuid }>(
    `select hold_id from legal_hold where state = $1 and category = $2 and (staff_ref is null or staff_ref = $3) and (hold_until is null or hold_until >= $4::date) limit 1`, [LH.active, category, staff_ref, today]);
  return r.rows[0]?.hold_id ?? null;
}
export async function placeHold(tx: Tx, d: Deps, by: By, i: { category: number; staff_ref: Uuid | null; reason_text: string; hold_until: string | null }, request_id: Uuid | null): Promise<{ ok: true; hold_id: Uuid } | Fail> {
  if (!Object.values(DATA_CATEGORY).includes(i.category as never)) return fail('bad_category');
  if (!i.reason_text?.trim()) return fail('reason_required');
  if (i.hold_until !== null && !/^\d{4}-\d{2}-\d{2}$/.test(i.hold_until)) return fail('bad_date');
  if (i.staff_ref && (await tx.query('select 1 from staff where staff_id = $1', [i.staff_ref])).rows.length === 0) return fail('unknown_staff');
  const hold_id = d.newId();
  await tx.query(`insert into legal_hold (hold_id, category, staff_ref, reason_text, hold_until, placed_by, placed_at, created_at, created_by, state) values ($1,$2,$3,$4,$5::date,$6,$7,$7,$6,$8)`,
    [hold_id, i.category, i.staff_ref, i.reason_text.trim(), i.hold_until, by.actor_id, by.at, LH.active]);
  await aud(tx, by, placeOf(LH.active), hold_id, null, LH.active, i.reason_text.trim(), request_id, { category: { old: null, new: i.category }, staff_ref: { old: null, new: i.staff_ref } });
  return { ok: true, hold_id };
}
export async function liftHold(tx: Tx, by: By, hold_id: Uuid, reason_text: string, request_id: Uuid | null): Promise<{ ok: true } | Fail> {
  if (!reason_text?.trim()) return fail('reason_required');
  const r = await tx.query(`update legal_hold set state = $2, lifted_by = $3, lifted_at = $4, lift_reason = $5 where hold_id = $1 and state = $6 returning hold_id`, [hold_id, LH.lifted, by.actor_id, by.at, reason_text.trim(), LH.active]);
  if (r.rows.length === 0) return fail((await tx.query('select 1 from legal_hold where hold_id = $1', [hold_id])).rows.length ? 'not_active' : 'not_found', (await tx.query('select 1 from legal_hold where hold_id = $1', [hold_id])).rows.length ? 409 : 404);
  await aud(tx, by, placeOf(LH.active), hold_id, LH.active, LH.lifted, reason_text.trim(), request_id);
  return { ok: true };
}

// ---- data requests ----
export async function logRequest(tx: Tx, d: Deps, by: By, i: { staff_ref: Uuid; kind: number; categories: number[]; received_at?: Instant | null }, request_id: Uuid | null): Promise<{ ok: true; request_id: Uuid; request_no: number } | Fail> {
  if (!Object.values(DATA_REQUEST_KIND).includes(i.kind as never)) return fail('bad_kind');
  if (!validCats(i.categories)) return fail('bad_categories');
  if ((await tx.query('select 1 from staff where staff_id = $1', [i.staff_ref])).rows.length === 0) return fail('unknown_staff');
  await lock(tx, 'data_request:no');
  const no = ((await tx.query<{ n: number }>('select coalesce(max(request_no), 0)::int + 1 as n from data_request')).rows[0]!).n;
  const id = d.newId();
  await tx.query(`insert into data_request (request_id, request_no, staff_ref, kind, categories, received_at, logged_by, created_at, created_by, state) values ($1,$2,$3,$4,$5::smallint[],$6,$7,$8,$7,$9)`,
    [id, no, i.staff_ref, i.kind, i.categories, i.received_at ?? by.at, by.actor_id, by.at, DR.logged]);
  await aud(tx, by, placeOf(DR.logged), id, null, DR.logged, `data request ${no} logged`, request_id, { kind: { old: null, new: i.kind }, categories: { old: null, new: i.categories } });
  return { ok: true, request_id: id, request_no: no };
}

export interface ActIn { request_id: Uuid; categories?: number[]; outcome_note?: string | null; today: string }
export interface ActOut { state: number; done: number[]; held: number[]; kept: Array<{ category: number; why: string }>; failed: number[]; output_media_ref: Uuid | null }
/**
 * Act on a logged request. withdraw: records the consent withdrawal for each category's purpose. erase: purges the selfie and face-template categories for that
 * staff member (a legal hold blocks a category; the others are named as kept). copy: writes a JSON export of the staff member's own records to the file store.
 * done when every asked category was handled, done_in_part otherwise; the outcome note says which. A purge refused by the store leaves the request in progress.
 */
export async function actOnRequest(tx: Tx, d: Deps, by: By, a: ActIn, request_id: Uuid | null): Promise<({ ok: true } & ActOut) | Fail> {
  await lock(tx, `data_request:${a.request_id}`);
  const q = (await tx.query<{ staff_ref: Uuid; kind: number; categories: number[]; state: number; request_no: number }>('select staff_ref, kind, categories, state, request_no from data_request where request_id = $1 for update', [a.request_id])).rows[0];
  if (!q) return fail('not_found', 404);
  if (q.state === DR.done || q.state === DR.done_in_part) return fail('already_closed', 409);
  const cats = a.categories?.length ? a.categories : q.categories;
  if (!validCats(cats) || !cats.every((c) => q.categories.includes(c))) return fail('bad_categories');
  const out: ActOut = { state: DR.done, done: [], held: [], kept: [], failed: [], output_media_ref: null };
  const notes: string[] = [];
  if (q.kind === DATA_REQUEST_KIND.withdraw) {
    const purposes = [...new Set(cats.map((c) => PURPOSE_OF[c]).filter((p): p is number => p !== null))];
    for (const p of purposes) {
      const r = await captureConsent(tx, by, { staff_ref: q.staff_ref, purpose: p, notice_ref: null, decision: CONSENT_DECISION.withdrawn,
        assisted_by: by.actor_id, reason_text: `data request ${q.request_no}`, evidence_media_ref: null, request_id: d.newId() });
      if (r.ok) { out.done.push(...cats.filter((c) => PURPOSE_OF[c] === p)); notes.push(`consent withdrawn for purpose ${p}`); }
      else { out.kept.push(...cats.filter((c) => PURPOSE_OF[c] === p).map((category) => ({ category, why: `no consent to withdraw (${r.code})` }))); }
    }
    for (const c of cats.filter((x) => PURPOSE_OF[x] === null)) out.kept.push({ category: c, why: KEPT_WHY[c]! });
  } else if (q.kind === DATA_REQUEST_KIND.erase) {
    for (const c of cats) {
      if (!PURGEABLE.includes(c)) { out.kept.push({ category: c, why: KEPT_WHY[c]! }); continue; }
      if (await activeHold(tx, c, q.staff_ref, a.today)) { out.held.push(c); continue; }
      const r = await purgeCategory(tx, d, by, c, q.staff_ref, null, `data request ${q.request_no}`);
      const n = r.purged;
      const action = d.newId();
      await tx.query(`insert into retention_action (retention_action_id, data_request_ref, staff_ref, category, due_count, held_count, purged_count, run_at, run_by, outcome, created_at, created_by, state)
        values ($1,$2,$3,$4,$5,0,$6,$7,$8,$9,$7,$8,$10)`, [action, a.request_id, q.staff_ref, c, r.due, n, by.at, by.actor_id, r.failed ? 'the file store could not delete every file' : null, r.failed ? RA.failed : RA.executed]);
      await aud(tx, by, placeOf(RA.executed), action, null, r.failed ? RA.failed : RA.executed, `erase for data request ${q.request_no}`, request_id, { category: { old: null, new: c }, purged_count: { old: null, new: n } });
      (r.failed ? out.failed : out.done).push(c);
      notes.push(`category ${c}: ${n} of ${r.due} purged`);
    }
  } else {
    const data = await exportOf(tx, q.staff_ref, cats);
    const bytes = Buffer.from(JSON.stringify(data, null, 1), 'utf8');
    const file = d.newId();
    const ref = await d.blobs.put(file, bytes);
    await tx.query('update data_request set output_media_ref = $2, output_storage_ref = $3 where request_id = $1', [a.request_id, file, ref]);
    out.output_media_ref = file; out.done.push(...cats);
    notes.push(`copy written, sha256 ${createHash('sha256').update(bytes).digest('hex').slice(0, 16)}`);
  }
  if (out.failed.length) { out.state = DR.in_progress; }
  else out.state = out.held.length || out.kept.length ? DR.done_in_part : DR.done;
  const note = (a.outcome_note?.trim() ? a.outcome_note.trim() + '. ' : '') + [...notes, ...out.held.map((c) => `category ${c} held (legal hold)`), ...out.kept.map((k) => `category ${k.category} kept: ${k.why}`), ...out.failed.map((c) => `category ${c} not finished`)].join('; ');
  if (out.state === DR.in_progress) {
    await tx.query('update data_request set state = $2 where request_id = $1', [a.request_id, DR.in_progress]);
    await aud(tx, by, placeOf(DR.logged), a.request_id, q.state, DR.in_progress, note, request_id);
  } else {
    await tx.query('update data_request set state = $2, outcome_note = $3, closed_at = $4, closed_by = $5 where request_id = $1', [a.request_id, out.state, note || 'done', by.at, by.actor_id]);
    await aud(tx, by, placeOf(DR.logged), a.request_id, q.state, out.state, note || 'done', request_id);
  }
  return { ok: true, ...out };
}

// ---- purge of one category for one staff member (shared by erase and the retention run) ----
async function targets(tx: Tx, d: Deps, category: number, staff_ref: Uuid, cutoff: Instant | null): Promise<Uuid[]> {
  if (category === DATA_CATEGORY.selfie) {
    return (await tx.query<{ m: Uuid }>(
      `select distinct e.selfie_media_ref as m from attendance_event e join media_item i on i.media_id = e.selfie_media_ref
        where e.staff_ref = $1 and i.state in (5002, 5004) and ($2::timestamptz is null or e.effective_at < $2::timestamptz)`, [staff_ref, cutoff])).rows.map((x) => x.m);
  }
  return (await tx.query<{ f: Uuid }>(`select face_template_id as f from face_template where staff_ref = $1 and state <> 2605`, [staff_ref])).rows.map((x) => x.f);
}
/** How many records of the category the person holds (the cutoff limits selfies and trail points). */
async function dueCount(tx: Tx, d: Deps, category: number, staff_ref: Uuid, cutoff: Instant | null): Promise<number> {
  if (category === DATA_CATEGORY.location_trail) return d.ports.trail.due(tx, staff_ref, cutoff);
  if (category === DATA_CATEGORY.kyc_identifiers) return Number((await tx.query<{ n: string }>(`select count(*) as n from kyc_identifier where staff_ref = $1 and state = 7801`, [staff_ref])).rows[0]!.n);
  return (await targets(tx, d, category, staff_ref, cutoff)).length;
}
async function purgeCategory(tx: Tx, d: Deps, by: By, category: number, staff_ref: Uuid, cutoff: Instant | null, why: string): Promise<{ due: number; purged: number; failed: boolean }> {
  if (category === DATA_CATEGORY.location_trail) { const due = await d.ports.trail.due(tx, staff_ref, cutoff); return { due, purged: await d.ports.trail.purge(tx, staff_ref, cutoff), failed: false }; }
  if (category === DATA_CATEGORY.kyc_identifiers) { const due = await dueCount(tx, d, category, staff_ref, null); const r = await d.ports.identifiers(tx, staff_ref, why, by); return { due, purged: r.rows, failed: false }; }
  const ids = await targets(tx, d, category, staff_ref, cutoff);
  if (category === DATA_CATEGORY.selfie) {
    let purged = 0, failed = false;
    for (const m of ids) { const r = await d.ports.media(tx, m); if (r === 'purged') purged++; else if (r === 'store_cannot_delete') failed = true; }
    return { due: ids.length, purged, failed };
  }
  const r = await d.ports.faces(tx, staff_ref, why, by);
  let failed = false;
  for (const m of r.selfie_media_refs) if ((await d.ports.media(tx, m)) === 'store_cannot_delete') failed = true;   // the template is purged; its enrolment selfie file must go too
  return { due: ids.length, purged: r.templates, failed };
}

// ---- retention run ----
/** The retention period of a category in force at `at`: whole days, org scope. null = none set (the category is skipped, never defaulted). */
export async function periodDays(tx: Tx, category: number, at: Instant): Promise<number | null> {
  const r = await tx.query<{ v: unknown }>(`select value as v from setting where key = $1 and branch_ref is null and effective_from <= $2::timestamptz and (effective_to is null or effective_to > $2::timestamptz) limit 1`, [RETENTION_SETTING[category], at]);
  const v = r.rows[0]?.v;
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null;
}
async function dueStaff(tx: Tx, d: Deps, category: number, cutoff: Instant, days: number, today: string): Promise<Uuid[]> {
  if (category === DATA_CATEGORY.location_trail) return d.ports.trail.staff(tx, cutoff, 500);   // points older than the window
  if (category === DATA_CATEGORY.kyc_identifiers) {   // after exit: exit date + the period
    return (await tx.query<{ s: Uuid }>(`select distinct i.staff_ref as s from kyc_identifier i join staff st on st.staff_id = i.staff_ref where i.state = 7801 and st.state = 1107 and st.exit_date + $1::int <= $2::date order by 1`, [days, today])).rows.map((x) => x.s);
  }
  if (category === DATA_CATEGORY.selfie) {
    return (await tx.query<{ s: Uuid }>(`select distinct e.staff_ref as s from attendance_event e join media_item i on i.media_id = e.selfie_media_ref where i.state in (5002, 5004) and e.effective_at < $1::timestamptz order by 1`, [cutoff])).rows.map((x) => x.s);
  }
  // face template: after exit (exit date + period) or after the face-match consent was withdrawn (+ period)
  return (await tx.query<{ s: Uuid }>(
    `select distinct f.staff_ref as s from face_template f join staff st on st.staff_id = f.staff_ref
      where f.state <> 2605 and ((st.state = 1107 and st.exit_date + $2::int <= $3::date)
        or exists (select 1 from consent_record c where c.staff_ref = f.staff_ref and c.purpose = 2 and c.state = 2304 and c.decided_at < $1::timestamptz)) order by 1`, [cutoff, days, today])).rows.map((x) => x.s);
}
export interface RunOut { run_id: Uuid; mode: number; state: number; actions: Array<{ retention_action_id: Uuid; category: number; period_days: number; due_count: number; held_count: number; purged_count: number; state: number }>;
  skipped: Array<{ category: number; why: string }> }
/** mode 1 counts what is due and writes scheduled actions; mode 2 purges it. Per category: a period must be in force; a hold keeps its records out; at most 500 staff members per category per run. */
export async function runRetention(tx: Tx, d: Deps, by: By, mode: number, today: string, request_id: Uuid | null): Promise<{ ok: true } & RunOut | Fail> {
  if (mode !== RETENTION_RUN_MODE.plan && mode !== RETENTION_RUN_MODE.execute) return fail('bad_mode');
  await lock(tx, 'retention_run');
  const run_id = d.newId();
  await tx.query(`insert into retention_run (run_id, mode, started_at, run_by, created_at, created_by, state) values ($1,$2,$3,$4,$3,$4,$5)`, [run_id, mode, by.at, by.actor_id, RR.planned]);
  const out: RunOut = { run_id, mode, state: RR.planned, actions: [], skipped: [] };
  let anyFailed = false;
  for (const category of Object.values(DATA_CATEGORY)) {
    if (!PURGEABLE.includes(category)) { out.skipped.push({ category, why: KEPT_WHY[category]! }); continue; }
    const days = await periodDays(tx, category, by.at);
    if (days === null) { out.skipped.push({ category, why: 'no retention period in force' }); continue; }
    const cutoff = new Date(Date.parse(by.at) - days * 86_400_000).toISOString();
    const staff = (await dueStaff(tx, d, category, cutoff, days, today)).slice(0, 500);
    let due = 0, held = 0, purged = 0, failed = false;
    for (const s of staff) {
      const byTime = category === DATA_CATEGORY.selfie || category === DATA_CATEGORY.location_trail;
      const n = await dueCount(tx, d, category, s, byTime ? cutoff : null);
      due += n;
      if (await activeHold(tx, category, s, today)) { held += n; continue; }
      if (mode === RETENTION_RUN_MODE.execute) { const r = await purgeCategory(tx, d, by, category, s, byTime ? cutoff : null, `retention period of ${days} days`); purged += r.purged; failed ||= r.failed; }
    }
    const state = mode === RETENTION_RUN_MODE.plan ? RA.scheduled : failed ? RA.failed : held > 0 && purged === 0 && due > 0 ? RA.held : RA.executed;
    const id = d.newId();
    await tx.query(`insert into retention_action (retention_action_id, run_ref, category, period_days, cutoff_at, due_count, held_count, purged_count, run_at, run_by, created_at, created_by, state)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9::timestamptz,$10,$12::timestamptz,$10,$11)`, [id, run_id, category, days, cutoff, due, held, purged, mode === RETENTION_RUN_MODE.execute ? by.at : null, by.actor_id, state, by.at]);
    await aud(tx, by, placeOf(RA.executed), id, null, state, `retention run: category ${category}, ${days} days, ${due} due, ${held} held, ${purged} purged`, request_id);
    out.actions.push({ retention_action_id: id, category, period_days: days, due_count: due, held_count: held, purged_count: purged, state });
    anyFailed ||= failed;
  }
  out.state = mode === RETENTION_RUN_MODE.plan ? RR.planned : anyFailed ? RR.failed : RR.executed;
  await tx.query('update retention_run set state = $2, finished_at = $3 where run_id = $1', [run_id, out.state, by.at]);
  await aud(tx, by, placeOf(RR.planned), run_id, RR.planned, out.state, `retention run ${mode === 1 ? 'planned' : 'executed'}`, request_id);
  return { ok: true, ...out };
}

// ---- copy of a staff member's data (kind copy): their own rows only, no hash, no secret ----
async function exportOf(tx: Tx, staff_ref: Uuid, cats: number[]): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = { staff_ref, generated_for_categories: cats };
  out.staff = (await tx.query('select employee_code, legal_name, display_name, phone, email, state, join_date::text, exit_date::text, preferred_language from staff where staff_id = $1', [staff_ref])).rows[0];
  out.consents = (await tx.query('select purpose, decision, state, language, decided_at from consent_record where staff_ref = $1 order by purpose, seq', [staff_ref])).rows;
  if (cats.includes(DATA_CATEGORY.attendance_record)) {
    out.attendance = (await tx.query(`select event_id, direction, effective_at, post_ref, state, lat_e6, lng_e6, accuracy_m from attendance_event where staff_ref = $1 order by effective_at`, [staff_ref])).rows;
  }
  if (cats.includes(DATA_CATEGORY.location_trail)) out.location_trail = (await tx.query('select effective_at, lat_e6, lng_e6, accuracy_m, mock_location, source from location_point where staff_ref = $1 order by effective_at', [staff_ref])).rows;
  if (cats.includes(DATA_CATEGORY.face_template)) out.face_templates = (await tx.query('select face_template_id, enrolled_at, state from face_template where staff_ref = $1', [staff_ref])).rows;
  if (cats.includes(DATA_CATEGORY.selfie)) out.selfies = (await tx.query(`select distinct e.selfie_media_ref as media_id, i.state from attendance_event e join media_item i on i.media_id = e.selfie_media_ref where e.staff_ref = $1`, [staff_ref])).rows;
  if (cats.includes(DATA_CATEGORY.kyc_identifiers)) {
    out.kyc = (await tx.query('select k.source, k.state, k.masked, k.checked_at from kyc_check k join onboarding_case c on c.case_id = k.case_ref where c.staff_ref = $1', [staff_ref])).rows;
    out.kyc_identifiers = (await tx.query('select pan_number, pan_name, bank_account_number, ifsc, bank_holder_name, state from kyc_identifier where staff_ref = $1', [staff_ref])).rows;
  }
  return out;
}
