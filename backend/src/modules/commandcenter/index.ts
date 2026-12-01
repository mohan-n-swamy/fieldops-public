// Public door of the command center module (C12; rule 3: other modules import from here, never repo.ts). C15 mounts the routes at
// /v1/command-center/* (rule 13 item 2) and builds the hub from the three reads below.
export { COMMAND_CENTER_ROUTES, getActivity, getLive, getOverview, getStaffDay, getStaffPresence, getStream, ACTIVITY_LIMIT, STAFF_PRESENCE_MAX } from './routes';
export type { Deps, Reply } from './routes';
export { createHub, startFeed, sseFrame, FEED_CHANNEL } from './feed';
export type { Hub, Listener, Sink } from './feed';
export { withSnapshot, maxEventSeq, loadActivityAfter } from './repo';
export type { ActivityRow, Caller, Pool, Queryable } from './types';
