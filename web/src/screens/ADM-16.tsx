import { useEffect, useMemo, useState } from 'react';
import type { BranchRow, DayCloseBody, DayCloseChecks, DayCloseListRow, DayClosePreview, DayCloseResponse, ExceptionDetail, ExceptionItem, ExceptionList, PostRow, ReopenBody, ResolveBody, SettingRow, StaffListRow, SyncConflictList } from '@backend/shared/wire';
import { CORRECTION_KIND, DAY_CLOSE_STATE, EXCEPTION_ITEM_STATE, EXCEPTION_KIND, SETTING_STATE } from '@backend/shared/state-codes';
import { api, errorMessage, isApiError, useFeed } from '@/api';
import { Alert, Badge, Body, Button, Card, ConfirmDialog, DataTable, FilterBand, Foot, Icon, Input, PageHead, Select, StateBadge, Status, StatTile, usePaged, useAsync } from '@/ui';
import { exportCsv } from './w1/kit';
import { fmtHM, localDate, localToInstant } from './w3/lib';
import { Scope, enumWord, fmtAt, fmtDay, fmtDayLong, getAll, pct, todayIn, useBranches, useMe, useRegions } from './w2/common';

const DAYS_BACK = 7;
const OPEN_ITEM: number[] = [EXCEPTION_ITEM_STATE.raised, EXCEPTION_ITEM_STATE.open, EXCEPTION_ITEM_STATE.escalated];
const shift = (d: string, n: number) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };

export default function ADM16() {
  const branches = useBranches(), regions = useRegions(), me = useMe();
  const canReopen = me.data?.permission_keys.includes('day_close.reopen') ?? false;
  const [region, setRegion] = useState(''), [branchId, setBranchId] = useState(''), [date, setDate] = useState(''), [show, setShow] = useState('');
  const bList = (branches.data ?? []).filter(b => !region || b.region_ref === region);
  const branch: BranchRow | undefined = bList.find(b => b.branch_id === branchId) ?? bList[0];
  const bid = branch?.branch_id ?? '';
  const today = todayIn(branch?.time_zone);
  const day = date || today;
  const dayOpts = Array.from({ length: DAYS_BACK }, (_, i) => shift(today, -i));

  const preview = useAsync(() => (bid ? api.get<DayClosePreview>('/v1/day-close', { branch_ref: bid, date: day }) : Promise.resolve(null)), [bid, day]);
  const checks = useAsync(() => (bid ? api.get<DayCloseChecks>('/v1/day-close/checks', { branch_ref: bid, date: day }) : Promise.resolve(null)), [bid, day]);
  const conflicts = useAsync(() => (bid ? api.get<SyncConflictList>('/v1/sync-conflicts', { branch_ref: bid, date: day }) : Promise.resolve(null)), [bid, day]);
  const closes = usePaged<DayCloseListRow>(c => api.get('/v1/day-closes', { branch_ref: bid, cursor: c }), [bid]);
  const late = usePaged<ExceptionItem>(c => api.get<ExceptionList>('/v1/exceptions', { kind: EXCEPTION_KIND.late_sync_after_close, branch_ref: bid, cursor: c }), [bid]);
  const staff = useAsync(() => getAll<StaffListRow>('/v1/staff'), []);
  const posts = useAsync(() => (bid ? getAll<PostRow>('/v1/posts', { branch_ref: bid }) : Promise.resolve([] as PostRow[])), [bid]);
  // The server's policy for open exceptions at close. An unset key means carry (lld 12 item 3).
  const policy = useAsync(async () => { const v = await api.get<{ items: SettingRow[] }>('/v1/settings', { q: 'day_close_open_exceptions' }); return v.items.find(r => r.state === SETTING_STATE.in_force)?.value === 'block' ? 'block' : 'carry'; }, []);
  // the punch behind each late item (E17): its kind, time and the day it belongs to
  const lateEv = useAsync(async () => new Map(await Promise.all(late.rows.map(async e => [e.exception_id, (await api.get<ExceptionDetail>('/v1/exceptions/' + e.exception_id)).event as { direction?: number; effective_at?: string } | null] as const))), [late.rows]);
  const reloadAll = () => { preview.reload(); checks.reload(); conflicts.reload(); closes.reload(); late.reload(); };
  useFeed({ onMessage: m => { if (m.kind.startsWith('exception') || m.kind.startsWith('day')) reloadAll(); }, onResync: reloadAll });
  useEffect(() => { setDate(''); }, [bid]);

  const who = (id: string | null) => staff.data?.find(s => s.staff_ref === id)?.display_name ?? 'Staff member';
  const postName = (id: string | null) => posts.data?.find(p => p.post_id === id)?.name ?? '';
  const p = preview.data;
  const block = policy.data === 'block';
  const open = (p?.open_exceptions ?? []).filter(e => !show || (show === 'block' ? block : !block));
  const staffDay = p ? p.counts.present + p.counts.absent + p.counts.leave : 0;
  const unpaired = checks.data?.unpaired ?? [];
  const dayState = p?.day_close?.state ?? DAY_CLOSE_STATE.open;
  const isClosed = dayState === DAY_CLOSE_STATE.closed;

  // carry reasons: one note for all, or one per row
  const [note, setNote] = useState(''); const [rowReason, setRowReason] = useState<Record<string, string>>({}); const [rowDlg, setRowDlg] = useState<ExceptionItem | null>(null);
  useEffect(() => { setNote(''); setRowReason({}); }, [bid, day]);
  const [busy, setBusy] = useState(false), [err, setErr] = useState<unknown>(null), [ok, setOk] = useState<string | null>(null);
  const close = async () => {
    if (!p) return; setBusy(true); setErr(null); setOk(null);
    try {
      // The open list can change while the page sits open (a late punch, a resolved item). Read it again now and carry what is open at this moment, not what was open when the page loaded.
      const fresh = await api.get<DayClosePreview>('/v1/day-close', { branch_ref: bid, date: day });
      const items = block ? [] : fresh.open_exceptions;
      const bare = items.filter(e => !(rowReason[e.exception_id] || note.trim()));
      if (bare.length) { preview.reload(); throw new Error(`${bare.length} open ${bare.length === 1 ? 'item' : 'items'} changed since you opened this page and ${bare.length === 1 ? 'has' : 'have'} no carry reason. Add a carry note, then close again.`); }
      const body: DayCloseBody = { date: day, branch_ref: bid, carry: items.map(e => ({ exception_ref: e.exception_id, reason_text: rowReason[e.exception_id] || note.trim() })) };
      // The close itself raises a missed-punch item for every check-in still open at the end of the day, and then needs each one carried. The preview cannot list them before they exist,
      // so the server answers 409 exceptions_not_carried with their ids. Carry those with the note and send the close again.
      const send = (b: DayCloseBody) => api.post<DayCloseResponse>('/v1/day-close', b);
      const r = await send(body).catch(async e => {
        const d = isApiError(e) && e.code === 'exceptions_not_carried' ? (e.details as { exception_refs?: string[]; open?: Array<{ exception_id: string }> }) : null, refs = d?.exception_refs ?? d?.open?.map(x => x.exception_id);   // the API answers the open items under details.open
        if (!refs?.length) throw e;
        if (!note.trim()) { preview.reload(); throw new Error(`The close raised ${refs.length} more open ${refs.length === 1 ? 'item' : 'items'} (check-ins still open at the end of the day). Write a carry note, then close again.`); }
        return send({ ...body, carry: [...body.carry, ...refs.filter(id => !body.carry.some(c => c.exception_ref === id)).map(id => ({ exception_ref: id, reason_text: note.trim() }))] });
      });
      setOk(`Closed ${fmtDayLong(day)}. Present ${r.counts.present}, absent ${r.counts.absent}, leave ${r.counts.leave}.`); reloadAll();
    } catch (e) { setErr(e); preview.reload(); } finally { setBusy(false); }   // a refused close re-reads the open items, so the next try carries every one
  };
  const closable = !!p && !isClosed && !(block && p.open_exceptions.length > 0) && (p.open_exceptions.length === 0 || p.open_exceptions.every(e => rowReason[e.exception_id] || note.trim()));

  const reopenable = (closes.rows ?? []).filter(r => r.state === DAY_CLOSE_STATE.closed);
  const [reopenId, setReopenId] = useState(''); const [reopenReason, setReopenReason] = useState(''); const [rErr, setRErr] = useState<unknown>(null), [rOk, setROk] = useState<string | null>(null);
  const target = reopenable.find(r => r.day_close_id === reopenId) ?? reopenable[0];
  const reopen = async () => {
    if (!target) return; setRErr(null); setROk(null);
    try { await api.post(`/v1/day-close/${target.day_close_id}/reopen`, { reason_text: reopenReason.trim() } satisfies ReopenBody); setROk(`Reopened ${fmtDayLong(target.date)}.`); setReopenReason(''); reloadAll(); } catch (e) { setRErr(e); }
  };
  const [lateDlg, setLateDlg] = useState<{ e: ExceptionItem; action: ResolveBody['action'] } | null>(null);
  const [adjust, setAdjust] = useState<ExceptionItem | null>(null), [adjTime, setAdjTime] = useState('');

  const checklist = p ? [
    { item: 'Exceptions resolved or carried', why: p.open_exceptions.length === 0 ? 'None open.' : block ? `${p.open_exceptions.length} open and the policy blocks the close.` : `${p.open_exceptions.length} open, carried with a reason at the close.`, done: p.open_exceptions.length === 0 || !block },
    { item: 'Every punch has a pair', why: unpaired.length ? `${unpaired.length} check-ins have no check-out.` : 'No open check-ins.', done: unpaired.length === 0 },
    { item: 'Overtime decided', why: checks.data?.overtime_waiting == null ? 'Overtime is not recorded yet, so nothing waits.' : `${checks.data.overtime_waiting} overtime records wait for approval.`, done: !checks.data?.overtime_waiting },
    { item: 'All devices synced', why: checks.data ? (checks.data.devices.total === 0 ? 'No phones punched here that day.' : checks.data.devices.not_synced_after_day ? `${checks.data.devices.not_synced_after_day} of ${checks.data.devices.total} phones have not synced since the day ended.` : `Last sync at ${fmtAt(checks.data.devices.last_sync_at)}.`) : '', done: (checks.data?.devices.not_synced_after_day ?? 0) === 0 },
  ] : [];

  return (
    <Scope id="adm16">
      <PageHead title="Day close" subtitle={branch ? `${branch.name}, ${fmtDayLong(day)}` : 'Pick a branch'} exportable onExport={exportCsv('day-close-' + day, ['Staff', 'Post', 'Kind', 'Raised'], open.map(e => [who(e.staff_ref), postName(e.post_ref), enumWord(EXCEPTION_KIND, e.kind), e.raised_at]))} />
      <FilterBand>
        <Select label="Region" value={region} onChange={e => { setRegion(e.target.value); setBranchId(''); }} options={[{ value: '', label: 'All regions' }, ...(regions.data ?? []).map(r => ({ value: r.region_id, label: r.name }))]} />
        <Select label="Branch" value={bid} onChange={e => setBranchId(e.target.value)} options={bList.length ? bList.map(b => ({ value: b.branch_id, label: b.name })) : [{ value: '', label: 'No branch' }]} />
        <Select label="Day" value={day} onChange={e => setDate(e.target.value)} options={dayOpts.map(d => ({ value: d, label: `${fmtDay(d)}${d === today ? ', today' : ''}${closes.rows.find(r => r.date === d && r.state === DAY_CLOSE_STATE.closed) ? ', closed' : ''}` }))} />
        <Select label="Show" value={show} onChange={e => setShow(e.target.value)} options={[{ value: '', label: 'All open items' }, { value: 'block', label: 'Blocks the close' }, { value: 'carry', label: 'Carried' }]} />
      </FilterBand>
      <Body answer={p ? (isClosed ? `${branch?.name} closed ${fmtDayLong(day)}. Reopen it below to change it.` : `${branch?.name} ${closable ? 'can' : 'cannot'} close ${fmtDayLong(day)} yet. ${p.open_exceptions.length} open ${p.open_exceptions.length === 1 ? 'exception' : 'exceptions'}${block ? ' block the close' : ' can be carried with a reason'}, ${unpaired.length} unpaired ${unpaired.length === 1 ? 'punch' : 'punches'}. ${late.rows.length} late ${late.rows.length === 1 ? 'punch' : 'punches'} after close ${late.rows.length === 1 ? 'needs' : 'need'} a look.`) : undefined}>
        <Card title="The day at a glance" subtitle={`Present, absent and on leave add up to the ${staffDay} staff on the day. Figures stay provisional until the close.`}>
          <Status status={preview.status} error={preview.error} onRetry={preview.reload}>
            <div className="cc-tiles">
              <StatTile label="Staff on the day" value={String(staffDay)} unit="staff" sub={`100% of ${staffDay} assigned`} />
              <StatTile label="Present" value={String(p?.counts.present ?? 0)} unit="staff" sub={pct(p?.counts.present ?? 0, staffDay) + ` of ${staffDay} staff`} />
              <StatTile label="Absent" value={String(p?.counts.absent ?? 0)} unit="staff" sub={pct(p?.counts.absent ?? 0, staffDay) + ` of ${staffDay} staff`} />
              <StatTile label="On leave" value={String(p?.counts.leave ?? 0)} unit="staff" sub={pct(p?.counts.leave ?? 0, staffDay) + ` of ${staffDay} staff`} />
              <StatTile label="Open exceptions" value={String(p?.open_exceptions.length ?? 0)} unit="items" sub={block ? 'All block the close' : 'All can be carried'} />
              <StatTile label="Unpaired punches" value={String(unpaired.length)} unit="punches" sub={pct(unpaired.length, staffDay) + ` of ${staffDay} staff`} />
            </div>
          </Status>
        </Card>

        <div className="cc-split">
          <div className="cc-left">
            <Card title="Open exceptions" subtitle={`${p?.open_exceptions.length ?? 0} items on ${fmtDayLong(day)}. Each one is resolved in the exception queue or carried with a reason. Blocking items come first.`}>
              <DataTable status={preview.status} error={preview.error} onRetry={preview.reload} rows={open} rowKey={e => e.exception_id} emptyTitle="No open exceptions" emptyText="Nothing blocks or waits to be carried for this day."
                columns={[
                  { key: 'staff', label: 'Staff and detail', min: 170, flex: 2, render: e => <span className="cc-cell"><span className="cc-num-strong">{who(e.staff_ref)}{postName(e.post_ref) ? ', ' + postName(e.post_ref) : ''}</span><span className="cc-item__why">{rowReason[e.exception_id] ? 'Carry reason: ' + rowReason[e.exception_id] : 'No carry reason yet.'}</span></span> },
                  { key: 'kind', label: 'Kind', min: 120, flex: 1, render: e => enumWord(EXCEPTION_KIND, e.kind) },
                  { key: 'raised', label: 'Raised', unit: 'time', min: 70, render: e => fmtAt(e.raised_at) },
                  { key: 'rule', label: 'Close', min: 110, render: () => block ? <Badge tone="danger" dot>Blocks close</Badge> : <Badge tone="neutral" dot>Carried</Badge> },
                  { key: 'id', label: 'Action', min: 110, render: e => block ? <span className="cc-links"><a href="#/exceptions">Resolve</a></span> : <Button variant="ghost" size="sm" icon="pencil" disabled={isClosed} onClick={() => setRowDlg(e)}>Reason</Button> },
                ]} />
            </Card>

            <Card title="Unpaired punches" subtitle={`${unpaired.length} check-ins on ${fmtDayLong(day)} have no check-out. Each is a missed-punch exception above; the fix is a correction with a reason, made in the exception queue while the day is open.`}>
              <DataTable status={checks.status} error={checks.error} onRetry={checks.reload} rows={unpaired} rowKey={u => u.interval_id} emptyTitle="Every punch has a pair"
                columns={[
                  { key: 'staff', label: 'Staff', min: 130, flex: 2, render: u => <span className="cc-num-strong">{u.staff_name}</span> },
                  { key: 'post', label: 'Post', min: 70, render: u => u.post_name },
                  { key: 'have', label: 'Punch on record', min: 120, flex: 1, render: u => 'Check-in ' + fmtAt(u.in_at) },
                  { key: 'miss', label: 'Missing', min: 90, render: () => 'Check-out' },
                  { key: 'act', label: 'Action', min: 170, render: () => <span className="cc-links"><a href="#/exceptions">Add check-out in queue</a></span> },
                ]} />
            </Card>

            <Card title="Pending overtime" subtitle="Overtime records on this day that wait for approval. The close computes overtime only after it is decided.">
              <DataTable rows={[]} emptyTitle="Overtime is not recorded yet" emptyText="When overtime is recorded, records waiting for approval appear here." columns={[{ key: 'staff', label: 'Staff' }]} />
            </Card>
          </div>

          <div className="cc-side">
            <Card title="Close the day" subtitle={`Closing freezes every work interval for ${branch?.name ?? 'the branch'} on ${fmtDayLong(day)} and computes present, absent, leave and overtime.`}>
              <div className="dc-form">
                <div className="dc-state"><span className="cc-item__title">Day state</span><StateBadge code={dayState} /></div>
                <ul className="cc-list">
                  {checklist.map(c => (
                    <li key={c.item}>
                      <span className="cc-list__icon" data-done={c.done ? 'true' : 'false'}><Icon name={c.done ? 'circle-check' : 'circle'} size={18} /></span>
                      <span><p className="cc-item__title">{c.item}</p><p className="cc-item__why">{c.why}</p></span>
                      <Badge tone={c.done ? 'success' : 'neutral'}>{c.done ? 'Done' : 'To do'}</Badge>
                    </li>
                  ))}
                </ul>
                <Input label="Carry note for the close" placeholder="Why the open items can wait" hint="Saved on the close record with your name. A per-row reason overrides it." multiline rows={2} value={note} onChange={e => setNote(e.target.value)} disabled={block || isClosed} />
                {err ? <Alert tone="danger">{errorMessage(err)}</Alert> : null}
                {ok ? <Alert tone="success">{ok}</Alert> : null}
                <Button variant="primary" block icon="lock" disabled={!closable || busy} onClick={close}>Close {fmtDay(day)}</Button>
                <p className="cc-item__why">Close is refused while any item blocks it, and for anyone outside the closing role.</p>
              </div>
            </Card>

            <Card title="Reopen a closed day" subtitle={target ? `${fmtDayLong(target.date)} was closed ${fmtAt(target.closed_at)}. A reopen makes exceptions and overtime for that day editable again.` : 'No closed day to reopen yet.'}>
              <div className="dc-form">
                <Select label="Day to reopen" value={target?.day_close_id ?? ''} onChange={e => setReopenId(e.target.value)} options={reopenable.length ? reopenable.map(r => ({ value: r.day_close_id, label: `${fmtDay(r.date)}, closed` })) : [{ value: '', label: 'No closed day' }]} />
                <Input label="Reason (required)" placeholder="What must change on that day" hint="Saved on the reopen with your name and the time." multiline rows={2} value={reopenReason} onChange={e => setReopenReason(e.target.value)} />
                {rErr ? <Alert tone="danger">{errorMessage(rErr)}</Alert> : null}
                {rOk ? <Alert tone="success">{rOk}</Alert> : null}
                <Button variant="secondary" block icon="undo-2" disabled={!target || !reopenReason.trim() || !canReopen} onClick={reopen}>Reopen day</Button>
                <p className="cc-item__why">{canReopen ? 'The next close supersedes this one. Both stay in the history.' : 'Your role does not hold the day_close.reopen permission. Ask the owner to add it on Admins and roles.'}</p>
              </div>
            </Card>
          </div>
        </div>

        <Card title="Late punches after close" subtitle="Punches that reached the server after their day closed. They never rewrite the day; each becomes an adjustment you decide. Every decision asks for a reason.">
          <DataTable status={late.status} error={late.error} onRetry={late.reload} hasMore={late.hasMore} loadingMore={late.loadingMore} onMore={late.loadMore} rows={late.rows} rowKey={e => e.exception_id}
            emptyTitle="No late punches" emptyText="A punch that arrives after its day closed appears here."
            columns={[
              { key: 'day', label: 'Closed day', unit: 'date', min: 90, render: e => { const at = lateEv.data?.get(e.exception_id)?.effective_at; return at ? fmtDay(localDate(new Date(at), branch?.time_zone)) : 'Not shown'; } },
              { key: 'staff', label: 'Staff', min: 120, flex: 1, render: e => <span className="cc-cell"><span className="cc-num-strong">{who(e.staff_ref)}</span><span className="cc-item__why">{postName(e.post_ref)}</span></span> },
              { key: 'punch', label: 'Punch', min: 130, flex: 2, render: e => { const ev = lateEv.data?.get(e.exception_id); return ev?.effective_at ? `${ev.direction === 2 ? 'Check-out' : 'Check-in'} ${fmtHM(ev.effective_at, branch?.time_zone)}` : enumWord(EXCEPTION_KIND, e.kind); } },
              { key: 'raised', label: 'Arrived', unit: 'date, time', min: 100, render: e => fmtAt(e.raised_at) },
              { key: 'decision', label: 'Adjustment and payroll', min: 190, render: e => <span className="cc-cell"><span><StateBadge code={e.state} /></span><span className="cc-item__why">{p?.period_exported ? 'Payroll exported' : 'Payroll not exported'}</span></span> },
              { key: 'id', label: 'Action', min: 270, render: e => OPEN_ITEM.includes(e.state) ? <span className="dc-acts"><Button variant="secondary" size="sm" icon="check" onClick={() => setLateDlg({ e, action: 'dismiss' })}>Accept</Button><Button variant="ghost" size="sm" onClick={() => { setAdjust(e); setAdjTime(''); }}>Adjust</Button><Button variant="ghost" size="sm" onClick={() => setLateDlg({ e, action: 'apply_correction' })}>Reject</Button></span> : <span className="cc-item__why">Decided</span> },
            ]} />
          {(conflicts.data?.conflicts.length ?? 0) > 0 ? (
            <div className="cc-after">
              <p className="cc-sublabel">Sync conflicts on {fmtDay(day)}</p>
              <DataTable rows={conflicts.data!.conflicts} rowKey={c => c.exception_id}
                columns={[
                  { key: 's', label: 'Staff', min: 130, render: c => who(c.staff_ref) },
                  { key: 'r', label: 'Raised', min: 100, render: c => fmtAt(c.raised_at) },
                  { key: 'st', label: 'State', min: 100, render: c => <StateBadge code={c.state} /> },
                  { key: 'a', label: 'Action', min: 170, render: () => <span className="cc-links"><a href="#/exceptions">Compare, keep one</a></span> },
                ]} />
            </div>
          ) : null}
        </Card>

        <Card title={`Recent closes for ${branch?.name ?? 'the branch'}`} subtitle="Newest first. A reopened day keeps its old close as superseded.">
          <DataTable status={closes.status} error={closes.error} onRetry={closes.reload} hasMore={closes.hasMore} loadingMore={closes.loadingMore} onMore={closes.loadMore} rows={closes.rows} rowKey={r => r.day_close_id}
            emptyTitle="No closes yet" emptyText="The first close of a day for this branch appears here."
            columns={[
              { key: 'day', label: 'Day', unit: 'date', min: 80, render: r => fmtDay(r.date) },
              { key: 'state', label: 'State', min: 110, render: r => <StateBadge code={r.state} /> },
              { key: 'by', label: 'Closed by', min: 120, render: r => (r.closed_by ? who(r.closed_by) : 'Not closed') },
              { key: 'at', label: 'Closed at', unit: 'date, time', min: 130, render: r => (r.closed_at ? fmtAt(r.closed_at) : 'Not closed') },
              { key: 'carried', label: 'Carried', unit: 'items', min: 80, align: 'right', render: r => r.open_exception_count ?? 0 },
              { key: 'note', label: 'Note', min: 260, flex: 2, render: r => r.reopen_note || 'None' },
            ]} />
        </Card>

        <Foot
          items={[
            { term: 'Day close', definition: 'Freezing one day for one branch. After it, new facts never rewrite the day; they become adjustments.' },
            { term: 'Blocks close', definition: 'An open exception that must be resolved before the close. The setting day_close_open_exceptions picks carry or block for all of them.' },
            { term: 'Carried', definition: 'An open exception moved past the close with a reason. The reason is saved on the close record.' },
            { term: 'Unpaired punch', definition: 'A check-in with no check-out. It raises a missed-punch exception.', formula: 'open work interval at end of the day' },
            { term: 'Late punch after close', definition: 'A punch that reached the server after its day closed. Accept or reject it, with a reason.' },
            { term: 'Reopen', definition: 'Opening a closed day again with a named actor and reason. The next close supersedes the old one.' },
          ]}
          notes="Present, absent and on leave do not overlap and add up to staff on the day. Unpaired punches are a subset of open exceptions. Pending overtime and the Adjust choice for a late punch have no route yet."
          sources="Screen ADM-16 (S48, with S61 folded in) in SCREEN-LIST.md. Routes E20, E21, E22, E48, E87, E76, E16, E18." />
      </Body>
      <ConfirmDialog open={!!rowDlg} title="Reason to carry this exception" body="Saved with the close record." confirmLabel="Save reason" onCancel={() => setRowDlg(null)}
        onConfirm={r => { setRowReason({ ...rowReason, [rowDlg!.exception_id]: r }); setRowDlg(null); }} />
      <ConfirmDialog open={!!lateDlg} title={lateDlg?.action === 'dismiss' ? 'Accept this late punch' : 'Reject this late punch'} confirmLabel={lateDlg?.action === 'dismiss' ? 'Accept' : 'Reject'} danger={lateDlg?.action === 'apply_correction'} onCancel={() => setLateDlg(null)}
        // E18 has no approve or decline for a late punch (kind 5). Accept keeps the punch as recorded (dismiss the item); Reject voids it (apply_correction, correction kind 5).
        onConfirm={async r => {
          try { await api.post(`/v1/exceptions/${lateDlg!.e.exception_id}/resolve`, { action: lateDlg!.action, reason_text: r, ...(lateDlg!.action === 'apply_correction' ? { correction: { kind: CORRECTION_KIND.void } } : {}) } satisfies ResolveBody); }
          catch (e) { throw isApiError(e) && e.code === 'closed_day_reopen_required' ? new Error('The day is closed. Reopen it first (Reopen a closed day), then reject the punch.') : e; }
          setLateDlg(null); reloadAll();
        }} />
      <ConfirmDialog open={!!adjust} title="Adjust this late punch" body={<><p className="cc-item__why">Changes the time the punch is recorded at. The original stays in the history. A closed day must be reopened first.</p><Input label="Corrected punch time" inputMode="numeric" placeholder="hh:mm, 24 hour" value={adjTime} onChange={e => setAdjTime(e.target.value)} hint="On the day the punch belongs to, in the branch's time zone." /></>} confirmLabel="Save adjustment" onCancel={() => setAdjust(null)}
        onConfirm={async r => {
          const ev = lateEv.data?.get(adjust!.exception_id), tz = branch?.time_zone;
          const at = localToInstant(localDate(new Date(ev?.effective_at ?? adjust!.raised_at), tz), adjTime, tz);
          if (!at) throw new Error('Enter the corrected time as hh:mm, 24 hour.');
          try { await api.post(`/v1/exceptions/${adjust!.exception_id}/resolve`, { action: 'apply_correction', reason_text: r, correction: { kind: CORRECTION_KIND.change_time, proposed_value: { effective_at: at } } } satisfies ResolveBody); }
          catch (e) { throw isApiError(e) && e.code === 'closed_day_reopen_required' ? new Error('The day is closed. Reopen it first (Reopen a closed day), then adjust the punch.') : e; }
          setAdjust(null); reloadAll();
        }} />
    </Scope>
  );
}
