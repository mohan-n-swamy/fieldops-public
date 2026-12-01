import { describe, it, expect } from 'vitest';
import { nextSeq, statusAfterResult, nextDelayMs, phoneSyncLabel, PHONE_SYNC_WORD } from '../outboxRules';

describe('nextSeq', () => {
  it('starts at 1', () => { expect(nextSeq(null, null)).toBe(1); });
  it('takes the larger store, so a crash never reuses a number', () => { expect(nextSeq(41, 42)).toBe(43); });
  it('secure store ahead of the outbox still wins', () => { expect(nextSeq(50, 42)).toBe(51); });
});
describe('statusAfterResult', () => {
  it('accepted is acked', () => { expect(statusAfterResult({ status: 'accepted' })).toBe('acked'); });
  it('pending_approval is acked', () => { expect(statusAfterResult({ status: 'pending_approval' })).toBe('acked'); });
  it('received_awaiting_media is acked', () => { expect(statusAfterResult({ status: 'received_awaiting_media' })).toBe('acked'); });
  it('rejected_invalid is parked', () => { expect(statusAfterResult({ status: 'rejected_invalid' })).toBe('parked'); });
});
describe('nextDelayMs', () => {
  it('no backoff set means no timer', () => { expect(nextDelayMs(3, null)).toBeNull(); });
  it('index clamps to the last value', () => { expect(nextDelayMs(9, [100, 200, 400])).toBe(400); });
  it('first attempt uses the first value', () => { expect(nextDelayMs(0, [100, 200])).toBe(100); });
});
describe('phoneSyncLabel (K20)', () => {
  it('not yet answered: queued, then sending', () => {
    expect(phoneSyncLabel('pending', null)).toBe('queued');
    expect(phoneSyncLabel('inflight', null)).toBe('sending');
  });
  it('refused: parked by rejected_invalid, or acked at 2005 declined', () => {
    expect(phoneSyncLabel('parked', null)).toBe('refused');
    expect(phoneSyncLabel('acked', 2005)).toBe('refused');
  });
  it('held for review at 2003; sent at 2002, 2004, 2006 or no state', () => {
    expect(phoneSyncLabel('acked', 2003)).toBe('held_for_review');
    expect([2002, 2004, 2006, null].map(s => phoneSyncLabel('acked', s))).toEqual(['sent', 'sent', 'sent', 'sent']);
  });
  it('has one word per label', () => {
    expect(Object.values(PHONE_SYNC_WORD)).toEqual(['Queued', 'Sending', 'Sent', 'Held for review', 'Refused']);
  });
});
