// Day marks for a branch and range: one call to E104 (staff-period) answers every person's marks. The old shape (rows with a staff card and DayMarkRow[]) is kept so the report views read unchanged.
import type { DayMarkRow, StaffPeriod, StaffPeriodRow } from '@backend/shared/wire';
import { DAY_MARK } from '@backend/shared/state-codes';
import { api } from '@/api';
import { useAsync } from '@/ui';

/** E104 day (mark as a DAY_MARK word) to the DayMarkRow the report views read. An unknown word becomes 0, which no mark matches. */
export const toMarkRows = (days: StaffPeriodRow['days'], needsCorrection = false): DayMarkRow[] => days.map(d => ({ work_date: d.work_date, mark: DAY_MARK[d.mark as keyof typeof DAY_MARK] ?? 0, stored: true, needs_correction: needsCorrection, leave_request_ref: null }));

/** E104 caps a range at 62 days; the screens ask for at most 30. */
export function useMarks(branch: string, from: string, to: string, _limit?: number) {
  const q = useAsync(() => (branch && from && to && from <= to ? api.get<StaffPeriod>('/v1/reports/staff-period', { branch_ref: branch, from, to }) : Promise.resolve(null)), [branch, from, to]);
  const rows = (q.data?.rows ?? []).map(p => ({
    s: { staff_ref: p.staff_ref, display_name: p.display_name, employee_code: p.employee_code, role_name: p.role_name },
    // needs_correction: a correction of this person is waiting in the period (E104, one flag per person); stored and leave_request_ref are not used by the report views.
    marks: toMarkRows(p.days, p.needs_correction),
  }));
  const staff = { hasMore: false, loadingMore: false, loadMore: () => {}, reload: q.reload };
  return { staff, rows, closed_days: q.data?.closed_days ?? 0, open_days: q.data?.open_days ?? 0, status: q.status, error: q.error };
}
