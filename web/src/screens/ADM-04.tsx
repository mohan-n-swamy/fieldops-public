import { useMemo, useState } from 'react';
import { api } from '@/api';
import { Alert, Body, Breadcrumbs, Button, Card, DataTable, FilterBand, Foot, Input, PageHead, one, Select, Tag, useAsync, usePaged, type Page } from '@/ui';
import { STAFF_STATE } from '@backend/shared/state-codes';
import type { AdminRow, StaffListRow } from '@backend/shared/wire';
import { Muted, byId, exportCsv, fmtDay, nowHM, listAll, useDebounced, useLookups, useNotice } from './w1/kit';

export default function ADM04() {
  const [search, setSearch] = useState(''); const q = useDebounced(search); const [branch, setBranch] = useState(''); const [post, setPost] = useState('');
  const [notice, ok, fail] = useNotice();
  const lk = useLookups();
  const list = usePaged<StaffListRow>(c => api.get<Page<StaffListRow>>('/v1/staff', { is_supervisor: true, q, branch_ref: branch || null, limit: 25, cursor: c }), [q, branch]);
  const admins = useAsync(() => listAll<AdminRow>('/v1/admins', { all: true }, 3).catch(() => [] as AdminRow[]), []);
  const adminBy = useMemo(() => byId(admins.data ?? [], a => a.staff_ref), [admins.data]);
  const branchBy = useMemo(() => byId(lk.data?.branches ?? [], b => b.branch_id), [lk.data]);
  const postBy = useMemo(() => byId(lk.data?.posts ?? [], p => p.post_id), [lk.data]);
  // "In scope": distinct staff with a live assignment at a post inside the supervisor's scope (one read of live assignments, counted here)
  const asg = useAsync(() => listAll<{ staff_ref: string; post_ref: string }>('/v1/assignments', {}, 5), []);
  // A supervisor with a web role is scoped by that role; one without is scoped to the posts they are assigned to (the phone's own scope).
  type Sc = { all: boolean; branch_refs: string[]; region_refs: string[]; post_refs: string[]; own: boolean };
  const scopeOf = (ref: string): Sc | null => {
    const a = adminBy.get(ref); if (a) return { ...a.scope, own: false };
    const mine = (asg.data ?? []).filter(x => x.staff_ref === ref).map(x => x.post_ref);
    return mine.length ? { all: false, branch_refs: [], region_refs: [], post_refs: [...new Set(mine)], own: true } : null;
  };
  const postsOf = (sc: Sc | null): Set<string> => {
    const out = new Set<string>(); if (!sc || !lk.data) return out;
    lk.data.posts.forEach(p => { if (sc.all || sc.post_refs.includes(p.post_id) || sc.branch_refs.includes(p.branch_ref) || sc.region_refs.includes(branchBy.get(p.branch_ref)?.region_ref ?? '')) out.add(p.post_id); });
    return out;
  };
  const inScope = (ref: string): number | null => {
    if (!asg.data || !lk.data) return null;
    const posts = postsOf(scopeOf(ref));
    return new Set(asg.data.filter(x => posts.has(x.post_ref)).map(x => x.staff_ref)).size;
  };

  const [candidate, setCandidate] = useState(''); const [addReason, setAddReason] = useState('');
  const cands = useAsync(() => listAll<StaffListRow>('/v1/staff', { is_supervisor: false, state: STAFF_STATE.active }, 3), [list.rows.length]);
  const [removing, setRemoving] = useState<StaffListRow | null>(null); const [rmReason, setRmReason] = useState('');
  const [busy, setBusy] = useState(false);
  const flag = async (s: StaffListRow, on: boolean, reason: string) => {
    setBusy(true);
    try { await api.put(`/v1/staff/${s.staff_ref}/supervisor-flag`, { is_supervisor: on, reason_text: reason }); ok(on ? `${s.display_name} is now a supervisor.` : `${s.display_name} is no longer a supervisor.`); setRemoving(null); setRmReason(''); setCandidate(''); setAddReason(''); list.reload(); cands.reload(); }
    catch (e) { fail(e); } finally { setBusy(false); }
  };

  const reach = (ref: string) => postsOf(scopeOf(ref));
  const covered = useMemo(() => { const c = new Set<string>(); list.rows.forEach(r => reach(r.staff_ref).forEach(x => c.add(x))); return c; }, [list.rows, adminBy, asg.data, lk.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const allPosts = lk.data?.posts ?? []; const bare = allPosts.filter(p => !covered.has(p.post_id));
  const shown = post ? list.rows.filter(r => reach(r.staff_ref).has(post)) : list.rows;
  const scope = (r: StaffListRow) => {
    const sc = scopeOf(r.staff_ref);
    if (!sc) return { branches: [] as string[], posts: [] as string[], note: 'No scope' };
    if (sc.all) return { branches: ['All branches'], posts: ['All posts'], note: '' };
    const ps = sc.post_refs.map(i => postBy.get(i)?.name ?? '').filter(Boolean);
    const bs = sc.own ? [...new Set(sc.post_refs.map(i => postBy.get(i)?.branch_name ?? '').filter(Boolean))] : [...sc.branch_refs.map(i => branchBy.get(i)?.name ?? ''), ...sc.region_refs.map(i => lk.data?.regions.find(x => x.region_id === i)?.name ?? '')].filter(Boolean);
    return { branches: bs, posts: ps.length ? ps : bs.length ? ['All posts'] : [], note: '' };
  };
  const tags = (l: string[], none: string) => l.length ? <span className="w1-tags">{l.map(x => <Tag key={x}>{x}</Tag>)}</span> : <Muted>{none}</Muted>;
  const pick = cands.data?.find(c => c.staff_ref === candidate);
  const pickScope = pick ? scope(pick) : null;

  const cols = [
    { key: 'employee_code', label: 'Emp id', min: 80 },
    { key: 'display_name', label: 'Name', min: 130, flex: 2, render: (r: StaffListRow) => <span className="cc-num-strong">{r.display_name}</span> },
    { key: 'b', label: 'Scope branches', min: 170, flex: 2, render: (r: StaffListRow) => { const s = scope(r); return tags(s.branches, s.note); } },
    { key: 'p', label: 'Scope posts', min: 190, flex: 2, render: (r: StaffListRow) => { const s = scope(r); return tags(s.posts, s.note); } },
    { key: 'n', label: 'In scope', unit: 'staff', min: 90, align: 'right' as const, render: (r: StaffListRow) => { const n = scopeOf(r.staff_ref) ? inScope(r.staff_ref) : null; return n == null ? <Muted>{asg.status === 'loading' ? 'Loading' : 'No scope'}</Muted> : n.toLocaleString('en-US'); } },
    { key: 'since', label: 'Supervisor since', min: 110, render: (r: StaffListRow) => r.supervisor_since ? fmtDay(r.supervisor_since) : <Muted>Not set</Muted> },
    { key: 'act', label: 'Actions', min: 110, align: 'right' as const, render: (r: StaffListRow) => <Button variant="secondary" size="sm" icon="user-minus" onClick={() => setRemoving(r)}>Remove</Button> },
  ];

  return <>
    <PageHead title="Supervisors" subtitle={`Staff who can mark attendance for others in the app, updated ${nowHM()}`} exportable onExport={exportCsv('supervisors', ['Emp id', 'Name', 'Phone'], list.rows.map(r => [r.employee_code, r.display_name, r.phone]))} />
    <FilterBand>
      <Input style={{ flex: '1 1 240px', maxWidth: 320 }} label="Search" icon="search" placeholder="Name or employee id" value={search} onChange={e => setSearch(e.target.value)} />
      <Select label="Branch" value={branch} onChange={e => { setBranch(e.target.value); setPost(''); }} options={[{ value: '', label: 'All branches' }, ...(lk.data?.branches ?? []).map(b => ({ value: b.branch_id, label: b.name }))]} />
      <Select label="Post" value={post} onChange={e => setPost(e.target.value)} disabled={!branch} hint={branch ? 'Supervisors whose scope reaches the post' : 'Pick a branch first'} options={[{ value: '', label: 'All posts' }, ...allPosts.filter(p => p.branch_ref === branch).map(p => ({ value: p.post_id, label: p.name }))]} />
    </FilterBand>
    <Body>
      {notice}
      <Breadcrumbs items={[{ label: 'Users', href: '#/users' }, { label: 'Supervisors' }]} />
      <p className="gr-answer">{list.status !== 'ready' || lk.status !== 'ready' ? 'Loading supervisors.' : `${one(list.rows.length, 'supervisor')}${list.hasMore ? ' so far' : ''} ${list.rows.length === 1 ? 'covers' : 'cover'} ${allPosts.length - bare.length} of ${one(allPosts.length, 'post')}.${bare.length ? ` ${bare.slice(0, 3).map(p => `${p.branch_name}, ${p.name}`).join(' and ')}${bare.length > 3 ? ` and ${bare.length - 3} more` : ''} ${bare.length === 1 ? 'has' : 'have'} no supervisor, so nobody there can mark attendance for others.` : ' Every post has a supervisor.'}`}</p>
      <Card title="Supervisors" subtitle={`${list.rows.length} supervisors${list.hasMore ? ' so far' : ''}${post ? `, ${shown.length} reach the post` : ''}. Ordered by employee id. Scope comes from each person's role in Admins and roles, or from their assigned posts when they have no web role.`}
        actions={<Button variant="primary" icon="user-plus" onClick={() => document.getElementById('w1-add')?.scrollIntoView({ block: 'center' })}>Add supervisor</Button>}>
        <DataTable columns={cols} rows={shown} status={list.status} error={list.error} onRetry={list.reload} hasMore={list.hasMore} loadingMore={list.loadingMore} onMore={list.loadMore}
          rowKey={r => r.staff_ref} emptyTitle="No supervisors" emptyText="Turn the flag on for an active staff member below." />
      </Card>
      <div className="w1-split2">
        <div id="w1-add"><Card title="Add a supervisor" subtitle="Pick an active staff member. They can mark attendance for others from their next app sync.">
          <div className="w1-form">
            <Select label="Staff member" value={candidate} onChange={e => setCandidate(e.target.value)} hint="Active staff who are not supervisors yet"
              options={[{ value: '', label: cands.status === 'loading' ? 'Loading' : 'Pick a person' }, ...(cands.data ?? []).map(c => ({ value: c.staff_ref, label: `${c.display_name}, ${c.employee_code}` }))]} />
            <div className="w1-scope">
              <p className="w1-title">Scope from their role</p>
              {pick ? (pickScope!.branches.length ? <span className="w1-tags">{[...pickScope!.branches, ...pickScope!.posts].map(x => <Tag key={x}>{x}</Tag>)}</span> : <Muted>{pick.display_name} has no web role and no assignment, so no scope is set.</Muted>) : <Muted>Pick a person to see their scope.</Muted>}
              {pick && bare.length ? (() => { const gap = allPosts.filter(p => bare.includes(p) && reach(pick.staff_ref).has(p.post_id)); return gap.length ? <p className="w1-why">Adding {pick.display_name} closes the gap at {gap.slice(0, 3).map(p => p.name).join(', ')}{gap.length > 3 ? ` and ${gap.length - 3} more` : ''}.</p> : null; })() : null}
              <p className="w1-why">To change branches or posts, edit the role in Admins and roles.</p>
            </div>
            <Input label="Reason" hint="Required. It is kept in the audit record." value={addReason} onChange={e => setAddReason(e.target.value)} />
            <div className="w1-form__row">
              <Button variant="primary" icon="user-plus" disabled={!pick || !addReason.trim() || busy} onClick={() => pick && flag(pick, true, addReason.trim())}>Add supervisor</Button>
              <a href="#/admins">Open Admins and roles</a>
            </div>
          </div>
        </Card></div>
        <Card title="Remove a supervisor" subtitle={removing ? 'The confirm step.' : 'Pick Remove on a row to open the confirm step.'}>
          {removing ? <div className="w1-form">
            <Alert tone="warning" title={`Remove ${removing.display_name} as a supervisor?`}>They stop marking attendance for others at once. Marks they already made stay in the history.</Alert>
            <Input label="Reason" hint="Required. It is kept in the audit record." value={rmReason} onChange={e => setRmReason(e.target.value)} />
            <div className="w1-form__row">
              <Button variant="secondary" icon="user-minus" disabled={!rmReason.trim() || busy} onClick={() => flag(removing, false, rmReason.trim())}>Remove supervisor</Button>
              <Button variant="ghost" onClick={() => { setRemoving(null); setRmReason(''); }}>Cancel</Button>
            </div>
          </div> : <Muted>Nobody is selected.</Muted>}
        </Card>
      </div>
      <Foot items={[
        { term: 'Supervisor', definition: 'An active staff member who can mark attendance for others in the app.', formula: 'staff.is_supervisor = true' },
        { term: 'Scope branches and posts', definition: 'Where this supervisor may mark attendance. Read from the role assignment; this screen does not change it.' },
        { term: 'In scope', definition: 'Staff with a live assignment at a post inside the supervisor\'s scope, counted from the assignment list.' },
        { term: 'Supervisor since', definition: 'Date the flag was last turned on, read from the flag history in the staff list.' },
      ]} notes="Removing the flag never deletes marks already made. Supervisors outside the viewer's branches are never shown." sources="Screen ADM-04 in SCREEN-LIST.md section 10. Fields from SCOPE-SYNC-R9.md sections 1 and 2 (staff.is_supervisor) and gap G3 (scope)." />
    </Body>
  </>;
}
