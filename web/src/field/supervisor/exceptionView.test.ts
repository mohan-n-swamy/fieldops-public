import { describe, expect, it } from 'vitest';
import type { CorrectionQueueRow } from '@backend/shared/wire';
import { EXCEPTION_KIND as K } from '@backend/shared/state-codes';
import { buttonsFor, evidenceFor, planFor } from './exceptionView';

const waiting = { correction_id: 'c1', kind: 2, proposed_value: { effective_at: '2026-11-10T12:30:00Z' }, reason_text: 'battery' } as CorrectionQueueRow;
const f = { hhmm: (s: string) => s.slice(11, 16), lastSeen: (s: string) => s, late_minutes: 40, waiting: null, startDelta: null };

describe('SUP-02 button plans', () => {
  it('late: Approve needs an outcome and uses it; Reject dismisses; Fix adds a check-in', () => {
    expect(planFor(K.late_login, 'approve', { outcome: null, fixAt: null, waiting: null })).toBeNull();
    expect(planFor(K.late_login, 'approve', { outcome: 'mark_coming', fixAt: null, waiting: null })).toEqual({ via: 'queue', action: 'mark_coming' });
    expect(planFor(K.late_login, 'reject', { outcome: null, fixAt: null, waiting: null })).toEqual({ via: 'queue', action: 'dismiss' });
    expect(planFor(K.late_login, 'fix', { outcome: null, fixAt: 'T', waiting: null })).toMatchObject({ action: 'apply_correction', correction: { kind: 1 } });
  });
  it('held punch: approve and decline the event; Fix changes the time (kind 3)', () => {
    expect(planFor(K.failed_check, 'approve', { outcome: null, fixAt: null, waiting: null })).toEqual({ via: 'queue', action: 'approve_event' });
    expect(planFor(K.failed_check, 'reject', { outcome: null, fixAt: null, waiting: null })).toEqual({ via: 'queue', action: 'decline_event' });
    expect(planFor(K.failed_check, 'fix', { outcome: null, fixAt: 'T', waiting: null })).toMatchObject({ correction: { kind: 3 } });
  });
  it('missed check-out: Approve and Reject decide the waiting request; with none Approve is not offered', () => {
    expect(planFor(K.missed_punch, 'approve', { outcome: null, fixAt: null, waiting })).toEqual({ via: 'correction', correction_id: 'c1', decision: 'approve' });
    expect(planFor(K.missed_punch, 'reject', { outcome: null, fixAt: null, waiting })).toEqual({ via: 'correction', correction_id: 'c1', decision: 'reject' });
    expect(buttonsFor(K.missed_punch, null)).toEqual(['fix', 'reject']);
    expect(buttonsFor(K.missed_punch, waiting)).toEqual(['approve', 'fix', 'reject']);
  });
  it('evidence leaves out what the server did not send', () => {
    expect(evidenceFor(K.late_login, null, null, f).map(r => r[0])).toEqual(['Time', 'Location', 'Source']);
    const d = { exception: {}, event: { effective_at: '2026-11-11T03:26:00Z', geo_inside: false, geo_distance_m: 400, geo_radius_m: 300, check_reasons: [6] }, selfie_url: null, history: [] } as never;
    expect(evidenceFor(K.failed_check, d, null, { ...f, startDelta: -4, direction: 1 }).map(r => r[1])).toEqual(['Check-in 03:26, 4 min before start', 'Outside the post area. 400 m from the centre, radius 300 m', 'Did not match the enrolled face', 'Raised by the system from the punch check']);
  });
  it('names the punch by its direction and shows the start gap for a check-in only', () => {
    const d = { exception: {}, event: { effective_at: '2026-11-11T03:26:00Z' }, selfie_url: null, history: [] } as never;
    const time = (direction: number | null | undefined) => evidenceFor(K.failed_check, d, null, { ...f, startDelta: 17, direction }).find(r => r[0] === 'Time')![1];
    expect(time(1)).toBe('Check-in 03:26, 17 min after start');
    expect(time(2)).toBe('Check-out 03:26');
    expect(time(3)).toBe('Break start 03:26');
    expect(time(4)).toBe('Break end 03:26');
    expect(time(null)).toBe('Punch 03:26');
  });
  it('says settings were missing for check reason 11', () => {
    const d = { exception: {}, event: { check_reasons: [11] }, selfie_url: null, history: [] } as never;
    expect(evidenceFor(K.failed_check, d, null, f).find(r => r[0] === 'Check')![1]).toMatch(/Settings were missing/);
  });
});
