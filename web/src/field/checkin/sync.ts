import { SCHEMA_VERSION } from '@backend/shared/attendance-event';
import type { Uuid } from '@backend/shared/attendance-event';
import { ATTENDANCE_EVENT_STATE } from '@backend/shared/state-codes';
import { nextDelayMs, statusAfterResult } from '../outbox/outboxRules';
import type { LastResult, Ports, SyncResponse, SyncResult } from './types';

const UNRESOLVED: number[] = [ATTENDANCE_EVENT_STATE.received, ATTENDANCE_EVENT_STATE.pending_approval];

export type SyncOutcome =
  | { status: 'idle' }
  | { status: 'setting_missing'; missing: string[] }
  | { status: 'auth_required' }
  | { status: 'retry_later'; reason: 'network' | 'server_error'; next_delay_ms: number | null }
  | { status: 'sent'; sent: number; moved: number; parked: number; ack_through_seq: number; remaining: number };

function toLast(r: SyncResult): LastResult {
  return { status: r.status, state: r.state ?? null, reasons: r.reasons ?? [], ...(r.code ? { code: r.code } : {}) };
}

export async function syncOnce(p: Ports): Promise<SyncOutcome> {
  const s = await p.settings.load();
  if (!Number.isInteger(s.sync_batch_max) || (s.sync_batch_max as number) < 1) return { status: 'setting_missing', missing: ['sync_batch_max'] };
  const rows = await p.outbox.list();
  const waiting = rows.filter(r => r.status === 'pending' || r.status === 'inflight').sort((a, b) => a.device_seq - b.device_seq);
  if (waiting.length === 0) return { status: 'idle' };
  const batch = waiting.slice(0, s.sync_batch_max as number);
  // acked before this sync, and no longer waiting on anyone: safe to drop after this sync succeeds (lld 9.4)
  const prune = rows.filter(r => r.status === 'acked' && !(r.last_result && UNRESOLVED.includes(r.last_result.state ?? 0))).map(r => r.event_id);

  const maxAttempts = Math.max(...batch.map(r => r.attempts + 1));
  for (const r of batch) await p.outbox.setStatus(r.event_id, 'inflight', { attempts: r.attempts + 1 });
  const revert = async () => { for (const r of batch) await p.outbox.setStatus(r.event_id, 'pending'); };
  const fails = await p.device.pinFailures();

  let res: { status: number; json: unknown };
  try {
    res = await p.http.post('/v1/sync', {
      device_ref: p.device.device_ref(), device_sent_at: p.now().toISOString(), schema_version: SCHEMA_VERSION,
      pin_failures_since_last: fails, events: batch.map(r => r.payload),   // payload goes out exactly as stored: its hash must not change on retry
    });
  } catch {
    await revert();
    return { status: 'retry_later', reason: 'network', next_delay_ms: nextDelayMs(maxAttempts - 1, s.sync_backoff_ms ?? null) };
  }
  if (res.status === 401) { await revert(); return { status: 'auth_required' }; }
  if (res.status !== 200) {
    await revert();
    return { status: 'retry_later', reason: 'server_error', next_delay_ms: nextDelayMs(maxAttempts - 1, s.sync_backoff_ms ?? null) };
  }

  const body = res.json as SyncResponse;
  if (!body || !Array.isArray(body.results)) {     // a 200 that is not our API (captive portal, proxy): treat as a failed try
    await revert();
    return { status: 'retry_later', reason: 'server_error', next_delay_ms: nextDelayMs(maxAttempts - 1, s.sync_backoff_ms ?? null) };
  }
  const byId = new Map<Uuid, SyncResult>(body.results.map(x => [x.event_id, x]));
  let moved = 0, parked = 0;
  for (const r of batch) {
    const x = byId.get(r.event_id);
    if (!x) { await p.outbox.setStatus(r.event_id, 'pending'); continue; }      // server said nothing: resend, same event_id
    moved++;
    const next = statusAfterResult(x);                 // C02 outboxRules: every status but rejected_invalid is an ack (lld 9.4)
    if (next === 'parked') parked++;
    await p.outbox.setStatus(r.event_id, next, { last_result: toLast(x) });
  }
  await p.device.consumePinFailures(fails);
  // a later stored event retires an older row that was still waiting on a manager or media
  const retired = (await p.outbox.list())
    .filter(r => r.status === 'acked' && r.last_result !== null && UNRESOLVED.includes(r.last_result.state ?? 0) && r.device_seq < body.ack_through_seq)
    .map(r => r.event_id);
  const drop = [...new Set([...prune, ...retired])];
  if (drop.length) await p.outbox.remove(drop);
  return { status: 'sent', sent: batch.length, moved, parked, ack_through_seq: body.ack_through_seq, remaining: waiting.length - moved };
}

// Send until the queue is empty or something stops it. Stops if a pass moved nothing (no endless loop).
export async function syncAll(p: Ports): Promise<SyncOutcome> {
  let last: SyncOutcome = { status: 'idle' };
  for (;;) {
    const o = await syncOnce(p);
    if (o.status === 'idle') return last;
    if (o.status !== 'sent') return o;
    last = o;
    if (o.remaining === 0 || o.moved === 0) return o;
  }
}

export type MediaOutcome = { status: 'idle' } | { status: 'auth_required' } | { status: 'retry_later' } | { status: 'done'; uploaded: number; parked: number };

// Selfie upload (E07). Runs after events. A hash mismatch or a missing file parks the media for support.
export async function uploadMedia(p: Ports): Promise<MediaOutcome> {
  const todo = (await p.outbox.listMedia()).filter(m => m.status === 'pending' || m.status === 'inflight');
  if (todo.length === 0) return { status: 'idle' };
  let uploaded = 0, parked = 0;
  for (const m of todo) {
    const bytes = await p.files.read(m.path);
    const local = bytes ? await p.files.sha256(m.path) : null;
    if (!bytes || local !== m.sha256) { await p.outbox.setMediaStatus(m.media_id, 'parked', m.attempts + 1); parked++; continue; }
    await p.outbox.setMediaStatus(m.media_id, 'inflight', m.attempts + 1);
    let res: { status: number; json: unknown };
    try { res = await p.http.put(`/v1/media/${m.media_id}`, bytes, { 'X-Content-SHA256': m.sha256 }); }
    catch { await p.outbox.setMediaStatus(m.media_id, 'pending'); return { status: 'retry_later' }; }
    if (res.status === 401) { await p.outbox.setMediaStatus(m.media_id, 'pending'); return { status: 'auth_required' }; }
    if (res.status !== 200) { await p.outbox.setMediaStatus(m.media_id, 'pending'); return { status: 'retry_later' }; }
    if ((res.json as { matches?: boolean }).matches === true) {
      await p.files.remove(m.path); await p.outbox.removeMedia(m.media_id); uploaded++;
    } else { await p.outbox.setMediaStatus(m.media_id, 'parked'); parked++; }
  }
  return { status: 'done', uploaded, parked };
}

export async function runSync(p: Ports): Promise<{ events: SyncOutcome; media: MediaOutcome }> {
  const events = await syncAll(p);
  if (events.status === 'auth_required' || events.status === 'setting_missing') return { events, media: { status: 'idle' } };
  return { events, media: await uploadMedia(p) };
}
