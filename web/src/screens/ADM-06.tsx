import { useEffect, useMemo, useState } from 'react';
import { api, errorMessage } from '@/api';
import { Alert, Badge, Body, Button, Card, Checkbox, ConfirmDialog, DataTable, FilterBand, Foot, IconButton, Input, PageHead, Select, StateBadge, useAsync, usePaged, type Page } from '@/ui';
import { SCHEDULE_STATE } from '@backend/shared/state-codes';
import type { AssignBody, AssignmentListRow, AuditRow, BranchPatch, BranchRow, DemandBody, ScheduleBody, ScheduleRow, WorkforcePlan, WorkforcePlanRow } from '@backend/shared/wire';
import { Cell2, FormDialog, DAY_NAMES, DayStrip, Muted, addDays, daysText, exportCsv, fmtInstant, listAll, nowHM, pct, todayIn, useDebounced, useLookups, useNotice } from './w1/kit';

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const USE: Record<string, { label: string; state: number }> = { use: { label: 'In use', state: SCHEDULE_STATE.active }, staff: { label: 'With staff', state: SCHEDULE_STATE.active }, nostaff: { label: 'Without staff', state: SCHEDULE_STATE.active }, retired: { label: 'Retired', state: SCHEDULE_STATE.archived } };
const hours = (s: string, e: string) => { const m = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3)); let d = m(e) - m(s); if (d <= 0) d += 1440; return d / 60; };
const EMPTY = { name: '', days: [1, 2, 3, 4, 5], start: '09:00', end: '17:00', late: '', reason: '' };

export default function ADM06() {
  const [search, setSearch] = useState(''); const q = useDebounced(search);
  const [day, setDay] = useState(''); const [use, setUse] = useState('use'); const [hrs, setHrs] = useState('');
  const [mode, setMode] = useState<'add' | 'edit'>('add'); const [editing, setEditing] = useState<ScheduleRow | null>(null);
  const [f, setF] = useState(EMPTY); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const [retire, setRetire] = useState(false);
  const [carry, setCarry] = useState<{ oldId: string; newId: string; name: string; asg: AssignmentListRow[]; plan: WorkforcePlanRow[] } | null>(null); const [carrying, setCarrying] = useState(false);
  const [notice, ok, fail] = useNotice();
  const lk = useLookups();
  const list = usePaged<ScheduleRow>(c => api.get<Page<ScheduleRow>>('/v1/schedules', { state: USE[use]!.state, q, limit: 50, cursor: c }), [use, q]);

  const rows = useMemo(() => list.rows.filter(r => (!day || r.days.includes(Number(day))) && (use !== 'staff' || r.assigned_users > 0) && (use !== 'nostaff' || r.assigned_users === 0) && (!hrs || (hrs === 'cross') === r.crosses_midnight))
    .sort((a, b) => b.assigned_users - a.assigned_users || a.name.localeCompare(b.name)), [list.rows, day, use, hrs]);
  const total = list.rows.reduce((s, r) => s + r.assigned_users, 0);
  const withStaff = list.rows.filter(r => r.assigned_users > 0).length, cross = list.rows.filter(r => r.crosses_midnight).length;
  const top = [...list.rows].sort((a, b) => b.assigned_users - a.assigned_users)[0];
  const empty = list.rows.filter(r => r.assigned_users === 0);

  const audit = useAsync(() => (editing ? api.get<{ items: AuditRow[] }>('/v1/audit', { entity_type: 62, entity_id: editing.schedule_id, limit: 1 }) : Promise.resolve(null)), [editing?.schedule_id]);
  const last = audit.data?.items[0];
  const startEdit = (r: ScheduleRow) => { setMode('edit'); setEditing(r); setErr(null); setF({ name: r.name, days: r.days, start: r.start_time, end: r.end_time, late: String(r.late_threshold_min), reason: '' }); };
  const startAdd = () => { setMode('add'); setEditing(null); setErr(null); setF(EMPTY); };
  useEffect(() => { if (editing && !list.rows.some(r => r.schedule_id === editing.schedule_id) && list.status === 'ready' && use !== 'retired') startAdd(); }, [list.rows]); // eslint-disable-line react-hooks/exhaustive-deps

  const valid = f.name.trim() && f.days.length && HHMM.test(f.start) && HHMM.test(f.end) && f.start !== f.end && (f.late === '' || /^\d+$/.test(f.late)) && (mode === 'add' || f.reason.trim());
  const save = async () => {
    const b: ScheduleBody & { reason_text?: string } = { name: f.name.trim(), days: [...f.days].sort(), start_time: f.start, end_time: f.end, ...(f.late !== '' ? { late_threshold_min: Number(f.late) } : {}) };
    setBusy(true); setErr(null);
    try {
      if (mode === 'add') { await api.post('/v1/schedules', b); ok(`Schedule ${b.name} added. It has no staff until someone is assigned.`); startAdd(); }
      else { /* read what sits on the old row first: the plan grid drops a superseded schedule */ const asg = await listAll<AssignmentListRow>('/v1/assignments', { schedule_ref: editing!.schedule_id }, 3).catch(() => []); const plan = await api.get<WorkforcePlan>('/v1/workforce-plan').then(w => w.rows.filter(x => x.schedule_ref === editing!.schedule_id && x.state !== null && x.weekday_required)).catch(() => []);
        const r = await api.put<{ schedule_id: string; superseded_ref: string }>(`/v1/schedules/${editing!.schedule_id}`, { ...b, reason_text: f.reason.trim() }); ok(`Schedule ${b.name} saved as a new version.`); setCarry({ oldId: r.superseded_ref, newId: r.schedule_id, name: b.name, asg, plan }); startAdd(); }
      list.reload(); lk.reload();
    } catch (e) { fail(e); setErr('Not saved.'); } finally { setBusy(false); }
  };
  const [dfl, setDfl] = useState<BranchRow | null>(null); const [dflPick, setDflPick] = useState('');
  /** An edit is a new schedule row. Staff and required strength stay on the old row until they are made again: end the old assignments, make them again on the new row, and put the plan on it. */
  const doCarry = async () => {
    if (!carry || !lk.data) return; setCarrying(true);
    let moved = 0, planned = 0; const bad: string[] = [];
    try {
      for (const a of carry.asg) {
        const tz = lk.data.branches.find(b => b.branch_id === lk.data!.posts.find(p => p.post_id === a.post_ref)?.branch_ref)?.time_zone; const today = todayIn(tz);
        const future = a.valid_from > today;
        try {
          await api.post(`/v1/assignments/${a.assignment_ref}/cancel`, { end_date: future ? a.valid_from : today, reason_text: `schedule ${carry.name} changed` });
          await api.post('/v1/assignments', { staff_ref: a.staff_ref, post_ref: a.post_ref, schedule_ref: carry.newId, role_ref: a.role_ref, valid_from: future ? a.valid_from : addDays(today, 1), valid_to: a.valid_to, source: a.source === 4 ? 1 : a.source, replaces_assignment_ref: null, ends_assignment_ref: null, reason_text: `moved from the old version of ${carry.name}` } satisfies AssignBody);
          moved++;
        } catch (e) { bad.push(`${a.staff_name}: ${errorMessage(e)}`); }
      }
      for (const r of carry.plan) {
        try { await api.put(`/v1/posts/${r.post_ref}/demand`, { schedule_ref: carry.newId, role_ref: r.role_ref, required: Math.max(0, ...r.weekday_required!.map(v => v ?? 0)), sanctioned: r.sanctioned, weekday_required: r.weekday_required, draft: r.state === 1901 } satisfies DemandBody); planned++; }
        catch (e) { bad.push(`${r.post_name}: ${errorMessage(e)}`); }
      }
      if (bad.length) fail(new Error(`Moved ${moved} staff and ${planned} plan rows. Not moved: ${bad.join('; ')}`)); else ok(`Moved ${moved} staff and ${planned} plan rows to the new version. Staff work the new version from tomorrow.`);
    } finally { setCarrying(false); setCarry(null); list.reload(); lk.reload(); }
  };
  const dflt = lk.data?.branches ?? []; const postsAll = dflt.reduce((s, b) => s + b.total_posts, 0);

  return <>
    <PageHead title="Schedules" subtitle={`Reusable shift patterns that staff are assigned to, updated ${nowHM()}`} exportable onExport={exportCsv('schedules', ['Schedule', 'Days', 'Start', 'End', 'Late after min', 'Staff'], rows.map(r => [r.name, daysText(r.days), r.start_time, r.end_time, r.late_threshold_min, r.assigned_users]))} />
    <FilterBand>
      <Input style={{ flex: '1 1 240px', maxWidth: 320 }} label="Search" icon="search" placeholder="Schedule name" value={search} onChange={e => setSearch(e.target.value)} />
      <Select label="Day" value={day} onChange={e => setDay(e.target.value)} options={[{ value: '', label: 'Any day' }, ...DAY_NAMES.map((n, i) => ({ value: String(i + 1), label: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'][i]! }))]} />
      <Select label="Use" value={use} onChange={e => setUse(e.target.value)} options={Object.entries(USE).map(([value, u]) => ({ value, label: u.label }))} />
      <Select label="Hours" value={hrs} onChange={e => setHrs(e.target.value)} options={[{ value: '', label: 'Any hours' }, { value: 'same', label: 'Same day' }, { value: 'cross', label: 'Crosses midnight' }]} />
    </FilterBand>
    <Body answer={list.status !== 'ready' ? 'Loading schedules.' : list.rows.length === 0 ? 'No schedules here yet. Add the first one.' : `${withStaff} of ${list.rows.length} schedules hold all ${total} assigned staff.${top && top.assigned_users ? ` ${top.name} carries the most, ${top.assigned_users} staff.` : ''}${empty.length ? ` ${empty.map(e => e.name).join(', ')} ${empty.length > 1 ? 'have' : 'has'} no staff yet.` : ''}`}>
      {notice}
      {carry ? <Alert tone="info" title={`${carry.name} has a new version`} action={<Button size="sm" variant="secondary" disabled={carrying} onClick={doCarry}>{carrying ? 'Moving' : 'Move staff and plan'}</Button>}>Staff and required strength stay on the old version until they are made again. Move them to the new version now: staff work it from tomorrow.</Alert> : null}
      <div className="w1-toolbar">
        <p className="w1-toolbar__count">Showing {rows.length} of {list.rows.length} schedules. {cross} cross midnight. {withStaff} have staff assigned.</p>
        <div className="w1-toolbar__acts"><Button variant="primary" icon="plus" onClick={startAdd}>Add schedule</Button></div>
      </div>
      <div className="w1-split">
        <div className="w1-stack">
          <Card title="Schedules" subtitle={`Ordered by staff assigned, most first. Shares are of ${total} assigned staff.`}>
            <DataTable status={list.status} error={list.error} onRetry={list.reload} rows={rows} hasMore={list.hasMore} loadingMore={list.loadingMore} onMore={list.loadMore} rowKey={r => r.schedule_id}
              emptyTitle="No schedules match" emptyText="Change the filters or add a schedule."
              columns={[
                { key: 'name', label: 'Schedule', min: 110, flex: 2, render: r => <Cell2 top={r.name} sub={r.crosses_midnight ? 'Ends next day' : undefined} strong /> },
                { key: 'days', label: 'Days', min: 140, render: r => <DayStrip days={r.days} /> },
                { key: 'start', label: 'Start', min: 56, render: r => r.start_time },
                { key: 'end', label: 'End', min: 56, render: r => r.end_time },
                { key: 'late', label: 'Late after', unit: 'min', min: 64, align: 'right', render: r => r.late_threshold_min },
                { key: 'staff', label: 'Staff', unit: 'staff', min: 72, align: 'right', render: r => r.assigned_users ? <Cell2 top={r.assigned_users.toLocaleString('en-US')} sub={pct(r.assigned_users, total)} /> : <Badge tone="neutral">No staff</Badge> },
                { key: 'st', label: 'State', min: 76, render: r => <StateBadge code={r.state} dot={false} /> },
                { key: 'act', label: 'Edit', min: 48, align: 'right', render: r => <span className="w1-rowacts"><IconButton icon="pen-line" size="sm" label={'Edit ' + r.name} onClick={() => startEdit(r)} /></span> },
              ]} />
          </Card>
          <Card title="Branch default schedule" subtitle={`The schedule a new post in each branch starts with. ${dflt.length} branches, ${postsAll} posts.`}>
            <DataTable status={lk.status} error={lk.error} onRetry={lk.reload} rows={dflt} rowKey={b => b.branch_id} emptyTitle="No branches"
              columns={[
                { key: 'branch', label: 'Branch', min: 140, flex: 2, render: b => <span className="cc-num-strong">{b.name}</span> },
                { key: 'sched', label: 'Default schedule', min: 140, flex: 2, render: (b: BranchRow) => b.default_schedule_name ?? <Muted>Not set</Muted> },
                { key: 'posts', label: 'Posts', unit: 'posts', min: 110, align: 'right', render: b => <Cell2 top={b.total_posts} sub={`${pct(b.total_posts, postsAll)} of ${postsAll}`} /> },
                { key: 'act', label: 'Actions', min: 70, align: 'right', render: b => <span className="w1-rowacts"><IconButton icon="pen-line" size="sm" label={'Change default schedule for ' + b.name} onClick={() => { setDfl(b); setDflPick(b.default_schedule_ref ?? ''); }} /></span> },
              ]} />
          </Card>
        </div>
        <Card boxed title={mode === 'edit' ? 'Edit schedule' : 'Add schedule'} subtitle={mode === 'edit' ? `${editing!.name}, ${editing!.assigned_users} staff assigned. Each change asks for a reason and logs who made it.` : 'A new schedule has no staff until someone is assigned to it.'}>
          <div className="w1-form" key={mode + (editing?.schedule_id ?? '')} style={{ paddingTop: 'var(--sp-4)' }}>
            <Input label="Schedule name" placeholder="For example, Day shift" value={f.name} onChange={e => setF({ ...f, name: e.target.value })} />
            <fieldset className="w1-days"><legend>Days of week</legend>
              {DAY_NAMES.map((n, i) => <Checkbox key={n} label={n} checked={f.days.includes(i + 1)} onChange={e => setF({ ...f, days: e.target.checked ? [...f.days, i + 1] : f.days.filter(d => d !== i + 1) })} />)}
            </fieldset>
            <div className="w1-form__pair">
              <Input label="Start" inputMode="numeric" placeholder="HH:MM" value={f.start} error={f.start && !HHMM.test(f.start) ? 'Use HH:MM' : undefined} hint="24-hour clock." onChange={e => setF({ ...f, start: e.target.value })} />
              <Input label="End" inputMode="numeric" placeholder="HH:MM" value={f.end} error={f.end && !HHMM.test(f.end) ? 'Use HH:MM' : undefined} hint={HHMM.test(f.start) && HHMM.test(f.end) && f.end <= f.start ? 'Ends the next day.' : '24-hour clock.'} onChange={e => setF({ ...f, end: e.target.value })} />
            </div>
            <Input label="Late after" type="number" min="0" value={f.late} hint="Minutes after start. A later check-in counts as late. Empty uses the late limit from Settings." onChange={e => setF({ ...f, late: e.target.value })} />
            {mode === 'edit' ? <Input label="Reason for change" placeholder="Required" value={f.reason} onChange={e => setF({ ...f, reason: e.target.value })} /> : null}
            {mode === 'edit' && editing ? <dl className="w1-kv">
              <dt>Staff assigned</dt><dd>{editing.assigned_users} ({pct(editing.assigned_users, total)} of {total})</dd>
              <dt>Length</dt><dd>{HHMM.test(f.start) && HHMM.test(f.end) ? hours(f.start, f.end) : hours(editing.start_time, editing.end_time)} hours</dd>
              <dt>Last changed</dt><dd>{last ? `${fmtInstant(last.at)}, by ${last.actor_role}` : audit.status === 'loading' ? 'Loading' : 'No change logged'}</dd>
            </dl> : null}
            {mode === 'edit' ? <div className="w1-form__row">
              <Button variant="secondary" size="sm" icon="user-plus" onClick={() => { location.hash = '#/assignments'; }}>Assign staff</Button>
              <Button variant="ghost" size="sm" icon="archive" onClick={() => setRetire(true)}>Retire schedule</Button>
            </div> : null}
            {mode === 'edit' && editing && editing.assigned_users > 0 ? <Alert tone="info" title={`${editing.assigned_users} staff work this schedule`}>A saved change is a new version. Assignments and required strength stay on the old version until they are made again.</Alert> : null}
            {err ? <Alert tone="danger">{err}</Alert> : null}
            <div className="w1-form__btns">
              <Button variant="primary" icon="save" disabled={!valid || busy} onClick={save}>{mode === 'edit' ? 'Save schedule' : 'Add schedule'}</Button>
              <Button variant="ghost" onClick={startAdd}>Cancel</Button>
            </div>
          </div>
        </Card>
      </div>
      <FormDialog open={!!dfl} title={`Default schedule for ${dfl?.name ?? ''}`} body="A new post in this branch starts with this schedule. Posts can still be given any schedule." confirmLabel="Save default" canSubmit={dflPick !== (dfl?.default_schedule_ref ?? '')} onCancel={() => setDfl(null)}
        onSubmit={async reason_text => { await api.put(`/v1/branches/${dfl!.branch_id}`, { default_schedule_ref: dflPick || null, reason_text } satisfies BranchPatch); ok(`Default schedule for ${dfl!.name} saved.`); setDfl(null); lk.reload(); }}>
        <Select label="Schedule" value={dflPick} onChange={e => setDflPick(e.target.value)} options={[{ value: '', label: 'No default' }, ...(lk.data?.schedules ?? []).filter(x => x.state === SCHEDULE_STATE.active).map(x => ({ value: x.schedule_id, label: `${x.name}, ${x.start_time} to ${x.end_time}` }))]} />
      </FormDialog>
      <ConfirmDialog open={retire} title={`Retire ${editing?.name ?? 'schedule'}`} body="The schedule stops making new shifts. Past shifts and attendance keep it." confirmLabel="Retire" danger onCancel={() => setRetire(false)}
        onConfirm={async reason_text => { await api.put(`/v1/schedules/${editing!.schedule_id}/state`, { state: SCHEDULE_STATE.archived, reason_text }); ok(`${editing!.name} retired.`); setRetire(false); startAdd(); list.reload(); }} />
      <Foot items={[
        { term: 'Schedule', definition: 'A reusable shift pattern: name, days of week, start and end. Assignment is staff to post to schedule.' },
        { term: 'Days', definition: 'The weekdays the pattern runs. A marked letter is a worked day.' },
        { term: 'Start and end', definition: 'Local clock times. An end earlier than the start means the shift ends the next day.' },
        { term: 'Late after', definition: 'Minutes after the start before a check-in counts as late.', formula: 'late = first check-in > start + late after' },
        { term: 'Retire', definition: 'The schedule stops making new shifts. Past shifts and attendance keep it. A retired schedule shows under Use, Retired.' },
        { term: 'Branch default schedule', definition: 'The schedule a new post in the branch starts with. Posts can still be given any schedule.' },
        { term: 'Staff', definition: 'Staff with an assignment on this schedule, with the share of all assigned staff.', formula: 'assigned to schedule / all assigned x 100' },
      ]} notes="An edit saves a new version of the schedule; the old one is kept as superseded." sources="Screen ADM-06 in SCREEN-LIST.md section 10 and SCOPE-SYNC-R9.md sections 1 and 2 (schedule). Flows B2, B4." />
    </Body>
  </>;
}
