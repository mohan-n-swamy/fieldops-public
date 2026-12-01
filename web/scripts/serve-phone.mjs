// Serves web/dist in phone-first mode on one port (single-page app: unknown paths answer index.html with runtime phone config injected).
// Usage: node scripts/serve-phone.mjs [port] [distDir] [apiBaseUrl]
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.argv[2] ?? 58301);
const root = path.resolve(process.argv[3] ?? path.join(here, '../dist'));
const apiBaseUrl = process.argv[4] ?? process.env.EXPO_PUBLIC_API_BASE_URL ?? 'http://127.0.0.1:58321';
const timeoutMs = Number(process.env.EXPO_PUBLIC_HTTP_TIMEOUT_MS ?? 15000);
const pinLength = Number(process.env.EXPO_PUBLIC_PIN_LENGTH ?? 6);
const inject = `<script>window.__FIELDOPS_PHONE_CFG__=${JSON.stringify({ baseUrl: apiBaseUrl, timeoutMs, pinLength, defaultPhone: true })};</script>`;

const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2',
};

createServer(async (q, r) => {
  const reqPath = decodeURIComponent(new URL(q.url ?? '/', 'http://127.0.0.1').pathname);
  const candidate = path.join(root, reqPath);
  let target = candidate.startsWith(root) ? candidate : path.join(root, 'index.html');
  const st = await stat(target).catch(() => null);
  if (!st || st.isDirectory()) target = path.join(root, 'index.html');
  let body = await readFile(target);
  if (path.basename(target) === 'index.html') {
    body = Buffer.from(body.toString('utf8').replace('</head>', `${inject}</head>`), 'utf8');
  }
  const ct = types[path.extname(target)] ?? 'application/octet-stream';
  if (q.method === 'HEAD') {
    r.writeHead(200, { 'Content-Type': ct, 'Content-Length': body.byteLength }).end();
    return;
  }
  r.writeHead(200, { 'Content-Type': ct }).end(body);
}).listen(port, '127.0.0.1', () => console.log(`serving web phone on http://127.0.0.1:${port}`));
