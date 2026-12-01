// C09 Ports, every slot bound to its owner (rule 11, rule 12 items 18, 39, 40, rule 14). `authenticate` is an input: main.ts passes
// C09 bindAuthenticate (C03 sessions); the graph test passes the same.
import { trailSettings } from './settings';
import { randomUUID } from 'node:crypto';
import {
  ApiError, asOwner, bindIdentity, bindQueue, bindRoster, bindToday, makeWithTx, FeedHub, type PgClient, type Ports, type Session,
} from '../api';
import { moveEvent } from '../modules/attendance';
import { getCoverage } from '../modules/coverage';
import {
  closeDay, correct, dayledgerDeps, decideCorrection, getCorrection, getDayClose, isDayClosed, moveException, previewDayClose, recomputeForEvent, reopenDay,
  requestCorrection, type Who,
} from '../modules/dayledger';
import { postBranch, staffPlaces } from '../modules/identity';
import { exportPayroll, periodExported } from '../modules/reporting';
import { processBatch } from '../modules/history/service';
import type { Deps as OnboardingDeps } from '../modules/onboarding';
import { receiveMedia, type BlobStore, type Tx, type Uuid, type Instant } from '../modules/platform';
import type { ExceptionRow } from '../shared/wire';
import type { Pool } from './db';
import { rosterDeps, syncDeps } from './deps';

export interface PortInputs {
  pool: Pool;
  now: () => Instant;
  authenticate: Ports['authenticate'];   // C09 bindAuthenticate over C03 authenticate (main.ts)
  blobs: BlobStore;                       // NEEDS_LIVE_WIRE: the storage vendor's adapter (main.ts); E07 and E23 use it
  onboarding: OnboardingDeps;             // wiring/deps.ts onboardingDeps, shared with the jobs
  hub: FeedHub;                           // the same hub startFeed (C09) fills
  signUrl?: (media_ref: Uuid) => Promise<string | null>;   // the blob provider's signer (E17 selfie_url); absent: selfie_url stays null
}

const EXC_COLS = `exception_id, kind, severity, staff_ref, branch_ref, post_ref, schedule_ref, source_ref, raised_at, due_by, assigned_to,
  resolution, state, resolved_by, resolved_at, resolution_note`;
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v);
const isoRow = <T>(r: Record<string, unknown> | undefined): T | null =>
  r ? (Object.fromEntries(Object.entries(r).map(([k, v]) => [k, iso(v)])) as T) : null;

// The open exceptions an E21 refusal names. C07 closeDay returns their ids only; this is the one plain read C15 still does.
const exceptionRows = async (tx: Tx, ids: Uuid[]) =>
  (await tx.query(`select ${EXC_COLS} from exception_item where exception_id = any($1::uuid[]) order by raised_at, exception_id`, [ids])).rows.map((r) => isoRow<ExceptionRow>(r)!);

const whoOf = (act: { actor: Uuid; actor_role: string; via: string }): Who => ({ actor_id: act.actor, actor_role: act.actor_role as Who['actor_role'], via: act.via });
const refuse = (status: number, code: string): never => { throw new ApiError(status, code, code.replace(/_/g, ' ')); };
const CORRECTION_STATUS: Record<string, number> = { self_action: 403, reopen_not_permitted: 403, not_found: 404, post_not_found: 422, target_not_found: 422,
  closed_day_reopen_required: 409, not_requested: 409, target_state: 409, day_not_closed: 409, branch_mismatch: 422, check_in_exists: 409 };

export function buildPorts(i: PortInputs): Ports {
  const connect = () => i.pool.connect() as Promise<PgClient>;
  const withTx = makeWithTx(connect);
  const identity = bindIdentity({ withTx, now: i.now });
  return {
    now: i.now,
    ...(i.signUrl ? { signUrl: i.signUrl } : {}),
    authenticate: i.authenticate,
    scopeFor: (s: Session) => identity.scopeFor(s),
    canReopen: identity.canReopen,
    places: { postBranch, staffPlaces },   // C03 repo reads (pass 4 hand-backs, rule 13 item 16)
    withTx,
    today: bindToday({ now: i.now }),
    sync: (auth, batch) => processBatch(syncDeps(i.pool, i.now, auth.staff_ref), auth, batch),
    media: { store: (a) => withTx('read', (tx) => asOwner('history', (t, x: typeof a) => receiveMedia(t, i.blobs, x))(tx, a)) }, // rule 12 item 18
    coverage: getCoverage,
    roster: bindRoster({ deps: rosterDeps(i.onboarding), now: i.now }),
    corrections: {
      get: getCorrection,
      create: async (tx, act, c) => {
        if (!c.proposed_value.post_ref) refuse(422, 'post_ref_required');
        const post_ref = c.proposed_value.post_ref!;
        if (c.apply) { // supervisor applies at once (rule 11 item 2 correct)
          const b = (await tx.query<{ branch_ref: Uuid }>('select branch_ref from post where post_id = $1', [post_ref])).rows[0];
          if (!b) refuse(422, 'post_not_found');
          const r = await correct(tx, { staff_ref: c.staff_ref, kind: c.kind, target_event_ref: c.target_event_ref, proposed_value: c.proposed_value,
            branch_ref: b!.branch_ref, post_ref, reason_code: c.reason_code, reason_text: c.reason_text, request_reason: c.request_reason ?? null, who: whoOf(act), request_id: act.request_id });
          if (!r.ok) refuse(CORRECTION_STATUS[r.code] ?? 422, r.code);
          return (await getCorrection(tx, (r as { correction_id: Uuid }).correction_id))!;
        }
        const r = await requestCorrection(tx, dayledgerDeps, { correction_id: randomUUID(), staff_ref: c.staff_ref, kind: c.kind,
          proposed: { effective_at: c.proposed_value.effective_at, post_ref, schedule_ref: c.proposed_value.schedule_ref ?? null },
          reason_code: c.reason_code, reason_text: c.reason_text, request_reason: c.request_reason ?? null, who: whoOf(act) });
        if (!r.ok) refuse(CORRECTION_STATUS[r.code] ?? 422, r.code);
        return (await getCorrection(tx, (r as { correction_id: Uuid }).correction_id))!;
      },
      decide: async (tx, act, row, d) => {
        const r = await decideCorrection(tx, dayledgerDeps, { correction_id: row.correction_id, decision: d.decision, reason_text: d.reason_text, who: whoOf(act) });
        if (!r.ok) return refuse(CORRECTION_STATUS[r.code] ?? 422, r.code);
        const correction = (await getCorrection(tx, row.correction_id))!;
        const ev = r.resulting_event_ref
          ? (await tx.query<{ event_id: Uuid; state: number }>('select event_id, state from attendance_event where event_id = $1', [r.resulting_event_ref])).rows[0]
          : undefined;
        return { correction, ...(ev ? { event: ev } : {}) };
      },
    },
    exceptions: bindQueue({ now: () => new Date(i.now()), dayledger: { moveException, correct, isDayClosed, recompute: (tx, a) => recomputeForEvent(tx, dayledgerDeps, a) }, attendance: { moveEvent }, ...(i.signUrl ? { signSelfieUrl: i.signUrl } : {}) }),
    dayClose: {
      get: getDayClose,
      // C07 previewDayClose; period_exported is C17 periodExported for the same branch and date (E20, lld 9.2 step 7).
      preview: async (tx, q) => ({ ...(await previewDayClose(tx, q)), period_exported: await periodExported(tx, q) }),
      close: async (tx, act, b) => {
        const r = await closeDay(tx, dayledgerDeps, { ...b, who: whoOf(act) });
        if (!r.ok) {
          if (r.code === 'branch_not_found') return refuse(404, 'not_found');
          return { ok: false, code: r.code, open: await exceptionRows(tx, r.details?.exception_refs ?? []) };
        }
        return { day_close: (await getDayClose(tx, r.day_close_id))!, counts: r.counts };
      },
      reopen: async (tx, act, d, reason_text) => {
        const r = await reopenDay(tx, dayledgerDeps, { date: d.date, branch_ref: d.branch_ref, reason_text, who: whoOf(act) });
        if (!r.ok) return refuse(r.code === 'reopen_not_permitted' ? 403 : 409, r.code);
        return { previous: (await getDayClose(tx, d.day_close_id))!, current: (await getDayClose(tx, r.day_close_id))! };
      },
    },
    // E23: C17 exportPayroll on the request transaction (fo_reporting). The file goes to the same BlobStore as E07 (NEEDS_LIVE_WIRE).
    reports: {
      exportAttendance: (tx, act, b) => exportPayroll(tx, { now: () => new Date(i.now()), newId: randomUUID, blobs: i.blobs, ledger: dayledgerDeps, trailSettings },
        { ...b, who: { actor_id: act.actor, actor_role: act.actor_role as 'owner' | 'ops_head', via: act.via }, request_id: act.request_id }),
    },
    feed: { subscribe: (scope, write) => i.hub.subscribe(scope, write) },
  };
}
