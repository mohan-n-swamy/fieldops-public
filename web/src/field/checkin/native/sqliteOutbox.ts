// OutboxStore over the tables C02 `initOutbox()` creates (same file, same names), last_result included (rule 12 item 42).
// Not run in vitest: it needs a phone. The app shell calls C02 initOutbox() once at startup; C10 alters no table.
// nextSeq and enqueue are C02's own (rule 9 item 4), so one module writes the secure-store counter.
import * as SQLite from '@/field/platform/sqlite';
import { enqueue, nextSeq } from '../../outbox/outbox';
import type { DeviceEventPayload } from '@backend/shared/attendance-event';
import type { LastResult, MediaRow, OutboxRow, OutboxStatus, OutboxStore } from '../types';

const db = SQLite.openDatabaseSync('fieldops_outbox.db');

type R = { event_id: string; device_seq: number; payload: string; created_at: string; attempts: number; status: OutboxStatus; last_result: string | null };

export const sqliteOutbox: OutboxStore = {
  nextSeq,
  enqueue,
  async list() {
    return db.getAllSync<R>(`select event_id, device_seq, payload, created_at, attempts, status, last_result from outbox order by device_seq`)
      .map((r): OutboxRow => ({ ...r, payload: JSON.parse(r.payload) as DeviceEventPayload, last_result: r.last_result ? JSON.parse(r.last_result) as LastResult : null }));
  },
  async setStatus(event_id, status, patch) {
    db.runSync(`update outbox set status=?, attempts=coalesce(?, attempts), last_result=coalesce(?, last_result) where event_id=?`,
      [status, patch?.attempts ?? null, patch?.last_result ? JSON.stringify(patch.last_result) : null, event_id]);
  },
  async remove(ids) { for (const id of ids) db.runSync('delete from outbox where event_id=?', [id]); },
  async enqueueMedia(m) {
    db.runSync('insert into media_outbox(media_id,event_id,path,sha256,attempts,status) values(?,?,?,?,?,?)', [m.media_id, m.event_id, m.path, m.sha256, m.attempts, m.status]);
  },
  async listMedia() { return db.getAllSync<MediaRow>('select media_id, event_id, path, sha256, attempts, status from media_outbox order by rowid'); },
  async setMediaStatus(media_id, status, attempts) {
    db.runSync('update media_outbox set status=?, attempts=coalesce(?, attempts) where media_id=?', [status, attempts ?? null, media_id]);
  },
  async removeMedia(media_id) { db.runSync('delete from media_outbox where media_id=?', [media_id]); },
};
