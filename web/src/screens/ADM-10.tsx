import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '@/api';
import { Alert, Body, Button, Card, DataTable, FilterBand, Foot, Icon, IconButton, Input, PageHead, Select, StateBadge, Tag, useAsync, usePaged, type Page } from '@/ui';
import { POST_STATE } from '@backend/shared/state-codes';
import type { AuditRow, PostBody, PostPatch, PostRow, SettingKeyView } from '@backend/shared/wire';
import { Cell2, Muted, exportCsv, fmtInstant, nowHM, listAll, pct, useDebounced, useLookups, useNotice } from './w1/kit';

const deg = (e6: number) => (e6 / 1e6).toFixed(6);
const e6 = (s: string) => Math.round(Number(s) * 1e6);
const show = (v: unknown): string => { const f = v as Partial<{ lat_e6: number; lng_e6: number; radius_m: number }> | null; return f && typeof f === 'object' && 'lat_e6' in f ? `${deg(f.lat_e6!)}, ${deg(f.lng_e6!)}, ${f.radius_m} m` : String(v ?? 'none'); };
const okDeg = (s: string, max: number) => s.trim() !== '' && Number.isFinite(Number(s)) && Math.abs(Number(s)) <= max;

export default function ADM10() {
  const lk = useLookups(); const [notice, ok, fail] = useNotice();
  const [sp] = useSearchParams();
  const [search, setSearch] = useState(''); const q = useDebounced(search);
  const [region, setRegion] = useState(''); const [branch, setBranch] = useState(sp.get('branch') ?? ''); const [fence, setFence] = useState('');
  const list = usePaged<PostRow>(c => api.get<Page<PostRow>>('/v1/posts', { q, branch_ref: branch || null, state: fence || null, limit: 50, cursor: c }), [q, branch, fence]);
  const [panel, setPanel] = useState<{ mode: 'edit' | 'add'; row?: PostRow } | null>(null);
  const asg = useAsync(() => listAll<{ post_ref: string }>('/v1/assignments', {}, 5), []);
  const rad = useAsync(() => api.get<SettingKeyView>('/v1/settings/post_geo_radius_m').then(s => (typeof s.current?.value === 'number' ? s.current.value : null)).catch(() => null), []);
  const perPost = useMemo(() => { const m = new Map<string, number>(); (asg.data ?? []).forEach(a => m.set(a.post_ref, (m.get(a.post_ref) ?? 0) + 1)); return m; }, [asg.data]);
  const totalAsg = asg.data?.length ?? 0;
  const regionOf = (b: string) => lk.data?.branches.find(x => x.branch_id === b)?.region_ref;
  const rows = list.rows.filter(p => !region || (region === 'none' ? !regionOf(p.branch_ref) : regionOf(p.branch_ref) === region));
  const all = lk.data?.posts ?? []; const nActive = all.filter(p => p.state === POST_STATE.active).length;
  const off = all.filter(p => p.state !== POST_STATE.active);

  const cols = [
    { key: 'name', label: 'Post', min: 80, flex: 10, render: (p: PostRow) => <Cell2 top={p.name} sub={p.description ?? undefined} strong /> },
    { key: 'branch', label: 'Branch', min: 80, flex: 10, render: (p: PostRow) => p.branch_name },
    { key: 'loc', label: 'Location', unit: 'lat, lng', min: 90, flex: 11, render: (p: PostRow) => <Cell2 top={deg(p.fence.lat_e6)} sub={deg(p.fence.lng_e6)} /> },
    { key: 'radius', label: 'Radius', unit: 'm', min: 50, flex: 7, align: 'right' as const, render: (p: PostRow) => p.fence.radius_m },
    { key: 'fence', label: 'Fence', min: 75, flex: 8, render: (p: PostRow) => <StateBadge code={p.state} dot={p.state !== POST_STATE.active} /> },
    { key: 'staff', label: 'Assigned', unit: 'staff', min: 80, flex: 10, render: (p: PostRow) => { const n = perPost.get(p.post_id) ?? 0; return n ? <Cell2 top={n} sub={`${pct(n, totalAsg)} of all`} strong /> : <Muted>None</Muted>; } },
    { key: 'act', label: 'Actions', min: 60, flex: 7, align: 'right' as const, render: (p: PostRow) => panel?.row?.post_id === p.post_id ? <Tag>Editing</Tag> : <span className="w1-rowacts"><IconButton icon="pen-line" size="sm" label={`Edit ${p.name}, ${p.branch_name}`} onClick={() => setPanel({ mode: 'edit', row: p })} /></span> },
  ];
  const hist = useAsync(() => (panel?.row ? api.get<{ items: AuditRow[] }>('/v1/audit', { entity_type: 61, entity_id: panel.row.post_id, limit: 5 }) : Promise.resolve(null)), [panel?.row?.post_id, list.rows]);

  return <>
    <PageHead title="Posts and geo-fence" subtitle={`Where each person stands, and the fence a punch is tested against, updated ${nowHM()}`} exportable onExport={exportCsv('posts', ['Post', 'Branch', 'Lat', 'Lng', 'Radius m'], rows.map(p => [p.name, p.branch_name, deg(p.fence.lat_e6), deg(p.fence.lng_e6), p.fence.radius_m]))} />
    <FilterBand>
      <Input style={{ flex: '1 1 240px', maxWidth: 320 }} label="Search" icon="search" placeholder="Post name or description" value={search} onChange={e => setSearch(e.target.value)} />
      <Select label="Region" value={region} onChange={e => setRegion(e.target.value)} options={[{ value: '', label: 'All regions' }, ...(lk.data?.regions ?? []).map(r => ({ value: r.region_id, label: r.name })), { value: 'none', label: 'No region' }]} />
      <Select label="Branch" value={branch} onChange={e => setBranch(e.target.value)} options={[{ value: '', label: 'All branches' }, ...(lk.data?.branches ?? []).map(b => ({ value: b.branch_id, label: b.name }))]} />
      <Select label="Fence" value={fence} onChange={e => setFence(e.target.value)} options={[{ value: '', label: 'All fence states' }, { value: String(POST_STATE.active), label: 'Active' }, { value: String(POST_STATE.inactive), label: 'Inactive' }, { value: String(POST_STATE.archived), label: 'Archived' }]} />
    </FilterBand>
    <Body answer={lk.status !== 'ready' ? 'Loading posts.' : `${all.length} posts in ${(lk.data?.branches ?? []).length} branches. ${nActive} have an active fence.${off.length ? ` ${off[0]!.name} at ${off[0]!.branch_name} is not active, so deployments there are refused. Set its fence first.` : ''}`}>
      {notice}
      <div className="w1-toolbar">
        <p className="w1-toolbar__count">Showing {rows.length} of {all.length} posts{list.hasMore ? ' (more on the next page)' : ''}. Active fence {nActive} ({pct(nActive, all.length)}), not active {off.length} ({pct(off.length, all.length)}).</p>
        <div className="w1-toolbar__acts"><Button variant="primary" icon="plus" onClick={() => setPanel({ mode: 'add' })}>Add post</Button></div>
      </div>
      <div className="w1-split">
        <div className="w1-stack">
          <Card title="Posts" subtitle={`Assigned staff today: ${totalAsg}. Radius default is ${rad.data ?? 300} m, from Settings.`}>
            <DataTable status={list.status} error={list.error} onRetry={list.reload} rows={rows} hasMore={list.hasMore} loadingMore={list.loadingMore} onMore={list.loadMore} rowKey={p => p.post_id} columns={cols} emptyTitle="No posts match" emptyText="Change the filters or add a post." />
          </Card>
          <Card title="Recent fence changes" subtitle={panel?.row ? `Last 5 changes to ${panel.row.name}. Every change is logged with the old and new value.` : 'Pick Edit on a post to see its changes. The server reads the log one post at a time.'}>
            {panel?.row ? <DataTable status={hist.status} error={hist.error} onRetry={hist.reload} rows={hist.data?.items ?? []} rowKey={a => String(a.seq)} emptyTitle="No changes logged" columns={[
              { key: 'chg', label: 'Change', min: 160, flex: 2, render: (a: AuditRow) => <Cell2 top={a.changed_fields ? Object.entries(a.changed_fields).map(([k, v]) => { const o = v as { old?: unknown; new?: unknown } | null; return o && typeof o === 'object' && 'new' in o ? `${k}: ${show(o.old)} to ${show(o.new)}` : k; }).join('; ') : (a.reason_text ?? 'Created')} sub={a.reason_text ?? undefined} strong /> },
              { key: 'st', label: 'Fence', min: 100, render: (a: AuditRow) => a.to_state != null ? <StateBadge code={a.to_state} dot={false} /> : <Muted>Unchanged</Muted> },
              { key: 'by', label: 'Changed by', min: 100, render: (a: AuditRow) => a.actor_role },
              { key: 'at', label: 'When', min: 90, render: (a: AuditRow) => fmtInstant(a.at) },
            ]} /> : <Muted>Nothing selected.</Muted>}
          </Card>
        </div>
        {panel ? <PostPanel key={panel.row?.post_id ?? 'add'} mode={panel.mode} row={panel.row} branches={lk.data?.branches ?? []} defBranch={branch} radius={rad.data ?? 300} staff={panel.row ? perPost.get(panel.row.post_id) ?? 0 : 0} totalAsg={totalAsg}
          onClose={() => setPanel(null)} onDone={m => { ok(m); setPanel(null); list.reload(); lk.reload(); }} fail={fail} />
          : <Card boxed title="Edit post and fence"><Muted>Pick Edit on a post, or Add post.</Muted></Card>}
      </div>
      <Foot items={[
        { term: 'Post', definition: 'The place a person stands, under one branch. Assignment is staff to post to schedule.' },
        { term: 'Location', definition: 'Latitude and longitude of the post centre, in decimal degrees.' },
        { term: 'Radius', definition: 'Fence radius around the post centre, in metres. A punch inside it passes the location check.' },
        { term: 'Fence', definition: 'Active: used to test punches. Inactive: drawn but not in force, so post-bound deployments are refused. Archived: past, kept for old punches.' },
        { term: 'Assigned', definition: 'Staff assigned to the post, with the share of all assigned staff.', formula: 'assigned to post / all assigned x 100' },
        { term: 'Accuracy tolerance', definition: 'Allowance for phone GPS error. Value open until decision D3.' },
      ]} notes="Fence shape and tolerance wait for D3. A fence edit changes the post in place and writes an audit row with the old and new values; fence versions are not stored. Rows outside the viewer's scope are never shown." sources="Screen ADM-10 in SCREEN-LIST.md section 10 (S41 card used) and SCOPE-SYNC-R9.md section 1 (post, geo-fence on post, default radius). Flow B1." />
    </Body>
  </>;
}

function PostPanel({ mode, row, branches, defBranch, radius, staff, totalAsg, onClose, onDone, fail }: { mode: 'edit' | 'add'; row?: PostRow; branches: Array<{ branch_id: string; name: string }>; defBranch: string; radius: number; staff: number; totalAsg: number; onClose: () => void; onDone: (m: string) => void; fail: (e: unknown) => void }) {
  const [f, setF] = useState({ name: row?.name ?? '', branch: row?.branch_ref ?? defBranch, desc: row?.description ?? '', lat: row ? deg(row.fence.lat_e6) : '', lng: row ? deg(row.fence.lng_e6) : '', radius: row ? String(row.fence.radius_m) : '', note: '' });
  const [busy, setBusy] = useState(false);
  const set = (k: string) => (e: { target: { value: string } }) => setF(p => ({ ...p, [k]: e.target.value }));
  const rr = f.radius === '' ? radius : Number(f.radius);
  const valid = f.name.trim() && f.branch && okDeg(f.lat, 90) && okDeg(f.lng, 180) && Number.isInteger(rr) && rr > 0 && (mode === 'add' || f.note.trim());
  const save = async (state: number) => {
    setBusy(true);
    try {
      if (mode === 'add') {
        const b: PostBody = { branch_ref: f.branch, name: f.name.trim(), description: f.desc.trim() || null, lat_e6: e6(f.lat), lng_e6: e6(f.lng), ...(f.radius !== '' ? { geo_radius_m: rr } : {}) };
        const r = await api.post<{ post_id: string }>('/v1/posts', b);
        if (state !== POST_STATE.active) await api.put(`/v1/posts/${r.post_id}`, { state, reason_text: f.note.trim() || 'saved as draft' } satisfies PostPatch);
        onDone(`Post ${b.name} added${state === POST_STATE.active ? '' : ' as inactive'}.`);
      } else {
        const b: PostPatch = { reason_text: f.note.trim() };
        if (f.name.trim() !== row!.name) b.name = f.name.trim();
        if ((f.desc.trim() || null) !== row!.description) b.description = f.desc.trim() || null;
        if (e6(f.lat) !== row!.fence.lat_e6) b.lat_e6 = e6(f.lat);
        if (e6(f.lng) !== row!.fence.lng_e6) b.lng_e6 = e6(f.lng);
        if (rr !== row!.fence.radius_m) b.geo_radius_m = rr;
        if (state !== row!.state) b.state = state;
        await api.put(`/v1/posts/${row!.post_id}`, b);
        onDone(`Post ${f.name.trim()} saved.`);
      }
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  return <Card boxed title="Edit post and fence" actions={<IconButton icon="x" size="sm" label="Close edit panel" onClick={onClose} />}>
    <div className="w1-form">
      <p className="w1-lead">{mode === 'add' ? 'A new post.' : `${row!.name}, ${row!.branch_name}.`} Every change is logged with who made it.</p>
      <Input label="Post name" value={f.name} onChange={set('name')} />
      <Select label="Branch" value={f.branch} onChange={set('branch')} disabled={mode === 'edit'} hint={mode === 'edit' ? 'A post cannot move to another branch.' : undefined} options={[{ value: '', label: 'Pick a branch' }, ...branches.map(b => ({ value: b.branch_id, label: b.name }))]} />
      <Input label="Description" value={f.desc} onChange={set('desc')} />
      <div className="w1-map" role="img" aria-label={`Map area placeholder with a ${rr} metre fence ring around the post centre`}>
        <p className="w1-map__tag">{Number.isFinite(rr) ? rr : ''} m</p>
        <span className="w1-map__ring"><Icon name="map-pin" size={26} /></span>
        <p className="w1-map__cap">Map area. Type the centre below. No map tiles yet.</p>
      </div>
      <div className="w1-form__pair">
        <Input label="Latitude" value={f.lat} onChange={set('lat')} error={f.lat && !okDeg(f.lat, 90) ? 'Between -90 and 90' : undefined} />
        <Input label="Longitude" value={f.lng} onChange={set('lng')} error={f.lng && !okDeg(f.lng, 180) ? 'Between -180 and 180' : undefined} />
      </div>
      <Input label="Fence radius (m)" type="number" min="1" step="50" value={f.radius} placeholder={String(radius)} onChange={set('radius')} hint={`Empty uses the setting, ${radius} m. Limits wait for decision D3.`} />
      <div className="w1-form__pair"><Select label="Shape" options={['Circle']} disabled hint="Polygon waits for D3." /><Input label="Accuracy tolerance (m)" disabled placeholder="Waits for D3" /></div>
      <Input label={mode === 'edit' ? 'Change note (required)' : 'Change note'} placeholder={mode === 'edit' ? 'Why this change' : 'Optional. Saved with the change log.'} value={f.note} onChange={set('note')} />
      <dl className="w1-kv">
        <dt>Fence</dt><dd>{row ? <StateBadge code={row.state} /> : 'None yet'}</dd>
        <dt>Saving</dt><dd>{mode === 'add' ? 'Creates the post' : 'Edits in place, old value logged'}</dd>
        <dt>Assigned staff</dt><dd>{staff} ({pct(staff, totalAsg)} of {totalAsg})</dd>
      </dl>
      <Alert tone="info" title="A fence change is logged">The audit record keeps the old and new centre and radius. Making a fence active puts it in force for the next punch.</Alert>
      <div className="w1-form__btns">
        <Button variant="primary" icon="circle-check" disabled={!valid || busy} onClick={() => save(POST_STATE.active)}>Make fence active</Button>
        <Button variant="secondary" icon="save" disabled={!valid || busy} onClick={() => save(POST_STATE.inactive)}>Save as draft</Button>
      </div>
    </div>
  </Card>;
}
