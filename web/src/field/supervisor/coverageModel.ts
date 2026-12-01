// SUP-01 rules (A1): what the board answer means for the screen. Pure: the caller passes the board, the branch picked and nothing else.
import type { BoardPerson, BoardShift, CoverageBoard, Uuid } from '@backend/shared/wire';

export interface PostLine { shift: BoardShift; state: 'short' | 'full' | 'nodata'; gap: number; required: number; onduty: number; on_break: number }
export interface Person { staff_ref: Uuid; person: BoardPerson | undefined; shift: BoardShift; late_minutes: number | null }
export interface CoverageView {
  branches: Array<{ branch_ref: Uuid; name: string }>;
  posts: PostLine[]; started: PostLine[];
  tiles: { required: number; onduty: number; on_break: number; yet: number; late: number; short: number; short_posts: number; posts: number };
  late: Person[]; yet: Person[]; on_break: Person[];
  short_staff: number; late_of_missing: number;
}

export function coverageView(b: CoverageBoard, branch_ref: Uuid | null): CoverageView {
  const branches = [...new Map(b.shifts.map(s => [s.branch_ref, s.branch_name])).entries()].map(([branch_ref, name]) => ({ branch_ref, name }));
  const shifts = b.shifts.filter(s => branch_ref === null || s.branch_ref === branch_ref);
  const lines: PostLine[] = shifts.map(s => {
    const c = s.coverage; const started = s.phase !== 'upcoming';
    const nodata = !started || c.status === 'no_demand' || c.status === 'not_applicable' || c.required === null;
    const short = c.short ?? 0;
    return { shift: s, state: nodata ? 'nodata' : short > 0 ? 'short' : 'full', gap: short, required: c.required ?? 0, onduty: c.onduty, on_break: c.on_break };
  });
  // short posts first, then full, then no data; within a group by name
  const rank = { short: 0, full: 1, nodata: 2 } as const;
  const posts = lines.slice().sort((a, z) => rank[a.state] - rank[z.state] || z.gap - a.gap || a.shift.post_name.localeCompare(z.shift.post_name));
  const started = posts.filter(p => p.state !== 'nodata');
  const people = (status: BoardShift['staff'][number]['status']): Person[] => shifts.filter(s => s.phase === 'running').flatMap(s => s.staff.filter(x => x.status === status).map(x => ({
    staff_ref: x.staff_ref, person: b.people[x.staff_ref], shift: s, late_minutes: s.late.status === 'ok' ? [...s.late.late, ...s.late.yet_to_login].find(l => l.staff_ref === x.staff_ref)?.late_minutes ?? null : null,
  })));
  const late = people('late'), yet = people('yet_to_login'), on_break = people('on_break');
  const sum = (f: (p: PostLine) => number) => started.reduce((n, p) => n + f(p), 0);
  const short = sum(p => p.gap);
  return {
    branches, posts, started,
    tiles: { required: sum(p => p.required), onduty: sum(p => p.onduty), on_break: sum(p => p.on_break), yet: late.length + yet.length, late: late.length, short, short_posts: started.filter(p => p.gap > 0).length, posts: started.length },
    late, yet, on_break, short_staff: short, late_of_missing: late.length,
  };
}

export const pct = (n: number, of: number) => (of > 0 ? `${Math.round((100 * n) / of)}% of ${of} required` : 'No staff required');

export function coverageAnswer(v: CoverageView): string {
  if (v.started.length === 0) return 'No shift has started yet in my branches.';
  if (v.tiles.short === 0) return `All ${v.tiles.posts} ${v.tiles.posts === 1 ? 'post is' : 'posts are'} fully covered.`;
  const lateLine = v.tiles.late > 0 ? ` ${v.tiles.late} of the missing staff ${v.tiles.late === 1 ? 'is' : 'are'} late: call ${v.tiles.late === 1 ? 'them' : 'them'} first.` : '';
  return `${v.tiles.short_posts} ${v.tiles.short_posts === 1 ? 'post is' : 'posts are'} short by ${v.tiles.short} staff.${lateLine}`;
}
