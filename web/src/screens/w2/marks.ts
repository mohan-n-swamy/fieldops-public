// Attendance marks (DAY_MARK) as words, tones and the totals the grid and reports show. Totals are counted from the marks the server returns.
import { DAY_MARK } from '@backend/shared/state-codes';
import type { BadgeTone } from '@/ui';
import type { DayMarkRow } from '@backend/shared/wire';

export interface MarkMeta { code: keyof typeof DAY_MARK; word: string; tone: BadgeTone; what: string }
export const MARKS: MarkMeta[] = [
  { code: 'P', word: 'Present', tone: 'success', what: 'Checked in and out at the assigned post.' },
  { code: 'H', word: 'Half day', tone: 'info', what: 'Worked half the shift, half day leave for the rest.' },
  { code: 'A', word: 'Absent', tone: 'neutral', what: 'Assigned, no check-in and no approved leave.' },
  { code: 'HOL', word: 'Holiday', tone: 'neutral', what: 'A holiday on the branch calendar.' },
  { code: 'CL', word: 'Casual', tone: 'info', what: 'Casual leave, approved.' },
  { code: 'SL', word: 'Sick', tone: 'info', what: 'Sick leave, approved.' },
  { code: 'EL', word: 'Earned', tone: 'info', what: 'Earned leave, approved.' },
  { code: 'UL', word: 'Unpaid', tone: 'info', what: 'Unpaid leave, approved.' },
  { code: 'EM', word: 'Emergency', tone: 'info', what: 'Emergency leave, approved.' },
  { code: 'CO', word: 'Comp off', tone: 'info', what: 'Comp off, approved.' },
  { code: 'OS', word: 'Other post', tone: 'success', what: 'Present, but at a post other than the assigned one.' },
  { code: 'WO', word: 'Weekly off', tone: 'neutral', what: 'A weekly off day. Never stored.' },
  { code: 'UA', word: 'Unassigned', tone: 'neutral', what: 'Nothing planned on a working day. Never stored.' },
  { code: 'FD', word: 'Future day', tone: 'neutral', what: 'A day after today. Never stored.' },
];
export const markOf = (n: number): MarkMeta | undefined => MARKS.find(m => DAY_MARK[m.code] === n);
const LEAVE: number[] = [DAY_MARK.CL, DAY_MARK.SL, DAY_MARK.EL, DAY_MARK.UL, DAY_MARK.EM, DAY_MARK.CO];
export const isLeave = (n: number) => LEAVE.includes(n);
export const isPresent = (n: number) => n === DAY_MARK.P || n === DAY_MARK.OS;

export interface RowTotals { present: number; leave: number; absent: number }
/** Half day counts 0.5 present and 0.5 leave (a proposal; no spec fixes the split). */
export function rowTotals(marks: DayMarkRow[]): RowTotals {
  const c = (f: (n: number) => boolean) => marks.filter(m => f(m.mark)).length;
  const half = c(n => n === DAY_MARK.H);
  return { present: c(isPresent) + half / 2, leave: c(isLeave) + half / 2, absent: c(n => n === DAY_MARK.A) };
}
export interface Totals { staffDays: number; present: number; half: number; leave: number; absent: number; holiday: number }
export function totals(all: DayMarkRow[][]): Totals {
  const flat = all.flat(); const c = (f: (n: number) => boolean) => flat.filter(m => f(m.mark)).length;
  const t = { present: c(isPresent), half: c(n => n === DAY_MARK.H), leave: c(isLeave), absent: c(n => n === DAY_MARK.A), holiday: c(n => n === DAY_MARK.HOL) };
  // weekly off, unassigned and future days carry no counted mark, so the five figures add up to staffDays
  return { staffDays: t.present + t.half + t.leave + t.absent + t.holiday, ...t };
}
/** Runs of consecutive absent days, oldest first (for missing on duty). */
export function absenceRuns(marks: DayMarkRow[]): number[] {
  const runs: number[] = []; let n = 0;
  for (const m of [...marks].sort((a, b) => a.work_date.localeCompare(b.work_date))) { if (m.mark === DAY_MARK.A) n++; else if (n) { runs.push(n); n = 0; } }
  if (n) runs.push(n);
  return runs;
}
