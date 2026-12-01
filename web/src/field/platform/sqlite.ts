// Durable browser table store for outbox, media_outbox, and location_outbox.
// Backed by IndexedDB (fieldops_idb_v1) + synchronous in-memory mirror + localStorage fallback.
// Zero WASM / sql.js dependency; verified against node:sqlite DatabaseSync in sqlite.test.ts.

type Param = string | number | null;

interface OutboxRec {
  event_id: string;
  device_seq: number;
  payload: string;
  created_at: string;
  attempts: number;
  status: string;
  last_result: string | null;
}
interface MediaRec {
  rowid: number;
  media_id: string;
  event_id: string;
  path: string;
  sha256: string;
  attempts: number;
  status: string;
}
interface LocRec {
  recorded_at: string;
  lat_e6: number;
  lng_e6: number;
  accuracy_m: number | null;
  mock: number;
}
interface DbState {
  outbox: OutboxRec[];
  media_outbox: MediaRec[];
  location_outbox: LocRec[];
  nextRowId: number;
}

const IDB_NAME = 'fieldops_idb_v1';
const LS_PREFIX = 'fieldops.db.';
const mem = new Map<string, DbState>();
let idbHandle: IDBDatabase | null = null;

function emptyState(): DbState {
  return { outbox: [], media_outbox: [], location_outbox: [], nextRowId: 1 };
}

function openIdb(): Promise<IDBDatabase | null> {
  if (idbHandle) return Promise.resolve(idbHandle);
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise(resolve => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('tables')) db.createObjectStore('tables');
        if (!db.objectStoreNames.contains('media_blobs')) db.createObjectStore('media_blobs');
      };
      req.onsuccess = () => { idbHandle = req.result; resolve(idbHandle); };
      req.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
}

export async function initBrowserStorage(dbName = 'fieldops_outbox.db'): Promise<void> {
  const db = await openIdb();
  if (!db || mem.has(dbName)) return;
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction('tables', 'readonly');
      const req = tx.objectStore('tables').get(dbName);
      req.onsuccess = () => {
        if (req.result && typeof req.result === 'object' && !mem.has(dbName)) {
          mem.set(dbName, req.result as DbState);
        }
        resolve();
      };
      req.onerror = () => resolve();
    } catch { resolve(); }
  });
}

export async function idbPutBlob(uri: string, bytes: Uint8Array): Promise<void> {
  const db = await openIdb();
  if (!db) return;
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction('media_blobs', 'readwrite');
      tx.objectStore('media_blobs').put(bytes, uri);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch { resolve(); }
  });
}

export async function idbGetBlob(uri: string): Promise<Uint8Array | null> {
  const db = await openIdb();
  if (!db) return null;
  return new Promise(resolve => {
    try {
      const tx = db.transaction('media_blobs', 'readonly');
      const req = tx.objectStore('media_blobs').get(uri);
      req.onsuccess = () => resolve(req.result instanceof Uint8Array ? req.result : req.result ? new Uint8Array(req.result as ArrayBuffer) : null);
      req.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
}

export async function idbDeleteBlob(uri: string): Promise<void> {
  const db = await openIdb();
  if (!db) return;
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction('media_blobs', 'readwrite');
      tx.objectStore('media_blobs').delete(uri);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch { resolve(); }
  });
}

function loadState(name: string): DbState {
  const existing = mem.get(name);
  if (existing) return existing;
  let state = emptyState();
  try {
    const raw = globalThis.localStorage?.getItem(LS_PREFIX + name);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<DbState>;
      state = {
        outbox: Array.isArray(parsed.outbox) ? parsed.outbox : [],
        media_outbox: Array.isArray(parsed.media_outbox) ? parsed.media_outbox : [],
        location_outbox: Array.isArray(parsed.location_outbox) ? parsed.location_outbox : [],
        nextRowId: typeof parsed.nextRowId === 'number' ? parsed.nextRowId : 1,
      };
    }
  } catch { /* ignore */ }
  mem.set(name, state);
  return state;
}

function persistState(name: string, state: DbState): void {
  try { globalThis.localStorage?.setItem(LS_PREFIX + name, JSON.stringify(state)); } catch { /* quota/private */ }
  void openIdb().then(db => {
    if (!db) return;
    try {
      const tx = db.transaction('tables', 'readwrite');
      tx.objectStore('tables').put(structuredClone(state), name);
    } catch { /* ignore */ }
  });
}

const norm = (sql: string) => sql.replace(/\s+/g, ' ').trim().toLowerCase();

export function openDatabaseSync(name: string) {
  const st = loadState(name);
  const save = () => persistState(name, st);

  const execSync = (sql: string): void => {
    const s = norm(sql);
    if (s.includes("update outbox set status='pending' where status='inflight'")) {
      let dirty = false;
      for (const r of st.outbox) {
        if (r.status === 'inflight') { r.status = 'pending'; dirty = true; }
      }
      if (dirty) save();
    }
  };

  const runSync = (sql: string, p: Param[] = []): void => {
    const s = norm(sql);
    if (s.startsWith('insert into outbox(')) {
      const event_id = String(p[0]);
      const device_seq = Number(p[1]);
      if (st.outbox.some(r => r.event_id === event_id || r.device_seq === device_seq)) throw new Error('UNIQUE constraint failed: outbox');
      st.outbox.push({ event_id, device_seq, payload: String(p[2]), created_at: String(p[3]), attempts: 0, status: 'pending', last_result: null });
      save();
      return;
    }
    if (s === 'update outbox set status=?, attempts=attempts+? where event_id=?') {
      const r = st.outbox.find(x => x.event_id === String(p[2]));
      if (r) { r.status = String(p[0]); r.attempts += Number(p[1]); save(); }
      return;
    }
    if (s === 'update outbox set status=?, last_result=? where event_id=?') {
      const r = st.outbox.find(x => x.event_id === String(p[2]));
      if (r) { r.status = String(p[0]); r.last_result = p[1] === null || p[1] === undefined ? null : String(p[1]); save(); }
      return;
    }
    if (s === "update outbox set status='pending', attempts=attempts+1 where event_id=?") {
      const r = st.outbox.find(x => x.event_id === String(p[0]));
      if (r) { r.status = 'pending'; r.attempts += 1; save(); }
      return;
    }
    if (s === 'update outbox set status=?, attempts=coalesce(?, attempts), last_result=coalesce(?, last_result) where event_id=?') {
      const r = st.outbox.find(x => x.event_id === String(p[3]));
      if (r) {
        r.status = String(p[0]);
        if (p[1] !== null && p[1] !== undefined) r.attempts = Number(p[1]);
        if (p[2] !== null && p[2] !== undefined) r.last_result = String(p[2]);
        save();
      }
      return;
    }
    if (s === 'delete from outbox where event_id=?') {
      st.outbox = st.outbox.filter(x => x.event_id !== String(p[0]));
      save();
      return;
    }
    if (s.startsWith('insert into media_outbox(')) {
      const media_id = String(p[0]);
      if (st.media_outbox.some(x => x.media_id === media_id)) throw new Error('UNIQUE constraint failed: media_outbox');
      st.media_outbox.push({ rowid: st.nextRowId++, media_id, event_id: String(p[1]), path: String(p[2]), sha256: String(p[3]), attempts: Number(p[4]), status: String(p[5]) });
      save();
      return;
    }
    if (s === 'update media_outbox set status=?, attempts=coalesce(?, attempts) where media_id=?') {
      const r = st.media_outbox.find(x => x.media_id === String(p[2]));
      if (r) {
        r.status = String(p[0]);
        if (p[1] !== null && p[1] !== undefined) r.attempts = Number(p[1]);
        save();
      }
      return;
    }
    if (s === 'delete from media_outbox where media_id=?') {
      st.media_outbox = st.media_outbox.filter(x => x.media_id !== String(p[0]));
      save();
      return;
    }
    if (s.startsWith('insert or ignore into location_outbox(')) {
      const recorded_at = String(p[0]);
      if (!st.location_outbox.some(x => x.recorded_at === recorded_at)) {
        st.location_outbox.push({ recorded_at, lat_e6: Number(p[1]), lng_e6: Number(p[2]), accuracy_m: p[3] === null || p[3] === undefined ? null : Number(p[3]), mock: Number(p[4]) });
        save();
      }
      return;
    }
    if (s === 'delete from location_outbox where recorded_at=?') {
      st.location_outbox = st.location_outbox.filter(x => x.recorded_at !== String(p[0]));
      save();
      return;
    }
    if (s === 'delete from location_outbox') {
      st.location_outbox = [];
      save();
      return;
    }
    if (s.startsWith('delete from location_outbox where recorded_at in (select recorded_at from location_outbox order by recorded_at limit ?)')) {
      const n = Number(p[0]);
      if (n > 0) {
        const sorted = [...st.location_outbox].sort((a, b) => (a.recorded_at < b.recorded_at ? -1 : a.recorded_at > b.recorded_at ? 1 : 0));
        const drop = new Set(sorted.slice(0, n).map(x => x.recorded_at));
        st.location_outbox = st.location_outbox.filter(x => !drop.has(x.recorded_at));
        save();
      }
      return;
    }
    throw new Error(`Unsupported SQL runSync: ${sql}`);
  };

  const getAllSync = <T,>(sql: string, p: Param[] = []): T[] => {
    const s = norm(sql);
    if (s === 'select max(device_seq) as m from outbox') {
      const m = st.outbox.length === 0 ? null : Math.max(...st.outbox.map(r => r.device_seq));
      return [{ m } as unknown as T];
    }
    if (s === "select event_id, payload, attempts from outbox where status='pending' order by device_seq limit ?") {
      const limit = Number(p[0]);
      const sorted = st.outbox.filter(r => r.status === 'pending').sort((a, b) => a.device_seq - b.device_seq);
      const sliced = limit < 0 ? sorted : sorted.slice(0, limit);
      return sliced.map(r => ({ event_id: r.event_id, payload: r.payload, attempts: r.attempts }) as unknown as T);
    }
    if (s === "select event_id, device_seq, status, attempts from outbox where status in ('pending','inflight','parked') order by device_seq") {
      return st.outbox
        .filter(r => r.status === 'pending' || r.status === 'inflight' || r.status === 'parked')
        .sort((a, b) => a.device_seq - b.device_seq)
        .map(r => ({ event_id: r.event_id, device_seq: r.device_seq, status: r.status, attempts: r.attempts }) as unknown as T);
    }
    if (s === 'select event_id, device_seq, payload, created_at, attempts, status, last_result from outbox order by device_seq') {
      return [...st.outbox].sort((a, b) => a.device_seq - b.device_seq).map(r => ({ ...r }) as unknown as T);
    }
    if (s === "select count(*) as n from outbox where status in ('pending','inflight')") {
      const n = st.outbox.filter(r => r.status === 'pending' || r.status === 'inflight').length;
      return [{ n } as unknown as T];
    }
    if (s === 'select media_id, event_id, path, sha256, attempts, status from media_outbox order by rowid') {
      return [...st.media_outbox]
        .sort((a, b) => a.rowid - b.rowid)
        .map(({ rowid: _r, ...rest }) => rest as unknown as T);
    }
    if (s === 'select recorded_at, lat_e6, lng_e6, accuracy_m, mock from location_outbox order by recorded_at limit ?') {
      const limit = Number(p[0]);
      const sorted = [...st.location_outbox].sort((a, b) => (a.recorded_at < b.recorded_at ? -1 : a.recorded_at > b.recorded_at ? 1 : 0));
      const sliced = limit < 0 ? sorted : sorted.slice(0, limit);
      return sliced.map(r => ({ ...r }) as unknown as T);
    }
    if (s === 'select count(*) as n from location_outbox') {
      return [{ n: st.location_outbox.length } as unknown as T];
    }
    throw new Error(`Unsupported SQL getAllSync: ${sql}`);
  };

  const getFirstSync = <T,>(sql: string, p: Param[] = []): T | null => getAllSync<T>(sql, p)[0] ?? null;

  return { execSync, runSync, getAllSync, getFirstSync };
}

export function resetMemoryDatabasesForTest(): void {
  mem.clear();
}
