import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { payloadHash, decideDedup, lateDisposition, ackThrough, mediaWaitExpired, structuralError, dbRefusalCode } from '../src/modules/history/reconcile';
import { validateAudit } from '../src/modules/platform/audit';
import { validateEventLog, EVENT_KIND_PATTERN } from '../src/modules/platform/eventlog';
import { EVENT_KINDS, eventWord } from '../src/modules/platform/eventkinds';
import { SYNC_EVENT_KIND } from '../src/modules/history/types';

const aud = { entity_type: 20, entity_id: 'e', actor_id: 'a', actor_role: 'system' as const, via: 'sync' };
// Test input only. A valid device event; each structural test breaks one field.
const good = () => ({ event_id: randomUUID(), device_seq: 1, direction: 1, occurred_at: '2026-11-12T03:29:40Z', post_ref: randomUUID(),
  method: 1, offline: false });

describe('dedup', () => {
  const h = payloadHash({ a: 1 });
  it('new event inserts, no conflict', () => {
    expect(decideDedup(null, false, h)).toEqual({ kind: 'insert', raise_conflict: false });
  });
  it('same id same hash is a quiet duplicate', () => {
    expect(decideDedup({ payload_hash: h }, false, h)).toEqual({ kind: 'duplicate', raise_conflict: false });
  });
  it('same id different hash is a duplicate plus conflict', () => {
    expect(decideDedup({ payload_hash: payloadHash({ a: 2 }) }, false, h)).toEqual({ kind: 'duplicate', raise_conflict: true });
  });
  it('same seq under another id inserts and raises conflict', () => {
    expect(decideDedup(null, true, h)).toEqual({ kind: 'insert', raise_conflict: true });
  });
});

describe('payloadHash', () => {
  it('ignores key order and sync_attempts', () => {
    expect(payloadHash({ a: 1, b: { c: 2, d: 3 }, sync_attempts: 1 }).equals(payloadHash({ b: { d: 3, c: 2 }, a: 1, sync_attempts: 9 }))).toBe(true);
  });
  it('changes when a value changes', () => {
    expect(payloadHash({ a: 1 }).equals(payloadHash({ a: 2 }))).toBe(false);
  });
  it('hashes an unknown future field', () => {
    expect(payloadHash({ a: 1, future: 1 }).equals(payloadHash({ a: 1 }))).toBe(false);
  });
});

describe('late rule: past the cut is an adjustment', () => {
  it('open day is normal and recomputes', () => {
    expect(lateDisposition({ day_closed: false, period_exported: false })).toEqual({ disposition: 'normal', cut: null, raise_kind_5: false, recompute: true });
  });
  it('closed day is an adjustment and never recomputes', () => {
    expect(lateDisposition({ day_closed: true, period_exported: false })).toEqual({ disposition: 'adjustment', cut: 'day_close', raise_kind_5: true, recompute: false });
  });
  it('exported period is an adjustment and never recomputes', () => {
    expect(lateDisposition({ day_closed: true, period_exported: true })).toEqual({ disposition: 'adjustment', cut: 'export', raise_kind_5: true, recompute: false });
  });
});

describe('audit and event log validation', () => {
  it('reason 5 without text throws', () => { expect(() => validateAudit({ ...aud, reason_code: 5 })).toThrow(/reason_text required/); });
  it('reason 14 with text passes', () => { expect(() => validateAudit({ ...aud, reason_code: 14, reason_text: 'x' })).not.toThrow(); });
  it('reason 2 without text passes', () => { expect(() => validateAudit({ ...aud, reason_code: 2 })).not.toThrow(); });
  it('reason 13 (retention) without text passes, as the table CHECK allows', () => { expect(() => validateAudit({ ...aud, reason_code: 13 })).not.toThrow(); });
  it('event kind must be dotted lower case', () => {
    expect(() => validateEventLog({ kind: 'Attendance', entity_type: 20, entity_id: 'e', actor_id: 'a' })).toThrow(/bad kind/);
    expect(() => validateEventLog({ kind: 'attendance.accepted', entity_type: 20, entity_id: 'e', actor_id: 'a' })).not.toThrow();
  });
});

describe('ack and media wait', () => {
  it('ack runs through contiguous seqs', () => { expect(ackThrough(0, [1, 2, 3])).toBe(3); });
  it('ack stops at a gap', () => { expect(ackThrough(0, [1, 2, 4, 5])).toBe(2); });
  it('media wait expires after the budget', () => { expect(mediaWaitExpired('2026-11-12T03:00:00Z', '2026-11-12T03:01:00Z', 30)).toBe(true); });
  it('media wait with no budget never expires', () => { expect(mediaWaitExpired('2026-11-12T03:00:00Z', '2026-11-13T03:00:00Z', null)).toBe(false); });
});

describe('structuralError: nothing the database would refuse gets past step 1', () => {
  it('a good event passes', () => { expect(structuralError(good())).toBeNull(); });
  it('break directions 3 and 4 pass', () => {
    expect(structuralError({ ...good(), direction: 3 })).toBeNull();
    expect(structuralError({ ...good(), direction: 4 })).toBeNull();
  });
  it.each([
    ['bad_event_id', { event_id: 'x' }], ['bad_direction', { direction: 5 }], ['bad_occurred_at', { occurred_at: 'yesterday' }],
    ['bad_post_ref', { post_ref: null }], ['bad_device_seq', { device_seq: 0 }], ['bad_method', { method: 3 }],
    ['bad_offline', { offline: 'no' }], ['bad_selfie_ref', { method: 2 }], ['bad_schedule_ref', { schedule_ref: 'x' }],
    ['bad_assignment_ref', { assignment_ref: 7 }], ['bad_fallback_reason', { fallback_reason: 9 }], ['bad_integrity', { integrity: 0 }],
    ['bad_geo', { geo: { lat_e6: 91_000_000, lng_e6: 0, accuracy_m: 5, fixed_at: '2026-11-12T03:29:40Z' } }],
  ])('%s', (code, patch) => { expect(structuralError({ ...good(), ...patch })).toBe(code); });
  it('null is bad_event_id', () => { expect(structuralError(null)).toBe('bad_event_id'); });
});

describe('event kinds and their words (K07)', () => {
  const kinds = Object.keys(EVENT_KINDS);
  it('every listed kind passes the event_log kind pattern', () => { expect(kinds.every(k => EVENT_KIND_PATTERN.test(k))).toBe(true); });
  it('every kind the sync and the day ledger write is listed as written in slice 1', () => {
    const written = [...Object.values(SYNC_EVENT_KIND), 'exception.created', 'exception.moved', 'day_close.created', 'day_close.moved'];
    expect(written.every(k => (EVENT_KINDS as Record<string, { written_in_s1: boolean }>)[k]?.written_in_s1 === true)).toBe(true);
    expect(kinds.filter(k => !EVENT_KINDS[k as keyof typeof EVENT_KINDS].written_in_s1).sort())
      .toEqual(['geo.back_in_area', 'geo.left_area', 'incident.reported', 'presence.offline', 'task.done']);
  });
  it('an accepted punch is named by its direction, and a face fallback check-in says PIN', () => {
    expect(eventWord('attendance.accepted', { direction: 1, fallback_reason: 0 })).toBe('Check-in');
    expect(eventWord('attendance.accepted', { direction: 1, fallback_reason: 1 })).toBe('Check-in with PIN');
    expect(eventWord('attendance.accepted', { direction: 1, fallback_reason: 4 })).toBe('Check-in');
    expect([2, 3, 4].map(direction => eventWord('attendance.accepted', { direction }))).toEqual(['Check-out', 'Break started', 'Break ended']);
  });
  it('an accepted punch with no direction in its payload keeps the list word', () => {
    expect(eventWord('attendance.accepted', {})).toBe('Punch counted');
    expect(eventWord('attendance.accepted', null)).toBe('Punch counted');
  });
  it('other kinds show their list word; an unlisted kind shows its own name', () => {
    expect(eventWord('attendance.needs_approval', { direction: 1 })).toBe('Punch held for review');
    expect(eventWord('day_close.moved', {})).toBe('Day close updated');
    expect(eventWord('staff.changed', {})).toBe('staff.changed');
  });
});

describe('dbRefusalCode', () => {
  it('foreign key is unknown_ref', () => { expect(dbRefusalCode({ code: '23503' })).toBe('unknown_ref'); });
  it('check violation is db_refused', () => { expect(dbRefusalCode({ code: '23514' })).toBe('db_refused'); });
  it('connection or deadlock errors are transient', () => {
    expect(dbRefusalCode({ code: '40P01' })).toBeNull();
    expect(dbRefusalCode(new Error('ECONNRESET'))).toBeNull();
  });
});
