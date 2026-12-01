// node:http adapter. All logic is in the dispatcher; this file only moves bytes.
import { createServer as nodeServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { ApiError, type ApiReq, type ApiRes } from './http';

export function createServer(dispatch: (r: ApiReq) => Promise<ApiRes>, edge?: (req: IncomingMessage, res: ServerResponse) => boolean): Server {
  return nodeServer(async (req, res) => {
    if (edge && edge(req, res)) return;   // CORS preflight, the signed blob GET, the web app (wiring/edge.ts)
    const url = new URL(req.url ?? '/', 'http://local');
    const apiReq: ApiReq = {
      method: req.method ?? 'GET', path: url.pathname, query: url.searchParams,
      headers: Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v])),
      readBody: limit => new Promise<Buffer>((resolve, reject) => {
        const parts: Buffer[] = []; let n = 0;
        req.on('data', (d: Buffer) => {
          n += d.length;
          if (n > limit) { reject(new ApiError(413, 'body_too_large', 'request body is too large', { limit })); req.removeAllListeners('data'); req.resume(); return; }
          parts.push(d);
        });
        req.on('end', () => resolve(Buffer.concat(parts)));
        req.on('error', reject);
      }),
    };
    const r = await dispatch(apiReq);
    if ('stream' in r) {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' });
      const cleanup = r.stream(s => { res.write(s); });
      res.on('close', cleanup);
      return;
    }
    res.writeHead(r.status, { 'content-type': 'application/json', ...r.headers });
    res.end(JSON.stringify(r.body));
  });
}
