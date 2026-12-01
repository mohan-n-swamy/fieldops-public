import { describe, expect, it } from 'vitest';
import { captureEveryS, keepFix, permState, sendVerdict, toPoint, trailBackoffMs, trailFixes, trailLine, trailPlan, TRAIL_MIN_EVERY_S, type TrailFacts, type TrailStatus } from './trailRules';

const base: TrailFacts = { signed_in: true, field_role: true, duty: 'on_duty', consent: true, server_stop: null };
describe('trailPlan: start, pause, resume, stop', () => {
  it('runs on duty with consent', () => expect(trailPlan(base)).toEqual({ action: 'run', why: 'recording' }));
  it('pauses on a break and resumes at break end', () => {
    expect(trailPlan({ ...base, duty: 'on_break' })).toEqual({ action: 'pause', why: 'on_break' });
    expect(trailPlan({ ...base, duty: 'on_duty' }).action).toBe('run');
  });
  it('stops off shift (before check-in, after check-out)', () => expect(trailPlan({ ...base, duty: 'off' })).toEqual({ action: 'stop', why: 'off_shift' }));
  it('never runs without the consent, even on duty', () => expect(trailPlan({ ...base, consent: false })).toEqual({ action: 'stop', why: 'no_consent' }));
  it('stops at sign-out and for a supervisor phone', () => {
    expect(trailPlan({ ...base, signed_in: false }).action).toBe('stop');
    expect(trailPlan({ ...base, field_role: false }).why).toBe('not_field_role');
  });
  it('obeys a server stop code, and consent outranks it', () => {
    expect(trailPlan({ ...base, server_stop: 'retention_not_set' })).toEqual({ action: 'stop', why: 'server_not_set' });
    expect(trailPlan({ ...base, server_stop: 'consent_missing' }).why).toBe('server_no_consent');
    expect(trailPlan({ ...base, server_stop: 'consent_missing', consent: false }).why).toBe('no_consent');
  });
});

describe('capture interval and thinning', () => {
  it('uses the server number, floors it, falls back when it is missing', () => {
    expect(captureEveryS(60)).toBe(60); expect(captureEveryS(1)).toBe(TRAIL_MIN_EVERY_S); expect(captureEveryS(null)).toBe(60); expect(captureEveryS(undefined)).toBe(60); expect(captureEveryS(0)).toBe(60);
  });
  it('keeps the first fix and a fix an interval later; drops one that is too close', () => {
    expect(keepFix(null, 1000, 60)).toBe(true);
    expect(keepFix(null, Date.now() + 3_600_000, 60)).toBe(false);   // a fix dated an hour ahead would hold back every real one
    expect(keepFix(0, 47_000, 60)).toBe(false);      // 47 s < 48 s
    expect(keepFix(0, 48_000, 60)).toBe(true);
  });
});

describe('toPoint', () => {
  it('a finite timestamp beyond the Date range is refused, not thrown', () => expect(toPoint({ lat: 1, lng: 1, accuracy: 1, timestamp: 8_640_000_000_000_001 })).toBeNull());
  it('converts to e6 integers and carries the mock flag', () => {
    expect(toPoint({ lat: 12.9725, lng: 77.5953, accuracy: 12.4, timestamp: Date.UTC(2026, 10, 12, 4, 0, 0), mocked: true }))
      .toEqual({ recorded_at: '2026-11-12T04:00:00.000Z', lat_e6: 12972500, lng_e6: 77595300, accuracy_m: 12, mock_location: true });
  });
  it('refuses a fix that cannot be a place', () => {
    expect(toPoint({ lat: NaN, lng: 1, accuracy: 1, timestamp: 1 })).toBeNull();
    expect(toPoint({ lat: 91, lng: 1, accuracy: 1, timestamp: 1 })).toBeNull();
    expect(toPoint({ lat: 1, lng: 1, accuracy: undefined, timestamp: 1 })?.accuracy_m).toBeNull();
  });
});

describe('sendVerdict: what happens to a batch after E122', () => {
  it('drops every point when the server answered ok, refused ones included', () => expect(sendVerdict(200, { code: 'ok', stored: 1, refused: 2 })).toEqual({ kind: 'done', drop: 'all', stop: null }));
  it('stops on retention_not_set and consent_missing', () => {
    expect(sendVerdict(200, { code: 'retention_not_set' })).toEqual({ kind: 'done', drop: 'all', stop: 'retention_not_set' });
    expect(sendVerdict(200, { code: 'consent_missing' })).toMatchObject({ stop: 'consent_missing' });
  });
  it('keeps the batch when offline, signed out, rate limited, on a 5xx or a non-API body', () => {
    for (const [s, j] of [[null, null], [401, {}], [408, {}], [429, {}], [503, {}], [200, '<html>'], [200, null]] as const) expect(sendVerdict(s, j)).toEqual({ kind: 'retry' });
  });
  it('drops a batch the server calls malformed', () => expect(sendVerdict(422, { error: { code: 'invalid' } })).toEqual({ kind: 'drop_batch' }));
});

describe('trailLine: the one status line, derived from the OS, the buffer and the task writes', () => {
  const T0 = Date.parse('2026-11-12T04:00:00Z');
  const st = (why: TrailStatus['plan']['why'], over: Partial<TrailStatus> = {}): TrailStatus => ({ plan: { action: 'run', why }, perm: 'always', gps_on: true, running: true, battery_ok: true, waiting: 3,
    last_at: '2026-11-12T04:09:00Z', started_at: '2026-11-12T04:00:00Z', every_s: 60, send: { at: '2026-11-12T04:09:30Z', ok: true }, now_ms: T0 + 9.5 * 60_000, ...over });
  const hh = (iso: string) => iso.slice(11, 16);
  it('says recording with the last point, the queue and the last send', () => expect(trailLine(st('recording'), hh)).toEqual({ state: 'Recording', tone: 'success', why: 'Last point 04:09. 3 waiting to send. Last send worked at 04:09.' }));
  it('a failed last send turns the line to a warning and says it will retry', () =>
    expect(trailLine(st('recording', { send: { at: '2026-11-12T04:09:30Z', ok: false } }), hh)).toMatchObject({ tone: 'warning', why: expect.stringContaining('Last send failed at 04:09. It will try again.') }));
  it('a break says paused for the break, check-out says nothing is recording', () => {
    expect(trailLine(st('on_break'), hh)).toMatchObject({ state: 'Paused', why: expect.stringContaining('Paused for your break') });
    expect(trailLine(st('off_shift'), hh)).toMatchObject({ state: 'Off', why: expect.stringContaining('Nothing is recording') });
  });
  it('no point for 3 intervals is danger, with the likely cause', () => {
    const late = { now_ms: T0 + 9 * 60_000 + 3 * 60_000 + 1000 };
    expect(trailLine(st('recording', late), hh)).toMatchObject({ state: 'No points', tone: 'danger', why: expect.stringContaining('battery') });
    expect(trailLine(st('recording', { ...late, perm: 'while_in_use' }), hh).why).toMatch(/Allow all the time/);
    expect(trailLine(st('recording', { ...late, battery_ok: true }), hh).why).toMatch(/GPS is on and battery saver is off/);
    expect(trailLine(st('recording', { now_ms: T0 + 9 * 60_000 + 3 * 60_000 }), hh).state).toBe('Recording');   // exactly 3 intervals is not yet late
  });
  it('a last point from an earlier run does not count: starting, then danger with no point yet', () => {
    const old = { last_at: '2026-11-11T20:00:00Z' };
    expect(trailLine(st('recording', { ...old, now_ms: T0 + 60_000 }), hh)).toMatchObject({ state: 'Starting', tone: 'info' });
    expect(trailLine(st('recording', { ...old, now_ms: T0 + 4 * 60_000 }), hh)).toMatchObject({ state: 'No points', tone: 'danger', why: expect.stringContaining('No point yet.') });
  });
  it('never says recording when the OS says it is not: permission, GPS off, task not running, no background task', () => {
    for (const over of [{ perm: 'denied' }, { perm: 'undetermined' }, { gps_on: false }, { running: false }, { perm: 'unavailable' }] as Array<Partial<TrailStatus>>) {
      expect(trailLine(st('recording', over), hh)).toMatchObject({ state: 'Not recording', tone: 'danger' });
    }
  });
  it('server and consent stops keep their words', () => {
    expect(trailLine(st('server_not_set'), hh).why).toMatch(/not set how long/);
    expect(trailLine(st('no_consent'), hh).tone).toBe('warning');
  });
});

describe('trailFixes: what Today asks the worker to fix', () => {
  const t = (over: Partial<TrailStatus> = {}): TrailStatus => ({ plan: { action: 'run', why: 'recording' }, perm: 'always', gps_on: true, running: true, battery_ok: true, waiting: 0, last_at: null, started_at: null, every_s: 60, send: null, now_ms: 0, ...over });
  it('asks for nothing when both are set', () => expect(trailFixes(t())).toEqual([]));
  it('asks for Allow all the time when only While using is granted, and when denied', () => {
    expect(trailFixes(t({ perm: 'while_in_use' })).map(f => f.kind)).toEqual(['permission']);
    expect(trailFixes(t({ perm: 'denied' }))[0]!.text).toMatch(/not allowed/);
  });
  it('asks for battery until the worker says it is done, also during a break, never off shift', () => {
    expect(trailFixes(t({ battery_ok: false })).map(f => f.kind)).toEqual(['battery']);
    expect(trailFixes(t({ battery_ok: false, plan: { action: 'pause', why: 'on_break' } }))).toHaveLength(1);
    expect(trailFixes(t({ battery_ok: false, perm: 'denied', plan: { action: 'stop', why: 'off_shift' } }))).toEqual([]);
  });
});

describe('permState: the two expo-location answers as one state', () => {
  const g = { status: 'granted', granted: true }, d = { status: 'denied', granted: false }, u = { status: 'undetermined', granted: false };
  it('maps', () => {
    expect(permState(g, g)).toBe('always');
    expect(permState(g, d)).toBe('while_in_use');   // the Android 10+ second step is missing
    expect(permState(g, u)).toBe('while_in_use');
    expect(permState(g, null)).toBe('while_in_use');
    expect(permState(d, null)).toBe('denied');
    expect(permState(u, null)).toBe('undetermined');
    expect(permState(d, g)).toBe('denied');          // background without foreground is not usable
    expect(permState(undefined, undefined)).toBe('denied');
  });
});

describe('trailBackoffMs', () => {
  it('climbs 30 s, 1, 2, 5, 10 min and stops at 15 min', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 50].map(trailBackoffMs)).toEqual([30_000, 60_000, 120_000, 300_000, 600_000, 900_000, 900_000, 900_000]);
    expect(trailBackoffMs(0)).toBe(30_000);
  });
});
