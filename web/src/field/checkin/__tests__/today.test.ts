import { describe, expect, it } from 'vitest';
import { ATTENDANCE_EVENT_STATE as ES } from '@backend/shared/state-codes';
import { pickShift, todayView } from '../today';
import { ASSIGNMENT_STATE, STAFF_STATE } from '@backend/shared/state-codes';
import { POST, POST2, SCHEDULE, row, today, U } from './kit';

const NOW = '2026-11-12T03:30:00Z';
const tv = (t: Parameters<typeof todayView>[0], r: Parameters<typeof todayView>[1]) => todayView(t, r, NOW);

describe('todayView', () => {
  it('offers check-in with no open interval and no local rows', () => {
    const v = tv(today(), []);
    expect(v.blocked).toBeNull();
    expect(v.next_direction).toBe(1);
    expect(v.shift?.schedule_ref).toBe(SCHEDULE);
    expect(v.shift?.post.post_ref).toBe(POST);
  });
  it('offers check-out when the server shows an open interval', () => {
    const v = tv(today({ open_interval: { in_event_ref: U(9), effective_at: NOW } }), []);
    expect(v.next_direction).toBe(2);
  });
  it('a local in newer than the server ack flips the button to check-out (offline)', () => {
    const v = tv(today({ ack_through_seq: 41 }), [row(42, 1)]);
    expect(v.next_direction).toBe(2);
  });
  it('a local out newer than the ack wins over a server open interval', () => {
    const v = tv(today({ open_interval: { in_event_ref: U(9), effective_at: NOW }, ack_through_seq: 41 }), [row(42, 2)]);
    expect(v.next_direction).toBe(1);
  });
  it('an acked in that waits for a manager (2003) still counts as open', () => {
    const r = row(41, 1, { status: 'acked', last_result: { status: 'pending_approval', state: ES.pending_approval, reasons: [1] } });
    const v = tv(today({ ack_through_seq: 41 }), [r]);
    expect(v.next_direction).toBe(2);
    expect(v.unresolved_count).toBe(1);
  });
  it('a later counted event retires an older row still at 2003 (no second check-out)', () => {
    const rows = [row(42, 1, { status: 'acked', last_result: { status: 'pending_approval', state: ES.pending_approval, reasons: [1] } }),
                  row(43, 2, { status: 'acked', last_result: { status: 'accepted', state: ES.accepted, reasons: [] } })];
    const v = tv(today({ ack_through_seq: 43, open_interval: null }), rows);
    expect(v.next_direction).toBe(1);
    expect(v.unresolved_count).toBe(0);
  });
  it('an old unresolved in is ignored once the server ack is past it; the server open interval decides', () => {
    const r = row(41, 1, { status: 'acked', last_result: { status: 'received_awaiting_media', state: ES.received, reasons: [] } });
    expect(tv(today({ ack_through_seq: 43, open_interval: { in_event_ref: U(9), effective_at: NOW } }), [r]).next_direction).toBe(2);
    expect(tv(today({ ack_through_seq: 43, open_interval: null }), [r]).next_direction).toBe(1);
  });
  it('a parked row never changes the button', () => {
    const v = tv(today({ ack_through_seq: 41 }), [row(42, 1, { status: 'parked' })]);
    expect(v.next_direction).toBe(1);
  });
  it('blocks a staff member who is not active', () => {
    const t = today(); t.staff.state = STAFF_STATE.suspended;
    const v = tv(t, []);
    expect(v).toMatchObject({ blocked: 'staff_not_active', next_direction: null });
  });
  it('blocks a post-bound worker with no confirmed assignment', () => {
    const t = today(); t.shifts[0]!.assignment_state = ASSIGNMENT_STATE.proposed;
    expect(tv(t, [])).toMatchObject({ blocked: 'no_assignment', next_direction: null });
  });
  it('a mobile worker with no shifts still gets a button and must pick a post', () => {
    const t = today({ shifts: [] }); t.staff.role_type = 2;
    const v = tv(t, []);
    expect(v).toMatchObject({ blocked: null, next_direction: 1, needs_post_pick: true, shift: null, plan_post_refs: [] });
  });
});

describe('todayView: duty_now (a held check-in has no open interval)', () => {
  it('with no live local row, the server duty_now decides, so the trail runs on a held check-in after a reinstall', () => {
    const v = tv(today({ open_interval: null, duty_now: 'on_duty' }), []);
    expect(v).toMatchObject({ duty: 'on_duty', next_direction: 2 });
    expect(tv(today({ open_interval: null, duty_now: 'on_break' }), [])).toMatchObject({ duty: 'on_break', next_direction: 4 });
  });
  it('duty_now off beats nothing; an older server without it still uses open_interval; a live local row wins over duty_now', () => {
    expect(tv(today({ duty_now: 'off' }), []).duty).toBe('off');
    expect(tv(today({ open_interval: { in_event_ref: U(9), effective_at: NOW } }), []).duty).toBe('on_duty');
    expect(tv(today({ duty_now: 'on_duty', ack_through_seq: 41 }), [row(42, 2)]).duty).toBe('off');
  });
});

describe('todayView: breaks (rule 10 item 3)', () => {
  const open = { open_interval: { in_event_ref: U(9), effective_at: NOW } };
  it('on duty offers check-out and a start-break button', () => {
    expect(tv(today(open), [])).toMatchObject({ duty: 'on_duty', next_direction: 2, break_direction: 3, open_break: null });
  });
  it('a local break_start puts the worker on break: end-break is the only button, never check-in', () => {
    const v = tv(today({ ...open, ack_through_seq: 41 }), [row(42, 3)]);
    expect(v).toMatchObject({ duty: 'on_break', next_direction: 4, break_direction: null, open_break: { started_at: '2026-11-12T03:29:40Z' } });
  });
  it('a pending break_start with no open interval on the server still means on break', () => {
    expect(tv(today({ ack_through_seq: 41 }), [row(42, 1), row(43, 3)])).toMatchObject({ duty: 'on_break', next_direction: 4 });
  });
  it('a local break_end puts the worker back on duty', () => {
    expect(tv(today({ ack_through_seq: 41 }), [row(42, 3), row(43, 4)])).toMatchObject({ duty: 'on_duty', next_direction: 2, break_direction: 3 });
  });
  it('with no local rows the server open_break decides', () => {
    const t = today(open); t.shifts[0]!.open_break = { started_at: '2026-11-12T03:10:00Z' };
    expect(tv(t, [])).toMatchObject({ duty: 'on_break', next_direction: 4, open_break: { started_at: '2026-11-12T03:10:00Z' } });
  });
  it('a break row keeps the shift of the open interval', () => {
    const t = today({ ack_through_seq: 41 });
    t.shifts.push({ ...t.shifts[0]!, schedule_ref: U(40), assignment_ref: U(41), planned_start: '2026-11-12T00:00:00Z', planned_end: '2026-11-12T02:00:00Z' });
    expect(tv(t, [row(42, 3)]).shift?.schedule_ref).toBe(SCHEDULE);
  });
  it('off duty offers no break button', () => {
    expect(tv(today(), [])).toMatchObject({ duty: 'off', next_direction: 1, break_direction: null });
  });
});

describe('pickShift (by planned_start and planned_end, rule 10 item 2)', () => {
  const mk = (n: number, start: string, end: string, state: number = ASSIGNMENT_STATE.confirmed) => {
    const s = today().shifts[0]!;
    return { ...s, schedule_ref: U(n), assignment_ref: U(100 + n), assignment_state: state, planned_start: start, planned_end: end, post: { ...s.post, post_ref: n % 2 ? POST : POST2 } };
  };
  const early = mk(10, '2026-11-12T00:00:00Z', '2026-11-12T03:00:00Z');
  const now = mk(11, '2026-11-12T03:00:00Z', '2026-11-12T11:00:00Z');
  const late = mk(12, '2026-11-12T12:00:00Z', '2026-11-12T20:00:00Z');
  it('takes the shift running now, whatever the server order', () => expect(pickShift([late, early, now], null, NOW)?.schedule_ref).toBe(now.schedule_ref));
  it('between shifts, takes the next one to start', () => expect(pickShift([early, late], null, NOW)?.schedule_ref).toBe(late.schedule_ref));
  it('after the last shift, takes the one that ended last', () => expect(pickShift([early], null, NOW)?.schedule_ref).toBe(early.schedule_ref));
  it('skips a proposed shift even when it is running now', () =>
    expect(pickShift([mk(13, '2026-11-12T03:00:00Z', '2026-11-12T11:00:00Z', ASSIGNMENT_STATE.proposed), late], null, NOW)?.schedule_ref).toBe(late.schedule_ref));
  it('takes a fulfilled shift', () => expect(pickShift([mk(15, '2026-11-12T03:00:00Z', '2026-11-12T11:00:00Z', ASSIGNMENT_STATE.fulfilled)], null, NOW)?.schedule_ref).toBe(U(15)));
  it('prefers the shift named by the open interval, matched on post plus schedule', () =>
    expect(pickShift([now, late], { post_ref: late.post.post_ref, schedule_ref: late.schedule_ref }, NOW)?.schedule_ref).toBe(late.schedule_ref));
  it('returns null when no shift is assigned', () => expect(pickShift([mk(14, '2026-11-12T03:00:00Z', '2026-11-12T11:00:00Z', ASSIGNMENT_STATE.proposed)], null, NOW)).toBeNull());
});
