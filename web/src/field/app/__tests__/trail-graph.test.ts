// D-LOC through the whole phone graph: composePhone (the code App.tsx runs), the real outbox and trail store over node:sqlite, the real tracker and task body
// over a fake OS. Only the native modules and the server are fakes. Proves: starts at check-in, pauses on a break, resumes, stops at check-out and sign-out,
// never without the consent, points are sent after the punches, kept offline, dropped when refused, and the server's stop codes stop it.
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/field/platform/secureStore', async () => (await import('./nativeFakes')).secureStoreFake);
vi.mock('@/field/platform/sqlite', async () => (await import('./nativeFakes')).sqliteFake);
vi.mock('@/field/platform/kvStore', async () => ({ default: (await import('./nativeFakes')).kvFake }));
vi.mock('@/field/platform/crypto', async () => (await import('./nativeFakes')).cryptoFake);
vi.mock('@/field/platform/media', async () => { const f = await import('./nativeFakes'); return { ...f.imagePickerFake, File: f.FileFake }; });
vi.mock('@/field/platform/location', async () => (await import('./nativeFakes')).locationFake);
vi.mock('@/field/platform/taskManager', async () => (await import('./nativeFakes')).taskManagerFake);
vi.mock('@/field/platform/device', async () => (await import('./nativeFakes')).deviceFake);
vi.mock('@/field/platform/netinfo', async () => ({ default: (await import('./nativeFakes')).netInfoFake }));

import { CONSENT_DECISION, CONSENT_PURPOSE, DIRECTION } from '@backend/shared/state-codes';
import { composePhone, type Phone } from '../compose';
import { trailStore } from '../../location/trailStore';
import { INVITE, fakeServer, world } from './nativeFakes';

const server = fakeServer();
let clock = new Date('2026-11-11T04:00:00Z');
let phone: Phone;
const at = (s: number) => new Date(Date.UTC(2026, 10, 11, 4, 0, s)).toISOString();   // seconds after 04:00:00Z
const NOTICE = '11111111-1111-4111-8111-111111111111';
const sent = () => server.trailPoints.map(p => p.recorded_at);
const order = () => server.log.filter(l => l.path === '/v1/sync' || l.path === '/v1/me/location').map(l => l.path);

describe('location trail (D-LOC) on the phone', () => {
  it('activates and consents to every purpose, the trail included', async () => {
    phone = await composePhone({ pinLength: 6, appVersion: '0.1.0', baseUrl: 'https://api.fieldops.test', timeoutMs: 1000, fetch: server.fetch, now: () => clock });
    phone.setPinPrompt(async () => '135790');
    expect((await phone.activate(INVITE.phone, INVITE.code, '135790', '135790')).ok).toBe(true);
    expect(phone.route()).toBe('consent');
    for (const p of [CONSENT_PURPOSE.face_match, CONSENT_PURPOSE.location_at_punch, CONSENT_PURPOSE.document_storage]) await phone.saveConsent(p, NOTICE, CONSENT_DECISION.granted, undefined, 'te');
    expect(phone.route()).toBe('consent');                                  // the trail is still undecided: a field role is asked
    expect((await phone.saveConsent(CONSENT_PURPOSE.location_trail, NOTICE, CONSENT_DECISION.granted, undefined, 'te')).ok).toBe(true);
    expect(phone.route()).toBe('field_tabs');
    expect(server.consents.every(c => (c as { preferred_language?: string }).preferred_language === 'te')).toBe(true);   // D-LANG: the language read is sent with every decision
    expect(phone.preferredLanguage()).toBe('te');
    await phone.loadToday();
    expect(world.bg.started).toBe(false);                                   // off shift: nothing runs
    expect(phone.trailStatus().plan).toEqual({ action: 'stop', why: 'off_shift' });
  });

  it('starts at check-in with the interval from E05, no distance filter, a foreground-service notice', async () => {
    expect(await phone.punch(DIRECTION.in)).toMatchObject({ ok: true });
    await phone.idle();
    expect(world.bg.started).toBe(true);
    expect(world.bg.options).toMatchObject({ timeInterval: 60_000, distanceInterval: 0, accuracy: 4, deferredUpdatesInterval: 0, foregroundService: { notificationTitle: expect.stringContaining('recording') } });
    expect(phone.trailStatus()).toMatchObject({ plan: { action: 'run', why: 'recording' }, perm: 'always', running: true, gps_on: true, every_s: 60 });
  });

  it('keeps one fix per interval in the outbox and sends them after the punches', async () => {
    await world.deliver([{ at: at(0) }, { at: at(30) }, { at: at(60), mocked: true }]);   // the middle one is thinned (iOS can deliver faster than timeInterval)
    expect(trailStore.list(10).map(p => p.recorded_at)).toEqual([at(0), at(60)]);
    await phone.sync();
    expect(sent()).toEqual([at(0), at(60)]);
    expect(server.trailPoints[1]).toMatchObject({ lat_e6: 12971600, lng_e6: 77594600, mock_location: true });   // the mock flag goes with the point
    expect(trailStore.count()).toBe(0);
    expect(order().lastIndexOf('/v1/sync')).toBeLessThan(order().lastIndexOf('/v1/me/location'));
  });

  it('the background task sends by itself with no screen: session from the store, due points out, backoff after a 503', async () => {
    const env = { ...process.env }, realFetch = globalThis.fetch;
    process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.fieldops.test'; process.env.EXPO_PUBLIC_HTTP_TIMEOUT_MS = '1000'; globalThis.fetch = server.fetch as typeof fetch;
    try {
      await world.deliver([{ at: at(120) }]);                                   // the task alone: no phone.sync()
      expect(sent()).toContain(at(120)); expect(trailStore.count()).toBe(0);
      world.kv.delete('fieldops.trail.send');                                  // clear the last-send note so the next case starts clean
      server.ctl.loc = 'down'; await world.deliver([{ at: at(180) }]);
      expect(trailStore.count()).toBe(1);                                      // 503: kept on disk
      expect(trailStore.sendState().failures).toBe(1);
      await world.deliver([{ at: at(240) }]);                                  // inside the backoff: kept, no call
      expect(trailStore.count()).toBe(2);
      server.ctl.loc = 'ok'; await phone.sync();                               // the app forces past the backoff
      expect(trailStore.count()).toBe(0); expect(sent()).toEqual(expect.arrayContaining([at(180), at(240)]));
      expect(trailStore.sendState()).toEqual({ failures: 0, next_at: 0 });
    } finally { process.env = env; globalThis.fetch = realFetch; }
  });

  it('pauses at break start, resumes at break end', async () => {
    const stops = world.bg.stopCount, starts = world.bg.startCount;
    clock = new Date('2026-11-11T04:05:00Z');
    expect(await phone.punch(DIRECTION.break_start)).toMatchObject({ ok: true });
    expect(world.bg.started).toBe(false); expect(world.bg.stopCount).toBe(stops + 1);
    expect(phone.trailStatus().plan).toEqual({ action: 'pause', why: 'on_break' });
    clock = new Date('2026-11-11T04:20:00Z');
    expect(await phone.punch(DIRECTION.break_end)).toMatchObject({ ok: true });
    await phone.idle();
    expect(world.bg.started).toBe(true); expect(world.bg.startCount).toBe(starts + 1);
  });

  it('offline: points wait on the phone and go when the network is back; a resend is harmless', async () => {
    await world.deliver([{ at: at(1200) }, { at: at(1260) }]);
    world.setOnline(false);
    await phone.sync();
    expect(trailStore.count()).toBe(2); expect(sent()).not.toContain(at(1200));
    world.setOnline(true); await phone.idle();                              // the reconnect runs sync
    expect(sent()).toEqual(expect.arrayContaining([at(0), at(60), at(1200), at(1260)]));
    expect(trailStore.count()).toBe(0);
  });

  it('keeps the batch on a 503, drops a point the server refuses', async () => {
    await world.deliver([{ at: at(1320) }]);
    server.ctl.loc = 'down'; await phone.sync();
    expect(trailStore.count()).toBe(1);
    server.ctl.loc = 'ok'; server.ctl.locRefuse.add(at(1320));
    await phone.sync();
    expect(trailStore.count()).toBe(0);                                      // refused is final: never resent
    expect(sent()).not.toContain(at(1320));
  });

  it('retention_not_set from the server stops it and clears the queue; recording: true lets it start again', async () => {
    await world.deliver([{ at: at(1380) }]);
    server.ctl.loc = 'retention_not_set'; server.ctl.recording = false;
    await phone.sync();
    expect(trailStore.count()).toBe(0); expect(world.bg.started).toBe(false);
    expect(phone.trailStatus().plan).toEqual({ action: 'stop', why: 'server_not_set' });
    server.ctl.loc = 'ok'; server.ctl.recording = true;
    expect((await phone.myLocationToday()).ok).toBe(true);                  // E124 says recording: true
    await phone.reconcileTrail();
    expect(world.bg.started).toBe(true);
  });

  it('never runs without the consent, even on shift', async () => {
    await phone.saveConsent(CONSENT_PURPOSE.location_trail, NOTICE, CONSENT_DECISION.withdrawn);
    expect(world.bg.started).toBe(false);
    expect(phone.trailStatus().plan).toEqual({ action: 'stop', why: 'no_consent' });
    await phone.saveConsent(CONSENT_PURPOSE.location_trail, NOTICE, CONSENT_DECISION.granted);
    expect(world.bg.started).toBe(true);
  });

  it('a refused permission is shown, not retried on every screen load', async () => {
    world.bg.fg = false; world.bg.perm = false;
    await phone.saveConsent(CONSENT_PURPOSE.location_trail, NOTICE, CONSENT_DECISION.declined);
    await phone.saveConsent(CONSENT_PURPOSE.location_trail, NOTICE, CONSENT_DECISION.granted);
    expect(phone.trailStatus()).toMatchObject({ plan: { action: 'run' }, perm: 'denied', running: false });
    const starts = world.bg.startCount;
    await phone.loadToday(); await phone.loadToday();
    expect(world.bg.startCount).toBe(starts);
    world.bg.fg = true; world.bg.perm = true;
    await phone.reconcileTrail();                                              // the worker fixed it in the settings: it starts with no new dialog
    expect(world.bg.started).toBe(true); expect(phone.trailStatus()).toMatchObject({ perm: 'always', running: true });
  });

  it('with only While using the app it still records, and Today is told to ask for Allow all the time', async () => {
    world.bg.perm = false;
    await phone.reconcileTrail();
    expect(world.bg.started).toBe(true);
    expect(phone.trailStatus()).toMatchObject({ perm: 'while_in_use', running: true });
    world.bg.perm = true; await phone.reconcileTrail();
    expect(phone.trailStatus().perm).toBe('always');
  });

  it('stops at check-out; sign-out erases what is left', async () => {
    clock = new Date('2026-11-11T12:00:00Z');
    expect(await phone.punch(DIRECTION.out)).toMatchObject({ ok: true });
    await phone.idle();
    expect(world.bg.started).toBe(false);
    expect(phone.trailStatus().plan).toEqual({ action: 'stop', why: 'off_shift' });
    expect(trailStore.keep([{ lat: 12.9, lng: 77.5, accuracy: 5, timestamp: Date.parse(at(9000)) }])).toBe(0);   // a late fix the OS delivers after the stop is dropped, so it cannot reach the next worker's queue
    expect(trailStore.count()).toBe(0);
    world.setOnline(false);
    expect(await phone.signOut()).toEqual({ ok: true });
    expect(trailStore.count()).toBe(0);
    expect(world.bg.started).toBe(false);
    phone.stop();
  });
});
