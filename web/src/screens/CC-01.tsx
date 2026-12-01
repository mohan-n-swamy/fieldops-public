// CC-01 Live board. Ported from design/v2/CC-01-live-board.html. Reads E41 overview, E43 activity, E16 exceptions and E101 (the coverage board, one read). Writes E18 record_cause only.
import { useState } from 'react';
import { api, errorMessage, uuidv7 } from '@/api';
import { EXCEPTION_ITEM_STATE as EXC } from '@backend/shared/state-codes';
import type { ExceptionList, ResolveBody, SettingReadiness } from '@backend/shared/wire';
import { Alert, Badge, Body, Button, Card, DataTable, Drawer, FilterBand, Foot, Input, PageHead, Select, Split, Status, Tiles, useAsync } from '@/ui';
import type { StatTileProps } from '@/ui';
import { exportCsv } from './w1/kit';
import { EXC_KIND_LABEL, NO_SCOPE, dayLine, fmtHM, lostRefs, postsInScope, undecided, scopeQuery, shortOf, tzOf, useBoard, useDir, useNudge, type ActivityRow, type BoardShift, type LiveBoard, type Overview } from './w3/lib';
import { ScopeSelects, pct, plural, useNow } from './w3/parts';
import { useMe } from './w2/common';
import './w3/w3.css';

type Tile = Overview['tiles'][number];
const PRESENCE = ['total', 'on_duty', 'on_duty_offline', 'out_of_location', 'on_break', 'yet_to_login'] as const;
const PLAN = ['todays_shift', 'shortage', 'ot'] as const;

/** One tile. A null value is shown as a dash with the reason, never as zero. */
function tileProps(t: Tile | undefined, label: string, sub: string): StatTileProps {
  if (!t) return { label, value: '-', unit: 'staff', sub: 'Not returned by the server' };
  if (t.value === null) return { label, value: '-', unit: 'staff', sub: (t.status === 'no_data' ? 'No data yet' : t.status === 'gap' ? 'No source yet' : 'Setting missing') + (t.note ? '. ' + t.note : '') };
  return { label, value: t.value.toLocaleString('en-IN'), unit: 'staff', sub: t.note ? sub + '. ' + t.note : sub };
}

interface PostAgg { key: string; branch: string; post: string; required: number; checked: number; short: number }
/** One row per post: running shifts summed. Largest shortfall first. */
function aggregate(rows: BoardShift[]): PostAgg[] {
  const m = new Map<string, PostAgg>();
  for (const r of rows) {
    if (r.phase !== 'running') continue;
    const a = m.get(r.post_ref) ?? { key: r.post_ref, branch: r.branch_name, post: r.post_name, required: 0, checked: 0, short: 0 };
    a.required += r.coverage.required ?? 0; a.checked += r.coverage.onduty + r.coverage.on_break; a.short += shortOf(r); m.set(a.key, a);
  }
  return [...m.values()].sort((a, b) => b.short - a.short || a.branch.localeCompare(b.branch) || a.post.localeCompare(b.post));
}

/** "Record cause and action": E18 record_cause on an open exception at the post. The item stays open; the text goes into its history. */
function CauseDrawer({ cause, item, onClose, onDone }: { cause: { post: string; title: string } | null; item: { exception_id: string } | undefined; onClose: () => void; onDone: () => void }) {
  const [c, setC] = useState(''); const [a, setA] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState<unknown>(null);
  const save = async () => {
    if (!item) return; setBusy(true); setErr(null);
    try { await api.post(`/v1/exceptions/${item.exception_id}/resolve`, { action: 'record_cause', reason_text: '', cause_text: c.trim(), action_text: a.trim() } satisfies ResolveBody, { key: uuidv7() }); setC(''); setA(''); onDone(); }
    catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <Drawer open={!!cause} title="Record cause and action" subtitle={cause?.title} onClose={onClose}
      footer={<Button variant="primary" disabled={busy || !c.trim() || !a.trim()} onClick={() => void save()}>Save</Button>}>
      <Input label="Cause" placeholder="Why the post is short" value={c} onChange={e => setC(e.target.value)} />
      <Input label="Action taken" placeholder="What was done about it" value={a} onChange={e => setA(e.target.value)} />
      {err ? <Alert tone="danger">{errorMessage(err)}</Alert> : null}
    </Drawer>
  );
}

export default function CC01() {
  const now = useNow();
  const { dir, status: dirStatus, error: dirError, reload: dirReload } = useDir();
  const [scope, setScope] = useState(NO_SCOPE);
  const [shift, setShift] = useState('');
  const q = scopeQuery(scope);
  const ov = useAsync(() => api.get<Overview>('/v1/command-center/overview', q), [scope]);
  const posts = postsInScope(dir, scope);
  const cov = useBoard(dir, scope);
  const live = useAsync(() => api.get<LiveBoard>('/v1/command-center/live', q), [scope]);
  const waiting = [...(live.data?.points ?? []), ...(live.data?.without_location ?? [])].filter(undecided).length;
  const act = useAsync(() => api.get<{ items: ActivityRow[] }>('/v1/command-center/activity', { ...q, limit: 30 }), [scope]);
  const exc = useAsync(() => api.get<ExceptionList>('/v1/exceptions', { branch_ref: scope.branch, post_ref: scope.post, limit: 200 }), [scope]);
  // E129 (owner and ops head; anyone else gets a refusal and sees no banner): rules that must be set before go-live.
  const me = useMe(); const roleKey = me.data?.role_key;
  const gaps = useAsync(() => (roleKey === 'owner' || roleKey === 'ops_head' ? api.get<SettingReadiness>('/v1/settings-readiness') : Promise.resolve(null)), [roleKey]).data;   // a supervisor would get a 403 on every load
  const missing = gaps ? [...gaps.missing_required, ...gaps.missing_owner_decision] : [];
  const [cause, setCause] = useState<{ post: string; title: string } | null>(null);
  const reloadAll = () => { live.reload(); ov.reload(); cov.reload(); act.reload(); exc.reload(); };
  useNudge(reloadAll);

  const tz = tzOf(dir, scope.branch);
  const tile = (id: string) => ov.data?.tiles.find(t => t.id === id);
  const total = tile('total')?.value ?? 0;
  const sub = (id: string) => { const v = tile(id)?.value; return v == null ? '' : `${pct(v, total)} of ${total.toLocaleString('en-IN')} staff`; };

  const rows = cov.shifts.filter(r => !shift || r.schedule_ref === shift);
  const agg = aggregate(rows);
  const shortPosts = agg.filter(a => a.short > 0);
  const shortSum = shortPosts.reduce((n, a) => n + a.short, 0);
  const requiredNow = agg.reduce((n, a) => n + a.required, 0);
  const planPosts = new Set(cov.shifts.filter(r => (r.coverage.required ?? 0) > 0).map(r => r.post_ref)).size;
  const out = tile('out_of_location')?.value ?? 0;
  const lost = lostRefs(cov.shifts).size;   // on duty, no trail point for the stale-after time (E101); a signal, not an exception
  const excItems = (exc.data?.items ?? []).filter(e => ([EXC.raised, EXC.open, EXC.escalated] as number[]).includes(e.state));
  const openAt = (post: string) => excItems.find(e => e.post_ref === post);

  const tiles1: StatTileProps[] = [
    tileProps(tile('total'), 'Total staff', `Assigned to a shift today, 100% of ${total.toLocaleString('en-IN')}`),
    ...(['on_duty', 'on_duty_offline', 'out_of_location', 'on_break', 'yet_to_login'] as const).map(id => tileProps(tile(id), tile(id)?.label ?? id, sub(id))),
  ];
  const tiles2: StatTileProps[] = [
    tileProps(tile('todays_shift'), "Today's shift", planPosts ? `Required across ${plural(planPosts, 'post')}, all shifts today` : 'No post has required strength set'),
    tileProps(tile('shortage'), 'Shortage', shortPosts.length || requiredNow ? `Short at ${shortPosts.length} of ${plural(agg.length, 'started post')}, ${pct(shortSum, requiredNow)} of ${requiredNow} required now` : 'No started shift has required strength'),
    tileProps(tile('ot'), 'Overtime', total ? `Past the overtime threshold, ${pct(tile('ot')?.value ?? 0, total)} of ${total} staff` : ''),
  ];

  const attention: Array<{ id: string; n: number; title: string; why: string; kind: 'cause' | 'map' | 'queue' }> = [
    ...shortPosts.map(a => ({ id: a.key, n: a.short, title: `${a.branch}, ${a.post} is short by ${a.short}`, why: `Needs ${a.required}, ${a.checked} have checked in.`, kind: 'cause' as const })),
    ...(out > 0 ? [{ id: 'out', n: out, title: `${plural(out, 'staff member is', 'staff are')} out of location`, why: 'Checked in, newest location point outside their post area.', kind: 'map' as const }] : []),
    ...(lost > 0 ? [{ id: 'lost', n: lost, title: `${plural(lost, 'staff member has', 'staff have')} lost location`, why: 'On duty, but no location point for a while. The phone may be off or location switched off. Call them.', kind: 'map' as const }] : []),
    ...(excItems.length ? [{ id: 'exc', n: excItems.length, title: `${plural(excItems.length, 'exception')} wait${excItems.length === 1 ? 's' : ''} for a decision`, why: Object.entries(excItems.reduce<Record<string, number>>((m, e) => { const k = EXC_KIND_LABEL[e.kind] ?? 'Other'; m[k] = (m[k] ?? 0) + 1; return m; }, {})).map(([k, n]) => `${n} ${k.toLowerCase()}`).join(', ') + '.', kind: 'queue' as const }] : []),
  ].sort((a, b) => b.n - a.n);

  const recent = (act.data?.items ?? []).filter(a => now.getTime() - Date.parse(a.at) < 15 * 60_000).slice(0, 8);
  const where = (a: ActivityRow) => { const p = a.post_ref ? dir?.post.get(a.post_ref) : undefined; return p ? `${p.branch_name}, ${p.name}` : '-'; };

  const answer = ov.status === 'ready' && cov.status === 'ready'
    ? (shortPosts.length || out
        ? `${shortPosts.length ? `${plural(shortPosts.length, 'post is', 'posts are')} short by ${shortSum} staff` : 'No started post is short'}${out ? ` and ${plural(out, 'staff member is', 'staff are')} out of location` : ''}. Clear the needs-attention list first.`
        : 'Every started post is covered and nobody is out of location.')
    : undefined;

  const shiftOpts = [{ value: '', label: 'All shifts' }, ...(dir?.schedules ?? []).filter(s => s.state === 6201).map(s => ({ value: s.schedule_id, label: s.name }))];

  return (
    <div className="w3-cc01" style={{ display: 'contents' }}>
      <PageHead title="Live board" subtitle={`${dayLine(now, tz)}, updated ${fmtHM(ov.data?.as_of ?? now.toISOString(), tz)}`} exportable onExport={exportCsv('live-board', ['Branch', 'Post', 'Required', 'Checked in', 'Short'], agg.map(a => [a.branch, a.post, a.required, a.checked, a.short]))} />
      <FilterBand>
        <ScopeSelects dir={dir} scope={scope} onChange={setScope} />
        <Select label="Shift" options={shiftOpts} value={shift} onChange={e => setShift(e.target.value)} hint="Narrows the coverage table" />
      </FilterBand>
      <Body answer={answer}>
        {waiting ? <Alert tone="info" title={`${plural(waiting, 'check-in')} waiting for approval`}>They are counted on the live reads already. <a href="#/exceptions">Open the exception queue</a> to decide.</Alert> : null}
        {gaps && missing.length ? <Alert tone="warning" title={`Not ready to go live: ${missing.length} ${missing.length === 1 ? 'setting is' : 'settings are'} missing`} action={roleKey === 'owner' ? <Button size="sm" variant="secondary" onClick={() => { location.hash = '#/settings'; }}>Open Settings</Button> : undefined}>
          {missing.map(k => gaps?.keys.find(x => x.key === k)).map((x, i) => <span key={x?.key ?? i} style={{ display: 'block' }}><b>{(x?.key ?? '').replace(/_/g, ' ')}</b>: {x?.blocks ?? 'not set'}{roleKey === 'owner' ? '' : '. Ask the owner.'}</span>)}
        </Alert> : null}
        <Status status={dirStatus} error={dirError} onRetry={dirReload}>
          <Status status={ov.status} error={ov.error} onRetry={ov.reload}>
            <Tiles title="Live presence" subtitle="Every assigned staff member sits in exactly one state. The six figures add up to the total." tiles={tiles1} />
            <Tiles title="Against today's plan" subtitle="Required strength from the workforce plan, per post and shift." tiles={tiles2} />
          </Status>
          <Split side={<>
            <Card title="Needs attention" subtitle={`${plural(attention.length, 'item')}, ordered by staff affected.`}>
              <Status status={cov.status === 'error' ? 'error' : cov.status} error={cov.error} onRetry={cov.reload} empty={attention.length === 0} emptyTitle="Nothing needs attention" emptyText="Every started post is covered and no exception is open.">
                <ul className="cc-list">
                  {attention.map(a => (
                    <li key={a.id}>
                      <p className="cc-item__title">{a.title}</p>
                      <p className="cc-item__why">{a.why}</p>
                      <div className="cc-item__act">
                        {a.kind === 'cause' ? <Button variant="secondary" size="sm" icon="pen-line" disabled={!openAt(a.id)} title={openAt(a.id) ? undefined : 'No open exception at this post to record against'} onClick={() => setCause({ post: a.id, title: a.title })}>Record cause and action</Button> : null}
                        {a.kind === 'map' ? <a href="#/map">Open live map</a> : null}
                        {a.kind === 'queue' ? <a href="#/exceptions">Open exception queue</a> : null}
                      </div>
                    </li>
                  ))}
                </ul>
              </Status>
            </Card>
            <Card title="Live activity" subtitle="Newest first, last 15 minutes.">
              <Status status={act.status} error={act.error} onRetry={act.reload} empty={recent.length === 0} emptyTitle="No events in the last 15 minutes" emptyText="New events appear here as phones sync.">
                <ul className="cc-list cc-feed">
                  {recent.map(a => (
                    <li key={a.event_seq}>
                      <span className="cc-feed__time">{fmtHM(a.at, tz)}</span>
                      <span><p className="cc-item__title">{a.display_name ? `${a.display_name}: ${a.word.toLowerCase()}` : a.word}</p><p className="cc-item__why">{where(a)}</p></span>
                    </li>
                  ))}
                </ul>
              </Status>
            </Card>
          </>}>
            <Card title="Coverage by branch and post" subtitle={`Showing ${agg.length}${posts.length > agg.length ? ' of ' + posts.length : ''} posts with a started shift, ordered by shortfall, largest first.`}>
              <DataTable<PostAgg> status={cov.status} error={cov.error} onRetry={cov.reload} rows={agg} rowKey={r => r.key}
                emptyTitle="No started shift with required strength" emptyText="Set required strength on the workforce plan, or wait for a planned shift to start."
                columns={[
                  { key: 'branch', label: 'Branch', min: 120, flex: 2, render: r => <span className="cc-num-strong">{r.branch}</span> },
                  { key: 'post', label: 'Post', min: 100, flex: 1, render: r => r.post },
                  { key: 'required', label: 'Required', unit: 'staff', min: 90, align: 'right' },
                  { key: 'checked', label: 'Checked in', unit: 'staff', min: 90, align: 'right' },
                  { key: 'short', label: 'Short', unit: 'staff', min: 80, align: 'right' },
                  { key: 'status', label: 'Status', min: 90, render: r => r.short > 0 ? <Badge tone="danger" dot>Short</Badge> : <Badge tone="success" dot>Full</Badge> },
                ]} />
            </Card>
          </Split>
        </Status>
        <CauseDrawer cause={cause} item={cause ? openAt(cause.post) : undefined} onClose={() => setCause(null)} onDone={() => { setCause(null); exc.reload(); }} />
        <Foot items={[
          { term: 'Total staff', definition: 'Staff assigned to any shift today, whether or not that shift has started.' },
          { term: 'On duty', definition: 'Checked in, inside the post area, signal received in the last 5 minutes.', formula: 'latest attendance-event = check_in and geo_inside and last ping within window' },
          { term: 'On duty offline', definition: 'Checked in, but no signal received inside the window.' },
          { term: 'Out of location', definition: 'Checked in, newest position outside the post area. The newest position is the latest location point of the shift, else the check-in.', formula: 'geo_inside = false on the newest position' },
          { term: 'Location lost', definition: 'On duty, not on a break, and no location point for the stale-after time. Listed under needs attention. It is a signal, not an exception, and it is not counted in the six presence figures.', formula: 'now - newest point > location_stale_after_min' },
          { term: 'On break', definition: 'Inside an open break interval of the current shift.' },
          { term: 'Yet to login', definition: 'Assigned to a shift that has started, no check-in yet.' },
          { term: "Today's shift", definition: 'Required strength from the workforce plan, summed over all posts and all shifts today.' },
          { term: 'Shortage', definition: 'Required strength minus staff on duty, over posts whose shift has started and that are short. People on break are not on duty.', formula: 'sum over started posts of max(0, required - on duty)' },
          { term: 'Overtime', definition: 'Staff whose continuous duty passed the overtime threshold set in settings.' },
        ]} notes="The presence states do not overlap. Total staff counts everyone assigned to a shift today. A figure with no source yet shows a dash and the reason, never a zero." sources="Screen CC-01 in ui-flow.md and SCREEN-LIST.md S31. Reads E41, E43, E16 and E101. Writes E18 (record cause and action)." />
      </Body>
    </div>
  );
}
