import { describe, expect, it } from 'vitest';
import { capturePunch, faceStep, toE6, type PunchRequest } from '../capture';
import { todayView } from '../today';
import { STAFF_STATE } from '@backend/shared/state-codes';
import { ASSIGN, POST, POST2, SCHEDULE, makePorts, row, today, U } from './kit';

const NOW = '2026-11-12T03:30:00Z';
const req = (over: Partial<PunchRequest> = {}, t = today()): PunchRequest => {
  const view = todayView(t, [], NOW);
  return { direction: 1, view, role_type: t.staff.role_type, face_required: t.staff.face_required, post_ref: null, off_plan_reason: null, ...over };
};

describe('faceStep', () => {
  it('role without face: skip, role_exempt', () => expect(faceStep(false, 'granted')).toEqual({ try: false, fallback: 4 }));
  it('declined consent: skip, consent_declined', () => expect(faceStep(true, 'declined')).toEqual({ try: false, fallback: 3 }));
  it('no consent decision yet: ask for consent', () => expect(faceStep(true, 'none')).toEqual({ needs_consent: true }));
  it('granted: try', () => expect(faceStep(true, 'granted')).toEqual({ try: true }));
});

describe('toE6', () => {
  it('rounds degrees to integer millionths', () => { expect(toE6(12.9716)).toBe(12971600); expect(toE6(-77.5946004)).toBe(-77594600); });
});

describe('capturePunch', () => {
  it('writes one pending outbox row before it returns, with integer geo', async () => {
    const f = makePorts();
    const r = await capturePunch(req(), f.p);
    expect(r).toMatchObject({ ok: true, device_seq: 42 });
    expect(f.rows).toHaveLength(1);
    expect(f.rows[0]!.status).toBe('pending');
    expect(f.rows[0]!.payload).toMatchObject({ direction: 1, post_ref: POST, assignment_ref: ASSIGN, method: 1, fallback_reason: 4, pin_result: 1, offline: false });
    expect(f.rows[0]!.payload.geo).toEqual({ lat_e6: 12971600, lng_e6: 77594600, accuracy_m: 8, fixed_at: '2026-11-12T03:29:39Z' });
  });
  it('sets offline true when the network is down', async () => {
    const f = makePorts({ online: false });
    await capturePunch(req(), f.p);
    expect(f.rows[0]!.payload.offline).toBe(true);
  });
  it('a missing fix still stores the punch with geo null', async () => {
    const f = makePorts({ fix: null });
    expect((await capturePunch(req(), f.p)).ok).toBe(true);
    expect(f.rows[0]!.payload.geo).toBeNull();
  });
  it('carries the mock flag from the fix', async () => {
    const f = makePorts({ fix: { lat_deg: 1, lng_deg: 2, accuracy_m: 3, fixed_at: NOW, mock: true } });
    await capturePunch(req(), f.p);
    expect(f.rows[0]!.payload.mock_location).toBe(true);
  });
  it('wrong PIN counts a failure and writes nothing', async () => {
    const f = makePorts({ pin: 'wrong' });
    expect(await capturePunch(req(), f.p)).toEqual({ ok: false, reason: 'pin_wrong' });
    expect(f.pin.failures).toBe(1);
    expect(f.rows).toHaveLength(0);
  });
  it('cancelled PIN writes nothing and counts no failure', async () => {
    const f = makePorts({ pin: 'cancelled' });
    expect(await capturePunch(req(), f.p)).toEqual({ ok: false, reason: 'pin_cancelled' });
    expect(f.pin.failures).toBe(0);
    expect(f.rows).toHaveLength(0);
  });
  it('refuses the wrong direction', async () => {
    const f = makePorts();
    expect(await capturePunch(req({ direction: 2 }), f.p)).toEqual({ ok: false, reason: 'direction_mismatch' });
  });
  it('refuses when the view is blocked', async () => {
    const t = today(); t.staff.state = STAFF_STATE.suspended;
    expect(await capturePunch(req({}, t), makePorts().p)).toEqual({ ok: false, reason: 'blocked' });
  });
  it('face role with a selfie: method 2, then a media row for that event', async () => {
    const t = today(); t.staff.face_required = true;
    const f = makePorts({ selfie: { ok: true, media_id: U(60), path: 'file:///s.jpg', sha256: 'aa' } });
    const r = await capturePunch(req({}, t), f.p);
    expect(r.ok).toBe(true);
    expect(f.rows[0]!.payload).toMatchObject({ method: 2, selfie_media_ref: U(60), fallback_reason: 0 });
    expect(f.media).toEqual([{ media_id: U(60), event_id: f.rows[0]!.event_id, path: 'file:///s.jpg', sha256: 'aa', attempts: 0, status: 'pending' }]);
  });
  it('face role, no camera: gps_pin with face_unavailable (2)', async () => {
    const t = today(); t.staff.face_required = true;
    const f = makePorts({ selfie: { ok: false, reason: 'no_camera' } });
    await capturePunch(req({}, t), f.p);
    expect(f.rows[0]!.payload).toMatchObject({ method: 1, fallback_reason: 2 });
  });
  it('face role, worker cancels the camera: gps_pin with face_fail (1)', async () => {
    const t = today(); t.staff.face_required = true;
    const f = makePorts({ selfie: { ok: false, reason: 'cancelled' } });
    await capturePunch(req({}, t), f.p);
    expect(f.rows[0]!.payload).toMatchObject({ method: 1, fallback_reason: 1 });
  });
  it('face role, consent declined: gps_pin with consent_declined (3), no camera call needed', async () => {
    const t = today(); t.staff.face_required = true;
    const f = makePorts({ consent: 'declined' });
    await capturePunch(req({}, t), f.p);
    expect(f.rows[0]!.payload).toMatchObject({ method: 1, fallback_reason: 3 });
  });
  it('face role, no consent decision: asks for consent and writes nothing', async () => {
    const t = today(); t.staff.face_required = true;
    const f = makePorts({ consent: 'none' });
    expect(await capturePunch(req({}, t), f.p)).toEqual({ ok: false, reason: 'needs_consent' });
    expect(f.rows).toHaveLength(0);
  });
});

describe('capturePunch, breaks and ids (rule 10 item 3, rule 11 item 1)', () => {
  const onDuty = () => today({ open_interval: { in_event_ref: U(9), effective_at: NOW } });
  it('the event id comes from Ports.newEventId, and the shift sends its assignment_ref and schedule', async () => {
    const f = makePorts();
    const r = await capturePunch(req(), f.p);
    expect(r).toMatchObject({ ok: true, event_id: U(5001) });
    expect(f.rows[0]).toMatchObject({ event_id: U(5001), payload: { event_id: U(5001), assignment_ref: ASSIGN, schedule_ref: SCHEDULE } });
  });
  it('on duty, start break stores direction 3 at the open shift, with no selfie even for a face role', async () => {
    const t = onDuty(); t.staff.face_required = true;
    const f = makePorts({ selfie: { ok: true, media_id: U(60), path: 'file:///s.jpg', sha256: 'aa' } });
    expect(await capturePunch(req({ direction: 3 }, t), f.p)).toMatchObject({ ok: true });
    expect(f.rows[0]!.payload).toMatchObject({ direction: 3, post_ref: POST, assignment_ref: ASSIGN, method: 1, fallback_reason: 4, selfie_media_ref: null });
    expect(f.media).toHaveLength(0);
  });
  it('on break, only end break (4) is accepted', async () => {
    const t = today({ ack_through_seq: 41 });
    const view = todayView(t, [row(42, 1), row(43, 3)], NOW);
    const r = (direction: 1 | 2 | 3 | 4): PunchRequest => ({ direction, view, role_type: 1, face_required: false, post_ref: null, off_plan_reason: null });
    for (const d of [1, 2, 3] as const) expect(await capturePunch(r(d), makePorts().p)).toEqual({ ok: false, reason: 'direction_mismatch' });
    const f = makePorts();
    expect(await capturePunch(r(4), f.p)).toMatchObject({ ok: true });
    expect(f.rows[0]!.payload.direction).toBe(4);
  });
  it('off duty, start break is refused', async () => {
    expect(await capturePunch(req({ direction: 3 }), makePorts().p)).toEqual({ ok: false, reason: 'direction_mismatch' });
  });
});

describe('capturePunch, mobile role', () => {
  const mobile = () => { const t = today(); t.staff.role_type = 2; return t; };
  it('needs a post', async () => {
    expect(await capturePunch(req({}, mobile()), makePorts().p)).toEqual({ ok: false, reason: 'post_required' });
  });
  it('a planned post needs no reason and carries the schedule', async () => {
    const f = makePorts();
    const r = await capturePunch(req({ post_ref: POST }, mobile()), f.p);
    expect(r.ok).toBe(true);
    expect(f.rows[0]!.payload).toMatchObject({ post_ref: POST, off_plan_reason: null });
    expect(f.rows[0]!.payload.schedule_ref).not.toBeNull();
  });
  it('an off-plan post without a reason is refused before any prompt', async () => {
    const f = makePorts({ pin: 'wrong' });
    expect(await capturePunch(req({ post_ref: POST2, off_plan_reason: '  ' }, mobile()), f.p)).toEqual({ ok: false, reason: 'off_plan_reason_required' });
    expect(f.pin.failures).toBe(0);
  });
  it('an off-plan post with a reason is stored with the reason and no schedule', async () => {
    const f = makePorts();
    await capturePunch(req({ post_ref: POST2, off_plan_reason: 'branch manager asked' }, mobile()), f.p);
    expect(f.rows[0]!.payload).toMatchObject({ post_ref: POST2, off_plan_reason: 'branch manager asked', schedule_ref: null, assignment_ref: null });
  });
});
