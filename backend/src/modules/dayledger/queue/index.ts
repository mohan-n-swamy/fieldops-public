// Public surface of the supervisor exception queue. C09 mounts E16, E17, E18 on these.
export { listExceptions, getExceptionDetail, resolveException, decideOt, escalateOverdue, QueueAbort } from './service';
export type { ExceptionDetail, ResolveOut } from './service';
export { buildQueueQuery, readEscalationRule } from './repo';
export type { QueueFilter, QueuePage } from './repo';
export { planResolve, validateCorrection, extendedDue, inScope, escalatesAt } from './rules';
export type { Deps, DayLedgerPort, AttendancePort, OvertimePort, Principal, ResolveBody, Result, Fail, Tx, EscalationDeps, EscalationRule } from './types';
