// The build's PIN length is a deploy input; the server's setting decides. A phone built for 4 digits against a server that wants 6 stores nothing.
import { expect, it, vi } from 'vitest';

vi.mock('@/field/platform/secureStore', async () => (await import('./nativeFakes')).secureStoreFake);
vi.mock('@/field/platform/sqlite', async () => (await import('./nativeFakes')).sqliteFake);
vi.mock('@/field/platform/kvStore', async () => ({ default: (await import('./nativeFakes')).kvFake }));
vi.mock('@/field/platform/crypto', async () => (await import('./nativeFakes')).cryptoFake);
vi.mock('@/field/platform/media', async () => { const f = await import('./nativeFakes'); return { ...f.imagePickerFake, File: f.FileFake }; });
vi.mock('@/field/platform/location', async () => (await import('./nativeFakes')).locationFake);
vi.mock('@/field/platform/taskManager', async () => (await import('./nativeFakes')).taskManagerFake);
vi.mock('@/field/platform/device', async () => (await import('./nativeFakes')).deviceFake);
vi.mock('@/field/platform/netinfo', async () => ({ default: (await import('./nativeFakes')).netInfoFake }));

import { composePhone } from '../compose';
import { say } from '../messages';
import { INVITE, fakeServer } from './nativeFakes';

it('activation is refused, and nothing is kept, when the server pin_length differs from the build', async () => {
  const server = fakeServer();   // its device_settings.pin_length is 6
  const phone = await composePhone({ pinLength: 4, appVersion: '0.1.0', baseUrl: 'https://api.fieldops.test', timeoutMs: 1000, fetch: server.fetch, now: () => new Date() });
  expect(await phone.activate(INVITE.phone, INVITE.code, '1357', '1357')).toEqual({ ok: false, code: 'pin_length_mismatch' });
  expect(phone.session.get()).toBeNull();
  expect(phone.route()).toBe('activate');
  expect(say('pin_length_mismatch')).toMatch(/PIN length/);
  phone.stop();
});
