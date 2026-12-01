import { describe, it, expect, vi } from 'vitest';
import { evaluateStored, moveEvent, PunchError, type Deps, type WriteDeps } from '../src/modules/attendance/service';
import { SettingMissing } from '../src/modules/attendance/settings';
import { attendanceRepo, type AttendanceRepo, type StoredEvent } from '../src/modules/attendance/repo';
import type { AttendanceStore } from '../src/modules/history/types';

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const AT = '2026-11-12T12:00:05.000Z';
const stored = (over: Partial<StoredEvent> = {}): StoredEvent => ({
  event_id: ID(1), origin: 1, staff_ref: ID(2), direction: 1, method: 2, fallback_reason: 0,   // D-FACE: a clean punch is a face punch
  branch_ref: ID(10), post_ref: ID(3), schedule_ref: ID(4), assignment_ref: null, off_plan_reason: null,
  lat_e6: 500, lng_e6: 0, accuracy_m: 10, geo_fixed_at: '2026-11-12T12:00:00.000Z', mock_location: false, integrity: 1,
  selfie_media_ref: ID(6), effective_at: AT, clock_skew: false, role_type: 1, role_ref: ID(7), state: 2002, check_result: null,
  device_ref: ID(20), ...over,
});
// Test-only setting values, returned by a fake tx. NOT production values.
const SETTINGS: Record<string, unknown> = { geo_accuracy_max_m: 50, geo_fix_max_age_s: 30, geo_max_speed_mps: 100, geo_tolerance_m: 20, allow_any_site: false };
const SID = (k: string) => ID(100 + Object.keys(SETTINGS).indexOf(k)); // test setting_id per key
const tx = (settings = SETTINGS) => ({
  query: vi.fn(async (sql: string, p?: unknown[]) => {
    if (/current_user/.test(sql)) return { rows: [{ r: 'fo_attendance' }] };
    if (Array.isArray(p?.[1])) // C04 loadSettings and C06 settingIds: one query for a list of keys, rows of { key, value, setting_id }
      return { rows: (p![1] as string[]).filter(k => k in settings).map(k => ({ key: k, value: settings[k], setting_id: SID(k) })) };
    const key = p?.[1] as string; // C06 readSetting: one key
    return { rows: key in settings ? [{ value: settings[key] }] : [] };
  }),
});

function deps(over: Partial<StoredEvent> = {}, assignments = [{ assignment_ref: ID(5), schedule_ref: ID(4), post_ref: ID(3), state: 1802 }]) {
  const calls = { writes: [] as string[], audit: [] as any[], moved: [] as any[] };
  const write = (name: string) => async () => { calls.writes.push(name); };
  const repo: AttendanceRepo = {
    ...attendanceRepo,
    postInfo: async (_t, p) => (p === ID(99) ? null : { branch_ref: ID(10), org_ref: ID(11), time_zone: 'UTC', lat_e6: 0, lng_e6: 0, geo_radius_m: 100 }),
    insertReceived: write('insertReceived') as any,
    applyCheck: write('applyCheck') as any,
    get: async () => stored(over),
    move: async (_t, id, from, to) => { calls.moved.push({ id, from, to }); },
    staffState: async () => 1104,
    roleFaceRequired: async () => false,
    prevFix: async () => null,
    assignmentsOn: async () => assignments,
  };
  const d: Deps = {
    repo,
    deviceState: async () => 4102,
    faceTemplate: async () => ({ template_ref: ID(8) }),
    faceMatch: async () => ({ pass: true, score: 9000, liveness: 'pass', reason: 'ok' }),
  };
  const w: WriteDeps = { repo, audit: async (_t, a) => { calls.audit.push(a); return calls.audit.length; } };
  return { d, w, calls };
}

describe('evaluateStored (C02 evaluate port)', () => {
  it('a clean punch returns a pass with the radius and distance, and writes nothing', async () => {
    const { d, calls } = deps();
    const g = await evaluateStored(tx() as any, d, ID(1));
    expect(g).toMatchObject({ check_result: 1, check_reasons: [], geo_inside: true, geo_radius_m: 100, geo_distance_m: 56 });
    expect(g.settings_bound).toEqual(Object.fromEntries(Object.keys(SETTINGS).map(k => [k, SID(k)]))); // every key the check read
    expect(calls.writes).toEqual([]); expect(calls.audit).toEqual([]);
  });
  it('a failed check returns code 9 and writes nothing (C02 applies it and raises the exception)', async () => {
    const { d, calls } = deps({}, []); // no confirmed assignment: off plan, code 9
    expect(await evaluateStored(tx() as any, d, ID(1))).toMatchObject({ check_result: 2, check_reasons: [9] });
    expect(calls.writes).toEqual([]); expect(calls.audit).toEqual([]);
  });
  it('an event not in 2002 is refused', async () => {
    const { d } = deps({ state: 2004, check_result: 1 });
    await expect(evaluateStored(tx() as any, d, ID(1))).rejects.toThrow(/not in 2002/);
  });
  it('an unset geo setting comes back held with reason settings_missing, naming the key, and writes nothing', async () => {
    const { d, calls } = deps();
    const { geo_tolerance_m: _drop, ...rest } = SETTINGS;
    expect(await evaluateStored(tx(rest) as any, d, ID(1))).toMatchObject({ check_result: 2, check_reasons: [11], note: expect.stringContaining('geo_tolerance_m') });
    const { geo_accuracy_max_m: _drop2, ...rest2 } = SETTINGS;
    expect(await evaluateStored(tx(rest2) as any, d, ID(1))).toMatchObject({ check_result: 2, check_reasons: [11], note: expect.stringContaining('geo_accuracy_max_m') });
    expect(calls.writes).toEqual([]);
  });
});

describe('attendanceRepo as C02 AttendanceStore', () => {
  it('has the five methods C02 declares', () => {
    const s: AttendanceStore = attendanceRepo; // also a compile-time check
    expect(['byEventId', 'seqSeen', 'deviceSeqs', 'insertReceived', 'applyCheck'].every(k => typeof (s as any)[k] === 'function')).toBe(true);
  });
  it('applyCheck calls C01 attendance_event_set_check with settings_bound and refuses an event not in 2002', async () => {
    const t = { query: vi.fn(async (_sql: string, _p?: unknown[]) => ({ rows: [{ ok: false }] })) };
    const group_c = { geo_radius_m: 100, geo_distance_m: 0, geo_inside: true, geo_trust: 1, face_score: null, face_liveness: 3,
      template_ref: null, check_result: 1 as const, check_reasons: [], settings_bound: { geo_tolerance_m: ID(103) } };
    await expect(attendanceRepo.applyCheck(t as any, { event_id: ID(1), group_c, to_state: 2004 })).rejects.toThrow(/not in 2002/);
    expect(t.query.mock.calls[0][0]).toMatch(/attendance_event_set_check/);
    expect(t.query.mock.calls[0][1]).toEqual([ID(1), 2004, 100, 0, true, 1, null, 3, null, 1, [], JSON.stringify({ geo_tolerance_m: ID(103) })]);
  });
});

describe('moveEvent', () => {
  const a = { event_id: ID(1), actor_id: ID(50), actor_role: 'supervisor' as const, via: 'E14', reason_code: 5 };
  it('allows 2003 to 2004 with an audit row', async () => {
    const { w, calls } = deps();
    await moveEvent(tx() as any, { ...a, from: 2003, to: 2004 }, w);
    expect(calls.moved).toEqual([{ id: ID(1), from: 2003, to: 2004 }]); expect(calls.audit).toHaveLength(1);
  });
  it('refuses 2005 to 2004 and 2002 to 2005', async () => {
    const { w } = deps();
    await expect(moveEvent(tx() as any, { ...a, from: 2005, to: 2004 }, w)).rejects.toBeInstanceOf(PunchError);
    await expect(moveEvent(tx() as any, { ...a, from: 2002, to: 2005 }, w)).rejects.toBeInstanceOf(PunchError);
  });
  it('the repo move calls C01 attendance_event_move and throws when the row is not in from', async () => {
    const t = { query: vi.fn(async (_sql: string, _p?: unknown[]) => ({ rows: [{ ok: false }] })) };
    await expect(attendanceRepo.move(t as any, ID(1), 2003, 2004)).rejects.toThrow(/not in 2003/);
    expect(t.query.mock.calls[0]).toEqual(['select attendance_event_move($1::uuid, $2::integer, $3::integer) as ok', [ID(1), 2003, 2004]]);
  });
});
