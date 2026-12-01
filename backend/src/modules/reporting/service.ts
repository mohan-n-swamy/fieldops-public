// Reporting service (C17), slice 1: the payroll present/absent export for a branch and period (report_kind 7, lld E23 shape).
// The caller owns the transaction and runs it as fo_reporting. The day ledger is read only through C07's index.ts.
import { createHash } from 'node:crypto';
import { appendAudit, appendEventLog } from '../platform';
import { branchPeriod, DayLedgerError } from '../dayledger';
import { AUDIT_REASON, REPORT_KIND, REPORT_RUN_STATE as RR, REPORT_SCOPE, REPORT_TRIGGER, placeOf } from '../../shared/state-codes';
import { reportingRepo as repo } from './repo';
import { checkExport, csvCell, payrollCsv } from './rules';
import { buildTable, NEEDS_SLICE_3, S1_KINDS } from './kinds';
import { systemActor } from '../platform';
import type { Deps, ExportArgs, ExportResult, Instant, LocalDate, PayrollLine, ReportRunView, Tx, Uuid, Who } from './types';

const KIND = REPORT_KIND.attendance_export;
const SCOPE = REPORT_SCOPE.branch;
const lock = (tx: Tx, key: string) => tx.query('select pg_advisory_xact_lock(hashtextextended($1::text, 0))', [key]);

async function audit(tx: Tx, who: Who, run_id: Uuid, from: number | null, to: number, text: string, request_id: Uuid | null): Promise<void> {
  await appendAudit(tx, { entity_type: placeOf(to), entity_id: run_id, actor_id: who.actor_id, actor_role: who.actor_role, via: who.via,
    reason_code: AUDIT_REASON.other, reason_text: text, from_state: from, to_state: to, request_id });
  // the report centre (REP-01) refreshes from the feed
  await appendEventLog(tx, { kind: from === null ? 'report_run.created' : 'report_run.moved', entity_type: placeOf(to), entity_id: run_id, actor_id: who.actor_id, request_id, payload: { to_state: to } });
}

/**
 * The payroll P/A export of one branch for [from, to]: one CSV line per staff member and day with the day mark, worked minutes and
 * a provisional flag (the branch day is not closed). Stored as one report_run row (3803 ready) with the file's id, storage ref,
 * SHA-256 and line count (data lines, the header not counted).
 * - Idempotent per period and branch: a live run (3801 to 3804) of the same period is returned as a replay; no second file is written.
 *   A new file for the same period needs `supersede` with a reason: the old run moves to 3806 and the new one names it.
 * - A period with an open day is refused (`open_days`, the dates in details) unless the caller passes `carry_open` with a reason;
 *   the open dates are then stored in filters.open_dates and their lines say provisional.
 * - Returns ok:false only before its first write. The file is put before the row: a rolled-back transaction leaves an unreferenced file.
 */
export async function exportPayroll(tx: Tx, d: Deps, a: ExportArgs): Promise<ExportResult> {
  const bad = checkExport(a);
  if (bad) return { ok: false, code: bad };
  if (a.carry_open && a.carry_open.reason_text.trim() === '') return { ok: false, code: 'carry_reason_required' };
  if (a.supersede && a.supersede.reason_text.trim() === '') return { ok: false, code: 'supersede_reason_required' };
  await lock(tx, `report:${KIND}:${a.branch_ref}:${a.from}:${a.to}`);
  const live = await repo.liveRun(tx, { kind: KIND, scope_kind: SCOPE, scope_ref: a.branch_ref, from: a.from, to: a.to });
  if (live && !a.supersede) return { ok: true, replay: true, run: live };

  let period;
  try { period = await branchPeriod(tx, d.ledger, { branch_ref: a.branch_ref, from: a.from, to: a.to }); } catch (e) {
    if (e instanceof DayLedgerError && e.code === 'branch_not_found') return { ok: false, code: 'branch_not_found' };
    throw e;
  }
  const open_dates: LocalDate[] = period.days.filter(x => !x.closed).map(x => x.work_date);
  if (open_dates.length && !a.carry_open) return { ok: false, code: 'open_days', details: { open_dates } };

  const codes = await repo.employeeCodes(tx, [...new Set(period.lines.map(l => l.staff_ref))]);
  const open = new Set(open_dates);
  const lines: PayrollLine[] = period.lines.map(l => ({ employee_code: codes.get(l.staff_ref)!, staff_ref: l.staff_ref, work_date: l.work_date,
    mark: l.mark, worked_minutes: l.worked_minutes, provisional: open.has(l.work_date) }));
  const bytes = Buffer.from(payrollCsv(lines), 'utf8');
  const file = d.newId();
  const storage_ref = await d.blobs.put(file, bytes);

  const at = d.now().toISOString();
  const text = `payroll export ${a.from} to ${a.to}`;
  if (live) {
    if (!(await repo.move(tx, live.run_id, live.state, RR.superseded))) throw new Error(`report_run ${live.run_id} changed while exporting`);
    await audit(tx, a.who, live.run_id, live.state, RR.superseded, `${text}: superseded: ${a.supersede!.reason_text}`, a.request_id ?? null);
  }
  const run_id = d.newId();
  await repo.insertReady(tx, { run_id, kind: KIND, scope_kind: SCOPE, scope_ref: a.branch_ref, from: a.from, to: a.to,
    filters: { format: a.format ?? 'csv', open_dates, carry_reason: a.carry_open?.reason_text ?? null, supersede_reason: a.supersede?.reason_text ?? null },
    by: a.who.actor_id, at, media: file, storage_ref, sha256: createHash('sha256').update(bytes).digest(), rows: lines.length,
    trigger: REPORT_TRIGGER.manual, supersedes: live?.run_id ?? null });
  await audit(tx, a.who, run_id, null, RR.ready, a.carry_open ? `${text}: carry open: ${a.carry_open.reason_text}` : text, a.request_id ?? null);
  return { ok: true, replay: false, run: (await repo.run(tx, run_id))! };
}

/** One export run, for E23 and the reports list. */
export const getReportRun = (tx: Tx, run_id: Uuid): Promise<ReportRunView | null> => repo.run(tx, run_id);

/**
 * What the day-close screen (ADM-16) and C02 sync step 7 read as period_exported: a ready or sent payroll export of the branch covers
 * the date, and the date was closed when it was exported. A provisional (carried open) date answers false, so a punch on it is not
 * turned into an adjustment (C02 lateDisposition: export wins over day close).
 */
export const periodExported = (tx: Tx, a: { branch_ref: Uuid; date: LocalDate }): Promise<boolean> =>
  repo.exportedOn(tx, { kind: KIND, scope_kind: SCOPE, branch_ref: a.branch_ref, date: a.date });

// ==== REP-01 (0009): the other report kinds, mark as sent, schedules ====
const KIND_FAIL_STATUS: Record<string, 404 | 409 | 422> = { needs_slice_3: 409, unknown_kind: 422 };
export interface RunArgs { kind: number; scope_kind: number; scope_ref: Uuid | null; from: LocalDate; to: LocalDate; rerun?: boolean; who: Who; request_id?: Uuid | null;
  trigger?: number; requested_by?: Uuid }
export type RunResult = { ok: true; replay: boolean; run: ReportRunView } | { ok: false; code: string; status: 404 | 409 | 422 };
/**
 * Run one report kind to a CSV file and one report_run row (3803 ready). Same rules as the payroll export: a live run of the same kind, scope and period is returned
 * as a replay; `rerun` supersedes it (3806) and writes a new file, so a file is never changed. Overtime, movement-order and visit kinds answer needs_slice_3.
 * The file is put before the row, as exportPayroll does.
 */
export async function runReport(tx: Tx, d: Deps, a: RunArgs): Promise<RunResult> {
  if (a.kind === REPORT_KIND.attendance_export) return { ok: false, code: 'use_payroll_export', status: 422 };
  if (NEEDS_SLICE_3.includes(a.kind)) return { ok: false, code: 'needs_slice_3', status: 409 };
  if (!S1_KINDS.includes(a.kind)) return { ok: false, code: 'unknown_kind', status: 422 };
  const bad = checkExport({ from: a.from, to: a.to });
  if (bad) return { ok: false, code: bad, status: 422 };
  if (a.scope_kind < 1 || a.scope_kind > 3 || (a.scope_kind === 1) !== (a.scope_ref === null)) return { ok: false, code: 'bad_scope', status: 422 };
  await lock(tx, `report:${a.kind}:${a.scope_kind}:${a.scope_ref}:${a.from}:${a.to}`);
  const live = await repo.liveRun(tx, { kind: a.kind, scope_kind: a.scope_kind, scope_ref: a.scope_ref, from: a.from, to: a.to });
  if (live && !a.rerun) return { ok: true, replay: true, run: live };
  let table;
  try { table = await buildTable(tx, d.ledger, d.trailSettings, a.kind, { scope_kind: a.scope_kind, scope_ref: a.scope_ref }, a.from, a.to); } catch (e) {
    if (e instanceof DayLedgerError && e.code === 'branch_not_found') return { ok: false, code: 'not_found', status: 404 };
    throw e;
  }
  if ('error' in table) return { ok: false, code: table.error, status: 422 };
  const csv = [table.header, ...table.rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
  const bytes = Buffer.from(csv, 'utf8');
  const file = d.newId();
  const storage_ref = await d.blobs.put(file, bytes);
  const at = d.now().toISOString();
  if (live) {
    if (!(await repo.move(tx, live.run_id, live.state, RR.superseded))) throw new Error(`report_run ${live.run_id} changed while running`);
    await audit(tx, a.who, live.run_id, live.state, RR.superseded, `report ${a.kind} re-run`, a.request_id ?? null);
  }
  const run_id = d.newId();
  const by = a.requested_by ?? a.who.actor_id;
  await repo.insertReady(tx, { run_id, kind: a.kind, scope_kind: a.scope_kind, scope_ref: a.scope_ref, from: a.from, to: a.to, filters: { format: 'csv', open_dates: [], carry_reason: null, supersede_reason: null },
    by, at, media: file, storage_ref, sha256: createHash('sha256').update(bytes).digest(), rows: table.rows.length, trigger: a.trigger ?? REPORT_TRIGGER.manual, supersedes: live?.run_id ?? null });
  await audit(tx, a.who, run_id, null, RR.ready, `report ${a.kind} ${a.from} to ${a.to}`, a.request_id ?? null);
  return { ok: true, replay: false, run: (await repo.run(tx, run_id))! };
}
export { KIND_FAIL_STATUS };

/** Mark a ready report as sent (3803 to 3804): who, when and where it went (destination_note). */
export async function markSent(tx: Tx, d: Deps, who: Who, run_id: Uuid, destination_note: string | null, request_id: Uuid | null): Promise<{ ok: true; run: ReportRunView } | { ok: false; code: string; status: 404 | 409 }> {
  const run = await repo.run(tx, run_id);
  if (!run) return { ok: false, code: 'not_found', status: 404 };
  if (run.state === RR.sent) return { ok: true, run };   // idempotent
  if (!(await repo.markSent(tx, run_id, who.actor_id, d.now().toISOString(), destination_note?.trim() || null))) return { ok: false, code: 'not_ready', status: 409 };
  await audit(tx, who, run_id, RR.ready, RR.sent, `marked as sent${destination_note?.trim() ? `: ${destination_note.trim()}` : ''}`, request_id);
  return { ok: true, run: (await repo.run(tx, run_id))! };
}

export interface ScheduleIn { report_kind: number; scope_kind: number; scope_ref: Uuid | null; rhythm: number; weekday: number | null; at_time: string }
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
type SchedFail = { ok: false; code: string; status: 404 | 409 | 422 };
function schedOk(i: ScheduleIn): SchedFail | null {
  if (!S1_KINDS.includes(i.report_kind) && !NEEDS_SLICE_3.includes(i.report_kind)) return { ok: false, code: 'unknown_kind', status: 422 };
  if (i.scope_kind < 1 || i.scope_kind > 3 || (i.scope_kind === 1) !== (i.scope_ref === null)) return { ok: false, code: 'bad_scope', status: 422 };
  if (![1, 2, 3].includes(i.rhythm) || (i.rhythm === 2) !== (i.weekday !== null) || (i.weekday !== null && (i.weekday < 1 || i.weekday > 7))) return { ok: false, code: 'bad_rhythm', status: 422 };
  if (!TIME.test(i.at_time)) return { ok: false, code: 'bad_time', status: 422 };
  return null;
}
async function newSchedule(tx: Tx, d: Deps, who: Who, i: ScheduleIn, supersedes: Uuid | null, owner: Uuid, request_id: Uuid | null) {
  const tz = await repo.zoneOf(tx, i.scope_kind, i.scope_ref);
  if (!tz) return { ok: false as const, code: 'not_found', status: 404 as const };
  const id = d.newId();
  const next_run_at = await repo.nextRun(tx, { rhythm: i.rhythm, weekday: i.weekday, at_time: i.at_time, tz, after: d.now().toISOString() });
  await repo.insertSchedule(tx, { id, kind: i.report_kind, scope_kind: i.scope_kind, scope_ref: i.scope_ref, rhythm: i.rhythm, weekday: i.weekday, at_time: i.at_time, next_run_at, supersedes, owner, by: who.actor_id, at: d.now().toISOString() });
  await audit(tx, who, id, null, 5401, `report schedule ${supersedes ? 'edited' : 'created'} (kind ${i.report_kind}, rhythm ${i.rhythm} at ${i.at_time})`, request_id);
  return { ok: true as const, report_schedule_id: id, next_run_at };
}
export async function createReportSchedule(tx: Tx, d: Deps, who: Who, i: ScheduleIn, request_id: Uuid | null) {
  return schedOk(i) ?? newSchedule(tx, d, who, i, null, who.actor_id, request_id);
}
/** An edit is a new row that supersedes the old one (the old moves to ended). */
export async function editReportSchedule(tx: Tx, d: Deps, who: Who, id: Uuid, i: ScheduleIn, request_id: Uuid | null) {
  const bad = schedOk(i); if (bad) return bad;
  const old = await repo.scheduleRow(tx, id, true);
  if (!old) return { ok: false as const, code: 'not_found', status: 404 as const };
  if (old.state === 5403) return { ok: false as const, code: 'ended', status: 409 as const };
  const r = await newSchedule(tx, d, who, i, id, old.owner_staff_ref, request_id);
  if (!r.ok) return r;
  await repo.moveSchedule(tx, id, old.state, 5403);
  await audit(tx, who, id, old.state, 5403, `report schedule replaced by ${r.report_schedule_id}`, request_id);
  return r;
}
export async function setReportScheduleState(tx: Tx, who: Who, id: Uuid, to: 5401 | 5402 | 5403, request_id: Uuid | null): Promise<{ ok: true; changed: boolean } | { ok: false; code: string; status: 404 | 409 }> {
  const old = await repo.scheduleRow(tx, id, true);
  if (!old) return { ok: false, code: 'not_found', status: 404 };
  if (old.state === to) return { ok: true, changed: false };
  if (old.state === 5403) return { ok: false, code: 'ended', status: 409 };
  await repo.moveSchedule(tx, id, old.state, to);
  await audit(tx, who, id, old.state, to, `report schedule ${to === 5402 ? 'paused' : to === 5403 ? 'ended' : 'resumed'}`, request_id);
  return { ok: true, changed: true };
}

/** The period a scheduled run covers, in the scope's local time: daily = yesterday, weekly = the seven days to yesterday, monthly = the month before. */
export function schedulePeriod(rhythm: number, today: LocalDate): { from: LocalDate; to: LocalDate } {
  const day = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  if (rhythm === 1) return { from: day(-1), to: day(-1) };
  if (rhythm === 2) return { from: day(-7), to: day(-1) };
  const first = `${today.slice(0, 7)}-01`, last = new Date(Date.parse(`${first}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  return { from: `${last.slice(0, 7)}-01`, to: last };
}
/** One sweep (job, as fo_reporting): fire each due schedule (at most 20), then move next_run_at past now. A refused kind (slice 3) is skipped but still advances. */
export async function fireDueSchedules(tx: Tx, d: Deps, at: Instant): Promise<{ fired: number; refused: number }> {
  const sys = await systemActor(tx, 'reports');
  let fired = 0, refused = 0;
  for (const s of await repo.dueSchedules(tx, at, 20)) {
    const tz = await repo.zoneOf(tx, s.scope_kind, s.scope_ref);
    if (!tz) continue;
    const p = schedulePeriod(s.rhythm, await repo.localDate(tx, tz, at));
    const r = await runReport(tx, d, { kind: s.report_kind, scope_kind: s.scope_kind, scope_ref: s.scope_ref, ...p, rerun: false, who: { actor_id: sys, actor_role: 'system', via: 'reports' }, trigger: REPORT_TRIGGER.scheduled, requested_by: s.owner_staff_ref });
    if (r.ok) fired++; else refused++;
    await repo.advanceSchedule(tx, s.report_schedule_id, await repo.nextRun(tx, { rhythm: s.rhythm, weekday: s.weekday, at_time: s.at_time, tz, after: at }), r.ok ? r.run.run_id : null);
  }
  return { fired, refused };
}
