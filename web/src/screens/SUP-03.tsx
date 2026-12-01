// SUP-03 Current shift roster. Ported from design/v2/SUP-03-current-shift.html. Today: E72 (who is on the roster) joined to E101 (status per assignment), E16 (open issues), and E46 (start, end, duration) for the ten rows on screen only.
// Today's start and end come from E101 (staff[] carries login_at and logout_at of the work date), so no per-person read. Evidence: E105 (every punch position of the day), E123 (the location trail of the day, audited), E106 (device), E17 (photo).
// Yesterday: E101 holds today and one shift still running from yesterday, not a finished day, so yesterday reads E72 and E46 per person (capped).
import { useMemo, useState } from 'react';
import { api } from '@/api';
import type { AssignmentListRow, DayPositions, ExceptionDetail, ExceptionItem, ExceptionList, Page, StaffCardView } from '@backend/shared/wire';
import { Badge, Body, Button, Card, DataTable, FilterBand, Foot, Icon, IconButton, Input, PageHead, Select, Status, Tabs, Tiles, useAsync } from '@/ui';
import { exportCsv } from './w1/kit';
import { EXCEPTION_KIND as K } from '@backend/shared/state-codes';
import { EXC_KIND_LABEL, NO_SCOPE, dayLine, distanceM, fmtHM, hmm, localDate, lostRefs, postsInScope, scopeQuery, tzOf, useBoard, useDir, useNudge, type StaffDay } from './w3/lib';
import { ScopeSelects, pct, useNow } from './w3/parts';
import './w3/w3.css';

type Times = Pick<StaffDay, 'login_at' | 'logout_at' | 'duration_min'>;
interface Row { a: AssignmentListRow; status: 'active' | 'completed'; issue: ExceptionItem | null; day?: Times; lost?: boolean }
const CAP = 300, PAGE = 10;
const OPEN = [4201, 4202, 4203];

async function pages<T>(path: string, q: Record<string, string | number>, cap: number): Promise<T[]> {
  const out: T[] = []; let cursor: string | null = null;
  do { const p: Page<T> = await api.get<Page<T>>(path, { ...q, limit: 200, cursor }); out.push(...p.items); cursor = p.next_cursor; } while (cursor && out.length < cap);
  return out;
}
const dayOf = (staff_ref: string, work_date: string) => api.get<StaffDay>('/v1/command-center/staff-day', { staff_ref, work_date }).catch(() => null);

/** Roster rows. Today the status comes from the board; yesterday it comes from one staff day per person. */
function useRoster(q: Record<string, string>, date: string, isToday: boolean, board: ReturnType<typeof useBoard>) {
  const base = useAsync(async () => {
    const asg = await pages<AssignmentListRow>('/v1/assignments', { ...q, on: date }, CAP);
    const exc = (await pages<ExceptionItem>('/v1/exceptions', {}, 1000)).filter(e => OPEN.includes(e.state));
    // one row per person: the first live assignment of the date
    const uniq = [...new Map(asg.map(a => [a.staff_ref, a])).values()];
    const days = isToday ? null : await Promise.all(uniq.map(a => dayOf(a.staff_ref, date)));
    return { uniq, exc, days, capped: asg.length >= CAP };
  }, [q.branch_ref, q.post_ref, q.schedule_ref, date, isToday]);
  const rows = useMemo<Row[]>(() => {
    if (!base.data) return [];
    const { uniq, exc, days } = base.data;
    const st = new Map(board.shifts.flatMap(sh => sh.staff.map(p => [p.assignment_ref, p.status] as const)));
    const bd = new Map(board.shifts.flatMap(sh => sh.staff.map(p => [`${p.assignment_ref}|${p.work_date}`, p] as const)));
    const lost = lostRefs(board.shifts);
    const out: Row[] = [];
    uniq.forEach((a, i) => {
      const mine = exc.filter(e => e.staff_ref === a.staff_ref);
      const held = mine.find(e => e.kind === K.failed_check) ?? null;   // a held punch is a check-in waiting for a decision
      const issue = held ?? mine[0] ?? null;
      if (days) { const d = days[i]; if (!d || (!d.login_at && !held)) return; out.push({ a, issue, day: d, status: d.logout_at ? 'completed' : 'active' }); return; }
      const s = st.get(a.assignment_ref), b = bd.get(`${a.assignment_ref}|${date}`);
      const day: Times | undefined = b ? { login_at: b.login_at ?? null, logout_at: b.logout_at ?? null, duration_min: b.login_at && b.logout_at ? Math.max(0, Math.floor((Date.parse(b.logout_at) - Date.parse(b.login_at)) / 60_000)) : null } : undefined;
      if (held || s === 'on_duty' || s === 'on_break') out.push({ a, issue, status: 'active', day, lost: lost.has(a.staff_ref) });
      else if (s === 'done') out.push({ a, issue, status: 'completed', day });
    });
    return out.sort((x, y) => Number(!!y.issue) - Number(!!x.issue) || Number(y.status === 'active') - Number(x.status === 'active') || x.a.employee_code.localeCompare(y.a.employee_code));
  }, [base.data, board.shifts, date]);
  return { ...base, rows };
}

function Evidence({ row, tz, onClose, dir, date }: { row: Row; tz?: string; onClose: () => void; dir: ReturnType<typeof useDir>['dir']; date: string }) {
  const post = dir?.post.get(row.a.post_ref);
  const pos = useAsync(() => api.get<DayPositions>(`/v1/staff/${row.a.staff_ref}/day-positions`, { work_date: date }), [row.a.staff_ref, date]);
  const card = useAsync(() => api.get<StaffCardView>(`/v1/staff/${row.a.staff_ref}/card`).catch(() => null), [row.a.staff_ref]);
  const det = useAsync(() => (row.issue ? api.get<ExceptionDetail>(`/v1/exceptions/${row.issue.exception_id}`) : Promise.resolve(null)), [row.issue?.exception_id]);
  const [photo, setPhoto] = useState(false);
  const R = post?.fence.radius_m ?? 1;
  // the ring is 100 px of the 600 x 300 canvas; a point is its offset from the post centre in the same scale, kept on the canvas
  const pts = (pos.data?.points ?? []).filter(p => p.lat_e6 !== null && p.lng_e6 !== null && (!post || p.post_ref === post.post_id)).map(p => {
    const d = post ? distanceM(p.lat_e6!, p.lng_e6!, post.fence.lat_e6, post.fence.lng_e6) : null;
    const k = 100 / R;
    const x = post ? ((p.lng_e6! - post.fence.lng_e6) * 0.111 * Math.cos(post.fence.lat_e6 / 1e6 * Math.PI / 180)) * k : 0, y = post ? -((p.lat_e6! - post.fence.lat_e6) * 0.111) * k : 0;
    return { ...p, d, inside: p.inside ?? (d !== null && d <= R), x: Math.max(-270, Math.min(270, x)), y: Math.max(-130, Math.min(130, y)) };
  });
  const last = pts.at(-1), first = pts[0];
  const out = pts.filter(p => !p.inside);
  const selfie = det.data?.selfie_url;
  const dv = card.data?.device;
  return (
    <Card boxed title={`Location evidence, ${row.a.staff_name}`} subtitle={`${post?.branch_name ?? ''}, ${row.a.post_name}, ${row.a.schedule_name}.`} actions={<IconButton icon="x" label="Close location evidence" onClick={onClose} />}>
      <div className="cc-evid">
        <div>
          <Status status={pos.status} error={pos.error} onRetry={pos.reload}>
            <div className="cc-map" role="img" aria-label="Post area ring with every recorded position of the day">
              <svg viewBox="0 0 600 300" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
                <circle cx="300" cy="150" r="100" style={{ fill: 'var(--surface-accent-soft)', stroke: 'var(--border-accent)', strokeWidth: 2, strokeDasharray: '6 6' }} />
                {pts.map(p => (
                  <g key={p.event_id}>
                    <circle cx={300 + p.x} cy={150 + p.y} r="9" style={{ fill: p.inside ? 'var(--chart-1)' : 'var(--surface-page)', stroke: p.inside ? 'var(--surface-page)' : 'var(--text-danger)', strokeWidth: 2 }} />
                    <text x={300 + p.x + 14} y={150 + p.y + 4} style={{ fill: 'var(--text-body)', font: 'var(--type-caption)' }}>{fmtHM(p.at, tz)}</text>
                  </g>))}
              </svg>
              <p className="cc-map__tag">{R} m</p>
              <p className="cc-map__cap">{pts.length ? 'Punch positions of the day. No map tiles yet.' : 'No position recorded for this person at this post.'}</p>
            </div>
          </Status>
          <ul className="cc-legend">
            <li><Icon name="circle" size={14} style={{ color: 'var(--chart-1)' }} />Inside the post area</li>
            <li><Icon name="circle" size={14} style={{ color: 'var(--text-danger)' }} />Outside the post area</li>
            <li><Icon name="circle-dashed" size={14} style={{ color: 'var(--border-accent)' }} />Post area, {R} m radius</li>
          </ul>
        </div>
        <div>
          <dl className="cc-kv">
            <dt>Check-in</dt><dd>{first ? `${fmtHM(first.at, tz)}, ${first.inside ? 'inside' : 'outside'}${first.d !== null ? `, ${first.d} m from the centre` : ''}` : fmtHM(row.day?.login_at, tz) || 'Not recorded'}</dd>
            {out.length ? <><dt>Outside the area</dt><dd>{out.map(p => fmtHM(p.at, tz)).join(', ')}, up to {Math.max(...out.map(p => p.d ?? 0))} m from the centre</dd></> : null}
            <dt>Latest position</dt><dd>{last ? `${fmtHM(last.at, tz)}, ${last.inside ? 'inside' : 'outside'}${last.d !== null ? `, ${last.d} m from the centre` : ''}` : 'None recorded'}</dd>
            <dt>Accuracy</dt><dd>{last?.accuracy_m != null ? `Within ${last.accuracy_m} m` : 'Not recorded'}</dd>
            <dt>Positions today</dt><dd>{pts.length} {pts.length === 1 ? 'position' : 'positions'}</dd>
            <dt>Device</dt><dd className={dv ? undefined : 'cc-muted'}>{dv ? (dv.new_phone ? 'New phone, not yet registered' : `Registered phone${dv.last_seen_at ? `, last seen ${fmtHM(dv.last_seen_at, tz)}` : ''}`) : 'No phone registered'}</dd>
            <dt>Open issue</dt><dd>{row.issue ? `${EXC_KIND_LABEL[row.issue.kind] ?? 'Exception'}, waits for an outcome` : 'None'}</dd>
          </dl>
          {photo && selfie ? <img src={selfie} alt="Check-in photo" style={{ maxWidth: 160, marginTop: 'var(--sp-4)' }} /> : null}
          <div className="cc-evid__acts">
            <Button variant="secondary" size="sm" icon="camera" disabled={!selfie} aria-pressed={photo} title={selfie ? undefined : 'No check-in photo for this person'} onClick={() => setPhoto(p => !p)}>Photos ({selfie ? 1 : 0})</Button>
            <a href={`#/staff-day/${row.a.staff_ref}?date=${date}`}>Open day view</a>
            {row.issue ? <a href="#/exceptions">Open in exception queue</a> : null}
          </div>
        </div>
      </div>
    </Card>
  );
}

export default function SUP03() {
  const now = useNow();
  const { dir, status: ds, error: de, reload: dr } = useDir();
  const [scope, setScope] = useState(NO_SCOPE);
  const [dayPick, setDayPick] = useState<'today' | 'yesterday'>('today');
  const [sched, setSched] = useState(''); const [issueF, setIssueF] = useState(''); const [search, setSearch] = useState('');
  const [tab, setTab] = useState('all'); const [page, setPage] = useState(0); const [open, setOpen] = useState<string | null>(null);
  const tz = tzOf(dir, scope.branch);
  const date = localDate(new Date(now.getTime() - (dayPick === 'yesterday' ? 86_400_000 : 0)), tz);
  const q = scopeQuery(scope);
  const isToday = dayPick === 'today';
  const board = useBoard(dir, scope);
  const data = useRoster({ branch_ref: q.branch_ref, post_ref: q.post_ref, schedule_ref: sched }, date, isToday, board);
  useNudge(() => { data.reload(); board.reload(); }, k => k.startsWith('attendance') || k.startsWith('exception') || k.startsWith('location'));

  const inScope = useMemo(() => new Set(postsInScope(dir, scope).map(p => p.post_id)), [dir, scope]);
  const all = data.rows.filter(r => inScope.has(r.a.post_ref));
  const needle = search.trim().toLowerCase();
  const issueLabel = (r: Row) => (r.issue ? EXC_KIND_LABEL[r.issue.kind] ?? 'Exception' : '');
  const filtered = all.filter(r => (tab === 'all' || r.status === tab) && (!needle || r.a.staff_name.toLowerCase().includes(needle) || r.a.employee_code.toLowerCase().includes(needle))
    && (!issueF || (issueF === 'any' ? !!r.issue : issueF === 'none' ? !r.issue : issueLabel(r) === issueF)));
  const act = all.filter(r => r.status === 'active').length, comp = all.length - act;
  const withIssue = all.filter(r => r.issue && r.status === 'active').length;
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE)); const p = Math.min(page, pages - 1);
  const shown = filtered.slice(p * PAGE, p * PAGE + PAGE);
  const timed = shown.map(r => { const d = r.day; const login = d?.login_at ?? (r.issue?.kind === K.failed_check ? r.issue.raised_at : null); return { ...r, day: d ? { ...d, login_at: login } : undefined, login, mins: d?.duration_min ?? (login && !d?.logout_at ? Math.round((Date.now() - Date.parse(login)) / 60000) : null) }; });
  const issueOpts = [...new Set(all.filter(r => r.issue).map(issueLabel))];
  const first = all.find(r => r.issue && r.status === 'active');
  const openRow = open ? all.find(r => r.a.assignment_ref === open) : undefined;

  const ready = data.status === 'ready' && (!isToday || board.status === 'ready');
  const answer = ready ? `${act} shifts are active and ${comp} are completed.${withIssue ? ` ${withIssue} active ${withIssue === 1 ? 'shift carries' : 'shifts carry'} an open issue${first ? `: clear ${first.a.staff_name} first, who has a ${issueLabel(first).toLowerCase()}` : ''}.` : ' No active shift carries an open issue.'}` : undefined;
  type T = (typeof timed)[number];
  const cols = [
    { key: 'id', label: 'Emp id', min: 64, render: (r: T) => r.a.employee_code },
    { key: 'name', label: 'Name', min: 112, flex: 2, render: (r: T) => <a href={`#/staff-day/${r.a.staff_ref}?date=${date}`}>{r.a.staff_name}</a> },
    { key: 'issue', label: 'Issues', min: 136, render: (r: T) => <span style={{ whiteSpace: 'nowrap' }}>{r.issue ? <Badge tone="danger" dot>{issueLabel(r)}</Badge> : <span className="cc-muted">None</span>}</span> },
    { key: 'role', label: 'Role', min: 64, render: (r: T) => r.a.role_name },
    { key: 'branch', label: 'Branch', min: 90, render: (r: T) => dir?.post.get(r.a.post_ref)?.branch_name ?? '' },
    { key: 'post', label: 'Post', min: 48, render: (r: T) => r.a.post_name },
    { key: 'sched', label: 'Schedule', min: 84, render: (r: T) => r.a.schedule_name },
    { key: 'status', label: 'Status', min: 88, render: (r: T) => r.status === 'active' ? <span className="cc-cell2"><Badge tone="info" dot>Active</Badge>{r.lost ? <span className="cc-cell2__sub">Location lost</span> : null}</span> : <Badge tone="success" dot>Completed</Badge> },
    { key: 'start', label: 'Start', min: 48, render: (r: T) => fmtHM(r.login, tz) },
    { key: 'end', label: 'End', min: 52, render: (r: T) => r.day?.logout_at ? fmtHM(r.day.logout_at, tz) : <span className="cc-muted">Not yet</span> },
    { key: 'dur', label: 'Duration', unit: 'h:mm', min: 72, align: 'right' as const, render: (r: T) => r.status === 'active' ? <span className="cc-cell2"><span>{hmm(r.mins)}</span><span className="cc-cell2__sub">so far</span></span> : hmm(r.mins) },
    { key: 'ev', label: 'Evidence', min: 92, align: 'right' as const, render: (r: T) => (
      <span className="cc-ev">
        <IconButton icon="map-pin" size="sm" outline aria-pressed={open === r.a.assignment_ref} label={`Location evidence for ${r.a.staff_name}`} onClick={() => setOpen(o => o === r.a.assignment_ref ? null : r.a.assignment_ref)} />
        <IconButton icon="camera" size="sm" outline disabled={!r.issue} label={`Photos for ${r.a.staff_name}`} onClick={() => setOpen(r.a.assignment_ref)} />
      </span>) },
  ];

  return (
    <div className="w3-sup03" style={{ display: 'contents' }}>
      <PageHead title="Current shift" subtitle={`${dayLine(new Date(date + 'T12:00:00Z'), 'UTC')}, updated ${fmtHM(now.toISOString(), tz)}`} exportable onExport={exportCsv('current-shift-' + date, ['Emp id', 'Name', 'Issue', 'Role', 'Branch', 'Post', 'Schedule', 'Status'], filtered.map(r => [r.a.employee_code, r.a.staff_name, issueLabel(r), r.a.role_name, dir?.post.get(r.a.post_ref)?.branch_name, r.a.post_name, r.a.schedule_name, r.status]))} />
      <FilterBand>
        <Input style={{ flex: '1 1 240px', maxWidth: '320px' }} label="Search" icon="search" placeholder="Name or employee id" value={search} onChange={e => { setSearch(e.target.value); setPage(0); }} />
        <Select label="Date" options={[{ value: 'today', label: 'Today' }, { value: 'yesterday', label: 'Yesterday' }]} value={dayPick} onChange={e => setDayPick(e.target.value as 'today' | 'yesterday')} />
        <ScopeSelects dir={dir} scope={scope} onChange={s => { setScope(s); setPage(0); }} />
        <Select label="Schedule" options={[{ value: '', label: 'All schedules' }, ...(dir?.schedules ?? []).filter(s => s.state === 6201).map(s => ({ value: s.schedule_id, label: s.name }))]} value={sched} onChange={e => setSched(e.target.value)} />
        <Select label="Issues" options={[{ value: '', label: 'All issues' }, { value: 'any', label: 'Any open issue' }, ...issueOpts.map(o => ({ value: o, label: o })), { value: 'none', label: 'No issues' }]} value={issueF} onChange={e => { setIssueF(e.target.value); setPage(0); }} />
        <Select label="Match branch and post on" options={[{ value: 'assigned', label: 'Assigned post' }]} value="assigned" hint="Matching on the post worked at is not available yet" onChange={() => {}} />
      </FilterBand>
      <Body answer={answer}>
        <Status status={ds} error={de} onRetry={dr}>
          <Status status={board.status === 'error' ? 'error' : data.status} error={board.error ?? data.error} onRetry={() => { data.reload(); board.reload(); }}>
            <Tiles cols={3} title="This shift" subtitle="Every shift on the roster is either active or completed. The two figures add up to the total." tiles={[
              { label: 'Active', value: act, unit: 'shifts', sub: `${pct(act, all.length)} of ${all.length} shifts on the roster` },
              { label: 'Completed', value: comp, unit: 'shifts', sub: `${pct(comp, all.length)} of ${all.length} shifts on the roster` },
              { label: 'Total', value: all.length, unit: 'shifts', sub: `On the roster, 100% of ${all.length}${data.data?.capped ? '. Capped at ' + CAP + ' assignments' : ''}` }]} />
            <div className="cc-toolbar">
              <Tabs tabs={[{ id: 'all', label: 'All', count: all.length }, { id: 'active', label: 'Active', count: act }, { id: 'completed', label: 'Completed', count: comp }]} active={tab} onSelect={t => { setTab(t); setPage(0); }} />
              <p className="cc-toolbar__lead">Open issues: {withIssue} {withIssue === 1 ? 'shift' : 'shifts'}, {pct(withIssue, act)} of {act} active.</p>
            </div>
            <Card title="Roster" subtitle={`Showing ${shown.length} of ${filtered.length} shifts, open issues first, then by employee id.`}>
              <DataTable<T> columns={cols} rows={timed} rowKey={r => r.a.assignment_ref} emptyTitle="No shifts on the roster" emptyText="A shift shows here once its person has checked in. People who have not are on the live board as yet to login." />
              <div className="cc-pager">
                <span>{filtered.length ? `${p * PAGE + 1} to ${p * PAGE + shown.length} of ${filtered.length} shifts` : '0 shifts'}</span>
                <span className="cc-pager__btns">
                  <Button variant="secondary" size="sm" icon="chevron-left" disabled={p === 0} onClick={() => setPage(p - 1)}>Previous</Button>
                  <Button variant="secondary" size="sm" iconAfter="chevron-right" disabled={p >= pages - 1} onClick={() => setPage(p + 1)}>Next</Button>
                </span>
              </div>
            </Card>
            {openRow ? <Evidence key={openRow.a.assignment_ref} row={openRow} tz={tz} dir={dir} date={date} onClose={() => setOpen(null)} /> : null}
          </Status>
        </Status>
        <Foot items={[
          { term: 'Active', definition: 'A shift that has a check-in today and no check-out yet.' },
          { term: 'Completed', definition: 'A shift that has both a check-in and a check-out.' },
          { term: 'Total', definition: 'Shifts with a check-in on the chosen date. Staff who have not checked in are on the live board as Yet to login, not here.', formula: 'Active + Completed' },
          { term: 'Issues', definition: 'Open exception items for the person: failed check, late check-in, left post area. Resolve them in the exception queue.' },
          { term: 'Duration', definition: 'Check-out minus check-in. For an active shift, now minus check-in.', formula: 'end - start, in hours and minutes' },
          { term: 'Location evidence', definition: 'The punch positions of the day with their distance from the post centre, The location trail of the day is on the day view, which this panel links to.' },
          { term: 'Location lost', definition: 'Shown under Active when the person is on duty, not on a break, and no location point has come for the stale-after time.' },
        ]} notes="Read only. Outcomes are recorded in the exception queue (SUP-02), never here. Rows outside the viewer's branches are never shown." sources="Screen SUP-03 in SCREEN-LIST.md section 10 and SCOPE-SYNC-R9.md sections 1 and 2. Reads E72, E101, E46 (yesterday only), E16, E105, E106, E17." />
      </Body>
    </div>
  );
}
