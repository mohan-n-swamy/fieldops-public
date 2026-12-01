// Day close (branch scope), reopen and corrections, against the C01 migrations as DB role fo_dayledger.
// C06 is real: addCorrectionEvent and moveEvent switch to fo_attendance inside the same transaction (rule 11 item 1).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import { connect, errCode, fixtures, type Fx } from './helpers';
import { DATE, punch, seedDay, testDeps } from './dayledger-helpers';
import { closeDay, decideCorrection, recomputeDay, requestCorrection, type Deps } from '../src/modules/dayledger/service';
import { correct } from '../src/modules/dayledger';
import * as S from '../src/shared/state-codes';

let db: Client; let f: Fx;
const sup = () => ({ actor_id: f.actor, actor_role: 'ops_head' as const, via: 'test' });
const asLedger = () => db.query('set local role fo_dayledger');

const deps = (): Deps => testDeps(f);
const role = async () => (await db.query('select current_user as r')).rows[0].r;

beforeEach(async () => { db = await connect(); await db.query('begin'); f = await fixtures(db); await seedDay(db, f); });
afterEach(async () => { await db.query('rollback'); await db.end(); });

describe('closeDay, reopenDay and corrections, as fo_dayledger', () => {
  it('closes a branch day: intervals 2105, day_mark 6702, counts; a repeat is a replay; a closed day is not recomputed', async () => {
    await punch(db, f, 1, `${DATE}T09:00:00Z`); await punch(db, f, 2, `${DATE}T17:00:00Z`);
    await asLedger();
    const d = deps();
    const r = await closeDay(db, d, { date: DATE, branch_ref: f.branch, carry: [], who: sup() });
    expect(r).toMatchObject({ ok: true, replay: false, version: 1, counts: { present: 1, absent: 0, leave: 0, ot_flagged: 0 }, open_exception_count: 0 });
    expect((await db.query(`select state from work_interval`)).rows).toEqual([{ state: S.WORK_INTERVAL_STATE.day_closed }]);
    expect((await db.query(`select mark, state from day_mark`)).rows).toEqual([{ mark: S.DAY_MARK.P, state: S.DAY_MARK_STATE.frozen }]);
    expect((await db.query(`select state, branch_ref, work_date::text d from day_close`)).rows).toEqual([{ state: S.DAY_CLOSE_STATE.closed, branch_ref: f.branch, d: DATE }]);
    expect(await closeDay(db, d, { date: DATE, branch_ref: f.branch, carry: [], who: sup() })).toMatchObject({ ok: true, replay: true });
    expect(await recomputeDay(db, d, { staff_ref: f.staff, branch_ref: f.branch, date: DATE, who: sup(), reason: { code: S.AUDIT_REASON.system_rule } }))
      .toEqual({ skipped: 'day_closed' });
  });

  it('a missing out blocks the close until carried; a correction then reopens, supersedes the 2103 row and clears kind 3', async () => {
    await punch(db, f, 1, `${DATE}T09:00:00Z`);
    await asLedger();
    const d = deps();
    const refused = await closeDay(db, d, { date: DATE, branch_ref: f.branch, carry: [], who: sup() });
    expect(refused).toMatchObject({ ok: false, code: 'exceptions_not_carried' });
    const ids = (refused as any).details.exception_refs as string[];
    expect(ids).toHaveLength(1);
    const closed = await closeDay(db, d, { date: DATE, branch_ref: f.branch, carry: ids.map(exception_ref => ({ exception_ref, reason_text: 'staff on leave of absence, will correct' })), who: sup() });
    expect(closed).toMatchObject({ ok: true, open_exception_count: 1 });
    expect((await db.query(`select state from work_interval`)).rows).toEqual([{ state: S.WORK_INTERVAL_STATE.missing_out }]);

    const cid = randomUUID();
    const req = { correction_id: cid, staff_ref: f.staff, kind: S.CORRECTION_KIND.add_missed_out, reason_code: S.AUDIT_REASON.other,
      reason_text: 'forgot to tap out', proposed: { effective_at: `${DATE}T17:00:00Z`, post_ref: f.post, schedule_ref: f.schedule }, who: sup() };
    expect(await requestCorrection(db, d, req)).toMatchObject({ ok: true, replay: false, inside_closed_day: true });
    expect(await requestCorrection(db, d, req)).toMatchObject({ ok: true, replay: true });
    const decided = await decideCorrection(db, d, { correction_id: cid, decision: 'approve', reason_text: 'confirmed with the post supervisor', who: sup() });
    expect(decided).toMatchObject({ ok: true, state: S.CORRECTION_STATE.approved, reopened: true });
    expect(await role()).toBe('fo_dayledger'); // C06 gave the role back
    const ev = (await db.query(`select origin, state, direction, correction_ref from attendance_event where event_id = $1`, [(decided as any).resulting_event_ref])).rows;
    expect(ev).toEqual([{ origin: 2, state: S.ATTENDANCE_EVENT_STATE.accepted, direction: 2, correction_ref: cid }]);
    expect((await db.query(`select resulting_event_ref from correction where correction_id = $1`, [cid])).rows[0].resulting_event_ref).toBe((decided as any).resulting_event_ref);
    expect(await decideCorrection(db, d, { correction_id: cid, decision: 'approve', reason_text: 'again', who: sup() })).toEqual({ ok: false, code: 'not_requested' });

    const wi = (await db.query(`select state, worked_minutes, supersedes_interval_ref is not null sup from work_interval order by created_at, state`)).rows;
    expect(wi).toEqual(expect.arrayContaining([
      { state: S.WORK_INTERVAL_STATE.superseded, worked_minutes: null, sup: false },
      { state: S.WORK_INTERVAL_STATE.closed, worked_minutes: 480, sup: true },
    ]));
    expect((await db.query(`select state from exception_item where kind = $1`, [S.EXCEPTION_KIND.missed_punch])).rows)
      .toEqual([{ state: S.EXCEPTION_ITEM_STATE.auto_cleared }]);
    expect((await db.query(`select version, state from day_close order by version`)).rows)
      .toEqual([{ version: 1, state: S.DAY_CLOSE_STATE.reopened }, { version: 2, state: S.DAY_CLOSE_STATE.open }]);

    const again = await closeDay(db, d, { date: DATE, branch_ref: f.branch, carry: [], who: sup() });
    expect(again).toMatchObject({ ok: true, version: 2, counts: { present: 1 } });
    expect((await db.query(`select version, state from day_close order by version`)).rows)
      .toEqual([{ version: 1, state: S.DAY_CLOSE_STATE.superseded }, { version: 2, state: S.DAY_CLOSE_STATE.closed }]);
    expect((await db.query(`select mark, needs_correction from day_mark where state = $1`, [S.DAY_MARK_STATE.frozen])).rows)
      .toEqual([{ mark: S.DAY_MARK.P, needs_correction: false }]);
  });

  it('refuses self-decision and a reopen the permission port denies', async () => {
    await punch(db, f, 1, `${DATE}T09:00:00Z`);
    await asLedger();
    const d = deps();
    const cid = randomUUID();
    await requestCorrection(db, d, { correction_id: cid, staff_ref: f.staff, kind: S.CORRECTION_KIND.add_missed_out, reason_code: S.AUDIT_REASON.other,
      reason_text: 'forgot', proposed: { effective_at: `${DATE}T17:00:00Z`, post_ref: f.post, schedule_ref: f.schedule }, who: sup() });
    expect(await decideCorrection(db, d, { correction_id: cid, decision: 'approve', reason_text: 'x', who: { ...sup(), actor_id: f.staff } }))
      .toEqual({ ok: false, code: 'self_action' });
    const ids = ((await closeDay(db, d, { date: DATE, branch_ref: f.branch, carry: [], who: sup() })) as any).details.exception_refs as string[];
    await closeDay(db, d, { date: DATE, branch_ref: f.branch, carry: ids.map(exception_ref => ({ exception_ref, reason_text: 'carried' })), who: sup() });
    const no = { ...d, canReopen: async () => false };
    expect(await decideCorrection(db, no, { correction_id: cid, decision: 'approve', reason_text: 'x', who: sup() })).toEqual({ ok: false, code: 'reopen_not_permitted' });
  });
});

describe('correct (rule 11 item 2): E09 with apply, all five kinds, through C06', () => {
  const base = () => ({ staff_ref: f.staff, branch_ref: f.branch, post_ref: f.post, reason_code: S.AUDIT_REASON.correction_applied,
    reason_text: 'checked with the post supervisor', who: sup(), request_id: randomUUID() });
  const ev = async (id: string) => (await db.query(`select origin, state, direction, effective_at, supersedes_event_ref, correction_ref from attendance_event where event_id = $1`, [id])).rows[0];
  const cor = async (id: string) => (await db.query(`select kind, state, target_event_ref, resulting_event_ref, decided_by from correction where correction_id = $1`, [id])).rows[0];

  it('kind 2 add_missed_out: new origin 2 out event, correction 2202 linked, interval closed, kind-3 item cleared', async () => {
    await punch(db, f, 1, `${DATE}T09:00:00Z`);
    await asLedger();
    const d = deps();
    await recomputeDay(db, d, { staff_ref: f.staff, branch_ref: f.branch, date: DATE, who: sup(), reason: { code: S.AUDIT_REASON.system_rule } });
    const b = base();
    const r = await correct(db, { ...b, kind: 2, target_event_ref: null, proposed_value: { effective_at: `${DATE}T17:00:00Z`, post_ref: f.post, schedule_ref: f.schedule } });
    if (!r.ok) throw new Error(JSON.stringify(r));
    expect(await role()).toBe('fo_dayledger');
    expect(await cor(r.correction_id)).toEqual({ kind: 2, state: S.CORRECTION_STATE.approved, target_event_ref: null, resulting_event_ref: r.resulting_event_ref, decided_by: f.actor });
    expect(await ev(r.resulting_event_ref!)).toMatchObject({ origin: 2, state: S.ATTENDANCE_EVENT_STATE.accepted, direction: 2, correction_ref: r.correction_id });
    expect((await db.query(`select state, worked_minutes from work_interval where state = $1`, [S.WORK_INTERVAL_STATE.closed])).rows).toEqual([{ state: S.WORK_INTERVAL_STATE.closed, worked_minutes: 480 }]);
    const audit = (await db.query(`select from_state, to_state, request_id from audit_entry where entity_id = $1 order by seq`, [r.correction_id])).rows;
    expect(audit).toEqual([{ from_state: null, to_state: 2201, request_id: b.request_id }, { from_state: 2201, to_state: 2202, request_id: b.request_id }]);
  });

  it('kind 3 change_time: new event supersedes the target, target 2004 -> 2006', async () => {
    await punch(db, f, 1, `${DATE}T09:00:00Z`); const out = await punch(db, f, 2, `${DATE}T16:00:00Z`);
    await asLedger();
    const r = await correct(db, { ...base(), kind: 3, target_event_ref: out, proposed_value: { effective_at: `${DATE}T17:30:00Z` } });
    if (!r.ok) throw new Error(JSON.stringify(r));
    expect((await ev(out)).state).toBe(S.ATTENDANCE_EVENT_STATE.superseded);
    expect(await ev(r.resulting_event_ref!)).toMatchObject({ origin: 2, state: 2004, direction: 2, supersedes_event_ref: out });
    expect((await db.query(`select worked_minutes from work_interval where state = $1`, [S.WORK_INTERVAL_STATE.closed])).rows).toEqual([{ worked_minutes: 510 }]);
  });

  it('kind 4 approve_failed_check moves 2003 -> 2004; kind 5 void moves 2004 -> 2005; resulting_event_ref is the target', async () => {
    const held = await punch(db, f, 1, `${DATE}T09:00:00Z`, S.ATTENDANCE_EVENT_STATE.pending_approval);
    const other = await punch(db, f, 2, `${DATE}T17:00:00Z`);
    await asLedger();
    const r4 = await correct(db, { ...base(), kind: 4, target_event_ref: held, proposed_value: null });
    expect(r4).toMatchObject({ ok: true, resulting_event_ref: held });
    expect((await ev(held)).state).toBe(S.ATTENDANCE_EVENT_STATE.accepted);
    const r5 = await correct(db, { ...base(), kind: 5, target_event_ref: other, proposed_value: null });
    expect(r5).toMatchObject({ ok: true, resulting_event_ref: other });
    expect((await ev(other)).state).toBe(S.ATTENDANCE_EVENT_STATE.declined);
  });

  it('refuses before any write: bad shape, self action, wrong target state, closed day', async () => {
    const held = await punch(db, f, 1, `${DATE}T09:00:00Z`, S.ATTENDANCE_EVENT_STATE.pending_approval);
    const declined = await punch(db, f, 1, `${DATE}T08:00:00Z`, S.ATTENDANCE_EVENT_STATE.declined);   // 0009: a held punch can be re-timed, a declined one cannot
    await asLedger();
    const before = (await db.query(`select count(*)::int n from audit_entry`)).rows[0].n;
    expect(await correct(db, { ...base(), kind: 3, target_event_ref: null, proposed_value: { effective_at: `${DATE}T10:00:00Z` } })).toEqual({ ok: false, code: 'target_required' });
    expect(await correct(db, { ...base(), kind: 1, target_event_ref: null, proposed_value: { effective_at: `${DATE}T10:00:00+05:30` } })).toEqual({ ok: false, code: 'bad_effective_at' });
    expect(await correct(db, { ...base(), who: { ...sup(), actor_id: f.staff }, kind: 4, target_event_ref: held, proposed_value: null })).toEqual({ ok: false, code: 'self_action' });
    expect(await correct(db, { ...base(), kind: 5 + 1, target_event_ref: held, proposed_value: null })).toEqual({ ok: false, code: 'bad_kind' });
    expect(await correct(db, { ...base(), kind: 3, target_event_ref: declined, proposed_value: { effective_at: `${DATE}T10:00:00Z` } })).toEqual({ ok: false, code: 'target_state' });
    const ids = ((await closeDay(db, deps(), { date: DATE, branch_ref: f.branch, carry: [], who: sup() })) as any).details?.exception_refs ?? [];
    await closeDay(db, deps(), { date: DATE, branch_ref: f.branch, carry: ids.map((exception_ref: string) => ({ exception_ref, reason_text: 'carried' })), who: sup() });
    const mid = (await db.query(`select count(*)::int n from audit_entry`)).rows[0].n;
    expect(await correct(db, { ...base(), kind: 4, target_event_ref: held, proposed_value: null })).toEqual({ ok: false, code: 'closed_day_reopen_required' });
    expect((await db.query(`select count(*)::int n from audit_entry`)).rows[0].n).toBe(mid);
    expect(mid).toBeGreaterThan(before); // only the close wrote
  });

  it('a decided correction is never superseded: MOVES has no arrow and the C01 check refuses 2202 -> 2205', async () => {
    await punch(db, f, 1, `${DATE}T09:00:00Z`);
    await asLedger();
    const r = await correct(db, { ...base(), kind: 2, target_event_ref: null, proposed_value: { effective_at: `${DATE}T17:00:00Z`, post_ref: f.post, schedule_ref: f.schedule } });
    if (!r.ok) throw new Error(JSON.stringify(r));
    expect(await errCode(db, `update correction set state = $2 where correction_id = $1`, [r.correction_id, S.CORRECTION_STATE.superseded])).toBe('23514');
  });
});
