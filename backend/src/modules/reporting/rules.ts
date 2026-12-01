// Pure rules of the payroll export (A1: code, no model, no clock, no I/O).
import { DAY_MARK } from '../../shared/state-codes';
import { DAY_MARK_RANGE_MAX } from '../dayledger';
import type { ExportFail, LocalDate, PayrollLine } from './types';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (s: unknown): s is LocalDate => typeof s === 'string' && DATE.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`))
  && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
/** Days in [from, to], both ends included. */
export const daysIn = (from: LocalDate, to: LocalDate): number => (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 + 1;

/** Shape checks before any read. A period is at most DAY_MARK_RANGE_MAX days (C07's one-read limit, a month view). */
export function checkExport(a: { from: unknown; to: unknown; format?: unknown }): ExportFail | null {
  if (!isDate(a.from) || !isDate(a.to) || a.to < a.from) return 'bad_period';
  if (daysIn(a.from, a.to) > DAY_MARK_RANGE_MAX) return 'period_too_long';
  if (a.format !== undefined && a.format !== 'csv') return 'bad_format';
  return null;
}

/** The DAY_MARK key (P, A, HOL, ...) of a code: the word payroll reads. */
const MARK_WORD: Record<number, string> = Object.fromEntries(Object.entries(DAY_MARK).map(([k, v]) => [v, k]));
export const markWord = (code: number): string => {
  const w = MARK_WORD[code];
  if (w === undefined) throw new Error(`unknown day mark ${code}`);
  return w;
};

/** RFC 4180 cell. A cell a spreadsheet would read as a formula (=, +, -, @, tab, CR) is prefixed with ' so it stays text. */
export function csvCell(v: string): string {
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
export const CSV_HEADER = ['employee_code', 'staff_ref', 'work_date', 'mark', 'worked_minutes', 'provisional'] as const;
/** The file: a header line, then one line per staff and day, ordered by employee code then date. CRLF line ends (RFC 4180). */
export function payrollCsv(lines: PayrollLine[]): string {
  const sorted = [...lines].sort((a, b) => (a.employee_code < b.employee_code ? -1 : a.employee_code > b.employee_code ? 1
    : a.work_date < b.work_date ? -1 : a.work_date > b.work_date ? 1 : 0));
  const rows = sorted.map(l => [l.employee_code, l.staff_ref, l.work_date, markWord(l.mark), String(l.worked_minutes), l.provisional ? 'true' : 'false'].map(csvCell).join(','));
  return [CSV_HEADER.join(','), ...rows].join('\r\n') + '\r\n';
}
