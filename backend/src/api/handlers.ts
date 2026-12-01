// The S1 attendance routes. Each handler: check, scope, rule, then one module call. No table is written here.
import type { Coverage } from '../modules/coverage';
import type { SyncBatch } from '../modules/history/types';
import type { CorrectionReasonList, CoverageReadResponse, DayClosePreview, DayMarkList, SyncConflictList, Uuid } from '../shared/wire';
import { phoneBundle } from './admin-reads';
import { staffCard } from './board-reads';
import { bindExtras } from './bind';
import { ApiError, errorRes, type AnyRoute, type ApiRes, type Ctx, type Limits } from './http';
import type { HandlerRes, Ports, QueueResult, RouteExtras, Tx } from './ports';
import {
  CORRECTION_WAITING, DAY_CLOSED, anyInScope, inScope, isSelfAction, isSha256Hex, isUuid,
  validateActivate, validateAdminCreate, validateAdminRole, validateAdminScope, validateBranchQuery, validateCorrectionCreate,
  validateCoverageQuery, validateDayClose, validateDayCloseQuery, validateDayMarksQuery, validateDecision, validatePhoneUnlock,
  validateAttendanceExport, validateReasonBody, validateSetPassword, validateWebSignIn,
  validateAssign, validateEndAssignment, validateExceptionQuery, validateReopen, validateResolveBody, validateSyncShape, type Check,
} from './rules';

const ok = (body: unknown, status = 200): ApiRes => ({ status, body });
const notFound = () => new ApiError(404, 'not_found', 'not found');
function need<T>(c: Check<T>, status = 422): T {
  if (c.ok) return c.value;
  throw new ApiError(status, c.code, c.message, c.details);
}
/** A C11 refusal becomes a throw, so the transaction rolls back and no Idempotency-Key row is kept. */
function queue<T>(r: QueueResult<T>): ApiRes {
  if (!r.ok) throw new ApiError(r.status, r.code, r.message);
  return ok(r.body);
}
/** A C03 answer as is: a refusal is returned, so the transaction COMMITS (a refused sign-in or PIN unlock keeps its failure count). */
const kept = (r: HandlerRes): ApiRes => ({ status: r.status, body: r.body });
/** A C03 answer whose refusal rolls the request back (the admin calls write before some checks; nothing half-done may commit). */
function strict(r: HandlerRes): ApiRes {
  if (r.status < 300) return kept(r);
  const e = (r.body as { error?: { code?: string; message?: string; details?: Record<string, unknown> } }).error;
  throw new ApiError(r.status, e?.code ?? 'refused', e?.message ?? 'refused', e?.details);
}

/** C17 refusals (ExportFail) as HTTP answers. Each comes before C17's first write. */
const EXPORT_STATUS: Record<string, number> = { branch_not_found: 404, open_days: 409 };

export function buildRoutes(ports: Ports, limits: Limits, x: RouteExtras = bindExtras(() => ports.now())): AnyRoute[] {
  /** Out of scope is 404, never 403 (lld 8). A row's own branch or post decides; else the staff member's places. */
  async function visible(c: Ctx, t: { branch_ref?: Uuid | null; post_ref?: Uuid | null; staff_ref?: Uuid | null }): Promise<boolean> {
    if (inScope(c.scope, t)) return true;
    if (!t.staff_ref) return false;
    const p = await ports.places.staffPlaces(c.tx, t.staff_ref);
    return !!p && anyInScope(c.scope, p);
  }
  /** A field worker sees only their own places; anyone else their scope. */
  async function branchVisible(c: Ctx, branch_ref: Uuid): Promise<boolean> {
    if (c.session.role !== 'field_worker') return inScope(c.scope, { branch_ref });
    const p = await ports.places.staffPlaces(c.tx, c.session.staff_ref);
    return !!p && p.branch_refs.includes(branch_ref);
  }
  const base = { tx: 'read' as const, idempotent: false, deviceOnly: false, body: 'none' as const };
  const write = { tx: 'dayledger' as const, idempotent: true, body: 'json' as const };
  const roster = { tx: 'roster' as const, idempotent: true, body: 'json' as const };
  const ident = { tx: 'identity' as const, idempotent: true, body: 'json' as const };
  const reports = { tx: 'reporting' as const, idempotent: true, body: 'json' as const };
  const pub = { public: true as const, method: 'POST' as const, tx: 'identity' as const, body: 'json' as const };
  /** Phone contract (owner default): a good E01 or E51 answer also carries device_settings and the staff card. A refusal passes through as is. */
  const phone = async (tx: Tx, r: ApiRes): Promise<ApiRes> => {
    if (!('body' in r) || r.status >= 300) return r;
    const b = r.body as { staff_ref: Uuid };
    return { ...r, body: { ...b, ...(await phoneBundle(tx, b.staff_ref, ports.now())) } };
  };
  const id = (v: string | undefined): Uuid => { if (!isUuid(v)) throw notFound(); return v; };
  return [
    { ...base, id: 'E05', method: 'GET', pattern: '/v1/me/today', deviceOnly: true,
      run: async c => ok(await ports.today(c.tx, { staff_ref: c.session.staff_ref, device_ref: c.session.device_ref! })) },

    // E06: the batch answers 200 once the token is good (lld 9.2). processBatch opens its own transactions.
    // Start-break and end-break ride this route (rule 10 item 3): they are events with direction 3 and 4 in the same batch.
    { ...base, id: 'E06', method: 'POST', pattern: '/v1/sync', deviceOnly: true, body: 'json', tx: 'none',
      run: async c => {
        need(validateSyncShape(c.body));
        // A batch device_ref that differs from the token is rejected per event inside processBatch.
        return ok(await ports.sync({ device_ref: c.session.device_ref!, staff_ref: c.session.staff_ref }, c.body as SyncBatch));
      } },

    { ...base, id: 'E07', method: 'PUT', pattern: '/v1/media/:media_id', deviceOnly: true, body: 'bytes', tx: 'none',
      run: async c => {
        const media_id = c.params.media_id;
        const sha256 = (c.headers['x-content-sha256'] ?? '').toLowerCase();
        if (!isUuid(media_id)) throw new ApiError(422, 'validation_failed', 'media_id must be a uuid', { field: 'media_id' });
        if (!isSha256Hex(sha256)) throw new ApiError(422, 'validation_failed', 'X-Content-SHA256 must be 64 hex characters', { field: 'x-content-sha256' });
        return ok(await ports.media.store({ media_id, staff_ref: c.session.staff_ref, sha256, bytes: c.raw! }));
      } },

    { ...base, ...write, id: 'E09', method: 'POST', pattern: '/v1/corrections',
      run: async c => {
        const b = need(validateCorrectionCreate(c.body));
        const worker = c.session.role === 'field_worker';
        if (worker && b.staff_ref !== c.session.staff_ref) throw new ApiError(403, 'forbidden', 'a worker may raise a correction only for self');
        if (worker && b.apply) throw new ApiError(403, 'forbidden', 'only a supervisor may apply a correction');
        if (!worker && b.staff_ref !== c.session.staff_ref && !(await visible(c, { staff_ref: b.staff_ref }))) throw notFound();
        if (b.apply && isSelfAction(c.act.actor, b.staff_ref)) throw new ApiError(403, 'self_action', 'you may not apply a correction to yourself');
        return ok(await ports.corrections.create(c.tx, c.act, b), 201);
      } },

    // E16 to E18 are C11's supervisor queue (rule 11 item 5 types). C11 checks scope (404), self-action, kind and state.
    { ...base, id: 'E16', method: 'GET', pattern: '/v1/exceptions',
      run: async c => {
        const q = need(validateExceptionQuery(c.query));
        if (q.branch_ref && !inScope(c.scope, { branch_ref: q.branch_ref })) throw notFound();
        if (q.post_ref) {
          const p = await ports.places.postBranch(c.tx, q.post_ref);
          if (!p || !inScope(c.scope, { post_ref: q.post_ref, branch_ref: p.branch_ref })) throw notFound();
        }
        return queue(await ports.exceptions.list(c.tx, c.principal, q));
      } },

    { ...base, id: 'E17', method: 'GET', pattern: '/v1/exceptions/:exception_id',
      run: async c => {
        if (!isUuid(c.params.exception_id)) throw notFound();
        const r = await ports.exceptions.detail(c.tx, c.principal, c.params.exception_id);
        if (!r.ok) return queue(r);
        // 0009: the person behind the item, with phone, last seen and the new-phone flag, for the supervisor's Call button and device row
        const ref = (r.body as { exception: { staff_ref: Uuid | null } }).exception.staff_ref;
        const to = (r.body as { exception: { assigned_to: Uuid | null } }).exception.assigned_to;
        const assigned_to_name = to ? (await c.tx.query<{ display_name: string }>('select display_name from staff where staff_id = $1', [to])).rows[0]?.display_name ?? null : null;
        return ok({ ...r.body, staff_card: ref ? await staffCard(c.tx, c.scope, ref, ports.now(), ports.signUrl) : null, assigned_to_name });
      } },

    { ...base, ...write, id: 'E18', method: 'POST', pattern: '/v1/exceptions/:exception_id/resolve',
      run: async c => {
        if (!isUuid(c.params.exception_id)) throw notFound();
        const b = need(validateResolveBody(c.body));
        return queue(await ports.exceptions.resolve(c.tx, c.principal, c.params.exception_id, b, c.act.request_id));
      } },

    { ...base, ...write, id: 'E19', method: 'POST', pattern: '/v1/corrections/:correction_id/decision',
      run: async c => {
        const row = isUuid(c.params.correction_id) ? await ports.corrections.get(c.tx, c.params.correction_id) : null;
        if (!row || !(await visible(c, { staff_ref: row.staff_ref }))) throw notFound();
        if (isSelfAction(c.act.actor, row.staff_ref)) throw new ApiError(403, 'self_action', 'you may not decide a correction about yourself');
        if (row.state !== CORRECTION_WAITING) throw new ApiError(409, 'already_decided', 'this correction is not waiting', { state: row.state });
        const d = need(validateDecision(c.body));
        // lld 8.2: approving inside a closed day reopens it. Without the permission the correction stays requested.
        if (d.decision === 'approve' && row.inside_closed_day && !(await ports.canReopen(c.tx, c.session))) {
          throw new ApiError(403, 'reopen_not_permitted', 'this correction reopens a closed day and you may not reopen days');
        }
        return ok(await ports.corrections.decide(c.tx, c.act, row, d));
      } },

    { ...base, id: 'E20', method: 'GET', pattern: '/v1/day-close',
      run: async c => {
        const q = need(validateDayCloseQuery(c.query));
        if (!inScope(c.scope, { branch_ref: q.branch_ref })) throw notFound();
        const body: DayClosePreview = { ...q, ...(await ports.dayClose.preview(c.tx, q)) };
        return ok(body);
      } },

    { ...base, ...write, id: 'E21', method: 'POST', pattern: '/v1/day-close',
      run: async c => {
        const b = need(validateDayClose(c.body));
        if (!inScope(c.scope, { branch_ref: b.branch_ref })) throw notFound();
        const r = await ports.dayClose.close(c.tx, c.act, b);
        // Returned, not thrown: the exceptions C07 raised while it checked stay (their ids are what the retry carries); no key row is stored.
        if ('ok' in r) { const e = errorRes(new ApiError(409, r.code, 'open exceptions were not carried', { open: r.open })); return { status: e.status, body: e.body }; }
        return ok(r);
      } },

    { ...base, ...write, id: 'E22', method: 'POST', pattern: '/v1/day-close/:day_close_id/reopen',
      run: async c => {
        const d = isUuid(c.params.day_close_id) ? await ports.dayClose.get(c.tx, c.params.day_close_id) : null;
        if (!d || !inScope(c.scope, { branch_ref: d.branch_ref })) throw notFound();
        if (!(await ports.canReopen(c.tx, c.session))) throw new ApiError(403, 'reopen_not_permitted', 'you may not reopen days');
        if (d.state !== DAY_CLOSED) throw new ApiError(409, 'not_closed', 'only a closed day can be reopened', { state: d.state });
        const b = need(validateReopen(c.body));
        return ok(await ports.dayClose.reopen(c.tx, c.act, d, b.reason_text));
      } },

    // E23 (lld 8.1): the payroll P/A export, C17 exportPayroll as fo_reporting. Scope is the branch. A refusal writes nothing and is thrown.
    { ...base, ...reports, id: 'E23', method: 'POST', pattern: '/v1/exports/attendance',
      run: async c => {
        const b = need(validateAttendanceExport(c.body));
        if (!inScope(c.scope, { branch_ref: b.branch_ref })) throw notFound();
        const r = await ports.reports.exportAttendance(c.tx, c.act, b);
        if (!r.ok) throw new ApiError(EXPORT_STATUS[r.code] ?? 422, r.code, r.code.replace(/_/g, ' '), r.details ?? {});
        return ok(r.run, r.replay ? 200 : 201);
      } },

    // E28 (lld 8.1): roster writes through C08, the only writer of `assignment` (rule 12 item 38). Scope is the post's branch.
    { ...base, ...roster, id: 'E28', method: 'POST', pattern: '/v1/assignments',
      run: async c => {
        const b = need(validateAssign(c.body));
        const p = await ports.places.postBranch(c.tx, b.post_ref);
        if (!p || !inScope(c.scope, { post_ref: b.post_ref, branch_ref: p.branch_ref })) throw notFound();
        if (isSelfAction(c.act.actor, b.staff_ref)) throw new ApiError(403, 'self_action', 'you may not roster yourself');
        return ok(await ports.roster.assign(c.tx, c.act, b), 201);
      } },
    { ...base, ...roster, id: 'E28', method: 'POST', pattern: '/v1/assignments/:assignment_id/cancel',
      run: async c => {
        const row = isUuid(c.params.assignment_id) ? await ports.roster.get(c.tx, c.params.assignment_id) : null;
        if (!row || !inScope(c.scope, { post_ref: row.post_ref, branch_ref: row.branch_ref })) throw notFound();
        if (isSelfAction(c.act.actor, row.staff_ref)) throw new ApiError(403, 'self_action', 'you may not end your own assignment');
        const b = need(validateEndAssignment(c.body));
        return ok(await ports.roster.end(c.tx, c.act, row.assignment_ref, b));
      } },

    // E38: additive, not in lld 8.1. Coverage is coverage(post, schedule, work_date) from C08.
    { ...base, id: 'E38', method: 'GET', pattern: '/v1/coverage',
      run: async c => {
        const q = need(validateCoverageQuery(c.query));
        const p = await ports.places.postBranch(c.tx, q.post_ref);
        if (!p || !inScope(c.scope, { post_ref: q.post_ref, branch_ref: p.branch_ref })) throw notFound();
        const as_of = ports.now();
        const body: CoverageReadResponse<Coverage> = { ...q, as_of, coverage: await ports.coverage(c.tx, { ...q, as_of }) };
        return ok(body);
      } },

    // E47 to E49: C07 day-ledger reads (rule 13 still open 4 and 5). Additive ids.
    { ...base, id: 'E47', method: 'GET', pattern: '/v1/correction-reasons',
      run: async c => {
        const q = need(validateBranchQuery(c.query));
        if (!(await branchVisible(c, q.branch_ref))) throw notFound();
        const body: CorrectionReasonList = { branch_ref: q.branch_ref, reasons: await x.dayLedger.correctionReasons(c.tx, { branch_ref: q.branch_ref, at: ports.now() }) };
        return ok(body);
      } },
    { ...base, id: 'E48', method: 'GET', pattern: '/v1/sync-conflicts',
      run: async c => {
        const q = need(validateDayCloseQuery(c.query));
        if (!inScope(c.scope, { branch_ref: q.branch_ref })) throw notFound();
        const body: SyncConflictList = { ...q, conflicts: await x.dayLedger.syncConflicts(c.tx, q) };
        return ok(body);
      } },
    { ...base, id: 'E49', method: 'GET', pattern: '/v1/day-marks',
      run: async c => {
        const q = need(validateDayMarksQuery(c.query, x.dayLedger.rangeMax));
        const self = q.staff_ref === c.session.staff_ref;
        if (c.session.role === 'field_worker' && !self) throw notFound();
        if (!(await branchVisible(c, q.branch_ref))) throw notFound();
        if (!self && !(await visible(c, { staff_ref: q.staff_ref }))) throw notFound();
        const body: DayMarkList = { ...q, marks: await x.dayLedger.dayMarksFor(c.tx, q) };
        return ok(body);
      } },

    // C03 with no session: E01 activate (lld 8.1), E31 web sign-in (lld 8.1), E50 set password from a link, E51 PIN unlock.
    { ...pub, id: 'E01', pattern: '/v1/activate', run: async c => phone(c.tx, strict(await x.identity.activate(c.tx, need(validateActivate(c.body))))) },
    { ...pub, id: 'E31', pattern: '/v1/auth/web/sign-in', run: async c => kept(await x.identity.signIn(c.tx, need(validateWebSignIn(c.body)))) },
    { ...pub, id: 'E50', pattern: '/v1/auth/web/set-password', run: async c => strict(await x.identity.setPassword(c.tx, need(validateSetPassword(c.body)))) },
    { ...pub, id: 'E51', pattern: '/v1/auth/phone/unlock', run: async c => phone(c.tx, kept(await x.identity.unlock(c.tx, need(validatePhoneUnlock(c.body))))) },
    // E52 sign-out: any session; no Idempotency-Key (a second call finds no session and answers 401).
    { ...base, id: 'E52', method: 'POST', pattern: '/v1/auth/sign-out', tx: 'identity', run: async c => strict(await x.identity.signOut(c.tx, c.headers['authorization'])) },
    // S62 (flow G7): E34 issues a phone activation code (first invite or PIN reset), E33 unbinds a lost phone and issues one.
    { ...base, ...ident, id: 'E34', method: 'POST', pattern: '/v1/credentials/:staff_ref/reset-pin', secret: ['activation_code'],
      run: async c => strict(await x.identity.pinReset(c.tx, c.session, c.act.request_id!, id(c.params.staff_ref), need(validateReasonBody(c.body)))) },
    { ...base, ...ident, id: 'E33', method: 'POST', pattern: '/v1/devices/:device_ref/reset', secret: ['activation_code'],
      run: async c => strict(await x.identity.deviceReset(c.tx, c.session, c.act.request_id!, id(c.params.device_ref), need(validateReasonBody(c.body)))) },
    // ADM-11 and S38 admin rows (C03 K04, K05, flow I8). C03 checks admin.manage and the ops head limits.
    { ...base, ...ident, id: 'E53', method: 'POST', pattern: '/v1/admins', secret: ['link_token'],
      run: async c => strict(await x.identity.createAdmin(c.tx, c.session, c.act.request_id!, need(validateAdminCreate(c.body)))) },
    { ...base, ...ident, id: 'E54', method: 'PUT', pattern: '/v1/admins/:admin_id/role',
      run: async c => strict(await x.identity.setAdminRole(c.tx, c.session, c.act.request_id!, id(c.params.admin_id), need(validateAdminRole(c.body)))) },
    { ...base, ...ident, id: 'E55', method: 'PUT', pattern: '/v1/admins/:admin_id/scope',
      run: async c => strict(await x.identity.setAdminScope(c.tx, c.session, c.act.request_id!, id(c.params.admin_id), need(validateAdminScope(c.body)))) },
    { ...base, ...ident, id: 'E56', method: 'POST', pattern: '/v1/admins/:admin_id/end',
      run: async c => strict(await x.identity.endAdmin(c.tx, c.session, c.act.request_id!, id(c.params.admin_id), need(validateReasonBody(c.body)))) },
    { ...base, ...ident, id: 'E57', method: 'POST', pattern: '/v1/admins/:admin_id/web-sign-in/reset', secret: ['link_token'],
      run: async c => strict(await x.identity.resetWebSignIn(c.tx, c.session, c.act.request_id!, id(c.params.admin_id), need(validateReasonBody(c.body)))) },
    { ...base, ...ident, id: 'E58', method: 'POST', pattern: '/v1/admins/:admin_id/web-sign-in/unlock',
      run: async c => strict(await x.identity.unlockWebSignIn(c.tx, c.session, c.act.request_id!, id(c.params.admin_id), need(validateReasonBody(c.body)))) },

    // E39: additive, not in lld 8.1. No transaction: it holds a connection open.
    { ...base, id: 'E39', method: 'GET', pattern: '/v1/feed', tx: 'none',
      run: async c => ({
        status: 200,
        stream: w => {
          const off = ports.feed.subscribe(c.scope, w);
          const t = setInterval(() => w(': ping\n\n'), limits.heartbeat_s * 1000);
          return () => { clearInterval(t); off(); };
        },
      }) },
  ];
}
