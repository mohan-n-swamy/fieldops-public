import { useMemo, useState } from 'react';
import { api } from '@/api';
import { Alert, Body, Button, Card, ConfirmDialog, DataTable, FilterBand, Foot, IconButton, Input, PageHead, Select, StateBadge, useAsync, usePaged, type Page } from '@/ui';
import { BRANCH_STATE, POST_STATE, REGION_STATE, SCHEDULE_STATE } from '@backend/shared/state-codes';
import type { BranchBody, BranchDetail, BranchPatch, BranchRow, RegionBody, RegionPatch, RegionRow, ScheduleRow, StaffListRow } from '@backend/shared/wire';
import { Cell2, FormDialog, Muted, exportCsv, listAll, nowHM, pct, useDebounced, useLookups, useNotice } from './w1/kit';

const BSTATES = [{ value: String(BRANCH_STATE.active), label: 'Active' }, { value: String(BRANCH_STATE.inactive), label: 'Inactive' }, { value: String(BRANCH_STATE.archived), label: 'Archived' }];
const ZONES = ['Asia/Kolkata', 'Asia/Dubai', 'Asia/Singapore', 'UTC'];

export default function ADM09() {
  const lk = useLookups(); const [notice, ok, fail] = useNotice();
  const [search, setSearch] = useState(''); const q = useDebounced(search);
  const [region, setRegion] = useState(''); const [status, setStatus] = useState(''); const [fence, setFence] = useState('');
  const list = usePaged<BranchRow>(c => api.get<Page<BranchRow>>('/v1/branches', { q, state: status || null, region_ref: region && region !== 'none' ? region : null, limit: 50, cursor: c }), [q, status, region]);
  const [panel, setPanel] = useState<{ mode: 'edit' | 'add'; row?: BranchRow } | null>(null);

  const posts = lk.data?.posts ?? []; const all = lk.data?.branches ?? [];
  const postsOf = (id: string) => posts.filter(p => p.branch_ref === id);
  const unfenced = (id: string) => postsOf(id).filter(p => p.state !== POST_STATE.active);
  const rows = list.rows.filter(b => (region !== 'none' || !b.region_ref) && (!fence || (fence === 'all') === (unfenced(b.branch_id).length === 0)));
  const totalStaff = all.reduce((s, b) => s + b.assigned_users, 0), totalPosts = all.reduce((s, b) => s + b.total_posts, 0);
  const activeStaff = all.filter(b => b.state === BRANCH_STATE.active).reduce((s, b) => s + b.assigned_users, 0);
  const nInactivePosts = posts.filter(p => p.state !== POST_STATE.active).length;
  const countBy = (s: number) => list.rows.filter(b => b.state === s).length;

  // regions
  const regions = usePaged<RegionRow>(c => api.get<Page<RegionRow>>('/v1/regions', { limit: 50, cursor: c }), []);
  const sups = useAsync(() => listAll<StaffListRow>('/v1/staff', { is_supervisor: true }, 2), []);
  const supName = (id: string | null) => sups.data?.find(s => s.staff_ref === id)?.display_name;
  const [regEdit, setRegEdit] = useState<{ row?: RegionRow } | null>(null); const [archive, setArchive] = useState<RegionRow | null>(null);
  const reloadAll = () => { list.reload(); regions.reload(); lk.reload(); };
  const inRegion = (id: string) => all.filter(b => b.region_ref === id);

  return <>
    <PageHead title="Branches and regions" subtitle={`Where staff work, grouped for scope filters, updated ${nowHM()}`} exportable onExport={exportCsv('branches', ['Code', 'Branch', 'Region', 'Posts', 'Assigned'], rows.map(b => [b.branch_code, b.name, b.region_name, b.total_posts, b.assigned_users]))} />
    <FilterBand>
      <Input style={{ flex: '1 1 240px', maxWidth: 320 }} label="Search" icon="search" placeholder="Branch name" value={search} onChange={e => setSearch(e.target.value)} />
      <Select label="Region" value={region} onChange={e => setRegion(e.target.value)} options={[{ value: '', label: 'All regions' }, ...(lk.data?.regions ?? []).map(r => ({ value: r.region_id, label: r.name })), { value: 'none', label: 'No region' }]} />
      <Select label="Status" value={status} onChange={e => setStatus(e.target.value)} options={[{ value: '', label: 'All statuses' }, ...BSTATES]} />
      <Select label="Fence" value={fence} onChange={e => setFence(e.target.value)} options={[{ value: '', label: 'All branches' }, { value: 'all', label: 'Every post active' }, { value: 'some', label: 'Some posts not active' }]} />
    </FilterBand>
    <Body answer={lk.status !== 'ready' ? 'Loading branches.' : `${all.length} ${all.length === 1 ? 'branch' : 'branches'} in ${(lk.data?.regions ?? []).length} ${(lk.data?.regions ?? []).length === 1 ? 'region' : 'regions'}, with ${totalPosts} posts and ${totalStaff} assigned staff.${nInactivePosts ? ` ${nInactivePosts} ${nInactivePosts === 1 ? 'post is' : 'posts are'} not active, so deployments there are refused.` : ' Every post has an active fence.'}`}>
      {notice}
      <div className="w1-toolbar">
        <p className="w1-toolbar__count">Showing {rows.length} of {list.rows.length} branches. Active {countBy(BRANCH_STATE.active)}, inactive {countBy(BRANCH_STATE.inactive)}, archived {countBy(BRANCH_STATE.archived)}.</p>
        <div className="w1-toolbar__acts"><Button variant="primary" icon="plus" onClick={() => setPanel({ mode: 'add' })}>Add branch</Button></div>
      </div>
      <div className="w1-split">
        <Card title="Branches" subtitle={`Active branches hold ${activeStaff} of ${totalStaff} assigned staff (${pct(activeStaff, totalStaff)}). Posts fenced: ${totalPosts - nInactivePosts} of ${totalPosts} (${pct(totalPosts - nInactivePosts, totalPosts)}).`}>
          <DataTable status={list.status} error={list.error} onRetry={list.reload} rows={rows} hasMore={list.hasMore} loadingMore={list.loadingMore} onMore={list.loadMore} rowKey={b => b.branch_id}
            emptyTitle="No branches match" emptyText="Change the filters or add a branch." columns={[
              { key: 'name', label: 'Branch', min: 110, render: b => <Cell2 top={b.name} sub={b.contract_label ?? 'No contract yet'} strong /> },
              { key: 'region', label: 'Region', min: 70, render: b => b.region_name ?? <Muted>No region</Muted> },
              { key: 'state', label: 'Status', min: 70, render: b => <StateBadge code={b.state} dot={false} /> },
              { key: 'posts', label: 'Posts', unit: 'posts', min: 140, flex: 2, render: b => { const n = unfenced(b.branch_id).length; return <Cell2 top={b.total_posts} sub={n ? `${n} not active` : 'All fenced'} strong />; } },
              { key: 'staff', label: 'Assigned', unit: 'staff', min: 100, render: b => b.assigned_users ? <Cell2 top={b.assigned_users} sub={`${pct(b.assigned_users, totalStaff)} of all`} strong /> : <Muted>None</Muted> },
              { key: 'act', label: 'Actions', min: 70, align: 'right', render: b => <span className="w1-rowacts"><IconButton icon="pen-line" size="sm" label={'Edit ' + b.name} onClick={() => setPanel({ mode: 'edit', row: b })} /><IconButton icon="map-pin" size="sm" label={'Posts of ' + b.name} onClick={() => { location.hash = `#/posts?branch=${b.branch_id}`; }} /></span> },
            ]} />
        </Card>
        {panel ? <BranchPanel key={panel.row?.branch_id ?? 'add'} mode={panel.mode} row={panel.row} regions={lk.data?.regions ?? []} schedules={lk.data?.schedules ?? []} totalStaff={totalStaff} onClose={() => setPanel(null)}
          onDone={m => { ok(m); setPanel(null); reloadAll(); }} fail={fail} />
          : <Card boxed title="Edit branch"><Muted>Pick Edit on a branch, or Add branch.</Muted></Card>}
      </div>
      <Card title="Regions" subtitle={`Optional groups of branches for scope filters. ${all.filter(b => b.region_ref).length} of ${all.length} branches (${pct(all.filter(b => b.region_ref).length, all.length)}) sit in a region.`}
        actions={<Button variant="secondary" size="sm" icon="plus" onClick={() => setRegEdit({})}>Add region</Button>}>
        <DataTable status={regions.status} error={regions.error} onRetry={regions.reload} rows={regions.rows} hasMore={regions.hasMore} loadingMore={regions.loadingMore} onMore={regions.loadMore} rowKey={r => r.region_id}
          emptyTitle="No regions" emptyText="A branch can stand without a region." columns={[
            { key: 'name', label: 'Region', min: 100, flex: 2, render: r => <Cell2 top={r.name} sub={r.region_key} strong /> },
            { key: 'lead', label: 'Lead supervisor', min: 140, render: r => supName(r.lead_supervisor_ref) ?? <Muted>Not set</Muted> },
            { key: 'state', label: 'Status', min: 90, render: r => <StateBadge code={r.state} dot={false} /> },
            { key: 'branches', label: 'Branches', unit: 'branches', min: 130, align: 'right', render: r => r.branch_count },
            { key: 'posts', label: 'Posts', unit: 'posts', min: 80, align: 'right', render: r => inRegion(r.region_id).reduce((s, b) => s + b.total_posts, 0) },
            { key: 'staff', label: 'Assigned', unit: 'staff', min: 110, render: r => { const n = inRegion(r.region_id).reduce((s, b) => s + b.assigned_users, 0); return n ? <Cell2 top={n} sub={`${pct(n, totalStaff)} of all`} strong /> : <Muted>None</Muted>; } },
            { key: 'act', label: 'Actions', min: 70, align: 'right', render: r => <span className="w1-rowacts"><IconButton icon="pen-line" size="sm" label={'Edit ' + r.name} onClick={() => setRegEdit({ row: r })} />{r.state === REGION_STATE.inactive ? <IconButton icon="archive" size="sm" label={'Archive ' + r.name} onClick={() => setArchive(r)} /> : null}</span> },
          ]} />
      </Card>
      {regEdit ? <RegionDialog row={regEdit.row} regions={lk.data?.regions ?? []} sups={sups.data ?? []} onCancel={() => setRegEdit(null)} onDone={m => { ok(m); setRegEdit(null); reloadAll(); }} /> : null}
      <ConfirmDialog open={!!archive} title={`Archive ${archive?.name ?? ''}`} body="An archived region is kept for history and no longer offered as a scope." confirmLabel="Archive" danger onCancel={() => setArchive(null)}
        onConfirm={async reason_text => { await api.put(`/v1/regions/${archive!.region_id}`, { state: REGION_STATE.archived, reason_text } satisfies RegionPatch); ok(`${archive!.name} archived.`); setArchive(null); reloadAll(); }} />
      <Foot items={[
        { term: 'Branch', definition: 'A location where staff work. It holds posts. It may sit in one region.' },
        { term: 'Status', definition: 'Active: usable for shifts. Inactive: not staffed for now. Archived: ended, kept for history.' },
        { term: 'Posts', definition: 'Posts under the branch. The line below says whether each has an active geo-fence. A post that is not active refuses post-bound deployments.', formula: 'fenced share = active posts / posts x 100' },
        { term: 'Assigned', definition: 'Staff assigned today to a post of the branch, with the share of all assigned staff.', formula: 'assigned to branch / all assigned x 100' },
        { term: 'Region', definition: 'An optional named group of branches, with a lead supervisor. Active, Inactive (no branches now) or Archived. An inactive region can be archived from its row.' },
        { term: 'Client and contract', definition: 'The client and the contract the branch is serviced under, as labels.' },
      ]} notes="Region is optional on a branch (R9). Rows outside the viewer's scope are never shown." sources="Screen ADM-09 in SCREEN-LIST.md section 10 (S41 card) and SCOPE-SYNC-R9.md sections 1 and 2 (branch, region). Flows B1, N3." />
    </Body>
  </>;
}

function BranchPanel({ mode, row, regions, schedules, totalStaff, onClose, onDone, fail }: { mode: 'edit' | 'add'; row?: BranchRow; regions: RegionRow[]; schedules: ScheduleRow[]; totalStaff: number; onClose: () => void; onDone: (m: string) => void; fail: (e: unknown) => void }) {
  const [f, setF] = useState({ code: '', name: row?.name ?? '', region: row?.region_ref ?? '', address: row?.address ?? '', client: row?.client_label ?? '', contract: row?.contract_label ?? '', lat: row?.lat_e6 != null ? (row.lat_e6 / 1e6).toFixed(6) : '', lng: row?.lng_e6 != null ? (row.lng_e6 / 1e6).toFixed(6) : '', dsched: row?.default_schedule_ref ?? '', zone: 'Asia/Kolkata', state: String(row?.state ?? BRANCH_STATE.active), note: '' });
  const [busy, setBusy] = useState(false);
  const det = useAsync(() => (row ? api.get<BranchDetail>(`/v1/branches/${row.branch_id}`) : Promise.resolve(null)), [row?.branch_id]);
  const stateChanged = row && Number(f.state) !== row.state;
  const posOk = (f.lat.trim() === '') === (f.lng.trim() === '') && (f.lat.trim() === '' || (Math.abs(Number(f.lat)) <= 90 && Math.abs(Number(f.lng)) <= 180 && Number.isFinite(Number(f.lat)) && Number.isFinite(Number(f.lng))));
  const valid = posOk && f.name.trim() && (mode === 'edit' || (f.code.trim() && f.zone.trim())) && (!stateChanged || f.note.trim());
  const set = (k: string) => (e: { target: { value: string } }) => setF(p => ({ ...p, [k]: e.target.value }));
  const extra = () => ({ client_label: f.client.trim() || null, contract_label: f.contract.trim() || null, lat_e6: f.lat.trim() === '' ? null : Math.round(Number(f.lat) * 1e6), lng_e6: f.lng.trim() === '' ? null : Math.round(Number(f.lng) * 1e6), default_schedule_ref: f.dsched || null });
  const save = async () => {
    setBusy(true);
    try {
      if (mode === 'add') { const b: BranchBody = { branch_code: f.code.trim(), name: f.name.trim(), region_ref: f.region || null, time_zone: f.zone.trim(), address: f.address.trim() || null, ...extra() }; await api.post('/v1/branches', b); onDone(`Branch ${b.name} added.`); }
      else { const b: BranchPatch = { name: f.name.trim(), region_ref: f.region || null, address: f.address.trim() || null, ...extra(), ...(stateChanged ? { state: Number(f.state) } : {}), ...(f.note.trim() ? { reason_text: f.note.trim() } : {}) }; await api.put(`/v1/branches/${row!.branch_id}`, b); onDone(`Branch ${f.name.trim()} saved.`); }
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const d = det.data; const bad = d?.posts.filter(p => p.state !== POST_STATE.active) ?? [];
  return <Card boxed title={mode === 'add' ? 'Add branch' : 'Edit branch'} actions={<IconButton icon="x" size="sm" label="Close edit panel" onClick={onClose} />}>
    <div className="w1-form">
      <p className="w1-lead">{mode === 'add' ? 'A new branch has no posts yet. Every change is logged with who made it.' : `${row!.branch_code}, ${row!.region_name ?? 'no region'}. Every change is logged with who made it.`}</p>
      {mode === 'add' ? <div className="w1-form__pair"><Input label="Branch code" value={f.code} onChange={set('code')} hint="Short and unique, for example BLR-02" /><Select label="Time zone" value={f.zone} onChange={set('zone')} hint="Not editable later" options={ZONES} /></div> : null}
      <Input label="Branch name" value={f.name} onChange={set('name')} />
      <Select label="Region" value={f.region} onChange={set('region')} hint="Optional. A branch can stand without a region." options={[{ value: '', label: 'No region' }, ...regions.map(r => ({ value: r.region_id, label: r.name }))]} />
      <Input label="Address" multiline rows={2} value={f.address} onChange={set('address')} />
      <div className="w1-form__pair">
        <Input label="Latitude" value={f.lat} onChange={set('lat')} error={f.lat && !(Math.abs(Number(f.lat)) <= 90) ? 'Between -90 and 90' : undefined} hint="Branch centre. Give both or neither." />
        <Input label="Longitude" value={f.lng} onChange={set('lng')} error={f.lng && !(Math.abs(Number(f.lng)) <= 180) ? 'Between -180 and 180' : undefined} />
      </div>
      <div className="w1-form__pair"><Input label="Client" value={f.client} onChange={set('client')} /><Input label="Contract" value={f.contract} onChange={set('contract')} /></div>
      <Select label="Default schedule" value={f.dsched} onChange={set('dsched')} hint="A new post here starts with this schedule." options={[{ value: '', label: 'No default' }, ...schedules.filter(x => x.state === SCHEDULE_STATE.active).map(x => ({ value: x.schedule_id, label: `${x.name}, ${x.start_time} to ${x.end_time}` }))]} />
      {mode === 'edit' ? <Select label="Status" value={f.state} onChange={set('state')} hint="Inactive: not staffed for now. Changing it needs a note." options={BSTATES} /> : null}
      <Input label={stateChanged ? 'Change note (required)' : 'Change note'} placeholder="Optional. Saved with the change log." value={f.note} onChange={set('note')} />
      {mode === 'edit' ? <dl className="w1-kv">
        <dt>Time zone</dt><dd>{row!.time_zone}</dd>
        <dt>Client and contract</dt><dd>{[row!.client_label, row!.contract_label].filter(Boolean).join(', ') || 'Not set'}</dd>
        <dt>Posts</dt><dd>{d ? d.posts.length : row!.total_posts}</dd>
        <dt>Posts active</dt><dd>{d ? `${d.posts.length - bad.length} of ${d.posts.length} (${pct(d.posts.length - bad.length, d.posts.length)})` : 'Loading'}</dd>
        <dt>Assigned staff</dt><dd>{row!.assigned_users} ({pct(row!.assigned_users, totalStaff)} of {totalStaff})</dd>
        <dt>Required strength</dt><dd>{d ? `${d.strength.required} staff` : 'Loading'}</dd>
      </dl> : null}
      {bad.map(p => <Alert key={p.post_id} tone="danger" title={`${p.name} has no active fence`} action={<Button variant="secondary" size="sm" icon="map-pin" onClick={() => { location.hash = `#/posts?branch=${row!.branch_id}`; }}>Set fence</Button>}>Deployments to {p.name} are refused until it is active.</Alert>)}
      <div className="w1-form__btns"><Button variant="primary" icon="save" disabled={!valid || busy} onClick={save}>{mode === 'add' ? 'Add branch' : 'Save branch'}</Button></div>
    </div>
  </Card>;
}

function RegionDialog({ row, regions, sups, onCancel, onDone }: { row?: RegionRow; regions: RegionRow[]; sups: StaffListRow[]; onCancel: () => void; onDone: (m: string) => void }) {
  const [f, setF] = useState({ key: '', name: row?.name ?? '', lead: row?.lead_supervisor_ref ?? '', parent: row?.parent_region_ref ?? '', state: String(row?.state ?? REGION_STATE.active) });
  const set = (k: string) => (e: { target: { value: string } }) => setF(p => ({ ...p, [k]: e.target.value }));
  const opts = useMemo(() => ({ sup: [{ value: '', label: 'Not set' }, ...sups.map(s => ({ value: s.staff_ref, label: s.display_name }))], par: [{ value: '', label: 'None' }, ...regions.filter(r => r.region_id !== row?.region_id).map(r => ({ value: r.region_id, label: r.name }))] }), [sups, regions, row]);
  return <FormDialog open title={row ? `Edit ${row.name}` : 'Add region'} confirmLabel={row ? 'Save region' : 'Add region'} needReason={!!row} canSubmit={!!f.name.trim() && (!!row || !!f.key.trim())} onCancel={onCancel}
    onSubmit={async reason_text => {
      if (row) { const b: RegionPatch = { name: f.name.trim(), lead_supervisor_ref: f.lead || null, parent_region_ref: f.parent || null, ...(Number(f.state) !== row.state ? { state: Number(f.state) } : {}), reason_text }; await api.put(`/v1/regions/${row.region_id}`, b); onDone(`${f.name.trim()} saved.`); }
      else { const b: RegionBody = { region_key: f.key.trim(), name: f.name.trim(), lead_supervisor_ref: f.lead || null, parent_region_ref: f.parent || null }; await api.post('/v1/regions', b); onDone(`Region ${b.name} added.`); }
    }}>
    <div className="w1-form">
      {row ? null : <Input label="Region key" value={f.key} onChange={set('key')} hint="Short and unique, for example south" />}
      <Input label="Region name" value={f.name} onChange={set('name')} />
      <Select label="Lead supervisor" value={f.lead} onChange={set('lead')} options={opts.sup} />
      <Select label="Parent region" value={f.parent} onChange={set('parent')} options={opts.par} />
      {row ? <Select label="Status" value={f.state} onChange={set('state')} options={[{ value: String(REGION_STATE.active), label: 'Active' }, { value: String(REGION_STATE.inactive), label: 'Inactive' }]} /> : null}
    </div>
  </FormDialog>;
}
