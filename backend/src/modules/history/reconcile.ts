// Pure reconciliation rules (A1). No database, no clock.
import { createHash } from 'node:crypto';
import { DIRECTION, METHOD, FALLBACK_REASON, INTEGRITY } from '../../shared/state-codes';

export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return '[' + v.map(canonicalJson).join(',') + ']';
  if (v !== null && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return '{' + Object.keys(o).filter(k => o[k] !== undefined).sort()
      .map(k => JSON.stringify(k) + ':' + canonicalJson(o[k])).join(',') + '}';
  }
  return JSON.stringify(v);
}

// Defect D2: sync_attempts rises on every resend, so it is NOT hashed. Unknown future fields ARE hashed.
export function payloadHash(p: Record<string, unknown>): Buffer {
  const { sync_attempts: _omit, ...rest } = p;
  return createHash('sha256').update(canonicalJson(rest)).digest();
}

// lld 9.2 steps 2 and 3. First write wins; nothing is deleted.
export type DedupAction =
  | { kind: 'duplicate'; raise_conflict: boolean }   // same event_id: return the stored status
  | { kind: 'insert'; raise_conflict: boolean };     // new row; conflict when the seq was seen under another id
export function decideDedup(
  byId: { payload_hash: Buffer } | null,
  seqSeenUnderOtherId: boolean,
  incomingHash: Buffer,
): DedupAction {
  if (byId) return { kind: 'duplicate', raise_conflict: !byId.payload_hash.equals(incomingHash) };
  return { kind: 'insert', raise_conflict: seqSeenUnderOtherId };
}

// Late rule (architecture 4.4, lld 9.2 step 7, defect D6). Past the cut, the event is an ADJUSTMENT:
// stored and checked as normal, a kind 5 exception is raised, and the closed day or exported period is never recomputed.
// The cut is the day close (4303) or the export of its period, whichever applies; export wins when both do.
export type Disposition = 'normal' | 'adjustment';
export function lateDisposition(d: { day_closed: boolean; period_exported: boolean }): {
  disposition: Disposition; cut: 'export' | 'day_close' | null; raise_kind_5: boolean; recompute: boolean;
} {
  if (d.period_exported) return { disposition: 'adjustment', cut: 'export', raise_kind_5: true, recompute: false };
  if (d.day_closed)      return { disposition: 'adjustment', cut: 'day_close', raise_kind_5: true, recompute: false };
  return { disposition: 'normal', cut: null, raise_kind_5: false, recompute: true };
}

// lld 9.3: highest seq such that every seq from lastAck+1 up to it is stored. A gap stops it.
export function ackThrough(lastAck: number, storedSeqs: number[]): number {
  const s = new Set(storedSeqs);
  let n = lastAck;
  while (s.has(n + 1)) n++;
  return n;
}

// lld 6: after the budget the check runs anyway with face = unavailable. Budget unset = keep waiting.
// Open setting key media_wait_budget_s. A job in the media module calls this, then settleCheck() in service.ts.
export function mediaWaitExpired(received_at: string, now: string, budget_s: number | null): boolean {
  if (budget_s === null) return false;
  return Date.parse(now) - Date.parse(received_at) >= budget_s * 1000;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const isUuid = (v: unknown) => typeof v === 'string' && UUID.test(v);
const isInstant = (v: unknown) => typeof v === 'string' && INSTANT.test(v) && !Number.isNaN(Date.parse(v));
const absent = (v: unknown) => v === undefined || v === null;
const inRange = (v: unknown, lo: number, hi: number) => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;

// lld 9.2 step 1 plus defect D5: reject anything the database would refuse (C01 CHECKs and NOT NULLs).
// This is the only structural reject. An unknown post or other foreign key is mapped from the database error (dbRefusalCode).
export function structuralError(e: any): string | null {
  if (!e || !isUuid(e.event_id)) return 'bad_event_id';
  if (!Object.values(DIRECTION).includes(e.direction)) return 'bad_direction';
  if (!isInstant(e.occurred_at)) return 'bad_occurred_at';
  if (!isUuid(e.post_ref)) return 'bad_post_ref';
  if (!Number.isSafeInteger(e.device_seq) || e.device_seq < 1) return 'bad_device_seq';
  if (!Object.values(METHOD).includes(e.method)) return 'bad_method';
  if (typeof e.offline !== 'boolean') return 'bad_offline';
  if (e.method === METHOD.face && !isUuid(e.selfie_media_ref)) return 'bad_selfie_ref';
  if (!absent(e.selfie_media_ref) && !isUuid(e.selfie_media_ref)) return 'bad_selfie_ref';
  if (!absent(e.assignment_ref) && !isUuid(e.assignment_ref)) return 'bad_assignment_ref';
  if (!absent(e.schedule_ref) && !isUuid(e.schedule_ref)) return 'bad_schedule_ref';
  if (!absent(e.off_plan_reason) && typeof e.off_plan_reason !== 'string') return 'bad_off_plan_reason';
  if (!absent(e.fallback_reason) && !inRange(e.fallback_reason, FALLBACK_REASON.none, FALLBACK_REASON.role_exempt)) return 'bad_fallback_reason';
  if (!absent(e.integrity) && !inRange(e.integrity, INTEGRITY.trusted, INTEGRITY.unknown)) return 'bad_integrity';
  if (!absent(e.mock_location) && typeof e.mock_location !== 'boolean') return 'bad_mock_location';
  if (!absent(e.geo)) {
    const g = e.geo;
    if (typeof g !== 'object' || !inRange(g.lat_e6, -90_000_000, 90_000_000) || !inRange(g.lng_e6, -180_000_000, 180_000_000)
        || (!absent(g.accuracy_m) && !inRange(g.accuracy_m, 0, 2_000_000_000)) || (!absent(g.fixed_at) && !isInstant(g.fixed_at))) return 'bad_geo';
  }
  return null;
}

// Database errors that mean "this event can never be stored". They become rejected_invalid (parked on the phone),
// not a silent retry loop. Anything else (connection, deadlock, timeout) is transient: no result, the device retries.
export function dbRefusalCode(err: unknown): string | null {
  const c = (err as { code?: string } | null)?.code;
  if (c === '23503') return 'unknown_ref';                                  // foreign key: assignment or schedule not found
  if (c === '23514' || c === '22P02' || c === '22003' || c === '22007' || c === '22008') return 'db_refused';  // check, bad text, range, date
  return null;
}
