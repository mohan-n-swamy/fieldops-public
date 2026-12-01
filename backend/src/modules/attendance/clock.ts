// Clock stamp of group B (lld 3.1). Pure: no clock read, no I/O (A1). C02 creates it (rule 12 item 2); C06 re-exports and tests it.
// This file imports nothing.
export type Instant = string; // RFC 3339 UTC (E4)

/**
 * lld 3.1: clock_offset_ms = server_now - device_sent_at. Within tolerance: no skew, effective_at = occurred_at.
 * Beyond it: clock_skew and effective_at = occurred_at + offset (check reason 8 follows from clock_skew).
 * Origin 2 (a correction): effective_at = occurred_at, no offset, no skew.
 */
export function stampClock(a: { origin: 1 | 2; occurred_at: Instant; device_sent_at: Instant; server_now: Instant; tolerance_ms: number }):
  { clock_offset_ms: number | null; clock_skew: boolean; effective_at: Instant } {
  if (a.origin === 2) return { clock_offset_ms: null, clock_skew: false, effective_at: a.occurred_at };
  const offset = Date.parse(a.server_now) - Date.parse(a.device_sent_at);
  if (!Number.isFinite(offset)) throw new Error('stampClock: server_now and device_sent_at must be RFC 3339 instants');
  if (Math.abs(offset) <= a.tolerance_ms) return { clock_offset_ms: offset, clock_skew: false, effective_at: a.occurred_at };
  return { clock_offset_ms: offset, clock_skew: true, effective_at: new Date(Date.parse(a.occurred_at) + offset).toISOString() };
}
