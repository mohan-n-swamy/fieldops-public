// Runs the day-ledger SQL against the C01 schema (the C01 migrations, with rule 9 item 5 applied: work_interval writable by fo_dayledger).
// Every module call runs as DB role fo_dayledger, so a missing grant fails here. Rows below are test input only.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import { connect, errCode, fixtures, type Fx } from './helpers';
import { DATE, punch, seedDay, testDeps } from './dayledger-helpers';
import { correct, correctionReasons, dayMarksFor, decideCorrection, raise, recomputeDay, requestCorrection, syncConflicts, transitionException } from '../src/modules/dayledger/service';
import { branchPeriod, getCorrection, getDayClose, openInterval, previewDayClose, raiseLateLogins, LATE_LOGIN_JOB } from '../src/modules/dayledger';
import { isDayClosed, moveException } from '../src/modules/dayledger';
import * as S from '../src/shared/state-codes';

let db: Client; let f: Fx;
const who = () => ({ actor_id: f.actor, actor_role: 'supervisor' as const, via: 'test' });

beforeEach(async () => { db = await connect(); await db.query('begin'); f = await fixtures(db); await seedDay(db, f); });
afterEach(async () => { await db.query('rollback'); await db.end(); });
const asLedger = () => db.query('set local role fo_dayledger');
const owner = () => db.query('reset role');

describe('dayledger against the C01 schema, as fo_dayledger', () => {
  it('pairs in, break, out into one closed work_interval and writes a P day_mark with the setting rows bound', async () => {
    for (const [dir, at] of [[1, '09:00'], [3, '12:00'], [4, '12:30'], [2, '17:00']] as const) await punch(db, f, dir, `${DATE}T${at}:00Z`);
    await asLedger();
    const r = await recomputeDay(db, testDeps(f), { staff_ref: f.staff, branch_ref: f.branch, date: DATE, who: who(), reason: { code: S.AUDIT_REASON.system_rule } });
    expect('wd' in r && r.wd.worked_minutes).toBe(450);
    const wi = (await db.query(`select state, worked_minutes, branch_ref, post_ref, schedule_ref, work_date::text d from work_interval where staff_ref = $1`, [f.staff])).rows;
    expect(wi).toEqual([{ state: S.WORK_INTERVAL_STATE.closed, worked_minutes: 450, branch_ref: f.branch, post_ref: f.post, schedule_ref: f.schedule, d: DATE }]);
    const dm = (await db.query(`select mark, state, worked_minutes, settings_bound from day_mark where staff_ref = $1`, [f.staff])).rows;
    expect(dm).toHaveLength(1);
    expect(dm[0]).toMatchObject({ mark: S.DAY_MARK.P, state: S.DAY_MARK_STATE.computed, worked_minutes: 450 });
    const ids = (await db.query(`select key, setting_id from setting where org_ref = $1`, [f.org])).rows;
    expect(dm[0].settings_bound).toEqual(Object.fromEntries(ids.map((x: any) => [x.key, x.setting_id])));
    expect((await db.query(`select settings_bound from work_interval`)).rows[0].settings_bound).toEqual(dm[0].settings_bound); // rule 11 item 2
    // run again: nothing changes, nothing is added
    await recomputeDay(db, testDeps(f), { staff_ref: f.staff, branch_ref: f.branch, date: DATE, who: who(), reason: { code: S.AUDIT_REASON.system_rule } });
    expect((await db.query(`select count(*)::int n from work_interval`)).rows[0].n).toBe(1);
    expect((await db.query(`select count(*)::int n from day_mark`)).rows[0].n).toBe(1);
  });

  it('a planned day with no punch is A; an in-punch later supersedes it with P needing correction', async () => {
    await asLedger();
    const r = { staff_ref: f.staff, branch_ref: f.branch, date: DATE, who: who(), reason: { code: S.AUDIT_REASON.system_rule } };
    await recomputeDay(db, testDeps(f), r);
    expect((await db.query(`select mark, state from day_mark`)).rows).toEqual([{ mark: S.DAY_MARK.A, state: S.DAY_MARK_STATE.computed }]);
    await owner(); await punch(db, f, 1, `${DATE}T09:05:00Z`); await asLedger();
    await recomputeDay(db, testDeps(f), r);
    const rows = (await db.query(`select mark, state, needs_correction, supersedes_day_mark_ref is not null sup from day_mark order by created_at, state`)).rows;
    expect(rows).toEqual(expect.arrayContaining([
      { mark: S.DAY_MARK.A, state: S.DAY_MARK_STATE.superseded, needs_correction: false, sup: false },
      { mark: S.DAY_MARK.P, state: S.DAY_MARK_STATE.computed, needs_correction: true, sup: true },
    ]));
    expect((await db.query(`select state, late_minutes from work_interval`)).rows).toEqual([{ state: S.WORK_INTERVAL_STATE.open, late_minutes: 5 }]);
  });

  it('an orphan break_end raises one kind-3 item with the C01 key; a retry adds nothing', async () => {
    const e = await punch(db, f, 4, `${DATE}T12:30:00Z`);
    await asLedger();
    const r = { staff_ref: f.staff, branch_ref: f.branch, date: DATE, who: who(), reason: { code: S.AUDIT_REASON.system_rule } };
    await recomputeDay(db, testDeps(f), r);
    await recomputeDay(db, testDeps(f), r);
    const x = (await db.query(`select kind, severity, state, idempotency_key, branch_ref, post_ref from exception_item`)).rows;
    expect(x).toEqual([{ kind: S.EXCEPTION_KIND.missed_punch, severity: S.EXCEPTION_SEVERITY.warn, state: S.EXCEPTION_ITEM_STATE.raised,
      idempotency_key: `3:${e}:1`, branch_ref: f.branch, post_ref: f.post }]);
    const feed = (await db.query(`select kind, entity_type, branch_ref, post_ref, staff_ref, payload from event_log where entity_type = 42`)).rows;
    expect(feed).toEqual([{ kind: 'exception.created', entity_type: 42, branch_ref: f.branch, post_ref: f.post, staff_ref: f.staff, payload: { from: null, to: 4201 } }]);
    const sys = (await db.query(`select actor_id from system_actor where name = 'dayledger'`)).rows[0].actor_id;
    expect((await db.query(`select actor_id from audit_entry where entity_type = 42`)).rows).toEqual([{ actor_id: sys }]); // C02 systemActor, no typed id
  });

  describe('an undecided check-in holds back kind 3 for an orphan break or out', () => {
    const run = async () => {
      await asLedger();
      await recomputeDay(db, testDeps(f), { staff_ref: f.staff, branch_ref: f.branch, date: DATE, who: who(), reason: { code: S.AUDIT_REASON.system_rule } });
      return (await db.query(`select state from exception_item where kind = $1`, [S.EXCEPTION_KIND.missed_punch])).rows.map((x: any) => x.state);
    };
    const decide = async (id: string, state: number) => { await owner(); await db.query(`update attendance_event set state = $2 where event_id = $1`, [id, state]); };
    const held = () => punch(db, f, 1, `${DATE}T09:00:00Z`, S.ATTENDANCE_EVENT_STATE.pending_approval);

    it('(a) a held check-in and a break start raise no kind 3', async () => {
      await held(); await punch(db, f, 3, `${DATE}T12:00:00Z`);
      expect(await run()).toEqual([]);
    });
    it('(a2) a received check-in and a check-out raise no kind 3', async () => {
      await punch(db, f, 1, `${DATE}T09:00:00Z`, S.ATTENDANCE_EVENT_STATE.received); await punch(db, f, 2, `${DATE}T17:00:00Z`);
      expect(await run()).toEqual([]);
    });
    it('(b) the check-in is then rejected: the next derivation raises kind 3', async () => {
      const id = await held(); await punch(db, f, 3, `${DATE}T12:00:00Z`);
      expect(await run()).toEqual([]);
      await decide(id, S.ATTENDANCE_EVENT_STATE.declined);
      expect(await run()).toEqual([S.EXCEPTION_ITEM_STATE.raised]);
    });
    it('(c) the check-in is accepted: no item, and the interval pairs with the break', async () => {
      const id = await held(); await punch(db, f, 3, `${DATE}T12:00:00Z`); await punch(db, f, 4, `${DATE}T12:30:00Z`); await punch(db, f, 2, `${DATE}T17:00:00Z`);
      expect(await run()).toEqual([]);
      await decide(id, S.ATTENDANCE_EVENT_STATE.accepted);
      expect(await run()).toEqual([]);
      expect((await db.query(`select state, worked_minutes from work_interval`)).rows).toEqual([{ state: S.WORK_INTERVAL_STATE.closed, worked_minutes: 450 }]);
    });
    it('(d) a genuine orphan with no check-in at all still raises kind 3', async () => {
      await punch(db, f, 3, `${DATE}T12:00:00Z`);
      expect(await run()).toEqual([S.EXCEPTION_ITEM_STATE.raised]);
    });
  });

  it('raise is idempotent on its key, and transitions check their inputs and replay', async () => {
    await asLedger();
    const d = testDeps(f);
    const a = { kind: S.EXCEPTION_KIND.failed_check, source_ref: randomUUID(), staff_ref: f.staff, branch_ref: f.branch, post_ref: f.post, schedule_ref: null, idempotency_key: 'k-1' };
    const one = await raise(db, d, a);
    const two = await raise(db, d, a);
    expect(one.created).toBe(true);
    expect(two).toEqual({ exception_id: one.exception_id, created: false });
    expect((await db.query(`select count(*)::int n from audit_entry where entity_id = $1`, [one.exception_id])).rows[0].n).toBe(1);
    const t = { exception_id: one.exception_id, to: S.EXCEPTION_ITEM_STATE.resolved, who: who(), reason: { code: S.AUDIT_REASON.manager_approve, text: 'ok' } };
    expect(await transitionException(db, d, t)).toEqual({ ok: false, code: 'resolution_required' });
    expect(await transitionException(db, d, { ...t, resolution: S.EXCEPTION_RESOLUTION.approved })).toEqual({ ok: false, code: 'note_required' });
    expect(await transitionException(db, d, { ...t, resolution: S.EXCEPTION_RESOLUTION.approved, note: 'checked' })).toEqual({ ok: true, replay: false });
    expect(await transitionException(db, d, { ...t, resolution: S.EXCEPTION_RESOLUTION.approved, note: 'checked' })).toEqual({ ok: true, replay: true });
    expect((await db.query(`select state, resolution, resolution_note from exception_item`)).rows)
      .toEqual([{ state: S.EXCEPTION_ITEM_STATE.resolved, resolution: S.EXCEPTION_RESOLUTION.approved, resolution_note: 'checked' }]);
  });

  it('moveException (rule 11 item 2): guard on from, a note when to = from, audit with request_id, feed row; false when no row matched', async () => {
    await asLedger();
    const d = testDeps(f);
    const { exception_id } = await raise(db, d, { kind: S.EXCEPTION_KIND.late_login, source_ref: randomUUID(), staff_ref: f.staff, branch_ref: f.branch,
      post_ref: f.post, schedule_ref: null, work_date: DATE });
    const req = randomUUID();
    const mv = (from: number, to: number, set: any) => moveException(db, { exception_id, from, to, who: who(), reason_code: S.AUDIT_REASON.other,
      reason_text: 'called the post', request_id: req, set });
    expect(await mv(4201, 4202, { resolution: S.EXCEPTION_RESOLUTION.marked_coming, resolution_note: 'called the post', due_by: `${DATE}T10:00:00.000Z` })).toBe(true);
    expect(await mv(4202, 4202, { resolution_note: 'still coming', due_by: `${DATE}T10:15:00.000Z` })).toBe(true);   // note
    expect(await mv(4201, 4204, { resolution_note: 'late' })).toBe(false);                                            // lost race: nothing written
    await expect(mv(4202, 4201, { resolution_note: 'x' })).rejects.toMatchObject({ code: 'illegal_move' });
    await expect(moveException(db, { exception_id, from: 4202, to: 4204, who: who(), reason_code: 14, reason_text: 'x', request_id: null,
      set: { resolution_note: 'x', state: 4201 } as any })).rejects.toThrow(/may not be set/);
    expect((await db.query(`select state, due_by = $2::timestamptz as due from exception_item where exception_id = $1`, [exception_id, `${DATE}T10:15:00.000Z`])).rows[0]).toEqual({ state: 4202, due: true });
    const a = (await db.query(`select from_state, to_state, request_id from audit_entry where entity_id = $1 order by seq`, [exception_id])).rows;
    expect(a).toEqual([{ from_state: null, to_state: 4201, request_id: null }, { from_state: 4201, to_state: 4202, request_id: req }, { from_state: 4202, to_state: 4202, request_id: req }]);
    expect((await db.query(`select kind, branch_ref, post_ref from event_log where entity_id = $1 order by event_seq`, [exception_id])).rows.map((x: any) => x.kind))
      .toEqual(['exception.created', 'exception.moved', 'exception.moved']);
  });

  it('isDayClosed (rule 11 item 2) is per branch and reads the local date of `at`', async () => {
    await asLedger();
    expect(await isDayClosed(db, { branch_ref: f.branch, at: `${DATE}T12:00:00Z` })).toBe(false);
    await owner();
    await db.query(`insert into day_close (day_close_id, branch_ref, work_date, version, closed_at, closed_by, counts_at_close, open_exception_count,
      derivation_version, created_at, created_by, state) values ($1, $2, $3, 1, now(), $4, '{}', 0, 1, now(), $4, $5)`,
      [randomUUID(), f.branch, DATE, f.actor, S.DAY_CLOSE_STATE.closed]);
    await asLedger();
    expect(await isDayClosed(db, { branch_ref: f.branch, at: `${DATE}T12:00:00Z` })).toBe(true);
    expect(await isDayClosed(db, { branch_ref: f.branch, at: `2026-11-12T12:00:00Z` })).toBe(false);
  });

  it('fo_dayledger cannot write attendance_event (corrections go through C06)', async () => {
    await asLedger();
    expect(await errCode(db, `insert into attendance_event (event_id) values ($1)`, [randomUUID()])).toBe('42501');
  });
});

describe('pass 4 needs against the C01 schema (K11, K15, K16)', () => {
  const sys = { code: S.AUDIT_REASON.system_rule };
  it('K16: a second in on the same shift raises kind 4 naming the kept punch and the one set aside', async () => {
    const first = await punch(db, f, 1, `${DATE}T09:00:00Z`);
    const second = await punch(db, f, 1, `${DATE}T09:02:00Z`);
    await asLedger();
    await recomputeDay(db, testDeps(f), { staff_ref: f.staff, branch_ref: f.branch, date: DATE, who: who(), reason: sys });
    expect((await db.query(`select kind, source_ref, kept_event_ref, superseded_event_ref from exception_item`)).rows)
      .toEqual([{ kind: S.EXCEPTION_KIND.sync_conflict, source_ref: second, kept_event_ref: first, superseded_event_ref: second }]);
    // the day-close screen's read: this branch and date list it, the next date does not
    expect(await syncConflicts(db, { branch_ref: f.branch, date: DATE }))
      .toMatchObject([{ staff_ref: f.staff, kept_event_ref: first, superseded_event_ref: second }]);
    expect(await syncConflicts(db, { branch_ref: f.branch, date: '2026-11-12' })).toEqual([]);
    await owner();   // the links are write-once and only kind 4 may carry them (C01 schema request R3)
    expect(await errCode(db, `update exception_item set kept_event_ref = null`)).toBe('42501');
    expect(await errCode(db, `select exception_item_raise($1, 1::smallint, 2::smallint, $2, $3, $4, null, $5, now(), null, $6, $7, $5, null)`,
      [randomUUID(), f.staff, f.branch, f.post, first, randomUUID(), f.actor])).toBe('23514');
  });

  it('K15: a picked reason is stored beside the audit reason; its word fills reason_text; the pick list comes from the setting', async () => {
    await db.query(`insert into setting (setting_id, org_ref, scope_kind, key, value, unit, provenance, effective_from, created_at, created_by, state)
                    values ($1, $2, 1, 'correction_reasons', '[2, 7]', 'json', 1, '2000-01-01T00:00:00Z', now(), $3, 6302)`, [randomUUID(), f.org, f.actor]);
    await asLedger();
    const id = randomUUID();
    const r = await requestCorrection(db, testDeps(f), { correction_id: id, staff_ref: f.staff, kind: S.CORRECTION_KIND.add_missed_out,
      proposed: { effective_at: `${DATE}T17:00:00Z`, post_ref: f.post, schedule_ref: f.schedule }, reason_code: S.AUDIT_REASON.other, reason_text: '',
      request_reason: S.CORRECTION_REASON.forgot_check_out, who: { ...who(), actor_id: f.staff, actor_role: 'field_worker' } });
    expect(r).toMatchObject({ ok: true, replay: false });
    expect((await db.query(`select reason_code, reason_text, request_reason from correction where correction_id = $1`, [id])).rows)
      .toEqual([{ reason_code: S.AUDIT_REASON.other, reason_text: 'Forgot to check out', request_reason: S.CORRECTION_REASON.forgot_check_out }]);
    expect(await correctionReasons(db, { branch_ref: f.branch, at: `${DATE}T12:00:00Z` }))
      .toEqual([{ code: 2, word: 'Forgot to check out' }, { code: 7, word: 'Other' }]);
  });

  describe('E09 add_missed_in over a live check-in is refused check_in_exists', () => {
    const worker = () => ({ ...who(), actor_id: f.staff, actor_role: 'field_worker' as const });
    const ask = (id = randomUUID()) => requestCorrection(db, testDeps(f), { correction_id: id, staff_ref: f.staff, kind: S.CORRECTION_KIND.add_missed_in,
      proposed: { effective_at: `${DATE}T09:05:00Z`, post_ref: f.post, schedule_ref: f.schedule }, reason_code: S.AUDIT_REASON.other, reason_text: 'forgot', who: worker() });
    const apply = () => correct(db, testDeps(f), { staff_ref: f.staff, kind: S.CORRECTION_KIND.add_missed_in, target_event_ref: null,
      proposed_value: { effective_at: `${DATE}T09:05:00Z`, post_ref: f.post, schedule_ref: f.schedule }, branch_ref: f.branch, post_ref: f.post,
      reason_code: S.AUDIT_REASON.other, reason_text: 'forgot', who: who(), request_id: randomUUID() });
    for (const [name, state] of [['held', S.ATTENDANCE_EVENT_STATE.pending_approval], ['received', S.ATTENDANCE_EVENT_STATE.received], ['accepted', S.ATTENDANCE_EVENT_STATE.accepted]] as const) {
      it(`request and apply are refused over a ${name} check-in`, async () => {
        await punch(db, f, 1, `${DATE}T09:00:00Z`, state);
        await asLedger();
        expect(await ask()).toEqual({ ok: false, code: 'check_in_exists' });
        expect(await apply()).toEqual({ ok: false, code: 'check_in_exists' });
        expect((await db.query(`select count(*)::int n from correction`)).rows[0].n).toBe(0);
      });
    }
    it('a declined check-in does not count, and a missed out is not guarded', async () => {
      await punch(db, f, 1, `${DATE}T09:00:00Z`, S.ATTENDANCE_EVENT_STATE.declined);
      await asLedger();
      expect(await ask()).toMatchObject({ ok: true });
      await owner(); await punch(db, f, 1, `${DATE}T09:01:00Z`, S.ATTENDANCE_EVENT_STATE.accepted); await asLedger();
      expect(await requestCorrection(db, testDeps(f), { correction_id: randomUUID(), staff_ref: f.staff, kind: S.CORRECTION_KIND.add_missed_out,
        proposed: { effective_at: `${DATE}T17:00:00Z`, post_ref: f.post, schedule_ref: f.schedule }, reason_code: S.AUDIT_REASON.other, reason_text: 'left', who: worker() })).toMatchObject({ ok: true });
    });
    it('approving a waiting request is refused when a check-in arrived meanwhile', async () => {
      await asLedger();
      const id = randomUUID();
      expect(await ask(id)).toMatchObject({ ok: true });
      await owner(); await punch(db, f, 1, `${DATE}T09:00:00Z`, S.ATTENDANCE_EVENT_STATE.pending_approval); await asLedger();
      expect(await decideCorrection(db, testDeps(f), { correction_id: id, decision: 'approve', reason_text: 'ok', who: who() })).toEqual({ ok: false, code: 'check_in_exists' });
      expect((await db.query(`select state from correction where correction_id = $1`, [id])).rows[0].state).toBe(S.CORRECTION_STATE.requested);
    });
  });

  it('K11: dayMarksFor shows stored P, then UA, HOL, WO, A for a missed planned day, and FD after today, writing nothing', async () => {
    for (const [dir, at] of [[1, '09:00'], [2, '17:00']] as const) await punch(db, f, dir, `${DATE}T${at}:00Z`);
    await db.query(`insert into setting (setting_id, org_ref, scope_kind, key, value, unit, provenance, effective_from, created_at, created_by, state)
                    values ($1, $2, 1, 'weekly_off_days', '[7]', 'json', 1, '2000-01-01T00:00:00Z', now(), $3, 6302)`, [randomUUID(), f.org, f.actor]);
    await db.query(`insert into holiday (holiday_id, org_ref, holiday_date, name, holiday_type, created_at, created_by, state)
                    values ($1, $2, '2026-11-13', 'fx', 'public', now(), $3, 6801)`, [randomUUID(), f.org, f.actor]);
    await asLedger();
    const d = testDeps(f, {}, '2026-11-19T12:00:00Z');   // a Thursday; the fixture schedule runs Monday to Wednesday
    await recomputeDay(db, d, { staff_ref: f.staff, branch_ref: f.branch, date: DATE, who: who(), reason: sys });
    const before = (await db.query(`select count(*)::int n from day_mark`)).rows[0].n;
    const v = await dayMarksFor(db, d, { staff_ref: f.staff, branch_ref: f.branch, from: DATE, to: '2026-11-23' });
    const M = S.DAY_MARK;
    expect(v.map(x => x.mark)).toEqual([M.P, M.UA, M.HOL, M.UA, M.WO, M.A, M.A, M.A, M.UA, M.FD, M.FD, M.FD, M.FD]);
    expect(v.map(x => x.stored)).toEqual([true, ...Array(12).fill(false)]);
    expect((await db.query(`select count(*)::int n from day_mark`)).rows[0].n).toBe(before);
    await expect(dayMarksFor(db, d, { staff_ref: f.staff, branch_ref: f.branch, from: '2026-01-01', to: '2026-12-31' })).rejects.toThrow(RangeError);
  });
});

describe('pass 5: late login job and the reads C09, C15 and C17 bind (request R10 applied)', () => {
  const sys = { code: S.AUDIT_REASON.system_rule };
  // The sweep reads every assignment in the database; other suites commit rows, so these tests judge only this fixture's rows.
  const lateRows = async () => (await db.query(
    `select exception_id, kind, source_ref, work_date::text wd, idempotency_key k, state from exception_item where kind = 2 and staff_ref = $1 order by work_date`, [f.staff])).rows;
  it('late login (kind 2): one item per assignment and work date after late_threshold_min, never raised twice, cleared by a check-in', async () => {
    expect(LATE_LOGIN_JOB).toBe('dayledger.late_login');
    await asLedger();
    const d = testDeps(f);
    const a = (await db.query(`select assignment_id from assignment where staff_ref = $1`, [f.staff])).rows[0].assignment_id;
    // 10:39 on Wednesday: Tuesday's shift (09:00, threshold 100 min) is late, Wednesday's is not yet
    await raiseLateLogins(db, d, { at: `${DATE}T10:39:00Z` });
    expect((await lateRows()).map(r => r.wd)).toEqual(['2026-11-10']);
    const r = await raiseLateLogins(db, d, { at: `${DATE}T10:41:00Z` });
    const rows = await lateRows();
    expect(rows.map(({ exception_id: _x, ...x }) => x)).toEqual([
      { kind: 2, source_ref: a, wd: '2026-11-10', k: `2:${a}:2026-11-10`, state: S.EXCEPTION_ITEM_STATE.raised },
      { kind: 2, source_ref: a, wd: DATE, k: `2:${a}:${DATE}`, state: S.EXCEPTION_ITEM_STATE.raised },
    ]); // two dates of one assignment: two open items
    expect(r.raised).toContain(rows[1].exception_id);
    expect(r.raised).not.toContain(rows[0].exception_id); // raised by the first sweep, not again
    // resolved (mark_absent) and swept again: nothing new
    const tue = rows[0].exception_id;
    expect(await transitionException(db, d, { exception_id: tue, to: S.EXCEPTION_ITEM_STATE.resolved, who: who(), resolution: S.EXCEPTION_RESOLUTION.marked_absent,
      note: 'absent', reason: { code: S.AUDIT_REASON.other, text: 'absent' } })).toEqual({ ok: true, replay: false });
    await raiseLateLogins(db, d, { at: `${DATE}T11:00:00Z` });
    expect((await lateRows()).map(x => [x.wd, x.state])).toEqual([['2026-11-10', S.EXCEPTION_ITEM_STATE.resolved], [DATE, S.EXCEPTION_ITEM_STATE.raised]]);
    // loop 4 (walk 2026-11-12): the person has arrived once a check-in is received, held or accepted; the item clears itself. A held punch is decided on its own failed-check item.
    await owner(); await punch(db, f, 1, `${DATE}T10:50:00Z`, S.ATTENDANCE_EVENT_STATE.pending_approval); await asLedger();
    expect((await raiseLateLogins(db, d, { at: `${DATE}T11:00:00Z` })).cleared).toContain(rows[1].exception_id);
    expect((await lateRows()).map(x => x.state)).toEqual([S.EXCEPTION_ITEM_STATE.resolved, S.EXCEPTION_ITEM_STATE.auto_cleared]);
    // the column is write-once and kind 2 needs it (request R10)
    await owner();
    expect(await errCode(db, `update exception_item set work_date = '2026-11-12' where exception_id = $1`, [tue])).toBe('42501');
    expect(await errCode(db, `select exception_item_raise($1, 2::smallint, 2::smallint, $2, $3, $4, null, $5, now(), null, 'k-x', $6)`,
      [randomUUID(), f.staff, f.branch, f.post, a, f.actor])).toBe('23514');
  });

  it('late login is not raised for a person put on the shift, or given their first field role, only after the late threshold had passed', async () => {
    await owner();
    await db.query(`update assignment set created_at = '2026-11-10T10:50:00Z' where staff_ref = $1`, [f.staff]);   // Tuesday's threshold was 09:00 + 100 min = 10:40
    await asLedger();
    await raiseLateLogins(db, testDeps(f), { at: '2026-11-10T12:00:00Z' });
    expect(await lateRows()).toEqual([]);                                            // not expected on Tuesday: put on the shift after the threshold
    await raiseLateLogins(db, testDeps(f), { at: `${DATE}T11:00:00Z` });
    expect((await lateRows()).map(r => r.wd)).toEqual([DATE]);                       // Wednesday: assigned the day before, expected, late
  });

  it('late login is not raised for a person whose first field role began after the late threshold', async () => {
    const g = await fixtures(db);   // a second org and person: this one is approved at 10:50, after Wednesday's 10:40 threshold
    for (const key of ['early_window_min', 'late_window_min'])
      await db.query(`insert into setting (setting_id, org_ref, scope_kind, key, value, unit, provenance, effective_from, created_at, created_by, state) values ($1, $2, 1, $3, '180', 'min', 1, '2000-01-01T00:00:00Z', now(), $4, 6302)`, [randomUUID(), g.org, key, g.actor]);
    await db.query(`insert into role_assignment (role_assignment_id, staff_ref, role_ref, valid_from, granted_by, reason, request_id, created_at, created_by, state) values ($1, $2, $3, $4, $5, 'fixture', $6, now(), $5, 4402)`,
      [randomUUID(), g.staff, g.role, `${DATE}T10:50:00Z`, g.actor, randomUUID()]);
    await db.query(`insert into assignment (assignment_id, staff_ref, post_ref, schedule_ref, role_ref, valid_from, assigned_by, source, created_at, created_by, state) values ($1, $2, $3, $4, $5, '2026-01-01', $6, 1, '2026-01-01T00:00:00Z', $6, 1802)`,
      [randomUUID(), g.staff, g.post, g.schedule, g.role, g.actor]);
    await asLedger();
    await raiseLateLogins(db, testDeps(g), { at: `${DATE}T11:00:00Z` });
    const n = async (staff: string) => (await db.query(`select count(*)::int n from exception_item where kind = 2 and staff_ref = $1`, [staff])).rows[0].n;
    expect(await n(g.staff)).toBe(0);   // not expected yet
    expect(await n(f.staff)).toBeGreaterThan(0);   // the person approved in January is
  });

  it('late login skips a shift with an accepted check-in in the early window, and a closed day', async () => {
    await punch(db, f, 1, '2026-11-10T08:00:00Z');  // Tuesday, 60 min early: inside the 180 min early window
    await db.query(`insert into day_close (day_close_id, branch_ref, work_date, version, derivation_version, created_at, created_by, state, closed_at, closed_by, counts_at_close, open_exception_count)
                    values ($1, $2, '2026-11-09', 1, 1, now(), $3, 4303, now(), $3, '{}', 0)`, [randomUUID(), f.branch, f.actor]);
    await asLedger();
    await raiseLateLogins(db, testDeps(f), { at: '2026-11-10T12:00:00Z' });
    expect(await lateRows()).toEqual([]); // Monday closed, Tuesday checked in
  });

  it('late login ignores a date the post does not run, and clears an item when the post is set not running afterwards', async () => {
    const TUE = '2026-11-10';
    const notRunning = () => db.query(`insert into plan_change (plan_change_id, post_ref, schedule_ref, work_date, change_kind, reason_text, created_at, created_by, state) values ($1,$2,$3,$4,1,'client closed',now(),$5,7701)`, [randomUUID(), f.post, f.schedule, TUE, f.actor]);
    await owner(); await notRunning(); await asLedger();
    await raiseLateLogins(db, testDeps(f), { at: `${DATE}T10:41:00Z` });
    expect((await lateRows()).map(r => r.wd), 'no item for the date the post does not run').toEqual([DATE]);
    await owner(); await db.query(`update plan_change set state = 7702 where post_ref = $1 and work_date = $2`, [f.post, TUE]); await asLedger();
    await raiseLateLogins(db, testDeps(f), { at: `${DATE}T10:42:00Z` });
    const tue = (await lateRows()).find(r => r.wd === TUE)!;
    expect(tue.state).toBe(S.EXCEPTION_ITEM_STATE.raised);
    await owner(); await notRunning(); await asLedger();
    expect((await raiseLateLogins(db, testDeps(f), { at: `${DATE}T10:43:00Z` })).cleared).toContain(tue.exception_id);
  });

  it('pass 5 reads: getCorrection, getDayClose, previewDayClose, openInterval with a work-date cut', async () => {
    await punch(db, f, 1, `${DATE}T09:00:00Z`);
    await asLedger();
    const d = testDeps(f);
    await recomputeDay(db, d, { staff_ref: f.staff, branch_ref: f.branch, date: DATE, who: who(), reason: sys });
    const iv = (await db.query(`select in_event_ref from work_interval where state = 2101`)).rows[0].in_event_ref;
    expect(await openInterval(db, { staff_ref: f.staff, at: `${DATE}T12:00:00Z` })).toEqual({ in_event_ref: iv, effective_at: `${DATE}T09:00:00.000Z` });
    expect(await openInterval(db, { staff_ref: f.staff, at: '2026-11-12T23:00:00Z' })).toEqual({ in_event_ref: iv, effective_at: `${DATE}T09:00:00.000Z` }); // the day after
    expect(await openInterval(db, { staff_ref: f.staff, at: '2026-11-13T01:00:00Z' })).toBeNull(); // two days on: not today's
    const id = randomUUID();
    await requestCorrection(db, d, { correction_id: id, staff_ref: f.staff, kind: S.CORRECTION_KIND.add_missed_out,
      proposed: { effective_at: `${DATE}T17:00:00Z`, post_ref: f.post, schedule_ref: f.schedule }, reason_code: S.AUDIT_REASON.other, reason_text: 'left',
      who: { ...who(), actor_id: f.staff, actor_role: 'field_worker' } });
    const cr = await getCorrection(db, id);
    expect(cr).toMatchObject({ correction_id: id, staff_ref: f.staff, kind: 2, reason_text: 'left', state: S.CORRECTION_STATE.requested, decided_at: null });
    expect(typeof cr!.requested_at).toBe('string');
    expect(await getCorrection(db, randomUUID())).toBeNull();
    const p = await previewDayClose(db, { branch_ref: f.branch, date: DATE });
    expect(p).toEqual({ counts: { present: 1, absent: 0, leave: 0, ot_flagged: 0 }, open_exceptions: [], day_close: null });
    await owner();
    const dc = randomUUID();
    await db.query(`insert into day_close (day_close_id, branch_ref, work_date, version, derivation_version, created_at, created_by, state)
                    values ($1, $2, $3, 1, 1, now(), $4, 4301)`, [dc, f.branch, DATE, f.actor]);
    await asLedger();
    expect(await getDayClose(db, dc)).toMatchObject({ day_close_id: dc, date: DATE, branch_ref: f.branch, version: 1, state: 4301, closed_at: null });
    expect((await previewDayClose(db, { branch_ref: f.branch, date: DATE })).day_close).toMatchObject({ day_close_id: dc });
  });

  it('branchPeriod (C17 reads it): stored marks at this branch, derived marks elsewhere, closed flags, nothing written', async () => {
    for (const [dir, at] of [[1, '09:00'], [2, '17:00']] as const) await punch(db, f, dir, `${DATE}T${at}:00Z`);
    await db.query(`insert into day_close (day_close_id, branch_ref, work_date, version, derivation_version, created_at, created_by, state, closed_at, closed_by, counts_at_close, open_exception_count)
                    values ($1, $2, '2026-11-09', 1, 1, now(), $3, 4303, now(), $3, '{}', 0)`, [randomUUID(), f.branch, f.actor]);
    await asLedger();
    const d = testDeps(f);
    await recomputeDay(db, d, { staff_ref: f.staff, branch_ref: f.branch, date: DATE, who: who(), reason: sys });
    const n = (await db.query(`select count(*)::int n from day_mark`)).rows[0].n;
    const p = await branchPeriod(db, d, { branch_ref: f.branch, from: '2026-11-08', to: '2026-11-12' });
    expect(p.days).toEqual([{ work_date: '2026-11-08', closed: false }, { work_date: '2026-11-09', closed: true }, { work_date: '2026-11-10', closed: false },
      { work_date: DATE, closed: false }, { work_date: '2026-11-12', closed: false }]);
    const M = S.DAY_MARK;
    expect(p.lines.map(l => [l.work_date, l.mark, l.worked_minutes, l.stored])).toEqual([
      ['2026-11-08', M.UA, 0, false], ['2026-11-09', M.A, 0, false], ['2026-11-10', M.A, 0, false], [DATE, M.P, 480, true], ['2026-11-12', M.FD, 0, false]]);
    expect((await db.query(`select count(*)::int n from day_mark`)).rows[0].n).toBe(n);
    await expect(branchPeriod(db, d, { branch_ref: f.branch, from: '2026-01-01', to: '2026-12-31' })).rejects.toThrow(RangeError);
  });
});
