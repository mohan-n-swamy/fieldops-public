import { describe, expect, it } from 'vitest';
import { ATTENDANCE_EVENT_STATE as ES } from '@backend/shared/state-codes';
import { punchUnsettled, reviewLine, syncStatus } from '../status';
import { U, row } from './kit';

const acked = (seq: number, state: number) => row(seq, 1, { status: 'acked', last_result: { status: state === ES.accepted ? 'accepted' : 'pending_approval', state, reasons: state === ES.pending_approval ? [1] : [] } });
const m = (status: 'pending' | 'parked') => ({ media_id: U(60), event_id: U(1042), path: 'p', sha256: 'a', attempts: 0, status });

describe('syncStatus', () => {
  it('empty queue is all_synced', () => expect(syncStatus([], []).headline).toBe('all_synced'));
  it('a pending row is waiting_to_send and shows as queued with state 2001', () => {
    const s = syncStatus([row(42, 1)], []);
    expect(s.headline).toBe('waiting_to_send');
    expect(s.items[0]).toMatchObject({ label: 'queued', state: ES.queued });
  });
  it('an inflight row shows as sending', () => expect(syncStatus([row(42, 1, { status: 'inflight' })], []).items[0]!.label).toBe('sending'));
  it('a counted row leaves the list but is still counted', () => {
    const s = syncStatus([acked(42, ES.accepted)], []);
    expect(s.items).toHaveLength(0);
    expect(s.counts.acked).toBe(1);
    expect(s.headline).toBe('all_synced');
  });
  it('a row at 2003 shows held_for_review with its reason codes and sets the headline', () => {
    const s = syncStatus([acked(42, ES.pending_approval)], []);
    expect(s.items[0]).toMatchObject({ label: 'held_for_review', state: ES.pending_approval, reasons: [1] });
    expect(s.headline).toBe('waiting_for_manager');
  });
  it('a row at 2002 shows sent', () => {
    const r = row(42, 1, { status: 'acked', last_result: { status: 'received_awaiting_media', state: ES.received, reasons: [] } });
    expect(syncStatus([r], []).items[0]!.label).toBe('sent');
  });
  it('a parked row is refused, needs support and keeps its code', () => {
    const s = syncStatus([row(42, 1, { status: 'parked', last_result: { status: 'rejected_invalid', state: null, reasons: [], code: 'bad_direction' } })], []);
    expect(s.headline).toBe('needs_support');
    expect(s.items[0]).toMatchObject({ label: 'refused', code: 'bad_direction' });
  });
  it('parked media needs support; waiting media is waiting_to_send', () => {
    expect(syncStatus([], [m('parked')]).headline).toBe('needs_support');
    expect(syncStatus([], [m('pending')]).headline).toBe('waiting_to_send');
  });
  it('needs_support outranks waiting_to_send', () => {
    expect(syncStatus([row(42, 1), row(43, 1, { status: 'parked' })], []).headline).toBe('needs_support');
  });
});

describe('reviewLine (Today, Check-in review)', () => {
  const rec = row(42, 1, { status: 'acked', last_result: { status: 'received_awaiting_media', state: ES.received, reasons: [] } });
  it('is Clear only with nothing held and nothing received', () => {
    expect(reviewLine([]).state).toBe('Clear');
    expect(reviewLine(syncStatus([acked(42, ES.accepted)], []).items).state).toBe('Clear');
  });
  it('a held punch (2003) reads Held, waiting for a supervisor', () => {
    const r = reviewLine(syncStatus([acked(42, ES.pending_approval)], []).items);
    expect(r).toMatchObject({ state: 'Held', tone: 'warning' });
    expect(r.why).toMatch(/waiting for a supervisor/);
  });
  it('a punch still received (2002) is never Clear', () => {
    expect(reviewLine(syncStatus([rec], []).items)).toMatchObject({ state: 'Waiting', tone: 'warning' });
  });
});

describe('punchUnsettled', () => {
  it('is false when nothing waits', () => expect(punchUnsettled(syncStatus([], []))).toBe(false));
  it('is true while a punch is held (2003) and false once the office decides it (2004)', () => {
    expect(punchUnsettled(syncStatus([acked(42, ES.pending_approval)], []))).toBe(true);
    expect(punchUnsettled(syncStatus([acked(42, ES.accepted)], []))).toBe(false);
  });
  it('is true while a photo waits', () => {
    expect(punchUnsettled(syncStatus([], [{ media_id: 'm', status: 'pending' } as never]))).toBe(true);
  });
});
