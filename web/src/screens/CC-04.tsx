// CC-04 Events log. Ported from design/v2/CC-04-events-log.html. Reads E43 activity (the day by from and to, older pages by before, total in the answer), E16 exceptions for the follow-up column and E106 for the assignee's name. Read only.
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '@/api';
import { CHECK_REASON, EXCEPTION_ITEM_STATE as EXC } from '@backend/shared/state-codes';
import type { ActivityPage, ExceptionItem, ExceptionList } from '@backend/shared/wire';
import { Badge, Body, Button, Card, DataTable, FilterBand, Foot, Icon, IconButton, Input, PageHead, Select, Split, Status, Tag, stateLabel, useAsync } from '@/ui';
import { exportCsv } from './w1/kit';
import { EXC_KIND_LABEL, dayLine, fmtHM, localDate, localToInstant, tzOf, useCard, useDir, useNudge, type ActivityRow } from './w3/lib';
import { plural, useNow } from './w3/parts';
import './w3/w3.css';

const ICON: Record<string, string> = {
  'Check-in': 'log-in', 'Check-in with PIN': 'key-round', 'Check-out': 'log-out', 'Break started': 'coffee', 'Break ended': 'coffee',
  'Punch held for review': 'shield-alert', 'Punch received': 'inbox', 'Punch after day close': 'alarm-clock', 'Exception raised': 'circle-alert', 'Exception updated': 'circle-check',
};
const REASON: Record<number, string> = {
  [CHECK_REASON.geo_outside]: 'Outside the post area', [CHECK_REASON.geo_low_trust]: 'Location not precise enough', [CHECK_REASON.geo_bad_trust]: 'Location not trusted', [CHECK_REASON.geo_missing]: 'No location sent',
  [CHECK_REASON.device_flagged]: 'Phone flagged', [CHECK_REASON.face_fail]: 'Face check not passed', [CHECK_REASON.face_unavailable_required]: 'Face check could not run', [CHECK_REASON.clock_skew]: 'Phone clock is off',
  [CHECK_REASON.off_plan]: 'Not on the plan', [CHECK_REASON.staff_not_active]: 'Staff member not active',
};
type Follow = 'open' | 'done' | 'none';
const FOLLOW: Record<Follow, ReactNode> = { open: <Badge tone="danger" dot>Open</Badge>, done: <Badge tone="success" dot>Resolved</Badge>, none: <Badge tone="neutral">Record only</Badge> };
const STEP = 50;
const OPEN_STATES: number[] = [EXC.raised, EXC.open, EXC.escalated];

export default function CC04() {
  const now = useNow();
  const [params, setParams] = useSearchParams();
  const postRef = params.get('post') ?? '';
  const { dir } = useDir();
  const [branch, setBranch] = useState('');
  const [day, setDay] = useState('');
  const [who, setWho] = useState('');
  const [type, setType] = useState('');
  const [follow, setFollow] = useState('');
  const [sel, setSel] = useState<string | null>(null);

  const tz = tzOf(dir, branch);
  const today = localDate(now, tz);
  const date = day || today;
  // The chosen local day as two instants. The first page is the newest STEP events of the day; "Load older events" asks for the next page before the oldest seen (E43 `before`).
  const from = localToInstant(date, '00:00', tz) ?? undefined, to = localToInstant(localDate(new Date(Date.parse(from ?? now.toISOString()) + 30 * 3600_000), tz), '00:00', tz) ?? undefined;
  const act = useAsync(() => api.get<ActivityPage>('/v1/command-center/activity', { branch_ref: branch, post_ref: postRef, from, to, limit: STEP }), [branch, postRef, from, to]);
  const [older, setOlder] = useState<ActivityRow[]>([]); const [olderBusy, setOlderBusy] = useState(false);
  useEffect(() => setOlder([]), [branch, postRef, from]);
  const first = act.data?.items;
  const items = useMemo(() => [...(first ?? []), ...older.filter(o => !(first ?? []).some(i => i.event_seq === o.event_seq))], [first, older]);
  const total = act.data?.total ?? 0;
  const loadOlder = async () => {
    setOlderBusy(true);
    try { const p = await api.get<ActivityPage>('/v1/command-center/activity', { branch_ref: branch, post_ref: postRef, from, to, limit: STEP, before: items.at(-1)?.event_seq }); setOlder(o => [...o, ...p.items]); } finally { setOlderBusy(false); }
  };
  const open = useAsync(() => api.get<ExceptionList>('/v1/exceptions', { branch_ref: branch, post_ref: postRef, limit: 200 }), [branch, postRef]);
  const done = useAsync(() => api.get<ExceptionList>('/v1/exceptions', { branch_ref: branch, post_ref: postRef, state: EXC.resolved, limit: 200 }), [branch, postRef]);
  useNudge(() => { act.reload(); open.reload(); done.reload(); });

  const byRef = useMemo(() => {
    const m = new Map<string, ExceptionItem>();
    for (const e of [...(done.data?.items ?? []), ...(open.data?.items ?? [])]) { m.set(e.exception_id, e); m.set(e.source_ref, e); }
    return m;
  }, [open.data, done.data]);
  const followOf = (a: ActivityRow): Follow => { const e = byRef.get(a.entity_id); return !e ? 'none' : OPEN_STATES.includes(e.state) ? 'open' : e.state === EXC.resolved ? 'done' : 'none'; };
  const detail = (a: ActivityRow): string => {
    const p = (a.payload ?? {}) as Record<string, unknown>;
    if (a.kind === 'exception.created') { const e = byRef.get(a.entity_id); return e ? `${EXC_KIND_LABEL[e.kind] ?? 'Exception'}, waits for a supervisor` : 'Waits for a supervisor'; }
    if (a.kind === 'exception.moved') return `${stateLabel(Number(p.from))} to ${stateLabel(Number(p.to))}`;
    if (Array.isArray(p.reasons) && p.reasons.length) return (p.reasons as number[]).map(r => REASON[r] ?? 'Check reason ' + r).join(', ');
    if (a.kind === 'attendance.accepted') return Number(p.fallback_reason) > 0 ? 'Face check not used, PIN used' : 'Checks passed';
    if (a.kind === 'attendance.received') return 'Waiting for its checks';
    return '';
  };

  const rows = items.filter(a => localDate(new Date(a.at), tz) === date
    && (!who || (a.display_name ?? '').toLowerCase().includes(who.toLowerCase()) || (a.staff_ref ?? '').startsWith(who.toLowerCase()))
    && (!type || a.word === type) && (!follow || followOf(a) === follow));
  const words = [...new Set(items.map(a => a.word))].sort();
  const selected = rows.find(r => String(r.event_seq) === sel) ?? rows.find(r => followOf(r) === 'open') ?? rows[0];
  const assignee = useCard(byRef.get(selected?.entity_id ?? '')?.assigned_to).data;
  const placeOf = (a: ActivityRow) => { const p = a.post_ref ? dir?.post.get(a.post_ref) : undefined; return { branch: p?.branch_name ?? '-', post: p?.name ?? '' }; };
  const history = selected?.staff_ref ? items.filter(a => a.staff_ref === selected.staff_ref && localDate(new Date(a.at), tz) === localDate(new Date(selected.at), tz)).sort((a, b) => a.event_seq - b.event_seq) : [];
  const openList = open.data?.items.filter(e => OPEN_STATES.includes(e.state)) ?? [];
  const byKind = Object.entries(openList.reduce<Record<string, number>>((m, e) => { const k = (EXC_KIND_LABEL[e.kind] ?? 'other').toLowerCase(); m[k] = (m[k] ?? 0) + 1; return m; }, {})).map(([k, n]) => `${n} ${k}`).join(', ');
  const latest = items[0];
  const answer = act.status === 'ready' && open.status === 'ready'
    ? `${total === 0 ? 'No events' : plural(total, 'event')} ${date === today ? 'today' : 'on ' + date}${latest && date === today ? ` up to ${fmtHM(latest.at, tz, true)}` : ''}. ${openList.length ? `${openList.length} still need a supervisor: ${byKind}.` : 'None needs a supervisor.'}`
    : undefined;

  return (
    <div className="w3-cc04" style={{ display: 'contents' }}>
      <PageHead title="Events log" subtitle={`${dayLine(now, tz)}, updated ${fmtHM(latest?.at ?? now.toISOString(), tz, true)}. Read only.`} exportable onExport={exportCsv('events-' + date, ['Time', 'Event', 'Detail', 'Person', 'Branch', 'Post', 'Follow-up'], rows.map(r => [fmtHM(r.at, tz, true), r.word, detail(r), r.display_name ?? 'System', placeOf(r).branch, placeOf(r).post, followOf(r)]))} />
      <FilterBand>
        <Input style={{ flexBasis: '260px' }} label="Date range" type="date" icon="calendar" value={date} max={today} onChange={e => setDay(e.target.value)} hint="One day, newest first, 50 at a time." />
        <Input style={{ flexBasis: '180px' }} label="Person" icon="search" placeholder="Name or staff id" value={who} onChange={e => setWho(e.target.value)} />
        <Select label="Branch" options={[{ value: '', label: 'All branches' }, ...(dir?.branches ?? []).map(b => ({ value: b.branch_id, label: b.name }))]} value={branch} onChange={e => setBranch(e.target.value)} />
        <Select label="Type" options={[{ value: '', label: 'All types' }, ...words.map(w => ({ value: w, label: w }))]} value={type} onChange={e => setType(e.target.value)} />
        <Select label="Follow-up" options={[{ value: '', label: 'All' }, { value: 'open', label: 'Open' }, { value: 'done', label: 'Resolved' }, { value: 'none', label: 'Record only' }]} value={follow} onChange={e => setFollow(e.target.value)} />
        {postRef ? <div><span className="ui-field__label">Post</span><div><Tag onRemove={() => setParams({})}>{dir?.post.get(postRef)?.name ?? 'One post'}</Tag></div></div> : null}
      </FilterBand>
      <Body answer={answer}>
        <Split side={
          <Card title="Event history" subtitle={selected ? `${selected.word}, ${selected.display_name ?? 'System'}, ${fmtHM(selected.at, tz, true)}` : 'Pick an event'}>
            <Status status="ready" empty={!selected} emptyTitle="No event selected" emptyText="Pick an event to see this person's day.">
              {selected ? <>
                <dl className="cc-kv">
                  <dt>Branch and post</dt><dd>{placeOf(selected).branch}{placeOf(selected).post ? ', ' + placeOf(selected).post : ''}</dd>
                  <dt>Follow-up</dt><dd>{FOLLOW[followOf(selected)]}</dd>
                  <dt>Assigned to</dt><dd>{byRef.get(selected.entity_id)?.assigned_to ? assignee?.display_name ?? 'Another person' : 'Not assigned'}</dd>
                </dl>
                <p className="cc-item__why">{selected.staff_ref ? "This person's day so far, oldest first." : 'This event has no person.'}</p>
                <ul className="cc-steps">
                  {history.map(h => (
                    <li key={h.event_seq}>
                      <span className="cc-steps__time">{fmtHM(h.at, tz, true)}</span>
                      <span><p className="cc-item__title">{h.word}</p><p className="cc-item__why">{[detail(h), (() => { const p = placeOf(h); return p.post ? `${p.branch}, ${p.post}` : ''; })()].filter(Boolean).join('. ')}</p></span>
                    </li>
                  ))}
                </ul>
                <div className="cc-links"><a href="#/exceptions">Open in exception queue</a><a href="#/map">Show on live map</a></div>
              </> : null}
            </Status>
          </Card>
        }>
          <Card title="Events, newest first" subtitle={`${(date === today ? dayLine(now, tz) : dayLine(new Date(date + 'T12:00:00Z'), 'UTC'))}. Every punch, break and exception in the filter range. Times to the second, in the branch's time zone.`}>
            <DataTable<ActivityRow> status={act.status} error={act.error} onRetry={act.reload} rows={rows} rowKey={r => String(r.event_seq)}
              emptyTitle="No events for this filter" emptyText="Try another day, or clear a filter. Phones send events when they sync."
              columns={[
                { key: 't', label: 'Time', min: 76, render: r => <span className="cc-time">{fmtHM(r.at, tz, true)}</span> },
                { key: 'type', label: 'Event', min: 150, flex: 2, render: r => (
                  <span className="cc-cell2"><span className="cc-type"><Icon name={ICON[r.word] ?? 'activity'} size={16} /><span className="cc-num-strong">{r.word}</span></span><span className="cc-cell2__sub">{detail(r)}</span></span>) },
                { key: 'who', label: 'Person', min: 104, render: r => r.display_name ?? 'System' },
                { key: 'branch', label: 'Branch and post', min: 104, render: r => <span className="cc-cell2"><span>{placeOf(r).branch}</span><span className="cc-cell2__sub">{placeOf(r).post}</span></span> },
                { key: 'follow', label: 'Follow-up and history', min: 136, render: r => (
                  <span className="cc-follow">{FOLLOW[followOf(r)]}{r.event_seq === selected?.event_seq ? <Tag>Viewing</Tag> : <IconButton icon="history" size="sm" label={`History of ${r.word}, ${r.display_name ?? 'System'}, ${fmtHM(r.at, tz, true)}`} onClick={() => setSel(String(r.event_seq))} />}</span>) },
              ]} />
            <div className="cc-toolbar">
              <p className="cc-toolbar__count">Showing {rows.length} of {total} events on this day ({items.length} read). New events arrive at the top.</p>
              <Button variant="secondary" size="sm" icon="chevron-down" disabled={olderBusy || items.length >= total} onClick={() => void loadOlder()}>Load older events</Button>
            </div>
          </Card>
        </Split>
        <Foot items={[
          { term: 'Event', definition: 'One recorded change for one person: a check-in or check-out, a break start or end, a punch held for review, or an exception raised or updated.' },
          { term: 'Time', definition: "When the server recorded the event, to the second, shown in the branch's time zone. Events sent later from an offline phone are placed by the time they were recorded." },
          { term: 'Follow-up', definition: 'Open: the event raised an exception a supervisor has not closed. Resolved: closed in the exception queue. Record only: nothing to follow up.' },
          { term: 'Punch held for review', definition: 'A punch whose checks did not pass: outside the post area, no location, or face check not passed. A supervisor decides.' },
          { term: 'Check-in with PIN', definition: 'Check-in where the face check was not used and the PIN fallback was used.' },
        ]} notes="This screen writes nothing. Closing an exception happens in the exception queue (SUP-02). Left post area, back in post area, went offline, task and incident events are not recorded yet, so none shows here." sources="Screen CC-04 in SCREEN-LIST.md section 10 (old id S33), flow H3 in FLOWS.md. Reads E43, E16 and E106." />
      </Body>
    </div>
  );
}
