// SQL of the identity module. Other modules never import this file (rule 3); they call index.ts.
// Tables written here: staff, role, consent_record, admin (C01 0001, 0008), role_assignment, consent_notice, credential, device (C01 0007)
// and session (C01 0008 section 10), all C03's schema requests.
import { roleVersionInForce } from './roleversion';
import { appendAudit } from '../platform/audit';
import {
  ADMIN_STATE, ASSIGNMENT_STATE, ATTENDANCE_EVENT_STATE as EV, CONSENT_NOTICE_STATE as CN, CONSENT_RECORD_STATE as CR,
  CREDENTIAL_KIND, CREDENTIAL_STATE as CRED, DIRECTION, ROLE_ASSIGNMENT_STATE as RA, ROLE_STATE as RO, SETTING_SCOPE, STAFF_STATE as ST, placeOf,
} from '../../shared/state-codes';
import { canMove, scopeKindFor, type MoveTable } from './rules';
import type { Actor, By, ConsentRow, FlagHistory, Instant, NoticeRef, Placement, Reason, RoleInfo, Scope, StaffRow, Tx, Uuid } from './types';

// Table and id column are constants, never user input.
const ID_COL = {
  staff: 'staff_id', role: 'role_id', role_assignment: 'role_assignment_id', consent_record: 'consent_id', consent_notice: 'notice_id',
  admin: 'admin_id', credential: 'credential_id', device: 'device_id', session: 'session_id',
} as const;
/** An instant column as an RFC 3339 UTC string (E4), whatever the driver's type parser does. */
const iso = (col: string) => `to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
export type OwnTable = keyof typeof ID_COL;

export type MoveResult = { ok: true; from: number } | { ok: false; code: 'not_found' | 'illegal_move' };

/** The one door for a state change: lock the row, check the move table, set the state cache, write the history row in the same transaction (E5). */
export async function moveState(tx: Tx, by: By, table: OwnTable, moves: MoveTable, id: Uuid, to: number, reason: Reason, request_id: Uuid | null = null): Promise<MoveResult> {
  const col = ID_COL[table];
  const r = await tx.query<{ state: number }>(`select state from ${table} where ${col} = $1 for update`, [id]);
  const row = r.rows[0];
  if (!row) return { ok: false, code: 'not_found' };
  if (!canMove(moves, row.state, to)) return { ok: false, code: 'illegal_move' };
  await tx.query(`update ${table} set state = $2 where ${col} = $1`, [id, to]);
  await appendAudit(tx, {
    entity_type: placeOf(to), entity_id: id, actor_id: by.actor_id, actor_role: by.actor_role, via: by.via, at: by.at,
    reason_code: reason.code, reason_text: reason.text, from_state: row.state, to_state: to, request_id,
  });
  return { ok: true, from: row.state };
}

/** History row for a row born in `state`. */
export const auditBorn = (tx: Tx, by: By, id: Uuid, state: number, reason: Reason, request_id: Uuid | null = null) =>
  appendAudit(tx, {
    entity_type: placeOf(state), entity_id: id, actor_id: by.actor_id, actor_role: by.actor_role, via: by.via, at: by.at,
    reason_code: reason.code, reason_text: reason.text, from_state: null, to_state: state, request_id,
  });

// ---- reads ----
export async function getStaff(tx: Tx, staff_ref: Uuid): Promise<StaffRow | null> {
  const r = await tx.query<StaffRow>(
    `select staff_id as staff_ref, state, legal_name, display_name, phone, is_supervisor, onboarding_progress from staff where staff_id = $1`, [staff_ref]);
  return r.rows[0] ?? null;
}

export async function getRole(tx: Tx, role_ref: Uuid): Promise<(RoleInfo & { state: number }) | null> {
  const r = await tx.query<RoleInfo & { state: number }>(
    `select role_id as role_ref, role_key, role_type, face_required, state from role where role_id = $1`, [role_ref]);
  return r.rows[0] ?? null;
}

/** The role a staff member holds at `at`: the active assignment whose window covers it. The assignment names one version of a role; a newer version of the same key (published by the
 *  owner, e.g. a mobile role made post-bound) is the one in force, so the person follows it without a new grant. A version changing between field and web is not followed. */
export async function staffRole(tx: Tx, staff_ref: Uuid, at: Instant): Promise<RoleInfo | null> {
  const r = await tx.query<RoleInfo>(
    `select coalesce(cur.role_id, r.role_id) as role_ref, r.role_key, coalesce(cur.role_type, r.role_type) as role_type, coalesce(cur.face_required, r.face_required) as face_required
       from role_assignment ra join role r on r.role_id = ra.role_ref
       ${roleVersionInForce(['role_type', 'face_required'], '$2::timestamptz')}
      where ra.staff_ref = $1 and ra.state = $3 and ra.valid_from <= $2 and (ra.valid_to is null or ra.valid_to > $2)
      limit 1`, [staff_ref, at, RA.active]);
  return r.rows[0] ?? null;
}

export async function deviceState(tx: Tx, device_ref: Uuid): Promise<number | null> {
  return (await tx.query<{ state: number }>(`select state from device where device_id = $1`, [device_ref])).rows[0]?.state ?? null;
}

const CONSENT_COLS = 'consent_id, staff_ref, purpose, notice_ref, language, decision, state';
/** The live decided row for a staff member and purpose. Older decided rows are 2305, so there is at most one. */
export async function currentConsent(tx: Tx, staff_ref: Uuid, purpose: number): Promise<ConsentRow | null> {
  const r = await tx.query<ConsentRow>(
    `select ${CONSENT_COLS} from consent_record where staff_ref = $1 and purpose = $2 and state = any($3::int[]) order by seq desc limit 1`,
    [staff_ref, purpose, [CR.granted, CR.declined, CR.withdrawn]]);
  return r.rows[0] ?? null;
}
export async function consentByRequest(tx: Tx, request_id: Uuid): Promise<ConsentRow | null> {
  return (await tx.query<ConsentRow>(`select ${CONSENT_COLS} from consent_record where request_id = $1`, [request_id])).rows[0] ?? null;
}
export async function noticeRef(tx: Tx, notice_id: Uuid): Promise<NoticeRef | null> {
  return (await tx.query<NoticeRef>(`select notice_id, purpose, language, state from consent_notice where notice_id = $1`, [notice_id])).rows[0] ?? null;
}
export async function liveNoticeId(tx: Tx, purpose: number, language: string): Promise<Uuid | null> {
  return (await tx.query<{ notice_id: Uuid }>(
    `select notice_id from consent_notice where purpose = $1 and language = $2 and state = $3`, [purpose, language, CN.approved_live])).rows[0]?.notice_id ?? null;
}

/** Boolean setting in force at `at`, branch-free (org scope). null = unset (rule 6: no silent default).
 *  The dates pick the row (rule 11 item 9); state is a display cache and is not read. */
export async function settingBool(tx: Tx, key: string, at: Instant): Promise<boolean | null> {
  const r = await tx.query<{ value: unknown }>(
    `select value from setting
      where key = $1 and scope_kind = $3 and effective_from <= $2 and (effective_to is null or effective_to > $2)
      order by effective_from desc limit 1`, [key, at, SETTING_SCOPE.org]);
  const v = r.rows[0]?.value;
  return typeof v === 'boolean' ? v : null;
}
/** Integer setting in force at `at` (org scope). null = unset. Same date rule as settingBool. */
export async function settingInt(tx: Tx, key: string, at: Instant): Promise<number | null> {
  const r = await tx.query<{ value: unknown }>(
    `select value from setting
      where key = $1 and scope_kind = $3 and effective_from <= $2 and (effective_to is null or effective_to > $2)
      order by effective_from desc limit 1`, [key, at, SETTING_SCOPE.org]);
  const v = r.rows[0]?.value;
  return typeof v === 'number' && Number.isInteger(v) ? v : null;
}

export async function activeOwners(tx: Tx): Promise<number> {
  return (await tx.query<{ n: number }>(
    `select count(*)::int as n from role_assignment ra join role r on r.role_id = ra.role_ref where r.role_key = 'owner' and ra.state = $1`, [RA.active])).rows[0]!.n;
}

// ---- who is calling ----
/**
 * K03 scope rule (C03 owns it; DECISIONS 7). DEFAULT for Mohan to confirm: the feed is the staff member's invited (6601) or active (6602)
 * admin row, so a supervisor who works only on the phone and never sets a web password still has a scope. Suspended (6603) and removed: none.
 * The row holds scope_all, or three lists (C01 0008). On load:
 *   branch_refs = the listed branches, plus every branch of a listed region or of any region below it (parent_region_ref, any depth);
 *   post_refs   = every post of those branches, plus the listed posts. A listed post does NOT add its branch.
 * Branch and post states are not filtered: scope also guards reads of history at a closed post.
 * No such admin row, or empty lists: empty scope, so every scoped call is 404 (fails closed). A self role also gets empty lists.
 * The wire Scope stays { all } | { branch_refs, post_refs } (rule 11 item 5); regions never reach the wire.
 */
export async function scopeFor(tx: Tx, staff_ref: Uuid, role_key: string): Promise<Scope> {
  const kind = scopeKindFor(role_key);
  if (kind === 'all') return { all: true };
  const none: Scope = { all: false, branch_refs: [], post_refs: [] };
  if (kind === 'self') return none;
  const a = (await tx.query<{ scope_all: boolean; scope_region_refs: Uuid[]; scope_branch_refs: Uuid[]; scope_post_refs: Uuid[] }>(
    `select scope_all, scope_region_refs, scope_branch_refs, scope_post_refs from admin where staff_ref = $1 and state = any($2::int[])`,
    [staff_ref, [ADMIN_STATE.invited, ADMIN_STATE.active]])).rows[0];
  if (!a) return none;
  if (a.scope_all) return { all: true };
  const r = await tx.query<{ branch_refs: Uuid[]; post_refs: Uuid[] }>(
    `with recursive reg as (
       select region_id from region where region_id = any($1::uuid[])
       union select c.region_id from region c join reg on c.parent_region_ref = reg.region_id),
     br as (
       select branch_id from branch where branch_id = any($2::uuid[]) or region_ref in (select region_id from reg))
     select coalesce((select array_agg(branch_id order by branch_id) from br), '{}') as branch_refs,
            coalesce((select array_agg(distinct post_id order by post_id) from post
                       where branch_ref in (select branch_id from br) or post_id = any($3::uuid[])), '{}') as post_refs`,
    [a.scope_region_refs, a.scope_branch_refs, a.scope_post_refs]);
  return { all: false, branch_refs: r.rows[0]!.branch_refs, post_refs: r.rows[0]!.post_refs };
}

/** A staff member is in a listed scope when their home branch is in it, a live assignment is at a post in it, the caller is the reporting supervisor, or the caller's is the latest, still-open enrolment of them. */
export async function staffInScope(tx: Tx, caller: Actor, staff_ref: Uuid): Promise<boolean> {
  const s = caller.scope;
  if (s.all) return true;
  if (scopeKindFor(caller.role_key) === 'self') return staff_ref === caller.staff_ref;
  const r = await tx.query<{ ok: boolean }>(
    `select exists (select 1 from staff where staff_id = $1 and (home_branch_ref = any($2::uuid[]) or reporting_supervisor_ref = $4))
         or exists (select 1 from (select enrolled_by, state from onboarding_case where staff_ref = $1 order by created_at desc limit 1) c where c.enrolled_by = $4 and c.state = any($6::int[]))
         or exists (select 1 from assignment where staff_ref = $1 and post_ref = any($3::uuid[]) and state = any($5::int[])) as ok`,
    [staff_ref, s.branch_refs, s.post_refs, caller.staff_ref, [ASSIGNMENT_STATE.proposed, ASSIGNMENT_STATE.confirmed], [4901, 4902, 4903, 4905]]);   // 6: the caller's latest case is still open (collecting, submitted, sent back, gate met)
  return r.rows[0]!.ok;
}

// ---- K10: where a staff member is now (C03 owns these definitions; nothing caches them, C01 0008 dropped the cache columns) ----
/**
 * At instant `at`, in the time zone of the branch concerned:
 *   inactive        staff state is not active (1104): no current post; current branch = home branch.
 *   open_punch      the latest punch (2002, 2003 or 2004) is an in, break start or break end, made today, or yesterday on a schedule
 *                   that crosses midnight: current post = that punch's post (where the person is, also off plan).
 *   scheduled       else a live assignment (1801, 1802) covers today and its schedule runs today: that post (earliest start first).
 *   no_shift_today  else: no current post; current branch = home branch.
 * Current branch = the current post's branch, else the home branch, else null.
 * Last active = the latest of: any punch's occurred_at, any credential's last_used_at, any device's last_seen_at (null if none).
 * shortcut: a night shift that started two days ago and still has no out shows no_shift_today; the missed-punch exception covers it.
 */
export async function staffPlacement(tx: Tx, staff_ref: Uuid, at: Instant): Promise<Placement | null> {
  const s = (await tx.query<{ state: number; home_branch_ref: Uuid | null; last_active_at: Instant | null }>(
    `select s.state, s.home_branch_ref,
            ${iso(`greatest((select max(occurred_at) from attendance_event where staff_ref = s.staff_id and occurred_at <= $2),
                            (select max(last_used_at) from credential where staff_ref = s.staff_id),
                            (select max(last_seen_at) from device where staff_ref = s.staff_id))`)} as last_active_at
       from staff s where s.staff_id = $1`, [staff_ref, at])).rows[0];
  if (!s) return null;
  const out = (basis: Placement['basis'], post: { post_ref: Uuid; branch_ref: Uuid } | null): Placement => ({
    staff_ref, basis, current_post_ref: post?.post_ref ?? null, current_branch_ref: post?.branch_ref ?? s.home_branch_ref, last_active_at: s.last_active_at,
  });
  if (s.state !== ST.active) return out('inactive', null);
  const punch = (await tx.query<{ post_ref: Uuid; branch_ref: Uuid; open: boolean }>(
    `select e.post_ref, e.branch_ref,
            e.direction <> $4 and ((e.occurred_at at time zone b.time_zone)::date = ($2::timestamptz at time zone b.time_zone)::date
              or (coalesce(sc.crosses_midnight, false)
                  and (e.occurred_at at time zone b.time_zone)::date = ($2::timestamptz at time zone b.time_zone)::date - 1)) as open
       from attendance_event e join branch b on b.branch_id = e.branch_ref left join schedule sc on sc.schedule_id = e.schedule_ref
      where e.staff_ref = $1 and e.state = any($3::int[]) and e.occurred_at <= $2
      order by e.occurred_at desc limit 1`,
    [staff_ref, at, [EV.received, EV.pending_approval, EV.accepted], DIRECTION.out])).rows[0];
  if (punch?.open) return out('open_punch', punch);
  const plan = (await tx.query<{ post_ref: Uuid; branch_ref: Uuid }>(
    `select a.post_ref, p.branch_ref
       from assignment a join post p on p.post_id = a.post_ref join branch b on b.branch_id = p.branch_ref
       join schedule sc on sc.schedule_id = a.schedule_ref
      where a.staff_ref = $1 and a.state = any($3::int[])
        and a.valid_from <= ($2::timestamptz at time zone b.time_zone)::date
        and (a.valid_to is null or a.valid_to >= ($2::timestamptz at time zone b.time_zone)::date)
        and extract(isodow from ($2::timestamptz at time zone b.time_zone))::smallint = any(sc.days)
      order by sc.start_time, a.assignment_id limit 1`,
    [staff_ref, at, [ASSIGNMENT_STATE.proposed, ASSIGNMENT_STATE.confirmed]])).rows[0];
  return plan ? out('scheduled', plan) : out('no_shift_today', null);
}

// ---- K23: the is_supervisor flag, from audit_entry ----
/** Every change is an audit row on the staff entity with changed_fields.is_supervisor {old, new}; createStaff writes the first (old null).
 *  since / changed_by = the latest change to the current value. With no such row (staff made before this rule), the staff row's created_at / created_by. */
export async function supervisorFlagHistory(tx: Tx, staff_ref: Uuid): Promise<FlagHistory | null> {
  const s = (await tx.query<{ is_supervisor: boolean; created_at: Instant; created_by: Uuid }>(
    `select is_supervisor, ${iso('created_at')} as created_at, created_by from staff where staff_id = $1`, [staff_ref])).rows[0];
  if (!s) return null;
  const r = await tx.query<{ at: Instant; actor_id: Uuid; actor_role: string; old: boolean | null; new: boolean; reason_text: string | null }>(
    `select ${iso('at')} as at, actor_id, actor_role, (changed_fields -> 'is_supervisor' ->> 'old')::boolean as old,
            (changed_fields -> 'is_supervisor' ->> 'new')::boolean as new, reason_text
       from audit_entry where entity_type = $2 and entity_id = $1 and changed_fields ? 'is_supervisor' order by seq`,
    [staff_ref, placeOf(ST.active)]);
  const last = [...r.rows].reverse().find((x) => x.new === s.is_supervisor);
  return { is_supervisor: s.is_supervisor, since: last?.at ?? s.created_at, changed_by: last?.actor_id ?? s.created_by, changes: r.rows };
}

// ---- admin rows and web sign-in (K04, K05) ----
export interface AdminRow { admin_id: Uuid; staff_ref: Uuid; login_email: string; role_ref: Uuid; role_key: string; state: number }
const ADMIN_COLS = `a.admin_id, a.staff_ref, a.login_email, a.role_ref, r.role_key, a.state`;
/** The staff member's live admin row (invited, active or suspended), at most one (C01 0008 admin_staff_live_uq). */
export async function liveAdminOf(tx: Tx, staff_ref: Uuid): Promise<AdminRow | null> {
  return (await tx.query<AdminRow>(`select ${ADMIN_COLS} from admin a join role r on r.role_id = a.role_ref
     where a.staff_ref = $1 and a.state = any($2::int[]) for update of a`,
    [staff_ref, [ADMIN_STATE.invited, ADMIN_STATE.active, ADMIN_STATE.suspended]])).rows[0] ?? null;
}
export async function adminById(tx: Tx, admin_id: Uuid): Promise<AdminRow | null> {
  return (await tx.query<AdminRow>(`select ${ADMIN_COLS} from admin a join role r on r.role_id = a.role_ref where a.admin_id = $1 for update of a`, [admin_id])).rows[0] ?? null;
}
export async function adminByEmail(tx: Tx, login_email: string): Promise<AdminRow | null> {
  return (await tx.query<AdminRow>(`select ${ADMIN_COLS} from admin a join role r on r.role_id = a.role_ref
     where a.login_email = $1 and a.state <> $2 for update of a`, [login_email, ADMIN_STATE.removed])).rows[0] ?? null;
}
export interface WebCredential { credential_id: Uuid; staff_ref: Uuid; secret_hash: string; failed_attempts: number; expired: boolean; state: number }
/** The live row of one credential kind (issued, active or locked) of a staff member, locked for update. */
export async function liveCredential(tx: Tx, staff_ref: Uuid, kind: number, at: Instant): Promise<WebCredential | null> {
  return (await tx.query<WebCredential>(
    `select credential_id, staff_ref, secret_hash, failed_attempts, coalesce(expires_at <= $3, false) as expired, state from credential
      where staff_ref = $1 and kind = $2 and state = any($4::int[]) for update`,
    [staff_ref, kind, at, [CRED.issued, CRED.active, CRED.locked]])).rows[0] ?? null;
}
/** The live web sign-in row of a staff member (issued, active or locked), locked for update. */
export const liveWebCredential = (tx: Tx, staff_ref: Uuid, at: Instant) => liveCredential(tx, staff_ref, CREDENTIAL_KIND.web_sign_in, at);
/** Every id exists? Returns the first missing kind, or null. Scope lists have no foreign key (C01 0008), so this is the check. */
export async function missingScopeRef(tx: Tx, s: { region_refs: Uuid[]; branch_refs: Uuid[]; post_refs: Uuid[] }): Promise<'region' | 'branch' | 'post' | null> {
  const r = (await tx.query<{ rg: number; br: number; po: number }>(
    `select (select count(*) from region where region_id = any($1::uuid[]))::int as rg, (select count(*) from branch where branch_id = any($2::uuid[]))::int as br,
            (select count(*) from post where post_id = any($3::uuid[]))::int as po`, [s.region_refs, s.branch_refs, s.post_refs])).rows[0]!;
  return r.rg !== s.region_refs.length ? 'region' : r.br !== s.branch_refs.length ? 'branch' : r.po !== s.post_refs.length ? 'post' : null;
}

// ---- places (C09 Ports.places, the scope checks of staff-keyed and post-keyed items; C09 decision 5) ----
/** The branch of a post (config read). */
export async function postBranch(tx: Tx, post_ref: Uuid): Promise<{ branch_ref: Uuid } | null> {
  return (await tx.query<{ branch_ref: Uuid }>('select branch_ref from post where post_id = $1', [post_ref])).rows[0] ?? null;
}
/** A staff member's places: the home branch, and the posts (with their branches) of live assignments (1801, 1802). Null = no such staff. */
export async function staffPlaces(tx: Tx, staff_ref: Uuid): Promise<{ branch_refs: Uuid[]; post_refs: Uuid[] } | null> {
  const x = (await tx.query<{ home: Uuid | null; posts: Uuid[]; branches: Uuid[] }>(
    `select s.home_branch_ref as home,
            coalesce(array_agg(distinct a.post_ref) filter (where a.post_ref is not null), '{}') as posts,
            coalesce(array_agg(distinct p.branch_ref) filter (where p.branch_ref is not null), '{}') as branches
       from staff s left join assignment a on a.staff_ref = s.staff_id and a.state = any($2::int[])
       left join post p on p.post_id = a.post_ref where s.staff_id = $1 group by s.staff_id`,
    [staff_ref, [ASSIGNMENT_STATE.proposed, ASSIGNMENT_STATE.confirmed]])).rows[0];
  return x ? { branch_refs: [...new Set([...(x.home ? [x.home] : []), ...x.branches])], post_refs: x.posts } : null;
}

/**
 * Resolve the caller. Null = no usable role now (suspended, exited, purged, or no active assignment covering `now`).
 * The permission set comes from the role key's current active version, so a permission change reaches holders without a re-grant.
 */
export async function loadActor(tx: Tx, staff_ref: Uuid, now: Instant): Promise<Actor | null> {
  const r = await tx.query<{ role_key: string; permission_keys: string[] }>(
    `select r0.role_key, coalesce(r1.permission_keys, r0.permission_keys) as permission_keys
       from role_assignment ra
       join role r0 on r0.role_id = ra.role_ref
       left join role r1 on r1.role_key = r0.role_key and r1.state = $3
       join staff s on s.staff_id = ra.staff_ref
      where ra.staff_ref = $1 and ra.state = $4 and ra.valid_from <= $2 and (ra.valid_to is null or ra.valid_to > $2)
        and s.state <> all($5::int[])
      limit 1`,
    [staff_ref, now, RO.active, RA.active, [ST.suspended, ST.exited, ST.purged]]);
  const row = r.rows[0];
  if (!row) return null;
  return { staff_ref, role_key: row.role_key, permission_keys: new Set(row.permission_keys), scope: await scopeFor(tx, staff_ref, row.role_key) };
}
