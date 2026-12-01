// Reporting types (C17). Slice 1: the payroll present/absent export (report_kind 7 attendance_export, scope 2 branch).
// No state code is declared here (BACKEND-CONTRACT rule 5): codes come from backend/src/shared/state-codes.ts.
import type { BlobStore } from '../platform';
import type { Deps as LedgerDeps } from '../dayledger';

export type Uuid = string;
export type Instant = string;   // RFC 3339, UTC (E4)
export type LocalDate = string; // YYYY-MM-DD in the branch time zone
export interface Tx { query<T = any>(sql: string, params?: unknown[]): Promise<{ rows: T[] }> }

/** Ports C15 binds: the clock, an id minter, the file store (C02 BlobStore; the storage vendor's adapter is C15's) and C07's Deps for its reads. */
/** The settings of the location trail for one person at an instant: the same reader the movement screen uses (wiring/settings.ts trailSettings), so a report and the screen give one figure. */
export type TrailSettingsReader = (tx: Tx, staff_ref: Uuid, at: string) => Promise<{ retention_days: number | null; stale_after_min: number | null; out_points: number | null; geo_tolerance_m: number }>;
export interface Deps { now(): Date; newId(): Uuid; blobs: BlobStore; ledger: LedgerDeps; trailSettings: TrailSettingsReader }
export interface Who { actor_id: Uuid; actor_role: 'owner' | 'ops_head' | 'supervisor' | 'system'; via: string }

export type ExportFormat = 'csv';
export interface ExportArgs {
  branch_ref: Uuid; from: LocalDate; to: LocalDate;
  format?: ExportFormat;                              // default csv; the only format in slice 1
  carry_open?: { reason_text: string } | null;        // export a period that still has open days; those lines are provisional
  supersede?: { reason_text: string } | null;         // replace the live run of the same period and branch (3803 or 3804 -> 3806)
  who: Who; request_id?: Uuid | null;
}
export type ExportFail = 'bad_period' | 'period_too_long' | 'bad_format' | 'branch_not_found' | 'open_days' | 'carry_reason_required' | 'supersede_reason_required';
export interface ReportRunView {
  run_id: Uuid; report_kind: number; scope_kind: number; scope_ref: Uuid | null; period_from: LocalDate; period_to: LocalDate;
  filters: { format: ExportFormat; open_dates: LocalDate[]; carry_reason: string | null; supersede_reason: string | null };
  output_media_ref: Uuid | null; output_storage_ref: string | null; file_sha256: string | null; row_count: number | null;
  requested_by: Uuid; requested_at: Instant; generated_at: Instant | null; supersedes_run_ref: Uuid | null; state: number; // REPORT_RUN_STATE
  marked_sent_by: Uuid | null; marked_sent_at: Instant | null; destination_note: string | null;   // 0009 mark as sent
}
export type ExportResult =
  | { ok: true; replay: boolean; run: ReportRunView }
  | { ok: false; code: ExportFail; details?: { open_dates: LocalDate[] } };

/** One CSV line: a staff member's day at the branch. provisional: the branch day is not closed (4303) yet. */
export interface PayrollLine { employee_code: string; staff_ref: Uuid; work_date: LocalDate; mark: number; worked_minutes: number; provisional: boolean }
