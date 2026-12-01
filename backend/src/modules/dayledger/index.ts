// Public door of the day-ledger module (rule 11 item 2). Other modules import from here, never repo.ts (rule 3).
// moveException, correct and isDayClosed have the exact rule 11 signatures (tx, args): C09 bindQueue passes them to C11 as is.
import { randomUUID } from 'node:crypto';
import { canReopen, loadActor } from '../identity';
import * as svc from './service';
import type { Instant, Tx, Uuid } from './types';

/** Production ports: the server clock, a uuid minter, and C03's reopen permission (rule 11 item 4). */
export const dayledgerDeps: svc.Deps = {
  now: () => new Date(),
  newId: () => randomUUID(),
  canReopen: async (tx: Tx, actor_id: Uuid) => {
    const actor = await loadActor(tx, actor_id, new Date().toISOString() as Instant);
    return actor !== null && canReopen(tx, actor);
  },
};

export const moveException = svc.moveException;
export const isDayClosed = svc.isDayClosed;
export const correct = (tx: Tx, a: svc.CorrectArgs) => svc.correct(tx, dayledgerDeps, a);

// The rest of the API takes its Deps explicitly (C09 E09, E19 to E22 and C02 sync steps 7 and 8 bind them with dayledgerDeps).
export {
  raise, transitionException, autoClear, recomputeDay, recomputeForEvent, closedDay, workDateOf, closeDay, reopenDay, requestCorrection, decideCorrection,
  moveState, DayLedgerError, FEED_KIND, correctionReasons, dayMarksFor, DAY_MARK_RANGE_MAX, syncConflicts,
  getCorrection, getDayClose, previewDayClose, openInterval, branchPeriod, raiseLateLogins, LATE_LOGIN_JOB, withdrawCorrection,
} from './service';
export type {
  Deps, Who, Reason, ActorRole, CorrectArgs, CorrectFail, ExceptionSet, RaiseArgs, CloseArgs, CloseResult, Counts, CorrectionFail, DayMarkView, SyncConflictView,
  BranchPeriod, PeriodLine, LateSweep,
} from './service';
export { CORRECTION_REASON_WORD, UNSTORED_MARKS, reasonList, reasonText, isWeeklyOff } from './rules';
