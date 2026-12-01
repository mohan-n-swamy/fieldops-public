import { useMemo, useState } from 'react';
import type { PermissionKeyList, AdminCreateBody, AdminRoleBody, AdminRow, AdminScope, ApiRole, BranchRow, RegionRow, RoleBody, RoleRow, StaffListRow } from '@backend/shared/wire';
import { ADMIN_STATE, CREDENTIAL_STATE, ROLE_STATE } from '@backend/shared/state-codes';
import { api, ApiError, errorMessage, useFeed } from '@/api';
import { Alert, Body, Button, Card, Checkbox, ConfirmDialog, DataTable, DefinitionsPanel, Drawer, FilterBand, Foot, IconButton, Input, PageHead, Select, StateBadge, Status, Badge, Icon, stateLabel, usePaged, useAsync } from '@/ui';
import { Scope, fmtAt, getAll, useBranches, useMe, useRegions, LinkNotice } from './w2/common';
import { exportCsv } from './w1/kit';
import { PERM_GROUPS, permCell, permLabel } from './w2/perms';

const WEB_ROLES: ApiRole[] = ['owner', 'ops_head', 'supervisor'];
const roleOf = (r: RoleRow) => r.name.charAt(0).toUpperCase() + r.name.slice(1).replace(/_/g, ' ');
const TYPE: Record<string, string> = { '1': 'Works at one post', '2': 'Moves between places' };
// What the server really does (backend trail.ts): only role_type 1 gets a fence check and a leave alert. The roles.geo_exit_alert column is not read by anything, so the table does not show it.
const TYPE_WHY: Record<string, string> = { '1': 'Works at one post: the phone checks the fence and you are alerted when the person leaves.', '2': 'Moves between places: no fence, no leave alerts.' };
const OT: Record<string, string> = { '1': 'Shift', '2': 'Interval' };

function ScopePicker({ branches, regions, value, onChange, disabled }: { branches: BranchRow[]; regions: RegionRow[]; value: { b: string[]; r: string }; onChange: (v: { b: string[]; r: string }) => void; disabled?: boolean }) {
  return (
    <div className="cc-form">
      <p className="cc-sublabel">Scope, {value.b.length} of {branches.length} branches</p>
      <div className="cc-checks">
        {branches.map(b => <Checkbox key={b.branch_id} label={b.name} disabled={disabled} checked={value.b.includes(b.branch_id)}
          onChange={e => onChange({ ...value, b: e.target.checked ? [...value.b, b.branch_id] : value.b.filter(x => x !== b.branch_id) })} />)}
      </div>
      <Select label="Or a whole region" disabled={disabled} value={value.r} onChange={e => onChange({ ...value, r: e.target.value })}
        options={[{ value: '', label: 'No region' }, ...regions.map(r => ({ value: r.region_id, label: r.name }))]} />
    </div>
  );
}
const toScope = (v: { b: string[]; r: string }): AdminScope => ({ all: false, branch_refs: v.b, region_refs: v.r ? [v.r] : [], post_refs: [] });

export default function ADM11() {
  const me = useMe();
  const isOwner = me.data?.role_key === 'owner';
  const branches = useBranches(), regions = useRegions();
  const [q, setQ] = useState(''), [roleKey, setRoleKey] = useState(''), [scopeF, setScopeF] = useState(''), [stateF, setStateF] = useState('');
  const admins = usePaged<AdminRow>(c => api.get('/v1/admins', { all: true, q, state: stateF, cursor: c }), [q, stateF]);
  const roles = useAsync(() => getAll<RoleRow>('/v1/roles', { all: true }), []);
  const staff = useAsync(() => getAll<StaffListRow>('/v1/staff'), []);
  useFeed({ onMessage: () => {}, onResync: () => { admins.reload(); roles.reload(); } });
  const reloadAll = () => { admins.reload(); roles.reload(); };

  const bName = (id: string) => branches.data?.find(b => b.branch_id === id)?.name ?? 'Branch';
  const rName = (id: string) => regions.data?.find(r => r.region_id === id)?.name ?? 'Region';
  const scopeText = (s: AdminRow['scope']) => s.all ? 'All branches' : [...s.region_refs.map(rName), ...s.branch_refs.map(bName)].join(', ') || null;
  const scopeCell = (a: AdminRow) => { const t = scopeText(a.scope); return t ?? <Badge tone="danger" dot>Not set</Badge>; };

  const shown = useMemo(() => admins.rows.filter(a => (!roleKey || a.role_key === roleKey)
    && (!scopeF || (scopeF === 'all' ? a.scope.all : scopeF === 'none' ? !scopeText(a.scope) : a.scope.branch_refs.includes(scopeF)))), [admins.rows, roleKey, scopeF, branches.data, regions.data]);
  const current = admins.rows.filter(a => a.state === ADMIN_STATE.active || a.state === ADMIN_STATE.invited);
  const byRole = (k: string) => current.filter(a => a.role_key === k).length;
  const noScope = current.find(a => a.role_key === 'supervisor' && !scopeText(a.scope));
  const owners = byRole('owner');

  // add admin
  const webRoles = (roles.data ?? []).filter(r => WEB_ROLES.includes(r.role_key as ApiRole) && r.state === ROLE_STATE.active && (isOwner || r.role_key === 'supervisor'));
  const adminStaff = new Set(admins.rows.map(a => a.staff_ref));
  const people = (staff.data ?? []).filter(s => !adminStaff.has(s.staff_ref));
  const [person, setPerson] = useState(''), [addRole, setAddRole] = useState(''), [login, setLogin] = useState('');
  const [scope, setScope] = useState<{ b: string[]; r: string }>({ b: [], r: '' });
  const [busy, setBusy] = useState(false), [err, setErr] = useState<unknown>(null), [token, setToken] = useState<{ title: string; t: string } | null>(null);
  const addRoleRow = webRoles.find(r => r.role_id === (addRole || webRoles[0]?.role_id));
  const isSup = addRoleRow?.role_key === 'supervisor';   // a supervisor's scope lives on the admin row, which needs a sign-in name; the person may still use the phone alone
  const [warn, setWarn] = useState<string | null>(null);
  const grant = async (confirmed = false) => {
    const p = people.find(s => s.staff_ref === (person || people[0]?.staff_ref)); if (!p || !addRoleRow) return;
    // A person holds one role at a time, so a web role ends the field role they punch with. Say so before it happens (the server's wording for E32).
    const held = (roles.data ?? []).find(r => r.role_key === p.role_key && r.role_type != null && r.state === ROLE_STATE.active);
    if (held && !confirmed) { setWarn(`${held.name} is this person's field role. A person holds one role at a time: giving ${roleOf(addRoleRow)} ends it, and they can no longer check in.`); return; }
    setWarn(null); setBusy(true); setErr(null);
    try {
      const body: AdminCreateBody = { staff_ref: p.staff_ref, login_email: login.trim(), display_name: p.display_name, role_ref: addRoleRow.role_id, scope: addRoleRow.role_key === 'supervisor' ? toScope(scope) : { all: true }, ...(confirmed ? { confirm_replaces_field_role: true } : {}) };   // the server asks first (409 would_replace_field_role); this dialog already did
      const r = await api.post<{ link_token?: string | null }>('/v1/admins', body);
      if (r.link_token) setToken({ title: `Admin created for ${p.display_name}`, t: r.link_token });
      setLogin(''); setScope({ b: [], r: '' }); setPerson(''); reloadAll(); staff.reload();
    } catch (e) {
      // The server asks first when the person holds a field role (409 would_replace_field_role): show the same warning, then resend with the confirm.
      if (e instanceof ApiError && e.code === 'would_replace_field_role') setWarn(`${String(e.details.current_role_name ?? 'A field role')} is this person's field role. A person holds one role at a time: giving ${roleOf(addRoleRow)} ends it, and they can no longer check in.`);
      else setErr(e);
    } finally { setBusy(false); }
  };

  // row actions
  const [edit, setEdit] = useState<AdminRow | null>(null), [end, setEnd] = useState<AdminRow | null>(null), [reset, setReset] = useState<AdminRow | null>(null), [unlock, setUnlock] = useState<AdminRow | null>(null);
  const [eRole, setERole] = useState(''), [eScope, setEScope] = useState<{ b: string[]; r: string }>({ b: [], r: '' }), [eReason, setEReason] = useState(''), [eErr, setEErr] = useState<unknown>(null);
  const openEdit = (a: AdminRow) => { setEdit(a); setERole(a.role_ref); setEScope({ b: a.scope.branch_refs, r: a.scope.region_refs[0] ?? '' }); setEReason(''); setEErr(null); };
  const saveEdit = async () => {
    if (!edit) return; setEErr(null);
    const sup = roles.data?.find(r => r.role_id === eRole)?.role_key === 'supervisor';
    const sc: AdminScope = sup ? toScope(eScope) : { all: true };
    try {
      if (eRole !== edit.role_ref) await api.put(`/v1/admins/${edit.admin_id}/role`, { role_ref: eRole, scope: sc, reason_text: eReason.trim() } satisfies AdminRoleBody);
      else await api.put(`/v1/admins/${edit.admin_id}/scope`, { scope: sc, reason_text: eReason.trim() });
      setEdit(null); reloadAll();
    } catch (e) { setEErr(e); }
  };

  // role card
  const [roleDlg, setRoleDlg] = useState<Partial<RoleBody> & { edit?: boolean } | null>(null), [rReason, setRReason] = useState(''), [rErr, setRErr] = useState<unknown>(null);
  const keyList = useAsync(() => api.get<PermissionKeyList>('/v1/permission-keys'), []);
  const allKeys = useMemo(() => [...(keyList.data?.keys ?? [])].sort(), [keyList.data]);
  const saveRole = async () => {
    if (!roleDlg) return; setRErr(null);
    try {
      await api.post('/v1/roles', { role_key: roleDlg.role_key ?? '', name: roleDlg.name ?? '', role_type: roleDlg.role_type ?? null, permission_keys: roleDlg.permission_keys ?? [], face_required: true /* D-FACE: every field role, no exemption (false is 422 face_required_fixed) */, reason_text: rReason.trim() } satisfies RoleBody);
      setRoleDlg(null); setRReason(''); roles.reload();
    } catch (e) { setRErr(e); }
  };

  const ORDER = ['owner', 'ops_head', 'supervisor'];
  const roleRows = [...(roles.data ?? [])].sort((a, b) => (ORDER.indexOf(a.role_key) + 1 || 9) - (ORDER.indexOf(b.role_key) + 1 || 9) || a.name.localeCompare(b.name));
  const field = roleRows.filter(r => r.role_type != null), web = roleRows.filter(r => r.role_type == null);
  const matrixRoles: Array<[string, string]> = [['owner', 'Owner'], ['ops_head', 'Ops head'], ['supervisor', 'Supervisor']];
  const fw = field.find(r => r.role_key === 'field_worker') ?? field[0];
  const cols: Array<[string, string]> = [...matrixRoles, ['__field', 'Field worker']];
  const heldBy = (k: string) => (k === '__field' ? fw : roleRows.find(r => r.role_key === k && r.state === ROLE_STATE.active))?.permission_keys;
  const roleKeyOf = (k: string) => (k === '__field' ? fw?.role_key ?? 'field_worker' : k);
  const permRows = PERM_GROUPS.map(g => ({ what: g.what, cells: cols.map(([k]) => permCell(roleKeyOf(k), heldBy(k), g.keys)) }));
  const cell = (v: string) => v === 'All' ? <span className="cc-num-strong">All</span> : v === 'No' ? <span className="cc-cell2__sub">No</span> : <span>{v}</span>;

  return (
    <Scope id="adm11">
      <PageHead title="Admins and roles" subtitle="Who can do what, and where" exportable onExport={exportCsv('admins', ['Person', 'Sign-in name', 'Role', 'Scope', 'Status'], shown.map(a => [a.display_name, a.login_email, roleOf({ name: a.role_name } as RoleRow), scopeText(a.scope) ?? 'Not set', stateLabel(a.state)]))} />
      <FilterBand>
        <Input style={{ flex: '1 1 240px', maxWidth: '320px' }} label="Search" icon="search" placeholder="Name or sign-in" value={q} onChange={e => setQ(e.target.value)} />
        <Select label="Role" value={roleKey} onChange={e => setRoleKey(e.target.value)} options={[{ value: '', label: 'All roles' }, ...WEB_ROLES.map(k => ({ value: k, label: k.charAt(0).toUpperCase() + k.slice(1).replace('_', ' ') }))]} />
        <Select label="Scope" value={scopeF} onChange={e => setScopeF(e.target.value)} options={[{ value: '', label: 'All scopes' }, { value: 'all', label: 'All branches' }, ...(branches.data ?? []).map(b => ({ value: b.branch_id, label: b.name })), { value: 'none', label: 'Not set' }]} />
        <Select label="Status" value={stateF} onChange={e => setStateF(e.target.value)} options={[{ value: '', label: 'All statuses' }, ...Object.entries(ADMIN_STATE).map(([k, v]) => ({ value: String(v), label: k.charAt(0).toUpperCase() + k.slice(1) }))]} />
      </FilterBand>
      <Body answer={admins.status === 'ready' ? `${current.length} ${current.length === 1 ? 'person holds' : 'people hold'} a current web role: ${byRole('owner')} ${byRole('owner') === 1 ? 'owner' : 'owners'}, ${byRole('ops_head')} ops heads and ${byRole('supervisor')} supervisors.${noScope ? ` ${noScope.display_name} is a supervisor with no scope set, so they see no branch. Set their scope first.` : ''}` : undefined}>
        {token ? <LinkNotice title={token.title} token={token.t} onClose={() => setToken(null)} /> : null}
        <div className="cc-toolbar">
          <p className="cc-toolbar__count">Showing {shown.length} of {admins.rows.length}{admins.hasMore ? '+' : ''} role holders. {current.filter(a => a.state === ADMIN_STATE.active).length} active, {admins.rows.filter(a => a.state === ADMIN_STATE.invited).length} invited, {admins.rows.filter(a => a.state === ADMIN_STATE.removed).length} removed.</p>
          <div className="cc-toolbar__acts"><Button variant="primary" icon="user-plus" onClick={() => document.getElementById('adm11-add')?.scrollIntoView({ behavior: 'smooth' })}>Add admin</Button></div>
        </div>

        <Card title="Admins" subtitle={`People holding the owner, ops head or supervisor role. Owners are ${owners} of ${current.length} current holders (${current.length ? ((owners / current.length) * 100).toFixed(1) : '0.0'}%). Field roles are listed under Roles below.`}>
          <DataTable status={admins.status} error={admins.error} onRetry={admins.reload} hasMore={admins.hasMore} loadingMore={admins.loadingMore} onMore={admins.loadMore} rows={shown} rowKey={a => a.admin_id}
            emptyTitle="No role holders match" emptyText="Change the filters, or add an admin below."
            columns={[
              { key: 'name', label: 'Person', min: 130, flex: 2, render: a => <span className="cc-cell2"><span className="cc-num-strong">{a.display_name}</span><span className="cc-cell2__sub">{a.staff_ref.slice(0, 8)}</span></span> },
              { key: 'login', label: 'Sign-in name', min: 190, render: a => a.login_email },
              { key: 'role', label: 'Role', min: 90, render: a => <span className="cc-num-strong">{a.role_name.charAt(0).toUpperCase() + a.role_name.slice(1).replace(/_/g, ' ')}</span> },
              { key: 'scope', label: 'Scope', min: 150, flex: 2, render: scopeCell },
              { key: 'status', label: 'Status', min: 90, render: a => <StateBadge code={a.state} /> },
              { key: 'from', label: 'Dates', min: 110, render: a => a.role_valid_from ? 'From ' + fmtAt(a.role_valid_from).slice(0, -6) : 'None' },
              { key: 'last', label: 'Last sign-in', min: 100, render: a => a.last_login_at ? fmtAt(a.last_login_at) : 'Not yet' },
              { key: 'act', label: 'Actions', min: 110, align: 'right', render: a => (
                <span className="cc-rowacts">
                  <IconButton icon="pen-line" size="sm" label={'Change role or scope of ' + a.display_name} onClick={() => openEdit(a)} />
                  {a.state !== ADMIN_STATE.removed ? <IconButton icon="user-minus" size="sm" label={'End role of ' + a.display_name} onClick={() => setEnd(a)} /> : null}
                </span>) },
            ]} />
          <div className="cc-after">
            <Alert tone="info" title="The last owner cannot be removed">
              {owners} {owners === 1 ? 'person holds' : 'people hold'} the owner role now. Ending one is allowed. Ending the role of the only remaining owner is refused.
            </Alert>
          </div>
        </Card>

        <span id="adm11-add" />
        <Card boxed title="Add admin" subtitle="Grants a web role to a person who already has a staff record. Each grant logs who made it and why.">
          {(webRoles.length === 0 && roles.status === 'ready') ? <Alert tone="warning" title="No role can be granted by you">An ops head grants the supervisor role only.</Alert> : (
            <>
              <div className="cc-addgrid">
                <div className="cc-form">
                  <Select label="Person" value={person || people[0]?.staff_ref || ''} onChange={e => { setPerson(e.target.value); setWarn(null); }} hint="People who already have a staff record. Enrol a worker from the phone first (Users, Add staff shows how)."
                    options={people.length ? people.map(s => ({ value: s.staff_ref, label: `${s.display_name}, ${s.employee_code}` })) : [{ value: '', label: 'No staff without a web role' }]} />
                  <Select label="Role" value={addRoleRow?.role_id ?? ''} onChange={e => { setAddRole(e.target.value); setWarn(null); }} hint="No client role exists." options={webRoles.map(r => ({ value: r.role_id, label: roleOf(r) }))} />
                  <Input label="Sign-in name" type="email" placeholder="name@example.com" value={login} onChange={e => setLogin(e.target.value)} hint={isSup ? 'Required. The row holds the branches a supervisor sees. The person can use the phone alone and never sign in on the web.' : 'Required. The email the person signs in with.'} />
                </div>
                {addRoleRow?.role_key === 'supervisor' ? <ScopePicker branches={branches.data ?? []} regions={regions.data ?? []} value={scope} onChange={setScope} />
                  : <div className="cc-form"><p className="cc-sublabel">Scope</p><p className="cc-item__why">Owners and ops heads see all branches.</p></div>}
              </div>
              {warn ? <div className="cc-after" ref={el => el?.scrollIntoView({ block: 'nearest' })}><Alert tone="warning" title="This replaces a field role" action={<Button size="sm" variant="secondary" disabled={busy} onClick={() => grant(true)}>Replace and grant</Button>}>{warn}</Alert></div> : null}
              {err ? <div className="cc-after"><Alert tone="danger">{errorMessage(err)}</Alert></div> : null}
              <div className="cc-form__btns cc-after">
                <Button variant="primary" icon="shield-check" disabled={busy || !people.length || !addRoleRow || !login.trim() || (isSup && scope.b.length === 0 && !scope.r)} onClick={() => grant()}>Grant role</Button>
                <Button variant="ghost" onClick={() => { setLogin(''); setScope({ b: [], r: '' }); setErr(null); setWarn(null); }}>Cancel</Button>
              </div>
            </>
          )}
        </Card>

        <Card title="Role permissions summary" subtitle="What each role may do, read from the permission keys the server holds. The field worker column stands for the first field role. Own scope means the branches or regions set on the person's role.">
          <DataTable status={roles.status} error={roles.error} onRetry={roles.reload} rows={permRows} rowKey={r => r.what}
            columns={[{ key: 'what', label: 'Permission', min: 200, flex: 3, render: r => <span className="cc-num-strong">{r.what}</span> },
              ...cols.map(([k, l], i) => ({ key: k, label: l, min: 90, render: (r: typeof permRows[number]) => cell(r.cells[i]!) }))]} />
        </Card>

        <Card title="Roles" subtitle={`Web roles and field roles. A change publishes a new version; the old version stays for history. Field roles hold ${field.reduce((n, r) => n + r.holders, 0).toLocaleString('en-US')} staff; web roles hold ${web.reduce((n, r) => n + r.holders, 0)}.`}
          actions={isOwner ? <Button variant="secondary" size="sm" icon="plus" onClick={() => { setRoleDlg({ role_type: 1, permission_keys: [] }); setRReason(''); setRErr(null); }}>New field role</Button> : undefined}>
          <DataTable status={roles.status} error={roles.error} onRetry={roles.reload} rows={roleRows} rowKey={r => r.role_id} emptyTitle="No roles"
            columns={[
              { key: 'name', label: 'Role', min: 120, flex: 2, render: r => <span className="cc-num-strong">{roleOf(r)}</span> },
              { key: 'type', label: 'Type', min: 100, render: r => r.role_type ? TYPE[r.role_type] : 'Web' },
              { key: 'holders', label: 'Holders', unit: 'staff', min: 90, align: 'right', render: r => r.holders.toLocaleString('en-US') },
              { key: 'ver', label: 'Version', min: 70, align: 'right', render: r => r.version },
              { key: 'state', label: 'State', min: 80, render: r => <StateBadge code={r.state} /> },
              { key: 'face', label: 'Face check', min: 100, render: r => r.role_type ? 'Always on' : 'Not used' },
              { key: 'geo', label: 'Fence and leave alert', min: 150, render: r => r.role_type === 1 ? 'On, phone checks the fence' : r.role_type === 2 ? 'Off, no fence' : 'Not used' },
              { key: 'ot', label: 'OT model', min: 80, render: r => r.ot_model ? OT[r.ot_model] : 'Not used' },
              { key: 'act', label: 'Actions', min: 76, align: 'right', render: r => (
                <span className="cc-rowacts">
                  {r.state === ROLE_STATE.draft ? <IconButton icon="send" size="sm" label={'Publish ' + roleOf(r)} disabled title="No publish route yet" /> : null}
                  {isOwner && r.state === ROLE_STATE.active ? <IconButton icon="pen-line" size="sm" label={'Edit ' + roleOf(r)} onClick={() => { setRoleDlg({ ...r, edit: true }); setRReason(''); setRErr(null); }} /> : null}
                </span>) },
            ]} />
        </Card>

        <Foot
          items={[
            { term: 'Role', definition: 'A named job type with a permission set. Owner, ops head and supervisor work on web; field roles work in the field app. No client role exists.' },
            { term: 'Status', definition: 'Invited: the person has not set a password yet. Active: the person holds the role now. Suspended: signed out and blocked. Removed: past, kept for history.' },
            { term: 'Scope', definition: 'The branches or regions a person may see and act on. Not set means they see no branch. All branches is the default for owners and ops heads.' },
            { term: 'Current holders', definition: 'People whose admin state is invited or active.', formula: 'invited + active' },
            { term: 'Role state', definition: 'Draft: being defined. Active: in force. Closed to new: kept for current holders only. Superseded: replaced by a newer version. Archived: no holders.' },
            { term: 'Type', definition: 'Works at one post: the phone checks the post fence and you are alerted when the person leaves it. Moves between places: no fence is checked and there are no leave alerts. A role made as the second type never alerts.' },
            { term: 'Fence and leave alert', definition: 'Follows the type. It is on only for a role that works at one post.' },
            { term: 'OT model', definition: 'Shift: overtime flags against the shift. Interval: overtime from worked intervals, for mobile roles.' },
            { term: 'Permission summary', definition: 'Read from the permission keys on each role. All: every call of the task. Some: part of them. Own scope: the supervisor limit.' },
          ]}
          notes="Removing the last owner is refused. An ops head may grant the supervisor role only. A new person's set-password link is shown once, at the grant."
          sources="Screen ADM-11 in SCREEN-LIST.md section 10 (S44 card). Routes E53 to E58, E73, E74, E81. lld.md section 8.3." />
      </Body>

      <Drawer open={!!edit} title={edit ? 'Change role or scope' : ''} subtitle={edit?.display_name} onClose={() => setEdit(null)}
        footer={<><Button variant="ghost" onClick={() => setEdit(null)}>Cancel</Button><Button variant="primary" disabled={!eReason.trim()} onClick={saveEdit}>Save</Button></>}>
        {edit ? <>
          <Select label="Role" value={eRole} onChange={e => setERole(e.target.value)} options={(roles.data ?? []).filter(r => WEB_ROLES.includes(r.role_key as ApiRole) && r.state === ROLE_STATE.active).map(r => ({ value: r.role_id, label: roleOf(r) }))} />
          {roles.data?.find(r => r.role_id === eRole)?.role_key === 'supervisor' ? <ScopePicker branches={branches.data ?? []} regions={regions.data ?? []} value={eScope} onChange={setEScope} /> : <p className="cc-item__why">Owners and ops heads see all branches.</p>}
          <Input label="Reason" multiline rows={2} value={eReason} onChange={e => setEReason(e.target.value)} hint="Required. Kept in the audit record." />
          {eErr ? <Alert tone="danger">{errorMessage(eErr)}</Alert> : null}
          <p className="cc-sublabel">Web sign-in</p>
          <div className="cc-form__btns">
            <Button variant="secondary" size="sm" icon="key-round" onClick={() => setReset(edit)}>Reset web sign-in</Button>
            {edit.lock_until || edit.credential_state === CREDENTIAL_STATE.locked ? <Button variant="secondary" size="sm" icon="lock-open" onClick={() => setUnlock(edit)}>Unlock</Button> : null}
          </div>
        </> : null}
      </Drawer>
      <ConfirmDialog open={!!end} danger title={`End the role of ${end?.display_name ?? ''}`} body="The role ends now and stays in the history. Ending the only owner is refused." confirmLabel="End role"
        onCancel={() => setEnd(null)} onConfirm={async r => { await api.post(`/v1/admins/${end!.admin_id}/end`, { reason_text: r }); setEnd(null); reloadAll(); }} />
      <ConfirmDialog open={!!reset} title={`Reset web sign-in for ${reset?.display_name ?? ''}`} body="Issues a new one-time set-password link and ends the current password." confirmLabel="Reset"
        onCancel={() => setReset(null)} onConfirm={async r => { const x = await api.post<{ link_token?: string | null }>(`/v1/admins/${reset!.admin_id}/web-sign-in/reset`, { reason_text: r }); if (x.link_token) setToken({ title: `New link for ${reset!.display_name}`, t: x.link_token }); setReset(null); setEdit(null); reloadAll(); }} />
      <ConfirmDialog open={!!unlock} title={`Unlock web sign-in for ${unlock?.display_name ?? ''}`} confirmLabel="Unlock"
        onCancel={() => setUnlock(null)} onConfirm={async r => { await api.post(`/v1/admins/${unlock!.admin_id}/web-sign-in/unlock`, { reason_text: r }); setUnlock(null); setEdit(null); reloadAll(); }} />
      <Drawer open={!!roleDlg} title={roleDlg?.edit ? `New version of ${roleDlg?.name ?? ''}` : 'New field role'} subtitle="Publishes a new active version. The old version stays in the history." onClose={() => setRoleDlg(null)}
        footer={<><Button variant="ghost" onClick={() => setRoleDlg(null)}>Cancel</Button><Button variant="primary" disabled={!rReason.trim() || !roleDlg?.role_key || !roleDlg?.name} onClick={saveRole}>Publish</Button></>}>
        {roleDlg ? <>
          <Input label="Key" value={roleDlg.role_key ?? ''} disabled={roleDlg.edit} onChange={e => setRoleDlg({ ...roleDlg, role_key: e.target.value })} hint="Lower case, no spaces." />
          <Input label="Name" value={roleDlg.name ?? ''} onChange={e => setRoleDlg({ ...roleDlg, name: e.target.value })} />
          <Select label="Type" value={String(roleDlg.role_type ?? 1)} onChange={e => setRoleDlg({ ...roleDlg, role_type: +e.target.value as 1 | 2 })} options={[{ value: '1', label: 'Works at one post' }, { value: '2', label: 'Moves between places' }]} />
          <ul className="cc-item__why" aria-label="What the two types do">
            {(['1', '2'] as const).map(k => <li key={k} style={String(roleDlg.role_type ?? 1) === k ? { color: 'var(--text-heading)', fontWeight: 'var(--font-weight-semibold)' } : undefined}>{TYPE_WHY[k]}</li>)}
          </ul>
          {roleDlg.edit ? <p className="cc-item__why">Changing the type publishes a new version of this role. If the server refuses the change, its answer is shown below.</p> : null}
          <Checkbox label="Face check required" checked disabled hint="Always on for a field role. It cannot be switched off." onChange={() => {}} />
          <p className="cc-sublabel">Permissions</p>
          <div className="cc-checks">{allKeys.map(k => <Checkbox key={k} label={permLabel(k)} checked={roleDlg.permission_keys?.includes(k) ?? false}
            onChange={e => setRoleDlg({ ...roleDlg, permission_keys: e.target.checked ? [...(roleDlg.permission_keys ?? []), k] : (roleDlg.permission_keys ?? []).filter(x => x !== k) })} />)}</div>
          <Input label="Reason" multiline rows={2} value={rReason} onChange={e => setRReason(e.target.value)} hint="Required." />
          {rErr ? <Alert tone="danger">{errorMessage(rErr)}</Alert> : null}
        </> : null}
      </Drawer>
    </Scope>
  );
}
