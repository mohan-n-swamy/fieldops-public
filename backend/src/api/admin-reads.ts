// The list and detail reads the web screens need (ADM-03, 05, 06, 07, 09, 10, 11, 13, 14, 16, 19, REP-01). SELECT only, run as fo_reader on the
// request transaction. Writes none. Explicit columns: no secret_hash, no key_hash, no token hash ever leaves here. Dates are cast to text
// (a `date` is a local calendar day, never an instant). Each list pages with the keyset helper in page.ts.
import { getBranchStrength, slotsOverlap } from '../modules/coverage';
import { ALL_SETTING_KEYS, BLOCKS, OPTIONAL_OFF, OWNER_DECISION, settingNeed } from '../modules/config';
import { identityPort, loadActor, staffPlacement } from '../modules/identity';
import { faceTemplateStatus } from '../modules/onboarding';
import { ASSIGNMENT_STATE, CREDENTIAL_STATE, DEMAND_STATE, ROLE_ASSIGNMENT_STATE } from '../shared/state-codes';
import type {
  AdminRow, AssignmentListRow, AuditRow, BranchDetail, BranchRow, CandidateRow, DayCloseChecks, DayCloseListRow, EnrolmentCounts, MyEnrolmentRow, DeviceSettings, EnrolmentDetail, EnrolmentListRow, HoursResponse, MeResponse,
  NoticeRow, Page, PlanShift, PostRow, RegionRow, ReportRunListRow, RoleRow, ScheduleRow, Scope, SettingReadiness, SettingReadinessRow, SettingRow, StaffCard, StaffDetail, StaffListRow, Uuid,
} from '../shared/wire';
import { ApiError } from './http';
import { pageArgs, paged, reportScopeSql, scopeSql, type PageArgs } from './page';
import { isLocalDate } from './rules';
import type { Tx } from './ports';

const LIVE_ASG = [ASSIGNMENT_STATE.proposed, ASSIGNMENT_STATE.confirmed];
const bool = (v: string | null) => (v === 'true' ? true : v === 'false' ? false : null);
const num = (v: string | null, f: string): number | null => {
  if (v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n)) throw new ApiError(422, 'validation_failed', `${f} must be an integer`, { field: f });
  return n;
};
const uuid = (v: string | null, f: string): Uuid | null => {
  if (v === null || v === '') return null;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) throw new ApiError(422, 'validation_failed', `${f} must be a uuid`, { field: f });
  return v;
};
const date = (v: string | null, f: string): string | null => {
  if (v === null || v === '') return null;
  if (!isLocalDate(v)) throw new ApiError(422, 'validation_failed', `${f} must be YYYY-MM-DD`, { field: f });
  return v;
};
const like = (v: string | null) => (v && v.trim() ? `%${v.trim().replace(/[\\%_]/g, (c) => '\\' + c)}%` : null);

// ---- regions and branches (ADM-09) ----
export async function listRegions(tx: Tx, scope: Scope, q: URLSearchParams): Promise<Page<RegionRow>> {
  const params: unknown[] = [];
  const where: string[] = [];
  if (!scope.all) where.push(`exists (select 1 from branch b where b.region_ref = r.region_id and ${scopeSql(scope, { branch: 'b.branch_id' }, params)})`);
  const st = num(q.get('state'), 'state'); if (st !== null) { params.push(st); where.push(`r.state = $${params.length}`); }
  return paged<RegionRow>(tx, { select: `r.region_id, r.region_key, r.name, r.parent_region_ref, r.lead_supervisor_ref, r.state,
      (select count(*)::int from branch b where b.region_ref = r.region_id) as branch_count`,
    from: 'region r', where, params, key: 'r.region_key', keyType: 'text', id: 'r.region_id' }, pageArgs(q));
}

const BRANCH_COLS = `b.branch_id, b.branch_code, b.name, b.region_ref, rg.name as region_name, b.time_zone, b.address, b.notes, b.state,
  b.client_label, b.contract_label, b.lat_e6, b.lng_e6, b.default_schedule_ref, ds.name as default_schedule_name,
  (select count(*)::int from post p where p.branch_ref = b.branch_id and p.state = 6101) as total_posts,
  (select count(distinct a.staff_ref)::int from assignment a join post p on p.post_id = a.post_ref where p.branch_ref = b.branch_id and a.state = any($LIVE)) as assigned_users`;
export async function listBranches(tx: Tx, scope: Scope, q: URLSearchParams): Promise<Page<BranchRow>> {
  const params: unknown[] = [LIVE_ASG];
  const where = [scopeSql(scope, { branch: 'b.branch_id' }, params)];
  const region = uuid(q.get('region_ref'), 'region_ref'); if (region) { params.push(region); where.push(`b.region_ref = $${params.length}`); }
  const st = num(q.get('state'), 'state'); if (st !== null) { params.push(st); where.push(`b.state = $${params.length}`); }
  const s = like(q.get('q')); if (s) { params.push(s); where.push(`(b.name ilike $${params.length} or b.branch_code ilike $${params.length})`); }
  return paged<BranchRow>(tx, { select: BRANCH_COLS.replace('$LIVE', '$1::int[]'), from: 'branch b left join region rg on rg.region_id = b.region_ref left join schedule ds on ds.schedule_id = b.default_schedule_ref',
    where, params, key: 'b.branch_code', keyType: 'text', id: 'b.branch_id' }, pageArgs(q));
}
export async function getBranch(tx: Tx, scope: Scope, id: Uuid, asOf: string): Promise<BranchDetail | null> {
  const params: unknown[] = [LIVE_ASG, id];
  const scopeW = scopeSql(scope, { branch: 'b.branch_id' }, params);
  const b = (await tx.query(`select ${BRANCH_COLS.replace('$LIVE', '$1::int[]')} from branch b left join region rg on rg.region_id = b.region_ref left join schedule ds on ds.schedule_id = b.default_schedule_ref where b.branch_id = $2 and ${scopeW}`, params)).rows[0];
  if (!b) return null;
  const posts = await listPostsOf(tx, { branch_ref: id });
  const strength = await getBranchStrength(tx, { branch_ref: id, as_of: asOf });
  return { ...b, posts, strength };
}

// ---- posts and schedules (ADM-10, ADM-06) ----
const POST_COLS = `p.post_id, p.branch_ref, b.name as branch_name, p.name, p.description, p.lat_e6, p.lng_e6, p.geo_radius_m, p.state`;
const postRow = (r: any): PostRow => ({ post_id: r.post_id, branch_ref: r.branch_ref, branch_name: r.branch_name, name: r.name, description: r.description,
  fence: { lat_e6: r.lat_e6, lng_e6: r.lng_e6, radius_m: r.geo_radius_m }, state: r.state });
async function listPostsOf(tx: Tx, f: { branch_ref: Uuid }): Promise<PostRow[]> {
  return (await tx.query(`select ${POST_COLS} from post p join branch b on b.branch_id = p.branch_ref where p.branch_ref = $1 order by lower(p.name), p.post_id`, [f.branch_ref])).rows.map(postRow);
}
export async function listPosts(tx: Tx, scope: Scope, q: URLSearchParams): Promise<Page<PostRow>> {
  const params: unknown[] = [];
  const where = [scopeSql(scope, { branch: 'p.branch_ref', post: 'p.post_id' }, params)];
  const br = uuid(q.get('branch_ref'), 'branch_ref'); if (br) { params.push(br); where.push(`p.branch_ref = $${params.length}`); }
  const st = num(q.get('state'), 'state'); if (st !== null) { params.push(st); where.push(`p.state = $${params.length}`); }
  const s = like(q.get('q')); if (s) { params.push(s); where.push(`p.name ilike $${params.length}`); }
  return paged<PostRow>(tx, { select: POST_COLS, from: 'post p join branch b on b.branch_id = p.branch_ref', where, params,
    key: 'lower(p.name)', keyType: 'text', id: 'p.post_id' }, pageArgs(q), postRow);
}
export async function getPost(tx: Tx, scope: Scope, id: Uuid): Promise<PostRow | null> {
  const params: unknown[] = [id];
  const r = (await tx.query(`select ${POST_COLS} from post p join branch b on b.branch_id = p.branch_ref where p.post_id = $1 and ${scopeSql(scope, { branch: 'p.branch_ref', post: 'p.post_id' }, params)}`, params)).rows[0];
  return r ? postRow(r) : null;
}

export async function listSchedules(tx: Tx, q: URLSearchParams): Promise<Page<ScheduleRow>> {
  const params: unknown[] = [];
  const where: string[] = [];
  const st = num(q.get('state'), 'state'); if (st !== null) { params.push(st); where.push(`s.state = $${params.length}`); }
  const s = like(q.get('q')); if (s) { params.push(s); where.push(`s.name ilike $${params.length}`); }
  return paged<ScheduleRow>(tx, { select: `s.schedule_id, s.name, s.days, to_char(s.start_time, 'HH24:MI') as start_time, to_char(s.end_time, 'HH24:MI') as end_time,
      s.crosses_midnight, s.late_threshold_min, s.early_window_min, s.late_window_min, s.supersedes_schedule_ref, s.state,
      (select count(distinct a.staff_ref)::int from assignment a where a.schedule_ref = s.schedule_id and a.state in (${LIVE_ASG.join(',')})) as assigned_users`,
    from: 'schedule s', where, params, key: 'lower(s.name)', keyType: 'text', id: 's.schedule_id' }, pageArgs(q));
}

/** ADM-07: the shifts of one post (schedules with demand or live assignments) with required, sanctioned and assigned per role. */
export async function postPlan(tx: Tx, post_ref: Uuid): Promise<PlanShift[]> {
  const demand = (await tx.query(`select d.demand_id, d.schedule_ref, d.role_ref, r.name as role_name, r.role_type, d.required, d.sanctioned, d.valid_from, d.valid_to, d.state, d.weekday_required
      from demand d join role r on r.role_id = d.role_ref where d.post_ref = $1 and d.state = any($2::int[]) order by r.name, d.demand_id`, [post_ref, [DEMAND_STATE.active, DEMAND_STATE.draft]])).rows;
  const asg = (await tx.query(`select a.schedule_ref, a.role_ref, r.name as role_name, count(*)::int as n from assignment a join role r on r.role_id = a.role_ref
      where a.post_ref = $1 and a.state = any($2::int[]) and (a.valid_to is null or a.valid_to >= current_date - 1) group by a.schedule_ref, a.role_ref, r.name`, [post_ref, LIVE_ASG])).rows;
  const ids = [...new Set([...demand.map((d) => d.schedule_ref), ...asg.map((a) => a.schedule_ref)])] as Uuid[];
  if (ids.length === 0) return [];
  const sch = (await tx.query(`select schedule_id, name, days, to_char(start_time, 'HH24:MI') as start_time, to_char(end_time, 'HH24:MI') as end_time, crosses_midnight, state
      from schedule where schedule_id = any($1::uuid[]) order by start_time, schedule_id`, [ids])).rows;
  const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : (v as string | null));
  return sch.map((s) => {
    type Role = PlanShift['roles'][number];
    const roles = new Map<string, Role>();
    const blank = (role_ref: Uuid, role_name: string, role_type: number | null): Role => ({ role_ref, role_name, role_type, demand_id: null, required: null, sanctioned: null, valid_from: null, assigned: 0, weekday_required: null, draft: null });
    for (const d of demand.filter((x) => x.schedule_ref === s.schedule_id)) {
      const cur = roles.get(d.role_ref) ?? blank(d.role_ref, d.role_name, d.role_type);
      if (d.state === DEMAND_STATE.draft) roles.set(d.role_ref, { ...cur, draft: { demand_id: d.demand_id, required: d.required, sanctioned: d.sanctioned, weekday_required: d.weekday_required, valid_from: iso(d.valid_from)! } });
      else roles.set(d.role_ref, { ...cur, demand_id: d.demand_id, required: d.required, sanctioned: d.sanctioned, valid_from: iso(d.valid_from), weekday_required: d.weekday_required });
    }
    for (const a of asg.filter((x) => x.schedule_ref === s.schedule_id)) roles.set(a.role_ref, { ...(roles.get(a.role_ref) ?? blank(a.role_ref, a.role_name, null)), assigned: a.n });
    return { schedule_ref: s.schedule_id, name: s.name, days: s.days, start_time: s.start_time, end_time: s.end_time, crosses_midnight: s.crosses_midnight, state: s.state, roles: [...roles.values()] };
  });
}

// ---- assignments (ADM-05 roster and planner) ----
export async function listAssignments(tx: Tx, scope: Scope, q: URLSearchParams): Promise<Page<AssignmentListRow>> {
  const params: unknown[] = [];
  const where = [scopeSql(scope, { branch: 'p.branch_ref', post: 'p.post_id' }, params)];
  for (const [k, col] of [['branch_ref', 'p.branch_ref'], ['post_ref', 'a.post_ref'], ['schedule_ref', 'a.schedule_ref'], ['staff_ref', 'a.staff_ref'], ['role_ref', 'a.role_ref']] as const) {
    const v = uuid(q.get(k), k); if (v) { params.push(v); where.push(`${col} = $${params.length}`); }
  }
  const st = num(q.get('state'), 'state'); if (st !== null) { params.push(st); where.push(`a.state = $${params.length}`); }
  else if (q.get('live') !== 'false') { params.push(LIVE_ASG); where.push(`a.state = any($${params.length}::int[])`); }
  const on = date(q.get('on'), 'on'); if (on) { params.push(on); where.push(`a.valid_from <= $${params.length}::date and (a.valid_to is null or a.valid_to >= $${params.length}::date)`); }
  const from = date(q.get('from'), 'from'), to = date(q.get('to'), 'to');
  if (from) { params.push(from); where.push(`(a.valid_to is null or a.valid_to >= $${params.length}::date)`); }
  if (to) { params.push(to); where.push(`a.valid_from <= $${params.length}::date`); }
  return paged<AssignmentListRow>(tx, { select: `a.assignment_id as assignment_ref, a.staff_ref, s.display_name as staff_name, s.employee_code, a.post_ref, p.name as post_name, p.branch_ref,
      a.schedule_ref, sc.name as schedule_name, a.role_ref, r.name as role_name, a.valid_from::text as valid_from, a.valid_to::text as valid_to, a.source, a.state,
      a.replaces_assignment_ref, rs.display_name as replaces_staff_name`,
    from: `assignment a join staff s on s.staff_id = a.staff_ref join post p on p.post_id = a.post_ref join schedule sc on sc.schedule_id = a.schedule_ref join role r on r.role_id = a.role_ref
      left join assignment ra on ra.assignment_id = a.replaces_assignment_ref left join staff rs on rs.staff_id = ra.staff_ref`,
    where, params, key: `a.valid_from::text || a.created_at::text`, keyType: 'text', id: 'a.assignment_id' }, pageArgs(q));
}

// ---- roles and admins (ADM-11) ----
export async function listRoles(tx: Tx, q: URLSearchParams): Promise<Page<RoleRow>> {
  const params: unknown[] = [];
  const where: string[] = [];
  if (q.get('all') !== 'true') where.push('r.state = 1202');
  return paged<RoleRow>(tx, { select: `r.role_id, r.role_key, r.name, r.role_type, r.permission_keys, r.face_required, r.geo_exit_alert, r.ot_model, r.version, r.state,
      (select count(*)::int from role_assignment ra where ra.role_ref = r.role_id and ra.state in (${ROLE_ASSIGNMENT_STATE.scheduled}, ${ROLE_ASSIGNMENT_STATE.active})) as holders`,
    from: 'role r', where, params, key: `r.role_key || lpad(r.version::text, 6, '0')`, keyType: 'text', id: 'r.role_id' }, pageArgs(q));
}
export async function listAdmins(tx: Tx, scope: Scope, q: URLSearchParams): Promise<Page<AdminRow>> {
  const params: unknown[] = [];
  const where: string[] = [];
  if (!scope.all) where.push('false');   // the admin list is for callers who see everything; a listed scope sees none (fails closed)
  const st = num(q.get('state'), 'state'); if (st !== null) { params.push(st); where.push(`a.state = $${params.length}`); }
  else if (q.get('all') !== 'true') where.push('a.state <> 6604');
  const s = like(q.get('q')); if (s) { params.push(s); where.push(`(a.login_email ilike $${params.length} or a.display_name ilike $${params.length})`); }
  return paged<AdminRow>(tx, { select: `a.admin_id, a.staff_ref, a.login_email, a.display_name, a.role_ref, r.role_key, r.name as role_name, a.state, a.last_login_at,
      jsonb_build_object('all', a.scope_all, 'region_refs', a.scope_region_refs, 'branch_refs', a.scope_branch_refs, 'post_refs', a.scope_post_refs) as scope,
      c.state as credential_state, c.failed_attempts, c.lock_until, c.expires_at as link_expires_at,
      (select ra.valid_from from role_assignment ra where ra.staff_ref = a.staff_ref and ra.state in (4401, 4402) order by ra.valid_from desc limit 1) as role_valid_from`,
    from: `admin a join role r on r.role_id = a.role_ref left join credential c on c.staff_ref = a.staff_ref and c.kind = 2 and c.state in (${CREDENTIAL_STATE.issued}, ${CREDENTIAL_STATE.active}, ${CREDENTIAL_STATE.locked})`,
    where, params, key: 'lower(a.login_email)', keyType: 'text', id: 'a.admin_id' }, pageArgs(q));
}

// ---- staff (ADM-03, ADM-04, S38) ----
/** The WHERE of E59 and its counts. skipState: the counts ignore the status filter, so every tab shows its own number. post_ref: a live assignment at that post. */
function staffFilter(scope: Scope, q: URLSearchParams, skipState: boolean): { where: string[]; params: unknown[] } {
  const params: unknown[] = [];
  const where: string[] = [];
  if (!scope.all) {
    const b = scopeSql(scope, { branch: 's.home_branch_ref' }, params);
    const a = scopeSql(scope, { branch: 'p.branch_ref', post: 'p.post_id' }, params);
    where.push(`(${b} or exists (select 1 from assignment x join post p on p.post_id = x.post_ref where x.staff_ref = s.staff_id and x.state = any(${(params.push(LIVE_ASG), '$' + params.length)}::int[]) and ${a}))`);
  }
  const st = num(q.get('state'), 'state'); if (st !== null && !skipState) { params.push(st); where.push(`s.state = $${params.length}`); }
  const role = q.get('role_key'); if (role) { params.push(role); where.push(`r.role_key = $${params.length}`); }
  const sup = bool(q.get('is_supervisor')); if (sup !== null) { params.push(sup); where.push(`s.is_supervisor = $${params.length}`); }
  const br = uuid(q.get('branch_ref'), 'branch_ref');
  if (br) { params.push(br, LIVE_ASG); where.push(`(s.home_branch_ref = $${params.length - 1} or exists (select 1 from assignment x join post p on p.post_id = x.post_ref where x.staff_ref = s.staff_id and p.branch_ref = $${params.length - 1} and x.state = any($${params.length}::int[])))`); }
  const post = uuid(q.get('post_ref'), 'post_ref');
  if (post) { params.push(post, LIVE_ASG); where.push(`exists (select 1 from assignment x where x.staff_ref = s.staff_id and x.post_ref = $${params.length - 1} and x.state = any($${params.length}::int[]))`); }
  const s = like(q.get('q')); if (s) { params.push(s); where.push(`(s.display_name ilike $${params.length} or s.employee_code ilike $${params.length} or s.phone ilike $${params.length})`); }
  return { where, params };
}
const STAFF_FROM = `staff s left join role_assignment ra on ra.staff_ref = s.staff_id and ra.state in (${ROLE_ASSIGNMENT_STATE.scheduled}, ${ROLE_ASSIGNMENT_STATE.active}) left join role r on r.role_id = ra.role_ref`;
export async function listStaff(tx: Tx, scope: Scope, q: URLSearchParams): Promise<Page<StaffListRow>> {
  const { where, params } = staffFilter(scope, q, false);
  const page = await paged<StaffListRow>(tx, { select: `s.staff_id as staff_ref, s.employee_code, s.display_name, s.phone, s.state, s.is_supervisor, s.onboarding_progress, s.home_branch_ref,
      s.preferred_language, r.role_key, r.name as role_name,
      case when s.is_supervisor then coalesce((select max(a.at) from audit_entry a where a.entity_type = 11 and a.entity_id = s.staff_id and a.changed_fields -> 'is_supervisor' ->> 'new' = 'true'), s.created_at) end as supervisor_since`, from: STAFF_FROM, where, params, key: 's.employee_code', keyType: 'text', id: 's.staff_id' }, pageArgs(q));
  return { ...page, items: page.items.map((r) => ({ ...r, supervisor_since: r.supervisor_since ? new Date(r.supervisor_since).toISOString() : null })) };   // pg hands back a Date
}
/** ADM-03 tab counts: staff per state under the same scope and filters as the list, ignoring its status filter. */
export async function staffCounts(tx: Tx, scope: Scope, q: URLSearchParams): Promise<{ counts: Record<string, number> }> {
  const { where, params } = staffFilter(scope, q, true);
  const r = await tx.query<{ state: number; n: number }>(`select s.state, count(distinct s.staff_id)::int as n from ${STAFF_FROM} ${where.length ? 'where ' + where.join(' and ') : ''} group by s.state order by s.state`, params);
  return { counts: Object.fromEntries(r.rows.map((x) => [String(x.state), x.n])) };
}
export async function getStaffDetail(tx: Tx, caller: Scope, staff_ref: Uuid, now: string): Promise<StaffDetail | null> {
  const s = (await tx.query(`select staff_id as staff_ref, employee_code, legal_name, display_name, phone, email, state, is_supervisor, onboarding_progress, home_branch_ref,
      home_region_ref, reporting_supervisor_ref, preferred_language, join_date::text as join_date, exit_date::text as exit_date from staff where staff_id = $1`, [staff_ref])).rows[0];
  if (!s) return null;
  if (!caller.all) {   // out of scope reads as missing (lld 8)
    const ok = (await tx.query(`select 1 where $4::uuid = any($2::uuid[]) or exists (select 1 from assignment x join post p on p.post_id = x.post_ref where x.staff_ref = $1
        and x.state = any($5::int[]) and (p.branch_ref = any($2::uuid[]) or p.post_id = any($3::uuid[])))`, [staff_ref, caller.branch_refs, caller.post_refs, s.home_branch_ref, LIVE_ASG])).rows.length > 0;
    if (!ok) return null;
  }
  const role = (await tx.query(`select r.role_ref, r.role_key, r.name, r.role_type from (select r.role_id as role_ref, r.role_key, r.name, r.role_type from role_assignment ra join role r on r.role_id = ra.role_ref
      where ra.staff_ref = $1 and ra.state in (${ROLE_ASSIGNMENT_STATE.scheduled}, ${ROLE_ASSIGNMENT_STATE.active}) limit 1) r`, [staff_ref])).rows[0] ?? null;
  const devices = (await tx.query(`select device_id as device_ref, platform, model, app_version, integrity_result, last_seen_at, language, state from device where staff_ref = $1 order by created_at desc, device_id`, [staff_ref])).rows;
  const credentials = (await tx.query(`select credential_id, kind, state, failed_attempts, lock_until, set_at, last_used_at, expires_at from credential where staff_ref = $1 and state in (4001,4002,4003) order by kind`, [staff_ref])).rows;
  const consents = (await tx.query(`select distinct on (purpose) consent_id, purpose, decision, state, language, decided_at, assisted from consent_record where staff_ref = $1 order by purpose, seq desc`, [staff_ref])).rows;
  const kase = (await tx.query(`select case_id, state, submitted_at, reviewed_at from onboarding_case where staff_ref = $1 order by created_at desc limit 1`, [staff_ref])).rows[0] ?? null;
  const assignments = (await tx.query(`select a.assignment_id as assignment_ref, a.post_ref, p.name as post_name, a.schedule_ref, sc.name as schedule_name, a.valid_from::text as valid_from, a.valid_to::text as valid_to, a.state
      from assignment a join post p on p.post_id = a.post_ref join schedule sc on sc.schedule_id = a.schedule_ref where a.staff_ref = $1 and a.state = any($2::int[]) order by a.valid_from, a.assignment_id`, [staff_ref, LIVE_ASG])).rows;
  return { ...s, role, placement: await staffPlacement(tx, staff_ref, now), face_template: await faceTemplateStatus(tx, staff_ref), devices, credentials, consents, onboarding_case: kase, assignments };
}

// ---- onboarding review (ADM-14) ----
export async function listEnrolments(tx: Tx, scope: Scope, q: URLSearchParams): Promise<Page<EnrolmentListRow>> {
  const params: unknown[] = [];
  const where: string[] = [];
  if (!scope.all) where.push('false');
  const st = num(q.get('state'), 'state'); if (st !== null) { params.push(st); where.push(`c.state = $${params.length}`); }
  const s = like(q.get('q')); if (s) { params.push(s); where.push(`(s.display_name ilike $${params.length} or s.employee_code ilike $${params.length})`); }
  // the case has no branch of its own: it is the person's home branch, else the home branch of the one who enrolled them (ADM-14 branch filter and column)
  const br = uuid(q.get('branch_ref'), 'branch_ref'); if (br) { params.push(br); where.push(`coalesce(s.home_branch_ref, eb.home_branch_ref) = $${params.length}`); }
  return paged<EnrolmentListRow>(tx, { select: `c.case_id, c.staff_ref, exists (select 1 from kyc_identifier ki where ki.staff_ref = c.staff_ref and ki.state = 7801) as identifier_recorded, (select ki.name_check_result from kyc_identifier ki where ki.staff_ref = c.staff_ref and ki.state = 7801) as name_check_result, coalesce(s.home_branch_ref, eb.home_branch_ref) as branch_ref, (select b.name from branch b where b.branch_id = coalesce(s.home_branch_ref, eb.home_branch_ref)) as branch_name, s.employee_code, s.display_name, c.state, c.enrolled_via, c.submitted_at, c.gate_result, s.onboarding_progress, s.state as staff_state,
      eb.display_name as enrolled_by_name, k.state as name_check_state,
      coalesce((select jsonb_agg(jsonb_build_object('source', x.source, 'state', x.state, 'result', x.result, 'score', x.score) order by x.source)
        from (select distinct on (kc.source) kc.source, kc.state, kc.result, kc.score from kyc_check kc where kc.case_ref = c.case_id order by kc.source, kc.requested_at desc) x), '[]'::jsonb) as kyc_sources`,
    from: `onboarding_case c join staff s on s.staff_id = c.staff_ref left join staff eb on eb.staff_id = c.enrolled_by
      left join lateral (select kc.state from kyc_check kc where kc.case_ref = c.case_id order by kc.requested_at desc limit 1) k on true`, where, params, key: `coalesce(c.submitted_at, c.created_at)`, keyType: 'timestamptz', id: 'c.case_id', desc: true }, pageArgs(q));
}
export async function getEnrolment(tx: Tx, case_id: Uuid): Promise<EnrolmentDetail | null> {
  const c = (await tx.query(`select c.case_id, c.staff_ref, s.employee_code, s.display_name, s.legal_name, s.phone, s.state as staff_state, s.onboarding_progress, c.state, c.enrolled_by, c.enrolled_via,
      c.approved_role_ref, c.gate_result, c.submitted_at, c.reviewed_by, c.reviewed_at, c.review_note from onboarding_case c join staff s on s.staff_id = c.staff_ref where c.case_id = $1`, [case_id])).rows[0];
  if (!c) return null;
  const documents = (await tx.query(`select document_id, kind, state, media_ref, masked_identifier, captured_at, captured_via, expiry_date::text as expiry_date from document where owner_kind = 1 and owner_ref = $1 order by kind, captured_at, document_id`, [c.staff_ref])).rows;
  const kyc_checks = (await tx.query(`select kyc_check_id, source, state, result, score, masked, attempts, requested_at, checked_at, override_by, override_reason, evidence_ref from kyc_check where case_ref = $1 order by source, requested_at, kyc_check_id`, [case_id])).rows;
  const consent = (await tx.query(`select state, decision, decided_at from consent_record where staff_ref = $1 and purpose = 1 order by seq desc limit 1`, [c.staff_ref])).rows[0] ?? null;
  const ki = (await tx.query(`select name_check_result from kyc_identifier where staff_ref = $1 and state = 7801`, [c.staff_ref])).rows[0];
  return { ...c, documents, kyc_checks, consent_identity: consent, face_template: await faceTemplateStatus(tx, c.staff_ref), identifier_recorded: !!ki, name_check_result: ki?.name_check_result ?? null };
}

/** The ADM-14 tiles: open and decided cases by state code. */
export async function enrolmentCounts(tx: Tx): Promise<EnrolmentCounts> {
  const r = await tx.query<{ state: number; n: number }>('select state, count(*)::int as n from onboarding_case group by state order by state');
  return { counts: Object.fromEntries(r.rows.map((x) => [String(x.state), x.n])) };
}
/** ADM-01 (supervisor mode on the phone): the cases this caller enrolled, newest first, with the reviewer's note. */
export async function listMyEnrolments(tx: Tx, actor: Uuid, q: URLSearchParams): Promise<Page<MyEnrolmentRow>> {
  return paged<MyEnrolmentRow>(tx, { select: `c.case_id, c.staff_ref, s.employee_code, s.display_name, c.state, c.submitted_at, c.reviewed_at, c.review_note`,
    from: 'onboarding_case c join staff s on s.staff_id = c.staff_ref', where: ['c.enrolled_by = $1'], params: [actor], key: 'c.created_at', keyType: 'timestamptz', id: 'c.case_id', desc: true }, pageArgs(q));
}

// ---- ADM-05 "Add person to post": approved, not on leave, free on the schedule that day ----
export async function candidates(tx: Tx, post_ref: Uuid, q: URLSearchParams): Promise<Page<CandidateRow>> {
  const schedule = uuid(q.get('schedule_ref'), 'schedule_ref'), on = date(q.get('on'), 'on');
  if (!schedule) throw new ApiError(422, 'validation_failed', 'schedule_ref is required', { field: 'schedule_ref' });
  if (!on) throw new ApiError(422, 'validation_failed', 'on is required (YYYY-MM-DD)', { field: 'on' });
  void post_ref;
  // E28 refuses a clash by clock time across schedules too (decision 12): so a schedule whose weekly slot meets the target's counts as "busy", not only the target itself.
  const sch = (await tx.query<{ schedule_id: string; days: number[]; start_time: string; end_time: string; crosses_midnight: boolean }>(
    `select schedule_id, days, start_time::text as start_time, end_time::text as end_time, crosses_midnight from schedule`)).rows;
  const target = sch.find((x) => x.schedule_id === schedule);
  const busy = target ? sch.filter((x) => x.schedule_id === schedule || slotsOverlap({ ...x, days: x.days.map(Number) }, { ...target, days: target.days.map(Number) })).map((x) => x.schedule_id) : [schedule];
  return paged<CandidateRow>(tx, { select: `s.staff_id as staff_ref, s.employee_code, s.display_name, r.role_id as role_ref, r.role_key, r.role_type`,
    from: `staff s join role_assignment ra on ra.staff_ref = s.staff_id and ra.state = ${ROLE_ASSIGNMENT_STATE.active} join role r on r.role_id = ra.role_ref and r.role_type is not null`,
    where: [`s.state = 1104`, `exists (select 1 from onboarding_case c where c.staff_ref = s.staff_id and c.state in (4905, 4907))`,
      `not exists (select 1 from assignment a where a.staff_ref = s.staff_id and a.schedule_ref = any($1::uuid[]) and a.state = any($3::int[]) and daterange(a.valid_from, a.valid_to, '[]') @> $2::date)`,
      `not exists (select 1 from leave_request l where l.staff_ref = s.staff_id and l.state = 2803 and $2::date between l.from_date and l.to_date)`],
    params: [busy, on, LIVE_ASG], key: 's.employee_code', keyType: 'text', id: 's.staff_id' }, pageArgs(q));
}

// ---- ADM-16 close checks the preview does not carry: open (unpaired) intervals and whether the day's phones synced after the day ended ----
export async function dayCloseChecks(tx: Tx, branch_ref: Uuid, d: string): Promise<DayCloseChecks | null> {
  if ((await tx.query('select 1 from branch where branch_id = $1', [branch_ref])).rows.length === 0) return null;
  const unpaired = (await tx.query(`select i.interval_id, i.staff_ref, s.display_name as staff_name, i.post_ref, p.name as post_name, i.start_at as in_at
      from work_interval i join staff s on s.staff_id = i.staff_ref join post p on p.post_id = i.post_ref
      where i.branch_ref = $1 and i.work_date = $2::date and i.out_event_ref is null and i.state <> 2104 order by i.start_at, i.interval_id`, [branch_ref, d])).rows;
  const dev = (await tx.query(`with b as (select time_zone from branch where branch_id = $1),
      d as (select distinct e.device_ref from attendance_event e, b where e.branch_ref = $1 and (e.effective_at at time zone b.time_zone)::date = $2::date and e.device_ref is not null)
      select count(*)::int as total, max(dv.last_seen_at) as last_sync_at,
             (count(*) filter (where dv.last_seen_at is null or dv.last_seen_at < (($2::date + 1)::timestamp at time zone b.time_zone)))::int as not_synced_after_day
        from d join device dv on dv.device_id = d.device_ref cross join b group by b.time_zone`, [branch_ref, d])).rows[0] ?? { total: 0, last_sync_at: null, not_synced_after_day: 0 };
  return { branch_ref, date: d, unpaired, devices: dev, overtime_waiting: null };
}

// ---- day close, reports (ADM-16, REP-01) ----
export async function listDayCloses(tx: Tx, scope: Scope, q: URLSearchParams): Promise<Page<DayCloseListRow>> {
  const params: unknown[] = [];
  const where = [scopeSql(scope, { branch: 'd.branch_ref' }, params)];
  const br = uuid(q.get('branch_ref'), 'branch_ref'); if (br) { params.push(br); where.push(`d.branch_ref = $${params.length}`); }
  const st = num(q.get('state'), 'state'); if (st !== null) { params.push(st); where.push(`d.state = $${params.length}`); }
  const from = date(q.get('from'), 'from'); if (from) { params.push(from); where.push(`d.work_date >= $${params.length}::date`); }
  const to = date(q.get('to'), 'to'); if (to) { params.push(to); where.push(`d.work_date <= $${params.length}::date`); }
  return paged<DayCloseListRow>(tx, { select: `d.day_close_id, d.branch_ref, b.name as branch_name, d.work_date::text as date, d.version, d.state, d.closed_at, d.closed_by, d.counts_at_close, d.open_exception_count, d.reopen_note`,
    from: 'day_close d join branch b on b.branch_id = d.branch_ref', where, params, key: `d.work_date::text || lpad(d.version::text, 6, '0')`, keyType: 'text', id: 'd.day_close_id', desc: true }, pageArgs(q));
}
export async function listReportRuns(tx: Tx, scope: Scope, q: URLSearchParams): Promise<Page<ReportRunListRow>> {
  const params: unknown[] = [];
  const where = [scope.all ? 'true' : `(${reportScopeSql(scope, 'r', params)})`];
  const kind = num(q.get('report_kind'), 'report_kind'); if (kind !== null) { params.push(kind); where.push(`r.report_kind = $${params.length}`); }
  const br = uuid(q.get('branch_ref'), 'branch_ref'); if (br) { params.push(br); where.push(`r.scope_kind = 2 and r.scope_ref = $${params.length}`); }
  const st = num(q.get('state'), 'state'); if (st !== null) { params.push(st); where.push(`r.state = $${params.length}`); }
  return paged<ReportRunListRow>(tx, { select: `r.run_id, r.report_kind, r.scope_kind, r.scope_ref, r.period_from::text as period_from, r.period_to::text as period_to, r.row_count,
      r.requested_by, r.requested_at, r.generated_at, r.supersedes_run_ref, r.trigger_kind, r.state`,
    from: 'report_run r', where, params, key: 'r.requested_at', keyType: 'timestamptz', id: 'r.run_id', desc: true }, pageArgs(q));
}

// ---- audit (E30) ----
/** E30 for a supervisor: only the entity types that sit at a post or branch, and only inside the caller's scope. Anything else reads as not found. */
async function auditEntityInScope(tx: Tx, scope: Scope, type: number, id: Uuid): Promise<boolean> {
  if (scope.all) return true;
  const where: Record<number, string> = {   // constants only
    60: 'select branch_id as b, null::uuid as p from branch where branch_id = $1', 61: 'select branch_ref as b, post_id as p from post where post_id = $1',
    18: 'select p.branch_ref as b, a.post_ref as p from assignment a join post p on p.post_id = a.post_ref where a.assignment_id = $1',
    19: 'select p.branch_ref as b, d.post_ref as p from demand d join post p on p.post_id = d.post_ref where d.demand_id = $1',
    42: 'select branch_ref as b, post_ref as p from exception_item where exception_id = $1', 22: 'select branch_ref as b, post_ref as p from correction where correction_id = $1',
    77: 'select p.branch_ref as b, c.post_ref as p from plan_change c join post p on p.post_id = c.post_ref where c.plan_change_id = $1',
  };
  if (type === 11) {
    return (await tx.query(`select 1 from staff s where s.staff_id = $1 and (s.home_branch_ref = any($2::uuid[]) or exists (select 1 from assignment x join post p on p.post_id = x.post_ref
      where x.staff_ref = s.staff_id and x.state = any($4::int[]) and (p.branch_ref = any($2::uuid[]) or p.post_id = any($3::uuid[]))))`, [id, scope.branch_refs, scope.post_refs, LIVE_ASG])).rows.length > 0;
  }
  if (!where[type]) return false;
  const r = (await tx.query<{ b: Uuid | null; p: Uuid | null }>(where[type]!, [id])).rows[0];
  return !!r && ((!!r.b && scope.branch_refs.includes(r.b)) || (!!r.p && scope.post_refs.includes(r.p)));
}
export async function readAudit(tx: Tx, q: URLSearchParams, scope: Scope = { all: true }): Promise<Page<AuditRow>> {
  const type = num(q.get('entity_type'), 'entity_type'), id = uuid(q.get('entity_id'), 'entity_id');
  if (type === null || id === null) throw new ApiError(422, 'validation_failed', 'entity_type and entity_id are required', { field: type === null ? 'entity_type' : 'entity_id' });
  if (!(await auditEntityInScope(tx, scope, type, id))) throw new ApiError(404, 'not_found', 'not found');
  const from = num(q.get('from_seq'), 'from_seq') ?? 0;
  const l = num(q.get('limit'), 'limit') ?? 100;
  if (l < 1 || l > 500) throw new ApiError(422, 'validation_failed', 'limit must be 1 to 500', { field: 'limit' });
  const r = await tx.query(`select seq, at, actor_id, actor_role, via, reason_code, reason_text, from_state, to_state, changed_fields, request_id
      from audit_entry where entity_type = $1 and entity_id = $2 and seq > $3 order by seq limit $4`, [type, id, from, l + 1]);
  const items = r.rows.slice(0, l) as AuditRow[];
  return { items, next_cursor: r.rows.length > l ? String(items[items.length - 1]!.seq) : null };
}

// ---- settings (ADM-13, ADM-19; E36) ----
// state is derived from the dates (rule 6: the dates decide, the stored state is a display cache)
const SETTING_COLS = `s.setting_id, s.key, s.value, s.unit, s.scope_kind, s.branch_ref, s.provenance, s.effective_from, s.effective_to, s.note, s.supersedes_setting_ref, s.created_by, (select st.display_name from staff st where st.staff_id = s.created_by) as created_by_name,
  case when s.effective_to is not null and s.effective_to <= s.effective_from then 6303 when s.effective_from > now() then 6301 when s.effective_to is not null and s.effective_to <= now() then 6303 else 6302 end as state`;
export async function listSettings(tx: Tx, q: URLSearchParams, now: string): Promise<Page<SettingRow>> {
  const params: unknown[] = [now];
  // in force now, or waiting to start (a proposed change): both are what ADM-13 shows
  const where = ['(s.effective_to is null or s.effective_to > $1::timestamptz)', '(s.effective_to is null or s.effective_to > s.effective_from)'];   // a rejected proposal has an empty range
  const br = uuid(q.get('branch_ref'), 'branch_ref'); if (br) { params.push(br); where.push(`(s.branch_ref is null or s.branch_ref = $${params.length})`); }
  const s = like(q.get('q')); if (s) { params.push(s); where.push(`s.key ilike $${params.length}`); }
  return paged<SettingRow>(tx, { select: SETTING_COLS, from: 'setting s', where, params, key: `s.key || coalesce(s.branch_ref::text, '')`, keyType: 'text', id: 'coalesce(s.branch_ref, s.setting_id)' }, pageArgs(q));
}
/** E129: every key ADM-13 can show, whether it is in force now at org scope (a branch row does not count), and why a missing one matters. ready = no required key is missing. */
export async function settingsReadiness(tx: Tx, now: string): Promise<SettingReadiness> {
  const rows = (await tx.query<{ key: string }>(`select distinct key from setting where branch_ref is null and effective_from <= $1::timestamptz and (effective_to is null or effective_to > $1::timestamptz)`, [now])).rows;
  const live = new Set(rows.map((r) => r.key));
  const keys: SettingReadinessRow[] = ALL_SETTING_KEYS.map((key) => {
    const need = settingNeed(key);
    const in_force = live.has(key);
    return { key, need, in_force, writable: need !== 'vendor' && need !== 'not_built', refusal: need === 'vendor' ? 'vendor_only_key' : need === 'not_built' ? 'rule_not_built' : null,
      read_by_a_rule: need !== 'not_built' && need !== 'unread', blocks: !in_force ? (BLOCKS[key] ?? OWNER_DECISION[key] ?? null) : null, off_means: !in_force ? (OPTIONAL_OFF[key] ?? null) : null };
  });
  const missing_required = keys.filter((k) => k.need === 'required' && !k.in_force).map((k) => k.key);
  const missing_owner_decision = keys.filter((k) => k.need === 'owner_decision' && !k.in_force).map((k) => k.key);
  return { ready: missing_required.length === 0 && missing_owner_decision.length === 0, missing_required, missing_owner_decision, keys };
}
/** Every row of one key (in force, scheduled, superseded), newest first: the provenance trail. */
export async function settingHistory(tx: Tx, key: string): Promise<SettingRow[]> {
  return (await tx.query(`select ${SETTING_COLS} from setting s where s.key = $1 order by s.effective_from desc, s.setting_id`, [key])).rows;
}

// ---- consent notices (ADM-19) ----
export async function listNotices(tx: Tx, q: URLSearchParams): Promise<Page<NoticeRow>> {
  const params: unknown[] = [];
  const where: string[] = [];
  const purpose = num(q.get('purpose'), 'purpose'); if (purpose !== null) { params.push(purpose); where.push(`n.purpose = $${params.length}`); }
  const st = num(q.get('state'), 'state'); if (st !== null) { params.push(st); where.push(`n.state = $${params.length}`); }
  return paged<NoticeRow>(tx, { select: `n.notice_id, n.purpose, n.language, n.version, n.body_text, n.data_items, n.retention_statement, n.withdrawal_method, n.grievance_contact,
      n.counsel_reviewed, n.effective_from, n.effective_to, n.created_at, n.state,
      (select count(distinct c.staff_ref)::int from consent_record c where c.notice_ref = n.notice_id and c.state = 2302) as accepted`,
    from: 'consent_notice n', where, params, key: `lpad(n.purpose::text, 2, '0') || n.language || lpad(n.version::text, 6, '0')`, keyType: 'text', id: 'n.notice_id' }, pageArgs(q));
}

// ---- who am I (web shell) and own hours (E08) ----
export async function me(tx: Tx, staff_ref: Uuid, now: string): Promise<MeResponse | null> {
  const a = await loadActor(tx, staff_ref, now);
  if (!a) return null;
  const s = (await tx.query('select display_name from staff where staff_id = $1', [staff_ref])).rows[0];
  return { staff_ref, display_name: s?.display_name ?? '', role_key: a.role_key, permission_keys: [...a.permission_keys].sort(), scope: a.scope };
}
export async function ownHours(tx: Tx, staff_ref: Uuid, from: string, to: string): Promise<HoursResponse> {
  const intervals = (await tx.query(`select i.interval_id, i.work_date::text as work_date, i.start_at, i.end_at, i.worked_minutes, i.post_ref, p.name as post_name, i.schedule_ref,
      i.late_minutes, i.early_leave_minutes, i.state from work_interval i join post p on p.post_id = i.post_ref
      where i.staff_ref = $1 and i.work_date between $2::date and $3::date and i.state <> 2104 order by i.start_at, i.interval_id`, [staff_ref, from, to])).rows;
  const events = (await tx.query(`select e.event_id, e.direction, e.effective_at, e.post_ref, e.state, e.offline from attendance_event e join post p on p.post_id = e.post_ref
      join branch b on b.branch_id = e.branch_ref where e.staff_ref = $1 and (e.effective_at at time zone b.time_zone)::date between $2::date and $3::date order by e.effective_at, e.event_id`, [staff_ref, from, to])).rows;
  return { staff_ref, from, to, total_minutes: intervals.reduce((n, i) => n + (i.worked_minutes ?? 0), 0), intervals, events };
}
export type { PageArgs };

// ---- the phone contract (owner default): E01 and E51 answer with the device settings and a staff card ----
const DEVICE_KEYS = ['pin_length', 'sync_batch_max', 'sync_backoff', 'pin_max_failures'] as const;
export async function phoneBundle(tx: Tx, staff_ref: Uuid, at: string): Promise<{ device_settings: DeviceSettings; staff: StaffCard }> {
  // shortcut: org-scope rows only (one org per database); a branch override for a phone setting is not read.
  const rows = (await tx.query(`select distinct on (key) key, value from setting where key = any($1::text[]) and branch_ref is null
      and effective_from <= $2::timestamptz and (effective_to is null or effective_to > $2::timestamptz) order by key, effective_from desc`, [DEVICE_KEYS, at])).rows;
  const v = new Map<string, unknown>(rows.map((r) => [r.key, r.value]));
  const int = (k: string) => (typeof v.get(k) === 'number' && Number.isSafeInteger(v.get(k)) ? (v.get(k) as number) : null);
  const back = v.get('sync_backoff');
  const s = (await tx.query(`select s.display_name, s.is_supervisor, s.preferred_language,
      coalesce(hb.name, (select b.name from assignment a join post p on p.post_id = a.post_ref join branch b on b.branch_id = p.branch_ref where a.staff_ref = s.staff_id and a.state = any($2::int[]) order by a.valid_from limit 1)) as branch_name
      from staff s left join branch hb on hb.branch_id = s.home_branch_ref where s.staff_id = $1`, [staff_ref, LIVE_ASG])).rows[0];
  const role = await identityPort.staffRole(tx, staff_ref, at);
  return {
    device_settings: { pin_length: int('pin_length'), sync_batch_max: int('sync_batch_max'), pin_max_failures: int('pin_max_failures'),
      sync_backoff: Array.isArray(back) && back.every((n) => Number.isSafeInteger(n)) ? (back as number[]) : null },
    staff: { staff_ref, display_name: s?.display_name ?? '', role: role?.role_key ?? null, is_supervisor: s?.is_supervisor ?? false, preferred_language: s?.preferred_language ?? null, branch_name: s?.branch_name ?? null },
  };
}

/** The enrolled face image of a staff member: the selfie of the newest live template. null: none. */
export async function faceImageRef(tx: Tx, staff_ref: Uuid): Promise<Uuid | null> {
  return (await tx.query<{ m: Uuid }>(`select selfie_media_ref as m from face_template where staff_ref = $1 and state in (2601, 2602, 2603) order by enrolled_at desc limit 1`, [staff_ref])).rows[0]?.m ?? null;
}
