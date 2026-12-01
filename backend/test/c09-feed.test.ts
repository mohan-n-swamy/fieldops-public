import { describe, expect, it, vi } from 'vitest';
import { FEED_CHANNEL, FeedHub, parseFeed, startFeed, type PgListenClient } from '../src/api/feed';
import { BR, BR2, POST, W } from './c09-testkit';

const ID = '00000000-0000-4000-8000-0000000000e1';
const msg = (o: Record<string, unknown> = {}) =>
  JSON.stringify({ seq: 7, kind: 'attendance.accepted', entity_type: 20, entity_id: ID, staff_ref: W, branch_ref: BR, post_ref: POST, ...o });

describe('parseFeed', () => {
  it('rejects bad JSON, a missing seq, a non-uuid id and a missing kind', () => {
    expect(parseFeed(undefined)).toBeNull();
    expect(parseFeed('{nope')).toBeNull();
    expect(parseFeed(msg({ seq: 'x' }))).toBeNull();
    expect(parseFeed(msg({ entity_id: 'x' }))).toBeNull();
    expect(parseFeed(msg({ kind: 3 }))).toBeNull();
  });
  it('keeps the event_log columns and turns a bad ref into null', () => {
    expect(parseFeed(msg({ staff_ref: null, post_ref: 'x' }))).toEqual({ seq: 7, kind: 'attendance.accepted', entity_type: 20, entity_id: ID, staff_ref: null, branch_ref: BR, post_ref: null });
  });
});

describe('FeedHub', () => {
  it('sends a message only to subscribers whose branch or post holds it', () => {
    const hub = new FeedHub();
    const byBranch: string[] = [], byPost: string[] = [], outside: string[] = [], everything: string[] = [];
    hub.subscribe({ all: false, branch_refs: [BR], post_refs: [] }, s => byBranch.push(s));
    hub.subscribe({ all: false, branch_refs: [], post_refs: [POST] }, s => byPost.push(s));
    hub.subscribe({ all: false, branch_refs: [BR2], post_refs: [] }, s => outside.push(s));
    hub.subscribe({ all: true }, s => everything.push(s));
    expect(hub.ingest(msg())).toBe(true);
    expect([byBranch.length, byPost.length, outside.length, everything.length]).toEqual([2, 2, 1, 2]);
  });
  it('the frame id is the event_log seq and the SSE event is the kind', () => {
    const hub = new FeedHub();
    const out: string[] = [];
    hub.subscribe({ all: true }, s => out.push(s));
    hub.ingest(msg());
    expect(out[1]).toMatch(/^id: 7\nevent: attendance\.accepted\ndata: \{.*\}\n\n$/);
  });
  it('a message with no branch and no post reaches only the all scope', () => {
    const hub = new FeedHub();
    const scoped: string[] = [];
    hub.subscribe({ all: false, branch_refs: [BR], post_refs: [POST] }, s => scoped.push(s));
    hub.ingest(msg({ branch_ref: null, post_ref: null }));
    expect(scoped).toHaveLength(1);
  });
  it('an unsubscribed client gets nothing, and a throwing writer is dropped', () => {
    const hub = new FeedHub();
    const got: string[] = [];
    const off = hub.subscribe({ all: true }, s => got.push(s));
    hub.subscribe({ all: true }, s => { if (!s.startsWith(':')) throw new Error('socket closed'); });
    off();
    hub.ingest(msg());
    expect(got).toEqual([': connected\n\n']);
    expect(hub.size).toBe(0);
  });
  it('resyncAll tells everyone to re-read', () => {
    const hub = new FeedHub();
    const out: string[] = [];
    hub.subscribe({ all: false, branch_refs: [], post_refs: [] }, s => out.push(s));
    hub.resyncAll();
    expect(out[1]).toBe('event: resync\ndata: {}\n\n');
  });
});

describe('startFeed', () => {
  function fakeClient() {
    const handlers: Record<string, (m?: any) => void> = {};
    const c: PgListenClient & { query: any } = { query: vi.fn(async () => undefined), on: ((ev: string, cb: any) => { handlers[ev] = cb; }) as any };
    return { c, handlers };
  }
  it('listens on fo_cc_feed (the channel C12 uses) and relays only that channel', async () => {
    expect(FEED_CHANNEL).toBe('fo_cc_feed');
    const hub = new FeedHub(); const out: string[] = [];
    hub.subscribe({ all: true }, s => out.push(s));
    const { c, handlers } = fakeClient();
    await startFeed(c, hub, () => {});
    expect(c.query).toHaveBeenCalledWith('listen fo_cc_feed');
    handlers.notification!({ channel: 'other', payload: msg() });
    expect(out).toHaveLength(1);
    handlers.notification!({ channel: FEED_CHANNEL, payload: msg() });
    expect(out).toHaveLength(2);
  });
  it('a lost connection resyncs clients and calls onLost', async () => {
    const hub = new FeedHub(); const out: string[] = []; const onLost = vi.fn();
    hub.subscribe({ all: true }, s => out.push(s));
    const { c, handlers } = fakeClient();
    await startFeed(c, hub, onLost);
    handlers.end!();
    expect(out[1]).toContain('event: resync');
    expect(onLost).toHaveBeenCalledTimes(1);
  });
});
