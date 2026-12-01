import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '@/api';
import { Alert, Body, Button, Card, Drawer, Foot, IconButton, Input, Meter, PageHead, Select, StateBadge, stateLabel, Tabs, DataTable, FilterBand, Pager, Status, useAsync, usePages, type Page } from '@/ui';
import { CONSENT_PURPOSE, CREDENTIAL_STATE, DATA_REQUEST_KIND, DOCUMENT_KIND, DEVICE_STATE, FACE_TEMPLATE_STATE, LIVE_PRESENCE_STATE, STAFF_STATE } from '@backend/shared/state-codes';
import type { ActivationIssued, AuditRow, DataRequestRow, EmploymentBody, EnrolmentDetail, FaceStateResult, FlagHistory, Placement, PlacementBatch, StaffDetail, StaffListRow, StaffStateResult } from '@backend/shared/wire';
import { Cell2, FormDialog, Muted, byId, cap, exportCsv, fmtDay, nowHM, fmtInstant, listAll, useDebounced, useLookups, useNotice } from './w1/kit';
import { langName } from './w2/common';

type ActKey = 'edit' | 'reset' | 'unlock' | 'unbind' | 'face' | 'status' | 'exit';
interface Live { presence?: number; placement?: Placement | null }
const PAGE = 25;
const TABS = [
  { id: '', label: 'All' }, { id: String(STAFF_STATE.active), label: 'Active' }, { id: String(STAFF_STATE.enrolling), label: 'Enrolling' },
  { id: String(STAFF_STATE.pending_review), label: 'Pending review' }, { id: String(STAFF_STATE.approved_not_deployable), label: 'Approved, not deployable' },
  { id: String(STAFF_STATE.on_long_leave), label: 'On long leave' }, { id: String(STAFF_STATE.suspended), label: 'Suspended' }, { id: String(STAFF_STATE.exited), label: 'Exited' },
];
const PRESENCE = [LIVE_PRESENCE_STATE.on_duty, LIVE_PRESENCE_STATE.on_duty_offline, LIVE_PRESENCE_STATE.out_of_location, LIVE_PRESENCE_STATE.on_break, LIVE_PRESENCE_STATE.yet_to_login, LIVE_PRESENCE_STATE.no_shift_today];
const PURPOSE = Object.fromEntries(Object.entries(CONSENT_PURPOSE).map(([k, v]) => [v, k.replace(/_/g, ' ')])) as Record<number, string>;
const ACTIONS: Array<{ key: ActKey | 'open' | 'print'; label: string; why: string; icon: string; verb: string }> = [
  { key: 'open', label: 'Open staff record', why: 'Contact, roles, onboarding case, documents (masked), consent, device, face status, data requests, audit history.', icon: 'user', verb: 'Open' },
  { key: 'edit', label: 'Edit employment details', why: 'Employee code, phone, email, reporting supervisor, home region and branch, join date, payroll reference.', icon: 'pen-line', verb: 'Edit' },
  { key: 'reset', label: 'Reset PIN', why: 'Needs a reason. The old PIN stops working; the worker activates again on the app.', icon: 'key-round', verb: 'Reset' },
  { key: 'unlock', label: 'Unlock sign-in', why: 'For a PIN locked after too many tries. Needs a reason.', icon: 'lock-open', verb: 'Unlock' },
  { key: 'unbind', label: 'Unbind device', why: 'Needs a reason. Used for a lost or replaced phone.', icon: 'smartphone', verb: 'Unbind' },
  { key: 'face', label: 'Suspend face template', why: 'Needs a reason. Check-in falls back to PIN until a new face is captured.', icon: 'scan-face', verb: 'Suspend' },
  { key: 'status', label: 'Suspend, long leave or reinstate', why: 'Needs a reason. Suspend and long leave stop check-in and new assignments.', icon: 'pause', verb: 'Change' },
  { key: 'exit', label: 'Set exit date and reason', why: 'Refused while overtime or leave is open, unless a note is added.', icon: 'log-out', verb: 'Set exit' },
  { key: 'print', label: 'Print ID card', why: 'Not available yet.', icon: 'id-card', verb: 'Later' },
];
const platform = (p: number) => (p === 1 ? 'Android' : p === 2 ? 'iOS' : 'Phone');

export default function ADM03() {
  const [search, setSearch] = useState(''); const q = useDebounced(search);
  const [branch, setBranch] = useState(''); const [post, setPost] = useState(''); const [state, setState] = useState(''); const [presence, setPresence] = useState('');
  const [sel, setSel] = useState<StaffListRow | null>(null);
  const [act, setAct] = useState<ActKey | null>(null); const [open, setOpen] = useState(false);
  const [notice, ok, fail] = useNotice();
  const [how, setHow] = useState(false);
  const lk = useLookups();
  const list = usePages<StaffListRow>(c => api.get<Page<StaffListRow>>('/v1/staff', { q, state: state || null, branch_ref: branch || null, post_ref: post || null, limit: PAGE, cursor: c }), [q, state, branch, post]);
  // tab counts: E59 counts, same search and filters, ignoring the status tab
  const counts = useAsync(() => api.get<{ counts: Record<string, number> }>('/v1/staff/counts', { q, branch_ref: branch || null, post_ref: post || null }), [q, branch, post, list.rows.length]);
  const total = counts.data ? (state ? counts.data.counts[state] ?? 0 : Object.values(counts.data.counts).reduce((a, b) => a + b, 0)) : null;
  const tabs = TABS.map(t => ({ ...t, count: counts.data ? (t.id ? counts.data.counts[t.id] ?? 0 : Object.values(counts.data.counts).reduce((a, b) => a + b, 0)) : undefined }));

  // Live presence (E45) and placement (E103), one call each per page of rows. Cached by staff_ref.
  const [live, setLive] = useState<Record<string, Live>>({}); const asked = useRef(new Set<string>());
  useEffect(() => {
    const ids = list.rows.map(r => r.staff_ref).filter(i => !asked.current.has(i));
    if (!ids.length) return;
    ids.forEach(i => asked.current.add(i));
    const put = (id: string, v: Live) => setLive(p => ({ ...p, [id]: { ...p[id], ...v } }));
    for (let i = 0; i < ids.length; i += 50) {
      api.get<{ items: Array<{ staff_ref: string; presence_code: number }> }>('/v1/command-center/staff-presence', { staff_refs: ids.slice(i, i + 50).join(',') })
        .then(r => r.items.forEach(x => put(x.staff_ref, { presence: x.presence_code }))).catch(() => undefined);
    }
    // E103: one call for the whole page
    api.get<PlacementBatch>('/v1/staff/placements', { staff_refs: ids.join(',') }).then(r => r.items.forEach(x => put(x.staff_ref, { placement: x }))).catch(() => ids.forEach(id => put(id, { placement: null })));
  }, [list.rows]);
  const today = 'live';
  const asg = useAsync(() => listAll<{ staff_ref: string; post_ref: string; post_name: string; branch_ref: string }>('/v1/assignments', {}, 5), [today]);
  const asgBy = useMemo(() => { const m = new Map<string, { post_name: string; branch_ref: string }>(); (asg.data ?? []).forEach(a => m.has(a.staff_ref) || m.set(a.staff_ref, a)); return m; }, [asg.data]);
  const branchName = useMemo(() => byId(lk.data?.branches ?? [], b => b.branch_id), [lk.data]);
  const postBy = useMemo(() => byId(lk.data?.posts ?? [], p => p.post_id), [lk.data]);

  const shown = presence ? list.rows.filter(r => String(live[r.staff_ref]?.presence ?? '') === presence) : list.rows;
  const detail = useAsync(() => (sel ? api.get<StaffDetail>(`/v1/staff/${sel.staff_ref}`) : Promise.resolve(null)), [sel?.staff_ref]);
  const d = detail.data;
  const done = (msg: string) => { ok(msg); setAct(null); detail.reload(); list.reload(); asked.current.clear(); };
  // The one-time code stays on screen until dismissed (it is returned once and never again).
  const [code, setCode] = useState<{ who: string; code: string | null; until: string } | null>(null);
  const issued = (who: string, r: ActivationIssued) => { setCode({ who, code: r.activation_code, until: fmtInstant(r.expires_at) }); setAct(null); detail.reload(); list.reload(); asked.current.clear(); };

  const nPending = list.rows.filter(r => r.state === STAFF_STATE.pending_review).length;
  const nOut = list.rows.filter(r => live[r.staff_ref]?.presence === LIVE_PRESENCE_STATE.out_of_location).length;
  const answer = list.status === 'ready'
    ? `${total ?? list.rows.length} records${state ? ' in this status' : ' in all'}. ${nPending} on this page wait for review and ${nOut} are out of location now.`
    : 'Loading the roster.';

  const cols = [
    { key: 'employee_code', label: 'Emp id', min: 80 },
    { key: 'display_name', label: 'Name', min: 120, flex: 2, render: (r: StaffListRow) => <span className="cc-num-strong">{r.display_name}</span> },
    { key: 'phone', label: 'Phone', min: 120, render: (r: StaffListRow) => r.phone },
    { key: 'role', label: 'Role', min: 90, render: (r: StaffListRow) => r.is_supervisor ? 'Supervisor' : (r.role_name ? cap(r.role_name) : <Muted>No role</Muted>) },
    { key: 'state', label: 'Status', min: 110, render: (r: StaffListRow) => <StateBadge code={r.state} dot={false} /> },
    { key: 'progress', label: 'Onboarding', unit: '%', min: 100, render: (r: StaffListRow) => <Meter value={r.onboarding_progress} tone={r.onboarding_progress === 100 ? 'success' : 'accent'} label={`${r.onboarding_progress}%`} showValue /> },
    { key: 'presence', label: 'Live presence', min: 120, render: (r: StaffListRow) => { const p = live[r.staff_ref]?.presence; return p == null ? <Muted>Loading</Muted> : p === LIVE_PRESENCE_STATE.no_shift_today ? <Muted>No shift today</Muted> : <StateBadge code={p} />; } },
    { key: 'aB', label: 'Assigned', min: 120, render: (r: StaffListRow) => { const a = asgBy.get(r.staff_ref); return a ? <Cell2 top={branchName.get(a.branch_ref)?.name ?? ''} sub={a.post_name} /> : <Muted>Not assigned</Muted>; } },
    { key: 'cB', label: 'Current', min: 120, render: (r: StaffListRow) => { const pl = live[r.staff_ref]?.placement; const p = pl?.basis === 'open_punch' && pl.current_post_ref ? postBy.get(pl.current_post_ref) : null; return p ? <Cell2 top={p.branch_name} sub={p.name} /> : <Muted>None now</Muted>; } },
    { key: 'last', label: 'Last active', min: 90, render: (r: StaffListRow) => { const t = live[r.staff_ref]?.placement?.last_active_at; return t ? fmtInstant(t) : <Muted>None yet</Muted>; } },
    { key: 'act', label: 'Actions', min: 84, align: 'right' as const, render: (r: StaffListRow) => <IconButton icon="ellipsis" size="sm" label={'Actions for ' + r.display_name} onClick={e => { e.stopPropagation(); setSel(r); }} /> },
  ];

  // First activation: the person has no PIN credential without an expiry (an activated PIN never expires; an unused code does). Same rule as the server's kind: 'first_issue'.
  const firstIssue = !!d && !d.credentials.some(c => c.kind === 1 && c.expires_at == null);
  const locked = d?.credentials.some(c => c.kind === 1 && (c.state === CREDENTIAL_STATE.locked || (c.lock_until && new Date(c.lock_until) > new Date())));
  const faceOn = d?.face_template?.state === FACE_TEMPLATE_STATE.active;
  const disabled = (k: string): string | null => {
    if (k === 'print') return 'Not available yet.';
    if (!sel) return 'Pick a row first.';
    if (k === 'open') return null;
    if (!d) return 'Loading the record.';
    if (k === 'unlock' && !locked) return 'This PIN is not locked.';
    if (k === 'unbind' && !d.devices.some(x => x.state !== DEVICE_STATE.removed && x.state !== DEVICE_STATE.retired)) return 'No device is bound.';
    if (k === 'face' && !d.face_template) return 'No face template yet.';
    if (k === 'exit' && d.state === STAFF_STATE.exited) return 'Already exited.';
    return null;
  };

  return <>
    <PageHead title="Users" subtitle={`Staff roster and records, updated ${nowHM()}`} exportable onExport={exportCsv('users', ['Emp id', 'Name', 'Role', 'Status', 'Onboarding %', 'Phone'], shown.map(r => [r.employee_code, r.display_name, r.role_name, stateLabel(r.state), r.onboarding_progress, r.phone]))} />
    <FilterBand>
      <Input style={{ flex: '1 1 240px', maxWidth: 320 }} label="Search" icon="search" placeholder="Name or employee id" value={search} onChange={e => setSearch(e.target.value)} />
      <Select label="Branch" value={branch} onChange={e => setBranch(e.target.value)} options={[{ value: '', label: 'All branches' }, ...(lk.data?.branches ?? []).map(b => ({ value: b.branch_id, label: b.name }))]} />
      <Select label="Post" value={post} onChange={e => setPost(e.target.value)} options={[{ value: '', label: 'All posts' }, ...(lk.data?.posts ?? []).filter(p => !branch || p.branch_ref === branch).map(p => ({ value: p.post_id, label: p.name }))]} />
      <Select label="Status" value={state} onChange={e => setState(e.target.value)} options={TABS.map(t => ({ value: t.id, label: t.id ? t.label : 'All statuses' }))} />
      <Select label="Attendance" value={presence} onChange={e => setPresence(e.target.value)} hint="Filters the rows loaded" options={[{ value: '', label: 'All attendance' }, ...PRESENCE.map(p => ({ value: String(p), label: p === LIVE_PRESENCE_STATE.no_shift_today ? 'No shift today' : stateLabelOf(p) }))]} />
    </FilterBand>
    <Body answer={answer}>
      {notice}
      {code ? <Alert tone="success" title={`Activation code for ${code.who}`} action={<Button size="sm" variant="secondary" onClick={() => setCode(null)}>Done</Button>}>
        <span>Shown once. It expires {code.until}. The person opens the app, taps Activate and types this code and their phone number. The number must be typed exactly as it is on their row, including +91.</span><br />
        <code className="cc-num-strong" style={{ font: 'var(--type-label)', letterSpacing: '0.1em' }}>{code.code ?? 'already shown'}</code>
      </Alert> : null}
      <Tabs tabs={tabs} active={state} onSelect={setState} />
      <Card title="Roster" subtitle={`Showing ${shown.length} of ${total ?? list.rows.length} records${state ? ', one status' : ', all statuses'}. Select a row to act on it.`}
        actions={<><Button variant="secondary" icon="shield-check" onClick={() => { location.hash = '#/supervisors'; }}>Supervisors</Button><Button variant="primary" icon="user-plus" onClick={() => setHow(true)}>Add staff</Button></>}>
        <DataTable columns={cols} rows={shown} status={list.status} error={list.error} onRetry={list.reload}
          rowKey={r => r.staff_ref} onRowClick={setSel} emptyTitle="No staff match" emptyText="Change the search or the filters. On a new install people are enrolled from the phone: press Add staff to see how." />
        <Pager from={list.from} to={list.to} total={total} hasPrev={list.hasPrev} hasNext={list.hasNext} onPrev={list.prev} onNext={list.next} />
      </Card>
      <Card title="Row actions" subtitle={sel ? `Actions for ${sel.display_name}, ${sel.employee_code}. Resets, unbinds and status changes ask for a reason. Every change logs who made it.` : 'Select a row above. Resets, unbinds and status changes ask for a reason. Every change logs who made it.'}>
        <ul className="w1-acts">
          {ACTIONS.map(a => { const why = disabled(a.key); return (
            <li key={a.key}>
              <span><p className="w1-title">{a.key === 'face' && d?.face_template?.state === FACE_TEMPLATE_STATE.suspended ? 'Reinstate face template' : a.key === 'reset' && firstIssue ? 'Issue first activation code' : a.label}</p><p className="w1-why">{why && a.key !== 'print' ? why : a.key === 'reset' && firstIssue ? 'Needs a reason. The code is shown once. The person types it on their phone to activate the app.' : a.why}</p></span>
              <Button variant={a.key === 'print' ? 'ghost' : 'secondary'} size="sm" icon={a.icon} disabled={!!why} title={why ?? undefined}
                onClick={() => (a.key === 'open' ? setOpen(true) : setAct(a.key as ActKey))}>{a.key === 'face' && !faceOn && d?.face_template ? 'Reinstate' : a.key === 'reset' && firstIssue ? 'Issue code' : a.verb}</Button>
            </li>); })}
        </ul>
      </Card>
      <Foot items={[
        { term: 'Status', definition: 'Where the staff record is in its life: Enrolling, Pending review, Approved but not deployable, Active, On long leave, Suspended, Exited. Purged records are not listed.' },
        { term: 'Onboarding', definition: 'Share of the enrolment items done: consent, photo, ID, bank, face template, device.', formula: 'items done / items required x 100' },
        { term: 'Live presence', definition: 'The same five states as the live board: On duty, On duty offline, Out of location, On break, Yet to login. Staff with no shift today show No shift today.' },
        { term: 'Assigned', definition: 'The branch and post the staff member is assigned to today, from Assignments.' },
        { term: 'Current', definition: 'The branch and post of the latest position, while checked in.' },
        { term: 'Last active', definition: 'Time of the latest attendance event or app signal.' },
      ]} notes="Rows outside the viewer's branches are never shown. Tab counts and the post filter come from the server." sources="Screen ADM-03 in SCREEN-LIST.md section 10 (S38 card) and SCOPE-SYNC-R9.md section 1. Flows N2, G7, I6." />
    </Body>

    <Drawer open={open} title={sel?.display_name ?? 'Staff record'} subtitle={sel ? `${sel.employee_code}, ${sel.phone}` : undefined} onClose={() => setOpen(false)}>
      <StaffRecord status={detail.status} error={detail.error} onRetry={detail.reload} d={d} branchName={name => branchName.get(name ?? '')?.name} postBy={postBy} />
    </Drawer>

    <Drawer open={how} title="Add staff" subtitle="People are enrolled from the phone, not from this page" onClose={() => setHow(false)}>
      <ol className="cc-list">
        <li><span><p className="cc-item__title">1. Get your own phone code</p><p className="cc-item__why">Find your own row in the roster, pick it, and use Issue first activation code. The code is shown once.</p></span></li>
        <li><span><p className="cc-item__title">2. Activate the app on your phone</p><p className="cc-item__why">Open the app. On Activate your app, type the phone number exactly as it is on your row, including +91, and the code. Then set a PIN.</p></span></li>
        <li><span><p className="cc-item__title">3. Enrol the worker on your phone</p><p className="cc-item__why">On the Coverage tab choose Enrol staff. Take consent, the papers and the face photo, then submit.</p></span></li>
        <li><span><p className="cc-item__title">4. Review it here</p><p className="cc-item__why">The case appears under Onboarding review. Approve it and finish every open gate item, such as the name check and the face photo.</p></span></li>
        <li><span><p className="cc-item__title">5. Assign the worker</p><p className="cc-item__why">On Assignments, add the person to a post. Only approved people with the gate met can be picked.</p></span></li>
        <li><span><p className="cc-item__title">6. Issue the worker's code</p><p className="cc-item__why">Come back to Users, pick the worker's row and use Issue first activation code. Give it to the worker.</p></span></li>
      </ol>
      <div className="cc-form__btns"><Button variant="primary" onClick={() => { setHow(false); location.hash = '#/onboarding-review'; }}>Open onboarding review</Button></div>
    </Drawer>
    <EditDialog open={act === 'edit'} d={d} lk={lk.data} onCancel={() => setAct(null)} onDone={done} />
    {(act === 'reset' || act === 'unlock') && d ? <PinDialog kind={act} first={firstIssue} d={d} onCancel={() => setAct(null)} onIssued={issued} /> : null}
    <UnbindDialog open={act === 'unbind'} d={d} onCancel={() => setAct(null)} onDone={done} />
    <FormDialog open={act === 'face'} title={d?.face_template?.state === FACE_TEMPLATE_STATE.suspended ? 'Reinstate face template' : 'Suspend face template'} body="Check-in falls back to PIN while the template is suspended." confirmLabel={d?.face_template?.state === FACE_TEMPLATE_STATE.suspended ? 'Reinstate' : 'Suspend'} onCancel={() => setAct(null)}
      onSubmit={async reason_text => { const w = d?.face_template?.state === FACE_TEMPLATE_STATE.suspended ? 'reinstate' : 'suspend'; await api.post<FaceStateResult>(`/v1/staff/${sel!.staff_ref}/face-template/${w}`, { reason_text }); done(`Face template ${w === 'suspend' ? 'suspended' : 'reinstated'}.`); }} />
    <StatusDialog open={act === 'status' || act === 'exit'} exit={act === 'exit'} d={d} onCancel={() => setAct(null)} onDone={done} />
  </>;
}
const stateLabelOf = (p: number) => ({ [LIVE_PRESENCE_STATE.on_duty]: 'On duty', [LIVE_PRESENCE_STATE.on_duty_offline]: 'On duty offline', [LIVE_PRESENCE_STATE.out_of_location]: 'Out of location', [LIVE_PRESENCE_STATE.on_break]: 'On break', [LIVE_PRESENCE_STATE.yet_to_login]: 'Yet to login' } as Record<number, string>)[p] ?? String(p);

function StaffRecord({ status, error, onRetry, d, branchName, postBy }: { status: 'loading' | 'error' | 'ready'; error: unknown; onRetry: () => void; d: StaffDetail | null; branchName: (id: string | null) => string | undefined; postBy: Map<string, { name: string; branch_name: string }> }) {
  const audit = useAsync(() => (d ? api.get<{ items: AuditRow[] }>('/v1/audit', { entity_type: 11, entity_id: d.staff_ref, limit: 20 }) : Promise.resolve(null)), [d?.staff_ref]);
  const flag = useAsync(() => (d?.is_supervisor ? api.get<FlagHistory>(`/v1/staff/${d.staff_ref}/supervisor-flag/history`) : Promise.resolve(null)), [d?.staff_ref, d?.is_supervisor]);
  return <Status status={status} error={error} onRetry={onRetry} empty={!d} emptyTitle="Pick a staff member">
    {d ? <div className="w1-rec">
      <dl className="w1-kv">
        <dt>Status</dt><dd><StateBadge code={d.state} /></dd>
        <dt>Legal name</dt><dd>{d.legal_name}</dd>
        <dt>Phone</dt><dd>{d.phone}</dd>
        <dt>Email</dt><dd>{d.email ?? 'None'}</dd>
        <dt>Role</dt><dd>{d.role?.name ?? 'None'}{d.is_supervisor ? ', supervisor' : ''}</dd>
        <dt>Home branch</dt><dd>{branchName(d.home_branch_ref) ?? 'None'}</dd>
        <dt>Join date</dt><dd>{d.join_date ? fmtDay(d.join_date) : 'Not set'}</dd>
        <dt>Exit date</dt><dd>{d.exit_date ? fmtDay(d.exit_date) : 'None'}</dd>
        <dt>Onboarding</dt><dd>{d.onboarding_progress}%{d.onboarding_case ? '' : ''}</dd>
        <dt>Onboarding case</dt><dd>{d.onboarding_case ? <StateBadge code={d.onboarding_case.state} /> : 'None'}</dd>
        <dt>Placement</dt><dd>{d.placement?.basis.replace(/_/g, ' ') ?? 'Unknown'}</dd>
        <dt>Face template</dt><dd>{d.face_template ? <StateBadge code={d.face_template.state} /> : 'None'}</dd>
      </dl>
      <h4>Devices</h4>
      {d.devices.length ? <ul>{d.devices.map(x => <li key={x.device_ref}>{platform(x.platform)} {x.model ?? ''}, app {x.app_version}, <StateBadge code={x.state} />{x.last_seen_at ? `, seen ${fmtInstant(x.last_seen_at)}` : ''}</li>)}</ul> : <Muted>No device.</Muted>}
      <h4>Credentials</h4>
      {d.credentials.length ? <ul>{d.credentials.map(c => <li key={c.credential_id}>{c.kind === 1 ? 'PIN' : 'Web sign-in'}, <StateBadge code={c.state} />, {c.failed_attempts} failed{c.lock_until ? `, locked until ${fmtInstant(c.lock_until)}` : ''}</li>)}</ul> : <Muted>None.</Muted>}
      <h4>Consent</h4>
      {d.consents.length ? <ul>{d.consents.map(c => <li key={c.consent_id}>{PURPOSE[c.purpose] ?? c.purpose}: <StateBadge code={c.state} />, read in {langName(c.language)}{c.assisted ? ', assisted' : ''}</li>)}</ul> : <Muted>No consent recorded.</Muted>}
      <h4>Live assignments</h4>
      {d.assignments.length ? <ul>{d.assignments.map(a => <li key={a.assignment_ref}>{postBy.get(a.post_ref)?.branch_name ?? ''} {a.post_name}, {a.schedule_name}, from {fmtDay(a.valid_from)}{a.valid_to ? ` to ${fmtDay(a.valid_to)}` : ''}</li>)}</ul> : <Muted>None.</Muted>}
      <h4>Documents (masked)</h4>
      <Docs d={d} />
      <h4>Data requests</h4>
      <Requests d={d} />
      {d.is_supervisor ? <><h4>Supervisor flag history</h4>{flag.data ? <ul>{flag.data.changes.map((c, i) => <li key={i}>{fmtInstant(c.at)}: {c.new ? 'on' : 'off'}. {c.reason_text ?? ''}</li>)}</ul> : <Muted>Loading.</Muted>}</> : null}
      <h4>Audit history</h4>
      <Status status={audit.status} error={audit.error} onRetry={audit.reload} empty={!audit.data?.items.length} emptyTitle="No changes logged">
        <ul>{audit.data?.items.map(a => <li key={a.seq}>{fmtInstant(a.at)}, {a.actor_role}{a.from_state != null && a.to_state != null ? <>: <StateBadge code={a.from_state} dot={false} /> to <StateBadge code={a.to_state} dot={false} /></> : null}{a.reason_text ? `. ${a.reason_text}` : ''}</li>)}</ul>
      </Status>
    </div> : null}
  </Status>;
}

const DOC_KIND = Object.fromEntries(Object.entries(DOCUMENT_KIND).map(([k, v]) => [v, k.replace(/_/g, ' ')])) as Record<number, string>;
const REQ_KIND = Object.fromEntries(Object.entries(DATA_REQUEST_KIND).map(([k, v]) => [v, k])) as Record<number, string>;
/** Documents of the onboarding case (E75, H and O). The identifier is the masked one; the file opens from a signed link. */
function Docs({ d }: { d: StaffDetail }) {
  const c = d.onboarding_case;
  const q = useAsync(() => (c ? api.get<EnrolmentDetail>(`/v1/enrolments/${c.case_id}`) : Promise.resolve(null)), [c?.case_id]);
  if (!c) return <Muted>No onboarding case.</Muted>;
  return <Status status={q.status} error={q.error} onRetry={q.reload} empty={!q.data?.documents.length} emptyTitle="No documents">
    <ul>{q.data?.documents.map(x => <li key={x.document_id}>{cap(DOC_KIND[x.kind] ?? 'document')}{x.masked_identifier ? `, ${x.masked_identifier}` : ''}, <StateBadge code={x.state} dot={false} />{x.file_url ? <>, <a href={x.file_url} target="_blank" rel="noreferrer">View file</a></> : null}</li>)}</ul>
  </Status>;
}
/** Data requests logged for this person (E91 list, searched by employee code). */
function Requests({ d }: { d: StaffDetail }) {
  const q = useAsync(() => api.get<Page<DataRequestRow>>('/v1/privacy/requests', { tab: 'all', q: d.employee_code, limit: 50 }).then(p => p.items.filter(r => r.staff_ref === d.staff_ref)).catch(() => null), [d.staff_ref]);
  if (q.status === 'ready' && q.data === null) return <Muted>Data requests are visible to the owner and ops head only.</Muted>;
  return <Status status={q.status} error={q.error} onRetry={q.reload} empty={!q.data?.length} emptyTitle="No data requests">
    <ul>{q.data?.map(r => <li key={r.request_id}>#{r.request_no} {REQ_KIND[r.kind] ?? r.kind}, <StateBadge code={r.state} dot={false} />, received {fmtDay(r.received_at)}</li>)}</ul>
  </Status>;
}

type Dn = { onCancel: () => void; onDone: (m: string) => void };
function EditDialog({ open, d, lk, onCancel, onDone }: { open: boolean; d: StaffDetail | null; lk?: ReturnType<typeof useLookups>['data']; } & Dn) {
  const [f, setF] = useState<Record<string, string>>({});
  useEffect(() => { if (open && d) setF({ employee_code: d.employee_code, phone: d.phone, email: d.email ?? '', join_date: d.join_date ?? '', home_branch_ref: d.home_branch_ref ?? '', home_region_ref: d.home_region_ref ?? '', reporting_supervisor_ref: d.reporting_supervisor_ref ?? '', payroll_ref: '' }); }, [open, d]);
  const sups = useAsync(() => (open ? listAll<StaffListRow>('/v1/staff', { is_supervisor: true }, 2) : Promise.resolve([])), [open]);
  const set = (k: string) => (e: { target: { value: string } }) => setF(p => ({ ...p, [k]: e.target.value }));
  const submit = async (reason_text: string) => {
    if (!d) return;
    const b: EmploymentBody = { reason_text };
    if (f.employee_code !== d.employee_code) b.employee_code = f.employee_code;
    if (f.email !== (d.email ?? '')) b.email = f.email || null;
    if (f.join_date !== (d.join_date ?? '')) b.join_date = f.join_date || null;
    if (f.home_branch_ref !== (d.home_branch_ref ?? '')) b.home_branch_ref = f.home_branch_ref || null;
    if (f.home_region_ref !== (d.home_region_ref ?? '')) b.home_region_ref = f.home_region_ref || null;
    if (f.reporting_supervisor_ref !== (d.reporting_supervisor_ref ?? '')) b.reporting_supervisor_ref = f.reporting_supervisor_ref || null;
    if (f.payroll_ref) b.payroll_ref = f.payroll_ref;
    if (f.phone !== d.phone) await api.put(`/v1/staff/${d.staff_ref}/phone`, { phone: f.phone, reason_text });
    if (Object.keys(b).length > 1) await api.put(`/v1/staff/${d.staff_ref}/employment`, b);
    onDone('Employment details saved.');
  };
  const opt = (rows: Array<{ id: string; name: string }>, none: string) => [{ value: '', label: none }, ...rows.map(r => ({ value: r.id, label: r.name }))];
  return <FormDialog open={open} title="Edit employment details" body={d ? `${d.display_name}, ${d.employee_code}. Only changed fields are sent.` : ''} onCancel={onCancel} onSubmit={submit}>
    <div className="w1-form">
      <div className="w1-form__pair"><Input label="Employee code" value={f.employee_code ?? ''} onChange={set('employee_code')} /><Input label="Phone" value={f.phone ?? ''} onChange={set('phone')} /></div>
      <div className="w1-form__pair"><Input label="Email" value={f.email ?? ''} onChange={set('email')} /><Input label="Join date" placeholder="YYYY-MM-DD" value={f.join_date ?? ''} onChange={set('join_date')} /></div>
      <div className="w1-form__pair">
        <Select label="Home branch" value={f.home_branch_ref ?? ''} onChange={set('home_branch_ref')} options={opt((lk?.branches ?? []).map(b => ({ id: b.branch_id, name: b.name })), 'None')} />
        <Select label="Home region" value={f.home_region_ref ?? ''} onChange={set('home_region_ref')} options={opt((lk?.regions ?? []).map(r => ({ id: r.region_id, name: r.name })), 'None')} />
      </div>
      <div className="w1-form__pair">
        <Select label="Reporting supervisor" value={f.reporting_supervisor_ref ?? ''} onChange={set('reporting_supervisor_ref')} options={opt((sups.data ?? []).map(s => ({ id: s.staff_ref, name: s.display_name })), 'None')} />
        <Input label="Payroll reference" value={f.payroll_ref ?? ''} onChange={set('payroll_ref')} hint="Leave empty to keep it" />
      </div>
    </div>
  </FormDialog>;
}
function PinDialog({ kind, first, d, onCancel, onIssued }: { kind: 'reset' | 'unlock'; first: boolean; d: StaffDetail; onCancel: () => void; onIssued: (who: string, r: ActivationIssued) => void }) {
  const firstCode = kind === 'reset' && first;
  return <FormDialog open title={firstCode ? 'Issue first activation code' : kind === 'reset' ? 'Reset PIN' : 'Unlock sign-in'} confirmLabel={firstCode ? 'Issue code' : kind === 'reset' ? 'Reset PIN' : 'Unlock'} danger={!firstCode}
    body={firstCode ? `${d.display_name} has not activated the app yet. A one-time activation code is shown once; give it to them. Their web sign-in is not affected.` : `${d.display_name}. The old PIN stops working. A one-time activation code is shown once; give it to the worker.`} onCancel={onCancel}
    onSubmit={async reason_text => { const r = await api.post<ActivationIssued>(`/v1/credentials/${d.staff_ref}/reset-pin`, { reason_text }); onIssued(d.display_name, r); }} />;
}
function UnbindDialog({ open, d, onCancel, onDone }: { open: boolean; d: StaffDetail | null } & Dn) {
  const live = (d?.devices ?? []).filter(x => x.state !== DEVICE_STATE.removed && x.state !== DEVICE_STATE.retired);
  const [dev, setDev] = useState('');
  useEffect(() => { if (open) setDev(live[0]?.device_ref ?? ''); }, [open, d]); // eslint-disable-line react-hooks/exhaustive-deps
  return <FormDialog open={open} title="Unbind device" body="For a lost or replaced phone. The worker activates again with a new code." confirmLabel="Unbind" danger canSubmit={!!dev} onCancel={onCancel}
    onSubmit={async reason_text => { const r = await api.post<ActivationIssued>(`/v1/devices/${dev}/reset`, { reason_text }); onDone(`Device unbound. Activation code: ${r.activation_code ?? 'already shown'}. It is shown once.`); }}>
    <Select label="Device" value={dev} onChange={e => setDev(e.target.value)} options={live.map(x => ({ value: x.device_ref, label: `${platform(x.platform)} ${x.model ?? ''}, app ${x.app_version}` }))} />
  </FormDialog>;
}
function StatusDialog({ open, exit, d, onCancel, onDone }: { open: boolean; exit: boolean; d: StaffDetail | null } & Dn) {
  const [to, setTo] = useState(String(STAFF_STATE.suspended)); const [date, setDate] = useState('');
  useEffect(() => { if (open) { setTo(String(STAFF_STATE.suspended)); setDate(''); } }, [open]);
  const opts = [{ value: String(STAFF_STATE.suspended), label: 'Suspend' }, { value: String(STAFF_STATE.on_long_leave), label: 'Put on long leave' }, { value: String(STAFF_STATE.active), label: 'Reinstate' }];
  const target = exit ? STAFF_STATE.exited : Number(to);
  // Server codes: 1104 reinstate, 1105 long leave, 1106 suspend, 1107 exit.
  return <FormDialog open={open} title={exit ? 'Set exit date and reason' : 'Suspend, long leave or reinstate'} confirmLabel={exit ? 'Set exit' : 'Change status'} danger={exit || target === STAFF_STATE.suspended}
    body={d ? `${d.display_name} is now ${d.state === STAFF_STATE.active ? 'active' : 'in another state'}. Reinstating works only from suspended or long leave.` : ''} canSubmit={!exit || /^\d{4}-\d{2}-\d{2}$/.test(date)} onCancel={onCancel}
    onSubmit={async reason_text => { const r = await api.post<StaffStateResult>(`/v1/staff/${d!.staff_ref}/state`, { to: target, reason_text, ...(exit ? { exit_date: date } : {}) }); onDone(`Status changed from ${stateLabel(r.from)} to ${stateLabel(r.to)}.`); }}>
    {exit ? <Input label="Exit date" placeholder="YYYY-MM-DD" value={date} onChange={e => setDate(e.target.value)} /> : <Select label="Change to" value={to} onChange={e => setTo(e.target.value)} options={opts} />}
  </FormDialog>;
}
