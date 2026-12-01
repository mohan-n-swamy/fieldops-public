// SUP-04 Staff day. Built from design/v2/SUP-04-staff-day.html: header, figures, route and map, events. Reads E106 (card), E46 (login, logout, duration), E105 (punch positions),
// E72 (the shifts of the day), E49 (day marks) and E46 again for the hours of the last days. E123 (the trail of the day, audited), E130 (movement summary, audited the same way; the exits in the events list are the server's) and E36 (location_stale_after_min). E123 is read when the person or the date changes and when Refresh is pressed, never on a feed nudge.
import { useMemo, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { api } from '@/api';
import type { AssignmentListRow, DayMarkList, DayPositions, MovementSummary, Page, StaffDay, TrailPoint } from '@backend/shared/wire';
import { DAY_MARK, DIRECTION } from '@backend/shared/state-codes';
import { Badge, Body, Breadcrumbs, Button, Card, Foot, Icon, PageHead, Select, StatTile, Status, useAsync } from '@/ui';
import { Note } from '@/ui';
import { dayLine, fmtHM, hmm, localDate, tzOf, useCard, useDir, useNudge, useStaleMin, type Dir } from './w3/lib';
import { useNow } from './w3/parts';
import { isLeave, isPresent, markOf } from './w2/marks';
import { GeoMap, type MapLine, type MapMark } from './w3/map';
import './w3/w3.css';

interface Ev { at: string; icon: string; title: string; why: string; issue?: boolean }
const PUNCH: Record<number, { icon: string; title: string }> = {
  [DIRECTION.in]: { icon: 'log-in', title: 'Checked in' }, [DIRECTION.out]: { icon: 'log-out', title: 'Checked out' },
  [DIRECTION.break_start]: { icon: 'coffee', title: 'Break started' }, [DIRECTION.break_end]: { icon: 'play', title: 'Break ended' },
};

const addDay = (ymd: string, n: number) => new Date(Date.parse(ymd + 'T12:00:00Z') + n * 86_400_000).toISOString().slice(0, 10);

/** Segments of the trail: inside, outside, not judged, and a dashed link across any gap longer than the stale limit. */
export function trailLines(pts: TrailPoint[], gapMs: number): MapLine[] {
  const out: MapLine[] = [];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!, b = pts[i]!, pa: [number, number] = [a.lat_e6 / 1e6, a.lng_e6 / 1e6], pb: [number, number] = [b.lat_e6 / 1e6, b.lng_e6 / 1e6];
    const gap = Date.parse(b.effective_at) - Date.parse(a.effective_at) > gapMs;
    const ink = gap ? 'gap' : a.inside_fence === false || b.inside_fence === false ? 'out' : a.inside_fence === true && b.inside_fence === true ? 'in' : 'none';
    out.push({ id: `${i}`, pts: [pa, pb], ink });
  }
  return out;
}

export default function SUP04() {
  const { dir, status, error, reload } = useDir();   // the day opens only once the directory is read, so the day (and the audited trail read) is settled before any request
  return dir ? <Day dir={dir} /> : <div style={{ display: 'contents' }}><PageHead title="Staff day" /><Body><Status status={status} error={error} onRetry={reload}>{null}</Status></Body></div>;
}

function Day({ dir }: { dir: Dir }) {
  const { staff_ref = '' } = useParams();
  const [sp, setSp] = useSearchParams();
  const now = useNow();
  const staleSetting = useStaleMin();
  const card = useCard(staff_ref);
  const day = sp.get('date') ?? localDate(now, tzOf(dir));
  const pos = useAsync(() => api.get<DayPositions>(`/v1/staff/${staff_ref}/day-positions`, { work_date: day }), [staff_ref, day]);
  const sd = useAsync(() => api.get<StaffDay>('/v1/command-center/staff-day', { staff_ref, work_date: day }).catch(() => null), [staff_ref, day]);
  // The audited read (E123). Its deps are the person and the day: a feed nudge does not touch it. Refresh trail reads it again on purpose.
  const trail = useAsync(() => api.get<{ staff_ref: string; work_date: string; count: number; points: TrailPoint[] }>(`/v1/staff/${staff_ref}/location-trail`, { date: day }), [staff_ref, day]);
  const mov = useAsync(() => api.get<MovementSummary>(`/v1/staff/${staff_ref}/movement`, { date: day }), [staff_ref, day]);   // audited like E123: same triggers, never on a nudge
  const shifts = useAsync(() => api.get<Page<AssignmentListRow>>('/v1/assignments', { staff_ref, on: day, limit: 20 }).then(r => r.items).catch(() => []), [staff_ref, day]);
  const refresh = () => { trail.reload(); mov.reload(); };
  useNudge(() => { pos.reload(); sd.reload(); }, k => k.startsWith('attendance'));

  const postRef = pos.data?.points.at(-1)?.post_ref ?? card.data?.placement?.current_post_ref ?? null;
  const post = postRef ? dir.post.get(postRef) : undefined;
  const tz = tzOf(dir, post?.branch_ref);
  const days = useMemo(() => { const l = Array.from({ length: 7 }, (_, i) => localDate(new Date(now.getTime() - i * 86_400_000), tz)); return l.includes(day) ? l : [day, ...l]; }, [now, tz, day]);
  // Last 7 days (the mock): the day marks (E49) for the seven days ending on the chosen day, and the hours of the days that were worked (E46).
  const week = useAsync(async () => {
    const branch = post?.branch_ref; if (!branch) return null;
    const from = addDay(day, -6);
    const marks = (await api.get<DayMarkList>('/v1/day-marks', { staff_ref, branch_ref: branch, from, to: day }).catch(() => null))?.marks ?? [];
    const hrs = await Promise.all(marks.map(m => isPresent(m.mark) || m.mark === DAY_MARK.H ? api.get<StaffDay>('/v1/command-center/staff-day', { staff_ref, work_date: m.work_date }).then(s => s.duration_min).catch(() => null) : Promise.resolve(null)));
    return marks.map((m, i) => ({ ...m, mins: hrs[i] ?? null }));
  }, [staff_ref, day, post?.branch_ref]);
  const pts = trail.data?.points ?? [];
  const name = card.data?.display_name ?? 'Staff ' + staff_ref.slice(0, 6);
  const R = post?.fence.radius_m ?? 0;
  const staleMin = mov.data?.stale_after_min ?? staleSetting;   // the server's own limit when it is known, so the dotted links and the "no location" figure cannot disagree
  const gapMs = staleMin * 60_000;

  const lines = useMemo(() => trailLines(pts, gapMs), [pts, gapMs]);
  const marks = useMemo<MapMark[]>(() => {
    const t = (p: TrailPoint) => `${fmtHM(p.effective_at, tz, true)}, ${p.accuracy_m != null ? `within ${p.accuracy_m} m` : 'accuracy not recorded'}${p.inside_fence === false ? ', outside the post area' : p.inside_fence ? ', inside the post area' : ''}`;
    return pts.map((p, i) => ({ id: `${i}`, lat_e6: p.lat_e6, lng_e6: p.lng_e6, ink: i === 0 ? 'start' as const : i === pts.length - 1 ? 'end' as const : p.inside_fence === false ? 'out' as const : p.inside_fence ? 'in' as const : 'none' as const,
      tip: (i === 0 ? 'Start ' : i === pts.length - 1 ? 'Latest ' : '') + t(p), permanent: false }));
  }, [pts, tz]);
  const fences = useMemo(() => (post ? [{ id: post.post_id, lat_e6: post.fence.lat_e6, lng_e6: post.fence.lng_e6, radius_m: R, title: `${post.name}, ${R} m` }] : []), [post, R]);

  // Events: the punches, plus what the trail shows (left, back, long gaps). Display only; the alert rule itself runs on the server.
  const events = useMemo<Ev[]>(() => {
    const ev: Ev[] = (pos.data?.points ?? []).map(p => ({ at: p.at, icon: PUNCH[p.direction]?.icon ?? 'map-pin', title: PUNCH[p.direction]?.title ?? 'Punch', why: `${p.post_name}${p.inside == null ? '' : p.inside ? ', inside the post area' : ', outside the post area'}.` }));
    // Exits come from the server (E130), the same reading the alert rule used, so the screen and the alert cannot disagree.
    for (const x of mov.data?.exits ?? []) {
      ev.push({ at: x.left_at, icon: 'map-pin-off', title: 'Left the post area', why: `${x.max_distance_m} m away at the farthest, radius ${R} m.${x.still_out ? ' Still out.' : ''}`, issue: true });
      if (x.returned_at) ev.push({ at: x.returned_at, icon: 'map-pin', title: 'Back in the post area', why: 'The exit ended here: back inside, a break started, or check-out.' });
    }
    // Gaps are shown only when the server counts minutes with no location, so the list and the figure agree.
    if ((mov.data?.minutes_no_location ?? 0) > 0) for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1]!, b = pts[i]!;
      if (Date.parse(b.effective_at) - Date.parse(a.effective_at) > gapMs) ev.push({ at: a.effective_at, icon: 'clock', title: `No points for ${Math.round((Date.parse(b.effective_at) - Date.parse(a.effective_at)) / 60000)} min`, why: `From ${fmtHM(a.effective_at, tz)} to ${fmtHM(b.effective_at, tz)}. The line is dotted here and no distance is counted across it.` });
    }
    return ev.sort((a, b) => a.at.localeCompare(b.at));
  }, [pos.data, pts, mov.data, R, gapMs, tz]);

  const exits = mov.data?.exits.length ?? 0;
  const first = pts[0], last = pts.at(-1);
  const isToday = day === localDate(now, tz);
  const badge = sd.data?.on_shift ? <Badge tone="success" dot>On duty</Badge> : sd.data?.logout_at ? <Badge tone="neutral" dot>Checked out</Badge> : <Badge tone="neutral" dot>Not on duty</Badge>;
  const answer = trail.status !== 'ready' ? undefined : pts.length === 0 ? `No trail points for ${name} on ${day}.`
    : `${name}: ${pts.length} trail points from ${fmtHM(first!.effective_at, tz)} to ${fmtHM(last!.effective_at, tz)}. ${exits ? `Left the post area ${exits === 1 ? 'once' : exits + ' times'}.` : 'No exit from the post area.'}`;

  return (
    <div className="w3-cc02 w3-sd" style={{ display: 'contents' }}>
      <PageHead title="Staff day" subtitle={`${dayLine(new Date(day + 'T12:00:00Z'), 'UTC')}${isToday ? `, updated ${fmtHM(now.toISOString(), tz)}` : ''}`} />
      <Body answer={answer}>
        <Breadcrumbs items={[{ label: 'Current shift', href: '#/current-shift' }, { label: name }]} />
        <>
          <Card boxed>
            <div className="sd-head">
              <span className="sd-avatar" aria-hidden="true"><Icon name="user" size={26} /></span>
              <div className="sd-who">
                <div className="sd-name"><h2>{name}</h2>{badge}</div>
                <p className="sd-meta">{[card.data?.employee_code ? 'Emp id ' + card.data.employee_code : '', card.data?.role_key ?? '', post ? `${post.branch_name}, ${post.name}` : ''].filter(Boolean).join(' · ')}</p>
              </div>
              <div className="sd-head__acts">
                <Select label="Date" options={days.map(d => ({ value: d, label: dayLine(new Date(d + 'T12:00:00Z'), 'UTC') }))} value={day} onChange={e => setSp({ date: e.target.value }, { replace: true })} />
              </div>
            </div>
          </Card>

          <div className="sd-top">
            <Card title={`Shifts on ${dayLine(new Date(day + 'T12:00:00Z'), 'UTC').split(' ').slice(1).join(' ')}`} subtitle={shifts.data ? `${shifts.data.length} ${shifts.data.length === 1 ? 'shift' : 'shifts'} assigned.` : 'Reading the assignments.'}>
              <Status status={shifts.status} error={shifts.error} onRetry={shifts.reload} empty={shifts.data?.length === 0} emptyTitle="No shift assigned" emptyText="No assignment covers this day.">
                <ul className="cc-list">
                  {(shifts.data ?? []).map(a => { const sc = dir.schedule.get(a.schedule_ref); return (
                    <li key={a.assignment_ref}><span>
                      <p className="cc-item__title">{a.schedule_name}{sc ? `, ${sc.start_time.slice(0, 5)} to ${sc.end_time.slice(0, 5)}` : ''}</p>
                      <p className="cc-item__why">{dir.post.get(a.post_ref)?.branch_name ?? ''}{dir.post.get(a.post_ref) ? ', ' : ''}{a.post_name}</p>
                    </span></li>); })}
                </ul>
              </Status>
            </Card>
            <Card title="The day in figures" subtitle={`Login, logout and trail points for ${day}.`}>
              <div className="cc-tiles">
                <StatTile label="Login" value={fmtHM(sd.data?.login_at, tz) || 'None'} />
                <StatTile label="Logout" value={fmtHM(sd.data?.logout_at, tz) || 'Not yet'} />
                <StatTile label="Duration" value={hmm(sd.data?.duration_min) || 'None'} unit={sd.data?.duration_min != null ? 'h:mm' : undefined} />
                <StatTile label="Trail points" value={String(pts.length)} />
              </div>
            </Card>
          </div>

          <Card title="Last 7 days" subtitle={`The state of each day, ${addDay(day, -6)} to ${day}.`}>
            <Status status={week.status} error={week.error} onRetry={week.reload} empty={week.status === 'ready' && !week.data?.length} emptyTitle="No day marks" emptyText="The days need the person's post, and none is known yet.">
              <ul className="sd-week" aria-label="Last 7 days">
                {(week.data ?? []).map(d => { const m = markOf(d.mark), cur = d.work_date === day, live = cur && isToday && sd.data?.on_shift; return (
                  <li key={d.work_date} aria-current={cur ? 'date' : undefined}>
                    <span className="sd-week__day">{new Date(d.work_date + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', timeZone: 'UTC' })}</span>
                    <span className="sd-week__word">{live ? 'On duty' : m ? (isLeave(d.mark) ? `Leave, ${m.word}` : m.word) : 'Unknown'}</span>
                    <span className="sd-week__hrs">{d.mins != null ? `${hmm(d.mins)} ${live ? 'so far' : 'worked'}` : ''}</span>
                  </li>); })}
              </ul>
            </Status>
          </Card>

          <Card title="Movement summary" subtitle={mov.data ? `Server figures for ${day}, as of ${fmtHM(mov.data.as_of, tz)}. A gap is more than ${mov.data.stale_after_min} min between points.` : 'Minutes inside and outside, distance and gaps.'}>
              <Status status={mov.status} error={mov.error} onRetry={mov.reload}>
                {mov.data ? <div className="cc-tiles" data-testid="movement">
                  <StatTile label="Minutes inside" value={String(mov.data.minutes_inside)} unit="min" />
                  <StatTile label="Minutes outside" value={String(mov.data.minutes_outside)} unit="min" />
                  <StatTile label="Not judged" value={String(mov.data.minutes_unjudged)} unit="min" sub="No fence to judge by" />
                  <StatTile label="No location" value={String(mov.data.minutes_no_location)} unit="min" sub="Gaps while on duty" />
                  <StatTile label="Distance" value={mov.data.distance_m < 1000 ? String(mov.data.distance_m) : (mov.data.distance_m / 1000).toFixed(1)} unit={mov.data.distance_m < 1000 ? 'm' : 'km'} sub="Not counted across a gap" />
                  <StatTile label="Exits" value={String(mov.data.exits.length)} sub={mov.data.first_point_at ? `First point ${fmtHM(mov.data.first_point_at, tz)}, last ${fmtHM(mov.data.last_point_at, tz)}` : 'No points'} />
                </div> : null}
              </Status>
          </Card>

          <Card title="Route and map" subtitle={trail.data ? `${trail.data.count} recorded ${trail.data.count === 1 ? 'position' : 'positions'}${pts.length ? `, ${fmtHM(first!.effective_at, tz)} to ${fmtHM(last!.effective_at, tz)}` : ''}.` : 'Reading the trail.'}
            actions={<Button variant="secondary" size="sm" icon="refresh-cw" onClick={refresh}>Refresh trail</Button>}>
            <div className="sd-mapwrap">
              {trail.status === 'error' ? <Status status="error" error={trail.error} onRetry={refresh}>{null}</Status> : null}
              <GeoMap label={`Map of the day with ${pts.length} trail points`} height={420} fitKey={`${staff_ref}|${day}|${pts.length > 0}|${post?.post_id ?? ''}`} fences={fences} lines={lines} marks={marks}
                hint={pts.length === 0 && trail.status === 'ready' ? 'No trail points on this day. No point is stored without location consent, on a break, or before check-in.' : undefined} />
              <ul className="sd-legend">
                <li><Icon name="circle" size={14} style={{ color: 'var(--chart-2)' }} />Start</li>
                <li><Icon name="minus" size={14} style={{ color: 'var(--chart-1)' }} />Inside the post area</li>
                <li><Icon name="minus" size={14} style={{ color: 'var(--text-danger)' }} />Outside the post area</li>
                <li><Icon name="minus" size={14} style={{ color: 'var(--text-muted)' }} />Not judged, or no points for over {staleMin} min (dotted)</li>
                <li><Icon name="circle-dashed" size={14} style={{ color: 'var(--border-accent)' }} />Post area{R ? `, ${R} m radius` : ''}</li>
                <li><Icon name="circle" size={14} style={{ color: 'var(--accent)' }} />Latest point</li>
              </ul>
              <Note>Each view of a trail is recorded in the audit log: who read it, when, whose trail and which day. The log holds no coordinates. The trail is read when you open the person or change the date, and again when you press Refresh trail.</Note>
            </div>
          </Card>

          <Card title="Events" subtitle={`${events.length} ${events.length === 1 ? 'event' : 'events'} on ${day}, oldest first.`}>
            <Status status={pos.status === 'error' && trail.status === 'error' ? 'error' : 'ready'} error={pos.error} empty={events.length === 0} emptyTitle="No events" emptyText="No check-in or trail point for this day.">
              <ul className="sd-tl" aria-label="Events of the day">
                {events.map((e, i) => (
                  <li key={i}>
                    <span className="sd-tl__t">{fmtHM(e.at, tz)}</span>
                    <span className="sd-tl__i"><Icon name={e.icon} size={18} /></span>
                    <span className="sd-tl__body">
                      <span className="sd-tl__row"><span className="cc-item__title">{e.title}</span>{e.issue ? <Badge tone="danger" dot>Outside</Badge> : null}</span>
                      <span className="cc-item__why">{e.why}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </Status>
          </Card>

          <Foot items={[
            { term: 'Trail point', definition: 'A location fix the phone sent while on shift, with its accuracy. Hover or click a dot on the map for its time and accuracy.' },
            { term: 'Inside or outside', definition: 'Judged by the server for each point against the post fence. A point that is not judged (for example a mobile role) is drawn grey.' },
            { term: 'Dotted link', definition: 'No point arrived for longer than the stale limit. The link shows the order of the points, not a walked route.', formula: 'gap > location_stale_after_min' },
            { term: 'Events', definition: 'Check-in, breaks and check-out from the punches, and exits, returns and gaps read from the trail. The exit alert itself is decided on the server.' },
          ]} notes="Read only. Every view of the trail is an audit row. Tiles come from OpenStreetMap; no position is sent to any other service." sources="Screen SUP-04 in SCREEN-LIST.md section 10. Reads E46, E105, E106, E123 and the setting location_stale_after_min." />
        </>
      </Body>
    </div>
  );
}
