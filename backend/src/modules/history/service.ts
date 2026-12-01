// lld 9: POST /v1/sync procedure. One transaction per event, serialised per staff by an advisory lock.
// Runs on the caller's connection and role (the attendance write path). It writes only audit_entry and event_log itself.
// attendance_event is written through deps.store (C06). This file holds no check, interval or exception rule.
import { appendAudit } from '../platform/audit';
import { appendEventLog } from '../platform/eventlog';
import { safeError } from '../../shared/logsafe';
import { stampClock } from '../attendance/clock';   // C06 owns the clock stamp (rule 11 item 1). clock.ts imports nothing.
import { ATTENDANCE_EVENT_STATE, AUDIT_REASON, CHECK_RESULT, EXCEPTION_KIND, ORIGIN, placeOf } from '../../shared/state-codes';
import { payloadHash, decideDedup, lateDisposition, ackThrough, structuralError, dbRefusalCode } from './reconcile';
import { firstEventForSeq, touchDevice } from './repo';
import { SYNC_EVENT_KIND, type SyncDeps, type SyncBatch, type SyncResponse, type EventResult, type SyncStatus, type SyncSettings,
         type ReceivedRow, type Tx, type Uuid, type Instant } from './types';

const PLACE = placeOf(ATTENDANCE_EVENT_STATE.received);   // 20
const S = ATTENDANCE_EVENT_STATE;

const STATE_STATUS: Record<number, SyncStatus> = {
  [S.received]: 'received_awaiting_media', [S.pending_approval]: 'pending_approval', [S.accepted]: 'accepted',
  [S.declined]: 'accepted', [S.superseded]: 'accepted',   // defect D4: the true state is in `state`
};

/** The event as stored, for the steps after insert. direction, method and fallback_reason go into the event_log payload (K07 words). */
export interface StoredEvent {
  event_id: Uuid; staff_ref: Uuid; branch_ref: Uuid; post_ref: Uuid; schedule_ref: Uuid | null; effective_at: Instant;
  direction?: number; method?: number; fallback_reason?: number;
}

const key = (kind: number, event_id: Uuid) => `sync:${kind}:${event_id}`;

// Steps 6 to 8. Exported so the media-arrival job can finish an event that waited in 2002.
export async function settleCheck(deps: SyncDeps, tx: Tx, ev: StoredEvent, server_now: Instant): Promise<{ to: 2003 | 2004; reasons: number[] }> {
  const g = await deps.evaluate(tx, ev.event_id);
  const to = g.check_result === CHECK_RESULT.pass ? S.accepted : S.pending_approval;
  await deps.store.applyCheck(tx, { event_id: ev.event_id, group_c: g, to_state: to });
  const sys = await deps.systemActor(tx, 'sync');
  await appendAudit(tx, { entity_type: PLACE, entity_id: ev.event_id, actor_id: sys, actor_role: 'system',
    via: 'check', reason_code: to === S.accepted ? AUDIT_REASON.check_pass : AUDIT_REASON.check_fail, ...(g.note ? { reason_text: g.note } : {}),
    from_state: S.received, to_state: to, source_event_id: ev.event_id });
  await appendEventLog(tx, { kind: to === S.accepted ? SYNC_EVENT_KIND.accepted : SYNC_EVENT_KIND.needs_approval, entity_type: PLACE,
    entity_id: ev.event_id, actor_id: sys, staff_ref: ev.staff_ref, branch_ref: ev.branch_ref, post_ref: ev.post_ref,
    payload: { state: to, reasons: g.check_reasons, direction: ev.direction, method: ev.method, fallback_reason: ev.fallback_reason } });
  const ref = { source_ref: ev.event_id, staff_ref: ev.staff_ref, branch_ref: ev.branch_ref, post_ref: ev.post_ref,
                schedule_ref: ev.schedule_ref, raised_at: server_now };
  if (to === S.pending_approval) await deps.raiseException(tx, { ...ref, kind: EXCEPTION_KIND.failed_check, idempotency_key: key(EXCEPTION_KIND.failed_check, ev.event_id) });

  // step 7: late = past the cut. Stored and checked as normal; it becomes an adjustment and a closed day or exported period never changes.
  const late = lateDisposition(await deps.closedDay(tx, { effective_at: ev.effective_at, post_ref: ev.post_ref, schedule_ref: ev.schedule_ref }));
  if (late.raise_kind_5) {
    await deps.raiseException(tx, { ...ref, kind: EXCEPTION_KIND.late_sync_after_close, idempotency_key: key(EXCEPTION_KIND.late_sync_after_close, ev.event_id) });
    await appendAudit(tx, { entity_type: PLACE, entity_id: ev.event_id, actor_id: sys, actor_role: 'system', via: 'sync',
      reason_code: AUDIT_REASON.late_after_close,
      reason_text: late.cut === 'export' ? 'event arrived after the period was exported' : 'event arrived after day close',
      changed_fields: { disposition: { old: null, new: late.disposition } }, source_event_id: ev.event_id });
    await appendEventLog(tx, { kind: SYNC_EVENT_KIND.adjustment, entity_type: PLACE, entity_id: ev.event_id, actor_id: sys,
      staff_ref: ev.staff_ref, branch_ref: ev.branch_ref, post_ref: ev.post_ref, payload: { cut: late.cut } });
  }
  // step 8: recompute only when the day is still open (defect D6)
  if (to === S.accepted && late.recompute) await deps.recompute(tx, { staff_ref: ev.staff_ref, effective_at: ev.effective_at });
  return { to, reasons: g.check_reasons };
}

async function processOne(
  deps: SyncDeps, tx: Tx,
  c: { device_ref: Uuid; staff_ref: Uuid; device_sent_at: Instant; server_now: Instant; schema_version: number; settings: SyncSettings },
  raw: any,
): Promise<{ result: EventResult; media?: Uuid }> {
  const bad = structuralError(raw);
  if (bad) return { result: { event_id: raw?.event_id ?? null, status: 'rejected_invalid', state: null, code: bad } };

  await tx.query('select pg_advisory_xact_lock(hashtextextended($1::text, 0))', [`staff:${c.staff_ref}`]);
  const post = await deps.postBranch(tx, raw.post_ref);
  if (!post) return { result: { event_id: raw.event_id, status: 'rejected_invalid', state: null, code: 'unknown_post' } };
  const hash = payloadHash(raw);
  const ref = { source_ref: raw.event_id as Uuid, staff_ref: c.staff_ref, branch_ref: post.branch_ref, post_ref: raw.post_ref as Uuid,
                schedule_ref: (raw.schedule_ref ?? null) as Uuid | null, raised_at: c.server_now };

  const byId = await deps.store.byEventId(tx, raw.event_id);
  const seqSeen = !byId && await deps.store.seqSeen(tx, { device_ref: c.device_ref, device_seq: raw.device_seq });
  const d = decideDedup(byId, seqSeen, hash);
  // K16: same event_id keeps the stored punch (the resend is never stored: nothing to link); same seq keeps the first punch under that seq.
  const conflict = async () => deps.raiseException(tx, { ...ref, kind: EXCEPTION_KIND.sync_conflict, idempotency_key: key(EXCEPTION_KIND.sync_conflict, raw.event_id),
    ...(byId ? { kept_event_ref: raw.event_id as Uuid, superseded_event_ref: null }
             : { kept_event_ref: await firstEventForSeq(tx, { device_ref: c.device_ref, device_seq: raw.device_seq, other_than: raw.event_id }),
                 superseded_event_ref: raw.event_id as Uuid }) });

  if (d.kind === 'duplicate') {                                    // step 2: first write wins. The raise is idempotent, so a retry adds nothing.
    if (d.raise_conflict) await conflict();
    return { result: { event_id: raw.event_id, status: STATE_STATUS[byId!.state], state: byId!.state,
                       duplicate: true, reasons: byId!.check_reasons } };
  }

  // step 4: stamp group B. Tolerance unset or no device_sent_at: the phone clock cannot be trusted. Flag it, do not adjust.
  const tol = c.settings.clock_skew_tolerance_ms;
  const clk = tol === null || !c.device_sent_at
    ? { clock_offset_ms: null, clock_skew: true, effective_at: raw.occurred_at as Instant }
    : stampClock({ origin: ORIGIN.device, occurred_at: raw.occurred_at, device_sent_at: c.device_sent_at, server_now: c.server_now, tolerance_ms: tol });
  const role = await deps.staffRole(tx, { staff_ref: c.staff_ref, at: clk.effective_at });
  const geo = raw.geo ?? null;
  const row: ReceivedRow = {
    event_id: raw.event_id, schema_version: c.schema_version, origin: ORIGIN.device, staff_ref: c.staff_ref, created_by: c.staff_ref,
    device_ref: c.device_ref, device_seq: raw.device_seq, direction: raw.direction, occurred_at: raw.occurred_at,
    assignment_ref: raw.assignment_ref ?? null, schedule_ref: raw.schedule_ref ?? null, branch_ref: post.branch_ref, post_ref: raw.post_ref,
    off_plan_reason: raw.off_plan_reason ?? null,
    lat_e6: geo?.lat_e6 ?? null, lng_e6: geo?.lng_e6 ?? null, accuracy_m: geo?.accuracy_m ?? null, geo_fixed_at: geo?.fixed_at ?? null,
    method: raw.method, fallback_reason: raw.fallback_reason ?? 0, pin_result: raw.pin_result ?? null,
    selfie_media_ref: raw.selfie_media_ref ?? null, mock_location: raw.mock_location ?? false, integrity: raw.integrity ?? 3,
    offline: raw.offline, sync_attempts: raw.sync_attempts ?? 0, received_at: c.server_now,
    clock_offset_ms: clk.clock_offset_ms, clock_skew: clk.clock_skew, effective_at: clk.effective_at,
    role_ref: role.role_ref, role_type: role.role_type, payload_hash: hash, state: S.received,
  };
  // step 5: insert at 2002 + history (actor sync, reason 2) + event log
  await deps.store.insertReceived(tx, row);
  const sync = await deps.systemActor(tx, 'sync');
  await appendAudit(tx, { entity_type: PLACE, entity_id: raw.event_id, actor_id: sync, actor_role: 'system', via: 'sync',
    reason_code: AUDIT_REASON.sync_receive, from_state: null, to_state: S.received, source_event_id: raw.event_id });
  await appendEventLog(tx, { kind: SYNC_EVENT_KIND.received, entity_type: PLACE, entity_id: raw.event_id, actor_id: sync,
    staff_ref: c.staff_ref, branch_ref: post.branch_ref, post_ref: raw.post_ref, payload: { direction: raw.direction, state: S.received } });
  if (d.raise_conflict) await conflict();

  // step 6: wait for media, else run the check
  if (raw.selfie_media_ref && !(await deps.mediaPresent(tx, raw.selfie_media_ref))) {
    return { result: { event_id: raw.event_id, status: 'received_awaiting_media', state: S.received, duplicate: false, reasons: [] },
             media: raw.selfie_media_ref };
  }
  const out = await settleCheck(deps, tx, { event_id: raw.event_id, staff_ref: c.staff_ref, branch_ref: post.branch_ref,
    post_ref: raw.post_ref, schedule_ref: row.schedule_ref, effective_at: clk.effective_at,
    direction: row.direction, method: row.method, fallback_reason: row.fallback_reason }, c.server_now);
  return { result: { event_id: raw.event_id, status: out.to === S.accepted ? 'accepted' : 'pending_approval',
                     state: out.to, duplicate: false, reasons: out.reasons } };
}

export async function processBatch(deps: SyncDeps, auth: { device_ref: Uuid; staff_ref: Uuid }, b: SyncBatch): Promise<SyncResponse> {
  const server_now = deps.now();
  // Rule 12 item 41: every sync is contact, even an empty batch. Its own transaction, so a failed event never undoes it.
  await deps.withTx(tx => touchDevice(tx, auth.device_ref, server_now));
  const settings = await deps.withTx(tx => deps.loadSettings(tx, server_now));
  const results: EventResult[] = [];
  const media_needed: Uuid[] = [];
  const max = settings.sync_batch_max;
  const events = [...(b.events ?? [])].sort((x, y) => (x?.device_seq ?? 0) - (y?.device_seq ?? 0));
  const take = max === null ? events : events.slice(0, max);       // the rest are not answered; the device resends them

  for (const raw of take) {
    if (b.device_ref !== auth.device_ref) {                        // structural: device_ref must match the token
      results.push({ event_id: raw?.event_id ?? null, status: 'rejected_invalid', state: null, code: 'device_mismatch' });
      continue;
    }
    try {
      const out = await deps.withTx(tx => processOne(deps, tx,
        { device_ref: auth.device_ref, staff_ref: auth.staff_ref, device_sent_at: b.device_sent_at,
          server_now, schema_version: b.schema_version, settings }, raw));
      results.push(out.result);
      if (out.media) media_needed.push(out.media);
    } catch (err) {
      // One failed event never fails the batch. The transaction rolled back, so nothing half-written stays.
      const code = dbRefusalCode(err);
      if (code) results.push({ event_id: raw?.event_id ?? null, status: 'rejected_invalid', state: null, code });   // can never be stored: park it
      else console.error('sync: event failed', raw?.event_id, safeError(err));   // never the failing row: it holds coordinates                                                 // transient: no result, the device retries
    }
  }

  // shortcut: scans this device's whole history; fine at pilot scale, store last_ack on the device row to upgrade.
  const seqs = await deps.withTx(tx => deps.store.deviceSeqs(tx, auth.device_ref));
  return { server_now, results, ack_through_seq: ackThrough(0, seqs), media_needed };
}
