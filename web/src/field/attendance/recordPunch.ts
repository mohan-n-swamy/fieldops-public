// Phone side of check-in, check-out, break start and break end. One function, four directions (lld 3.7).
// It never decides pass or fail. The server does (lld 6). The row is in the C02 outbox before this resolves, so before the screen shows success.
import type { DeviceEventPayload, Direction, FallbackReason, Integrity, Instant } from '@backend/shared/attendance-event';

/** C02 mobile/src/outbox/outbox.ts (BACKEND-CONTRACT rule 9 item 4). nextSeq reserves the number; enqueue resolves once the row is on disk. */
export interface Outbox {
  nextSeq(): Promise<number>;
  enqueue(row: { event_id: string; device_seq: number; payload: DeviceEventPayload }): Promise<void>;
}

export interface PunchInput {
  direction: Direction;
  post_ref: string; schedule_ref: string | null; assignment_ref: string | null; off_plan_reason: string | null;
  geo: { lat_e6: number; lng_e6: number; accuracy_m: number; fixed_at: Instant } | null;
  pin_verified: boolean;                 // PIN is checked on the phone (lld 12 item 5)
  selfie_media_ref: string | null;       // set only when a face selfie was taken
  fallback_reason: FallbackReason;       // why face was not used; ignored when a selfie is sent
  mock_location: boolean; integrity: Integrity; offline: boolean;
}
export type PunchResult = { ok: true; event_id: string; device_seq: number } | { ok: false; reason: 'pin_not_verified' };

/** C06 mints event_id (C02 item 14). newEventId is a UUIDv7 minter the caller (C10) injects, so this file adds no dependency. */
export async function recordPunch(i: PunchInput, d: Outbox & { newEventId: () => string; now: () => Date }): Promise<PunchResult> {
  if (!i.pin_verified) return { ok: false, reason: 'pin_not_verified' }; // before nextSeq, so a refusal reserves no number
  const event_id = d.newEventId();
  const device_seq = await d.nextSeq();
  const method = i.selfie_media_ref ? 2 : 1;
  const payload: DeviceEventPayload = {
    event_id, device_seq, direction: i.direction, occurred_at: d.now().toISOString(),
    assignment_ref: i.assignment_ref, schedule_ref: i.schedule_ref, post_ref: i.post_ref,
    off_plan_reason: i.off_plan_reason, geo: i.geo,
    method, fallback_reason: method === 2 ? 0 : i.fallback_reason, pin_result: 1,
    selfie_media_ref: i.selfie_media_ref, mock_location: i.mock_location, integrity: i.integrity,
    offline: i.offline, sync_attempts: 0,
  };
  await d.enqueue({ event_id, device_seq, payload });
  return { ok: true, event_id, device_seq };
}
