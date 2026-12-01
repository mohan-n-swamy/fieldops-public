import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import { connect, fixtures, type Fx } from './helpers';
import { exitEpisodes, ingestPoints, movementForDay, shiftsWithOpenExit, syncExits, exitViews, trailForDay, type ExitPoint, type ExitRules, type RaiseExit } from '../src/modules/attendance/trail';
import { SETTING_PROVENANCE, SETTING_SCOPE, SETTING_STATE } from '../src/shared/state-codes';
import { classifyFix, insideOf } from '../src/adapters/geo';
import { autoClear, dayledgerDeps, raise } from '../src/modules/dayledger';

// R10 exit episodes. Pure rule first (fixed point lists), then the database through ingestPoints, the sweep and the queue read.
const MIN = 60_000, T0 = Date.parse('2026-11-12T04:00:00Z');
const P = (min: number, dist: number, o: Partial<ExitPoint> = {}): ExitPoint => ({ at: T0 + min * MIN, dist_m: dist, accuracy_m: 10, mock: false, ...o });
const R = (o: Partial<ExitRules> = {}): ExitRules => ({ n: 3, radius_m: 300, tolerance_m: 0, breaks: [], check_out: null, ...o });
const IN = 50, OUT = 900;   // metres from the post: inside / certainly outside (900 - 10 > 300)
const iso = (min: number) => new Date(T0 + min * MIN).toISOString();

describe('exitEpisodes (pure): the rule in fixed lists', () => {
  // Review 2026-11-13 (cross-provider): a weak fix is no evidence either way.
  it('weak: a poor fix near the area does not close an open exit (it could still be outside)', () => {
    const r = R({ radius_m: 100, tolerance_m: 25 });
    const poor = [P(3, 120, { accuracy_m: 100 }), P(4, 120, { accuracy_m: 100 }), P(5, 120, { accuracy_m: 100 })];
    expect(exitEpisodes([P(0, 200, { accuracy_m: 5 }), P(1, 200, { accuracy_m: 5 }), P(2, 200, { accuracy_m: 5 }), ...poor], r)[0]!.returned_at).toBeNull();
  });
  it('weak: a fix with no stated error is not counted as outside or inside', () => {
    const r = R({ radius_m: 100, tolerance_m: 25 });
    expect(exitEpisodes([P(0, 130, { accuracy_m: null }), P(1, 130, { accuracy_m: null }), P(2, 130, { accuracy_m: null })], r)).toEqual([]);
  });
  it('weak: poor fixes between outside points do not hide an exit, and a mock fix does not set the distance', () => {
    const weak = (m: number) => P(m, 310, { accuracy_m: 80 });
    const e = exitEpisodes([P(0, OUT), weak(1), P(2, OUT), weak(3), P(4, OUT), P(5, 10_000, { mock: true })], R());
    expect(e).toHaveLength(1); expect(e[0]!.left_at).toBe(iso(0)); expect(e[0]!.max_distance_m).toBe(900);
  });
  it('weak: outside points far apart in time are not one run', () => {
    expect(exitEpisodes([P(0, OUT), P(30, OUT), P(60, OUT)], R())).toEqual([]);
    expect(exitEpisodes([P(0, OUT), P(30, OUT), P(31, OUT), P(32, OUT)], R())[0]!.left_at).toBe(iso(30));
  });
  it('starts at the first of N certainly-outside points in a row, and stays open until N inside points', () => {
    expect(exitEpisodes([P(0, IN), P(1, OUT), P(2, OUT)], R())).toEqual([]);   // two are not three
    expect(exitEpisodes([P(0, IN), P(1, OUT), P(2, OUT), P(3, OUT), P(4, 400)], R())).toEqual([{ left_at: iso(1), returned_at: null, max_distance_m: 900, points: 4 }]);
  });
  it('return: closes at the first of N inside points in a row; two inside points are not enough', () => {
    const out = [P(1, OUT), P(2, OUT), P(3, OUT)];
    expect(exitEpisodes([...out, P(4, IN), P(5, IN)], R())[0]!.returned_at).toBeNull();
    expect(exitEpisodes([...out, P(4, IN), P(5, IN), P(6, IN)], R())).toEqual([{ left_at: iso(1), returned_at: iso(4), max_distance_m: 900, points: 3 }]);
    expect(exitEpisodes([...out, P(4, IN), P(5, IN), P(6, OUT), P(7, IN), P(8, IN)], R())[0]!.returned_at).toBeNull();   // an outside point breaks the inside run
  });
  it('return: flapping at the fence edge neither opens nor closes an episode', () => {
    const edge = Array.from({ length: 20 }, (_, i) => P(i, i % 2 ? OUT : IN));
    expect(exitEpisodes(edge, R())).toEqual([]);
    const open = [P(0, OUT), P(1, OUT), P(2, OUT), ...Array.from({ length: 20 }, (_, i) => P(3 + i, i % 2 ? OUT : IN))];
    expect(exitEpisodes(open, R())).toHaveLength(1); expect(exitEpisodes(open, R())[0]!.returned_at).toBeNull();
  });
  it('weak: a mock fix and a weak fix never start an episode, and never end one', () => {
    expect(exitEpisodes([P(0, OUT, { mock: true }), P(1, OUT, { mock: true }), P(2, OUT, { mock: true })], R())).toEqual([]);
    expect(exitEpisodes([P(0, OUT, { accuracy_m: 5000 }), P(1, OUT, { accuracy_m: 5000 }), P(2, OUT, { accuracy_m: 5000 })], R())).toEqual([]);
    expect(exitEpisodes([P(0, OUT), P(1, OUT, { mock: true }), P(2, OUT)], R())).toEqual([]);   // a mock fix in the middle breaks the run
    const open = [P(0, OUT), P(1, OUT), P(2, OUT)];
    expect(exitEpisodes([...open, P(3, IN, { mock: true }), P(4, IN, { mock: true }), P(5, IN, { mock: true })], R())[0]!.returned_at).toBeNull();
    expect(exitEpisodes([...open, P(3, IN, { accuracy_m: 5000 }), P(4, IN, { accuracy_m: 5000 }), P(5, IN, { accuracy_m: 5000 })], R())[0]!.returned_at).toBeNull();
  });
  it('the tolerance widens the fence both ways', () => {
    expect(exitEpisodes([P(0, 320), P(1, 320), P(2, 320)], R({ tolerance_m: 0 }))).toHaveLength(1);   // 320 - 10 > 300
    expect(exitEpisodes([P(0, 320), P(1, 320), P(2, 320)], R({ tolerance_m: 50 }))).toEqual([]);
  });
  it('break: an exit ends where a break starts; the points of a break are not judged; the next stretch starts afresh', () => {
    const pts = [P(0, OUT), P(1, OUT), P(2, OUT), P(10, OUT), P(11, OUT), P(20, OUT), P(21, OUT), P(22, OUT)];
    const ep = exitEpisodes(pts, R({ breaks: [{ start: T0 + 5 * MIN, end: T0 + 15 * MIN }] }));
    expect(ep).toEqual([{ left_at: iso(0), returned_at: iso(5), max_distance_m: 900, points: 3 }, { left_at: iso(20), returned_at: null, max_distance_m: 900, points: 3 }]);   // 10 and 11 are in the break; two of them would not start one anyway
    expect(exitEpisodes([P(10, OUT), P(11, OUT), P(12, OUT)], R({ breaks: [{ start: T0 + 5 * MIN, end: T0 + 15 * MIN }] }))).toEqual([]);   // three outside points, all during the break
    expect(exitEpisodes([P(0, OUT), P(1, OUT), P(2, OUT)], R({ breaks: [{ start: T0 + 5 * MIN, end: null }] }))[0]!.returned_at).toBe(iso(5));   // still on that break
  });
  it('check-out while out: the exit ends at check-out; points after it are not judged', () => {
    expect(exitEpisodes([P(0, OUT), P(1, OUT), P(2, OUT), P(30, OUT)], R({ check_out: T0 + 10 * MIN }))).toEqual([{ left_at: iso(0), returned_at: iso(10), max_distance_m: 900, points: 3 }]);
  });
  it('out and back in one list, then a second exit: two episodes, oldest first; input order does not matter (late batch)', () => {
    const pts = [P(0, OUT), P(1, OUT), P(2, 1200), P(3, IN), P(4, IN), P(5, IN), P(10, OUT), P(11, OUT), P(12, OUT)];
    const want = [{ left_at: iso(0), returned_at: iso(3), max_distance_m: 1200, points: 3 }, { left_at: iso(10), returned_at: null, max_distance_m: 900, points: 3 }];
    expect(exitEpisodes(pts, R())).toEqual(want);
    expect(exitEpisodes([...pts].reverse(), R())).toEqual(want);
  });
  it('return: a fix within the fence closes the exit even with a modest error, the same place the board calls inside; a fix whose error is bigger than the fence closes nothing', () => {
    const out = [P(0, 900), P(1, 900), P(2, 900)], at80 = (min: number, acc: number) => P(min, 80, { accuracy_m: acc });
    expect(exitEpisodes([...out, at80(3, 50), at80(4, 50), at80(5, 50)], R({ radius_m: 120 }))[0]!.returned_at).toBe(iso(3));   // 80 m from the post, 50 m error, radius 120: inside
    expect(exitEpisodes([...out, at80(3, 400), at80(4, 400), at80(5, 400)], R({ radius_m: 120 }))[0]!.returned_at).toBeNull();   // an error of 400 m says nothing
  });
  it('N of 0 is no rule', () => expect(exitEpisodes([P(0, OUT), P(1, OUT)], R({ n: 0 }))).toEqual([]));
});

let db: Client;
beforeAll(async () => { db = await connect(); });
afterAll(async () => { await db.end(); });
const inTx = (fn: () => Promise<void>) => async () => { await db.query('begin'); try { await fn(); } finally { await db.query('rollback'); } };

const S = { retention_days: 30, tolerance_ms: 60_000, geo_tolerance_m: 0, out_points: 3, stale_after_min: 10 };
const LAT = 12_000_000, LNG = 77_000_000, FAR = 20_000;   // about 2.2 km north of the post
/** A worker on shift: a check-in `ago` minutes back, a phone, and the location consent. Breaks and check-out are added with punch(). */
async function onShift(ago = 180, checkInState = 2004) {
  const f = await fixtures(db), device = randomUUID(), event = randomUUID(), start = Date.now() - ago * MIN;
  await db.query(`insert into device (device_id, staff_ref, platform, app_version, created_at, created_by, state) values ($1,$2,1,'1',now(),$2,4102)`, [device, f.staff]);
  await db.query(`insert into consent_record (consent_id, staff_ref, purpose, notice_ref, language, decision, decided_at, request_id, state, created_at, created_by) values ($1,$2,4,$3,'en',1,now(),$4,2302,now(),$2)`, [randomUUID(), f.staff, randomUUID(), randomUUID()]);
  let seq = 1;
  const punch = async (direction: number, min: number, id = randomUUID(), state = 2004) => {
    await db.query(`insert into attendance_event (event_id, schema_version, origin, staff_ref, created_by, device_ref, device_seq, direction, occurred_at, branch_ref, post_ref, method, offline, received_at, effective_at, role_ref, role_type, payload_hash, state)
      values ($1,1,1,$2,$2,$3,$4,$5,$6,$7,$8,1,false,$6,$6,$9,1,'\\x00',$10)`, [id, f.staff, device, ++seq, direction, new Date(start + min * MIN).toISOString(), f.branch, f.post, f.role, state]);
    return id;
  };
  await punch(1, 0, event, checkInState);
  return { f, device, event, start, punch };
}
type W = Awaited<ReturnType<typeof onShift>>;
const pt = (w: W, min: number, o: { far?: boolean; acc?: number; mock?: boolean } = {}) =>
  ({ recorded_at: new Date(w.start + min * MIN).toISOString(), lat_e6: LAT + (o.far === false ? 0 : FAR), lng_e6: LNG, accuracy_m: o.acc ?? 10, mock_location: o.mock ?? false, source: 1 });
const away = (w: W, min: number, o = {}) => pt(w, min, { far: true, ...o }), home = (w: W, min: number, o = {}) => pt(w, min, { far: false, ...o });
const close = (tx: Client, id: string, at: string) => autoClear(tx as never, { ...dayledgerDeps, now: () => new Date(at) }, id, 'test');
const open: RaiseExit = (tx, a) => raise(tx as never, dayledgerDeps, { ...a, schedule_ref: null });
const send = (w: W, points: unknown[], o: { settings?: typeof S; now?: string } = {}) =>
  ingestPoints(db as never, { staff_ref: w.f.staff, device_ref: w.device, device_sent_at: null, now: o.now ?? new Date().toISOString(), settings: o.settings ?? S, points: points as never, close: close as never, open });
const items = async (w: W) => (await db.query(`select exception_id, state, idempotency_key, resolved_by from exception_item where kind = 6 and staff_ref = $1 order by raised_at, idempotency_key`, [w.f.staff])).rows;
const sweep = (w: W) => syncExits(db as never, { shifts: [w.event], now: new Date().toISOString(), raise: false, settingsOf: async () => S, close: close as never });

describe('exit episodes in the database (through ingestPoints)', () => {
  it('once: the same exit is not raised again by a later batch, nor by a late batch that makes it start earlier', inTx(async () => {
    const w = await onShift();
    await send(w, [away(w, 10), away(w, 11), away(w, 12)]);
    expect(await items(w)).toHaveLength(1);
    await send(w, [away(w, 13), away(w, 14), away(w, 15)]);
    await send(w, [away(w, 8), away(w, 9)]);   // arrived late, from before the first point: the same episode, an earlier start
    const it = await items(w);
    expect(it).toHaveLength(1); expect(it[0].state).toBe(4201);
    expect((await db.query(`select count(*)::int as n from event_log where kind = 'exception.created' and staff_ref = $1`, [w.f.staff])).rows[0].n).toBe(1);
  }));

  it('weak: a weak fix or a mock fix never raises an item', inTx(async () => {
    const w = await onShift();
    await send(w, [away(w, 10, { acc: 5000 }), away(w, 11, { acc: 5000 }), away(w, 12, { acc: 5000 }), away(w, 13, { mock: true }), away(w, 14, { mock: true }), away(w, 15, { mock: true })]);
    expect(await items(w)).toHaveLength(0);
    await send(w, [away(w, 20), away(w, 21), away(w, 22, { mock: true })]);
    expect(await items(w)).toHaveLength(0);
  }));

  it('return: the item closes (auto-cleared by the system) after N inside points; flapping does not raise or close; a second exit is a second item', inTx(async () => {
    const w = await onShift();
    await send(w, Array.from({ length: 10 }, (_, i) => (i % 2 ? away(w, 10 + i) : home(w, 10 + i))));   // flapping at the edge
    expect(await items(w)).toHaveLength(0);
    await send(w, [away(w, 30), away(w, 31), away(w, 32)]);
    expect((await items(w))[0].state).toBe(4201);
    await send(w, [home(w, 33), home(w, 34)]);
    expect((await items(w))[0].state).toBe(4201);   // two inside points: still out
    await send(w, [home(w, 35)]);
    const first = (await items(w))[0];
    expect(first.state).toBe(4205); expect(first.resolved_by).toEqual(expect.any(String));
    await send(w, [away(w, 50), away(w, 51), away(w, 52)]);
    const two = await items(w);
    expect(two).toHaveLength(2); expect(two.map((x: any) => x.state).sort()).toEqual([4201, 4205]);
    expect((await db.query(`select count(*)::int as n from event_log where kind = 'exception.closed' and staff_ref = $1`, [w.f.staff])).rows[0].n).toBe(1);
  }));

  it('return: an exit that started and ended in one old batch is raised and closed in the same call, and is not live', inTx(async () => {
    const w = await onShift();
    await send(w, [away(w, 10), away(w, 11), away(w, 12), home(w, 13), home(w, 14), home(w, 15)]);
    const it = await items(w);
    expect(it).toHaveLength(1); expect(it[0].state).toBe(4205);
    const ev = (await db.query(`select kind, payload from event_log where kind in ('exception.created','exception.closed') and staff_ref = $1 order by event_seq`, [w.f.staff])).rows;
    expect(ev.map((e: any) => e.kind)).toEqual(['exception.created', 'exception.closed']);
    expect(ev.every((e: any) => e.payload.live === false && e.payload.kind === 6)).toBe(true);
    expect(JSON.stringify(ev)).not.toMatch(/12\.0|12000|12020|77000|lat|lng/);
  }));

  it('late batch: arrival order does not matter; the points of the exit come after the points that end it', inTx(async () => {
    const w = await onShift();
    await send(w, [home(w, 13), home(w, 14), home(w, 15)]);   // the later points arrive first
    expect(await items(w)).toHaveLength(0);
    await send(w, [away(w, 10), away(w, 11), away(w, 12)]);   // the older ones arrive after
    const it = await items(w);
    expect(it).toHaveLength(1); expect(it[0].state).toBe(4205);
  }));

  it('live: an exit still open whose last point is recent says live in the feed; an old one that arrived late does not', inTx(async () => {
    const w = await onShift(30);
    await send(w, [away(w, 1), away(w, 2), away(w, 3)]);   // 27 minutes old: stale after 10
    const w2 = await onShift(30);
    await send(w2, [away(w2, 24), away(w2, 25), away(w2, 26)]);   // 4 minutes old
    const live = async (x: W) => (await db.query(`select payload from event_log where kind = 'exception.created' and staff_ref = $1`, [x.f.staff])).rows[0].payload;
    expect(await live(w)).toEqual({ from: null, to: 4201, kind: 6, live: false });
    expect(await live(w2)).toEqual({ from: null, to: 4201, kind: 6, live: true });
  }));

  it('break: no alert while on a break; a break that starts while he is out closes the item', inTx(async () => {
    const w = await onShift();
    await w.punch(3, 20); await w.punch(4, 40);   // break from minute 20 to 40
    const r = await send(w, [away(w, 22), away(w, 23), away(w, 24)]);   // sent during the break: refused, nothing stored
    expect(r.refused).toBe(3); expect(await items(w)).toHaveLength(0);
    // out before the break
    const w2 = await onShift();
    await send(w2, [away(w2, 10), away(w2, 11), away(w2, 12)]);
    expect((await items(w2))[0].state).toBe(4201);
    await w2.punch(3, 20);   // he tells us: break starts
    expect(await shiftsWithOpenExit(db as never, 100)).toContain(w2.event);
    await sweep(w2);
    expect((await items(w2))[0].state).toBe(4205);
    await w2.punch(4, 40);
    await send(w2, [home(w2, 41), home(w2, 42), home(w2, 43)]);   // back from break inside: still one closed item, nothing reopened
    expect(await items(w2)).toHaveLength(1);
  }));

  it('check-out while out: the sweep closes the item with the check-out time as the return', inTx(async () => {
    const w = await onShift();
    await send(w, [away(w, 10), away(w, 11), away(w, 12)]);
    await w.punch(2, 30);
    await sweep(w);
    expect((await items(w))[0].state).toBe(4205);
    const v = await exitViews(db as never, [{ exception_id: (await items(w))[0].exception_id, source_ref: w.event }], async () => S);
    expect([...v.values()][0]).toMatchObject({ returned_at: new Date(w.start + 30 * MIN).toISOString(), still_out: false, max_distance_m: expect.any(Number) });
  }));

  it('a dismissed item is never reopened or raised again for the same exit', inTx(async () => {
    const w = await onShift();
    await send(w, [away(w, 10), away(w, 11), away(w, 12)]);
    await db.query(`update exception_item set state = 4206, resolution = 3, resolved_at = now(), resolved_by = staff_ref, resolution_note = 'ok' where kind = 6 and staff_ref = $1`, [w.f.staff]);
    await send(w, [away(w, 13), away(w, 14), home(w, 15), home(w, 16), home(w, 17)]);
    const it = await items(w);
    expect(it).toHaveLength(1); expect(it[0].state).toBe(4206);
  }));

  it('queue read: left at, returned at (or still out) and how far, from the stored points', inTx(async () => {
    const w = await onShift();
    await send(w, [away(w, 10), away(w, 11), away(w, 12)]);
    const id = (await items(w))[0].exception_id;
    const open = (await exitViews(db as never, [{ exception_id: id, source_ref: w.event }], async () => S)).get(id)!;
    expect(open).toMatchObject({ left_at: new Date(w.start + 10 * MIN).toISOString(), returned_at: null, still_out: true });
    expect(open.max_distance_m).toBeGreaterThan(2000);
    await send(w, [home(w, 13), home(w, 14), home(w, 15)]);
    expect((await exitViews(db as never, [{ exception_id: id, source_ref: w.event }], async () => S)).get(id)).toMatchObject({ returned_at: new Date(w.start + 13 * MIN).toISOString(), still_out: false });
  }));

  it('once: a changed tolerance that moves the start of an exit does not raise it again, and an open item that no exit matches any more is cleared', inTx(async () => {
    const w = await onShift();
    const edge = (min: number) => ({ ...pt(w, min), lat_e6: LAT + 3150 });   // about 350 m from the post: outside at tolerance 0, inside the fence at tolerance 50
    await send(w, [edge(10), edge(11), edge(12)]);
    expect(await items(w)).toHaveLength(1);
    await send(w, [edge(13), edge(14), away(w, 15), away(w, 16), away(w, 17)], { settings: { ...S, geo_tolerance_m: 50 } });   // now the exit starts at minute 15, after the item's own start
    expect(await items(w)).toHaveLength(1);
    expect((await db.query(`select count(*)::int as n from event_log where kind = 'exception.created' and staff_ref = $1`, [w.f.staff])).rows[0].n).toBe(1);
    await send(w, [home(w, 18)], { settings: { ...S, out_points: 50 } });   // N so large that nothing is an exit: the open item is cleared
    expect((await items(w))[0].state).toBe(4205);
  }));

  it('the item carries the exit\'s own times: raised at the first outside point, closed at the return, even when the batch comes much later', inTx(async () => {
    const w = await onShift();
    await send(w, [away(w, 10), away(w, 11), away(w, 12), home(w, 13), home(w, 14), home(w, 15)]);
    const r = (await db.query(`select raised_at, resolved_at from exception_item where kind = 6 and staff_ref = $1`, [w.f.staff])).rows[0];
    expect(new Date(r.raised_at).toISOString()).toBe(new Date(w.start + 10 * MIN).toISOString());
    expect(new Date(r.resolved_at).toISOString()).toBe(new Date(w.start + 13 * MIN).toISOString());
  }));

  it('a held check-in (nobody has approved it yet): the exit is raised, flagged live, and closed on return, end to end through ingest', inTx(async () => {
    const w = await onShift(30, 2003);
    await send(w, [away(w, 24), away(w, 25), away(w, 26)]);
    const ev = (await db.query(`select payload from event_log where kind = 'exception.created' and staff_ref = $1`, [w.f.staff])).rows;
    expect(ev).toEqual([{ payload: { from: null, to: 4201, kind: 6, live: true } }]);
    expect((await items(w))[0].state).toBe(4201);
    await send(w, [home(w, 27), home(w, 28), home(w, 29)]);
    expect((await items(w))[0].state).toBe(4205);
  }));
});

// One rule (review E7 2026-11-13): the stored inside_fence, the exit episodes and the movement minutes judge a fix the same way.
const M = 1e6 / 111_195;   // 1 metre of latitude, in e6 degrees
describe('one rule for inside or outside: ingest, exitEpisodes and the movement summary agree', () => {
  // post radius 300 m, tolerance 0. [name, metres from the post, accuracy, mock, kind]
  const LIST: Array<[string, number, number | null, boolean, 'in' | 'out' | 'weak']> = [
    ['good fix at the post', 100, 10, false, 'in'], ['certainly outside', 900, 10, false, 'out'], ['no stated accuracy', 900, null, false, 'weak'], ['mock fix', 900, 10, true, 'weak'],
    ['edge: just beyond the fence, error covers it', 310, 20, false, 'weak'], ['poor fix near the post', 100, 200, false, 'weak'], ['good fix near the edge', 295, 5, false, 'in']];
  it('the pure rule on the fixed list; exitEpisodes sees an exit in a lone fix exactly when the rule says out', () => {
    for (const [name, m, acc, mock, kind] of LIST) {
      expect(classifyFix({ dist_m: m, accuracy_m: acc, mock }, 300, 0), name).toBe(kind);
      expect(exitEpisodes([{ at: T0, dist_m: m, accuracy_m: acc, mock }], R({ n: 1 })).length, name).toBe(kind === 'out' ? 1 : 0);
    }
    expect(LIST.map(([, m, a, k]) => insideOf(classifyFix({ dist_m: m, accuracy_m: a, mock: k }, 300, 0)))).toEqual([true, false, null, null, null, null, true]);
  });
  it('stored inside_fence and the movement minutes follow it; a weak fix is unjudged, never outside', inTx(async () => {
    const w = await onShift();
    const fix = (min: number, m: number, acc: number | null, mock: boolean) => ({ recorded_at: new Date(w.start + min * MIN).toISOString(), lat_e6: LAT + Math.round(m * M), lng_e6: LNG, accuracy_m: acc, mock_location: mock, source: 1 });
    await send(w, LIST.map(([, m, acc, mock], i) => fix(i + 1, m, acc, mock)));
    await w.punch(2, 8);   // check-out
    const date = new Date(w.start).toISOString().slice(0, 10);
    const stored = (await trailForDay(db as never, w.f.staff, date)).map((q) => q.inside_fence);
    expect(stored).toEqual(LIST.map(([, , , , k]) => k === 'in' ? true : k === 'out' ? false : null));
    const r = await movementForDay(db as never, { staff_ref: w.f.staff, work_date: date, now: new Date().toISOString(), retention_days: 30, stale_after_min: 10, out_points: 3, geo_tolerance_m: 0, visible: () => true });
    // minute 0..1 and 1..2 and 7..8 inside, 2..3 outside, the rest (the mock fix is not a position) unjudged
    expect(r).toMatchObject({ minutes_inside: 3, minutes_outside: 1, minutes_unjudged: 4, minutes_no_location: 0 });
    expect(r.exits).toEqual([]); expect(await items(w)).toHaveLength(0);
  }));
  it('the case of the review: far points with no stated accuracy are not outside minutes, and there is no exit', inTx(async () => {
    const w = await onShift();
    await send(w, [1, 2, 3, 4].map((min) => ({ ...away(w, min), accuracy_m: null })));
    await w.punch(2, 5);
    const r = await movementForDay(db as never, { staff_ref: w.f.staff, work_date: new Date(w.start).toISOString().slice(0, 10), now: new Date().toISOString(), retention_days: 30, stale_after_min: 10, out_points: 3, geo_tolerance_m: 0, visible: () => true });
    expect(r).toMatchObject({ minutes_outside: 0, minutes_unjudged: 5 }); expect(r.exits).toEqual([]);   // 0..1 before the first fix, then four fixes up to the check-out
  }));
  it('an older stored row keeps its old value in the trail read, while the summary judges it by the rule now', inTx(async () => {
    const w = await onShift();
    await send(w, [{ ...away(w, 1), accuracy_m: null }, away(w, 2, { acc: 5 })]);
    await db.query(`update location_point set inside_fence = false where staff_ref = $1 and accuracy_m is null`, [w.f.staff]);   // as an earlier version of the rule stored it
    await w.punch(2, 3);
    const date = new Date(w.start).toISOString().slice(0, 10);
    expect((await trailForDay(db as never, w.f.staff, date)).map((q) => q.inside_fence)).toEqual([false, false]);
    const r = await movementForDay(db as never, { staff_ref: w.f.staff, work_date: date, now: new Date().toISOString(), retention_days: 30, stale_after_min: 10, out_points: 3, geo_tolerance_m: 0, visible: () => true });
    expect(r).toMatchObject({ minutes_unjudged: 2, minutes_outside: 1 });   // 0..1 and 1..2 on the unjudged fix, 2..3 on the outside one
  }));
});

describe('an exit item is raised through the day ledger (review E5 2026-11-13)', () => {
  it('raising writes the audit creation row, a due time from exception_due_minutes, and one feed row; closing is the existing auto-clear move', inTx(async () => {
    const w = await onShift();
    await db.query(`insert into setting (setting_id, org_ref, scope_kind, branch_ref, key, value, unit, provenance, effective_from, created_at, created_by, state)
      values ($1, $2, $3, null, 'exception_due_minutes', '45'::jsonb, 'min', $4, '2026-01-01T00:00:00Z', now(), $5, $6)`, [randomUUID(), w.f.org, SETTING_SCOPE.org, SETTING_PROVENANCE.mohan_set, w.f.actor, SETTING_STATE.superseded]);   // test input, not a product value
    await send(w, [away(w, 10), away(w, 11), away(w, 12)]);
    const it = (await items(w))[0];
    const row = (await db.query(`select raised_at, due_by from exception_item where exception_id = $1`, [it.exception_id])).rows[0];
    const due = 45;
    expect(new Date(row.raised_at).toISOString()).toBe(new Date(w.start + 10 * MIN).toISOString());   // the exit's own start, not the batch time
    expect(new Date(row.due_by).getTime()).toBe(new Date(w.start + 10 * MIN).getTime() + due * MIN);
    const audit = async () => (await db.query(`select from_state, to_state from audit_entry where entity_id = $1 order by seq`, [it.exception_id])).rows;
    expect(await audit()).toEqual([{ from_state: null, to_state: 4201 }]);
    expect((await db.query(`select count(*)::int as n from event_log where kind = 'exception.created' and entity_id = $1`, [it.exception_id])).rows[0].n).toBe(1);
    await send(w, [home(w, 13), home(w, 14), home(w, 15)]);
    expect(await audit()).toEqual([{ from_state: null, to_state: 4201 }, { from_state: 4201, to_state: 4205 }]);
    expect((await items(w))[0].state).toBe(4205);
  }));
  it('a replay of the same batch writes no second item, audit row or feed row', inTx(async () => {
    const w = await onShift();
    const pts = [away(w, 10), away(w, 11), away(w, 12)];
    await send(w, pts); await send(w, [...pts, away(w, 13)]);
    const it = await items(w);
    expect(it).toHaveLength(1);
    expect((await db.query(`select count(*)::int as n from audit_entry where entity_id = $1`, [it[0].exception_id])).rows[0].n).toBe(1);
  }));
});
