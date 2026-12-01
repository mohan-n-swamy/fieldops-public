import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Client } from 'pg';
import { randomUUID } from 'node:crypto';
import { connect, errCode, fixtures, type Fx } from './helpers';
import { schedulePeriod } from '../src/modules/reporting';
import { PLACES } from '../src/shared/state-codes';

// 0009: constraints, guards and the one weekday resolver, on the real schema (each case in a rolled-back transaction).
let db: Client;
beforeAll(async () => { db = await connect(); });
afterAll(async () => { await db.end(); });
const inTx = async (f: (fx: Fx) => Promise<void>) => { await db.query('begin'); try { await f(await fixtures(db)); } finally { await db.query('rollback'); } };
const demand = (fx: Fx, wk: string | null, id = randomUUID(), state = 1902) => db.query(
  `insert into demand (demand_id, post_ref, schedule_ref, role_ref, required, sanctioned, valid_from, set_by, created_at, created_by, state, weekday_required)
   values ($1,$2,$3,$4,9,null,now() - interval '1 day',$5,now(),$5,$6,${wk ?? 'null'})`, [id, fx.post, fx.schedule, fx.role, fx.actor, state]);

describe('0009 workforce plan columns and the demand_required resolver', () => {
  it('weekday_required is 7 values, none negative; one draft per key; the resolver reads weekday, null array, null day and a not-running date', async () => {
    await inTx(async (fx) => {
      expect(await errCode(db, `insert into demand (demand_id, post_ref, schedule_ref, role_ref, required, valid_from, set_by, created_at, created_by, state, weekday_required) values ($1,$2,$3,$4,1,now(),$5,now(),$5,1902,'{1,2}')`, [randomUUID(), fx.post, fx.schedule, fx.role, fx.actor]), 'six values').toBe('23514');
      expect(await errCode(db, `insert into demand (demand_id, post_ref, schedule_ref, role_ref, required, valid_from, set_by, created_at, created_by, state, weekday_required) values ($1,$2,$3,$4,1,now(),$5,now(),$5,1902,'{1,2,3,4,5,-1,7}')`, [randomUUID(), fx.post, fx.schedule, fx.role, fx.actor]), 'negative').toBe('23514');
      const a = randomUUID();
      await demand(fx, `'{1,2,3,4,5,null,7}'`, a);
      const need = async (date: string) => (await db.query(`select demand_required(d, $2::date) as n from demand d where demand_id = $1`, [a, date])).rows[0].n;
      expect([await need('2026-11-09'), await need('2026-11-13'), await need('2026-11-14'), await need('2026-11-15')]).toEqual([1, 5, 0, 7]);   // Mon, Fri, Sat (null = off), Sun
      expect(await errCode(db, `insert into demand (demand_id, post_ref, schedule_ref, role_ref, required, valid_from, set_by, created_at, created_by, state) values ($1,$2,$3,$4,1,now(),$5,now(),$5,1902)`, [randomUUID(), fx.post, fx.schedule, fx.role, fx.actor]), 'one active').toBe('23505');
      await demand(fx, null, randomUUID(), 1901);
      expect(await errCode(db, `insert into demand (demand_id, post_ref, schedule_ref, role_ref, required, valid_from, set_by, created_at, created_by, state) values ($1,$2,$3,$4,1,now(),$5,now(),$5,1901)`, [randomUUID(), fx.post, fx.schedule, fx.role, fx.actor]), 'one draft').toBe('23505');
      await db.query(`insert into plan_change (plan_change_id, post_ref, schedule_ref, work_date, change_kind, reason_text, created_at, created_by, state) values ($1,$2,$3,'2026-11-13',1,'closed',now(),$4,7701)`, [randomUUID(), fx.post, fx.schedule, fx.actor]);
      expect(await need('2026-11-13')).toBe(0);   // a not-running date needs nobody
      expect(await need('2026-11-20')).toBe(5);
    });
  });
  it('a plan change is append-only except its state; its kind and end time agree', async () => {
    await inTx(async (fx) => {
      const id = randomUUID(), ins = (kind: number, end: string | null, i = randomUUID()) => errCode(db, `insert into plan_change (plan_change_id, post_ref, schedule_ref, work_date, change_kind, end_time, reason_text, created_at, created_by, state) values ($1,$2,$3,'2026-11-13',$4,$5,'r',now(),$6,7701)`, [i, fx.post, fx.schedule, kind, end, fx.actor]);
      expect(await ins(2, null), 'kind 2 needs a time').toBe('23514');
      expect(await ins(1, '14:00'), 'kind 1 has none').toBe('23514');
      expect(await ins(2, '14:00', id)).toBeNull();
      await db.query(`insert into plan_change (plan_change_id, post_ref, schedule_ref, work_date, change_kind, end_time, reason_text, created_at, created_by, state) values ($1,$2,$3,'2026-11-13',2,'14:00','r',now(),$4,7701)`.replace("'2026-11-13',2,'14:00'", "'2026-11-14',2,'15:00'"), [id, fx.post, fx.schedule, fx.actor]);
      expect(await errCode(db, `update plan_change set reason_text = 'x' where plan_change_id = $1`, [id])).toBe('42501');
      expect(await errCode(db, `update plan_change set state = 7702 where plan_change_id = $1`, [id])).toBeNull();
      expect(await errCode(db, `delete from plan_change where plan_change_id = $1`, [id])).toBe('42501');
    });
  });
});

describe('0009 privacy tables: states, history guards, the one-target rule', () => {
  it('data_request: numbered, state decides the closing columns, only state and outcome move; legal_hold lifts once with a reason', async () => {
    await inTx(async (fx) => {
      const r = randomUUID();
      const ins = (id: string, no: number, state: number, closed: boolean) => errCode(db, `insert into data_request (request_id, request_no, staff_ref, kind, categories, received_at, logged_by, outcome_note, closed_at, closed_by, created_at, created_by, state)
        values ($1,$2,$3,2,'{1,2}',now(),$4,${closed ? "'n'" : 'null'},${closed ? 'now()' : 'null'},${closed ? '$4::uuid' : 'null'},now(),$4,$5)`, [id, no, fx.staff, fx.actor, state]);
      expect(await ins(r, 1, 7401, true), 'logged but closed').toBe('23514');
      expect(await ins(randomUUID(), 1, 7403, false), 'done but not closed').toBe('23514');
      expect(await ins(randomUUID(), 1, 7499, false), 'state outside the place').toBe('23514');
      expect(await errCode(db, `insert into data_request (request_id, request_no, staff_ref, kind, categories, received_at, logged_by, created_at, created_by, state) values ($1,1,$2,2,'{6}',now(),$3,now(),$3,7401)`, [randomUUID(), fx.staff, fx.actor]), 'category 6').toBe('23514');
      await db.query(`insert into data_request (request_id, request_no, staff_ref, kind, categories, received_at, logged_by, created_at, created_by, state) values ($1,1,$2,2,'{1,2}',now(),$3,now(),$3,7401)`, [r, fx.staff, fx.actor]);
      expect(await ins(randomUUID(), 1, 7401, false), 'request_no is unique').toBe('23505');
      expect(await errCode(db, `update data_request set kind = 3 where request_id = $1`, [r])).toBe('42501');
      expect(await errCode(db, `update data_request set state = 7403, outcome_note = 'ok', closed_at = now(), closed_by = $2 where request_id = $1`, [r, fx.actor])).toBeNull();
      const h = randomUUID();
      await db.query(`insert into legal_hold (hold_id, category, staff_ref, reason_text, placed_by, placed_at, created_at, created_by, state) values ($1,2,$2,'dispute',$3,now(),now(),$3,7501)`, [h, fx.staff, fx.actor]);
      expect(await errCode(db, `update legal_hold set state = 7502 where hold_id = $1`, [h]), 'lift needs who, when, why').toBe('23514');
      expect(await errCode(db, `update legal_hold set category = 3 where hold_id = $1`, [h])).toBe('42501');
      expect(await errCode(db, `update legal_hold set state = 7502, lifted_by = $2, lifted_at = now(), lift_reason = 'over' where hold_id = $1`, [h, fx.actor])).toBeNull();
      expect(await errCode(db, `delete from legal_hold where hold_id = $1`, [h])).toBe('42501');
    });
  });
  it('retention_action names a run or a request, never both and never neither', async () => {
    await inTx(async (fx) => {
      const run = randomUUID();
      await db.query(`insert into retention_run (run_id, mode, started_at, run_by, created_at, created_by, state) values ($1,1,now(),$2,now(),$2,7601)`, [run, fx.actor]);
      expect(await errCode(db, `update retention_run set mode = 2 where run_id = $1`, [run]), 'a run keeps its mode').toBe('42501');
      expect(await errCode(db, `delete from retention_run where run_id = $1`, [run]), 'a run is never deleted').toBe('42501');
      const ins = (r: string | null, q: string | null) => errCode(db, `insert into retention_action (retention_action_id, run_ref, data_request_ref, category, due_count, held_count, purged_count, run_by, created_at, created_by, state) values ($1,$2,$3,2,0,0,0,$4,now(),$4,5701)`, [randomUUID(), r, q, fx.actor]);
      expect(await ins(null, null)).toBe('23514');
      expect(await ins(run, null)).toBeNull();
      const id = randomUUID();
      await db.query(`insert into retention_action (retention_action_id, run_ref, category, due_count, held_count, purged_count, run_by, created_at, created_by, state) values ($1,$2,2,3,0,0,$3,now(),$3,5701)`, [id, run, fx.actor]);
      expect(await errCode(db, `update retention_action set due_count = 0 where retention_action_id = $1`, [id])).toBe('42501');
      expect(await errCode(db, `update retention_action set state = 5703, purged_count = 3, run_at = now() where retention_action_id = $1`, [id])).toBeNull();
    });
  });
});

describe('0009 report centre columns', () => {
  it('report_kind runs to 20; marked_sent_by and _at come together; a schedule has a weekday exactly when weekly; payroll has no schedule', async () => {
    await inTx(async (fx) => {
      const run = (kind: number, by: string | null, at: string | null) => errCode(db, `insert into report_run (run_id, report_kind, scope_kind, scope_ref, period_from, period_to, requested_by, requested_at, trigger_kind, created_at, created_by, state, marked_sent_by, marked_sent_at)
        values ($1,$2,2,$3,'2026-11-01','2026-11-01',$4,now(),1,now(),$4,3801,$5,$6)`, [randomUUID(), kind, fx.branch, fx.actor, by, at]);
      expect(await run(13, null, null)).toBeNull();
      expect(await run(21, null, null)).toBe('23514');
      expect(await run(3, fx.actor, null), 'who without when').toBe('23514');
      const sch = (kind: number, rhythm: number, weekday: number | null) => errCode(db, `insert into report_schedule (report_schedule_id, report_kind, scope_kind, scope_ref, rhythm, weekday, at_time, next_run_at, owner_staff_ref, created_at, created_by, state) values ($1,$2,2,$3,$4,$5,'07:00',now(),$6,now(),$6,5401)`, [randomUUID(), kind, fx.branch, rhythm, weekday, fx.actor]);
      const live = randomUUID();
      await db.query(`insert into report_schedule (report_schedule_id, report_kind, scope_kind, scope_ref, rhythm, at_time, next_run_at, owner_staff_ref, created_at, created_by, state) values ($1,3,2,$2,1,'07:00',now(),$3,now(),$3,5401)`, [live, fx.branch, fx.actor]);
      expect(await errCode(db, `update report_schedule set at_time = '08:00' where report_schedule_id = $1`, [live]), 'an edit is a new row').toBe('42501');
      expect(await errCode(db, `delete from report_schedule where report_schedule_id = $1`, [live]), 'a schedule is never deleted').toBe('42501');
      expect(await errCode(db, `update report_schedule set next_run_at = now() + interval '1 day' where report_schedule_id = $1`, [live]), 'the job may move next_run_at').toBeNull();
      expect(await sch(3, 1, null)).toBeNull();
      expect(await sch(3, 2, null)).toBe('23514');
      expect(await sch(3, 1, 3)).toBe('23514');
      expect(await sch(7, 1, null), 'the payroll export is not scheduled').toBe('23514');
      expect(await errCode(db, `insert into api_idempotency (idem_key, actor_ref, route_id, request_hash, response_status, response_body, created_at) values ($1,$2,'E116',decode(repeat('00', 32), 'hex'),200,'{}',now())`, [randomUUID(), fx.staff]), 'three-digit route id').toBeNull();
    });
  });
  it('branch position is both or neither', async () => {
    await inTx(async (fx) => {
      expect(await errCode(db, `update branch set lat_e6 = 1 where branch_id = $1`, [fx.branch])).toBe('23514');
      expect(await errCode(db, `update branch set lat_e6 = 1, lng_e6 = 2, client_label = 'c', default_schedule_ref = $2 where branch_id = $1`, [fx.branch, fx.schedule])).toBeNull();
    });
  });
});

describe('0009 setting guard: a close that has not taken effect can be undone; one that has cannot', () => {
  it('reopens a future close, closes a not-yet-started row at its own start, refuses the past and any other change', async () => {
    await inTx(async (fx) => {
      const mk = (id: string, from: string, to: string | null, key = 'guard_probe') => db.query(`insert into setting (setting_id, org_ref, scope_kind, key, value, unit, provenance, effective_from, effective_to, created_at, created_by, state) values ($1,$2,1,'${key}','1','min',2,${from},${to},now(),$3,6302)`, [id, fx.org, fx.actor]);
      const a = randomUUID(), b = randomUUID(), c = randomUUID();
      await mk(c, `now() - interval '3 day'`, `now() - interval '2 day'`);
      await mk(a, `now() - interval '1 day'`, `now() + interval '1 day'`);
      expect(await errCode(db, `update setting set effective_to = now() + interval '2 day' where setting_id = $1`, [a]), 'shifting a future close').toBe('42501');
      expect(await errCode(db, `update setting set effective_to = null where setting_id = $1`, [a]), 'undo a future close').toBeNull();
      await mk(b, `now() + interval '1 day'`, null);   // a proposal: starts tomorrow
      expect(await errCode(db, `update setting set effective_to = effective_from where setting_id = $1`, [b]), 'close at its own start').toBeNull();
      expect(await errCode(db, `update setting set effective_to = null where setting_id = $1`, [c]), 'a close that took effect').toBe('42501');
      expect(await errCode(db, `update setting set effective_to = now() - interval '4 day' where setting_id = $1`, [c])).toBe('42501');
      // a rejected proposal (empty range, still ahead) does not block a new row that starts before it; a live later row still does
      const r = randomUUID();
      await mk(r, `now() + interval '5 day'`, `now() + interval '5 day'`, 'guard_probe2');   // a rejected proposal
      expect(await errCode(db, `insert into setting (setting_id, org_ref, scope_kind, key, value, unit, provenance, effective_from, created_at, created_by, state) values ($1,$2,1,'guard_probe2','2','min',2,now(),now(),$3,6302)`, [randomUUID(), fx.org, fx.actor]), 'empty later row').toBeNull();
      await mk(randomUUID(), `now() + interval '6 day'`, null, 'guard_probe2');   // a live later row still blocks
      expect(await errCode(db, `insert into setting (setting_id, org_ref, scope_kind, key, value, unit, provenance, effective_from, effective_to, created_at, created_by, state) values ($1,$2,1,'guard_probe2','2','min',2,now() - interval '1 day',now() - interval '1 hour',now(),$3,6303)`, [randomUUID(), fx.org, fx.actor]), 'live later row').toBe('42501');
      expect(await errCode(db, `update setting set effective_to = effective_from - interval '1 second' where setting_id = $1`, [b]), 'before its start').toBe('23514');
    });
  });
});

describe('places and report periods', () => {
  it('the four new places are unique and 54 and 57 keep their codes', () => {
    expect([74, 75, 76, 77].map((p) => (PLACES as any)[p].name)).toEqual(['data-request', 'legal-hold', 'retention-run', 'plan-change']);
    expect(PLACES[54].states).toMatchObject({ active: 5401, paused: 5402, ended: 5403 });
    expect(PLACES[57].states).toMatchObject({ scheduled: 5701, held: 5702, executed: 5703, failed: 5704 });
  });
  it('a scheduled run covers yesterday, the seven days before today, or the month before', () => {
    expect(schedulePeriod(1, '2026-11-11')).toEqual({ from: '2026-11-10', to: '2026-11-10' });
    expect(schedulePeriod(2, '2026-11-11')).toEqual({ from: '2026-11-04', to: '2026-11-10' });
    expect(schedulePeriod(3, '2026-11-01')).toEqual({ from: '2026-10-01', to: '2026-10-31' });
    expect(schedulePeriod(3, '2027-01-01')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(schedulePeriod(1, '2026-03-01')).toEqual({ from: '2026-02-28', to: '2026-02-28' });
  });
});
