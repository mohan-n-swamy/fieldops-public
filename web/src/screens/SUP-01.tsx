// SUP-01 Coverage board (R10: out of location and lost location from E42), web layout of design/v2/SUP-01-coverage.html. Reads E101 (every shift of today with its coverage and people), E102 (late and yet-to-login, with phones), E42 (break start times) and E16 (queue count). Writes nothing.
import { useMemo, useState } from 'react';
import { api } from '@/api';
import { EXCEPTION_KIND as K, LIVE_PRESENCE_STATE as P } from '@backend/shared/state-codes';
import type { ExceptionList, LateBoard, LateRow, LiveBoard } from '@backend/shared/wire';
import { Badge, Body, Button, Card, FilterBand, Foot, Icon, Note, PageHead, Select, Status, Tiles, useAsync } from '@/ui';
import { exportCsv } from './w1/kit';
import { ageText, dayLine, fmtHM, personName, shiftTone, shortOf, telHref, tzOf, useBoard, useDir, useNudge, NO_SCOPE, type BoardShift } from './w3/lib';
import { pct, plural, useNow } from './w3/parts';
import './w3/w3.css';

export default function SUP01() {
  const now = useNow();
  const { dir, status: ds, error: de, reload: dr } = useDir();
  const [branch, setBranch] = useState('');
  const scope = useMemo(() => ({ ...NO_SCOPE, branch }), [branch]);
  const board = useBoard(dir, scope);
  const lateQ = useAsync(() => api.get<LateBoard>('/v1/coverage/late', { branch_ref: branch }), [branch]);
  const extra = useAsync(async () => {
    const [live, exc] = await Promise.all([api.get<LiveBoard>('/v1/command-center/live', { branch_ref: branch }), api.get<ExceptionList>('/v1/exceptions', { branch_ref: branch, limit: 200 })]);
    return { brk: live.points.filter(p => p.state_code === P.on_break),
      loc: [...live.points.filter(p => p.state_code === P.out_of_location || p.location_lost).map(p => ({ staff_ref: p.staff_ref, post_ref: p.post_ref, out: p.state_code === P.out_of_location, lost: p.location_lost, age_s: p.age_s, at: p.position_at, trail: p.source === 'trail' })),
        ...live.without_location.filter(w => w.location_lost).map(w => ({ staff_ref: w.staff_ref, post_ref: w.post_ref, out: false, lost: true, age_s: null as number | null, at: null as string | null, trail: false }))], excN: exc.items.length, excMore: exc.next_cursor !== null, held: new Set(exc.items.filter(e => e.kind === K.failed_check).map(e => e.staff_ref)) };
  }, [branch]);
  const reload = () => { board.reload(); lateQ.reload(); extra.reload(); };
  useNudge(reload, k => k.startsWith('attendance') || k.startsWith('exception') || k.startsWith('location'));
  const tz = tzOf(dir, branch);
  const v = extra.data;
  const ready = board.status === 'ready' && lateQ.status === 'ready' && extra.status === 'ready';
  const status = board.status === 'error' || lateQ.status === 'error' || extra.status === 'error' ? 'error' : ready ? 'ready' : 'loading';
  const error = board.error ?? lateQ.error ?? extra.error;
  const rows = useMemo(() => [...board.shifts].sort((a, b) => ({ short: 0, full: 1, nodata: 2 })[shiftTone(a)] - { short: 0, full: 1, nodata: 2 }[shiftTone(b)] || shortOf(b) - shortOf(a)), [board.shifts]);
  const run = rows.filter(r => r.phase === 'running');
  const sum = (f: (r: BoardShift) => number) => run.reduce((n, r) => n + f(r), 0);
  const req = sum(r => r.coverage.required ?? 0), on = sum(r => r.coverage.onduty), brk = sum(r => r.coverage.on_break), short = sum(shortOf);
  const pending = sum(r => r.coverage.pending_approval);
  // a held punch is waiting for a decision, not missing
  const people = (lateQ.data?.items ?? []).filter(l => !v?.held.has(l.staff_ref));
  const late = people.filter(l => l.kind === 'late'), wait = people.filter(l => l.kind === 'yet_to_login');
  const yet = wait.length + late.length;
  const posts = new Set(run.map(r => r.post_ref)).size;
  const shortPosts = new Set(run.filter(r => shortOf(r) > 0).map(r => r.post_ref)).size;
  const share = (n: number) => `${pct(n, req)} of ${req} required`;
  const answer = ready ? (short > 0 ? `${plural(shortPosts, 'post is', 'posts are')} short by ${short} staff.${late.length ? ` ${late.length} of the missing staff ${late.length === 1 ? 'is' : 'are'} late: call them first.` : ''}` : run.length ? 'Every started post is covered.' : 'No shift has started with required strength set.') : undefined;
  const branchOpts = [{ value: '', label: 'All my branches' }, ...(dir?.branches ?? []).map(b => ({ value: b.branch_id, label: b.name }))];
  const postName = (ref: string) => { const p = dir?.post.get(ref); return p ? `${p.branch_name}, ${p.name}` : ''; };

  const person = (g: LateRow) => {
    const href = telHref(g.phone);
    return (
      <li key={g.assignment_ref}>
        <span><p className="sup-name">{g.display_name}</p><p className="sup-why">{g.post_name}. Shift started {fmtHM(g.planned_start, tz)}. {g.late_minutes} min past start.</p></span>
        {g.kind === 'late' ? <Badge tone="danger" dot>Late</Badge> : <Badge tone="neutral">Yet to login</Badge>}
        <div className="sup-act">
          <Button variant="secondary" icon="phone" disabled={!href} title={href ? undefined : 'No phone number on file'} onClick={() => { if (href) location.href = href; }}>Call</Button>
          {g.kind === 'late' ? <span className="sup-act__link"><a href="#/exceptions">Mark outcome</a></span> : null}
        </div>
      </li>);
  };

  return (
    <div className="w3-sup" style={{ display: 'contents' }}>
      <PageHead title="Coverage" subtitle={`My branches. ${dayLine(now, tz)}, updated ${fmtHM(board.data?.as_of ?? now.toISOString(), tz)}`} exportable
        onExport={exportCsv('coverage', ['Branch and post', 'Schedule', 'Starts', 'Ends', 'Required', 'On duty', 'On break', 'Short'], rows.map(r => [`${r.branch_name}, ${r.post_name}`, r.schedule_name, fmtHM(r.planned_start, tz), fmtHM(r.planned_end, tz), r.coverage.required, r.coverage.onduty, r.coverage.on_break, shortOf(r)]))} />
      <FilterBand><Select label="Branch" options={branchOpts} value={branch} onChange={e => setBranch(e.target.value)} /></FilterBand>
      <Body answer={answer}>
        <Status status={ds} error={de} onRetry={dr}>
          <Status status={status} error={error} onRetry={reload}>
            <Tiles cols={5} title="Right now" subtitle="Shifts that have started in my branches. On duty, on break and yet to login are counted against required." tiles={[
              { label: 'Required', value: req, unit: 'staff', sub: `${plural(posts, 'post')} with a started shift` },
              { label: 'On duty', value: on, unit: 'staff', sub: share(on) },
              { label: 'On break', value: brk, unit: 'staff', sub: share(brk) },
              { label: 'Yet to login', value: yet, unit: 'staff', sub: `${share(yet)}. ${late.length} of them ${late.length === 1 ? 'is' : 'are'} late${pending ? `. ${pending} waiting for approval` : ''}` },
              { label: 'Short', value: short, unit: 'staff', sub: `At ${shortPosts} of ${posts} posts, ${share(short)}` }]} />
            <Card title="Posts and schedules" subtitle="Required against on duty, per post and schedule. Short posts first.">
              <Status status="ready" empty={rows.length === 0} emptyTitle="No post has required strength" emptyText="Set required strength on the workforce plan. A post with none is never shown as covered.">
                <ul className="sup-list">
                  {rows.map(r => { const t = shiftTone(r); return (
                    <li key={r.post_ref + r.schedule_ref}>
                      <span><p className="sup-name">{r.branch_name}, {r.post_name}</p><p className="sup-why">{r.schedule_name}, {fmtHM(r.planned_start, tz)} to {fmtHM(r.planned_end, tz)}{r.coverage.on_break ? `. ${r.coverage.on_break} on break` : ''}</p></span>
                      <span className="sup-right">
                        {t === 'short' ? <Badge tone="danger" dot>Short by {shortOf(r)}</Badge> : t === 'full' ? <Badge tone="success" dot>Full</Badge> : <Badge tone="neutral">No data</Badge>}
                        <p className="sup-fig">{r.phase === 'running' ? `${r.coverage.onduty} on duty of ${r.coverage.required ?? 0}` : r.phase === 'upcoming' ? `Starts ${fmtHM(r.planned_start, tz)}` : 'Ended'}</p>
                      </span>
                      {t === 'short' ? <div className="sup-act"><span className="sup-act__link"><a href="#/assignments">Find cover for this post</a></span></div> : null}
                      {t === 'nodata' ? <p className="sup-why" style={{ gridColumn: '1 / -1' }}>{r.phase === 'running' ? 'No plan found for this shift. Not counted as covered.' : 'This shift has not started. Not counted as covered.'}</p> : null}
                    </li>); })}
                </ul>
              </Status>
            </Card>
            <div className="sup-cols">
              <Card title="Late" subtitle={`${plural(late.length, 'staff member', 'staff')}, past the schedule's late threshold with no check-in. Each one stays here until an outcome is marked.`}>
                <Status status="ready" empty={late.length === 0} emptyTitle="Nobody is late" emptyText="Everyone on a started shift is checked in or inside the late threshold."><ul className="sup-list">{late.map(person)}</ul></Status>
              </Card>
              <Card title="Yet to login" subtitle={`${plural(wait.length, 'staff member', 'staff')} whose shift has started and who have not logged in, still inside the late threshold.`}>
                <Status status="ready" empty={wait.length === 0} emptyTitle="Nobody is waiting" emptyText="No one on a started shift is inside the late threshold without a check-in."><ul className="sup-list">{wait.map(person)}</ul></Status>
              </Card>
            </div>
            <Card title="Location" subtitle={`${plural(v?.loc.length ?? 0, 'staff member', 'staff')} out of location or with lost location. A trail point is recorded while on duty, not on a break.`}>
              <Status status="ready" empty={!v?.loc.length} emptyTitle="Nobody to check" emptyText="Everyone on duty is inside the post area with a recent location point.">
                <ul className="sup-list">{v?.loc.map(b => (
                  <li key={b.staff_ref}><span><p className="sup-name">{personName(board.data, b.staff_ref)}</p><p className="sup-why">{postName(b.post_ref)}. {b.at ? `${b.trail ? 'Trail point' : 'Check-in position'} at ${fmtHM(b.at, tz)}, ${ageText(b.age_s) === 'now' ? 'just now' : ageText(b.age_s) + ' ago'}.` : 'No position recorded yet.'}</p></span>
                    <span className="sup-right">{b.out ? <Badge tone="danger" dot>Out of location</Badge> : null}{b.lost ? <Badge tone="neutral" dot>Location lost</Badge> : null}</span></li>))}</ul>
              </Status>
            </Card>
            <Card title="On break" subtitle={`${plural(v?.brk.length ?? 0, 'staff member', 'staff')} inside an open break.`}>
              <Status status="ready" empty={!v?.brk.length} emptyTitle="Nobody is on break" emptyText="Breaks show here while they are open.">
                <ul className="sup-list">{v?.brk.map(b => (
                  <li key={b.staff_ref}><span><p className="sup-name">{personName(board.data, b.staff_ref)}</p><p className="sup-why">{postName(b.post_ref)}. Break started {fmtHM(b.last_punch_at, tz)}, {Math.round((b.age_s ?? 0) / 60)} min so far</p></span><Badge tone="info">On break</Badge></li>))}</ul>
              </Status>
            </Card>
            <div className="sup-act-main">
              <Button variant="primary" size="lg" block icon="circle-alert" onClick={() => { location.hash = '#/exceptions'; }}>Open exception queue ({v?.excN ?? 0}{v?.excMore ? '+' : ''})</Button>
              <Note>This screen changes nothing. Cover opens the roster planner. Outcomes are marked in the exception queue.</Note>
              <div className="sup-act__link"><Icon name="download" size={16} />&nbsp;<a href="#/reports">Export this view, with the branch filter</a></div>
            </div>
          </Status>
        </Status>
        <Foot items={[
          { term: 'Required', definition: 'Required strength from the workforce plan, per post and schedule, for shifts that have started.' },
          { term: 'On duty', definition: 'Checked in and inside the post area.' },
          { term: 'Out of location, location lost', definition: 'Out of location: the newest position is outside the post area. Location lost: on duty, not on a break, and no location point for the stale-after time. Both are listed under Location.' },
          { term: 'On break', definition: 'Inside an open break interval of the current shift.' },
          { term: 'Yet to login', definition: 'Assigned to a started shift, no check-in yet. Late is the part of this group past the late threshold.' },
          { term: 'Late threshold', definition: 'Minutes after shift start before a missing check-in counts as late. Set per schedule.' },
          { term: 'Short', definition: 'Required minus on duty, for posts below required. People on break are not on duty.', formula: 'max(0, required - on duty) per post and schedule' },
          { term: 'No data', definition: 'No plan, or the shift has not started. It is never shown as covered.' },
        ]} notes="Scope is the supervisor's own branches. Branches outside that scope are never shown." sources="Screen SUP-01 in SCREEN-LIST.md section 10 (card S36). Flows D1, D2, D6 in FLOWS.md. Reads E101, E102, E42, E16." />
      </Body>
    </div>
  );
}
