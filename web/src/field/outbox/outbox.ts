// Phone outbox (lld 3.7). Phone-local SQLite, not a Postgres table and not a C01 migration.
// The row is written BEFORE the screen shows success. It survives app kill and reboot.
// Shape matches the `Outbox` interface C06's recordPunch expects: nextSeq() and enqueue({event_id, device_seq, payload}).
import * as SQLite from '@/field/platform/sqlite';
import * as SecureStore from '@/field/platform/secureStore';
import { nextSeq as nextSeqRule, statusAfterResult, type SyncResult } from './outboxRules';

const SEQ_KEY = 'fieldops.device_seq';
const db = SQLite.openDatabaseSync('fieldops_outbox.db');

export function initOutbox(): void {
  db.execSync(`
    create table if not exists outbox(
      event_id text primary key, device_seq integer not null unique, payload text not null,
      created_at text not null, attempts integer not null default 0,
      status text not null check (status in ('pending','inflight','acked','parked')),
      last_result text);`);   // JSON of the server answer {status, state, reasons, code}; null until acked or parked (rule 12 item 42)
  db.execSync(`
    create table if not exists media_outbox(
      media_id text primary key, event_id text not null, path text not null, sha256 text not null,
      attempts integer not null default 0, status text not null);
    update outbox set status='pending' where status='inflight';`);   // app killed mid-send: send again, same event_id
}

// Reserves the number in secure storage at once, so a crash before enqueue leaves a gap and never a reuse.
// A gap only stalls the ack_through_seq hint (defect D3); the device acks by per-event status.
export async function nextSeq(): Promise<number> {
  const stored = SecureStore.getItem(SEQ_KEY);
  const max = db.getFirstSync<{ m: number | null }>('select max(device_seq) as m from outbox')?.m ?? null;
  const n = nextSeqRule(stored === null ? null : Number(stored), max);
  SecureStore.setItem(SEQ_KEY, String(n));
  return n;
}

// payload = the full device-written event, already holding event_id and device_seq. Resolves only after the row is on disk.
export async function enqueue(row: { event_id: string; device_seq: number; payload: unknown }): Promise<void> {
  db.runSync(`insert into outbox(event_id,device_seq,payload,created_at,attempts,status) values(?,?,?,?,0,'pending')`,
             [row.event_id, row.device_seq, JSON.stringify(row.payload), new Date().toISOString()]);
}

type Row = { event_id: string; payload: string; attempts: number };

export async function flush(
  post: (body: unknown) => Promise<{ status: number; json?: any }>,
  meta: { device_ref: string; schema_version: 1; pin_failures_since_last: number; batch_max: number | null },
): Promise<'done' | 'retry' | 'auth'> {
  const limit = meta.batch_max ?? -1;                       // open setting sync_batch_max; null = no cap (sqlite: -1)
  const rows = db.getAllSync<Row>(`select event_id, payload, attempts from outbox where status='pending' order by device_seq limit ?`, [limit]);
  if (rows.length === 0) return 'done';
  const ids = rows.map(r => r.event_id);
  const mark = (s: string, bump = 0) => ids.forEach(id => db.runSync('update outbox set status=?, attempts=attempts+? where event_id=?', [s, bump, id]));
  mark('inflight');
  const body = {
    device_ref: meta.device_ref, device_sent_at: new Date().toISOString(), schema_version: meta.schema_version,
    pin_failures_since_last: meta.pin_failures_since_last,
    events: rows.map(r => ({ ...JSON.parse(r.payload), sync_attempts: r.attempts + 1 })),
  };
  let res: { status: number; json?: any };
  try { res = await post(body); } catch { mark('pending', 1); return 'retry'; }   // network error: same event_id, safe
  if (res.status === 401) { mark('pending'); return 'auth'; }                       // outbox untouched
  if (res.status !== 200) { mark('pending', 1); return 'retry'; }
  const answered = new Set<string>();
  for (const r of (res.json?.results ?? []) as SyncResult[]) {
    if (!r.event_id) continue;
    answered.add(r.event_id);
    db.runSync('update outbox set status=?, last_result=? where event_id=?', [statusAfterResult(r), JSON.stringify(r), r.event_id]);
  }
  ids.filter(id => !answered.has(id)).forEach(id => db.runSync(`update outbox set status='pending', attempts=attempts+1 where event_id=?`, [id]));
  return 'done';
}

// Visible queue for S07: pending, inflight and parked. Parked rows stay until support clears them (never dropped silently).
export function visibleQueue() {
  return db.getAllSync(`select event_id, device_seq, status, attempts from outbox where status in ('pending','inflight','parked') order by device_seq`);
}
