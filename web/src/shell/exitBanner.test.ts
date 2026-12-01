import { describe, expect, it } from 'vitest';
import { dismiss, exitIsFresh, feedSaysNotLive, withClose, withExit, type BannerItem } from './exitBanner';

const it1 = { id: 'e1', name: 'Asha', post: 'Gate', time: '10:42', staff_ref: 's1' };
describe('exit banner', () => {
  it('shows nothing when the feed says live is false, on the message or its payload', () => {
    expect(feedSaysNotLive({ kind: 'exception.created', live: false })).toBe(true);
    expect(feedSaysNotLive({ kind: 'exception.created', payload: { live: false } })).toBe(true);
    expect(feedSaysNotLive({ kind: 'exception.created' })).toBe(false);
    expect(feedSaysNotLive({ kind: 'exception.created', live: true })).toBe(false);
  });
  it('an exit that started longer ago than 3 stale limits gives no banner; a fresh one does; no time means no banner', () => {
    const now = Date.parse('2026-11-13T10:00:00Z');
    expect(exitIsFresh('2026-11-13T09:55:00Z', now, 5)).toBe(true);    // 5 min ago, limit 5: a normal live exit
    expect(exitIsFresh('2026-11-13T09:45:00Z', now, 5)).toBe(true);    // exactly 3 limits
    expect(exitIsFresh('2026-11-13T09:44:59Z', now, 5)).toBe(false);
    expect(exitIsFresh('2026-11-13T06:00:00Z', now, 10)).toBe(false);  // a late upload of an old exit that is still open
    expect(exitIsFresh('2026-11-13T10:00:05Z', now, 5)).toBe(true);    // browser clock a little behind the server
    expect(exitIsFresh(undefined, now, 5)).toBe(false);
  });
  it('replaces the banner of the same item and puts a new one first', () => {
    const a = withExit([], it1), b = withExit(a, { ...it1, id: 'e2' }), c = withExit(b, { ...it1, time: '10:50' });
    expect(c.map(x => x.id)).toEqual(['e1', 'e2']); expect(c[0]!.time).toBe('10:50');
  });
  it('a close event turns the danger banner into the back line; an unknown item changes nothing', () => {
    const a = withExit([], it1);
    expect(withClose(a, 'e1')[0]!.mode).toBe('back');
    expect(withClose(a, 'zzz')).toEqual(a);
    expect(dismiss(a as BannerItem[], 'e1')).toEqual([]);
  });
});
