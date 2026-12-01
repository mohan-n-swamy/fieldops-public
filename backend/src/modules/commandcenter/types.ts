// commandcenter types. Read models only: nothing here is stored. Every table named in a comment is a C01 table.
export type Uuid = string;
export type Instant = string; // RFC 3339 UTC (E4)

/** Minimal DB handle. A `pg` Client or PoolClient fits. Connect as the fo_commandcenter role (SELECT only). */
export interface Queryable { query<R = any>(sql: string, params?: unknown[]): Promise<{ rows: R[] }> }
/** A pool of read connections. `release` returns it. */
export interface Pool { connect(): Promise<Queryable & { release(): void }> }

export type { ActivityRow, LiveBoard, LiveCode, LivePoint, Overview, PresenceCode, ScopeLabel, StaffDay, StaffPresence, Tile, TileId, TileStatus } from '../../shared/wire';
import type { PresenceCode, ScopeLabel } from '../../shared/wire';
export type RoleName = 'owner' | 'ops_head' | 'supervisor';
/** Who is asking. post_scope is the posts a supervisor may see (loaded by identity at sign-in). owner and ops_head carry 'all'. */
export interface Caller { staff_ref: Uuid; role: RoleName; post_scope: 'all' | Uuid[] }

/** The reference filter row: region, branch, post (post needs a branch in the UI, the API does not insist). */
export interface ScopeQuery { region_ref?: Uuid; branch_ref?: Uuid; post_ref?: Uuid }
export interface PostRow { post_id: Uuid; branch_ref: Uuid; time_zone: string }

// ---- rows the repo reads (one query each, see repo.ts) ----
/** One staff C08 getPresence reports live (on_break from C08, rule 9 item 6), plus the latest accepted event since the interval started.
 *  last_seen_at: the newest device.last_seen_at of the staff (C02 sync writes it, rule 12 item 41). offline_after_s: setting in force
 *  for the post's branch at as_of (seeded owner default 600); null = unset. */
export interface PresenceRow {
  staff_ref: Uuid; post_ref: Uuid; schedule_ref: Uuid | null; on_break: boolean;
  last_event_ref: Uuid | null; last_at: Instant | null;
  geo_inside: boolean | null; role_type: 1 | 2 | null; lat_e6: number | null; lng_e6: number | null; accuracy_m: number | null;
  last_seen_at: Instant | null; offline_after_s: number | null;
  // R10 location trail: the newest point of this shift, the stale-after setting, whether a trail is expected at all (retention set and consent in force), when the interval began
  trail_at: Instant | null; trail_lat_e6: number | null; trail_lng_e6: number | null; trail_accuracy_m: number | null; trail_inside: boolean | null;
  stale_after_min: number | null; trail_expected: boolean; since: Instant;
  /** track round: his latest check-in is received or held, not yet decided; role_type is then the one on that check-in */
  undecided: boolean;
}
/** One rostered staff on one shift instance (assignment x schedule x local date). */
export interface RosterRow { staff_ref: Uuid; in_progress: boolean; logged_in: boolean; on_leave: boolean; window_missing: boolean }
/** Sum of C08 getCoverage over the shifts running now with site-bound demand in force. null = no such shift. */
export interface Shortage { required: number; short: number; instances: number }
export interface Snapshot { as_of: Instant; total: number; presence: PresenceRow[]; roster: RosterRow[]; shortage: Shortage | null; ot_staff: number }

// ---- derived ----


/** One work_interval of the day, as the staff day reads it. */
export interface DayInterval { start_at: Instant; end_at: Instant | null; state: number }

