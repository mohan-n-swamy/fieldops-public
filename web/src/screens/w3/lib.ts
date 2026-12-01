// Shared reads and helpers for the w3 screens (CC-01, CC-02, CC-04, SUP-01, SUP-02, SUP-03). Nothing here writes.
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, useFeed } from '@/api';
import type { ActivityRow, BoardShift, BranchRow, Coverage, CoverageBoard, LateBoard, LiveBoard, LivePoint, LocationTrailDay, Overview, Page, PostRow, RegionRow, ScheduleRow, StaffCardView, StaffDay } from '@backend/shared/wire';
import { EXCEPTION_KIND } from '@backend/shared/state-codes';
import { useAsync } from '@/ui';

export type { ActivityRow, BoardShift, Coverage, CoverageBoard, LateBoard, LiveBoard, LivePoint, LocationTrailDay, Overview, StaffDay };

// ---- time (all instants are UTC; a branch has an IANA zone) ----
const parts = (d: Date, tz: string | undefined, o: Intl.DateTimeFormatOptions) =>
  Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', ...o }).formatToParts(d).map(p => [p.type, p.value])) as Record<'year' | 'month' | 'day' | 'hour' | 'minute' | 'second' | 'weekday', string>;

/** "10:42" or "10:42:18" in the zone. */
export const fmtHM = (iso: string | null | undefined, tz?: string, seconds = false) => {
  if (!iso) return '';
  const p = parts(new Date(iso), tz, { hour: '2-digit', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}) });
  return `${p.hour}:${p.minute}${seconds ? ':' + p.second : ''}`;
};
/** Local calendar day YYYY-MM-DD in the zone. */
export const localDate = (d: Date, tz?: string) => { const p = parts(d, tz, { year: 'numeric', month: '2-digit', day: '2-digit' }); return `${p.year}-${p.month}-${p.day}`; };
/** "Wednesday 11 November". */
export const dayLine = (d: Date, tz?: string) => { const p = parts(d, tz, { weekday: 'long', day: 'numeric', month: 'long' }); return `${p.weekday} ${p.day} ${p.month}`; };
const isoDow = (d: Date, tz?: string) => ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(parts(d, tz, { weekday: 'short' }).weekday) + 1;
const minOfDay = (d: Date, tz?: string) => { const p = parts(d, tz, { hour: '2-digit', minute: '2-digit' }); return +p.hour * 60 + +p.minute; };
const hm = (s: string) => +s.slice(0, 2) * 60 + +s.slice(3, 5);

export interface ShiftTime { days: number[]; start_time: string; end_time: string; crosses_midnight: boolean }
/** True when the shift is on now. A shift that crosses midnight is on after its start (on a listed day) or before its end (the day after a listed day). */
export function shiftRunning(s: ShiftTime, now: Date, tz?: string): boolean {
  const t = minOfDay(now, tz), dow = isoDow(now, tz), a = hm(s.start_time), b = hm(s.end_time);
  if (!s.crosses_midnight) return s.days.includes(dow) && t >= a && t < b;
  return (s.days.includes(dow) && t >= a) || (s.days.includes(dow === 1 ? 7 : dow - 1) && t < b);
}
/** True when the shift starts later today. */
export const shiftLater = (s: ShiftTime, now: Date, tz?: string) => s.days.includes(isoDow(now, tz)) && minOfDay(now, tz) < hm(s.start_time);

/** Local day and "hh:mm" in the zone to a UTC instant ending in Z. Null when the text is not a 24 hour time. */
export function localToInstant(ymd: string, hhmm: string, tz?: string): string | null {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(hhmm.trim()); if (!m) return null;
  const [y, mo, d] = ymd.split('-').map(Number);
  const wall = Date.UTC(y!, mo! - 1, d!, +m[1]!, +m[2]!);
  const off = (t: number) => { const p = parts(new Date(t), tz, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }); return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - t; };
  let t = wall - off(wall); t = wall - off(t);
  return new Date(t).toISOString().replace(/\.\d+Z$/, '.000Z');
}
/** Minutes as h:mm; empty when unknown. */
export const hmm = (m: number | null | undefined) => (m == null ? '' : `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`);
/** Metres between two E6 points (flat-earth, fine under a few km). */
export const distanceM = (aLat: number, aLng: number, bLat: number, bLng: number) =>
  Math.round(Math.hypot((aLat - bLat) * 0.111, (aLng - bLng) * 0.111 * Math.cos((aLat / 1e6) * Math.PI / 180)));

// ---- directory: regions, branches, posts, schedules (small lists, read once a minute) ----
async function all<T>(path: string, query: Record<string, string> = {}): Promise<T[]> {
  const out: T[] = []; let cursor: string | null = null;
  for (let i = 0; i < 10; i++) { // 10 pages of 200 is the cap; a bigger estate needs a server-side board
    const p: Page<T> = await api.get<Page<T>>(path, { limit: 200, ...query, cursor });
    out.push(...p.items); cursor = p.next_cursor; if (!cursor) break;
  }
  return out;
}
export interface Dir {
  regions: RegionRow[]; branches: BranchRow[]; posts: PostRow[]; schedules: ScheduleRow[];
  branch: Map<string, BranchRow>; post: Map<string, PostRow>; schedule: Map<string, ScheduleRow>;
}
let dirCache: { key: string; at: number; p: Promise<Dir> } | null = null;
export function loadDir(): Promise<Dir> {
  const key = api.store.token() ?? '';
  if (dirCache && dirCache.key === key && Date.now() - dirCache.at < 60_000) return dirCache.p;
  const p = Promise.all([all<RegionRow>('/v1/regions'), all<BranchRow>('/v1/branches'), all<PostRow>('/v1/posts'), all<ScheduleRow>('/v1/schedules')]).then(([regions, branches, posts, schedules]) => ({
    regions, branches, posts, schedules,
    branch: new Map(branches.map(b => [b.branch_id, b])), post: new Map(posts.map(x => [x.post_id, x])), schedule: new Map(schedules.map(x => [x.schedule_id, x])),
  }));
  dirCache = { key, at: Date.now(), p }; p.catch(() => { dirCache = null; });
  return p;
}
export function useDir() {
  const [s, set] = useState<{ status: 'loading' | 'error' | 'ready'; dir: Dir | null; error: unknown }>({ status: 'loading', dir: null, error: null });
  const [n, setN] = useState(0);
  useEffect(() => { let live = true; loadDir().then(dir => live && set({ status: 'ready', dir, error: null }), error => live && set({ status: 'error', dir: null, error })); return () => { live = false; }; }, [n]);
  return { ...s, reload: () => { dirCache = null; setN(x => x + 1); } };
}
/** Zone of a branch, else of the first branch, else the browser's. */
export const tzOf = (dir: Dir | null, branch?: string | null) => (branch ? dir?.branch.get(branch)?.time_zone : undefined) ?? dir?.branches[0]?.time_zone;
export const postLabel = (dir: Dir | null, ref: string | null) => { const p = ref ? dir?.post.get(ref) : undefined; return p ? { branch: p.branch_name, post: p.name } : { branch: 'Unknown branch', post: 'Unknown post' }; };

// ---- scope (Region, Branch, Post) ----
export interface Scope { region: string; branch: string; post: string }
export const NO_SCOPE: Scope = { region: '', branch: '', post: '' };
export const scopeQuery = (s: Scope) => ({ region_ref: s.region, branch_ref: s.branch, post_ref: s.post });
/** Posts the scope picks. */
export const postsInScope = (dir: Dir | null, s: Scope): PostRow[] => !dir ? [] : dir.posts.filter(p =>
  (!s.post || p.post_id === s.post) && (!s.branch || p.branch_ref === s.branch) && (!s.region || dir.branch.get(p.branch_ref)?.region_ref === s.region));

// ---- the coverage board: one read (E101) for every shift of today at the posts in scope; names and phones ride in it ----
/** The board for a scope. The server takes branch and post; a region is cut here from the directory. */
export function useBoard(dir: Dir | null, scope: Scope) {
  const r = useAsync(() => api.get<CoverageBoard>('/v1/coverage/board', { branch_ref: scope.branch, post_ref: scope.post }), [scope.branch, scope.post]);
  const shifts = (r.data?.shifts ?? []).filter(s => !scope.region || dir?.branch.get(s.branch_ref)?.region_ref === scope.region);
  return { ...r, shifts };
}
export const shortOf = (s: BoardShift) => s.coverage.short ?? 0;
export const shiftTone = (s: BoardShift) => s.phase !== 'running' || s.coverage.status === 'no_demand' || s.coverage.status === 'not_applicable' ? 'nodata' as const : shortOf(s) > 0 ? 'short' as const : 'full' as const;
/** A name from the board's people map. An unknown one reads "Staff 1a2b3c". */
export const personName = (board: CoverageBoard | null | undefined, ref: string | null | undefined) => (ref ? board?.people[ref]?.display_name ?? 'Staff ' + ref.slice(0, 6) : 'No staff');
/** One person's card (E106): phone, device, face. A supervisor reads it for people in scope. */
export function useCard(ref: string | null | undefined) {
  return useAsync(() => (ref ? api.get<StaffCardView>(`/v1/staff/${ref}/card`).catch(() => null) : Promise.resolve(null)), [ref]);
}
/** tel: link of a phone number, null when there is none. */
export const telHref = (phone: string | null | undefined) => (phone ? 'tel:' + phone.replace(/[^+\d]/g, '') : null);

// ---- live: the feed is a nudge, so re-read (debounced) ----
export function useNudge(reload: () => void, kinds?: (k: string) => boolean) {
  const t = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const fire = useCallback(() => { clearTimeout(t.current); t.current = setTimeout(reload, 800); }, [reload]);
  useEffect(() => () => clearTimeout(t.current), []);
  useFeed({ onMessage: m => { if (!kinds || kinds(m.kind)) fire(); }, onResync: fire });
}

export const EXC_KIND_LABEL: Record<number, string> = {
  [EXCEPTION_KIND.failed_check]: 'Failed check', [EXCEPTION_KIND.late_login]: 'Late', [EXCEPTION_KIND.missed_punch]: 'Missed check-out',
  [EXCEPTION_KIND.sync_conflict]: 'Sync conflict', [EXCEPTION_KIND.late_sync_after_close]: 'Late sync after close', [EXCEPTION_KIND.geo_exit]: 'Left post area', [EXCEPTION_KIND.post_short]: 'Post short',
};

/** Whole minutes as "now", "12 min" or "1 h 05 min". */
export const ageText = (s: number | null | undefined) => { if (s == null) return ''; const m = Math.max(0, Math.round(s / 60)); return m < 1 ? 'now' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`; };
/** Staff on duty with no trail point for the stale-after time (E101, deduplicated over shifts). */
export const lostRefs = (shifts: BoardShift[]) => new Set(shifts.flatMap(s => s.staff.filter(p => p.location_lost).map(p => p.staff_ref)));

// ---- stale position (CC-02, SUP-04) ----
/** location_stale_after_min (E36, needs an owner or ops head). A supervisor cannot read settings, so the reference default 10 stands. */
export function useStaleMin(): number {
  const r = useAsync(() => api.get<{ current: { value: unknown } | null }>('/v1/settings/location_stale_after_min').then(x => Number(x.current?.value)).catch(() => NaN), []);
  const n = r.data ?? NaN;
  return Number.isFinite(n) && n > 0 ? n : 10;
}
/** A position is old when the answer says so (`location_stale`, if the server sends it), else when it is older than the stale limit. */
export const isStale = (p: { age_s: number | null; location_stale?: boolean }, staleMin: number) => p.location_stale ?? (p.age_s != null && p.age_s > staleMin * 60);

/** A person whose check-in waits for a supervisor's approval (E42 `check_in_undecided`, sent by newer servers; absent means false). */
export const undecided = (p: unknown) => (p as { check_in_undecided?: boolean } | null)?.check_in_undecided === true;
