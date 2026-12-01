import { describe, it, expect } from 'vitest';
import { recordPunch, type PunchInput } from './recordPunch';

// In-memory stand-in with the C02 outbox signatures (async nextSeq, async enqueue). Test only.
function memOutbox() {
  const rows: Array<{ event_id: string; device_seq: number; payload: Record<string, unknown> }> = []; let seq = 41; let n = 0;
  return { rows, nextSeq: async () => ++seq, enqueue: async (r: any) => { rows.push(r); }, newEventId: () => `e-${++n}` };
}
const input: PunchInput = {
  direction: 1, post_ref: '00000000-0000-4000-8000-000000000003', schedule_ref: null, assignment_ref: null,
  off_plan_reason: null, geo: null, pin_verified: true, selfie_media_ref: null, fallback_reason: 2,
  mock_location: false, integrity: 3, offline: true,
};
const now = () => new Date('2026-11-12T03:29:40Z');

describe('recordPunch', () => {
  it('mints the id, awaits nextSeq and enqueue, and the stored payload carries both', async () => {
    const o = memOutbox();
    expect(await recordPunch(input, { ...o, now })).toEqual({ ok: true, event_id: 'e-1', device_seq: 42 });
    expect(o.rows).toHaveLength(1);
    expect(o.rows[0]).toMatchObject({ event_id: 'e-1', device_seq: 42 });
    expect(o.rows[0]!.payload).toMatchObject({ event_id: 'e-1', device_seq: 42, direction: 1, occurred_at: '2026-11-12T03:29:40.000Z',
      method: 1, fallback_reason: 2, pin_result: 1, sync_attempts: 0 });
  });
  it('refuses, writes nothing and reserves no seq when the PIN is not verified', async () => {
    const o = memOutbox();
    expect(await recordPunch({ ...input, pin_verified: false }, { ...o, now })).toEqual({ ok: false, reason: 'pin_not_verified' });
    expect(o.rows).toHaveLength(0); expect(await o.nextSeq()).toBe(42);
  });
  it('a selfie makes method 2 and clears the fallback reason', async () => {
    const o = memOutbox();
    await recordPunch({ ...input, selfie_media_ref: '00000000-0000-4000-8000-000000000006', fallback_reason: 1 }, { ...o, now });
    expect(o.rows[0]!.payload).toMatchObject({ method: 2, fallback_reason: 0 });
  });
  it.each([1, 2, 3, 4] as const)('direction %i is carried through unchanged', async dir => {
    const o = memOutbox();
    await recordPunch({ ...input, direction: dir }, { ...o, now });
    expect(o.rows[0]!.payload.direction).toBe(dir);
  });
});
