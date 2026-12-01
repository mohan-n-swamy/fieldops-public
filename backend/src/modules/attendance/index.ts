// Public door of the attendance module (rule 11 item 1). Other modules import from here, never repo.ts (rule 3).
// C02 imports clock.ts directly (stampClock), so the sync code does not load this file's write path.
export { addCorrectionEvent, moveEvent, evaluateStored, attendanceStore, EVENT_MOVES, PunchError, CorrectionEventError, ATTENDANCE_ROLE } from './service';
export type { Deps, WriteDeps, Who } from './service';
export { stampClock } from './clock';
export { SettingMissing } from './settings';
export type { StoredCheck, CheckOut } from './types';
export { ingestPoints, dutyNow, trailForDay, ownTrailToday, purgeTrail, trailDue, staffWithOldPoints, judgeShift, exitEpisodes, dutySegments, movementTotals, movementForDay, syncExits, shiftsWithOpenExit, exitViews, TRAIL_BATCH_MAX, TRAIL_FEED_MIN_S, TRAIL_EVENT_KIND } from './trail';
export type { IngestOut, PointIn, TrailPoint, TrailSettings, RefuseCode, ExitPoint, ExitRules, ExitEpisode, ExitSettings, ExitView, CloseExit, RaiseExit, MovePoint, MoveTotals, MovementSummary } from './trail';
