// C17 against the C01 schema plus requests C07 R10 and C17 R1 to R3, as DB role fo_reporting. C07 (branchPeriod) and C02 (appendAudit)
// run for real. Rows written as the table owner are test input only. The file store is an in-memory test double of C02's BlobStore port.
import { trailSettings } from '../src/wiring/settings';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import { connect, errCode, fixtures, type Fx } from './helpers';
import { DATE, punch, seedDay, testDeps } from './dayledger-helpers';
import { recomputeDay } from '../src/modules/dayledger';
import { exportPayroll, getReportRun, periodExported, type Deps } from '../src/modules/reporting';
import * as S from '../src/shared/state-codes';

let db: Client; let f: Fx;
const files = new Map<string, Buffer>();
const deps = (): Deps => ({ now: () => new Date(`${DATE}T18:00:00Z`), newId: () => randomUUID(), ledger: testDeps(f), trailSettings,
  blobs: { put: async (id, bytes) => { files.set(id, bytes); return `test-store/${id}`; } } });
const who = () => ({ actor_id: f.actor, actor_role: 'ops_head' as const, via: 'REP-05' });
const closeDate = (date: string) => db.query(
  `insert into day_close (day_close_id, branch_ref, work_date, version, derivation_version, created_at, created_by, state, closed_at, closed_by, counts_at_close, open_exception_count)
   values ($1, $2, $3, 1, 1, now(), $4, 4303, now(), $4, '{}', 0)`, [randomUUID(), f.branch, date, f.actor]);

beforeEach(async () => {
  files.clear();
  db = await connect(); await db.query('begin'); f = await fixtures(db); await seedDay(db, f);
  for (const [dir, at] of [[1, '09:00'], [2, '17:00']] as const) await punch(db, f, dir, `${DATE}T${at}:00Z`);
  await db.query('set local role fo_dayledger');
  await recomputeDay(db, testDeps(f), { staff_ref: f.staff, branch_ref: f.branch, date: DATE, who: { ...who(), actor_role: 'supervisor' }, reason: { code: S.AUDIT_REASON.system_rule } });
  await db.query('reset role');
});
afterEach(async () => { await db.query('rollback'); await db.end(); });
const asReporting = () => db.query('set local role fo_reporting');
const base = (o: Record<string, unknown> = {}) => ({ branch_ref: f.branch, from: '2026-11-09', to: DATE, who: who(), ...o });

describe('C17 payroll export against the C01 schema, as fo_reporting', () => {
  it('refuses a period with open days and names them; nothing is written', async () => {
    await closeDate('2026-11-09');
    await asReporting();
    expect(await exportPayroll(db, deps(), base())).toEqual({ ok: false, code: 'open_days', details: { open_dates: ['2026-11-10', DATE] } });
    expect(await exportPayroll(db, deps(), base({ carry_open: { reason_text: ' ' } }))).toEqual({ ok: false, code: 'carry_reason_required' });
    expect(await exportPayroll(db, deps(), base({ branch_ref: randomUUID() }))).toEqual({ ok: false, code: 'branch_not_found' });
    expect((await db.query('select count(*)::int n from report_run')).rows[0].n).toBe(0);
    expect(files.size).toBe(0);
  });

  it('a closed period: one ready run with file id, storage ref, hash and line count; a replay writes nothing; period_exported turns true', async () => {
    for (const d of ['2026-11-09', '2026-11-10', DATE]) await closeDate(d);
    await asReporting();
    const r = await exportPayroll(db, deps(), base());
    if (!r.ok) throw new Error(r.code);
    expect(r.replay).toBe(false);
    expect(r.run).toMatchObject({ report_kind: S.REPORT_KIND.attendance_export, scope_kind: S.REPORT_SCOPE.branch, scope_ref: f.branch,
      period_from: '2026-11-09', period_to: DATE, row_count: 3, state: S.REPORT_RUN_STATE.ready, requested_by: f.actor,
      filters: { format: 'csv', open_dates: [], carry_reason: null, supersede_reason: null }, supersedes_run_ref: null });
    const bytes = files.get(r.run.output_media_ref!)!;
    expect(r.run.output_storage_ref).toBe(`test-store/${r.run.output_media_ref}`);
    expect(bytes.toString('utf8').split('\r\n')).toEqual(['employee_code,staff_ref,work_date,mark,worked_minutes,provisional',
      `${f.org.slice(0, 8)},${f.staff},2026-11-09,A,0,false`, `${f.org.slice(0, 8)},${f.staff},2026-11-10,A,0,false`,
      `${f.org.slice(0, 8)},${f.staff},${DATE},P,480,false`, '']);
    const { createHash } = await import('node:crypto');
    expect(r.run.file_sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
    expect((await db.query(`select to_state, reason_code from audit_entry where entity_id = $1`, [r.run.run_id])).rows)
      .toEqual([{ to_state: S.REPORT_RUN_STATE.ready, reason_code: S.AUDIT_REASON.other }]);
    const again = await exportPayroll(db, deps(), base());
    expect(again).toEqual({ ok: true, replay: true, run: r.run });
    expect(files.size).toBe(1);
    expect(await periodExported(db, { branch_ref: f.branch, date: DATE })).toBe(true);
    expect(await periodExported(db, { branch_ref: f.branch, date: '2026-11-12' })).toBe(false);
    expect(await getReportRun(db, r.run.run_id)).toEqual(r.run);
  });

  it('carry_open exports open days as provisional; a provisional date is not period_exported; supersede replaces the run', async () => {
    await closeDate('2026-11-09'); await closeDate('2026-11-10');
    await asReporting();
    const r = await exportPayroll(db, deps(), base({ to: '2026-11-12', carry_open: { reason_text: 'payroll cut-off today' } }));
    if (!r.ok) throw new Error(r.code);
    expect(r.run.filters).toEqual({ format: 'csv', open_dates: [DATE, '2026-11-12'], carry_reason: 'payroll cut-off today', supersede_reason: null });
    const lines = files.get(r.run.output_media_ref!)!.toString('utf8').trim().split('\r\n').slice(1).map(l => l.split(',').slice(2));
    expect(lines).toEqual([['2026-11-09', 'A', '0', 'false'], ['2026-11-10', 'A', '0', 'false'], [DATE, 'P', '480', 'true'], ['2026-11-12', 'FD', '0', 'true']]);
    expect(await periodExported(db, { branch_ref: f.branch, date: '2026-11-10' })).toBe(true);
    expect(await periodExported(db, { branch_ref: f.branch, date: DATE })).toBe(false);
    expect(await exportPayroll(db, deps(), base({ to: '2026-11-12', supersede: { reason_text: '' } }))).toEqual({ ok: false, code: 'supersede_reason_required' });
    const s = await exportPayroll(db, deps(), base({ to: '2026-11-12', carry_open: { reason_text: 'rerun' }, supersede: { reason_text: 'day 11 fixed' } }));
    if (!s.ok) throw new Error(s.code);
    expect(s.run).toMatchObject({ supersedes_run_ref: r.run.run_id, state: S.REPORT_RUN_STATE.ready });
    expect((await getReportRun(db, r.run.run_id))!.state).toBe(S.REPORT_RUN_STATE.superseded);
    expect(files.size).toBe(2);
  });

  it('request R1 to R3: one live run per kind, scope and period; fo_reporting may change only state; a ready row names its file', async () => {
    for (const d of ['2026-11-09', '2026-11-10', DATE]) await closeDate(d);
    await asReporting();
    const r = await exportPayroll(db, deps(), base());
    if (!r.ok) throw new Error(r.code);
    const dup = `insert into report_run (run_id, report_kind, scope_kind, scope_ref, period_from, period_to, requested_by, requested_at, trigger_kind, created_at, created_by, state)
                 values ($1, 7, 2, $2, '2026-11-09', $3, $4, now(), 1, now(), $4, 3801)`;
    expect(await errCode(db, dup, [randomUUID(), f.branch, DATE, f.actor])).toBe('23505');
    expect(await errCode(db, `update report_run set row_count = 9 where run_id = $1`, [r.run.run_id])).toBe('42501');
    expect(await errCode(db, `insert into report_run (run_id, report_kind, scope_kind, scope_ref, period_from, period_to, requested_by, requested_at, trigger_kind, created_at, created_by, state)
                 values ($1, 7, 2, $2, '2026-10-01', '2026-10-02', $3, now(), 1, now(), $3, 3803)`, [randomUUID(), f.branch, f.actor])).toBe('23514');
    expect(await errCode(db, `insert into day_mark (day_mark_id) values ($1)`, [randomUUID()])).toBe('42501');
    await db.query('reset role'); await db.query('set local role fo_ops');
    expect(await errCode(db, `update report_run set state = 3804 where run_id = $1`, [r.run.run_id])).toBe('42501');
  });
});
