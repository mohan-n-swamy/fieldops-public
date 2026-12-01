// Public door of the reporting module (C17). Other modules import from here, never repo.ts (rule 3).
export { createReportSchedule, editReportSchedule, exportPayroll, fireDueSchedules, getReportRun, markSent, periodExported, runReport, schedulePeriod, setReportScheduleState } from './service';
export { NEEDS_SLICE_3, S1_KINDS } from './kinds';
export { payrollCsv, csvCell, checkExport, markWord, CSV_HEADER } from './rules';
export type { Deps, Who, ExportArgs, ExportFail, ExportFormat, ExportResult, PayrollLine, ReportRunView } from './types';
export type { RunArgs, RunResult, ScheduleIn } from './service';
