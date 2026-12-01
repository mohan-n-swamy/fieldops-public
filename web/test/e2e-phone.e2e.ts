// One phone, driven by tools/e2e/e2e.mjs. composePhone runs exactly as PhoneApp.tsx builds it; only the platform adapters are the graph test's fakes, and the
// fetch is the real one (cut off while the phone is "offline"). Inputs come from env; progress goes to E2E_DIR/<name>.log and phase files.
//   E2E_MODE=full  : activate, PIN, consent, Today, check in OFFLINE inside the fence, come online and sync with the selfie, [wait phase2.go], break, check out
//   E2E_MODE=hold  : activate, PIN, consent, Today, check in ONLINE at the GPS given (outside the fence), expect the punch to be held,
//                    [wait <name>.go] then raise an FA-03 correction "add missed check-out" for a supervisor to decide on the web queue
import { expect, it, vi } from 'vitest';
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

vi.mock('@/field/platform/secureStore', async () => (await import('../src/field/app/__tests__/nativeFakes')).secureStoreFake);
vi.mock('@/field/platform/sqlite', async () => (await import('../src/field/app/__tests__/nativeFakes')).sqliteFake);
vi.mock('@/field/platform/kvStore', async () => ({ default: (await import('../src/field/app/__tests__/nativeFakes')).kvFake }));
vi.mock('@/field/platform/crypto', async () => (await import('../src/field/app/__tests__/nativeFakes')).cryptoFake);
vi.mock('@/field/platform/media', async () => { const f = await import('../src/field/app/__tests__/nativeFakes'); return { ...f.imagePickerFake, File: f.FileFake }; });
// like the graph test's fake, but the fix is stamped now: a fix older than geo_fix_max_age_s is low trust on the real server
vi.mock('@/field/platform/location', async () => {
  const { world, locationFake } = await import('../src/field/app/__tests__/nativeFakes');
  return { ...locationFake, getCurrentPositionAsync: async () => ({ coords: { ...world.fix }, timestamp: Date.now(), mocked: false }) };
});
vi.mock('@/field/platform/taskManager', async () => (await import('../src/field/app/__tests__/nativeFakes')).taskManagerFake);
vi.mock('@/field/platform/device', async () => (await import('../src/field/app/__tests__/nativeFakes')).deviceFake);
vi.mock('@/field/platform/netinfo', async () => ({ default: (await import('../src/field/app/__tests__/nativeFakes')).netInfoFake }));

import { AUDIT_REASON, CONSENT_DECISION, CONSENT_PURPOSE, CORRECTION_KIND, CORRECTION_REASON, DIRECTION } from '@backend/shared/state-codes';
import type { NoticeLang } from '@backend/shared/wire';
import { composePhone } from '../src/field/app/compose';
import { world } from '../src/field/app/__tests__/nativeFakes';

const env = (k: string): string => { const v = process.env[k]; if (!v) throw new Error(`STOP: ${k} is required`); return v; };
const DIR = env('E2E_DIR'), NAME = env('E2E_NAME'), MODE = env('E2E_MODE');
const say = (s: string) => appendFileSync(join(DIR, `${NAME}.log`), s + '\n');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function waitFor(file: string, ms = 240000) { const t0 = Date.now(); while (!existsSync(join(DIR, file))) { if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${file}`); await sleep(200); } }
const PIN = '135790';

it(`phone ${NAME} (${MODE})`, async () => {
  world.fix = { latitude: Number(env('E2E_LAT')), longitude: Number(env('E2E_LNG')), accuracy: 8 };
  // the real network, cut while "offline"
  const phoneFetch = ((u: string, i: RequestInit) => (world.online ? fetch(u, i) : Promise.reject(new TypeError('Network request failed')))) as unknown as typeof fetch;
  const phone = await composePhone({ pinLength: 6, appVersion: '0.1.0', baseUrl: env('E2E_BASE'), timeoutMs: 15000, fetch: phoneFetch, now: () => new Date() });
  phone.setPinPrompt(async () => PIN);
  expect(phone.route()).toBe('activate');

  const a = await phone.activate(env('E2E_PHONE'), env('E2E_CODE'), PIN, PIN);
  expect(a).toMatchObject({ ok: true });
  say('activated');
  expect(phone.route()).toBe('consent');
  // D-LANG: phone A reads every notice in Hindi through the one-call route (E126) and accepts in Hindi; the others read English
  const LANG = (process.env.E2E_LANG ?? 'en') as NoticeLang;
  const all = await phone.loadNoticesFor(LANG); expect(all.ok).toBe(true);
  for (const p of [CONSENT_PURPOSE.face_match, CONSENT_PURPOSE.location_at_punch, CONSENT_PURPOSE.location_trail, CONSENT_PURPOSE.document_storage]) {
    const n = await phone.loadNotice(p, LANG);
    expect(n.ok).toBe(true);
    if (n.ok && LANG === 'hi') { expect(n.notice.language).toBe('hi'); expect(n.notice.body_text).toContain('ई2ई'); say(`read purpose ${p} in Hindi: ${n.notice.body_text}`); }
    expect((await phone.saveConsent(p, n.ok ? n.notice.notice_id : null, CONSENT_DECISION.granted, undefined, LANG)).ok).toBe(true);
  }
  expect(phone.route()).toBe('field_tabs');
  say('consented');

  const t = await phone.loadToday();
  expect(t).not.toBeNull();
  expect(t!.screen.mode).toBe('off');
  expect(t!.screen.shift).not.toBeNull();
  say(`today ok: ${t!.screen.shift!.post} @ ${t!.screen.shift!.branch}`);

  if (MODE === 'full') {
    world.setOnline(false);
    const out = await phone.punch(DIRECTION.in);
    expect(out).toMatchObject({ ok: true, device_seq: 1 });
    const rows = await phone.ports.outbox.list();
    expect(rows.map(r => [r.status, r.payload.direction, r.payload.offline])).toEqual([['pending', 1, true]]);
    expect(await phone.ports.outbox.listMedia()).toHaveLength(1);
    say('checked in offline: outbox holds 1 event + 1 selfie, nothing sent');
    world.setOnline(true);
    await phone.idle();
    const sent = await phone.ports.outbox.list();
    expect(sent.map(r => r.status)).toEqual(['acked']);
    expect(await phone.ports.outbox.listMedia()).toHaveLength(0);
    const on = (await phone.loadToday())!;
    expect(on.screen.mode).toBe('on_duty');
    say(`synced: result state ${sent[0]!.last_result?.state}, selfie uploaded, Today mode on_duty`);
    writeFileSync(join(DIR, `${NAME}.phase1`), 'ok');
    await waitFor('phase2.go');
    expect(await phone.punch(DIRECTION.break_start)).toMatchObject({ ok: true });
    await phone.idle();
    expect((await phone.todayState())!.screen.mode).toBe('on_break');
    expect(await phone.punch(DIRECTION.break_end)).toMatchObject({ ok: true });
    await phone.idle();
    expect(await phone.punch(DIRECTION.out)).toMatchObject({ ok: true });
    await phone.idle();
    const end = (await phone.loadToday())!;
    expect(end.screen.mode).toBe('off');
    say('break start, break end, check out: synced, Today off duty');
    writeFileSync(join(DIR, `${NAME}.phase2`), 'ok');
  } else {
    const out = await phone.punch(DIRECTION.in);
    expect(out).toMatchObject({ ok: true });
    await phone.idle();
    const rows = await phone.ports.outbox.list();
    say(`outside-fence punch sent: status ${rows[0]!.status}, result ${JSON.stringify(rows[0]!.last_result)}`);
    writeFileSync(join(DIR, `${NAME}.phase1`), JSON.stringify(rows[0]!.last_result ?? null));
    await waitFor(`${NAME}.go`);
    const mp = await phone.mePosts(); expect(mp).toMatchObject({ ok: true });
    const post_ref = mp.ok ? mp.data.posts[0]!.post_ref : '';
    const r = await phone.requestCorrection({ kind: CORRECTION_KIND.add_missed_out, target_event_ref: null, proposed_value: { effective_at: new Date().toISOString(), post_ref }, reason_code: AUDIT_REASON.other,
      reason_text: 'e2e: forgot to check out', request_reason: CORRECTION_REASON.forgot_check_out });
    say(`correction answer: ${JSON.stringify(r)}`);
    expect(r).toMatchObject({ ok: true });
    const own = await phone.http.get('/v1/me/corrections');
    expect(JSON.stringify(own.json)).toContain('"state":2201');   // listed as waiting
    say('correction requested from the phone: waiting');
    writeFileSync(join(DIR, `${NAME}.phase2`), 'ok');
  }
  phone.stop();
});
