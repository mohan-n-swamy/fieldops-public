import { lazy, Suspense, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { AttendanceExportBody, DayCloseListRow, PostRow, ReportKindRow, ReportRunBody, ReportRunListRow, ReportRunView, ReportScheduleBody, ReportScheduleRow, ReportSentBody, StaffListRow } from '@backend/shared/wire';
import { DAY_CLOSE_STATE, REPORT_KIND, REPORT_RUN_STATE, REPORT_SCHEDULE_STATE, REPORT_SCOPE } from '@backend/shared/state-codes';
import { api, errorMessage, isApiError, useFeed } from '@/api';
import { Alert, Badge, Body, Button, Card, Checkbox, ConfirmDialog, DataTable, Drawer, FilterBand, Foot, Input, PageHead, Select, StateBadge, StatTile, Status, Tabs, usePaged, useAsync } from '@/ui';
import { exportCsv } from './w1/kit';
import { Scope, dayRange, enumWord, fmtAt, fmtAtLong, fmtDay, fmtDayLong, getAll, num, pct, todayIn, useBranches, useRegions } from './w2/common';

const RepGrid = lazy(() => import('./w2/RepGrid')), RepOvertime = lazy(() => import('./w2/RepOvertime')), RepShift = lazy(() => import('./w2/RepShift')), RepAbsence = lazy(() => import('./w2/RepAbsence'));
const VIEWS = { attendance: RepGrid, overtime: RepOvertime, shift: RepShift, absence: RepAbsence } as const;

/** Kinds with an on-screen view in this app. */
const VIEW_OF: Record<number, keyof typeof VIEWS> = { [REPORT_KIND.attendance_grid]: 'attendance', [REPORT_KIND.daily_absent]: 'absence', [REPORT_KIND.missing_on_duty]: 'absence', [REPORT_KIND.mo_overdue]: 'absence', [REPORT_KIND.ot]: 'overtime', [REPORT_KIND.shift]: 'shift' };
const REFUSAL: Record<string, string> = { needs_slice_3: 'This report is not available yet.', use_payroll_export: 'Use the payroll export below.' };
const runError = (e: unknown) => (isApiError(e) && e.code in REFUSAL ? REFUSAL[e.code]! : errorMessage(e));
const WEEKDAYS = ['Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays', 'Sundays'];
const rhythmText = (s: ReportScheduleRow) => (s.rhythm === 1 ? 'Daily' : s.rhythm === 2 ? WEEKDAYS[(s.weekday ?? 1) - 1] : 'Monthly, 1st') + ' ' + s.at_time;
const GROUPS = [{ id: 'all', label: 'All reports' }, { id: 'att', label: 'Attendance' }, { id: 'ot', label: 'Overtime and shifts' }, { id: 'ops', label: 'Coverage' }, { id: 'pay', label: 'Payroll' }];
const PAYROLL = REPORT_KIND.attendance_export;
const DAY_MS = 86400000;
const shiftDay = (d: string, n: number) => new Date(new Date(d + 'T00:00:00Z').getTime() + n * DAY_MS).toISOString().slice(0, 10);

function Centre() {
  const branches = useBranches(), regions = useRegions();
  const [region, setRegion] = useState(''), [branchId, setBranchId] = useState(''), [postId, setPostId] = useState(''), [tab, setTab] = useState('all');
  const bList = (branches.data ?? []).filter(b => !region || b.region_ref === region);
  const branch = bList.find(b => b.branch_id === branchId);
  const today = todayIn(branch?.time_zone ?? bList[0]?.time_zone);
  const posts = useAsync(() => (branchId ? getAll<PostRow>('/v1/posts', { branch_ref: branchId }) : Promise.resolve([] as PostRow[])), [branchId]);
  const kinds = useAsync(async () => (await api.get<{ items: ReportKindRow[] }>('/v1/report-kinds')).items, []);
  const schedules = useAsync(() => getAll<ReportScheduleRow>('/v1/report-schedules', { all: true }), []);
  const runs = usePaged<ReportRunListRow>(c => api.get('/v1/report-runs', { branch_ref: branchId, cursor: c }), [branchId]);
  const payRuns = usePaged<ReportRunListRow>(c => api.get('/v1/report-runs', { report_kind: PAYROLL, branch_ref: branchId, cursor: c }), [branchId]);
  const staff = useAsync(() => getAll<StaffListRow>('/v1/staff'), []);
  const reload = () => { runs.reload(); payRuns.reload(); kinds.reload(); schedules.reload(); };
  useFeed({ onMessage: m => { if (m.kind.startsWith('report')) reload(); }, onResync: reload });
  // The server calls kind 8 "Attendance", which reads like the weekly grid. In this screen it is the daily attendance report.
  const kindList = (kinds.data ?? []).map(k => (k.report_kind === REPORT_KIND.attendance_detail ? { ...k, name: 'Daily attendance' } : k));
  const kName = (k: number) => kindList.find(x => x.report_kind === k)?.name ?? enumWord(REPORT_KIND, k);

  // run form
  const [rep, setRep] = useState(String(PAYROLL)), [from, setFrom] = useState(today.slice(0, 8) + '01'), [to, setTo] = useState(shiftDay(today, -1)), [carry, setCarry] = useState(false), [carryWhy, setCarryWhy] = useState('');
  const [busy, setBusy] = useState(false), [err, setErr] = useState<unknown>(null), [ok, setOk] = useState<{ text: string; url: string | null } | null>(null);
  const repKind = Number(rep), isPay = repKind === PAYROLL;
  const kindRow = kindList.find(k => k.report_kind === repKind);
  const formBranch = branchId || bList[0]?.branch_id || '';
  const closes = useAsync(() => (formBranch ? getAll<DayCloseListRow>('/v1/day-closes', { branch_ref: formBranch, from, to }) : Promise.resolve([] as DayCloseListRow[])), [formBranch, from, to]);
  const days = from <= to ? dayRange(from, to) : [];
  const closedDays = new Set((closes.data ?? []).filter(c => c.state === DAY_CLOSE_STATE.closed).map(c => c.date));
  const openDays = days.filter(d => !closedDays.has(d));
  const who = (id: string | null) => staff.data?.find(s => s.staff_ref === id)?.display_name ?? 'Staff member';
  const bName = (r: { scope_kind: number; scope_ref: string | null }) => (r.scope_kind === REPORT_SCOPE.branch ? branches.data?.find(b => b.branch_id === r.scope_ref)?.name ?? 'Branch' : r.scope_kind === REPORT_SCOPE.post ? 'Post' : 'All branches');
  const scope = (): Pick<ReportRunBody, 'scope_kind' | 'scope_ref'> => (postId ? { scope_kind: 3, scope_ref: postId } : branchId ? { scope_kind: 2, scope_ref: branchId } : { scope_kind: 1, scope_ref: null });
  const preset = (p: string) => { if (p === 'today') { setFrom(today); setTo(today); } else if (p === 'yesterday') { setFrom(shiftDay(today, -1)); setTo(shiftDay(today, -1)); } else if (p === '7') { setFrom(shiftDay(today, -7)); setTo(shiftDay(today, -1)); } else if (p === 'month') { setFrom(today.slice(0, 8) + '01'); setTo(today); } else if (p === 'last') { const l = shiftDay(today.slice(0, 8) + '01', -1); setFrom(l.slice(0, 8) + '01'); setTo(l); } };
  const runExport = async (extra?: Partial<AttendanceExportBody>, b = formBranch, f = from, t = to) => api.post<ReportRunView>('/v1/exports/attendance', { branch_ref: b, from: f, to: t, ...extra } satisfies AttendanceExportBody);
  const runKind = (kind: number, rerun: boolean, f = from, t = to, sc = scope()) => api.post<ReportRunView>('/v1/report-runs', { report_kind: kind, ...sc, period_from: f, period_to: t, ...(rerun ? { rerun: true } : {}) } satisfies ReportRunBody);
  const fileOf = (r: ReportRunView) => (r.file_url ? location.origin + r.file_url : null);
  const run = async () => {
    setBusy(true); setErr(null); setOk(null);
    try {
      const r = isPay ? await runExport(carry ? { carry_open: { reason_text: carryWhy.trim() } } : undefined) : await runKind(repKind, false);
      setOk({ text: `${kName(repKind)}: ${r.row_count ?? 0} lines for ${fmtDay(from)} to ${fmtDay(to)}.`, url: fileOf(r) }); reload();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  const download = async (id: string) => { const r = await api.get<ReportRunView>('/v1/report-runs/' + id); if (r.file_url) window.open(location.origin + r.file_url, '_blank'); else setErr(new Error('This run has no file to serve.')); };
  const [rerun, setRerun] = useState<ReportRunListRow | null>(null), [sent, setSent] = useState<ReportRunListRow | null>(null);

  // schedules
  const [sch, setSch] = useState<(Partial<ReportScheduleBody> & { id?: string }) | null>(null), [sErr, setSErr] = useState<unknown>(null);
  const saveSch = async () => {
    if (!sch) return; setSErr(null);
    const body: ReportScheduleBody = { report_kind: sch.report_kind!, scope_kind: sch.scope_kind ?? 1, scope_ref: sch.scope_ref ?? null, rhythm: sch.rhythm ?? 1, weekday: sch.rhythm === 2 ? sch.weekday ?? 1 : null, at_time: sch.at_time ?? '08:00' };
    try { if (sch.id) await api.put(`/v1/report-schedules/${sch.id}`, body); else await api.post('/v1/report-schedules', body); setSch(null); schedules.reload(); } catch (e) { setSErr(e); }
  };
  const setSchState = async (s: ReportScheduleRow, state: number) => { try { await api.put(`/v1/report-schedules/${s.report_schedule_id}/state`, { state }); schedules.reload(); } catch (e) { setErr(e); } };
  const schedKinds = kindList.filter(k => k.available && k.report_kind !== PAYROLL);

  const last = payRuns.rows.find(r => r.state !== REPORT_RUN_STATE.superseded);
  const canRun = isPay ? !!formBranch && days.length > 0 : !!kindRow?.available && days.length > 0;
  const GROUP_OF = (g: string) => (g === 'all' ? kindList : kindList.filter(k => k.group === g));
  const shown = GROUP_OF(tab);
  const failed = runs.rows.filter(r => r.state === REPORT_RUN_STATE.failed).length;
  const lastDays = last ? dayRange(last.period_from, last.period_to).length : 0;
  const actions = (r: ReportRunListRow) => {
    const again = kindList.find(k => k.report_kind === r.report_kind)?.available ?? r.report_kind === PAYROLL;
    const canAgain = again && (r.report_kind !== PAYROLL || r.scope_kind === REPORT_SCOPE.branch);
    if (r.state === REPORT_RUN_STATE.superseded) return <Button variant="ghost" size="sm" icon="eye" onClick={() => download(r.run_id)}>View</Button>;
    if (r.state === REPORT_RUN_STATE.failed) return canAgain ? <Button variant="secondary" size="sm" icon="repeat" onClick={() => setRerun(r)}>Re-run</Button> : <span className="cc-item__why">Failed</span>;
    if (r.state === REPORT_RUN_STATE.generating || r.state === REPORT_RUN_STATE.requested) return <span className="cc-item__why">Running</span>;
    return <span className="rc-acts"><Button variant="secondary" size="sm" icon="download" onClick={() => download(r.run_id)}>Download</Button>{canAgain ? <Button variant="ghost" size="sm" icon="repeat" onClick={() => setRerun(r)}>Re-run</Button> : null}{r.state === REPORT_RUN_STATE.ready ? <Button variant="ghost" size="sm" icon="send" onClick={() => setSent(r)}>Mark sent</Button> : null}</span>;
  };
  const fmtLines = (r: ReportRunListRow) => (r.row_count == null ? 'None' : num(r.row_count));

  return (
    <Scope id="rep01">
      <PageHead title="Report centre" subtitle="Run, download and track reports" exportable onExport={exportCsv('report-runs', ['Report', 'Scope', 'Period', 'Rows', 'Run at'], runs.rows.map(r => [kName(r.report_kind), bName(r), `${r.period_from} to ${r.period_to}`, r.row_count, r.requested_at]))} />
      <FilterBand>
        <Select label="Region" value={region} onChange={e => { setRegion(e.target.value); setBranchId(''); setPostId(''); }} options={[{ value: '', label: 'All regions' }, ...(regions.data ?? []).map(r => ({ value: r.region_id, label: r.name }))]} />
        <Select label="Branch" value={branchId} onChange={e => { setBranchId(e.target.value); setPostId(''); }} options={[{ value: '', label: 'All branches' }, ...bList.map(b => ({ value: b.branch_id, label: b.name }))]} />
        <Select label="Post" value={postId} onChange={e => setPostId(e.target.value)} disabled={!branchId} hint={branchId ? undefined : 'Pick a branch first'} options={[{ value: '', label: 'All posts' }, ...(posts.data ?? []).map(p => ({ value: p.post_id, label: p.name }))]} />
        <Select label="Client" disabled hint="No client on a report yet" options={['All clients']} />
      </FilterBand>
      <Body answer={payRuns.status === 'ready' ? `${last ? `The last payroll export covers ${fmtDay(last.period_from)} to ${fmtDay(last.period_to)}: ${fmtLines(last)} lines.` : 'No payroll export has run yet.'} ${openDays.length && isPay ? `${fmtDay(from)} to ${fmtDay(to)} cannot export yet because ${openDays.length} of ${days.length} days are still open.` : ''} ${failed ? `${failed} ${failed === 1 ? 'report failed' : 'reports failed'} and need a re-run.` : ''}` : undefined}>
        <div className="cc-split">
          <div className="cc-left">
            <Card title="Report types" subtitle={`All ${kindList.length} kinds. Kinds with an on-screen view open it. Open days in a period are marked provisional in every report.`}>
              <div className="cc-tabs"><Tabs tabs={GROUPS.map(g => ({ ...g, count: GROUP_OF(g.id).length }))} active={tab} onSelect={setTab} /></div>
              <DataTable status={kinds.status} error={kinds.error} onRetry={kinds.reload} rows={shown} rowKey={c => String(c.report_kind)}
                columns={[
                  { key: 'name', label: 'Report', min: 150, flex: 1, render: c => VIEW_OF[c.report_kind] ? <a className="cc-num-strong" href={`#/reports?kind=${VIEW_OF[c.report_kind]}`}>{c.name}</a> : <span className="cc-num-strong">{c.name}</span> },
                  { key: 'what', label: 'What it shows', min: 200, flex: 2, render: c => c.what },
                  { key: 'fmt', label: 'Formats', min: 90, render: c => (c.available ? c.formats.map((f: string) => f.toUpperCase()).join(', ') : <span className="cc-item__why">{c.refusal === 'needs_slice_3' ? 'Not available yet' : 'Not available'}</span>) },
                  { key: 'last', label: 'Last run', unit: 'date, time', min: 100, render: c => (c.last_run_at ? fmtAt(c.last_run_at) : 'Never run') },
                ]} />
            </Card>
          </div>
          <div className="cc-side">
            <Card title="Run a report" subtitle="Scope comes from the filters above. Supervisors see their own branches only.">
              <div className="rc-form">
                <Select label="Report" value={rep} onChange={e => { setRep(e.target.value); setErr(null); setOk(null); }} options={kindList.map(k => ({ value: String(k.report_kind), label: k.name }))} />
                <Select label="Period" defaultValue="month" onChange={e => preset(e.target.value)} options={[{ value: 'month', label: 'This month so far' }, { value: 'today', label: 'Today' }, { value: 'yesterday', label: 'Yesterday' }, { value: '7', label: 'Last 7 days' }, { value: 'last', label: 'Last month' }]} />
                <div className="rc-pair"><Input label="From" type="date" value={from} onChange={e => setFrom(e.target.value)} /><Input label="To" type="date" value={to} onChange={e => setTo(e.target.value)} /></div>
                <Select label="Format" options={['CSV']} hint="Files are CSV. PDF is not available yet." />
                {days.length ? <Alert tone={openDays.length ? 'warning' : 'info'} title={`${openDays.length} of ${days.length} days are open`}>{openDays.length ? `${openDays.slice(0, 4).map(fmtDay).join(', ')}${openDays.length > 4 ? ' and more' : ''} are not closed, so their figures are provisional${isPay ? ' and a payroll export is refused' : ''}.` : 'Every day is closed.'}</Alert> : null}
                {openDays.length && isPay ? <><Checkbox label="Carry the open days with a reason" checked={carry} onChange={e => setCarry(e.target.checked)} />{carry ? <Input label="Reason" value={carryWhy} onChange={e => setCarryWhy(e.target.value)} /> : null}</> : null}
                {kindRow?.available ? <p className="cc-item__why">The file holds: {kindRow.what}.</p> : null}
                {repKind === REPORT_KIND.movement_summary ? <Alert tone="warning" title="This report reads location data">Running it is recorded in the audit log: who ran it, when and for which period. The log holds no coordinates.</Alert> : null}
                {kindRow && !kindRow.available && kindRow.refusal ? <Alert tone="info" title="Not available yet">{REFUSAL[kindRow.refusal] ?? kindRow.refusal}</Alert> : null}
                {err ? <Alert tone="danger">{runError(err)}</Alert> : null}
                {ok ? <Alert tone="success">{ok.text}{ok.url ? <> <a href={ok.url} target="_blank" rel="noopener noreferrer">Download</a></> : null}</Alert> : null}
                <Button variant="primary" block icon="play" disabled={!canRun || busy || (isPay && carry && !carryWhy.trim())} onClick={run}>Run report</Button>
                {VIEW_OF[repKind] ? <p className="cc-item__why">This report is also read on screen. <a href={`#/reports?kind=${VIEW_OF[repKind]}`}>Open it</a>.</p> : null}
              </div>
            </Card>
            <Card title="Scheduled reports" subtitle={`${(schedules.data ?? []).length} ${(schedules.data ?? []).length === 1 ? 'schedule' : 'schedules'}. Each run follows the rules of the report it repeats.`}>
              <DataTable status={schedules.status} error={schedules.error} onRetry={schedules.reload} rows={schedules.data ?? []} rowKey={x => x.report_schedule_id} emptyTitle="No schedules" emptyText="Schedule a report to have it run by itself."
                columns={[
                  { key: 'report', label: 'Report', min: 120, flex: 1, render: x => <span className="cc-cell2"><span className="cc-num-strong">{kName(x.report_kind)}</span><span className="cc-cell2__sub">{rhythmText(x)}{x.scope_name ? ', ' + x.scope_name : ''}</span></span> },
                  { key: 'state', label: 'State', min: 80, render: x => <StateBadge code={x.state} /> },
                  { key: 'act', label: 'Action', min: 130, render: x => (
                    <span className="rc-acts">
                      <Button variant="ghost" size="sm" onClick={() => { setSch({ id: x.report_schedule_id, report_kind: x.report_kind, scope_kind: x.scope_kind as 1 | 2 | 3, scope_ref: x.scope_ref, rhythm: x.rhythm as 1 | 2 | 3, weekday: x.weekday, at_time: x.at_time }); setSErr(null); }}>Edit</Button>
                      {x.state === REPORT_SCHEDULE_STATE.active ? <Button variant="ghost" size="sm" onClick={() => setSchState(x, REPORT_SCHEDULE_STATE.paused)}>Pause</Button> : x.state === REPORT_SCHEDULE_STATE.paused ? <Button variant="ghost" size="sm" onClick={() => setSchState(x, REPORT_SCHEDULE_STATE.active)}>Resume</Button> : null}
                    </span>) },
                ]} />
              <Button variant="secondary" block icon="plus" onClick={() => { setSch({ report_kind: schedKinds[0]?.report_kind, ...scope(), rhythm: 1, at_time: '08:00' }); setSErr(null); }}>Schedule a report</Button>
            </Card>
          </div>
        </div>

        <Card title="Payroll export" subtitle="P/A/L/OT and payable hours for a closed period. fieldops does not calculate pay. Only the payroll role can run it.">
          <div className="rc-pay">
            <Status status={payRuns.status} error={payRuns.error} onRetry={payRuns.reload}>
              <div className="cc-tiles">
                <StatTile label="Period" value={last ? fmtDay(last.period_from) : '–'} unit={last ? 'to ' + fmtDay(last.period_to) : undefined} sub={last ? `${bName(last)}` : 'No export yet'} />
                <StatTile label="Days in period" value={last ? String(lastDays) : '–'} unit="days" sub={last ? 'Every day of the last export' : 'No export yet'} />
                <StatTile label="Lines" value={last ? fmtLines(last) : '–'} unit="lines" sub="One per staff member" />
                <StatTile label="Overtime held back" value="–" unit="records" sub="Overtime is not recorded yet" />
              </div>
            </Status>
            {openDays.length ? <Alert tone="warning" title={`${fmtDay(from)} to ${fmtDay(to)} cannot be exported yet`}>{openDays.length} of {days.length} days are open. Close them in Day close; export is refused for a period with any open day unless they are carried with a reason.</Alert> : null}
            <DataTable status={payRuns.status} error={payRuns.error} onRetry={payRuns.reload} hasMore={payRuns.hasMore} loadingMore={payRuns.loadingMore} onMore={payRuns.loadMore} rows={payRuns.rows} rowKey={r => r.run_id} emptyTitle="No payroll export yet" emptyText="Close the days of a period, then run the payroll export."
              columns={[
                { key: 'period', label: 'Period', min: 110, flex: 1, render: r => <span className="cc-num-strong">{fmtDay(r.period_from)} to {fmtDay(r.period_to)}</span> },
                { key: 'lines', label: 'Lines', unit: 'lines', min: 90, align: 'right', render: fmtLines },
                { key: 'days', label: 'Days closed', unit: 'days', min: 110, render: r => { const n = dayRange(r.period_from, r.period_to).length; return `${n} of ${n}`; } },   // an export is refused unless every day of the period is closed
                { key: 'by', label: 'Run by', min: 120, flex: 1, render: r => who(r.requested_by) },
                { key: 'at', label: 'Run at', unit: 'date, time', min: 120, render: r => fmtAt(r.requested_at) },
                { key: 'state', label: 'Status', min: 120, render: r => <StateBadge code={r.state} /> },
                { key: 'act', label: 'Action', min: 300, render: actions },
              ]} />
          </div>
        </Card>

        <Card title="Run history" subtitle="Newest first. A file is never changed; a re-run makes a new row.">
          <DataTable status={runs.status} error={runs.error} onRetry={runs.reload} hasMore={runs.hasMore} loadingMore={runs.loadingMore} onMore={runs.loadMore} rows={runs.rows} rowKey={r => r.run_id} emptyTitle="No runs yet" emptyText="A report run appears here."
            columns={[
              { key: 'report', label: 'Report', min: 140, flex: 1, render: r => <span className="cc-num-strong">{kName(r.report_kind)}</span> },
              { key: 'scope', label: 'Scope', min: 110, render: bName },
              { key: 'period', label: 'Period', min: 100, render: r => `${fmtDay(r.period_from)} to ${fmtDay(r.period_to)}` },
              { key: 'by', label: 'Requested by', min: 100, render: r => (r.trigger_kind === 2 ? 'Schedule' : who(r.requested_by)) },
              { key: 'rows', label: 'Rows', unit: 'lines', min: 80, align: 'right', render: fmtLines },
              { key: 'state', label: 'Status', min: 110, render: r => <StateBadge code={r.state} /> },
              { key: 'act', label: 'Action', min: 300, render: actions },
            ]} />
        </Card>

        <Foot
          items={[
            { term: 'Report run', definition: 'One request for one report, scope and period. A file is never changed; a re-run makes a new row and the old one is superseded.' },
            { term: 'Run states', definition: 'Requested, generating, ready, sent, failed, superseded or file purged.' },
            { term: 'Payroll export', definition: 'P/A/L/OT and payable hours for a period whose days are all closed. Open days can be carried with a reason.' },
            { term: 'Provisional', definition: 'A figure for a day that is not closed. It can still change.' },
            { term: 'Kinds', definition: 'Attendance, overtime, absence and shift have on-screen views. Every kind that is built also writes a CSV.' },
          ]}
          notes="Files are CSV. PDF, overtime, movement-order overdue and visit reports are not available yet. A supervisor sees runs at branch scope only. Mark sent records who sent the file, when and where."
          sources="Screen REP-01 (S50, with S49 folded in) in SCREEN-LIST.md section 10. Routes E23, E29, E76, E77. REPORT_KIND in state-codes.ts." />
      </Body>
      <ConfirmDialog open={!!rerun} title="Re-run this report" body="Makes a new run and supersedes this one. The old file stays." confirmLabel="Re-run"
        onCancel={() => setRerun(null)} onConfirm={async r => {
          if (rerun!.report_kind === PAYROLL) await runExport({ supersede: { reason_text: r } }, rerun!.scope_ref ?? formBranch, rerun!.period_from, rerun!.period_to);
          else await runKind(rerun!.report_kind, true, rerun!.period_from, rerun!.period_to, { scope_kind: rerun!.scope_kind as 1 | 2 | 3, scope_ref: rerun!.scope_ref });
          setRerun(null); reload();
        }} />
      <ConfirmDialog open={!!sent} title="Mark this run as sent" body="Records who sent the file, when, and where it went." confirmLabel="Mark sent" reasonLabel="Sent to" reasonHint="Required. For example the person or mailbox it went to."
        onCancel={() => setSent(null)} onConfirm={async r => { await api.post(`/v1/report-runs/${sent!.run_id}/sent`, { destination_note: r } satisfies ReportSentBody); setSent(null); reload(); }} />
      <Drawer open={!!sch} title={sch?.id ? 'Edit a schedule' : 'Schedule a report'} subtitle="Saving an edit makes a new row; the old one ends." onClose={() => setSch(null)}
        footer={<><Button variant="ghost" onClick={() => setSch(null)}>Cancel</Button><Button variant="primary" disabled={!sch?.report_kind} onClick={saveSch}>Save schedule</Button></>}>
        {sch ? <>
          <Select label="Report" value={String(sch.report_kind ?? '')} onChange={e => setSch({ ...sch, report_kind: +e.target.value })} options={schedKinds.map(k => ({ value: String(k.report_kind), label: k.name }))} />
          <p className="cc-item__why">Scope: {sch.scope_kind === 3 ? 'one post' : sch.scope_kind === 2 ? branches.data?.find(b => b.branch_id === sch.scope_ref)?.name ?? 'one branch' : 'all branches'}. It comes from the filters above.</p>
          <Select label="Repeats" value={String(sch.rhythm ?? 1)} onChange={e => setSch({ ...sch, rhythm: +e.target.value as 1 | 2 | 3 })} options={[{ value: '1', label: 'Daily, the day before' }, { value: '2', label: 'Weekly, the seven days before' }, { value: '3', label: 'Monthly, the month before' }]} />
          {sch.rhythm === 2 ? <Select label="On" value={String(sch.weekday ?? 1)} onChange={e => setSch({ ...sch, weekday: +e.target.value })} options={WEEKDAYS.map((w, i) => ({ value: String(i + 1), label: w }))} /> : null}
          <Input label="At" type="time" value={sch.at_time ?? '08:00'} onChange={e => setSch({ ...sch, at_time: e.target.value })} hint="Local time of the scope." />
          {sErr ? <Alert tone="danger">{errorMessage(sErr)}</Alert> : null}
        </> : null}
      </Drawer>
    </Scope>
  );
}

export default function REP01() {
  const [sp] = useSearchParams();
  const kind = sp.get('kind') as keyof typeof VIEWS | null;
  const View = kind && kind in VIEWS ? VIEWS[kind] : null;
  const fallback = useMemo(() => <p className="cc-note" role="status">Loading</p>, []);
  return <Suspense fallback={fallback}>{View ? <View /> : <Centre />}</Suspense>;
}
