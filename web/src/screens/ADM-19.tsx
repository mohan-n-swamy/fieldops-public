import { useMemo, useState } from 'react';
import type { ActRequestBody, ActRequestResult, DataRequestDetail, DataRequestRow, LegalHoldRow, LiftHoldBody, LogRequestBody, NoticeLang, NoticeRow, NoticeSetBody, NoticeSetPublished, NoticeSetStatus, NoticeTextIn, Page, PlaceHoldBody, PrivacyOverview, RetentionRow, RetentionRunBody, RetentionRunResult, RetentionRunRow, RoleRow, SettingPutBody, SettingRow, StaffDetail, StaffListRow } from '@backend/shared/wire';
import { CONSENT_NOTICE_STATE, CONSENT_PURPOSE, DATA_REQUEST_KIND, DATA_REQUEST_STATE, ROLE_STATE, SETTING_STATE } from '@backend/shared/state-codes';
import { api, errorMessage, useFeed } from '@/api';
import { Alert, Badge, Body, Button, Card, Checkbox, ConfirmDialog, DataTable, Drawer, FilterBand, Foot, IconButton, Input, PageHead, Select, StatTile, StateBadge, Status, Tabs, useAsync } from '@/ui';
import { exportCsv } from './w1/kit';
import { LANG_NAME, NoticeBadge, Scope, SettingBadge, enumWord, langName, settingError, fmtAt, fmtAtLong, getAll, pct, useMe } from './w2/common';

const NS = CONSENT_NOTICE_STATE;
const CAT_FROM: Record<number, string> = { 1: 'After exit or withdrawal', 2: 'After the punch', 3: 'After the shift', 4: 'After exit', 5: 'After the pay period' };
const CAT_NAME: Record<number, string> = { 1: 'Face template', 2: 'Selfies and punch photos', 3: 'Location trail', 4: 'KYC identifiers', 5: 'Attendance record' };
const KIND_WORD: Record<number, string> = { [DATA_REQUEST_KIND.withdraw]: 'Withdraw consent', [DATA_REQUEST_KIND.erase]: 'Erase data', [DATA_REQUEST_KIND.copy]: 'Copy of data' };
const KIND_ICON: Record<number, 'user-minus' | 'trash-2' | 'download'> = { 1: 'user-minus', 2: 'trash-2', 3: 'download' };
const sum = (xs: RetentionRunRow['actions'], f: 'purged_count' | 'held_count') => xs.reduce((t, x) => t + x[f], 0);
const catList = (cs: number[]) => (cs.length === 5 ? 'All categories' : cs.map(c => CAT_NAME[c]).join(', '));
const ANY_SITE = 'allow_any_site', TRAIL_KEY = 'retention_location_trail_days';
const LANGS = Object.keys(LANG_NAME) as NoticeLang[];
const blankText = (): NoticeTextIn => ({ body_text: '', data_items: [], retention_statement: '', withdrawal_method: '', grievance_contact: '' });
const filled = (t: NoticeTextIn) => !!(t.body_text.trim() && t.data_items.length && t.retention_statement.trim() && t.withdrawal_method.trim() && t.grievance_contact.trim());
interface SetForm { purpose: number; texts: Record<NoticeLang, NoticeTextIn>; review: Record<NoticeLang, boolean>; lang: NoticeLang; counsel: boolean; reason: string; addToLive: boolean }

export default function ADM19() {
  const isOwner = useMe().data?.role_key === 'owner';
  const notices = useAsync(() => getAll<NoticeRow>('/v1/consent/notices/all'), []);
  const sets = useAsync(() => api.get<NoticeSetStatus>('/v1/consent/notice-sets'), []);
  const settings = useAsync(() => getAll<SettingRow>('/v1/settings'), []);
  const roles = useAsync(() => getAll<RoleRow>('/v1/roles'), []);
  const staff = useAsync(() => getAll<StaffListRow>('/v1/staff'), []);
  const overview = useAsync(() => api.get<PrivacyOverview>('/v1/privacy/overview'), []);
  const retention = useAsync(async () => (await api.get<{ items: RetentionRow[] }>('/v1/privacy/retention')).items, []);
  const runs = useAsync(async () => (await api.get<{ items: RetentionRunRow[] }>('/v1/privacy/retention/runs', { limit: 5 })).items, []);
  const holds = useAsync(async () => (await api.get<Page<LegalHoldRow>>('/v1/privacy/holds', { state: 'active' })).items, []);
  const [q, setQ0] = useState('');
  const requests = useAsync(() => getAll<DataRequestRow>('/v1/privacy/requests', { tab: 'all', q }), [q]);
  const reload = () => { notices.reload(); sets.reload(); settings.reload(); overview.reload(); retention.reload(); runs.reload(); holds.reload(); requests.reload(); detail.reload(); };
  useFeed({ onMessage: m => { if (m.kind === 'privacy.changed') reload(); }, onResync: reload });

  const [purposeF, setPurposeF] = useState(''), [langF, setLangF] = useState(''), [nTab, setNTab] = useState('live');
  const all = notices.data ?? [];
  const shown = all.filter(n => (nTab === 'all' || (nTab === 'live' ? n.state === NS.approved_live : nTab === 'draft' ? n.state === NS.draft : n.state === NS.superseded || n.state === NS.retired)) && (!purposeF || String(n.purpose) === purposeF) && (!langF || n.language === langF)
    && (!q || enumWord(CONSENT_PURPOSE, n.purpose).toLowerCase().includes(q.toLowerCase())));
  const langs = LANGS;
  const nWord = (s: number) => (s === NS.approved_live ? 'live' : s === NS.draft ? 'draft' : s === NS.superseded ? 'superseded' : 'retired');
  const count = (s: number) => all.filter(n => n.state === s).length;
  const cur = (k: string) => (settings.data ?? []).find(r => r.key === k && r.state === SETTING_STATE.in_force) ?? null;
  const nxt = (k: string) => (settings.data ?? []).find(r => r.key === k && r.state === SETTING_STATE.scheduled) ?? null;
  const ret5 = retention.data ?? [];
  const retSet = ret5.filter(r => r.period_state === 'in_force').length, retProp = ret5.filter(r => r.period_state === 'proposed').length;
  const drafts = count(NS.draft);

  // notice drawer
  const [form, setForm] = useState<SetForm | null>(null), [view, setView] = useState<NoticeRow | null>(null), [fErr, setFErr] = useState<unknown>(null), [published, setPublished] = useState<NoticeSetPublished | null>(null);
  const [approve, setApprove] = useState<NoticeRow | null>(null);
  const setRows = sets.data?.items ?? [];
  const needsReview = new Map(setRows.flatMap(r => r.languages.filter(l => l.live_notice_id).map(l => [l.live_notice_id!, l.needs_native_review] as const)));
  const missingN = setRows.reduce((t, r) => t + r.languages.filter(l => !l.live_notice_id).length, 0), reviewN = setRows.reduce((t, r) => t + r.languages.filter(l => l.needs_native_review).length, 0);
  /** Start a version of one purpose from the live texts, so an edit keeps what is there. */
  const openSet = (purpose: number) => {
    const texts = Object.fromEntries(LANGS.map(l => { const live = all.find(n => n.purpose === purpose && n.language === l && n.state === NS.approved_live); return [l, live ? { body_text: live.body_text, data_items: live.data_items, retention_statement: live.retention_statement, withdrawal_method: live.withdrawal_method, grievance_contact: live.grievance_contact } : blankText()]; })) as Record<NoticeLang, NoticeTextIn>;
    setForm({ purpose, texts, review: Object.fromEntries(LANGS.map(l => [l, l !== 'en'])) as Record<NoticeLang, boolean>, lang: 'en', counsel: false, reason: '', addToLive: false }); setFErr(null); setPublished(null);
  };
  const publishSet = async () => {
    if (!form) return; setFErr(null);
    const have = LANGS.filter(l => filled(form.texts[l])), enLive = setRows.find(r => r.purpose === form.purpose)?.languages.find(l => l.language === 'en')?.version ?? null;
    const body: NoticeSetBody = { purpose: form.purpose, texts: Object.fromEntries(have.map(l => [l, form.texts[l]])), missing: LANGS.filter(l => !have.includes(l)), needs_native_review: have.filter(l => form.review[l]), counsel_reviewed: form.counsel, reason_text: form.reason.trim(), ...(form.addToLive && enLive ? { at_version: enLive } : {}) };
    try { setPublished(await api.post<NoticeSetPublished>('/v1/consent/notice-sets', body)); setForm(null); reload(); } catch (e) { setFErr(e); }
  };

  // retention edit
  const [ret, setRet] = useState<{ key: string; cat: string } | null>(null), [retDays, setRetDays] = useState(''), [retReason, setRetReason] = useState(''), [retErr, setRetErr] = useState<unknown>(null);
  const saveRet = async () => { if (!ret) return; setRetErr(null); try { await api.put(`/v1/settings/${ret.key}`, { value: Number(retDays), unit: 'day', reason_text: retReason.trim() } satisfies SettingPutBody); setRet(null); reload(); } catch (e) { setRetErr(e); } };

  // integration decisions
  const [strict, setStrict] = useState<string | null>(null), [source, setSource] = useState('');
  const anyNow = cur(ANY_SITE)?.value === true ? 'flag' : 'refuse';
  const strictVal = strict ?? anyNow;
  const dirty = strict !== null;
  const trail = ret5.find(r => r.category === 3), trailSet = trail?.period_state === 'in_force';
  const [dBusy, setDBusy] = useState(false), [dErr, setDErr] = useState<unknown>(null), [dOk, setDOk] = useState<string | null>(null);
  const saveDecisions = async () => {
    setDBusy(true); setDErr(null); setDOk(null);
    try {
      if (strict) await api.put(`/v1/settings/${ANY_SITE}`, { value: strict === 'flag', unit: 'bool', reason_text: source.trim() } satisfies SettingPutBody);
      setStrict(null); setSource(''); setDOk('Saved. Each change applies forward only.'); reload();
    } catch (e) { setDErr(e); } finally { setDBusy(false); }
  };
  const fieldRoles = (roles.data ?? []).filter(r => r.role_type != null && r.state === ROLE_STATE.active);

  // data requests
  const [log, setLog] = useState(false), [lStaff, setLStaff] = useState(''), [lKind, setLKind] = useState(String(DATA_REQUEST_KIND.erase)), [lCats, setLCats] = useState<number[]>([1, 2]), [lErr, setLErr] = useState<unknown>(null);
  const [tab, setTab] = useState('open'), [sel, setSel] = useState<string | null>(null), [outNote, setOutNote] = useState(''), [pick, setPick] = useState<number[] | null>(null);
  const [aErr, setAErr] = useState<unknown>(null), [aOk, setAOk] = useState<ActRequestResult | null>(null), [aBusy, setABusy] = useState(false);
  const person = staff.data?.find(s => s.staff_ref === (lStaff || staff.data?.[0]?.staff_ref));
  const reqs = requests.data ?? [];
  const OPEN_REQ: number[] = [DATA_REQUEST_STATE.logged, DATA_REQUEST_STATE.in_progress];
  const reqTab = reqs.filter(r => tab === 'all' || (tab === 'open') === OPEN_REQ.includes(r.state));
  const nOpen = reqs.filter(r => OPEN_REQ.includes(r.state)).length;
  const detail = useAsync(async () => (sel ? api.get<DataRequestDetail>('/v1/privacy/requests/' + sel) : null), [sel]);
  const dq = detail.data ?? null;
  const person360 = useAsync(async () => (dq ? api.get<StaffDetail>('/v1/staff/' + dq.staff_ref) : null), [dq?.staff_ref]);   // the consent rows keep the language the person read (D-LANG)
  const langOf = (purpose: number) => person360.data?.consents.find(c => c.purpose === purpose)?.language;
  const picked = pick ?? dq?.categories.filter(c => c !== 5) ?? [];
  const logRequest = async () => {
    if (!person) return; setLErr(null);
    try {
      const r = await api.post<{ request_id: string }>('/v1/privacy/requests', { staff_ref: person.staff_ref, kind: Number(lKind), categories: lCats } satisfies LogRequestBody);
      setLog(false); setSel(r.request_id); setPick(null); setOutNote(''); setAOk(null); setAErr(null); reload();
    } catch (e) { setLErr(e); }
  };
  const actOn = async () => {
    if (!dq) return; setABusy(true); setAErr(null); setAOk(null);
    try {
      const r = await api.post<ActRequestResult>(`/v1/privacy/requests/${dq.request_id}/act`, { ...(dq.kind === DATA_REQUEST_KIND.erase ? { categories: picked } : {}), outcome_note: outNote.trim() } satisfies ActRequestBody);
      setAOk(r); reload();
    } catch (e) { setAErr(e); } finally { setABusy(false); }
  };
  // legal hold
  const [hCat, setHCat] = useState('2'), [hStaff, setHStaff] = useState(''), [hReason, setHReason] = useState(''), [hUntil, setHUntil] = useState(''), [hErr, setHErr] = useState<unknown>(null);
  const [lift, setLift] = useState<LegalHoldRow | null>(null);
  const placeHold = async () => {
    setHErr(null);
    try { await api.post('/v1/privacy/holds', { category: Number(hCat), staff_ref: hStaff || null, reason_text: hReason.trim(), hold_until: hUntil || null } satisfies PlaceHoldBody); setHReason(''); setHUntil(''); setHStaff(''); reload(); } catch (e) { setHErr(e); }
  };
  // purge runs
  const [rBusy, setRBusy] = useState(false), [rErr, setRErr] = useState<unknown>(null), [rOut, setROut] = useState<RetentionRunResult | null>(null);
  const runPurge = async (mode: 1 | 2) => {
    setRBusy(true); setRErr(null); setROut(null);
    try { setROut(await api.post<RetentionRunResult>('/v1/privacy/retention/runs', { mode } satisfies RetentionRunBody)); reload(); } catch (e) { setRErr(e); } finally { setRBusy(false); }
  };
  const purposeOpts = Object.entries(CONSENT_PURPOSE).map(([k, v]) => ({ value: String(v), label: enumWord(CONSENT_PURPOSE, v) }));

  return (
    <Scope id="adm19">
      <PageHead title="Privacy" subtitle="Consent notices, retention, data requests and integration decisions" exportable onExport={exportCsv('privacy-notices', ['Purpose', 'Language', 'Version', 'State', 'Accepted'], shown.map(n => [enumWord(CONSENT_PURPOSE, n.purpose), n.language, n.version, nWord(n.state), n.accepted]))} />
      <FilterBand>
        <Input style={{ flex: '1 1 240px', maxWidth: '320px' }} label="Search" icon="search" placeholder="Staff member, request or purpose" value={q} onChange={e => setQ0(e.target.value)} />
        <Select label="Purpose" value={purposeF} onChange={e => setPurposeF(e.target.value)} options={[{ value: '', label: 'All purposes' }, ...purposeOpts]} />
        <Select label="Language" value={langF} onChange={e => setLangF(e.target.value)} options={[{ value: '', label: 'All languages' }, ...langs.map(l => ({ value: l, label: LANG_NAME[l]! }))]} />
      </FilterBand>
      <Body answer={overview.status === 'ready' && overview.data ? `${overview.data.open_requests} data ${overview.data.open_requests === 1 ? 'request is' : 'requests are'} open. ${overview.data.draft_notices} notice ${overview.data.draft_notices === 1 ? 'draft waits' : 'drafts wait'} for counsel. ${retSet === 0 ? `None of the ${ret5.length} retention periods is in force yet${retProp ? `, ${retProp} proposed` : ''}.` : `${retSet} of ${ret5.length} retention periods are in force.`} ${overview.data.on_hold_records} ${overview.data.on_hold_records === 1 ? 'record is' : 'records are'} on legal hold.` : undefined}>
        <Card title="At a glance" subtitle={`Shares are of ${overview.data?.active_staff ?? 0} staff with an active record.`}>
          <Status status={overview.status} error={overview.error} onRetry={overview.reload}>
            <div className="cc-tiles">
              <StatTile label="Open requests" value={String(overview.data?.open_requests ?? 0)} unit="requests" sub={`${overview.data?.open_requests ?? 0} of ${overview.data?.requests_total ?? 0} logged, ${pct(overview.data?.open_requests ?? 0, overview.data?.requests_total ?? 0)}`} />
              <StatTile label="On every live notice" value={String(overview.data?.on_every_live_notice ?? 0)} unit="staff" sub={`${pct(overview.data?.on_every_live_notice ?? 0, overview.data?.active_staff ?? 0)} of ${overview.data?.active_staff ?? 0} staff`} />
              <StatTile label="Asked again, no answer" value={String(overview.data?.asked_again ?? 0)} unit="staff" sub={`${pct(overview.data?.asked_again ?? 0, overview.data?.active_staff ?? 0)} of ${overview.data?.active_staff ?? 0}, on an old notice`} />
              <StatTile label="On legal hold" value={String(overview.data?.on_hold_records ?? 0)} unit="records" sub="Purge paused, each with a reason" />
            </div>
          </Status>
        </Card>

        <Card title="Notice languages" subtitle="Each purpose has a notice in English, Hindi, Odia, Kannada, Bengali and Telugu. A language with no live notice shows the English text on the phone. The five translations are machine drafts until a native reader has checked them.">
          <div className="cc-cardhead">
            <p className="cc-cardhead__text">{missingN === 0 ? 'Every purpose has all six languages live.' : `${missingN} ${missingN === 1 ? 'language is' : 'languages are'} missing across the purposes.`} {reviewN} {reviewN === 1 ? 'text needs' : 'texts need'} a native review.</p>
            <Button variant="primary" icon="plus" onClick={() => openSet(1)}>Publish a version</Button>
          </div>
          {published ? <Alert tone="success" title={`Version ${published.version} published`}>Languages published: {published.published.map(langName).join(', ') || 'none'}.{published.unchanged.length ? ` Already live at this version: ${published.unchanged.map(langName).join(', ')}.` : ''}{published.missing.length ? ` Left out: ${published.missing.map(langName).join(', ')}.` : ''}</Alert> : null}
          <DataTable status={sets.status} error={sets.error} onRetry={sets.reload} rows={setRows} rowKey={r => String(r.purpose)}
            columns={[
              { key: 'purpose', label: 'Purpose', min: 150, flex: 2, render: r => <span className="cc-num-strong">{enumWord(CONSENT_PURPOSE, r.purpose)}</span> },
              ...LANGS.map(l => ({ key: l, label: LANG_NAME[l]!, min: 100, render: (r: NoticeSetStatus['items'][number]) => { const x = r.languages.find(y => y.language === l)!; return !x.live_notice_id ? <Badge tone="danger" dot>Missing</Badge> : <span className="cc-cell2"><span>Version {x.version}</span>{x.needs_native_review ? <span className="cc-cell2__sub">Needs native review</span> : null}</span>; } })),
              { key: 'set', label: 'Set', min: 110, render: r => (!r.complete ? <Badge tone="danger" dot>Incomplete</Badge> : r.same_version ? <Badge tone="success" dot>One version</Badge> : <Badge tone="neutral" dot>Versions differ</Badge>) },
              { key: 'act', label: 'Actions', min: 70, align: 'right', render: r => <span className="cc-rowacts"><IconButton icon="pen-line" size="sm" label={`Publish a new version of ${enumWord(CONSENT_PURPOSE, r.purpose)}`} onClick={() => openSet(r.purpose)} /></span> },
            ]} />
        </Card>

        <Card title="Consent notices and versions" subtitle="One notice per purpose and language. A new version supersedes the old one, and every worker is asked again.">
          <div className="cc-cardhead">
            <p className="cc-cardhead__text">Showing {shown.length} notices: {count(NS.approved_live)} live, {drafts} draft, {count(NS.superseded)} superseded.</p>
            <Tabs tabs={[{ id: 'live', label: 'Live', count: count(NS.approved_live) }, { id: 'draft', label: 'Draft', count: drafts }, { id: 'old', label: 'Superseded', count: count(NS.superseded) }, { id: 'all', label: 'All', count: all.length }]} active={nTab} onSelect={setNTab} />
          </div>
          <DataTable status={notices.status} error={notices.error} onRetry={notices.reload} rows={shown} rowKey={n => n.notice_id} emptyTitle="No notices" emptyText="Draft the first notice for a purpose."
            columns={[
              { key: 'purpose', label: 'Purpose', min: 150, flex: 2, render: n => <span className="cc-num-strong">{enumWord(CONSENT_PURPOSE, n.purpose)}</span> },
              { key: 'lang', label: 'Language', min: 110, render: n => <span className="cc-cell2"><span>{langName(n.language)}</span>{needsReview.get(n.notice_id) ? <span className="cc-cell2__sub">Needs native review</span> : null}</span> },
              { key: 'version', label: 'Version', min: 60, align: 'right', render: n => n.version },
              { key: 'state', label: 'State', min: 90, render: n => <NoticeBadge code={n.state} /> },
              { key: 'eff', label: 'Effective from', min: 100, render: n => (n.effective_from ? fmtAtLong(n.effective_from) : 'Not set') },
              { key: 'counsel', label: 'Counsel read', min: 90, render: n => (n.counsel_reviewed ? <Badge tone="success">Reviewed</Badge> : <Badge tone="neutral">Not yet</Badge>) },
              { key: 'staff', label: 'Accepted', unit: 'staff', min: 100, align: 'right', render: n => n.state === NS.draft ? 'None yet' : <span className="cc-cell2"><span>{n.accepted.toLocaleString('en-US')}</span><span className="cc-cell2__sub">{n.accepted > (overview.data?.active_staff ?? 0) ? 'More than active staff' : pct(n.accepted, overview.data?.active_staff ?? 0)}</span></span> },
              { key: 'act', label: 'Actions', min: 90, align: 'right', render: n => (
                <span className="cc-rowacts">
                  <IconButton icon="eye" size="sm" label={`View ${enumWord(CONSENT_PURPOSE, n.purpose)} version ${n.version}`} onClick={() => setView(n)} />
                  {n.state === NS.approved_live ? <IconButton icon="pen-line" size="sm" label={`Publish a new version of ${enumWord(CONSENT_PURPOSE, n.purpose)}`} onClick={() => openSet(n.purpose)} /> : null}
                  {n.state === NS.draft ? <IconButton icon="check" size="sm" label={`Approve ${enumWord(CONSENT_PURPOSE, n.purpose)} version ${n.version}`} onClick={() => setApprove(n)} /> : null}
                </span>) },
            ]} />
        </Card>

        <Card title="Retention per data category" subtitle="Each category keeps its own period. A single period for all data is not allowed. The retention job reads these from their effective date.">
          <div className="cc-cardhead">
            <p className="cc-cardhead__text">{ret5.length} categories. {retSet} in force, {retProp} proposed. A purge run skips a category with no period in force.</p>
            <span className="cc-rowacts">
              <Button variant="secondary" size="sm" icon="list-checks" disabled={rBusy} onClick={() => runPurge(1)}>Plan a purge run</Button>
              <Button variant="primary" size="sm" icon="trash-2" disabled={rBusy || !retSet} title={retSet ? undefined : 'No period is in force'} onClick={() => runPurge(2)}>Run purge now</Button>
            </span>
          </div>
          {trail && !trailSet ? <Alert tone="warning" title="Location is not being recorded" action={isOwner ? <Button size="sm" variant="secondary" onClick={() => { setRet({ key: TRAIL_KEY, cat: CAT_NAME[3]! }); setRetDays(''); setRetReason(''); setRetErr(null); }}>Set the period</Button> : undefined}>No period is found for the location trail, so the server stores no location point. Check-in still works. {isOwner ? 'Save how many days a point is kept (1 to 90) to start recording.' : 'The owner sets how many days a point is kept.'}</Alert> : null}
          {rErr ? <Alert tone="danger">{errorMessage(rErr)}</Alert> : null}
          {rOut ? <Alert tone="success" title={rOut.mode === 1 ? 'Plan made' : 'Purge run finished'}>{rOut.actions.length} {rOut.actions.length === 1 ? 'category' : 'categories'} handled, {sum(rOut.actions, 'purged_count')} records purged, {sum(rOut.actions, 'held_count')} held.{rOut.skipped.length ? ' Skipped: ' + rOut.skipped.map(k => `${CAT_NAME[k.category]} (${k.why})`).join('; ') + '.' : ''}</Alert> : null}
          <DataTable status={retention.status} error={retention.error} onRetry={retention.reload} rows={ret5} rowKey={r => String(r.category)}
            columns={[
              { key: 'cat', label: 'Data category', min: 160, flex: 2, render: r => <span className="cc-cell2"><span className="cc-num-strong">{CAT_NAME[r.category]}</span>{!r.purgeable ? <span className="cc-cell2__sub">{r.why_kept ?? 'Kept, cannot be erased on request'}</span> : r.category === 3 ? <span className="cc-cell2__sub">{r.period_state === 'in_force' ? 'At most 90 days. Can be erased on request' : 'No period found: location is not being recorded. At most 90 days'}</span> : r.category >= 3 ? <span className="cc-cell2__sub">Can be erased on request</span> : null}</span> },
              { key: 'period', label: 'Kept for', min: 80, align: 'right', render: r => (r.period_days != null ? `${r.period_days} days` : 'Not set') },
              { key: 'from', label: 'Counted from', min: 150, render: r => CAT_FROM[r.category] },
              { key: 'state', label: 'State', min: 90, render: r => (r.period_state === 'in_force' ? <StateBadge code={SETTING_STATE.in_force} /> : r.period_state === 'proposed' ? <SettingBadge code={SETTING_STATE.scheduled} /> : <Badge tone="neutral">Not set</Badge>) },
              { key: 'next', label: 'Next purge run', min: 100, render: r => (r.period_state !== 'in_force' ? 'Not scheduled' : r.due_count ? `${r.due_count} due` : 'None due') },
              { key: 'hold', label: 'On hold', unit: 'records', min: 80, align: 'right', render: r => r.hold_count },
              { key: 'act', label: 'Actions', min: 70, align: 'right', render: r => (
                <span className="cc-rowacts">
                  <IconButton icon="pen-line" size="sm" label={'Edit period for ' + CAT_NAME[r.category]} onClick={() => { setRet({ key: r.setting_key, cat: CAT_NAME[r.category]! }); setRetDays(String(r.period_days ?? '')); setRetReason(''); setRetErr(null); }} />
                  <IconButton icon="pause" size="sm" label={'Place a legal hold on ' + CAT_NAME[r.category]} onClick={() => { setHCat(String(r.category)); document.getElementById('adm19-hold')?.scrollIntoView({ behavior: 'smooth' }); }} />
                </span>) },
            ]} />
          {(runs.data ?? []).length ? (
            <div className="cc-after">
              <p className="cc-sublabel">Recent purge runs</p>
              <DataTable rows={runs.data ?? []} rowKey={r => r.run_id}
                columns={[
                  { key: 'at', label: 'Started', unit: 'date, time', min: 120, render: r => fmtAt(r.started_at) },
                  { key: 'mode', label: 'Mode', min: 80, render: r => (r.mode === 1 ? 'Plan' : 'Execute') },
                  { key: 'state', label: 'State', min: 100, render: r => <StateBadge code={r.state} /> },
                  { key: 'cats', label: 'Categories', unit: 'handled', min: 90, align: 'right', render: r => r.actions.length },
                  { key: 'purged', label: 'Purged', unit: 'records', min: 90, align: 'right', render: r => sum(r.actions, 'purged_count') },
                  { key: 'held', label: 'Held', unit: 'records', min: 90, align: 'right', render: r => sum(r.actions, 'held_count') },
                ]} />
            </div>) : null}
        </Card>

        <Card title="Integration decisions" subtitle="What face and location checks run. Each change is a new setting row and applies forward only.">
          <div className="cc-decide">
            <div>
              <p className="cc-decide__name">Face match per role type</p>
              <p className="cc-decide__desc">Every field role has a face check at check-in. It is always on and cannot be switched off for a role. While the face service is not wired, each check-in waits for a supervisor.</p>
              {fieldRoles.length ? fieldRoles.map(r => <p key={r.role_id} className="cc-item__why">{r.name.charAt(0).toUpperCase() + r.name.slice(1)}, <Badge tone="success" dot>Always on</Badge></p>) : <p className="cc-item__why">No field roles.</p>}
            </div>
            <div>
              <p className="cc-decide__name">Location trail {trailSet ? <Badge tone="success">Recording</Badge> : <Badge tone="danger">Not recording</Badge>}</p>
              <p className="cc-decide__desc">Location is kept through the shift: it starts at check-in, pauses on a break and stops at check-out. {trailSet ? `Each point is kept ${trail!.period_days} days (at most 90).` : 'No period found: location is not being recorded until the owner saves how long a point is kept (at most 90 days).'}</p>
            </div>
            <div>
              <p className="cc-decide__name">Location strictness {strict ? <Badge tone="info">Changed</Badge> : null}</p>
              <p className="cc-decide__desc">How a check-in outside the post's geo-fence is handled.</p>
              <Select label="Outside the geo-fence" value={strictVal} onChange={e => setStrict(e.target.value)} options={[{ value: 'flag', label: 'Flag for a supervisor' }, { value: 'refuse', label: 'Refuse the check-in' }]} />
            </div>
            <div className="cc-decide__wide">
              <Input label="Decision source" placeholder="Required, for example the decision note and its date" hint="Each decision cites its source. The system reads it from the next day." value={source} onChange={e => setSource(e.target.value)} />
              {dErr ? <Alert tone="danger">{settingError(dErr)}</Alert> : null}
              {dOk ? <Alert tone="success">{dOk}</Alert> : null}
              <div className="cc-form__btns"><Button variant="primary" icon="save" disabled={!isOwner || !dirty || !source.trim() || dBusy} title={isOwner ? undefined : 'Only the owner can save settings'} onClick={saveDecisions}>Save decisions</Button></div>
            </div>
          </div>
        </Card>

        <div className="cc-split">
          <div className="cc-col">
            <Card title="Withdrawal and erasure requests" subtitle="Each request a worker makes is logged here with its outcome. Use the row action to record a withdrawal, export a copy or erase by category. Newest first.">
              <div className="cc-cardhead">
                <Tabs tabs={[{ id: 'open', label: 'Open', count: nOpen }, { id: 'done', label: 'Done', count: reqs.length - nOpen }, { id: 'all', label: 'All', count: reqs.length }]} active={tab} onSelect={setTab} />
                <Button variant="primary" icon="plus" onClick={() => { setLog(true); setLErr(null); }}>Log a request</Button>
              </div>
              <DataTable status={requests.status} error={requests.error} onRetry={requests.reload} rows={reqTab} rowKey={r => r.request_id} emptyTitle="No requests listed" emptyText="A request a worker makes is logged with Log a request."
                columns={[
                  { key: 'ref', label: 'Request', min: 120, flex: 1, render: r => <span className="cc-cell2"><span className="cc-num-strong">Request {r.request_no}</span><span className="cc-cell2__sub">{r.staff_name}</span></span> },
                  { key: 'kind', label: 'Kind', min: 110, render: r => KIND_WORD[r.kind] },
                  { key: 'cats', label: 'Categories', min: 130, flex: 1, render: r => catList(r.categories) },
                  { key: 'at', label: 'Received', min: 80, render: r => fmtAt(r.received_at) },
                  { key: 'st', label: 'Status', min: 110, render: r => <StateBadge code={r.state} /> },
                  { key: 'act', label: 'Actions', min: 70, align: 'right', render: r => <span className="cc-rowacts"><IconButton icon={KIND_ICON[r.kind]!} size="sm" label={`Open request ${r.request_no}: ${KIND_WORD[r.kind]}`} onClick={() => { setSel(r.request_id); setPick(null); setOutNote(''); setAOk(null); setAErr(null); }} /></span> },
                ]} />
            </Card>
            <span id="adm19-hold" />
            <Card title="Legal hold" subtitle="A hold pauses the purge of the records it names. Placing or lifting one needs a reason, and both are kept in the audit trail.">
              <div className="cc-hold">
                <Select label="Data category" value={hCat} onChange={e => setHCat(e.target.value)} options={Object.entries(CAT_NAME).map(([k, v]) => ({ value: k, label: v }))} />
                <Select label="Staff member or record" value={hStaff} onChange={e => setHStaff(e.target.value)} options={[{ value: '', label: 'The whole category' }, ...(staff.data ?? []).map(x => ({ value: x.staff_ref, label: `${x.display_name}, ${x.employee_code}` }))]} />
                <div className="cc-hold__wide"><Input label="Reason" placeholder="Required, for example a dispute or a client review" value={hReason} onChange={e => setHReason(e.target.value)} /></div>
                <Input label="Hold until" type="date" value={hUntil} onChange={e => setHUntil(e.target.value)} hint="The purge resumes after this date unless the hold is renewed." />
                <div className="cc-hold__wide"><Button variant="primary" icon="pause" disabled={!hReason.trim()} onClick={placeHold}>Place hold</Button></div>
              </div>
              {hErr ? <Alert tone="danger">{errorMessage(hErr)}</Alert> : null}
              <Status status={holds.status} error={holds.error} onRetry={holds.reload} empty={(holds.data ?? []).length === 0} emptyTitle="No active holds" emptyText="A hold appears here until it is lifted.">
                <ul className="cc-holds">
                  {(holds.data ?? []).map(h => (
                    <li key={h.hold_id}>
                      <span><p className="cc-item__title">{CAT_NAME[h.category]}, {h.staff_name ?? 'whole category'}, {h.record_count} {h.record_count === 1 ? 'record' : 'records'}</p>
                        <p className="cc-item__why">Reason: {h.reason_text}. Placed {fmtAt(h.placed_at)}{h.hold_until ? `, until ${h.hold_until}` : ''}.</p></span>
                      <Button variant="secondary" size="sm" onClick={() => setLift(h)}>Lift hold</Button>
                    </li>))}
                </ul>
              </Status>
            </Card>
          </div>
          <Card boxed title={dq ? `Request ${dq.request_no}, ${(KIND_WORD[dq.kind] ?? '').toLowerCase()}` : 'Erase data request'} subtitle={dq ? `${dq.staff_name}, received ${fmtAt(dq.received_at)}.` : 'Pick a request in the list to work on it.'}>
            {dq ? (
              <div className="cc-form">
                {dq.kind === DATA_REQUEST_KIND.erase ? (
                  <fieldset className="cc-checks">
                    <legend>Categories to erase</legend>
                    {dq.categories.map(c => <Checkbox key={c} label={CAT_NAME[c]!} disabled={c === 5 || !OPEN_REQ.includes(dq.state)} checked={picked.includes(c)}
                      onChange={e => setPick(e.target.checked ? [...picked, c] : picked.filter(x => x !== c))} />)}
                  </fieldset>
                ) : <p className="cc-item__why">{dq.kind === DATA_REQUEST_KIND.withdraw ? 'Ends the consent for the purpose of each category.' : 'Exports a copy of the data to the file store.'} {catList(dq.categories)}.</p>}
                {dq.categories.includes(5) ? <Alert tone="info" title="Attendance stays">The attendance record is needed for payroll and audit, so it cannot be erased. Only the optional data goes.</Alert> : null}
                <dl className="cc-kv">
                  {dq.record_counts.map(c => <><dt key={'k' + c.category}>{CAT_NAME[c.category]}</dt><dd key={'v' + c.category}>{c.records == null ? 'Not counted' : `${c.records} records`}{dq.holds.find(h => h.category === c.category)?.held ? ', on legal hold' : ''}</dd></>)}
                  {dq.consents.map(c => <><dt key={'ck' + c.purpose}>{enumWord(CONSENT_PURPOSE, c.purpose)} consent</dt><dd key={'cv' + c.purpose}><StateBadge code={c.state} /> {c.decided_at ? fmtAt(c.decided_at) : ''}{langOf(c.purpose) ? `, read in ${langName(langOf(c.purpose))}` : ''}</dd></>)}
                </dl>
                {OPEN_REQ.includes(dq.state) ? <Input label="Outcome note" placeholder="What was erased, what was kept and why" multiline rows={3} value={outNote} onChange={e => setOutNote(e.target.value)} />
                  : <p className="cc-item__why">{dq.outcome_note ? 'Outcome: ' + dq.outcome_note : 'Closed.'}{dq.file_url ? '' : ''}</p>}
                {aErr ? <Alert tone="danger">{errorMessage(aErr)}</Alert> : null}
                {aOk ? <Alert tone="success" title="Done"><StateBadge code={aOk.state} /> Done: {aOk.done.map(c => CAT_NAME[c]).join(', ') || 'nothing'}. Held: {aOk.held.map(c => CAT_NAME[c]).join(', ') || 'none'}. Kept: {aOk.kept.map(k => `${CAT_NAME[k.category]} (${k.why})`).join('; ') || 'none'}.{aOk.failed.length ? ' Failed: ' + aOk.failed.map(c => CAT_NAME[c]).join(', ') + '.' : ''}</Alert> : null}
                {(aOk?.file_url ?? dq.file_url) ? <a href={(aOk?.file_url ?? dq.file_url)!} target="_blank" rel="noopener noreferrer">Download the copy</a> : null}
                <div className="cc-form__btns">
                  <Button variant="primary" icon="check" disabled={aBusy || !OPEN_REQ.includes(dq.state) || (dq.kind === DATA_REQUEST_KIND.erase && picked.length === 0) || !outNote.trim()} onClick={actOn}>{dq.kind === DATA_REQUEST_KIND.erase ? 'Erase selected' : dq.kind === DATA_REQUEST_KIND.withdraw ? 'Withdraw consent' : 'Export a copy'}</Button>
                  <Button variant="ghost" onClick={() => { setSel(null); setAOk(null); }}>Cancel</Button>
                </div>
              </div>
            ) : <p className="cc-item__why">Attendance stays: the attendance record is needed for payroll and audit, so it cannot be erased on request.</p>}
          </Card>
        </div>

        <Foot
          items={[
            { term: 'Consent notice', definition: 'The text shown to a worker for one purpose, in one language, at one version. A new version supersedes the old and asks every worker again.' },
            { term: 'Live, Draft, Superseded, Retired', definition: 'Draft is being written. Live is shown to staff. Superseded has a newer live version. Retired is no longer shown but kept for old consent records.' },
            { term: 'Retention period', definition: 'How long one data category is kept, counted from its own starting event. Set per category, never as one blanket period.' },
            { term: 'Legal hold', definition: 'Pauses the purge of a record or category. Placing or lifting a hold needs a reason.' },
            { term: 'Integration decisions', definition: 'Location strictness and the location trail, kept as settings. Face match is always on for field roles. Each applies forward only.' },
            { term: 'Notice language', definition: 'The same notice in English, Hindi, Odia, Kannada, Bengali and Telugu, published together at one version. A language with no text shows the English one. Needs native review marks a machine draft.' },
            { term: 'Data request', definition: "A worker's ask to withdraw consent, erase data or get a copy. Records the law or payroll requires are kept." },
          ]}
          notes="Retention periods are settings named retention_<category>_days. A purge run skips a category with no period in force. The location trail and the typed PAN and bank numbers erase on request and by their period; the attendance record is kept. The cloud file store cannot delete files yet, so a request that needs a file removed stays in progress."
          sources="Screen ADM-19 in SCREEN-LIST.md section 10 and card S58. Routes E82, E125, E127, E80, E36, E37, E90 to E93, E59, E73." />
      </Body>

      <Drawer open={!!form} title="Publish a version" subtitle="One version in every language at once. The new text supersedes the live one, and every worker is asked again." onClose={() => setForm(null)}
        footer={<><Button variant="ghost" onClick={() => setForm(null)}>Cancel</Button><Button variant="primary" onClick={publishSet} disabled={!form || !form.reason.trim() || !LANGS.some(l => filled(form.texts[l]))}>Publish</Button></>}>
        {form ? <>
          <Select label="Purpose" value={String(form.purpose)} onChange={e => openSet(+e.target.value)} options={purposeOpts} />
          <Tabs tabs={LANGS.map(l => ({ id: l, label: LANG_NAME[l]! + (filled(form.texts[l]) ? '' : ' (blank)') }))} active={form.lang} onSelect={l => setForm({ ...form, lang: l as NoticeLang })} />
          {(() => { const l = form.lang, t = form.texts[l]; const set = (p: Partial<NoticeTextIn>) => setForm({ ...form, texts: { ...form.texts, [l]: { ...t, ...p } } }); return <>
            <Input label={`Notice text, ${LANG_NAME[l]}`} multiline rows={4} value={t.body_text} onChange={e => set({ body_text: e.target.value })} hint={filled(t) ? undefined : 'Leave all of this language blank to publish without it. It is then named as missing.'} />
            <Input label="Data items" value={t.data_items.join(', ')} onChange={e => set({ data_items: e.target.value.split(',').map(x => x.trim()).filter(Boolean) })} hint="Comma separated." />
            <Input label="Retention statement" value={t.retention_statement} onChange={e => set({ retention_statement: e.target.value })} />
            <Input label="How to withdraw" value={t.withdrawal_method} onChange={e => set({ withdrawal_method: e.target.value })} />
            <Input label="Grievance contact" value={t.grievance_contact} onChange={e => set({ grievance_contact: e.target.value })} />
            <Checkbox label="Needs native review" checked={form.review[l]} onChange={e => setForm({ ...form, review: { ...form.review, [l]: e.target.checked } })} />
          </>; })()}
          <p className="cc-item__why">Filled: {LANGS.filter(l => filled(form.texts[l])).map(l => LANG_NAME[l]).join(', ') || 'none'}. Left out: {LANGS.filter(l => !filled(form.texts[l])).map(l => LANG_NAME[l]).join(', ') || 'none'}.</p>
          {setRows.find(r => r.purpose === form.purpose)?.languages.find(l => l.language === 'en')?.version ? <Checkbox label="Add the missing languages beside the live English text" hint="Keeps the live version number. Nobody who accepted it is asked again." checked={form.addToLive} onChange={e => setForm({ ...form, addToLive: e.target.checked })} /> : null}
          <Checkbox label="Counsel has read this version" checked={form.counsel} onChange={e => setForm({ ...form, counsel: e.target.checked })} />
          <Input label="Reason" multiline rows={2} value={form.reason} onChange={e => setForm({ ...form, reason: e.target.value })} hint="Required. Kept in the audit record." />
          {fErr ? <Alert tone="danger">{errorMessage(fErr)}</Alert> : null}
        </> : null}
      </Drawer>
      <Drawer open={!!view} title={view ? `${enumWord(CONSENT_PURPOSE, view.purpose)}, version ${view.version}` : ''} subtitle={view ? `${langName(view.language)}, ${nWord(view.state)}` : ''} onClose={() => setView(null)}>
        {view ? <>
          <p className="cc-item__title">Notice text</p><p>{view.body_text}</p>
          <p className="cc-item__title">Data items</p><p>{view.data_items.join(', ') || 'None'}</p>
          <p className="cc-item__title">Retention</p><p>{view.retention_statement}</p>
          <p className="cc-item__title">How to withdraw</p><p>{view.withdrawal_method}</p>
          <p className="cc-item__title">Grievance contact</p><p>{view.grievance_contact}</p>
        </> : null}
      </Drawer>
      <ConfirmDialog open={!!approve} title={approve ? `Approve ${enumWord(CONSENT_PURPOSE, approve.purpose)} version ${approve.version}` : ''} body="It becomes live and supersedes the live version. Every worker is asked again." confirmLabel="Approve"
        onCancel={() => setApprove(null)} onConfirm={async r => { await api.post(`/v1/consent/notices/${approve!.notice_id}/approve`, { reason_text: r }); setApprove(null); reload(); }} />
      <Drawer open={!!ret} title={ret ? `Retention period: ${ret.cat}` : ''} subtitle="Saved as a new setting row. Applies forward only." onClose={() => setRet(null)}
        footer={<><Button variant="ghost" onClick={() => setRet(null)}>Cancel</Button><Button variant="primary" disabled={!isOwner || !retReason.trim() || !(Number(retDays) > 0) || (ret?.key === TRAIL_KEY && Number(retDays) > 90)} onClick={saveRet}>Save</Button></>}>
        <Input label="Kept for (days)" type="number" min={1} max={ret?.key === TRAIL_KEY ? 90 : undefined} hint={ret?.key === TRAIL_KEY ? 'At most 90 days.' : undefined} value={retDays} onChange={e => setRetDays(e.target.value)} />
        <Input label="Reason" multiline rows={2} value={retReason} onChange={e => setRetReason(e.target.value)} hint="Required." />
        {retErr ? <Alert tone="danger">{settingError(retErr)}</Alert> : null}
      </Drawer>
      <Drawer open={log} title="Log a request" subtitle="A request a worker made. It is worked on from the list." onClose={() => setLog(false)}
        footer={<><Button variant="ghost" onClick={() => setLog(false)}>Cancel</Button><Button variant="primary" disabled={!person || lCats.length === 0} onClick={logRequest}>Log request</Button></>}>
        <Select label="Staff member" value={person?.staff_ref ?? ''} onChange={e => setLStaff(e.target.value)} options={(staff.data ?? []).map(x => ({ value: x.staff_ref, label: `${x.display_name}, ${x.employee_code}` }))} />
        <Select label="Kind" value={lKind} onChange={e => setLKind(e.target.value)} options={Object.entries(KIND_WORD).map(([k, v]) => ({ value: k, label: v }))} />
        <p className="cc-sublabel">Categories</p>
        <div className="cc-checks">{Object.entries(CAT_NAME).map(([k, v]) => <Checkbox key={k} label={v} checked={lCats.includes(+k)} onChange={e => setLCats(e.target.checked ? [...lCats, +k] : lCats.filter(x => x !== +k))} />)}</div>
        {lErr ? <Alert tone="danger">{errorMessage(lErr)}</Alert> : null}
      </Drawer>
      <ConfirmDialog open={!!lift} title={lift ? `Lift the hold on ${CAT_NAME[lift.category]}` : ''} body="The purge of these records resumes." confirmLabel="Lift hold"
        onCancel={() => setLift(null)} onConfirm={async r => { await api.post(`/v1/privacy/holds/${lift!.hold_id}/lift`, { reason_text: r } satisfies LiftHoldBody); setLift(null); reload(); }} />
    </Scope>
  );
}
