import { recordPunch } from '../attendance/recordPunch';
import { DIRECTION } from '@backend/shared/state-codes';
import type { Direction, FallbackReason, Uuid } from '@backend/shared/attendance-event';
import type { Ports } from './types';
import type { TodayView } from './today';

export interface PunchRequest {
  direction: Direction;                     // 1 in, 2 out, 3 break start, 4 break end: view.next_direction or view.break_direction
  view: TodayView;                          // from todayView(); its shift and plan posts are used
  role_type: 1 | 2;
  face_required: boolean;
  post_ref: Uuid | null;                    // mobile role: the post the worker picked. Post-bound: ignored, taken from the shift
  off_plan_reason: string | null;
}
export type PunchOutcome =
  | { ok: true; event_id: Uuid; device_seq: number }
  | { ok: false; reason: 'blocked' | 'direction_mismatch' | 'post_required' | 'off_plan_reason_required'
        | 'needs_consent' | 'pin_wrong' | 'pin_cancelled' | 'pin_not_verified' };

// A1: plain rules. Returns what the phone does about the selfie and why face may be skipped (lld 4.2 fallback_reason).
export function faceStep(face_required: boolean, consent: 'granted' | 'declined' | 'none'):
  { try: true } | { try: false; fallback: FallbackReason } | { needs_consent: true } {
  if (!face_required) return { try: false, fallback: 4 };
  if (consent === 'declined') return { try: false, fallback: 3 };
  if (consent === 'none') return { needs_consent: true };
  return { try: true };
}

// Degrees to e6 integers. A non-finite or missing fix becomes null (server stores reason 4 geo_missing).
export function toE6(deg: number): number { return Math.round(deg * 1_000_000); }

export async function capturePunch(r: PunchRequest, p: Ports): Promise<PunchOutcome> {
  if (r.view.blocked !== null || r.view.next_direction === null) return { ok: false, reason: 'blocked' };
  if (r.direction !== r.view.next_direction && r.direction !== r.view.break_direction) return { ok: false, reason: 'direction_mismatch' };
  const isBreak = r.direction === DIRECTION.break_start || r.direction === DIRECTION.break_end;

  const mobile = r.role_type === 2;
  const post_ref = mobile ? r.post_ref : r.view.shift?.post.post_ref ?? null;
  if (post_ref === null) return { ok: false, reason: 'post_required' };
  const shift = mobile ? r.view.shifts.find(s => s.post.post_ref === post_ref) ?? null : r.view.shift;
  const off_plan = mobile && !r.view.plan_post_refs.includes(post_ref);
  const reason = (r.off_plan_reason ?? '').trim();
  if (off_plan && reason === '') return { ok: false, reason: 'off_plan_reason_required' };

  // A break punch takes no selfie: the server runs no face rule on it (C06 decision B1), so face is "not required" (fallback 4).
  const step = faceStep(r.face_required && !isBreak, p.face.consent());
  if ('needs_consent' in step) return { ok: false, reason: 'needs_consent' };

  const fix = await p.geo.getFix();
  const integrity = await p.integrity.read();
  const pin = await p.pin.verify();
  if (pin === 'wrong') { await p.device.addPinFailure(); return { ok: false, reason: 'pin_wrong' }; }
  if (pin === 'cancelled') return { ok: false, reason: 'pin_cancelled' };

  let fallback: FallbackReason = 0;
  let selfie: { media_id: Uuid; path: string; sha256: string } | null = null;
  if (step.try) {
    const s = await p.face.captureSelfie();
    if (s.ok) selfie = { media_id: s.media_id, path: s.path, sha256: s.sha256 };
    else fallback = s.reason === 'no_camera' ? 2 : 1;
  } else fallback = step.fallback;

  const geo = fix && Number.isFinite(fix.lat_deg) && Number.isFinite(fix.lng_deg) && Number.isFinite(fix.accuracy_m)
    ? { lat_e6: toE6(fix.lat_deg), lng_e6: toE6(fix.lng_deg), accuracy_m: Math.round(fix.accuracy_m), fixed_at: fix.fixed_at } : null;
  const res = await recordPunch({
    direction: r.direction, post_ref,
    schedule_ref: shift?.schedule_ref ?? null,
    assignment_ref: shift?.assignment_ref ?? null, // the picked shift's assignment (rule 10 item 2); null for an off-plan mobile post
    off_plan_reason: off_plan ? reason : null,
    geo,
    pin_verified: true, selfie_media_ref: selfie?.media_id ?? null, fallback_reason: fallback,
    mock_location: fix?.mock ?? false, integrity, offline: !p.net.online(),
  }, { nextSeq: () => p.outbox.nextSeq(), enqueue: row => p.outbox.enqueue(row), newEventId: p.newEventId, now: p.now }); // rule 11 item 1
  if (!res.ok) return res;
  // Event first, media row second. A crash between the two leaves an event with no media row: the server waits,
  // then treats the face check as unavailable and sends the punch to a manager. The punch itself is never lost.
  if (selfie) await p.outbox.enqueueMedia({ media_id: selfie.media_id, event_id: res.event_id, path: selfie.path, sha256: selfie.sha256, attempts: 0, status: 'pending' });
  return res;
}
