// Loop 2 routes (migration 0009). Same dispatcher, same ROUTE_ROLES, same Idempotency-Key rule as handlers.ts and admin-routes.ts. Mounted BEFORE the admin routes,
// because /staff/placements must win over /staff/:staff_ref. Each handler: role, scope, one module call or one read.
import { addPlanChange, CoverageError, coverageText, confirmAssignment, markNoShow, withdrawPlanChange } from '../modules/coverage';
import { decideProposedSetting } from '../modules/config';
import { withdrawCorrection, dayledgerDeps } from '../modules/dayledger';
import { ALL_PERMISSION_KEYS } from '../modules/identity';
import {
  actOnRequest, liftHold, logRequest, placeHold, runRetention, type By, type Deps as PrivacyDeps,
} from '../modules/privacy';
import {
  createReportSchedule, editReportSchedule, markSent, runReport, setReportScheduleState, type Deps as ReportDeps, type Who as ReportWho,
} from '../modules/reporting';
import type { RosterDeps } from '../modules/coverage';
import { REPORT_KIND } from '../shared/state-codes';
import type { ActRequestResult, AssigneeRow, FileLink, Uuid } from '../shared/wire';
import * as B from './board-reads';
import * as P from './phone-reads';
import * as V from './privacy-reads';
import * as R from './admin-reads';
import { ApiError, type AnyRoute, type ApiRes, type Ctx } from './http';
import type { Ports } from './ports';
import { inScope, isLocalDate, isUuid, reportInScope } from './rules';
import { body, int, notFound, ok, optInt, optStr, optUuid, pathUuid, str, uuid, v } from './admin-routes';

export interface MoreDeps {
  roster: RosterDeps;                                  // the C08 deps (audit, ids, deploy gate)
  reporting: ReportDeps;                               // C17 deps (clock, ids, blob store, ledger)
  privacy: PrivacyDeps;                                // privacy deps (ids, blob store, purge ports)
  signUrl?: (media_ref: Uuid) => Promise<string | null>;
}
const COVERAGE_STATUS: Record<string, number> = { not_found: 404, bad_date: 422, bad_reason: 422, bad_change: 422, change_exists: 409, not_proposed: 409, not_live: 409, no_show_not_possible: 409,
  not_deployable: 409, on_approved_leave: 409 };
const via = async <T>(f: () => Promise<T>): Promise<T> => {
  try { return await f(); } catch (e) { if (e instanceof CoverageError) { const t = coverageText(e); throw new ApiError(COVERAGE_STATUS[e.code] ?? 422, e.code, t.message, t.details); } throw e; }
};
const fail = (r: { code: string; status: number }, details: Record<string, unknown> = {}): never => { throw new ApiError(r.status, r.code, r.code.replace(/_/g, ' '), details); };
const opt = (q: URLSearchParams, k: string): Uuid | null => { const x = q.get(k); if (!x) return null; if (!isUuid(x)) throw v(k, `${k} must be a uuid`); return x; };
const date = (q: URLSearchParams, k: string): string => { const x = q.get(k); if (!isLocalDate(x)) throw v(k, `${k} must be YYYY-MM-DD`); return x; };

export function buildMoreRoutes(ports: Ports, deps: MoreDeps): AnyRoute[] {
  const base = { tx: 'read' as const, idempotent: false, deviceOnly: false, body: 'none' as const };
  const ident = { tx: 'identity' as const, idempotent: true, deviceOnly: false, body: 'json' as const };
  const roster = { tx: 'roster' as const, idempotent: true, deviceOnly: false, body: 'json' as const };
  const rep = { tx: 'reporting' as const, idempotent: true, deviceOnly: false, body: 'json' as const };
  const cfg = { tx: 'config' as const, idempotent: true, deviceOnly: false, body: 'json' as const };
  const now = () => ports.now();
  const by = (c: Ctx, viaName: string): By => ({ actor_id: c.act.actor, actor_role: c.act.actor_role, via: viaName, at: now() });
  const key = (c: Ctx) => c.act.request_id!;
  const orgToday = async (c: Ctx) => (await c.tx.query<{ d: string }>(`select ((${'$1'}::timestamptz at time zone default_time_zone)::date)::text as d from org limit 1`, [now()])).rows[0]?.d ?? now().slice(0, 10);
  const link = (m: Uuid | null) => (m && deps.signUrl ? deps.signUrl(m) : Promise.resolve(null));
  const rwho = (c: Ctx): ReportWho => ({ actor_id: c.act.actor, actor_role: c.act.actor_role as ReportWho['actor_role'], via: 'REP-01' });
  const writer = (c: Ctx) => c.act.actor_role as 'owner' | 'ops_head' | 'supervisor';
  /** The scope a report or schedule asks for: org needs every branch, a branch or a post must be in the caller's scope. */
  const reportScope = async (c: Ctx, b: Record<string, unknown>) => {
    const scope_kind = int(b, 'scope_kind'), scope_ref = optUuid(b, 'scope_ref') ?? null;
    if (![1, 2, 3].includes(scope_kind)) throw v('scope_kind', 'scope_kind must be 1, 2 or 3');
    if (scope_kind === 1) { if (!c.scope.all) throw new ApiError(403, 'forbidden', 'an all-branch report needs every branch in scope'); return { scope_kind, scope_ref: null }; }
    if (!scope_ref) throw v('scope_ref', 'scope_ref is required');
    const branch_ref = scope_kind === 2 ? scope_ref : (await ports.places.postBranch(c.tx, scope_ref))?.branch_ref ?? null;
    if (!branch_ref || (scope_kind === 2 && !(await c.tx.query('select 1 from branch where branch_id = $1', [scope_ref])).rows.length) || !inScope(c.scope, scope_kind === 3 ? { post_ref: scope_ref, branch_ref } : { branch_ref })) throw notFound();
    return { scope_kind, scope_ref };
  };
  const scopeFilter = async (c: Ctx) => {
    const branch_ref = opt(c.query, 'branch_ref'), post_ref = opt(c.query, 'post_ref');
    if (branch_ref && !inScope(c.scope, { branch_ref })) throw notFound();
    if (post_ref) { const p = await ports.places.postBranch(c.tx, post_ref); if (!p || !inScope(c.scope, { post_ref, branch_ref: p.branch_ref })) throw notFound(); }
    return { branch_ref, post_ref };
  };

  return [
    // ================= ADM-19 privacy =================
    { ...base, id: 'E90', method: 'GET', pattern: '/v1/privacy/overview', run: async (c) => ok(await V.privacyOverview(c.tx)) },
    { ...base, id: 'E90', method: 'GET', pattern: '/v1/privacy/retention', run: async (c) => ok({ items: await V.retentionRows(c.tx, now(), await orgToday(c)) }) },
    { ...base, id: 'E90', method: 'GET', pattern: '/v1/privacy/retention/runs', run: async (c) => ok({ items: await V.listRuns(c.tx, Math.max(1, Math.min(50, Math.trunc(Number(c.query.get('limit') ?? 10)) || 10))) }) },
    { ...base, id: 'E90', method: 'GET', pattern: '/v1/privacy/holds', run: async (c) => ok(await V.listHolds(c.tx, c.query)) },
    { ...base, id: 'E91', method: 'GET', pattern: '/v1/privacy/requests', run: async (c) => ok(await V.listRequests(c.tx, c.query)) },
    { ...base, id: 'E91', method: 'GET', pattern: '/v1/privacy/requests/:request_id', run: async (c) => {
        const d = await V.requestDetail(c.tx, pathUuid(c.params.request_id), await orgToday(c), deps.signUrl);
        if (!d) throw notFound();
        return ok(d);
      } },
    { ...ident, id: 'E91', method: 'POST', pattern: '/v1/privacy/requests', run: async (c) => {
        const b = body(c.body);
        if (!Array.isArray(b.categories)) throw v('categories', 'categories must be a list of data category codes');
        const r = await logRequest(c.tx, deps.privacy, by(c, 'ADM-19'), { staff_ref: uuid(b, 'staff_ref'), kind: int(b, 'kind'), categories: b.categories as number[], received_at: optStr(b, 'received_at', 40) ?? null }, key(c));
        return r.ok ? ok({ request_id: r.request_id, request_no: r.request_no }, 201) : fail(r);
      } },
    { ...ident, id: 'E91', method: 'POST', pattern: '/v1/privacy/requests/:request_id/act', run: async (c) => {
        const b = body(c.body);
        if (b.categories !== undefined && !Array.isArray(b.categories)) throw v('categories', 'categories must be a list');
        const r = await actOnRequest(c.tx, deps.privacy, by(c, 'ADM-19'), { request_id: pathUuid(c.params.request_id), ...(b.categories ? { categories: b.categories as number[] } : {}),
          outcome_note: optStr(b, 'outcome_note') ?? null, today: await orgToday(c) }, key(c));
        if (!r.ok) return fail(r);
        const out: ActRequestResult = { state: r.state, done: r.done, held: r.held, kept: r.kept, failed: r.failed, file_url: await link(r.output_media_ref) };
        return ok(out);
      } },
    { ...ident, id: 'E92', method: 'POST', pattern: '/v1/privacy/holds', run: async (c) => {
        const b = body(c.body);
        if (b.hold_until != null && !isLocalDate(b.hold_until)) throw v('hold_until', 'hold_until must be YYYY-MM-DD');
        const r = await placeHold(c.tx, deps.privacy, by(c, 'ADM-19'), { category: int(b, 'category'), staff_ref: optUuid(b, 'staff_ref') ?? null, reason_text: str(b, 'reason_text'), hold_until: (b.hold_until as string | null | undefined) ?? null }, key(c));
        return r.ok ? ok({ hold_id: r.hold_id }, 201) : fail(r);
      } },
    { ...ident, id: 'E92', method: 'POST', pattern: '/v1/privacy/holds/:hold_id/lift', run: async (c) => {
        const r = await liftHold(c.tx, by(c, 'ADM-19'), pathUuid(c.params.hold_id), str(body(c.body), 'reason_text'), key(c));
        return r.ok ? ok({}) : fail(r);
      } },
    { ...ident, id: 'E93', method: 'POST', pattern: '/v1/privacy/retention/runs', run: async (c) => {
        const r = await runRetention(c.tx, deps.privacy, by(c, 'ADM-19'), int(body(c.body), 'mode'), await orgToday(c), key(c));
        return r.ok ? ok(r, 201) : fail(r);
      } },
    { ...cfg, id: 'E94', method: 'POST', pattern: '/v1/setting-changes/:setting_id/decision', run: async (c) => {
        const b = body(c.body);
        if (b.decision !== 'approve' && b.decision !== 'reject') throw v('decision', 'decision must be approve or reject');
        const r = await decideProposedSetting(c.tx, { actor_id: c.act.actor, actor_role: c.act.actor_role, via: 'ADM-13', at: now() }, pathUuid(c.params.setting_id), b.decision, str(b, 'reason_text'), key(c));
        return r.ok ? ok({ decision: r.decision, restored_ref: r.restored_ref }) : fail(r);
      } },

    // ================= ADM-07 workforce plan =================
    { ...base, id: 'E95', method: 'GET', pattern: '/v1/workforce-plan', run: async (c) => {
        const { branch_ref } = await scopeFilter(c);
        return ok(await B.workforcePlan(c.tx, c.scope, branch_ref, await orgToday(c)));
      } },
    { ...base, id: 'E95', method: 'GET', pattern: '/v1/plan-changes', run: async (c) => {
        const { branch_ref } = await scopeFilter(c);
        return ok({ items: await B.planChanges(c.tx, c.scope, branch_ref, c.query.get('from') ? date(c.query, 'from') : await orgToday(c), c.query.get('to') ? date(c.query, 'to') : null, c.query.get('state') === 'all') });
      } },
    { ...roster, id: 'E96', method: 'POST', pattern: '/v1/posts/:post_id/plan-changes', run: async (c) => {
        const b = body(c.body), post_ref = pathUuid(c.params.post_id);
        const p = await ports.places.postBranch(c.tx, post_ref);
        if (!p || !inScope(c.scope, { post_ref, branch_ref: p.branch_ref })) throw notFound();
        if (!isLocalDate(b.work_date)) throw v('work_date', 'work_date must be YYYY-MM-DD');
        const r = await via(() => addPlanChange(c.tx, deps.roster, { post_ref, schedule_ref: uuid(b, 'schedule_ref'), work_date: b.work_date as string, change_kind: int(b, 'change_kind') as 1 | 2,
          end_time: optStr(b, 'end_time', 5) ?? null, reason_text: str(b, 'reason_text'), actor_id: c.act.actor, actor_role: writer(c), request_id: key(c) }));
        return ok(r, 201);
      } },
    { ...roster, id: 'E96', method: 'POST', pattern: '/v1/plan-changes/:plan_change_id/withdraw', run: async (c) => {
        const id = pathUuid(c.params.plan_change_id);
        const row = (await c.tx.query<{ post_ref: Uuid; branch_ref: Uuid }>('select c.post_ref, p.branch_ref from plan_change c join post p on p.post_id = c.post_ref where c.plan_change_id = $1', [id])).rows[0];
        if (!row || !inScope(c.scope, { post_ref: row.post_ref, branch_ref: row.branch_ref })) throw notFound();
        await via(() => withdrawPlanChange(c.tx, deps.roster, { plan_change_id: id, reason_text: str(body(c.body), 'reason_text'), actor_id: c.act.actor, actor_role: writer(c), request_id: key(c) }));
        return ok({});
      } },

    // ================= assignment lifecycle =================
    { ...roster, id: 'E99', method: 'POST', pattern: '/v1/assignments/:assignment_id/confirm', run: async (c) => {
        const row = isUuid(c.params.assignment_id) ? await ports.roster.get(c.tx, c.params.assignment_id) : null;
        if (!row || !inScope(c.scope, { post_ref: row.post_ref, branch_ref: row.branch_ref })) throw notFound();
        if (row.staff_ref === c.act.actor) throw new ApiError(403, 'self_action', 'you may not roster yourself');
        return ok(await via(() => confirmAssignment(c.tx, deps.roster, { assignment_ref: row.assignment_ref, actor_id: c.act.actor, actor_role: writer(c), request_id: key(c) })));
      } },
    { ...roster, id: 'E100', method: 'POST', pattern: '/v1/assignments/:assignment_id/no-show', run: async (c) => {
        const row = isUuid(c.params.assignment_id) ? await ports.roster.get(c.tx, c.params.assignment_id) : null;
        if (!row || !inScope(c.scope, { post_ref: row.post_ref, branch_ref: row.branch_ref })) throw notFound();
        if (row.staff_ref === c.act.actor) throw new ApiError(403, 'self_action', 'you may not mark yourself');
        const b = body(c.body);
        if (!isLocalDate(b.work_date)) throw v('work_date', 'work_date must be YYYY-MM-DD');
        return ok(await via(() => markNoShow(c.tx, deps.roster, { assignment_ref: row.assignment_ref, work_date: b.work_date as string, reason_text: str(b, 'reason_text'), actor_id: c.act.actor, actor_role: writer(c), as_of: now(), request_id: key(c) })), 201);
      } },

    // ================= REP-01 =================
    { ...base, id: 'E98', method: 'GET', pattern: '/v1/report-kinds', run: async (c) => ok({ items: await B.reportKinds(c.tx, c.scope) }) },
    { ...rep, id: 'E98', method: 'POST', pattern: '/v1/report-runs', run: async (c) => {
        const b = body(c.body);
        if (!isLocalDate(b.period_from)) throw v('period_from', 'period_from must be YYYY-MM-DD');
        if (!isLocalDate(b.period_to)) throw v('period_to', 'period_to must be YYYY-MM-DD');
        const kind = int(b, 'report_kind');
        if (kind === REPORT_KIND.attendance_export) throw new ApiError(422, 'use_payroll_export', 'the payroll export is POST /v1/exports/attendance');
        const s = await reportScope(c, b);
        const r = await runReport(c.tx, deps.reporting, { kind, ...s, from: b.period_from as string, to: b.period_to as string, rerun: b.rerun === true, who: rwho(c), request_id: key(c) });
        if (!r.ok) throw new ApiError(r.status, r.code, r.code.replace(/_/g, ' '));
        return ok({ ...r.run, file_url: r.run.output_media_ref ? await link(r.run.output_media_ref) : null }, r.replay ? 200 : 201);
      } },
    { ...rep, id: 'E115', method: 'POST', pattern: '/v1/report-runs/:run_id/sent', run: async (c) => {
        const id = pathUuid(c.params.run_id);
        const run = (await c.tx.query<{ scope_kind: number; scope_ref: Uuid | null }>('select scope_kind, scope_ref from report_run where run_id = $1', [id])).rows[0];
        if (!run || !reportInScope(c.scope, run)) throw notFound();
        const r = await markSent(c.tx, deps.reporting, rwho(c), id, optStr(body(c.body), 'destination_note', 500) ?? null, key(c));
        if (!r.ok) throw new ApiError(r.status, r.code, r.code.replace(/_/g, ' '));
        return ok({ ...r.run, file_url: r.run.output_media_ref ? await link(r.run.output_media_ref) : null });
      } },
    { ...base, id: 'E97', method: 'GET', pattern: '/v1/report-schedules', run: async (c) => ok(await B.reportSchedules(c.tx, c.scope, c.query)) },
    { ...rep, id: 'E97', method: 'POST', pattern: '/v1/report-schedules', run: async (c) => {
        const b = body(c.body);
        const r = await createReportSchedule(c.tx, deps.reporting, rwho(c), { report_kind: int(b, 'report_kind'), ...(await reportScope(c, b)), rhythm: int(b, 'rhythm'), weekday: optInt(b, 'weekday') ?? null, at_time: str(b, 'at_time', 5) }, key(c));
        return r.ok ? ok({ report_schedule_id: r.report_schedule_id, next_run_at: r.next_run_at }, 201) : fail(r);
      } },
    { ...rep, id: 'E97', method: 'PUT', pattern: '/v1/report-schedules/:schedule_id', run: async (c) => {
        const b = body(c.body);
        const r = await editReportSchedule(c.tx, deps.reporting, rwho(c), pathUuid(c.params.schedule_id), { report_kind: int(b, 'report_kind'), ...(await reportScope(c, b)), rhythm: int(b, 'rhythm'), weekday: optInt(b, 'weekday') ?? null, at_time: str(b, 'at_time', 5) }, key(c));
        return r.ok ? ok({ report_schedule_id: r.report_schedule_id, next_run_at: r.next_run_at }) : fail(r);
      } },
    { ...rep, id: 'E97', method: 'PUT', pattern: '/v1/report-schedules/:schedule_id/state', run: async (c) => {
        const to = int(body(c.body), 'state');
        if (![5401, 5402, 5403].includes(to)) throw v('state', 'state must be 5401, 5402 or 5403');
        const r = await setReportScheduleState(c.tx, rwho(c), pathUuid(c.params.schedule_id), to as 5401 | 5402 | 5403, key(c));
        return r.ok ? ok({ changed: r.changed }) : fail(r);
      } },

    // ================= batch and aggregate reads =================
    { ...base, id: 'E101', method: 'GET', pattern: '/v1/coverage/board', run: async (c) => ok(await B.coverageBoard(c.tx, c.scope, await scopeFilter(c), now())) },
    { ...base, id: 'E102', method: 'GET', pattern: '/v1/coverage/late', run: async (c) => ok(await B.lateBoard(c.tx, c.scope, await scopeFilter(c), now())) },
    { ...base, id: 'E103', method: 'GET', pattern: '/v1/staff/placements', run: async (c) => {
        const ids = (c.query.get('staff_refs') ?? '').split(',').filter((x) => x !== '');
        if (ids.length === 0 || ids.length > B.ENGINEERING.max_staff_ids || !ids.every(isUuid)) throw v('staff_refs', `staff_refs is 1 to ${B.ENGINEERING.max_staff_ids} comma-separated uuids`);
        return ok(await B.placements(c.tx, c.scope, ids, now()));
      } },
    { ...base, id: 'E104', method: 'GET', pattern: '/v1/reports/staff-period', run: async (c) => {
        const branch_ref = opt(c.query, 'branch_ref'), from = date(c.query, 'from'), to = date(c.query, 'to');
        if (!branch_ref) throw v('branch_ref', 'branch_ref is required');
        if (!inScope(c.scope, { branch_ref })) throw notFound();
        if (to < from || (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1 > B.ENGINEERING.period_days) throw v('to', `the range is 1 to ${B.ENGINEERING.period_days} days`, 'range_too_long');
        return ok(await B.staffPeriod(c.tx, branch_ref, from, to));
      } },
    { ...base, id: 'E105', method: 'GET', pattern: '/v1/staff/:staff_ref/day-positions', run: async (c) => {
        const d = await B.dayPositions(c.tx, c.scope, pathUuid(c.params.staff_ref), date(c.query, 'work_date'));
        if (!d) throw notFound();
        return ok(d);
      } },
    { ...base, id: 'E106', method: 'GET', pattern: '/v1/staff/:staff_ref/card', run: async (c) => {
        const d = await B.staffCard(c.tx, c.scope, pathUuid(c.params.staff_ref), now(), deps.signUrl);
        if (!d) throw notFound();
        return ok(d);
      } },
    { ...base, id: 'E107', method: 'GET', pattern: '/v1/staff/:staff_ref/face-image', run: async (c) => {
        const ref = pathUuid(c.params.staff_ref);
        if (!(await B.staffCard(c.tx, c.scope, ref, now()))) throw notFound();
        const m = await R.faceImageRef(c.tx, ref);
        if (!m) throw notFound();
        const out: FileLink = { url: await link(m) };
        return ok(out);
      } },
    { ...base, id: 'E108', method: 'GET', pattern: '/v1/documents/:document_id/file', run: async (c) => {
        const d = (await c.tx.query<{ media_ref: Uuid; kind: number; state: number }>('select media_ref, kind, state from document where document_id = $1', [pathUuid(c.params.document_id)])).rows[0];
        if (!d || !c.scope.all) throw notFound();
        const out: FileLink = { url: await link(d.media_ref), kind: d.kind, state: d.state };
        return ok(out);
      } },
    { ...base, id: 'E109', method: 'GET', pattern: '/v1/corrections', run: async (c) => ok(await B.correctionQueue(c.tx, c.scope, c.query)) },
    // E117: who a supervisor may hand an item to (E74 is for the owner and ops head). Active people who hold the ops head, owner or supervisor role, or carry the supervisor flag;
    // an ops head or owner is always offered, the rest only when their home branch is in the caller's scope.
    { ...base, id: 'E117', method: 'GET', pattern: '/v1/exceptions/assignees', run: async (c) => {
        const rows = (await c.tx.query<AssigneeRow>(`select s.staff_id as staff_ref, s.display_name, s.employee_code from staff s
            where s.state = 1104 and (
              exists (select 1 from role_assignment ra join role r on r.role_id = ra.role_ref where ra.staff_ref = s.staff_id and ra.state in (4401, 4402) and r.role_key in ('ops_head', 'owner'))
              or ((s.is_supervisor or exists (select 1 from role_assignment ra join role r on r.role_id = ra.role_ref where ra.staff_ref = s.staff_id and ra.state in (4401, 4402) and r.role_key = 'supervisor'))
                  and ($1::boolean or s.home_branch_ref = any($2::uuid[])))) order by s.display_name, s.staff_id limit 200`, [c.scope.all, c.scope.all ? [] : c.scope.branch_refs])).rows;
        return ok({ items: rows });
      } },
    { ...base, id: 'E116', method: 'GET', pattern: '/v1/permission-keys', run: async () => ok({ keys: [...ALL_PERMISSION_KEYS] }) },

    // ================= phone =================
    { ...base, id: 'E110', method: 'GET', pattern: '/v1/me/corrections', run: async (c) => ok(await P.ownCorrections(c.tx, c.session.staff_ref, c.query)) },
    { tx: 'dayledger', idempotent: true, deviceOnly: false, body: 'json', id: 'E111', method: 'POST', pattern: '/v1/corrections/:correction_id/withdraw', run: async (c) => {
        const r = await withdrawCorrection(c.tx, dayledgerDeps, { correction_id: pathUuid(c.params.correction_id), who: { actor_id: c.act.actor, actor_role: c.act.actor_role as never, via: 'FA-03' } });
        if (!r.ok) throw new ApiError(r.code === 'not_found' || r.code === 'not_yours' ? 404 : 409, r.code, r.code.replace(/_/g, ' '));
        return ok({ state: r.state });
      } },
    { ...base, id: 'E112', method: 'GET', pattern: '/v1/me/posts', run: async (c) => ok(await P.mePosts(c.tx, c.session, c.scope, now())) },
    { ...base, id: 'E113', method: 'GET', pattern: '/v1/me/week', run: async (c) => {
        const from = date(c.query, 'from'), to = date(c.query, 'to');
        if (to < from || (Date.parse(to) - Date.parse(from)) / 86_400_000 > 31) throw v('to', 'at most 32 days', 'range_too_long');
        return ok(await P.meWeek(c.tx, c.session.staff_ref, from, to));
      } },
    { ...base, id: 'E114', method: 'GET', pattern: '/v1/enrolments/mine/:case_id', run: async (c) => {
        const d = await P.myEnrolmentDetail(c.tx, c.session.staff_ref, pathUuid(c.params.case_id));
        if (!d) throw notFound();
        return ok(d);
      } },
  ];
}
