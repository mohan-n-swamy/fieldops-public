// The whole graph in one call: Ports, the dispatcher (C09 plus the C12 mount), the jobs and the feed listeners. main.ts and the graph test both use it.
import { trailSettings } from './settings';
import { randomUUID } from 'node:crypto';
import { buildAdminRoutes } from '../api/admin-routes';
import { buildMoreRoutes } from '../api/more-routes';
import { buildTrailRoutes } from '../api/trail-routes';
import { asOwner } from '../api';
import { dayledgerDeps } from '../modules/dayledger';
import { purgeFaceTemplates, purgeIdentifiers } from '../modules/onboarding';
import { purgeTrail, staffWithOldPoints, trailDue } from '../modules/attendance';
import { purgeMedia } from '../modules/platform';
import type { Deps as ReportDeps } from '../modules/reporting';
import { buildRoutes, FeedHub, makeDispatcher, requireLimits, startFeed, type Limits, type Ports } from '../api';
import type { PgListenClient } from '../api/feed';
import { startFeed as startCcFeed, type Listener } from '../modules/commandcenter/feed';
import type { BlobStore, Instant } from '../modules/platform';
import { missingMemberships, withRole, type Pool } from './db';
import { buildPorts } from './api';
import { commandCenterHub, commandCenterPool, withCommandCenter } from './commandcenter';
import { onboardingDeps, rosterDeps } from './deps';
import { escalationJob, exclusive, exitSweepJob, lateLoginJob, mediaArrivalJob, noShowJob, reportScheduleJob, startJobs } from './jobs';

export interface AppConfig {
  pool: Pool;
  now: () => Instant;
  authenticate: Ports['authenticate'];
  blobs: BlobStore;
  signUrl?: (media_ref: string) => Promise<string | null>;   // a short-lived GET link for a stored file; absent while no blob provider can serve (NEEDS_LIVE_WIRE)
  limits: { json_bytes: number | null; media_bytes: number | null; heartbeat_s: number | null };
  cc_tick_ms: number;                    // C12 startFeed safety read (engineering limit, no default)
  jobs: { media_every_ms: number; escalation_every_ms: number; late_login_every_ms: number } | null;   // null: build the graph without starting jobs (tests)
  onError: (where: string, e: unknown) => void;
}

export async function buildApp(c: AppConfig) {
  const missing = await withRole(c.pool, 'fo_reader', missingMemberships);
  if (missing.length) throw new Error(`STOP: the login role is not a member of ${missing.join(', ')}. Ops grants them; see C15 PRECONDITIONS.`);
  if (!Number.isInteger(c.cc_tick_ms) || c.cc_tick_ms <= 0) throw new Error('STOP: cc_tick_ms must be a positive integer. The integrator passes it.');
  const limits: Limits = requireLimits(c.limits);
  const hub = new FeedHub();
  const onboarding = onboardingDeps(c.pool, c.now);
  const ports = buildPorts({ pool: c.pool, now: c.now, authenticate: c.authenticate, blobs: c.blobs, onboarding, hub, ...(c.signUrl ? { signUrl: c.signUrl } : {}) });
  const cc = commandCenterPool(c.pool);
  const ccHub = await commandCenterHub(cc);
  const ccDeps = { pool: cc, now: () => new Date(c.now()), hub: ccHub };
  const roster = rosterDeps(onboarding);
  const reporting: ReportDeps = { now: () => new Date(c.now()), newId: randomUUID, blobs: c.blobs, ledger: dayledgerDeps, trailSettings };
  const faces = asOwner('onboarding', (tx, staff: string, reason: string, by: { actor_id: string; actor_role: string; via: string }) =>
    purgeFaceTemplates(tx, onboarding, { id: by.actor_id, role: by.actor_role as never, via: by.via }, staff, reason));
  const identifiers = asOwner('onboarding', (tx, staff: string, reason: string, by: { actor_id: string; actor_role: string; via: string }) =>
    purgeIdentifiers(tx, onboarding, { id: by.actor_id, role: by.actor_role as never, via: by.via }, staff, reason));
  const trail = { purge: asOwner('attendance', purgeTrail), due: trailDue, staff: staffWithOldPoints };   // the delete runs as fo_attendance, the owner; the counts are plain reads
  const files = asOwner('history', (tx, media_id: string) => purgeMedia(tx, c.blobs, media_id));
  const more = buildMoreRoutes(ports, { roster, reporting, privacy: { newId: randomUUID, blobs: c.blobs, ports: { faces, media: files, trail, identifiers } }, ...(c.signUrl ? { signUrl: c.signUrl } : {}) });
  const c09 = makeDispatcher(ports, [...more, ...buildTrailRoutes(ports), ...buildRoutes(ports, limits), ...buildAdminRoutes(ports, { onboarding, ...(c.signUrl ? { signUrl: c.signUrl } : {}) })], limits, (e) => c.onError('api', e));
  const dispatch = withCommandCenter(c.pool, ports, ccDeps, c09, (e) => c.onError('api', e));
  const stopJobs = c.jobs
    ? startJobs([
        mediaArrivalJob(c.pool, c.now, c.jobs.media_every_ms),
        escalationJob(c.pool, c.now, c.jobs.escalation_every_ms),
        lateLoginJob(c.pool, c.now, c.jobs.late_login_every_ms),
        exitSweepJob(c.pool, c.now, c.jobs.late_login_every_ms),                 // shares the late-login interval: no new env input
        noShowJob(c.pool, c.now, roster, c.jobs.late_login_every_ms),            // shares the late-login interval: no new env input
        reportScheduleJob(c.pool, c.now, reporting, c.jobs.late_login_every_ms),
      ].map((j) => exclusive(c.pool, j)), c.onError)   // F: one process runs a sweep at a time, whoever else is up
    : () => undefined;
  return {
    ports, dispatch, hub, ccHub, onboarding, stopJobs,
    /** C09 E39: LISTEN on a dedicated connection (C09 startFeed). onLost: the caller reconnects or ends the process. */
    listen: (client: PgListenClient, onLost: () => void) => startFeed(client, hub, onLost),
    /** C12 E44: LISTEN for the command center (C12 startFeed with cc_tick_ms). main.ts passes the same dedicated connection. Returns stop(). */
    listenCommandCenter: (client: Listener, onLost: () => void) => startCcFeed(client, ccHub, onLost, c.cc_tick_ms),
  };
}
