// local-disk blob provider (a real provider for single-host installs, chosen only when BLOB_DIR is set). Files live in one folder named by
// media_id. Reads go through a short-lived HMAC-signed GET link served by this process. The cloud storage vendor stays NEEDS_LIVE_WIRE.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { closeSync, createReadStream, mkdirSync, openSync, readSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import type { BlobStore } from '../modules/platform';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface LocalDisk {
  blobs: BlobStore;
  /** A GET path (with exp and sig) for a stored file, or null if the file is not on this disk. */
  sign(media_id: string): Promise<string | null>;
  /** Handles GET /v1/media/{id}?exp=&sig=. Returns false for any other request so the caller goes on. */
  serve(req: IncomingMessage, res: ServerResponse): boolean;
}

export function localDisk(o: { dir: string; secret: string; ttl_s: number; now?: () => number }): LocalDisk {
  if (o.secret.length < 32) throw new Error('STOP: BLOB_SIGNING_KEY must be at least 32 characters. It is a deploy input; nobody guesses it.');
  mkdirSync(o.dir, { recursive: true });
  const now = o.now ?? Date.now;
  const mac = (id: string, exp: number) => createHmac('sha256', o.secret).update(`${id}.${exp}`).digest('hex');
  const file = (id: string) => join(o.dir, id);   // id is checked against ID first: no path part can come from a caller
  return {
    blobs: {
      put: async (media_id, bytes) => {
        if (!ID.test(media_id)) throw new Error('local-disk: media_id must be a uuid');
        const tmp = file(`${media_id}.tmp`);
        writeFileSync(tmp, bytes, { flag: 'w', mode: 0o600 });
        renameSync(tmp, file(media_id));
        return `local-disk:${media_id}`;
      },
      remove: async (media_id) => {
        if (!ID.test(media_id)) throw new Error('local-disk: media_id must be a uuid');
        try { unlinkSync(file(media_id)); } catch (e) { if ((e as { code?: string }).code !== 'ENOENT') throw e; }   // already gone is the wanted end state
      },
    },
    sign: async (media_id) => {
      if (!ID.test(media_id)) return null;
      try { statSync(file(media_id)); } catch { return null; }
      const exp = Math.floor(now() / 1000) + o.ttl_s;
      return `/v1/media/${media_id}?exp=${exp}&sig=${mac(media_id, exp)}`;
    },
    serve: (req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return false;
      const u = new URL(req.url ?? '/', 'http://local');
      const m = /^\/v1\/media\/([^/]+)$/.exec(u.pathname);
      if (!m) return false;
      const id = m[1]!, exp = Number(u.searchParams.get('exp')), sig = u.searchParams.get('sig') ?? '';
      const want = Buffer.from(mac(id, exp)), got = Buffer.from(sig);
      const fail = (status: number) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { code: status === 404 ? 'not_found' : 'link_invalid', message: 'link is not valid', details: {} } })); return true; };
      if (!ID.test(id) || !Number.isInteger(exp) || want.length !== got.length || !timingSafeEqual(want, got)) return fail(403);
      if (exp * 1000 < now()) return fail(403);
      let size: number;
      try { size = statSync(file(id)).size; } catch { return fail(404); }
      const head = Buffer.alloc(4);
      try { const fd = openSync(file(id), 'r'); readSync(fd, head, 0, 4, 0); closeSync(fd); } catch { return fail(404); }
      const type = head[0] === 0xff && head[1] === 0xd8 ? 'image/jpeg' : head.subarray(1, 4).toString() === 'PNG' ? 'image/png' : head.toString() === '%PDF' ? 'application/pdf' : 'application/octet-stream';
      res.writeHead(200, { 'content-type': type, 'content-length': size, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' });
      if (req.method === 'HEAD') { res.end(); return true; }
      createReadStream(file(id)).pipe(res);
      return true;
    },
  };
}
