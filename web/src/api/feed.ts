import { useEffect, useRef } from 'react';
import type { FeedMessage } from '@backend/shared/wire';
import { api, type Client } from './client';

/** Parse SSE text into events. Keeps the unfinished tail. Comment lines (": ping") are ignored. */
export function parseSse(buf: string): { events: Array<{ event: string; data: string; id?: string }>; rest: string } {
  const frames = buf.split('\n\n');
  const rest = frames.pop() ?? '';
  const events: Array<{ event: string; data: string; id?: string }> = [];
  for (const f of frames) {
    let event = 'message', id: string | undefined; const data: string[] = [];
    for (const line of f.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).trim());
      else if (line.startsWith('id:')) id = line.slice(3).trim();
    }
    if (data.length || event !== 'message') events.push({ event, data: data.join('\n'), id });
  }
  return { events, rest };
}

export interface FeedHandlers { onMessage?: (m: FeedMessage) => void; onResync?: () => void; onState?: (s: 'connecting' | 'live' | 'down') => void }

/** GET /v1/feed (E39). The server authenticates with the Authorization header only, and a browser EventSource cannot set headers,
 *  so this reads the stream with fetch. Returns a stop function. A dropped stream reconnects with backoff and calls onResync,
 *  because the feed has no replay: the screen re-reads its data (the feed is a nudge, not a log). */
export function openFeed(c: Client, h: FeedHandlers, base = ''): () => void {
  const ctl = new AbortController();
  let stopped = false;
  (async () => {
    let delay = 1000, first = true;
    while (!stopped) {
      h.onState?.('connecting');
      try {
        const token = c.store.token(); if (!token) return;
        const res = await fetch(base + '/v1/feed', { headers: { authorization: 'Bearer ' + token, accept: 'text/event-stream' }, signal: ctl.signal });
        if (res.status === 401) { c.store.clear(); return; }
        if (!res.ok || !res.body) throw new Error('feed ' + res.status);
        h.onState?.('live'); delay = 1000;
        if (!first) h.onResync?.();
        first = false;
        const rd = res.body.pipeThrough(new TextDecoderStream()).getReader();
        let buf = '';
        for (;;) {
          const { value, done } = await rd.read();
          if (done) break;
          const p = parseSse(buf + value); buf = p.rest;
          for (const e of p.events) {
            if (e.event === 'resync') h.onResync?.();
            else if (e.data) { try { h.onMessage?.(JSON.parse(e.data) as FeedMessage); } catch { /* skip a malformed frame */ } }
          }
        }
      } catch (e) { if (stopped || (e as Error)?.name === 'AbortError') return; }
      h.onState?.('down');
      await new Promise(r => setTimeout(r, delay)); delay = Math.min(delay * 2, 15000);
    }
  })();
  return () => { stopped = true; ctl.abort(); };
}

/** React hook: subscribe while mounted. Handlers may change every render. */
export function useFeed(h: FeedHandlers): void {
  const ref = useRef(h); ref.current = h;
  useEffect(() => openFeed(api, { onMessage: m => ref.current.onMessage?.(m), onResync: () => ref.current.onResync?.(), onState: s => ref.current.onState?.(s) }), []);
}
