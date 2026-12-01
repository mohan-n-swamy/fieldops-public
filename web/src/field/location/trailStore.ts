// Location trail store (D-LOC): inside android-shell APK, LocationTrailService.kt buffers and sends points natively and reports
// live counts/timestamps through window.FieldOpsAndroid; in browser/PWA/tests, uses SQLite + KV store locally.
import { androidBridge, type NativeTrailState } from '@/field/platform/bridge';
import * as SQLite from '@/field/platform/sqlite';
import Storage from '@/field/platform/kvStore';
import type { LocationPointIn } from '@backend/shared/wire';
import { TRAIL_QUEUE_CAP, keepFix, toPoint, type FixIn } from './trailRules';

const db = SQLite.openDatabaseSync('fieldops_outbox.db');
const K = { every: 'fieldops.trail.every_s', last: 'fieldops.trail.last_at', stop: 'fieldops.trail.server_stop', started: 'fieldops.trail.started_at',
  send: 'fieldops.trail.send', lock: 'fieldops.trail.lock', battery: 'fieldops.trail.battery_ok' } as const;
const kvGet = (k: string) => { try { return Storage.getItemSync(k); } catch { return null; } };

function nativeState(): NativeTrailState | null {
  const br = androidBridge();
  if (!br) return null;
  try { return JSON.parse(br.getTrailState()) as NativeTrailState; } catch { return null; }
}

export function initTrailStore(): void {
  db.execSync(`create table if not exists location_outbox(
    recorded_at text primary key, lat_e6 integer not null, lng_e6 integer not null, accuracy_m integer, mock integer not null default 0);`);
}

type Row = { recorded_at: string; lat_e6: number; lng_e6: number; accuracy_m: number | null; mock: number };
export const trailStore = {
  list(limit: number): LocationPointIn[] {
    return db.getAllSync<Row>('select recorded_at, lat_e6, lng_e6, accuracy_m, mock from location_outbox order by recorded_at limit ?', [limit])
      .map(r => ({ recorded_at: r.recorded_at, lat_e6: r.lat_e6, lng_e6: r.lng_e6, accuracy_m: r.accuracy_m, mock_location: r.mock === 1 }));
  },
  count: () => nativeState()?.waiting ?? (db.getFirstSync<{ n: number }>('select count(*) as n from location_outbox')?.n ?? 0),
  remove(recorded_at: string[]) { for (const t of recorded_at) db.runSync('delete from location_outbox where recorded_at=?', [t]); },
  clear() {
    try { androidBridge()?.clearTrailBuffer(); } catch { /* ignore */ }
    db.runSync('delete from location_outbox');
  },
  setEvery(s: number) { Storage.setItemSync(K.every, String(s)); },
  every: () => Number(kvGet(K.every)) || 0,
  lastAt: () => nativeState()?.lastAt ?? kvGet(K.last),
  clearLastAt() { try { Storage.removeItemSync(K.last); } catch { /* nothing */ } },
  serverStop: (): 'retention_not_set' | 'consent_missing' | null => {
    const ns = nativeState()?.serverStop;
    if (ns === 'retention_not_set' || ns === 'consent_missing') return ns;
    const v = kvGet(K.stop);
    return v === 'retention_not_set' || v === 'consent_missing' ? v : null;
  },
  setServerStop(v: 'retention_not_set' | 'consent_missing' | null) {
    if (v) Storage.setItemSync(K.stop, v); else Storage.removeItemSync(K.stop);
  },
  startedAt: () => nativeState()?.startedAt ?? kvGet(K.started),
  setStartedAt(iso: string) { Storage.setItemSync(K.started, iso); },
  batteryOk: () => {
    const ns = nativeState();
    if (ns !== null) return ns.batteryExempt || kvGet(K.battery) === '1';
    return kvGet(K.battery) === '1';
  },
  setBatteryOk(v: boolean) { if (v) Storage.setItemSync(K.battery, '1'); else Storage.removeItemSync(K.battery); },
  pendingPunches(): number { try { return db.getFirstSync<{ n: number }>("select count(*) as n from outbox where status in ('pending','inflight')")?.n ?? 0; } catch { return 0; } },
  sendState(): { failures: number; next_at: number } { try { const v = JSON.parse(kvGet(K.send) ?? '{}') as { failures?: number; next_at?: number }; return { failures: v.failures ?? 0, next_at: v.next_at ?? 0 }; } catch { return { failures: 0, next_at: 0 }; } },
  setSendState(s: { failures: number; next_at: number; at: number; ok: boolean; status: number | null }) { Storage.setItemSync(K.send, JSON.stringify(s)); },
  lastSend(): { at: string; ok: boolean } | null {
    const ns = nativeState();
    if (ns?.lastSendAt) return { at: ns.lastSendAt, ok: ns.lastSendOk === true };
    try { const v = JSON.parse(kvGet(K.send) ?? 'null') as { at?: number; ok?: boolean } | null; return v?.at ? { at: new Date(v.at).toISOString(), ok: v.ok === true } : null; } catch { return null; }
  },
  clearSend() { try { Storage.removeItemSync(K.send); Storage.removeItemSync(K.lock); } catch { /* nothing */ } },
  lock(nowMs: number, untilMs: number): boolean {
    const held = Number(kvGet(K.lock)) || 0;
    if (held > nowMs) return false;
    Storage.setItemSync(K.lock, String(untilMs)); return true;
  },
  unlock() { try { Storage.removeItemSync(K.lock); } catch { /* nothing */ } },
  keep(fixes: FixIn[]): number {
    initTrailStore();
    const every = this.every(); if (every <= 0 || this.serverStop() !== null) return 0;
    let kept = 0; let last = kvGet(K.last) ? Date.parse(kvGet(K.last)!) : null;
    for (const f of [...fixes].sort((a, b) => a.timestamp - b.timestamp)) {
      if (!keepFix(last, f.timestamp, every)) continue;
      const p = toPoint(f); if (!p) continue;
      db.runSync('insert or ignore into location_outbox(recorded_at,lat_e6,lng_e6,accuracy_m,mock) values(?,?,?,?,?)', [p.recorded_at, p.lat_e6, p.lng_e6, p.accuracy_m ?? null, p.mock_location ? 1 : 0]);
      last = f.timestamp; kept++; Storage.setItemSync(K.last, p.recorded_at);
    }
    const over = this.count() - TRAIL_QUEUE_CAP;
    if (over > 0) db.runSync('delete from location_outbox where recorded_at in (select recorded_at from location_outbox order by recorded_at limit ?)', [over]);
    return kept;
  },
};
