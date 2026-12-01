import { useMemo, useState } from 'react';
import { api } from '@/api';
import { Badge, Body, Button, Card, DataTable, FilterBand, Foot, IconButton, one, Input, PageHead, Select, StatTile, Status, ConfirmDialog, useAsync } from '@/ui';
import { PLAN_CHANGE_STATE, SCHEDULE_STATE } from '@backend/shared/state-codes';
import type { DemandBody, DemandResult, PlanChangeBody, PlanChangeRow, PostPlan, WorkforcePlan, WorkforcePlanRow } from '@backend/shared/wire';
import { Cell2, FormDialog, Muted, addDays, cap, exportCsv, fmtDay, pct, todayLocal, useLookups, useNotice } from './w1/kit';

type PRow = WorkforcePlanRow & { id: string };
const WD = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const monday = (d: string) => { const t = new Date(d + 'T00:00:00Z'); return addDays(d, -((t.getUTCDay() + 6) % 7)); };
const dow = (d: string) => ((new Date(d + 'T00:00:00Z').getUTCDay() + 6) % 7) + 1;
const MAX_DAYS = 14;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
/** the 7 weekday inputs for a schedule that runs on `days` (1 Mon to 7 Sun): the same number on each running day, empty on the others */
const fillWd = (days: number[], n: string) => WD.map((_, i) => (days.includes(i + 1) ? n : ''));

export default function ADM07() {
  const lk = useLookups(); const [notice, ok, fail] = useNotice();
  const [from, setFrom] = useState(monday(todayLocal())); const [to, setTo] = useState(addDays(monday(todayLocal()), 6));
  const [branch, setBranch] = useState(''); const [post, setPost] = useState(''); const [sched, setSched] = useState(''); const [status, setStatus] = useState('');
  const days = useMemo(() => { const l: string[] = []; for (let d = from; d <= to && l.length < MAX_DAYS; d = addDays(d, 1)) l.push(d); return l; }, [from, to]);
  const [tick, setTick] = useState(0);
  // E95: the whole grid in one read (post x schedule x role, weekday strengths, draft or active), and the one-date changes
  const plan = useAsync(() => api.get<WorkforcePlan>('/v1/workforce-plan', { branch_ref: branch || null }), [branch, tick]);
  const changes = useAsync(() => api.get<{ items: PlanChangeRow[] }>('/v1/plan-changes', { branch_ref: branch || null, from, to, state: 'all' }), [branch, from, to, tick]);
  const reload = () => setTick(t => t + 1);

  const rows: PRow[] = useMemo(() => (plan.data?.rows ?? []).filter(r => (!post || r.post_ref === post) && (!sched || r.schedule_ref === sched) && (!status || (status === 'sup' ? false : String(r.state ?? 'none') === status)))
    .map(r => ({ ...r, id: `${r.post_ref}|${r.schedule_ref}|${r.role_ref}` })), [plan.data, post, sched, status]);
  // a one-date "not running" change shows as Off on that date; the grid reads the weekday value otherwise
  const notRunning = useMemo(() => new Set((changes.data?.items ?? []).filter(c => c.state === PLAN_CHANGE_STATE.scheduled && c.change_kind === 1).map(c => `${c.post_ref}|${c.schedule_ref}|${c.work_date}`)), [changes.data]);
  const req = (r: PRow, d: string): number | null => (r.weekday_required == null || notRunning.has(`${r.post_ref}|${r.schedule_ref}|${d}`) ? null : r.weekday_required[dow(d) - 1] ?? null);
  const week = (r: PRow) => (r.weekday_required == null ? null : days.reduce((s, d) => s + (req(r, d) ?? 0), 0));
  const dayTot = days.map(d => rows.reduce((s, r) => s + (req(r, d) ?? 0), 0));
  const grand = dayTot.reduce((a, b) => a + b, 0), busiest = Math.max(0, ...dayTot);
  const nActive = rows.filter(r => r.state === 1902).length, nDraft = rows.filter(r => r.state === 1901).length, nUnset = rows.filter(r => r.state === null).length;
  const draftTot = rows.filter(r => r.state === 1901).reduce((s, r) => s + (week(r) ?? 0), 0);
  const byBranch = useMemo(() => { const m = new Map<string, { name: string; posts: Set<string>; wk: number; san: number | null; max: number[] }>(); rows.forEach(r => { const b = m.get(r.branch_ref) ?? { name: r.branch_name, posts: new Set(), wk: 0, san: null, max: days.map(() => 0) }; b.posts.add(r.post_ref); b.wk += week(r) ?? 0; if (r.sanctioned != null) b.san = (b.san ?? 0) + r.sanctioned; days.forEach((d, i) => { b.max[i] = b.max[i]! + (req(r, d) ?? 0); }); m.set(r.branch_ref, b); }); return [...m.entries()].map(([id, b]) => ({ id, ...b, posts: b.posts.size, weekday: Math.max(0, ...b.max) })); }, [rows, days, notRunning]); // eslint-disable-line react-hooks/exhaustive-deps
  const unsetRows = rows.filter(r => r.state === null);

  // New plan form
  const blank = { from: todayLocal(), branch: '', post: '', schedule: '', role: '', required: '1', sanctioned: '', wd: WD.map(() => '') };
  const [nf, setNf] = useState(blank); const [busy, setBusy] = useState(false);
  const fPosts = (lk.data?.posts ?? []).filter(p => p.branch_ref === nf.branch);
  const fRoles = (lk.data?.roles ?? []).filter(r => r.role_type != null || r.role_key === 'supervisor');
  const fSched = (lk.data?.schedules ?? []).filter(s => s.state === SCHEDULE_STATE.active);
  const schedDays = (id: string) => lk.data?.schedules.find(s => s.schedule_id === id)?.days ?? [1, 2, 3, 4, 5, 6, 7];
  const formPlan = useAsync(() => (nf.post ? api.get<PostPlan>(`/v1/posts/${nf.post}/plan`) : Promise.resolve(null)), [nf.post, tick]);
  const cur = formPlan.data?.shifts.find(s => s.schedule_ref === nf.schedule)?.roles.find(r => r.role_ref === nf.role);
  const wdNums = nf.wd.map(v => (v.trim() === '' ? null : Number(v)));
  const wdOk = nf.wd.every(v => v.trim() === '' || /^\d+$/.test(v)) && wdNums.some(v => v != null);
  const valid = nf.post && nf.schedule && nf.role && wdOk && (nf.sanctioned === '' || /^\d+$/.test(nf.sanctioned));
  const edit = (r: PRow) => { const w = r.weekday_required ?? fillWd(schedDays(r.schedule_ref), '1'); setNf({ from: todayLocal(), branch: r.branch_ref, post: r.post_ref, schedule: r.schedule_ref, role: r.role_ref, required: String(Math.max(0, ...w.map(v => Number(v ?? 0)))), sanctioned: r.sanctioned != null ? String(r.sanctioned) : '', wd: w.map(v => (v == null ? '' : String(v))) }); document.getElementById('w1-newplan')?.scrollIntoView({ block: 'center' }); };
  const put = async (draft: boolean) => {
    setBusy(true);
    const weekday_required = wdNums;
    const b: DemandBody = { schedule_ref: nf.schedule, role_ref: nf.role, required: Math.max(0, ...weekday_required.map(v => v ?? 0)), sanctioned: nf.sanctioned === '' ? null : Number(nf.sanctioned), weekday_required, draft,
      ...(new Date(nf.from + 'T00:00:00') > new Date() ? { effective_from: new Date(nf.from + 'T00:00:00').toISOString() } : {}) };
    try { const r = await api.put<DemandResult>(`/v1/posts/${nf.post}/demand`, b); ok(!r.changed ? 'No change: the plan already says this.' : draft ? 'Saved as a draft. Nothing reads it until it is put in force.' : 'Plan put in force. The old row is kept as superseded.'); reload(); }
    catch (e) { fail(e); } finally { setBusy(false); }
  };

  // single-date changes
  const [chg, setChg] = useState<{ post: string; schedule: string; date: string; kind: '1' | '2'; end: string } | null>(null);
  const [withdraw, setWithdraw] = useState<PlanChangeRow | null>(null);
  const chgSched = (lk.data?.schedules ?? []).filter(s => s.state === SCHEDULE_STATE.active);

  const statusBadge = (r: PRow) => r.state === 1902 ? <Badge tone="success" dot>Active</Badge> : r.state === 1901 ? <Badge tone="info" dot>Draft</Badge> : <Badge tone="danger" dot>Not set</Badge>;
  const dayCell = (i: number) => (r: PRow | { total: true }) => { if ('total' in r) return <span className="w1-total">{dayTot[i]}</span>; const v = req(r, days[i]!); return v == null ? <span className="w1-off">{r.weekday_required == null ? 'Unset' : 'Off'}</span> : v; };
  type TR = PRow | { total: true; id: string };
  const tableRows: TR[] = rows.length ? [...rows, { total: true, id: 'total' }] : [];
  const posts5 = new Set(rows.map(r => r.post_ref)).size;
  const cols = [
    { key: 'bp', label: 'Branch and post', min: 130, flex: 2, render: (r: TR) => 'total' in r ? <Cell2 top="Total" sub={`${one(rows.length, 'row')}, ${one(posts5, 'post')}`} strong /> : <Cell2 top={r.branch_name} sub={r.post_name} strong /> },
    { key: 'sc', label: 'Schedule', min: 100, render: (r: TR) => 'total' in r ? null : <Cell2 top={r.schedule_name} sub={cap(r.role_name)} /> },
    ...days.map((d, i) => ({ key: d, label: `${WD[dow(d) - 1]} ${Number(d.slice(8))}`, unit: 'staff', min: 48, align: 'right' as const, render: dayCell(i) as (r: TR) => React.ReactNode })),
    { key: 'wk', label: 'Range', unit: 'staff-shifts', min: 104, align: 'right' as const, render: (r: TR) => 'total' in r ? <span className="w1-total">{grand}</span> : week(r) == null ? <span className="w1-off">Unset</span> : <span className="cc-num-strong">{week(r)}</span> },
    { key: 'st', label: 'Status', min: 86, render: (r: TR) => 'total' in r ? null : statusBadge(r) },
    { key: 'act', label: 'Actions', min: 64, align: 'right' as const, render: (r: TR) => 'total' in r ? null : <span className="w1-rowacts"><IconButton icon="pen-line" size="sm" label={`Edit ${r.branch_name}, ${r.post_name}, ${r.schedule_name}`} onClick={() => edit(r)} /></span> },
  ];
  const rangeText = days.length ? `${fmtDay(days[0])} to ${fmtDay(days[days.length - 1])}` : 'No days';
  const chgRows = changes.data?.items ?? [];

  return <>
    <PageHead title="Workforce plan" subtitle={`Required strength per post and schedule, ${rangeText}`} exportable onExport={exportCsv('workforce-plan', ['Branch', 'Post', 'Schedule', 'Role', 'Status', ...days, 'Range'], rows.map(r => [r.branch_name, r.post_name, r.schedule_name, r.role_name, r.state === 1902 ? 'Active' : r.state === 1901 ? 'Draft' : 'Not set', ...days.map(d => req(r, d)), week(r)]))} />
    <FilterBand>
      <Input style={{ flex: '0 1 170px' }} icon="calendar" label="From" type="date" value={from} onChange={e => e.target.value && setFrom(e.target.value)} />
      <Input style={{ flex: '0 1 170px' }} icon="calendar" label="To" type="date" value={to} min={from} onChange={e => e.target.value && setTo(e.target.value)} hint={`Shows up to ${MAX_DAYS} days`} />
      <Select style={{ flex: '0 1 170px' }} label="Branch" value={branch} onChange={e => { setBranch(e.target.value); setPost(''); }} options={[{ value: '', label: 'All branches' }, ...(lk.data?.branches ?? []).map(b => ({ value: b.branch_id, label: b.name }))]} />
      <Select style={{ flex: '0 1 170px' }} label="Post" value={post} onChange={e => setPost(e.target.value)} disabled={!branch} hint={branch ? undefined : 'Pick a branch first'} options={[{ value: '', label: 'All posts' }, ...(lk.data?.posts ?? []).filter(p => p.branch_ref === branch).map(p => ({ value: p.post_id, label: p.name }))]} />
      <Select style={{ flex: '0 1 170px' }} label="Schedule" value={sched} onChange={e => setSched(e.target.value)} options={[{ value: '', label: 'All schedules' }, ...(lk.data?.schedules ?? []).map(s => ({ value: s.schedule_id, label: s.name }))]} />
      <Select style={{ flex: '0 1 170px' }} label="Status" value={status} onChange={e => setStatus(e.target.value)} options={[{ value: '', label: 'All statuses' }, { value: '1902', label: 'Active' }, { value: '1901', label: 'Draft' }, { value: 'none', label: 'Not set' }, { value: 'sup', label: 'Superseded' }]} />
    </FilterBand>
    <Body answer={plan.status !== 'ready' ? 'Loading the plan.' : rows.length === 0 ? (status === 'sup' ? 'Superseded rows are kept in the history of each post, not in this grid.' : 'No post and schedule rows in this selection. Put a plan in force below.') : `This range needs ${grand} staff-shifts, up to ${busiest} staff on the busiest day.${unsetRows.length ? ` ${unsetRows[0]!.branch_name}, ${unsetRows[0]!.post_name}, ${unsetRows[0]!.schedule_name} has no required strength, so its coverage shows no data. Set it first.` : ''}`}>
      {notice}
      <Card title="Plan totals" subtitle={`${rangeText}, all branches in scope.`}>
        <div className="w1-tiles4">
          <StatTile label="Required in range" value={grand} unit="staff-shifts" sub={`Includes ${draftTot} in draft rows, ${pct(draftTot, grand)} of ${grand}`} />
          <StatTile label="Busiest day" value={busiest} unit="staff" sub={busiest ? `${pct(busiest, grand)} of the range` : 'No required strength'} />
          <StatTile label="Rows set" value={nActive} unit="rows" sub={`${pct(nActive, rows.length)} of ${rows.length} post and schedule rows`} />
          <StatTile label="Rows in draft" value={nDraft} unit="rows" sub={`${pct(nDraft, rows.length)} of ${rows.length} rows, not yet used for coverage`} />
        </div>
      </Card>
      <div className="w1-toolbar">
        <p className="w1-toolbar__count">Showing {rows.length} post and schedule rows in {byBranch.length} branches. {nActive} active, {nDraft} draft, {nUnset} not set.</p>
        <div className="w1-toolbar__acts"><Button variant="primary" icon="plus" onClick={() => document.getElementById('w1-newplan')?.scrollIntoView({ block: 'center' })}>New plan</Button></div>
      </div>
      <Card title="Required strength by post and schedule" subtitle="One row per post, schedule and role. Off means the schedule does not run that day.">
        <DataTable status={plan.status} error={plan.error} onRetry={plan.reload} rows={tableRows} rowKey={r => r.id} columns={cols} emptyTitle="No plan rows" emptyText="A post shows here once it has required strength or an assignment." />
      </Card>
      <div className="w1-split">
        <div className="w1-stack">
          <Card title="Totals by branch" subtitle={`Shares are of ${grand} staff-shifts in the range. Sanctioned comes from the client contract.`}>
            <DataTable rows={byBranch} rowKey={b => b.id} emptyTitle="No branches in this selection" columns={[
              { key: 'b', label: 'Branch', min: 130, flex: 2, render: b => <span className="cc-num-strong">{b.name}</span> },
              { key: 'p', label: 'Posts', unit: 'posts', min: 70, align: 'right', render: b => b.posts },
              { key: 'w', label: 'Required weekday', unit: 'staff', min: 110, align: 'right', render: b => b.weekday },
              { key: 's', label: 'Sanctioned', unit: 'staff', min: 100, align: 'right', render: b => b.san ?? <Muted>Not set</Muted> },
              { key: 't', label: 'Range', unit: 'staff-shifts', min: 110, align: 'right', render: b => <Cell2 top={b.wk} sub={pct(b.wk, grand)} strong /> },
            ]} />
          </Card>
          <Card title="Single-date changes" subtitle={`One date of a schedule at one post, changed or not running. ${chgRows.length} ${chgRows.length === 1 ? 'change' : 'changes'} in the range.`}>
            <DataTable status={changes.status} error={changes.error} onRetry={changes.reload} rows={chgRows} rowKey={c => c.plan_change_id} emptyTitle="No single-date changes" emptyText="Use Change one date to stop a schedule on one day or end it early." columns={[
              { key: 'd', label: 'Date', min: 90, render: c => fmtDay(c.work_date) },
              { key: 'w', label: 'Post and schedule', min: 150, flex: 2, render: c => <Cell2 top={`${c.branch_name}, ${c.post_name}`} sub={c.schedule_name} strong /> },
              { key: 'c', label: 'Change', min: 150, flex: 2, render: c => <Cell2 top={c.change_kind === 1 ? 'Not running this date' : `Ends ${c.end_time}`} sub={c.reason_text} /> },
              { key: 's', label: 'Status', min: 90, render: c => c.state === PLAN_CHANGE_STATE.withdrawn ? <Badge tone="neutral">Withdrawn</Badge> : <Badge tone="success" dot>Scheduled</Badge> },
              { key: 'a', label: 'Actions', min: 80, align: 'right', render: c => c.state === PLAN_CHANGE_STATE.scheduled ? <span className="w1-rowacts"><IconButton icon="undo-2" size="sm" label={`Withdraw the change on ${fmtDay(c.work_date)}`} onClick={() => setWithdraw(c)} /></span> : null },
            ]} />
            <div className="w1-toolbar" style={{ marginTop: 'var(--sp-4)' }}><Button variant="secondary" icon="calendar-x" onClick={() => setChg({ post: post || '', schedule: sched || '', date: addDays(todayLocal(), 1), kind: '1', end: '' })}>Change one date</Button></div>
          </Card>
        </div>
        <div id="w1-newplan"><Card boxed title="New plan" subtitle="Sets required strength for one post, schedule and role from a date. Put it in force, or save a draft that nothing reads yet. The old row is kept as superseded.">
          <div className="w1-form">
            <div className="w1-form__pair">
              <Input label="From" icon="calendar" type="date" value={nf.from} onChange={e => setNf({ ...nf, from: e.target.value })} hint="A past date means now" />
              <Input label="To" icon="calendar" disabled placeholder="Open" hint="A plan runs until the next change." />
            </div>
            <div className="w1-form__pair">
              <Select label="Branch" value={nf.branch} onChange={e => setNf({ ...nf, branch: e.target.value, post: '' })} options={[{ value: '', label: 'Pick a branch' }, ...(lk.data?.branches ?? []).map(b => ({ value: b.branch_id, label: b.name }))]} />
              <Select label="Post" value={nf.post} onChange={e => setNf({ ...nf, post: e.target.value })} options={[{ value: '', label: 'Pick a post' }, ...fPosts.map(p => ({ value: p.post_id, label: p.name }))]} />
            </div>
            <div className="w1-form__pair">
              <Select label="Schedule" value={nf.schedule} onChange={e => setNf({ ...nf, schedule: e.target.value, wd: fillWd(schedDays(e.target.value), nf.required) })} options={[{ value: '', label: 'Pick a schedule' }, ...fSched.map(s => ({ value: s.schedule_id, label: s.name }))]} />
              <Select label="Role" value={nf.role} onChange={e => setNf({ ...nf, role: e.target.value })} options={[{ value: '', label: 'Pick a role' }, ...fRoles.map(r => ({ value: r.role_id, label: cap(r.name) }))]} />
            </div>
            <div className="w1-form__pair">
              <Input label="Required staff" type="number" min="0" value={nf.required} onChange={e => setNf({ ...nf, required: e.target.value, wd: fillWd(schedDays(nf.schedule), e.target.value) })} hint="Per day the schedule runs. Fills the weekdays below." />
              <Input label="Sanctioned staff" type="number" min="0" value={nf.sanctioned} onChange={e => setNf({ ...nf, sanctioned: e.target.value })} hint="Optional. From the client contract." />
            </div>
            <fieldset className="w1-days"><legend>Per weekday (empty means not running)</legend>
              {WD.map((n, i) => <Input key={n} label={n} type="number" min="0" value={nf.wd[i] ?? ''} onChange={e => setNf({ ...nf, wd: nf.wd.map((v, j) => (j === i ? e.target.value : v)) })} />)}
            </fieldset>
            <dl className="w1-kv">
              <dt>Current plan for this row</dt><dd>{cur?.required != null ? `${cur.required} staff` : 'Not set'}{cur?.draft ? `, draft ${cur.draft.required}` : ''}</dd>
              <dt>Assigned staff now</dt><dd>{cur ? `${cur.assigned} staff` : '0 staff'}</dd>
              <dt>Sanctioned under contract</dt><dd>{cur?.sanctioned != null ? `${cur.sanctioned} staff` : 'Not set'}</dd>
            </dl>
            <div className="w1-form__btns">
              <Button variant="primary" disabled={!valid || busy} onClick={() => put(false)}>{busy ? 'Saving' : 'Put in force'}</Button>
              <Button variant="secondary" disabled={!valid || busy} onClick={() => put(true)}>Save draft</Button>
              <Button variant="ghost" onClick={() => setNf(blank)}>Cancel</Button>
            </div>
          </div>
        </Card></div>
      </div>
      <FormDialog open={!!chg} title="Change one date" body="One date of a schedule at one post. The pattern itself is unchanged." confirmLabel="Save change" canSubmit={!!chg && !!chg.post && !!chg.schedule && !!chg.date && (chg.kind === '1' || HHMM.test(chg.end))} onCancel={() => setChg(null)}
        onSubmit={async reason_text => { const b: PlanChangeBody = { schedule_ref: chg!.schedule, work_date: chg!.date, change_kind: chg!.kind === '1' ? 1 : 2, ...(chg!.kind === '2' ? { end_time: chg!.end } : {}), reason_text }; await api.post(`/v1/posts/${chg!.post}/plan-changes`, b); ok('Date change saved.'); setChg(null); reload(); }}>
        {chg ? <div className="w1-form">
          <Select label="Post" value={chg.post} onChange={e => setChg({ ...chg, post: e.target.value })} options={[{ value: '', label: 'Pick a post' }, ...(lk.data?.posts ?? []).map(p => ({ value: p.post_id, label: `${p.branch_name}, ${p.name}` }))]} />
          <Select label="Schedule" value={chg.schedule} onChange={e => setChg({ ...chg, schedule: e.target.value })} options={[{ value: '', label: 'Pick a schedule' }, ...chgSched.map(x => ({ value: x.schedule_id, label: x.name }))]} />
          <div className="w1-form__pair">
            <Input label="Date" icon="calendar" type="date" value={chg.date} onChange={e => setChg({ ...chg, date: e.target.value })} />
            <Select label="Change" value={chg.kind} onChange={e => setChg({ ...chg, kind: e.target.value as '1' | '2' })} options={[{ value: '1', label: 'Not running this date' }, { value: '2', label: 'Ends early' }]} />
          </div>
          {chg.kind === '2' ? <Input label="Ends at" placeholder="HH:MM" value={chg.end} onChange={e => setChg({ ...chg, end: e.target.value })} error={chg.end && !HHMM.test(chg.end) ? 'Use HH:MM' : undefined} hint="24-hour clock. Shown here; no late or attendance rule reads it yet." /> : null}
        </div> : null}
      </FormDialog>
      <ConfirmDialog open={!!withdraw} title="Withdraw the date change" body={withdraw ? `${withdraw.post_name}, ${withdraw.schedule_name}, ${fmtDay(withdraw.work_date)}.` : ''} confirmLabel="Withdraw" onCancel={() => setWithdraw(null)}
        onConfirm={async reason_text => { await api.post(`/v1/plan-changes/${withdraw!.plan_change_id}/withdraw`, { reason_text }); ok('Date change withdrawn.'); setWithdraw(null); reload(); }} />
      <Foot items={[
        { term: 'Required strength', definition: 'How many staff of one role a post needs on one schedule, per day the schedule runs.' },
        { term: 'Staff-shifts', definition: 'Required strength summed over every day in the range.', formula: 'sum over days in range of required staff' },
        { term: 'Off', definition: 'The schedule does not run on that weekday or date, so nothing is required.' },
        { term: 'Status', definition: 'Active: used for coverage. Draft: saved, not yet used. Not set: the post runs this schedule but has no required strength, so coverage shows no data rather than covered.' },
        { term: 'Sanctioned', definition: 'Strength agreed in the client contract. Shortage deductions use it. It may differ from required.' },
        { term: 'Single-date change', definition: 'One date of a schedule at one post that runs differently or not at all. The pattern itself is unchanged.' },
        { term: 'Busiest day', definition: 'The day in the range with the highest required total.', formula: 'max over days of sum of required staff' },
      ]} notes="A changed plan is a new row; the old one is kept as superseded. An end time on a single date is stored and shown; no late, shift or attendance rule reads it yet." sources="Screen ADM-07 in SCREEN-LIST.md section 10 (S42 card) and SCOPE-SYNC-R9.md section 2 (demand). Flow B2." />
    </Body>
  </>;
}
