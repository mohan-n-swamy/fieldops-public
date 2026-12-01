// Reads only (SELECT; every module role is in fo_reader). No INSERT, no UPDATE, no row lock: C11 owns no table.
// Columns are C01 schema.ts names. Writes go through Deps.dayledger (C07) and Deps.attendance (C06).
import { OPEN_EXCEPTION_STATES } from './actions';
import { ATTENDANCE_EVENT_STATE as EV, DIRECTION, EXCEPTION_ITEM_STATE, placeOf } from '../../../shared/state-codes';
import { fail, toEscalationRule } from './rules';
import type { EscalationRule, EventRow, ExceptionRow, Fail, Principal, Tx, Uuid } from './types';

export interface QueueFilter { kind?: number; state?: number; post_ref?: Uuid; branch_ref?: Uuid; cursor?: string; limit?: number }
export interface QueuePage { items: ExceptionRow[]; next_cursor: string | null }

const MAX_PAGE = 100;      // technical cap, not a product value
const DEFAULT_PAGE = 50;   // technical default for paging only
const ISO = `'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'`;
const EXC_COLS = `exception_id, kind, severity, staff_ref, branch_ref, post_ref, schedule_ref, source_ref, assigned_to, resolution, state,
       to_char(raised_at at time zone 'UTC', ${ISO}) as raised_at,
       case when due_by is null then null else to_char(due_by at time zone 'UTC', ${ISO}) end as due_by`;

// Order: act_now first, then soonest due (no due last), then oldest, then id. Keyset paging on that order.
export const QUEUE_SQL = `
select ${EXC_COLS},
       (select e.direction from attendance_event e where e.event_id = exception_item.source_ref and exception_item.kind in (1, 4, 5)) as direction,
       case when due_by is null then 'infinity' else to_char(due_by at time zone 'UTC', ${ISO}) end as due_key
  from exception_item
 where state = any($1::int[])
   and ($2::boolean or post_ref = any($3::uuid[]) or branch_ref = any($4::uuid[]))
   and ($5::smallint is null or kind = $5::smallint)
   and ($6::uuid is null or post_ref = $6::uuid)
   and ($7::uuid is null or branch_ref = $7::uuid)
   and ($8::int is null or (-severity, coalesce(due_by, 'infinity'::timestamptz), raised_at, exception_id)
                           > ($8::int, $9::timestamptz, $10::timestamptz, $11::uuid))
 order by severity desc, coalesce(due_by, 'infinity'::timestamptz) asc, raised_at asc, exception_id asc
 limit $12::int`;

interface Cur { s: number; d: string; r: string; i: string }
export const encodeCursor = (c: Cur) => Buffer.from(JSON.stringify(c)).toString('base64url');
export function decodeCursor(s: string): Cur | null {
  try {
    const c = JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));
    return typeof c.s === 'number' && typeof c.d === 'string' && typeof c.r === 'string' && typeof c.i === 'string' ? c : null;
  } catch { return null; }
}

export function buildQueueQuery(p: Principal, f: QueueFilter): { sql: string; params: unknown[]; limit: number } | Fail {
  const limit = Math.min(Math.max(Math.trunc(f.limit ?? DEFAULT_PAGE), 1), MAX_PAGE);
  let cur: Cur | null = null;
  if (f.cursor) { cur = decodeCursor(f.cursor); if (!cur) return fail(422, 'bad_cursor', 'cursor is not valid'); }
  const states = f.state ? [f.state] : [...OPEN_EXCEPTION_STATES];
  const s = p.scope;
  return {
    sql: QUEUE_SQL, limit,
    params: [states, s.all, s.all ? [] : s.post_refs, s.all ? [] : s.branch_refs, f.kind ?? null, f.post_ref ?? null, f.branch_ref ?? null,
      cur ? cur.s : null, cur?.d ?? null, cur?.r ?? null, cur?.i ?? null, limit + 1],
  };
}

export async function exceptionById(tx: Tx, id: Uuid): Promise<(ExceptionRow & { resolution_note: string | null }) | null> {
  return (await tx.query<ExceptionRow & { resolution_note: string | null }>(
    `select ${EXC_COLS}, resolution_note from exception_item where exception_id = $1`, [id])).rows[0] ?? null;
}

// The source event shown on E17 (kinds whose source_ref is an attendance_event).
export async function eventDetail(tx: Tx, id: Uuid): Promise<Record<string, unknown> | null> {
  return (await tx.query<Record<string, unknown>>(
    `select event_id, staff_ref, origin, direction, branch_ref, post_ref, schedule_ref, state, check_result, check_reasons,
            geo_inside, geo_trust, geo_distance_m, geo_radius_m, face_score, face_liveness, selfie_media_ref, clock_skew,
            to_char(effective_at at time zone 'UTC', ${ISO}) as effective_at, to_char(occurred_at at time zone 'UTC', ${ISO}) as occurred_at
       from attendance_event where event_id = $1`, [id])).rows[0] ?? null;
}

export async function eventById(tx: Tx, id: Uuid): Promise<EventRow | null> {
  return (await tx.query<EventRow>(
    `select event_id, staff_ref, direction, branch_ref, post_ref, schedule_ref, state,
            to_char(effective_at at time zone 'UTC', ${ISO}) as effective_at
       from attendance_event where event_id = $1`, [id])).rows[0] ?? null;
}

/** The person already has a check-in (direction 1) for the shift and work date that is received, held or accepted. A null schedule matches any shift. */
export async function liveCheckInOn(tx: Tx, a: { staff_ref: Uuid; work_date: string; schedule_ref: Uuid | null }): Promise<boolean> {
  return (await tx.query(
    `select 1 from attendance_event e join branch b on b.branch_id = e.branch_ref
      where e.staff_ref = $1 and e.direction = ${DIRECTION.in} and e.state in (${EV.received}, ${EV.pending_approval}, ${EV.accepted}) and (e.effective_at at time zone b.time_zone)::date = $2::date
        and ($3::uuid is null or e.schedule_ref is not distinct from $3::uuid) limit 1`, [a.staff_ref, a.work_date, a.schedule_ref])).rows.length > 0;
}

/** Late-login item: the same question for the item's staff, shift and work date. */
export async function liveCheckIn(tx: Tx, exception_id: Uuid): Promise<boolean> {
  const x = (await tx.query<{ staff_ref: Uuid; work_date: string | null; schedule_ref: Uuid | null }>(
    `select staff_ref, work_date::text as work_date, schedule_ref from exception_item where exception_id = $1`, [exception_id])).rows[0];
  return !!x && x.work_date !== null && liveCheckInOn(tx, { staff_ref: x.staff_ref, work_date: x.work_date, schedule_ref: x.schedule_ref });
}

export async function postBranch(tx: Tx, post_ref: Uuid): Promise<Uuid | null> {
  return (await tx.query<{ branch_ref: Uuid }>(`select branch_ref from post where post_id = $1`, [post_ref])).rows[0]?.branch_ref ?? null;
}

export async function exceptionHistory(tx: Tx, id: Uuid): Promise<unknown[]> {
  return (await tx.query(
    `select seq, at, actor_id, actor_role, via, reason_code, reason_text, from_state, to_state
       from audit_entry where entity_type = $2 and entity_id = $1 order by seq`, [id, placeOf(EXCEPTION_ITEM_STATE.raised)])).rows;
}

// ---- K02 escalation reads ----
export const ESCALATION_BATCH = 200;   // technical batch size of one job run, not a product value
export interface EscalationCandidate { exception_id: Uuid; branch_ref: Uuid | null; state: number; raised_at: string; due_by: string | null }
/** Items still open below escalation (4201 raised, 4202 open), oldest first. */
export async function escalationCandidates(tx: Tx): Promise<EscalationCandidate[]> {
  return (await tx.query<EscalationCandidate>(
    `select exception_id, branch_ref, state, to_char(raised_at at time zone 'UTC', ${ISO}) as raised_at,
            case when due_by is null then null else to_char(due_by at time zone 'UTC', ${ISO}) end as due_by
       from exception_item where state in ($1, $2) order by raised_at, exception_id limit $3`,
    [EXCEPTION_ITEM_STATE.raised, EXCEPTION_ITEM_STATE.open, ESCALATION_BATCH])).rows;
}
/** The two K02 settings in force at `at` for the branch (a branch row beats the org row; the dates pick the row, rule 11 item 9). */
export async function readEscalationRule(tx: Tx, a: { branch_ref: Uuid | null; at: string }): Promise<EscalationRule | null> {
  if (!a.branch_ref) return null;
  const r = await tx.query<{ key: string; value: unknown }>(
    `select distinct on (s.key) s.key, s.value from setting s join branch b on b.org_ref = s.org_ref and b.branch_id = $1
      where s.key in ('exception_escalate_after_min', 'exception_escalate_to_role') and (s.branch_ref is null or s.branch_ref = $1)
        and s.effective_from <= $2::timestamptz and (s.effective_to is null or s.effective_to > $2::timestamptz)
      order by s.key, (s.branch_ref is not null) desc, s.effective_from desc`, [a.branch_ref, a.at]);
  const v = new Map(r.rows.map(x => [x.key, x.value]));
  return toEscalationRule(v.get('exception_escalate_after_min'), v.get('exception_escalate_to_role'));
}
