import { ASSIGNMENT_STATE, STAFF_STATE } from '@backend/shared/state-codes';
import type { DeviceEventPayload } from '@backend/shared/attendance-event';
import type { DeviceSettings, GeoFix, LastResult, MediaRow, OutboxRow, OutboxStatus, OutboxStore, Ports, SelfieResult, TodayResponse } from '../types';

export const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const STAFF = U(1), POST = U(2), POST2 = U(3), SCHEDULE = U(4), BRANCH = U(5), DEVICE = U(6), ROLE = U(7), ASSIGN = U(8);

export function memStore(startSeq = 41) {
  let seq = startSeq;
  const rows: OutboxRow[] = []; const media: MediaRow[] = [];
  const store: OutboxStore = {
    nextSeq: async () => ++seq,
    enqueue: async r => { rows.push({ ...r, created_at: '2026-11-12T03:29:40Z', attempts: 0, status: 'pending', last_result: null }); },
    list: async () => [...rows].sort((a, b) => a.device_seq - b.device_seq),
    setStatus: async (id, status: OutboxStatus, patch) => {
      const r = rows.find(x => x.event_id === id)!; r.status = status;
      if (patch?.attempts !== undefined) r.attempts = patch.attempts;
      if (patch?.last_result !== undefined) r.last_result = patch.last_result as LastResult;
    },
    remove: async ids => { for (const id of ids) rows.splice(rows.findIndex(x => x.event_id === id), 1); },
    enqueueMedia: async m => { media.push(m); },
    listMedia: async () => [...media],
    setMediaStatus: async (id, status, attempts) => { const m = media.find(x => x.media_id === id)!; m.status = status; if (attempts !== undefined) m.attempts = attempts; },
    removeMedia: async id => { media.splice(media.findIndex(x => x.media_id === id), 1); },
  };
  return { store, rows, media };
}

export function row(seq: number, direction: 1 | 2 | 3 | 4, over: Partial<OutboxRow> = {}): OutboxRow {
  const payload: DeviceEventPayload = {
    event_id: U(1000 + seq), device_seq: seq, direction, occurred_at: '2026-11-12T03:29:40Z',
    assignment_ref: null, schedule_ref: SCHEDULE, post_ref: POST, off_plan_reason: null, geo: null,
    method: 1, fallback_reason: 4, pin_result: 1, selfie_media_ref: null, mock_location: false, integrity: 3, offline: true, sync_attempts: 0,
  };
  return { event_id: payload.event_id, device_seq: seq, payload, created_at: payload.occurred_at, attempts: 0, status: 'pending', last_result: null, ...over };
}

export function today(over: Partial<TodayResponse> = {}): TodayResponse {
  return {
    server_now: '2026-11-12T03:30:00Z',
    staff: { staff_ref: STAFF, state: STAFF_STATE.active, role_type: 1, role_ref: ROLE, face_required: false },
    shifts: [{ branch: { branch_ref: BRANCH, name: 'Branch A' },
      post: { post_ref: POST, name: 'Post A', fence: { lat_e6: 12971600, lng_e6: 77594600, radius_m: 300 } },   // test input only
      schedule_ref: SCHEDULE, assignment_state: ASSIGNMENT_STATE.confirmed, assignment_ref: ASSIGN, work_date: '2026-11-12',
      planned_start: '2026-11-12T03:00:00Z', planned_end: '2026-11-12T11:00:00Z', open_break: null }],
    geo_tolerance_m: null, open_interval: null, ack_through_seq: 41, ...over,
  };
}

export interface Harness {
  p: Ports; rows: OutboxRow[]; media: MediaRow[];
  calls: { post: Array<{ path: string; body: any }>; put: Array<{ path: string; headers: Record<string, string> }>; removed: string[] };
  pin: { failures: number };
}
export function makePorts(o: {
  fix?: GeoFix | null; pin?: 'ok' | 'wrong' | 'cancelled'; consent?: 'granted' | 'declined' | 'none'; selfie?: SelfieResult;
  online?: boolean; settings?: DeviceSettings; postImpl?: (path: string, body: any) => Promise<{ status: number; json: unknown }>;
  putImpl?: () => Promise<{ status: number; json: unknown }>; files?: Record<string, string>; startSeq?: number;
} = {}): Harness {
  const { store, rows, media } = memStore(o.startSeq);
  const calls = { post: [] as any[], put: [] as any[], removed: [] as string[] };
  const pin = { failures: 0 };
  const files = o.files ?? {};
  let ids = 0;
  const p: Ports = {
    geo: { getFix: async () => o.fix === undefined ? { lat_deg: 12.9716, lng_deg: 77.5946, accuracy_m: 8.4, fixed_at: '2026-11-12T03:29:39Z', mock: false } : o.fix },
    pin: { verify: async () => o.pin ?? 'ok' },
    face: { consent: () => o.consent ?? 'granted', captureSelfie: async () => o.selfie ?? { ok: false, reason: 'no_camera' } },
    integrity: { read: async () => 3 },
    net: { online: () => o.online ?? true },
    device: { pinFailures: async () => pin.failures, addPinFailure: async () => { pin.failures++; }, consumePinFailures: async n => { pin.failures -= n; }, device_ref: () => DEVICE },
    files: { sha256: async path => files[path] ?? null, read: async path => (path in files ? new Uint8Array([1, 2, 3]) : null), remove: async path => { calls.removed.push(path); } },
    http: {
      post: async (path, body) => { calls.post.push({ path, body }); return o.postImpl ? o.postImpl(path, body) : { status: 200, json: { server_now: '', results: [], ack_through_seq: 0 } }; },
      put: async (path, _b, headers) => { calls.put.push({ path, headers }); return o.putImpl ? o.putImpl() : { status: 200, json: { matches: true } }; },
    },
    settings: { load: async () => o.settings ?? { sync_batch_max: 2, sync_backoff_ms: [10, 20] } },
    outbox: store, newEventId: () => U(5000 + ++ids), now: () => new Date('2026-11-12T03:29:40Z'), // test minter: ids in order, like UUIDv7
  };
  return { p, rows, media, calls, pin };
}
