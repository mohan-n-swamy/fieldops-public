// Differential parity test: runs every SQL statement used by outbox.ts, sqliteOutbox.ts, and trailStore.ts
// side-by-side against BOTH node:sqlite DatabaseSync AND our browser table engine (sqlite.ts), plus uuidv7 checks.
import { createRequire } from 'node:module';
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
import { describe, expect, it } from 'vitest';
import { openDatabaseSync, resetMemoryDatabasesForTest } from './sqlite';
import { uuidv7 } from './crypto';

type Param = string | number | null;

function makePair() {
  resetMemoryDatabasesForTest();
  try { globalThis.localStorage?.clear(); } catch { /* ignore */ }
  const native = new DatabaseSync(':memory:');
  const ref = {
    execSync: (sql: string) => native.exec(sql),
    runSync: (sql: string, p: Param[] = []) => { native.prepare(sql).run(...p); },
    getAllSync: <T,>(sql: string, p: Param[] = []) => native.prepare(sql).all(...p) as T[],
    getFirstSync: <T,>(sql: string, p: Param[] = []) => (native.prepare(sql).get(...p) ?? null) as T | null,
  };
  const web = openDatabaseSync('diff_test.db');
  return { ref, web };
}

describe('browser sqlite engine parity with node:sqlite', () => {
  it('matches node:sqlite across outbox, media_outbox, and location_outbox lifecycle', () => {
    const { ref, web } = makePair();
    const both = (fn: (db: typeof web) => unknown) => {
      const a = fn(ref);
      const b = fn(web);
      expect(b).toEqual(a);
    };

    const ddl = `
      create table if not exists outbox(
        event_id text primary key, device_seq integer not null unique, payload text not null,
        created_at text not null, attempts integer not null default 0,
        status text not null check (status in ('pending','inflight','acked','parked')),
        last_result text);
      create table if not exists media_outbox(
        media_id text primary key, event_id text not null, path text not null, sha256 text not null,
        attempts integer not null default 0, status text not null);
      create table if not exists location_outbox(
        recorded_at text primary key, lat_e6 integer not null, lng_e6 integer not null, accuracy_m integer, mock integer not null default 0);
    `;
    ref.execSync(ddl);
    web.execSync(ddl);

    both(d => d.getFirstSync('select max(device_seq) as m from outbox'));
    both(d => { d.runSync(`insert into outbox(event_id,device_seq,payload,created_at,attempts,status) values(?,?,?,?,0,'pending')`, ['e2', 2, '{"b":2}', '2026-11-30T01:00:00Z']); });
    both(d => { d.runSync(`insert into outbox(event_id,device_seq,payload,created_at,attempts,status) values(?,?,?,?,0,'pending')`, ['e1', 1, '{"a":1}', '2026-11-30T00:59:00Z']); });
    both(d => d.getFirstSync('select max(device_seq) as m from outbox'));
    both(d => d.getAllSync(`select event_id, payload, attempts from outbox where status='pending' order by device_seq limit ?`, [-1]));
    both(d => d.getAllSync(`select event_id, payload, attempts from outbox where status='pending' order by device_seq limit ?`, [1]));
    both(d => { d.runSync('update outbox set status=?, attempts=attempts+? where event_id=?', ['inflight', 0, 'e1']); });
    both(d => d.getFirstSync("select count(*) as n from outbox where status in ('pending','inflight')"));
    both(d => { d.execSync("update outbox set status='pending' where status='inflight';"); });
    both(d => { d.runSync("update outbox set status='pending', attempts=attempts+1 where event_id=?", ['e1']); });
    both(d => { d.runSync('update outbox set status=?, last_result=? where event_id=?', ['acked', '{"state":2004}', 'e1']); });
    both(d => { d.runSync('update outbox set status=?, attempts=coalesce(?, attempts), last_result=coalesce(?, last_result) where event_id=?', ['acked', null, '{"state":2003}', 'e1']); });
    both(d => d.getAllSync('select event_id, device_seq, payload, created_at, attempts, status, last_result from outbox order by device_seq'));
    both(d => d.getAllSync(`select event_id, device_seq, status, attempts from outbox where status in ('pending','inflight','parked') order by device_seq`));
    both(d => { d.runSync('delete from outbox where event_id=?', ['e2']); });

    both(d => { d.runSync('insert into media_outbox(media_id,event_id,path,sha256,attempts,status) values(?,?,?,?,?,?)', ['m1', 'e1', 'fieldops://media/1.jpg', 'abc', 0, 'pending']); });
    both(d => { d.runSync('update media_outbox set status=?, attempts=coalesce(?, attempts) where media_id=?', ['uploaded', 2, 'm1']); });
    both(d => d.getAllSync('select media_id, event_id, path, sha256, attempts, status from media_outbox order by rowid'));
    both(d => { d.runSync('delete from media_outbox where media_id=?', ['m1']); });

    for (const [ts, lat] of [['2026-11-30T01:02:00.000Z', 12972000], ['2026-11-30T01:00:00.000Z', 12971000], ['2026-11-30T01:01:00.000Z', 12971500], ['2026-11-30T01:00:00.000Z', 99999999]] as const) {
      both(d => { d.runSync('insert or ignore into location_outbox(recorded_at,lat_e6,lng_e6,accuracy_m,mock) values(?,?,?,?,?)', [ts, lat, 77595000, 10, 1]); });
    }
    both(d => d.getFirstSync('select count(*) as n from location_outbox'));
    both(d => d.getAllSync('select recorded_at, lat_e6, lng_e6, accuracy_m, mock from location_outbox order by recorded_at limit ?', [2]));
    both(d => { d.runSync('delete from location_outbox where recorded_at in (select recorded_at from location_outbox order by recorded_at limit ?)', [1]); });
    both(d => d.getAllSync('select recorded_at, lat_e6, lng_e6, accuracy_m, mock from location_outbox order by recorded_at limit ?', [10]));
    both(d => { d.runSync('delete from location_outbox where recorded_at=?', ['2026-11-30T01:01:00.000Z']); });
    both(d => { d.runSync('delete from location_outbox'); });
    both(d => d.getFirstSync('select count(*) as n from location_outbox'));
  });

  it('uuidv7 sorts monotonically by timestamp and embeds version 7 + variant 10', () => {
    const a = uuidv7(1_700_000_000_000);
    const b = uuidv7(1_700_000_000_001);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(b > a).toBe(true);
  });
});
