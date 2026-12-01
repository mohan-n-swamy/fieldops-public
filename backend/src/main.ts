// Process entry point (C15). Reads deploy inputs from the environment, builds the graph, serves HTTP, runs the jobs.
// Every input is required; none has a default, except the optional BLOB_DIR / WEB_DIR / WEB_DEV_ORIGIN (backend/ROUTES.md, Boot). Sessions are C03's
// (C09 bindAuthenticate). One provider is missing unless BLOB_DIR is set: the media and file blob store (storage vendor, NEEDS_LIVE_WIRE): E07 and
// E23 answer 500 until the local-disk provider (BLOB_DIR) or the vendor adapter is wired; the rest serves.
import { Client, Pool } from 'pg';
import { bindAuthenticate, createServer, makeWithTx } from './api';
import type { BlobStore } from './modules/platform';
import { NeedsLiveWireError } from './adapters';
import { resolve } from 'node:path';
import { buildApp } from './wiring/app';
import { makeEdge } from './wiring/edge';
import { localDisk } from './wiring/localblob';
import { safeError } from './shared/logsafe';

const need = (k: string): string => { const v = process.env[k]; if (!v) throw new Error(`STOP: ${k} is not set. It is a deploy input; nobody guesses it.`); return v; };
const int = (k: string): number => { const n = Number(need(k)); if (!Number.isInteger(n) || n <= 0) throw new Error(`STOP: ${k} must be a positive integer`); return n; };

/** NEEDS_LIVE_WIRE: the storage vendor (bucket, region, credentials) is not chosen. E07 answers 500 until BLOB_DIR picks the local-disk provider
 *  (a real provider for single-host installs) or the vendor adapter is wired. */
const noVendor: BlobStore = { put: async () => { throw new NeedsLiveWireError('media blob store (storage vendor)'); } };

async function main(): Promise<void> {
  const url = need('DATABASE_URL');
  const pool = new Pool({ connectionString: url });
  const now = () => new Date().toISOString();
  const disk = process.env.BLOB_DIR
    ? localDisk({ dir: resolve(process.env.BLOB_DIR), secret: need('BLOB_SIGNING_KEY'), ttl_s: int('BLOB_LINK_TTL_S') })
    : null;
  const authenticate = bindAuthenticate({ withTx: makeWithTx(() => pool.connect()), now }); // C03 authenticate in one fo_identity transaction
  const app = await buildApp({
    pool, now, authenticate, blobs: disk ? disk.blobs : noVendor, ...(disk ? { signUrl: disk.sign } : {}),
    limits: { json_bytes: int('API_JSON_BYTES'), media_bytes: int('API_MEDIA_BYTES'), heartbeat_s: int('API_HEARTBEAT_S') },
    cc_tick_ms: int('CC_TICK_MS'),
    jobs: { media_every_ms: int('JOB_MEDIA_EVERY_MS'), escalation_every_ms: int('JOB_ESCALATION_EVERY_MS'),
            late_login_every_ms: int('JOB_LATE_LOGIN_EVERY_MS') },
    onError: (where, e) => console.error(where, safeError(e)),   // never the failing row of a database error: it can hold a coordinate or a PAN
  });
  const listener = new Client({ connectionString: url });
  await listener.connect();
  const lost = () => { console.error('feed listener lost; exiting so the supervisor restarts the process'); process.exit(1); };
  await app.listen(listener, lost);
  const stopFeed = await app.listenCommandCenter(listener, lost);
  const edge = makeEdge({ webDir: resolve(process.env.WEB_DIR ?? resolve(process.cwd(), '..', 'web', 'dist')), ...(process.env.WEB_DEV_ORIGIN ? { devOrigin: process.env.WEB_DEV_ORIGIN } : {}), ...(disk ? { blob: disk.serve } : {}) });
  const server = createServer(app.dispatch, edge).listen(int('PORT'), process.env.HOST ?? '127.0.0.1'); // loopback unless HOST is set: never all interfaces by accident
  const stop = () => { stopFeed(); app.stopJobs(); server.close(); void listener.end(); void pool.end(); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

main().catch((e) => { console.error(safeError(e)); process.exit(1); });
