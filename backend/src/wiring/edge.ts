// The node:http edge in front of the dispatcher: CORS for the dev origin, the signed blob GET, and the built web app with SPA fallback.
// Everything under /v1 that is not the blob GET goes on to the dispatcher. Nothing here reads a database.
import { existsSync, readFileSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8', '.map': 'application/json', '.webmanifest': 'application/manifest+json', '.apk': 'application/vnd.android.package-archive',
};
const CORS_HEADERS = 'Authorization, Idempotency-Key, Content-Type, X-Content-SHA256';

export interface EdgeOptions {
  webDir?: string;                 // built web app (web/dist); served at / when the folder exists
  devOrigin?: string;              // WEB_DEV_ORIGIN: the one origin allowed cross-origin
  blob?: (req: IncomingMessage, res: ServerResponse) => boolean;
}
/** Returns true when it answered; false: the dispatcher takes the request. */
export function makeEdge(o: EdgeOptions): (req: IncomingMessage, res: ServerResponse) => boolean {
  const root = o.webDir && existsSync(join(o.webDir, 'index.html')) ? resolve(o.webDir) : null;
  return (req, res) => {
    if (o.devOrigin && req.headers.origin === o.devOrigin) {
      res.setHeader('access-control-allow-origin', o.devOrigin);
      res.setHeader('vary', 'Origin');
      res.setHeader('access-control-expose-headers', 'Idempotent-Replay');
      if (req.method === 'OPTIONS') {
        res.writeHead(204, { 'access-control-allow-methods': 'GET, POST, PUT, OPTIONS', 'access-control-allow-headers': CORS_HEADERS, 'access-control-max-age': '600' });
        res.end();
        return true;
      }
    }
    const path = new URL(req.url ?? '/', 'http://local').pathname;
    if (o.blob && o.blob(req, res)) return true;
    if (!root || path.startsWith('/v1/') || (req.method !== 'GET' && req.method !== 'HEAD')) return false;
    let file: string;
    try { file = resolve(root, '.' + decodeURIComponent(path)); } catch { res.writeHead(400); res.end(); return true; }
    if (file !== root && !file.startsWith(root + sep)) { res.writeHead(403); res.end(); return true; }   // confined to the web folder
    let target = file;
    const isFile = (p: string) => { try { return statSync(p).isFile(); } catch { return false; } };
    if (!isFile(target)) target = extname(path) === '' ? join(root, 'index.html') : '';   // SPA fallback only for route-like paths
    if (!target) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found'); return true; }
    const hashed = /\/assets\//.test(path) && target !== join(root, 'index.html');
    res.writeHead(200, { 'content-type': MIME[extname(target)] ?? 'application/octet-stream', 'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer' });   // no framing; a signed blob link opened from the app never leaks as a referrer
    if (req.method === 'HEAD') res.end(); else res.end(readFileSync(target));
    return true;
  };
}
