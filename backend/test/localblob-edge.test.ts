import { randomUUID } from 'node:crypto';
// The local-disk blob provider and the HTTP edge (CORS, signed blob GET, web app with SPA fallback). No database.
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeEdge } from '../src/wiring/edge';
import { localDisk } from '../src/wiring/localblob';

const KEY = randomUUID() + randomUUID(); // per-run test key, never a fixed secret
const ID = '11111111-1111-4111-8111-111111111111';
let dir: string, web: string, server: Server, base: string, clock = 1_000_000_000_000;
let disk: ReturnType<typeof localDisk>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 's1-blob-'));
  web = mkdtempSync(join(tmpdir(), 's1-web-'));
  mkdirSync(join(web, 'assets'));
  writeFileSync(join(web, 'index.html'), '<html>app</html>');
  writeFileSync(join(web, 'assets', 'a.js'), 'console.log(1)');
  writeFileSync(join(dir, '..', 'secret-outside.txt'), 'nope');
  disk = localDisk({ dir, secret: KEY, ttl_s: 60, now: () => clock });
  const edge = makeEdge({ webDir: web, devOrigin: 'http://localhost:5173', blob: disk.serve });
  server = createServer((req, res) => { if (!edge(req, res)) { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('dispatcher'); } });
  await new Promise<void>((r) => server.listen(0, r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => { server.close(); rmSync(dir, { recursive: true, force: true }); rmSync(web, { recursive: true, force: true }); rmSync(join(tmpdir(), 'secret-outside.txt'), { force: true }); });

describe('local-disk blob provider', () => {
  it('refuses a short signing key', () => expect(() => localDisk({ dir, secret: 'short', ttl_s: 60 })).toThrow(/BLOB_SIGNING_KEY/));
  it('put writes the file; sign gives a link; the link serves the bytes with a sniffed type', async () => {
    expect(await disk.blobs.put(ID, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]))).toBe(`local-disk:${ID}`);
    const link = (await disk.sign(ID))!;
    expect(link).toMatch(new RegExp(`^/v1/media/${ID}\\?exp=\\d+&sig=[0-9a-f]{64}$`));
    const r = await fetch(base + link);
    expect([r.status, r.headers.get('content-type')]).toEqual([200, 'image/jpeg']);
    expect((await r.arrayBuffer()).byteLength).toBe(7);
  });
  it('a tampered signature, a wrong id and an expired link are 403; a missing file has no link', async () => {
    const link = (await disk.sign(ID))!;
    expect((await fetch(base + link.replace(/sig=(.)/, (_m, c: string) => 'sig=' + (c === '0' ? '1' : '0')))).status).toBe(403);
    expect((await fetch(base + link.replace(ID, '99999999-2222-4333-8444-555555555555'))).status).toBe(403);
    clock += 61_000;
    expect((await fetch(base + link)).status).toBe(403);
    expect(await disk.sign('99999999-2222-4333-8444-555555555555')).toBeNull();
    expect(await disk.sign('../etc/passwd')).toBeNull();
  });
  it('put refuses an id that is not a uuid (no path can come from a caller)', async () => { await expect(disk.blobs.put('../x', Buffer.from('a'))).rejects.toThrow(/uuid/); });
});

describe('edge', () => {
  it('serves index.html at / and for a route-like path; assets are cached; a missing asset is 404', async () => {
    expect(await (await fetch(base + '/')).text()).toBe('<html>app</html>');
    expect(await (await fetch(base + '/admin/branches')).text()).toBe('<html>app</html>');
    const a = await fetch(base + '/assets/a.js');
    expect([a.status, a.headers.get('content-type'), a.headers.get('cache-control')]).toEqual([200, 'text/javascript; charset=utf-8', 'public, max-age=31536000, immutable']);
    expect((await fetch(base + '/assets/missing.js')).status).toBe(404);
  });
  it('never leaves the web folder and never takes /v1', async () => {
    const r = await fetch(base + '/%2e%2e/secret-outside.txt');
    expect(await r.text()).not.toBe('nope');
    expect(await (await fetch(base + '/v1/me')).text()).toBe('dispatcher');
    for (const evil of ['/%2e%2e%2fsecret-outside.txt', '/..%2f..%2fetc%2fpasswd', '/%252e%252e/secret-outside.txt', '/assets/%00.js', '/%5c..%5csecret-outside.txt']) {
      const x = await fetch(base + evil);
      expect(await x.text(), evil).not.toMatch(/nope|root:/);
    }
  });
  it('the app is not frameable and sends no referrer; a signed file link sends none either', async () => {
    const h = (await fetch(base + '/')).headers;
    expect([h.get('x-frame-options'), h.get('referrer-policy')]).toEqual(['DENY', 'no-referrer']);
    const id = '11111111-1111-4111-8111-111111111111';
    await disk.blobs.put(id, Buffer.from([0xff, 0xd8, 1, 2]));
    expect((await fetch(base + (await disk.sign(id))!)).headers.get('referrer-policy')).toBe('no-referrer');
  });
  it('CORS: only the dev origin, preflight answers 204 with the headers the web sends', async () => {
    const pre = await fetch(base + '/v1/branches', { method: 'OPTIONS', headers: { origin: 'http://localhost:5173', 'access-control-request-method': 'PUT' } });
    expect(pre.status).toBe(204);
    expect(pre.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    expect(pre.headers.get('access-control-allow-headers')).toMatch(/Idempotency-Key/);
    const other = await fetch(base + '/v1/me', { headers: { origin: 'http://evil.test' } });
    expect(other.headers.get('access-control-allow-origin')).toBeNull();
  });
});
