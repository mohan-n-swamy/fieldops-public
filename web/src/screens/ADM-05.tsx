import { useEffect, useMemo, useState } from 'react';
import { api, errorMessage, isApiError } from '@/api';
import { Alert, Badge, Body, Button, Card, Checkbox, ConfirmDialog, DataTable, FilterBand, Foot, IconButton, Input, PageHead, Select, StateBadge, Tabs, useAsync, usePaged, type Page } from '@/ui';
import { ASSIGNMENT_SOURCE, ASSIGNMENT_STATE, SCHEDULE_STATE } from '@backend/shared/state-codes';
import type { AssignBody, AssignmentListRow, CandidateRow, NoShowBody, NoShowResult, PostPlan, ScheduleRow } from '@backend/shared/wire';
import { Cell2, Muted, cap, daysText, exportCsv, fmtDay, nowHM, listAll, pct, todayIn, useLookups, useNotice } from './w1/kit';

const SOURCE: Record<number, string> = { [ASSIGNMENT_SOURCE.manual]: 'Manual', [ASSIGNMENT_SOURCE.pattern]: 'Pattern', [ASSIGNMENT_SOURCE.swap]: 'Swap', [ASSIGNMENT_SOURCE.replacement]: 'Replacement' };
const LIVE: number[] = [ASSIGNMENT_STATE.proposed, ASSIGNMENT_STATE.confirmed];
const sum = (xs: Array<number | null>) => xs.reduce<number>((s, x) => s + (x ?? 0), 0);

export default function ADM05() {
  const lk = useLookups(); const [notice, ok, fail] = useNotice();
  const [region, setRegion] = useState(''); const [branch, setBranch] = useState(''); const [post, setPost] = useState('');
  const branches = (lk.data?.branches ?? []).filter(b => !region || b.region_ref === region);
  const posts = (lk.data?.posts ?? []).filter(p => p.branch_ref === branch);
  useEffect(() => { if (lk.data && !branches.some(b => b.branch_id === branch)) setBranch(branches[0]?.branch_id ?? ''); }, [lk.data, region]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (lk.data && !posts.some(p => p.post_id === post)) setPost(posts[0]?.post_id ?? ''); }, [lk.data, branch]); // eslint-disable-line react-hooks/exhaustive-deps
  const postRow = lk.data?.posts.find(p => p.post_id === post);
  const plan = useAsync(() => (post ? api.get<PostPlan>(`/v1/posts/${post}/plan`) : Promise.resolve(null)), [post]);
  const shifts = plan.data?.shifts ?? [];
  const [sched, setSched] = useState('');
  useEffect(() => { if (!shifts.some(s => s.schedule_ref === sched)) setSched(shifts[0]?.schedule_ref ?? ''); }, [plan.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const list = usePaged<AssignmentListRow>(c => (post && sched ? api.get<Page<AssignmentListRow>>('/v1/assignments', { post_ref: post, schedule_ref: sched, limit: 25, cursor: c }) : Promise.resolve({ items: [], next_cursor: null })), [post, sched]);
  const shift = shifts.find(s => s.schedule_ref === sched);
  const tz = lk.data?.branches.find(b => b.branch_id === branch)?.time_zone; const today = todayIn(tz);
  const lateOf = (id: string) => lk.data?.schedules.find(s => s.schedule_id === id)?.late_threshold_min;

  const reload = () => { plan.reload(); list.reload(); };
  const confirm = async (r: AssignmentListRow) => { try { await api.post(`/v1/assignments/${r.assignment_ref}/confirm`, {}); ok(`${r.staff_name} confirmed on ${r.post_name}.`); reload(); } catch (e) { fail(e); } };
  const [removing, setRemoving] = useState<AssignmentListRow | null>(null);
  const [adding, setAdding] = useState(false); const [cover, setCover] = useState(false); const [replaceOf, setReplaceOf] = useState<AssignmentListRow | null>(null);

  const rows = shifts.map(s => ({ s, req: s.roles.some(r => r.required != null) ? sum(s.roles.map(r => r.required)) : null, asg: sum(s.roles.map(r => r.assigned)) }));
  const totReq = sum(rows.map(r => r.req)), totAsg = sum(rows.map(r => r.asg));
  const short = rows.filter(r => r.req != null && r.asg < r.req);
  const answer = !postRow ? 'Pick a branch and a post.' : !shifts.length ? `${postRow.branch_name}, ${postRow.name} has no required strength and no assignments yet. Set it in the workforce plan, then assign staff.`
    : `${postRow.branch_name}, ${postRow.name} needs ${totReq} staff across ${shifts.length} schedules and has ${totAsg} assigned.${short.length ? ` ${short.map(r => r.s.name).join(', ')} ${short.length > 1 ? 'are' : 'is'} short by ${short.map(r => r.req! - r.asg).join(', ')}.` : ''}`;
  const cur = list.rows;
  const nConf = cur.filter(r => r.state === ASSIGNMENT_STATE.confirmed).length, nProp = cur.filter(r => r.state === ASSIGNMENT_STATE.proposed).length;

  return <>
    <PageHead title="Assignments" subtitle={`Who works which post on which schedule, updated ${nowHM()}`} exportable onExport={exportCsv('assignments', ['Emp id', 'Staff', 'Role', 'From', 'To'], cur.map(r => [r.employee_code, r.staff_name, r.role_name, r.valid_from, r.valid_to]))} />
    <FilterBand>
      <Select label="Region" value={region} onChange={e => setRegion(e.target.value)} options={[{ value: '', label: 'All regions' }, ...(lk.data?.regions ?? []).map(r => ({ value: r.region_id, label: r.name }))]} />
      <Select label="Branch" value={branch} onChange={e => setBranch(e.target.value)} options={branches.map(b => ({ value: b.branch_id, label: b.name }))} />
      <Select label="Post" value={post} onChange={e => setPost(e.target.value)} hint="Lists posts of the branch" options={posts.map(p => ({ value: p.post_id, label: p.name }))} />
    </FilterBand>
    <Body answer={answer}>
      {notice}
      <Card title={`Schedules on ${postRow?.name ?? 'the post'}`} subtitle={`Required strength from the workforce plan against confirmed and proposed assignments. ${totAsg} of ${totReq} required (${pct(totAsg, totReq)}) are assigned.`}>
        <DataTable status={plan.status} error={plan.error} onRetry={plan.reload} rows={rows} rowKey={r => r.s.schedule_ref} emptyTitle="No schedules on this post" emptyText="A schedule appears once it has required strength or an assignment."
          columns={[
            { key: 'name', label: 'Schedule', min: 140, flex: 2, render: r => <span className="cc-num-strong">{r.s.name}</span> },
            { key: 'days', label: 'Days', min: 100, render: r => daysText(r.s.days) },
            { key: 'hours', label: 'Hours', min: 120, render: r => `${r.s.start_time} to ${r.s.end_time}` },
            { key: 'late', label: 'Late after', unit: 'min', min: 90, align: 'right', render: r => lateOf(r.s.schedule_ref) ?? '' },
            { key: 'req', label: 'Required', unit: 'staff', min: 90, align: 'right', render: r => r.req ?? <Muted>Not set</Muted> },
            { key: 'asg', label: 'Assigned', unit: 'staff', min: 110, align: 'right', render: r => <Cell2 top={r.asg} sub={r.req ? `${pct(r.asg, r.req)} of ${r.req}` : undefined} /> },
            { key: 'gap', label: 'Gap', unit: 'staff', min: 70, align: 'right', render: r => (r.req == null ? '' : r.req - r.asg) },
            { key: 'st', label: 'Status', min: 80, render: r => r.req == null ? <Badge tone="neutral">No plan</Badge> : r.asg < r.req ? <Badge tone="danger" dot>Short</Badge> : <Badge tone="success" dot>Full</Badge> },
          ]} />
      </Card>
      <div className="w1-toolbar">
        <p className="w1-toolbar__count">{postRow ? `${postRow.branch_name}, ${postRow.name}${shift ? ', ' + shift.name : ''}. ${cur.length} assigned${list.hasMore ? ' so far' : ''}: ${nConf} confirmed, ${nProp} proposed.` : ''}</p>
        <div className="w1-toolbar__acts">
          <Button variant="secondary" icon="repeat" disabled={!post} onClick={() => { setReplaceOf(null); setCover(true); setAdding(true); }}>Cover a no-show</Button>
          <Button variant="primary" icon="user-plus" disabled={!post} onClick={() => { setReplaceOf(null); setCover(false); setAdding(true); }}>Add person to post</Button>
        </div>
      </div>
      <Card title="Assigned staff" subtitle="One live assignment per person and schedule. Confirm turns a proposed one into a rostered one. Removing one before the shift cancels it; it is never deleted.">
        <Tabs tabs={shifts.map(s => ({ id: s.schedule_ref, label: s.name, count: sum(s.roles.map(r => r.assigned)) }))} active={sched} onSelect={setSched} />
        <DataTable status={list.status} error={list.error} onRetry={list.reload} rows={cur} hasMore={list.hasMore} loadingMore={list.loadingMore} onMore={list.loadMore} rowKey={r => r.assignment_ref}
          emptyTitle="Nobody is assigned" emptyText="Use Add person to post."
          columns={[
            { key: 'name', label: 'Staff', min: 130, flex: 2, render: r => <Cell2 top={r.staff_name} sub={r.employee_code} strong /> },
            { key: 'role', label: 'Role', min: 80, render: r => cap(r.role_name) },
            { key: 'since', label: 'From', min: 70, render: r => fmtDay(r.valid_from) },
            { key: 'source', label: 'Source', min: 90, render: r => <Cell2 top={SOURCE[r.source] ?? ''} sub={r.replaces_staff_name ? `Covers ${r.replaces_staff_name}` : undefined} /> },
            { key: 'state', label: 'State', min: 90, render: r => <StateBadge code={r.state} dot={false} /> },
            { key: 'act', label: 'Actions', min: 104, align: 'right', render: r => LIVE.includes(r.state) ? <span className="w1-rowacts">
              {r.state === ASSIGNMENT_STATE.proposed ? <IconButton icon="check" size="sm" label={'Confirm ' + r.staff_name} onClick={() => confirm(r)} /> : null}
              <IconButton icon="repeat" size="sm" label={'Replace ' + r.staff_name} onClick={() => { setReplaceOf(r); setCover(true); setAdding(true); }} />
              <IconButton icon="x" size="sm" label={'Remove ' + r.staff_name} onClick={() => setRemoving(r)} />
            </span> : null },
          ]} />
      </Card>
      {adding && post && sched ? <AddPanel key={post + sched + (replaceOf?.assignment_ref ?? '') + cover} cover={cover} post={post} postName={postRow?.name ?? ''} branchName={postRow?.branch_name ?? ''} schedules={(lk.data?.schedules ?? []).filter(x => x.state === SCHEDULE_STATE.active)} sched={sched} replaceOf={replaceOf}
        today={today} onClose={() => setAdding(false)} onDone={n => { ok(`${n} staff assigned.`); reload(); setAdding(false); }} /> : null}
      <ConfirmDialog open={!!removing} title={`Remove ${removing?.staff_name ?? ''}`} body="Cancels the assignment from today. It is kept in the history, never deleted." confirmLabel="Remove" danger
        onCancel={() => setRemoving(null)}
        onConfirm={async reason_text => { const r = removing!; const end = r.valid_from > today ? r.valid_from : today; await api.post(`/v1/assignments/${r.assignment_ref}/cancel`, { end_date: end, reason_text }); ok(`${r.staff_name} removed from ${r.post_name}.`); setRemoving(null); reload(); }} />
      <Foot items={[
        { term: 'Assignment', definition: 'One staff member rostered to one post on one schedule, from a date. It drives the shift the field app shows on Today.' },
        { term: 'Required', definition: 'Staff needed on the post for the schedule, from the workforce plan.' },
        { term: 'Assigned', definition: 'Confirmed and proposed assignments for the post and schedule, with the share of required.', formula: 'assigned / required x 100' },
        { term: 'Gap', definition: 'Required minus assigned. Short when above zero. The live shortage on the board clears on check-in, not on assignment.', formula: 'required - assigned' },
        { term: 'State', definition: 'Proposed: offered, not confirmed. Confirmed: rostered. Fulfilled: attendance covers it. No-show: shift passed without attendance. Cancelled: removed before the shift. Superseded: replaced by another person.' },
        { term: 'Source', definition: 'Manual, Pattern, Swap or Replacement. A replacement names the assignment it replaces (cover mode).' },
        { term: 'Deploy-gate', definition: 'A person can be assigned only when their record is complete and approved in onboarding review.' },
        { term: 'Refusals', definition: 'Record not complete or not approved; an overlapping shift for the same person; approved leave on the dates.' },
      ]} notes="Region is optional, so the branch list is not narrowed until a region is picked. Rows outside the viewer's branches are never shown. Supervisors use the same planner for their own branches." sources="Screen ADM-05 in SCREEN-LIST.md section 10 (S43 card, S37 folded in) and SCOPE-SYNC-R9.md sections 1 and 2. Flows A5, B4, D3." />
    </Body>
  </>;
}

function AddPanel({ cover, today, post, postName, branchName, schedules, sched, replaceOf, onClose, onDone }: { today: string; post: string; postName: string; branchName: string; schedules: ScheduleRow[]; sched: string; replaceOf: AssignmentListRow | null; cover: boolean; onClose: () => void; onDone: (n: number) => void }) {
  const [schedule, setSchedule] = useState(replaceOf?.schedule_ref ?? sched);
  const [role, setRole] = useState('');
  const [from, setFrom] = useState(today); const [to, setTo] = useState(replaceOf ? today : '');
  const [source, setSource] = useState<number>(replaceOf || cover ? ASSIGNMENT_SOURCE.replacement : ASSIGNMENT_SOURCE.manual);
  const [propose, setPropose] = useState(false); const [nsDay, setNsDay] = useState(today);
  const [replaces, setReplaces] = useState(replaceOf?.assignment_ref ?? '');
  const live = source === ASSIGNMENT_SOURCE.replacement && replaceOf && replaces === replaceOf.assignment_ref && LIVE.includes(replaceOf.state); // a live row is first marked no-show for the day, then covered
  const [find, setFind] = useState(''); const [ticked, setTicked] = useState<Set<string>>(new Set()); const [note, setNote] = useState('');
  const [refused, setRefused] = useState<Array<{ name: string; code: string; msg: string }>>([]); const [busy, setBusy] = useState(false);
  const cands = useAsync(() => listAll<CandidateRow>(`/v1/posts/${post}/candidates`, { schedule_ref: schedule, on: from }, 3), [post, schedule, from]);
  const gone = useAsync(async () => {
    if (source !== ASSIGNMENT_SOURCE.replacement) return [];
    const l = await Promise.all([ASSIGNMENT_STATE.no_show, ASSIGNMENT_STATE.cancelled].map(state => listAll<AssignmentListRow>('/v1/assignments', { post_ref: post, schedule_ref: schedule, state, live: false }, 1)));
    return l.flat();
  }, [post, schedule, source]);
  const roles = useMemo(() => { const m = new Map<string, string>(); (cands.data ?? []).forEach(c => m.set(c.role_ref, c.role_key)); return [...m].map(([id, name]) => ({ value: id, label: name })); }, [cands.data]);
  const shown = (cands.data ?? []).filter(c => (!role || c.role_ref === role) && (!find || (c.display_name + ' ' + c.employee_code).toLowerCase().includes(find.toLowerCase())));
  const pickN = [...ticked].filter(i => shown.some(c => c.staff_ref === i)).length;
  const tick = (id: string) => setTicked(p => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const sh = schedules.find(s => s.schedule_id === schedule);

  const assign = async () => {
    setBusy(true); setRefused([]); let n = 0; const bad: typeof refused = [];
    let replacesRef = replaces;
    if (live && replaceOf) { // E100: the day becomes its own no-show row, and the cover names it
      try { const r = await api.post<NoShowResult>(`/v1/assignments/${replaceOf.assignment_ref}/no-show`, { work_date: nsDay, reason_text: note.trim() || 'no-show, covered' } satisfies NoShowBody); replacesRef = r.no_show_ref; }
      catch (e) { setBusy(false); setRefused([{ name: `${replaceOf.staff_name}, ${replaceOf.employee_code}`, code: isApiError(e) ? e.code : '', msg: (isApiError(e) ? e.message : errorMessage(e)).replace(/^[a-z_0-9]+: /, '') }]); return; }
    }
    for (const c of shown.filter(x => ticked.has(x.staff_ref))) {
      const b: AssignBody = { staff_ref: c.staff_ref, post_ref: post, schedule_ref: schedule, role_ref: c.role_ref, valid_from: from, valid_to: to || null, source,
        replaces_assignment_ref: source === ASSIGNMENT_SOURCE.replacement && replacesRef ? replacesRef : null, ends_assignment_ref: null, reason_text: note.trim() || null, ...(propose ? { propose: true } : {}) };
      try { await api.post('/v1/assignments', b); n++; } catch (e) { bad.push({ name: `${c.display_name}, ${c.employee_code}`, code: isApiError(e) ? e.code : '', msg: (isApiError(e) ? e.message : errorMessage(e)).replace(/^[a-z_0-9]+: /, '') }); }
    }
    setBusy(false); setRefused(bad);
    if (n && !bad.length) onDone(n); else if (n) { setTicked(new Set()); cands.reload(); }
  };

  return <Card boxed title={`Add person to ${postName}`} subtitle={`${sh?.name ?? 'Schedule'}, ${branchName}. Candidates pass the deploy-gate, the same-schedule overlap check and the leave check. The server runs the full check on assign; a refusal shows below with its reason.`}>
    <div className="w1-addgrid">
      <div className="w1-form">
        <Select label="Schedule" value={schedule} onChange={e => { setSchedule(e.target.value); setTicked(new Set()); }} options={schedules.map(s => ({ value: s.schedule_id, label: `${s.name}, ${s.start_time} to ${s.end_time}` }))} />
        <Select label="Role on the post" value={role} onChange={e => setRole(e.target.value)} options={[{ value: '', label: 'Any role' }, ...roles]} />
        <div className="w1-form__pair">
          <Input label="From" icon="calendar" type="date" value={from} min={today} onChange={e => setFrom(e.target.value)} />
          <Input label="To" icon="calendar" type="date" value={to} onChange={e => setTo(e.target.value)} hint="Empty means open" />
        </div>
        <Select label="Source" value={String(source)} onChange={e => setSource(Number(e.target.value))} options={[{ value: String(ASSIGNMENT_SOURCE.manual), label: 'Manual' }, { value: String(ASSIGNMENT_SOURCE.replacement), label: 'Replacement for a no-show' }, { value: String(ASSIGNMENT_SOURCE.swap), label: 'Swap' }]} />
        {live ? <Input label="No-show day" icon="calendar" type="date" value={nsDay} max={today} onChange={e => { setNsDay(e.target.value); setFrom(e.target.value); setTo(e.target.value); }} hint={`${replaceOf!.staff_name} is marked no-show for this day, then covered.`} /> : null}
        <Select label="Replaces" value={replaces} onChange={e => setReplaces(e.target.value)} disabled={source !== ASSIGNMENT_SOURCE.replacement} hint="Opens when the source is Replacement. Lists no-show and cancelled assignments on this post."
          options={source === ASSIGNMENT_SOURCE.replacement ? [{ value: '', label: 'Pick one' }, ...(replaceOf ? [{ value: replaceOf.assignment_ref, label: `${replaceOf.staff_name}, ${replaceOf.employee_code} (mark no-show)` }] : []), ...(gone.data ?? []).map(g => ({ value: g.assignment_ref, label: `${g.staff_name}, ${g.employee_code}, ${fmtDay(g.valid_from)}` }))] : [{ value: '', label: 'Not a replacement' }]} />
        <Input label="Note" hint={live ? 'Saved as the no-show reason.' : 'Optional. Saved with the assignment.'} value={note} onChange={e => setNote(e.target.value)} />
        <Checkbox checked={propose} onChange={e => setPropose(e.target.checked)} label="Propose only" hint="Stored as proposed. Confirm it in the table to roster the person." />
      </div>
      <div className="w1-form">
        <Input label="Find staff" icon="search" value={find} onChange={e => setFind(e.target.value)} placeholder="Name or employee id" />
        <p className="cc-item__why">Only people who are approved and whose deploy gate is met can be assigned. <a href="#/onboarding-review">Open Onboarding review</a></p>
        <p className="w1-sublabel">Eligible, {shown.length} of {cands.data?.length ?? 0} found</p>
        {cands.status === 'loading' ? <Muted>Loading</Muted> : cands.status === 'error' ? <Alert tone="danger" title="Could not load candidates">{errorMessage(cands.error)}</Alert>
          : shown.length === 0 ? <Muted>No eligible staff for this schedule on {fmtDay(from)}.</Muted>
          : <ul className="w1-cands">{shown.map(c => <li key={c.staff_ref}><Checkbox checked={ticked.has(c.staff_ref)} onChange={() => tick(c.staff_ref)} label={`${c.display_name}, ${c.employee_code}`} hint={`${c.role_key}. Approved, no leave, free on this schedule.`} /><Badge tone="success">Eligible</Badge></li>)}</ul>}
        <p className="w1-sublabel">Refused, {refused.length}</p>
        {refused.length === 0 ? <Muted>No refusals. If the server declines a pick, the person and the reason show here.</Muted> : refused.map(r => (
          <Alert key={r.name} tone="warning" title={`${r.name}: ${r.code.replace(/_/g, ' ') || 'refused'}`}>{r.msg}
            {/gate|deploy|onboard|approved/i.test(r.code + r.msg) ? <div style={{ marginTop: 'var(--sp-3)' }}><Button variant="secondary" size="sm" icon="clipboard-check" onClick={() => { location.hash = '#/onboarding-review'; }}>Open review</Button></div> : null}
          </Alert>))}
      </div>
    </div>
    <div className="w1-form__btns" style={{ marginTop: 'var(--sp-5)' }}>
      <Button variant="primary" icon="user-plus" disabled={busy || pickN === 0 || (source === ASSIGNMENT_SOURCE.replacement && (!replaces || pickN > 1))} onClick={assign}>{busy ? 'Assigning' : `Assign ${pickN} staff`}</Button>
      <Button variant="ghost" onClick={onClose}>Cancel</Button>
    </div>
  </Card>;
}
