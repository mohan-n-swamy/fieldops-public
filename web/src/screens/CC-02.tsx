// CC-02 Live map. Ported from design/v2/CC-02-live-map.html. Reads E42 live (the newest trail point per staff, else the last punch; R10), E69 posts for the fences and E101 (the coverage board: names and the selected post's required strength). A person opens on SUP-04 (their day, E123). Writes nothing.
// The map is real (OpenStreetMap tiles, w3/map.tsx): post fences are circles, each person is a dot in the colour of their presence state. The table, counts and export are unchanged.
import { useEffect, useMemo, useState } from 'react';
import { api } from '@/api';
import { LIVE_PRESENCE_STATE as P } from '@backend/shared/state-codes';
import { Badge, Body, Button, Card, DataTable, FilterBand, Foot, PageHead, Select, Split, Status, useAsync } from '@/ui';
import { exportCsv } from './w1/kit';
import type { BadgeTone } from '@/ui';
import { NO_SCOPE, ageText, dayLine, distanceM, fmtHM, isStale, personName, undecided, scopeQuery, tzOf, useBoard, useDir, useNudge, useStaleMin, type Dir, type LiveBoard } from './w3/lib';
import { ScopeSelects, pct, plural, useNow } from './w3/parts';
import { GeoMap, type MapDot, type MapFence } from './w3/map';
import './w3/w3.css';

type Live = LiveBoard['points'][number];
// Keyed by the live-presence integer. rank 1 is the most urgent. cls picks the state ink (st-*).
const ST: Record<number, { label: string; tone: BadgeTone; cls: string; rank: number }> = {
  [P.out_of_location]: { label: 'Out of location', tone: 'danger', cls: 'st-out', rank: 1 },
  [P.on_duty_offline]: { label: 'On duty offline', tone: 'neutral', cls: 'st-off', rank: 2 },
  [P.on_break]: { label: 'On break', tone: 'info', cls: 'st-brk', rank: 3 },
  [P.on_duty]: { label: 'On duty', tone: 'success', cls: 'st-on', rank: 4 },
};
const CODES = Object.keys(ST).map(Number).sort((a, b) => ST[a]!.rank - ST[b]!.rank);
const ORDER = [P.on_duty, P.on_duty_offline, P.out_of_location, P.on_break] as const; // legend and filter order of the mock

interface Cluster { id: string; branch: string; post: string; n: number; by: Record<number, number>; worst: number; x: number; y: number; lat: number; lng: number }
const count = (pts: Live[], code: number) => pts.filter(p => p.state_code === code).length;

/** Place posts on the canvas: branches spread by their centres, posts spread inside their branch by their fence centres. */
function layout(dir: Dir, points: Live[]): { clusters: Cluster[]; zones: Array<{ label: string; x: number; y: number }> } {
  const byPost = new Map<string, Live[]>();
  for (const p of points) byPost.set(p.post_ref, [...(byPost.get(p.post_ref) ?? []), p]);
  const rows = [...byPost].flatMap(([id, pts]) => { const post = dir.post.get(id); return post ? [{ post, pts }] : []; });
  const byBranch = new Map<string, typeof rows>();
  for (const r of rows) byBranch.set(r.post.branch_ref, [...(byBranch.get(r.post.branch_ref) ?? []), r]);
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / (xs.length || 1);
  const cen = [...byBranch].map(([b, rs]) => ({ b, rs, lat: mean(rs.map(r => r.post.fence.lat_e6)), lng: mean(rs.map(r => r.post.fence.lng_e6)) }));
  const norm = (v: number, lo: number, hi: number, a: number, z: number) => (hi === lo ? (a + z) / 2 : a + (z - a) * (v - lo) / (hi - lo));
  const [lat0, lat1] = [Math.min(...cen.map(c => c.lat)), Math.max(...cen.map(c => c.lat))], [lng0, lng1] = [Math.min(...cen.map(c => c.lng)), Math.max(...cen.map(c => c.lng))];
  const clusters: Cluster[] = [], zones: Array<{ label: string; x: number; y: number }> = [];
  for (const c of cen) {
    const bx = norm(c.lng, lng0, lng1, 22, 78), by = norm(c.lat, lat1, lat0, 24, 72); // north is up
    const span = Math.max(1, ...c.rs.flatMap(r => [Math.abs(r.post.fence.lng_e6 - c.lng), Math.abs(r.post.fence.lat_e6 - c.lat)]));
    zones.push({ label: dir.branch.get(c.b)?.name ?? 'Branch', x: Math.max(2, bx - 14), y: Math.max(2, by - 17) });
    for (const r of c.rs) {
      const by2 = Object.fromEntries(CODES.map(k => [k, count(r.pts, k)]));
      clusters.push({ id: r.post.post_id, branch: r.post.branch_name, post: r.post.name, n: r.pts.length, by: by2, worst: CODES.find(k => by2[k]! > 0) ?? P.on_duty,
        x: bx + (r.post.fence.lng_e6 - c.lng) / span * 11, y: by - (r.post.fence.lat_e6 - c.lat) / span * 12, lat: r.post.fence.lat_e6, lng: r.post.fence.lng_e6 });
    }
  }
  return { clusters, zones };
}

export default function CC02() {
  const now = useNow();
  const { dir, status: dirStatus, error: dirError, reload: dirReload } = useDir();
  const [scope, setScope] = useState(NO_SCOPE);
  const [state, setState] = useState('');
  const [sel, setSel] = useState<string | null>(null);
  const staleMin = useStaleMin();
  const live = useAsync(() => api.get<LiveBoard>('/v1/command-center/live', scopeQuery(scope)), [scope]);
  useNudge(() => { live.reload(); board.reload(); });
  const tz = tzOf(dir, scope.branch);

  const points = useMemo(() => (live.data?.points ?? []).filter(p => !state || p.state_code === +state), [live.data, state]);
  const { clusters, zones } = useMemo(() => (dir ? layout(dir, points) : { clusters: [], zones: [] }), [dir, points]);
  const ordered = useMemo(() => [...clusters].sort((a, b) => ST[a.worst]!.rank - ST[b.worst]!.rank || (b.by[P.out_of_location]! - a.by[P.out_of_location]!) || (b.by[P.on_duty_offline]! - a.by[P.on_duty_offline]!) || (b.by[P.on_break]! - a.by[P.on_break]!) || b.n - a.n), [clusters]);
  const cur = ordered.find(c => c.id === sel) ?? ordered[0];
  useEffect(() => { if (sel && !ordered.some(c => c.id === sel)) setSel(null); }, [ordered, sel]);

  const counts = live.data?.counts; const checked = counts ? CODES.reduce((n, k) => n + (counts[String(k) as keyof typeof counts] ?? 0), 0) : 0;
  const people = points.filter(p => p.post_ref === cur?.id).sort((a, b) => ST[a.state_code]!.rank - ST[b.state_code]!.rank || (b.last_punch_at ?? '').localeCompare(a.last_punch_at ?? ''));
  const board = useBoard(dir, scope);
  const name = (ref: string) => personName(board.data, ref);
  const post = cur ? dir?.post.get(cur.id) : undefined;
  const running = board.shifts.filter(r => r.post_ref === cur?.id && r.phase === 'running');
  const required = running.reduce((n, r) => n + (r.coverage.required ?? 0), 0);

  const outPosts = clusters.filter(c => c.by[P.out_of_location]! > 0);
  const outN = counts?.['7103'] ?? 0;
  const worstOut = [...outPosts].sort((a, b) => b.by[P.out_of_location]! - a.by[P.out_of_location]!)[0];
  const answer = live.status !== 'ready' ? undefined : outN > 0 && worstOut
    ? `${plural(outN, 'staff member is', 'staff are')} out of location at ${plural(outPosts.length, 'post')}. ${worstOut.branch}, ${worstOut.post} has the most: ${worstOut.by[P.out_of_location]} of ${worstOut.n} checked in.`
    : checked ? `Nobody is out of location. ${counts?.['7101'] ?? 0} of ${checked} checked-in staff are on duty.` : 'Nobody is checked in yet, so there is nothing to place on the map.';

  const what = (p: Live) => (p.source === 'trail' ? 'Trail point' : 'Check-in position');
  const ago = (p: Live) => { const t = ageText(p.age_s); return !t ? '' : t === 'now' ? ', just now' : `, ${t} ago`; };
  const away = (p: Live) => `${distanceM(p.lat_e6, p.lng_e6, post?.fence.lat_e6 ?? p.lat_e6, post?.fence.lng_e6 ?? p.lng_e6)} m from the post centre`;
  const why = (p: Live) => p.state_code === P.out_of_location ? `Left the post area. ${what(p)}${ago(p)}: ${away(p)}.`
    : p.state_code === P.on_break ? `Break started. No points are sent during a break, so the last position stays. ${what(p)}${ago(p)}.`
    : p.state_code === P.on_duty_offline ? `No signal. ${what(p)}${ago(p)}, ${away(p)}.` : `${what(p)}${ago(p)}, ${away(p)}, inside the post area.`;
  const lostHere = people.filter(p => p.location_lost).length + (live.data?.without_location.filter(w => w.post_ref === cur?.id && w.location_lost).length ?? 0);
  const lostAll = (live.data?.points.filter(p => p.location_lost).length ?? 0) + (live.data?.without_location.filter(w => w.location_lost).length ?? 0);
  const waitBy = new Map<string, number>();
  for (const p of [...(live.data?.points ?? []), ...(live.data?.without_location ?? [])]) if (undecided(p)) waitBy.set(p.post_ref, (waitBy.get(p.post_ref) ?? 0) + 1);
  const fences = useMemo<MapFence[]>(() => clusters.flatMap(c => { const f = dir?.post.get(c.id)?.fence; return f ? [{ id: c.id, lat_e6: f.lat_e6, lng_e6: f.lng_e6, radius_m: f.radius_m, selected: c.id === cur?.id, title: `${c.branch}, ${c.post}, ${c.n} checked in`, onClick: () => setSel(c.id) }] : []; }), [clusters, dir, cur?.id]);
  const dots = useMemo<MapDot[]>(() => points.map(p => { const t = ageText(p.age_s); return { id: p.staff_ref, lat_e6: p.lat_e6, lng_e6: p.lng_e6, cls: ST[p.state_code]!.cls, stale: isStale(p, staleMin), onClick: () => setSel(p.post_ref),
    label: `${name(p.staff_ref)}${t ? ', ' + (t === 'now' ? 'just now' : t + ' ago') : ''}${isStale(p, staleMin) ? ' (old position)' : ''}${undecided(p) ? ', check-in waiting for approval' : ''}` }; }), [points, staleMin, board.data]);
  const groups = CODES.map(k => ({ k, people: people.filter(p => p.state_code === k) })).filter(g => g.people.length);
  const withoutLoc = live.data?.without_location.length ?? 0;

  return (
    <div className="w3-cc02" style={{ display: 'contents' }}>
      <PageHead title="Live map" subtitle={`${dayLine(now, tz)}, position at ${fmtHM(live.data?.as_of ?? now.toISOString(), tz)}. Each person is at their newest location point. Open a person for their day and trail.`} exportable onExport={exportCsv('live-map', ['Branch', 'Post', 'Checked in', 'Out of location', 'On duty offline', 'On break'], ordered.map(r => [r.branch, r.post, r.n, r.by[P.out_of_location], r.by[P.on_duty_offline], r.by[P.on_break]]))} />
      <FilterBand>
        <ScopeSelects dir={dir} scope={scope} onChange={setScope} />
        <Select label="State" options={[{ value: '', label: 'All states' }, ...ORDER.map(k => ({ value: String(k), label: ST[k]!.label }))]} value={state} onChange={e => setState(e.target.value)} />
      </FilterBand>
      <Body answer={answer}>
        <Status status={dirStatus} error={dirError} onRetry={dirReload}>
          <Split side={<>
            <Card title={cur ? `${cur.branch}, ${cur.post}` : 'Selected post'} subtitle={cur ? `Selected post. ${people.length}${required ? ' of ' + required + ' required' : ''} staff checked in${running.length ? ', ' + running.map(r => r.schedule_name).join(', ') : ''}.` : 'Pick a post on the map or in the table.'}>
              <Status status={live.status} error={live.error} onRetry={live.reload} empty={!cur} emptyTitle="No post selected" emptyText="Nobody is checked in, so no post has people to list.">
                <div className="cc-mini" aria-label="Staff at this post by state">
                  {CODES.map(k => <div key={k} className={ST[k]!.cls}><span className="cc-dot" aria-hidden="true" /><span>{ST[k]!.label} <b>{count(people, k)}</b></span></div>)}
                  <div className="st-lost"><span className="cc-dot" aria-hidden="true" /><span>Location lost <b>{lostHere}</b></span></div>
                </div>
                {groups.map(g => (
                  <div key={g.k}>
                    <p className="cc-group">{ST[g.k]!.label}, {g.people.length} of {people.length}</p>
                    <ul className="cc-list">
                      {g.people.map(p => (
                        <li key={p.staff_ref}>
                          <p className="cc-item__title">{name(p.staff_ref)}</p>
                          <span className="cc-badges"><Badge tone={ST[p.state_code]!.tone} dot>{ST[p.state_code]!.label}</Badge>{p.location_lost ? <Badge tone="neutral" dot>Location lost</Badge> : null}</span>
                          <p className="cc-item__why"><span className="cc-item__time">{fmtHM(p.position_at ?? p.last_punch_at, tz)}</span> {why(p)}{p.location_lost ? ' No new point for a while: the phone may be off or location switched off.' : ''}</p>
                          {undecided(p) ? <p className="cc-item__why">Check-in waiting for approval. <a href="#/exceptions">Open the exception queue</a></p> : null}
                          <a href={`#/staff-day/${p.staff_ref}`}>Open day and trail</a>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
                {cur ? <div className="cc-links"><a href={`#/events?post=${cur.id}`}>Open events for this post</a><a href="#/exceptions">Open exception queue</a></div> : null}
              </Status>
            </Card>
          </>}>
            <Card title="Posts on the map" subtitle={`Showing ${clusters.length} posts with staff checked in. Each ring is a post area; each dot is a person. The table lists the same posts, most urgent first.`}>
              <ul className="cc-legend" aria-label="Legend, staff checked in by state">
                {ORDER.map(k => { const n = counts?.[String(k) as keyof typeof counts] ?? 0; return <li key={k} className={ST[k]!.cls}><span className="cc-dot" aria-hidden="true" /><span>{ST[k]!.label} <b>{n}</b> ({pct(n, checked)})</span></li>; })}
                <li className="st-lost"><span className="cc-dot" aria-hidden="true" /><span>Location lost <b>{lostAll}</b> ({pct(lostAll, checked)})</span></li>
              </ul>
              <Status status={live.status} error={live.error} onRetry={live.reload}>
                <GeoMap label={`Map with ${fences.length} post areas and ${dots.length} people`} fitKey={`${scope.region}|${scope.branch}|${scope.post}|${state}|${dir ? 1 : 0}`} fences={fences} dots={dots}
                  hint={`Each dot is a person at their newest position, with how old it is. A dashed pale dot is an old position. ${withoutLoc} checked-in staff have no position and are not drawn. Yet to login staff have no position either.`} />
              </Status>
              <div className="cc-posts">
                <DataTable<Cluster> status={live.status} error={live.error} onRetry={live.reload} rows={ordered} rowKey={r => r.id} onRowClick={r => setSel(r.id)}
                  emptyTitle="Nobody is checked in" emptyText="Posts appear here once staff check in."
                  columns={[
                    { key: 'place', label: 'Branch and post', min: 150, flex: 2, render: r => <span><span className="cc-num-strong">{r.branch}</span>, {r.post}{waitBy.get(r.id) ? <span className="cc-item__why"> {plural(waitBy.get(r.id)!, 'check-in')} waiting for approval. <a href="#/exceptions">Open the queue</a></span> : null}</span> },
                    { key: 'n', label: 'Checked in', unit: 'staff', min: 80, align: 'right' },
                    { key: 'out', label: 'Out of location', unit: 'staff', min: 90, align: 'right', render: r => r.by[P.out_of_location] },
                    { key: 'off', label: 'On duty offline', unit: 'staff', min: 90, align: 'right', render: r => r.by[P.on_duty_offline] },
                    { key: 'brk', label: 'On break', unit: 'staff', min: 80, align: 'right', render: r => r.by[P.on_break] },
                  ]} />
              </div>
            </Card>
          </Split>
        </Status>
        <Foot items={[
          { term: 'Post area', definition: 'The ring on the map is the post fence: its centre and radius.' },
          { term: 'Dot colour', definition: 'The person\'s presence state: out of location is red, on duty offline is grey, on break is the person ink, on duty is green. A pale dashed dot is a position older than the stale limit.' },
          { term: 'On duty', definition: 'Checked in, inside the post area, signal received in the last 5 minutes.' },
          { term: 'On duty offline', definition: 'Checked in, but no signal received inside the window.' },
          { term: 'Out of location', definition: 'Checked in, newest position outside the post area. The newest position is the latest trail point, else the check-in.', formula: 'geo_inside = false on the newest position' },
          { term: 'On break', definition: 'Inside an open break interval of the current shift. No location points are sent during a break, so the last position stays.' },
          { term: 'Newest position', definition: 'Each person is placed at their newest location point, with its age. The day and trail open for one person at a time on the staff day screen, and every opening is recorded in the audit log (flow H2).' },
          { term: 'Location lost', definition: 'On duty, not on a break, and no location point for the stale-after time. It is a signal, not an exception. It is also shown while no trail can be recorded.', formula: 'now - newest point > location_stale_after_min' },
          { term: 'Time in the panel', definition: 'When the newest position was recorded.' },
          { term: 'Share', definition: 'Legend shares are of the staff checked in now: on duty, offline, out of location and on break together.' },
        ]} notes="Yet to login is a live state with no position, so it is not on the map. The live board (CC-01) carries its count. A punch outside the post area is held for review, so it shows in the exception queue." sources="Screen CC-02 in SCREEN-LIST.md section 10 (old id S32), flow H2 in FLOWS.md, live states in SCOPE-SYNC-R9.md section 1. Reads E42, E69 and E101." />
      </Body>
    </div>
  );
}
