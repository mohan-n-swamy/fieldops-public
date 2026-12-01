import { useEffect, useMemo, useState } from 'react';
import type { DecisionBody, DecisionResult, EnrolmentCounts, FaceReferenceAcceptResult, EnrolmentDetail, EnrolmentListRow, IdentifierView, KycReviewBody, NameCheckBody, RoleRow, StaffDetail } from '@backend/shared/wire';
import { CONSENT_DECISION, CONSENT_PURPOSE, DOCUMENT_KIND, DOCUMENT_STATE, FACE_TEMPLATE_STATE, KYC_CHECK_STATE, NAME_CHECK, ONBOARDING_CASE_STATE, ROLE_STATE } from '@backend/shared/state-codes';
import { api, errorMessage, useFeed } from '@/api';
import { Alert, Badge, Body, Button, Card, ConfirmDialog, DataTable, FilterBand, Foot, Icon, IconButton, Input, Meter, PageHead, Radio, Select, StateBadge, stateLabel, Status, StatTile, usePaged, useAsync } from '@/ui';
import { exportCsv } from './w1/kit';
import { Scope, enumWord, fmtAt, getAll, langName, pct, useBranches } from './w2/common';

const C = ONBOARDING_CASE_STATE;
const OPEN_STATES: number[] = [C.submitted, C.sent_back, C.approved, C.gate_met];
const K = KYC_CHECK_STATE;
const CHECKED: number[] = [K.passed, K.overridden_pass];
const DOC_WORD: Record<number, string> = { [DOCUMENT_KIND.photo]: 'Profile photo', [DOCUMENT_KIND.id]: 'ID proof', [DOCUMENT_KIND.bank_proof]: 'Bank proof', [DOCUMENT_KIND.pan]: 'PAN card' };
const REASONS = ['Photo is unclear', 'Document is unreadable', 'Name does not match', 'An item is missing', 'Not eligible', 'Other, see note'];
/** The two things a person checks by hand (D-KYC). Source 1 is the PAN, 2 the bank account; any other source is an old row. */
const SRC_WORD: Record<number, string> = { 1: 'PAN', 2: 'Bank account' };
const CHECK_WORD = (s: number) => (s === K.requested ? 'Waiting for you' : CHECKED.includes(s) ? 'Checked' : s === K.failed ? 'Failed' : s === K.superseded ? 'Set aside' : 'Reviewed earlier');
const CHECK_TONE = (s: number) => (CHECKED.includes(s) ? 'success' : s === K.failed ? 'danger' : 'neutral') as 'success' | 'danger' | 'neutral';
/** What the deploy gate waits on, in the server's own keys (onboarding/rules.ts checklist). */
const GATE_ITEMS: Array<[string, string]> = [['case_approved', 'Case approved'], ['role', 'Role set'], ['consent_identity', 'Identity consent given'], ['identifier:pan', 'PAN number typed'], ['identifier:bank', 'Bank account typed'],
  ['kyc:pan', 'PAN checked by a person'], ['kyc:bank_penny_drop', 'Bank account checked by a person'], ['name_check', 'Name check decided'], ['face_template', 'Face reference active']];
const GATE_LABEL = Object.fromEntries(GATE_ITEMS);
const NC_WORD = (r: number | null) => (r === NAME_CHECK.match ? 'Match' : r === NAME_CHECK.override ? 'Accepted with a reason' : 'Not decided');
const NC_TONE = (r: number | null) => (r === NAME_CHECK.match ? 'success' : r === NAME_CHECK.override ? 'info' : 'neutral') as 'success' | 'info' | 'neutral';

export default function ADM14() {
  const [stateF, setStateF] = useState(''), [nameF, setNameF] = useState(''), [byF, setByF] = useState(''), [branchF, setBranchF] = useState('');
  const branches = useBranches();
  const list = usePaged<EnrolmentListRow>(c => api.get('/v1/enrolments', { state: stateF, branch_ref: branchF, cursor: c }), [stateF, branchF]);
  const counts = useAsync(() => api.get<EnrolmentCounts>('/v1/enrolments/counts'), []);
  const roles = useAsync(() => getAll<RoleRow>('/v1/roles'), []);
  const reload = () => { list.reload(); counts.reload(); };
  useFeed({ onMessage: m => { if (m.kind.startsWith('onboarding') || m.kind.startsWith('enrol')) { reload(); detail.reload(); } }, onResync: () => { reload(); detail.reload(); } });   // the open case reloads too: a photo taken on the phone shows its accept step

  // A waiting case needs the reviewer when the numbers are typed and the names are not yet decided.
  const needsYou = (r: EnrolmentListRow) => r.state === C.submitted && r.identifier_recorded && r.name_check_result == null;
  const nameKey = (r: EnrolmentListRow) => (!r.identifier_recorded ? 'none' : String(r.name_check_result ?? 'undecided'));
  const rows = useMemo(() => [...list.rows].filter(r => (stateF || OPEN_STATES.includes(r.state)) && (!nameF || nameKey(r) === nameF) && (!byF || (byF === 'self') === (!r.enrolled_by_name || r.enrolled_by_name === r.display_name)))
    .sort((a, b) => (a.state === C.submitted ? 0 : 1) - (b.state === C.submitted ? 0 : 1)
      || (a.state === C.submitted ? Number(needsYou(b)) - Number(needsYou(a)) : 0)
      || (a.submitted_at ?? '').localeCompare(b.submitted_at ?? '')), [list.rows, nameF, byF, stateF]);

  const [sel, setSel] = useState<string | null>(null);
  const caseId = sel ?? rows[0]?.case_id ?? null;
  const row = list.rows.find(r => r.case_id === caseId) ?? null;
  const detail = useAsync(async () => (caseId ? { d: await api.get<EnrolmentDetail>('/v1/enrolments/' + caseId) } : null), [caseId]);
  const staff = useAsync(async () => (row ? api.get<StaffDetail>('/v1/staff/' + row.staff_ref) : null), [row?.staff_ref]);
  const d = detail.data?.d ?? null;
  // E121 reads the typed numbers; every read is an audit row, so it runs once per opened case and after a write.
  const ident = useAsync(async () => (d?.identifier_recorded ? api.get<IdentifierView>(`/v1/enrolments/${d.case_id}/identifiers`) : null), [d?.case_id, d?.identifier_recorded]);
  const id = ident.data ?? null;

  const n = (s: number) => counts.data?.counts[String(s)] ?? 0;
  const open = OPEN_STATES.reduce((t, s) => t + n(s), 0);
  const needs = list.rows.filter(needsYou).length;
  const tiles = [
    { label: 'Waiting for review', value: String(n(C.submitted)), sub: pct(n(C.submitted), open) + ` of ${open} open cases` },
    { label: 'Name check needs you', value: String(needs), sub: pct(needs, n(C.submitted)) + ` of ${n(C.submitted)} waiting${list.hasMore ? ', rows loaded' : ''}` },
    { label: 'Sent back', value: String(n(C.sent_back)), sub: pct(n(C.sent_back), open) + ` of ${open} open cases` },
    { label: 'Approved, gate not met', value: String(n(C.approved)), sub: pct(n(C.approved), open) + ` of ${open} open cases` },
    { label: 'Gate met', value: String(n(C.gate_met)), sub: pct(n(C.gate_met), open) + ` of ${open} open cases` },
  ];

  // The deploy gate: exactly the conditions the server checks (onboarding/rules.ts), derived from the case detail.
  const kyc = (d?.kyc_checks ?? []).filter(k => k.state !== K.superseded && k.state !== K.purged && SRC_WORD[k.source]);
  const checkOf = (src: number) => kyc.find(k => k.source === src) ?? null;
  const granted = d?.consent_identity?.decision === CONSENT_DECISION.granted;
  const gateDone: Record<string, boolean> = d ? {
    case_approved: d.state === C.approved || d.state === C.gate_met, role: d.approved_role_ref != null, consent_identity: granted, 'identifier:pan': d.identifier_recorded, 'identifier:bank': d.identifier_recorded,
    'kyc:pan': CHECKED.includes(checkOf(1)?.state ?? 0), 'kyc:bank_penny_drop': CHECKED.includes(checkOf(2)?.state ?? 0), name_check: d.name_check_result != null, face_template: d.face_template?.state === FACE_TEMPLATE_STATE.active,
  } : {};
  const gateWhy: Record<string, string> = d ? {
    case_approved: gateDone.case_approved ? 'Approved.' : 'A reviewer approves the case with a role.', role: gateDone.role ? 'A field role is set.' : 'Set when the case is approved.', consent_identity: granted ? 'Identity consent given.' : 'Identity consent is not given.',
    'identifier:pan': d.identifier_recorded ? 'PAN number and name typed.' : 'The enroller types the PAN number and the name on it.', 'identifier:bank': d.identifier_recorded ? 'Account number, IFSC and name typed.' : 'The enroller types the account number, IFSC and the name on the account.',
    'kyc:pan': gateDone['kyc:pan'] ? 'You checked it.' : checkOf(1) ? CHECK_WORD(checkOf(1)!.state) + '.' : 'Opens when the numbers are typed.', 'kyc:bank_penny_drop': gateDone['kyc:bank_penny_drop'] ? 'You checked it.' : checkOf(2) ? CHECK_WORD(checkOf(2)!.state) + '.' : 'Opens when the numbers are typed.',
    name_check: d.name_check_result != null ? NC_WORD(d.name_check_result) + '.' : 'Compare the names and record your decision.',
    face_template: gateDone.face_template ? 'Face reference accepted by a person. No automatic face match runs yet, so each punch waits for a supervisor to compare the photos.' : d.face_template?.state === FACE_TEMPLATE_STATE.enrolling ? 'Photo waiting for a reviewer. Look at it and accept it below.' : 'No face photo yet. Take it on the phone, then accept it here.',
  } : {};
  const gate = d ? GATE_ITEMS.map(([k, label]) => ({ key: k, item: label, why: gateWhy[k]!, done: !!gateDone[k] })) : [];
  const done = gate.filter(g => g.done).length;
  const openItems = gate.filter(g => !g.done && g.key !== 'case_approved' && g.key !== 'role');
  const PRESS: Record<string, string> = { name_check: 'press Save name check decision', 'kyc:pan': 'press Checked by me on the PAN row', 'kyc:bank_penny_drop': 'press Checked by me on the bank row', face_template: 'press Accept this photo as the face reference' };
  const docRows = d ? [
    ...d.documents.map(x => ({ id: x.document_id, item: DOC_WORD[x.kind] ?? enumWord(DOCUMENT_KIND, x.kind), stored: x.masked_identifier ?? 'Image', state: x.state, decidable: x.state === DOCUMENT_STATE.captured, url: x.file_url })),
    ...(d.face_template ? [{ id: 'face', item: 'Face selfie', stored: 'Face reference', state: d.face_template.state, decidable: false, url: d.face_image_url }] : []),
  ] : [];

  // decision form
  const [verdicts, setVerdicts] = useState<Record<string, 'accept' | 'reject'>>({});
  const [ncPick, setNcPick] = useState<'match' | 'override'>('match'), [ncReason, setNcReason] = useState('');
  const [roleRef, setRoleRef] = useState(''), [apReason, setApReason] = useState('');
  const [why, setWhy] = useState(''), [note, setNote] = useState('');
  const [failing, setFailing] = useState<{ id: string; source: number } | null>(null);
  const [busy, setBusy] = useState(false), [err, setErr] = useState<unknown>(null), [ok, setOk] = useState<string | null>(null);
  useEffect(() => { setVerdicts({}); setNcReason(''); setNcPick('match'); setApReason(''); setNote(''); setErr(null); setOk(null); }, [caseId]);
  const fieldRoles = (roles.data ?? []).filter(r => r.role_type != null && r.state === ROLE_STATE.active);
  const chosen = fieldRoles.find(r => r.role_id === (roleRef || fieldRoles[0]?.role_id));
  const waiting = d?.state === C.submitted;
  const refresh = () => { reload(); detail.reload(); staff.reload(); ident.reload(); };

  const act = async (f: () => Promise<string>) => { setBusy(true); setErr(null); setOk(null); try { setOk(await f()); refresh(); } catch (e) { setErr(e); } finally { setBusy(false); } };
  const decide = (decision: DecisionBody['decision']) => act(async () => {
    const reason_text = decision === 'approve' ? apReason.trim() : `${why}${note.trim() ? ': ' + note.trim() : ''}`;
    const body: DecisionBody = { decision, reason_text, ...(decision === 'approve' && chosen ? { role_ref: chosen.role_id } : {}), ...(Object.keys(verdicts).length ? { documents: Object.entries(verdicts).map(([document_id, verdict]) => ({ document_id, verdict })) } : {}) };
    const r = await api.post<DecisionResult>(`/v1/enrolments/${caseId}/decision`, body);
    return `Decision saved. ${r.gate.met ? 'The deploy gate is met.' : r.gate.missing.length ? 'Still open: ' + r.gate.missing.map(m => GATE_LABEL[m] ?? m).join(', ') + '.' : ''}`;
  });
  const [faceReason, setFaceReason] = useState('');
  const acceptFace = () => act(async () => {
    const r = await api.post<FaceReferenceAcceptResult>(`/v1/enrolments/${caseId}/face-reference/accept`, faceReason.trim() ? { reason_text: faceReason.trim() } : {});
    setFaceReason('');
    return `Photo accepted as the face reference. ${r.gate.met ? 'The deploy gate is met.' : r.gate.missing.length ? 'Still open: ' + r.gate.missing.map(m => GATE_LABEL[m] ?? m).join(', ') + '.' : ''}`;
  });
  const markChecked = (k: { kyc_check_id: string; source: number }) => act(async () => {
    await api.post(`/v1/kyc-checks/${k.kyc_check_id}/review`, { decision: 'checked' } satisfies KycReviewBody);
    return `${SRC_WORD[k.source]} marked as checked by you.`;
  });
  const nameCheck = () => act(async () => {
    await api.post(`/v1/enrolments/${caseId}/name-check`, { decision: ncPick, ...(ncPick === 'override' ? { reason_text: ncReason.trim() } : {}) } satisfies NameCheckBody);
    return 'Name check decision saved.';
  });

  const byWho = (r: EnrolmentListRow) => (!r.enrolled_by_name || r.enrolled_by_name === r.display_name ? 'Self' : r.enrolled_by_name);
  const consentOf = (p: number) => staff.data?.consents.find(c => c.purpose === p);
  /** "Given 11 Nov 10:02, read in Hindi": the language the worker read the notice in, kept on the consent row. */
  const consentText = (p: number) => { const c = consentOf(p); return c ? `${enumWord({ granted: 1, declined: 2, withdrawn: 3 }, c.decision)} ${fmtAt(c.decided_at)}, read in ${langName(c.language)}` : 'None'; };
  const pairs = id ? [
    { src: 1, item: 'PAN', number: id.pan_number, name: id.pan_name, check: id.checks.find(c => c.source === 1 && c.state !== K.superseded) },
    { src: 2, item: 'Bank account', number: `${id.bank_account_number}, IFSC ${id.ifsc}`, name: id.bank_holder_name, check: id.checks.find(c => c.source === 2 && c.state !== K.superseded) },
  ] : [];

  return (
    <Scope id="adm14">
      <PageHead title="Onboarding review" subtitle="Cases waiting for a decision" exportable onExport={exportCsv('onboarding', ['Staff', 'Employee code', 'Branch', 'Enrolled by', 'Submitted', 'Progress %', 'Name check', 'State'], rows.map(r => [r.display_name, r.employee_code, r.branch_name, byWho(r), r.submitted_at, r.onboarding_progress, r.identifier_recorded ? NC_WORD(r.name_check_result) : 'No numbers yet', stateLabel(r.state)]))} />
      <FilterBand>
        <Select label="Branch" value={branchF} onChange={e => setBranchF(e.target.value)} options={[{ value: '', label: 'All branches' }, ...(branches.data ?? []).map(b => ({ value: b.branch_id, label: b.name }))]} />
        <Select label="State" value={stateF} onChange={e => setStateF(e.target.value)} options={[{ value: '', label: 'All states' }, ...OPEN_STATES.map(s => ({ value: String(s), label: Object.entries(C).find(([, v]) => v === s)![0].replace(/_/g, ' ').replace(/^./, c => c.toUpperCase()) }))]} />
        <Select label="Name check" value={nameF} onChange={e => setNameF(e.target.value)} options={[{ value: '', label: 'All results' }, { value: String(NAME_CHECK.match), label: 'Match' }, { value: String(NAME_CHECK.override), label: 'Accepted with a reason' }, { value: 'undecided', label: 'Not decided' }, { value: 'none', label: 'No numbers yet' }]} />
        <Select label="Enrolled by" value={byF} onChange={e => setByF(e.target.value)} options={[{ value: '', label: 'Anyone' }, { value: 'self', label: 'Self' }, { value: 'other', label: 'A supervisor or admin' }]} />
      </FilterBand>
      <Body answer={counts.status === 'ready' ? `${n(C.submitted)} ${n(C.submitted) === 1 ? 'case waits' : 'cases wait'} for review. ${needs} ${needs === 1 ? 'has' : 'have'} a name check that needs your decision.` : undefined}>
        <Card title="Onboarding cases" subtitle={`Every open case sits in one of four states: ${n(C.submitted)} waiting, ${n(C.sent_back)} sent back, ${n(C.approved)} approved with the gate not met, ${n(C.gate_met)} gate met, ${open} in all. Name check needs you is part of the waiting count.`}>
          <Status status={counts.status} error={counts.error} onRetry={counts.reload}>
            <div className="cc-tiles">{tiles.map(k => <StatTile key={k.label} label={k.label} value={k.value} unit="cases" sub={k.sub} />)}</div>
            {n(C.approved) ? <p className="cc-item__why">{n(C.approved)} approved but not yet assignable. <a href="#/onboarding-review" onClick={e => { e.preventDefault(); setStateF(String(C.approved)); }}>Show them</a></p> : null}
          </Status>
        </Card>

        <Card title="Review queue" subtitle={`Showing ${rows.length} of ${open} open cases. Waiting cases first: name-check decisions, then the rest, oldest first within each. Pick a name to open its case.`}>
          <DataTable status={list.status} error={list.error} onRetry={list.reload} hasMore={list.hasMore} loadingMore={list.loadingMore} onMore={list.loadMore} rows={rows} rowKey={r => r.case_id}
            emptyTitle="No cases to review" emptyText="Cases appear here when an enroller submits them."
            columns={[
              { key: 'staff', label: 'Staff', min: 140, flex: 2, render: r => <span className="rv-staff"><a href="#/onboarding-review" onClick={e => { e.preventDefault(); setSel(r.case_id); }}>{r.display_name}</a></span> },
              { key: 'code', label: 'Employee code', min: 110, render: r => r.employee_code },
              { key: 'branch', label: 'Branch', min: 120, flex: 1, render: r => r.branch_name ?? 'None' },
              { key: 'by', label: 'Enrolled by', min: 110, render: byWho },
              { key: 'sent', label: 'Submitted', unit: 'date', min: 90, render: r => fmtAt(r.submitted_at) },
              { key: 'done', label: 'Progress', unit: '%', min: 150, flex: 1, render: r => <Meter value={r.onboarding_progress} max={100} tone={r.onboarding_progress >= 100 ? 'success' : 'accent'} label={r.onboarding_progress + '%'} /> },
              { key: 'name', label: 'Name check', min: 130, render: r => !r.identifier_recorded ? <Badge tone="neutral" dot>No numbers yet</Badge> : <Badge tone={NC_TONE(r.name_check_result)} dot>{NC_WORD(r.name_check_result)}</Badge> },
              { key: 'state', label: 'State', min: 150, render: r => <StateBadge code={r.state} /> },
            ]} />
        </Card>

        {row && d ? (<>
          {d.state === C.approved && openItems.length ? <Alert tone="warning" title={`${row.display_name} is approved but cannot be assigned yet`}>Still open: {openItems.map(g => PRESS[g.key] ? `${g.item} (${PRESS[g.key]})` : g.item).join('; ')}. The person does not appear on Assignments until these are done. See Deploy gate below.</Alert> : null}
          <div className="cc-split">
            <div className="cc-left">
              <Card title={`${row.display_name}: name across sources`} subtitle={`Enrolled by ${byWho(row)}, submitted ${fmtAt(row.submitted_at)}. You compare the names; nothing is decided for you.`}>
                <div className="rv-match">
                  <div className="rv-src"><p className="rv-src__label">Profile, as enrolled</p><p className="rv-src__name">{d.legal_name}</p><Badge tone="neutral">Reference</Badge></div>
                  {pairs.map(p => (
                    <div key={p.src} className="rv-src">
                      <p className="rv-src__label">Name on the {p.src === 1 ? 'PAN' : 'bank account'}</p>
                      <p className="rv-src__name">{p.name}</p>
                      {p.check ? <Badge tone={CHECK_TONE(p.check.state)} dot>{CHECK_WORD(p.check.state)}</Badge> : null}
                    </div>
                  ))}
                  {!id ? <div className="rv-src"><p className="rv-src__label">PAN and bank account</p><p className="rv-src__name">Not typed yet</p><Badge tone="neutral">Waiting</Badge></div> : null}
                </div>
                <p className="rv-rule">{id ? `Your decision: ${NC_WORD(d.name_check_result)}.${id.name_check_reason ? ' Reason on file: ' + id.name_check_reason : ''} A near-match never passes on its own: record a match, or accept the difference with a reason.` : 'The enroller types the PAN number, the name on it, the account number, IFSC and the name on the account. Nothing can be checked before that.'}</p>
              </Card>
              <Card title="PAN and bank account" subtitle="The numbers as typed. You compare each with its paper, then mark it checked. The check keeps only the last four characters. Reading the numbers is logged.">
                <Status status={ident.status} error={ident.error} onRetry={ident.reload} empty={!d.identifier_recorded} emptyTitle="Numbers not typed yet" emptyText="They appear here once the enroller has typed them.">
                  <DataTable rows={pairs} rowKey={p => String(p.src)}
                    columns={[
                      { key: 'item', label: 'Item', min: 110, render: p => <span className="cc-num-strong">{p.item}</span> },
                      { key: 'number', label: 'Number', min: 190, flex: 2, render: p => p.number },
                      { key: 'name', label: 'Name on it', min: 130, flex: 1, render: p => p.name },
                      { key: 'state', label: 'State', min: 130, render: p => (p.check ? <Badge tone={CHECK_TONE(p.check.state)} dot>{CHECK_WORD(p.check.state)}</Badge> : <Badge tone="neutral">No check</Badge>) },
                      { key: 'act', label: 'Action', min: 270, render: p => p.check?.state === K.requested
                        ? <span className="rv-acts"><Button variant="secondary" size="sm" icon="check" disabled={busy} onClick={() => markChecked({ kyc_check_id: p.check!.kyc_check_id, source: p.src })}>Checked by me</Button><Button variant="ghost" size="sm" icon="x" disabled={busy} onClick={() => setFailing({ id: p.check!.kyc_check_id, source: p.src })}>Failed</Button></span>
                        : <span className="cc-item__why">{p.check ? 'Done' : 'Waiting'}</span> },
                    ]} />
                </Status>
              </Card>
              <Card title="Documents" subtitle={`${d.documents.length} items. The photo, the bank proof and the PAN card are the papers. Only a masked number and a verified flag are stored, never a raw ID number.`}>
                <DataTable rows={docRows} rowKey={x => x.id} emptyTitle="No documents captured"
                  columns={[
                    { key: 'item', label: 'Item', min: 130, flex: 2, render: x => <span className="cc-num-strong">{x.item}</span> },
                    { key: 'masked', label: 'Stored as', min: 120, flex: 1, render: x => x.stored },
                    { key: 'state', label: 'State', min: 130, render: x => <><StateBadge code={x.state} />{verdicts[x.id] ? <span className="cc-item__why"> then {verdicts[x.id]}</span> : null}</> },
                    { key: 'act', label: 'Action', min: 230, render: x => (
                      <span className="rv-acts">
                        {x.decidable && waiting
                          ? <><Button variant="secondary" size="sm" icon="check" onClick={() => setVerdicts({ ...verdicts, [x.id]: 'accept' })}>Accept</Button><Button variant="ghost" size="sm" icon="x" onClick={() => setVerdicts({ ...verdicts, [x.id]: 'reject' })}>Reject</Button><IconButton icon="eye" size="sm" label={'View ' + x.item} disabled={!x.url} onClick={() => window.open(x.url!, '_blank', 'noopener')} /></>
                          : <Button variant="ghost" size="sm" icon="eye" disabled={!x.url} title={x.url ? undefined : 'No file link: the file store is not set up'} onClick={() => window.open(x.url!, '_blank', 'noopener')}>View</Button>}
                      </span>) },
                  ]} />
                {Object.keys(verdicts).length ? <p className="cc-item__why">Accept and Reject are saved with your decision below.</p> : null}
              </Card>
              <Card title="Deploy gate" subtitle={`${row.display_name} cannot be assigned to a post until all ${gate.length} items are done.`}>
                <Meter value={done} max={gate.length} label="Gate items done" />
                <p className="cc-item__why">{done} of {gate.length}{d.gate_result ? `. Server gate: ${d.gate_result.met ? 'met' : 'missing ' + d.gate_result.missing.map(m => GATE_LABEL[m] ?? m).join(', ')}.` : ''}</p>
                <ul className="cc-list">
                  {gate.map(g => (
                    <li key={g.key}>
                      <span className="cc-list__icon" data-done={g.done ? 'true' : 'false'}><Icon name={g.done ? 'circle-check' : 'circle'} size={18} /></span>
                      <span><p className="cc-item__title">{g.item}</p><p className="cc-item__why">{g.why}</p></span>
                      <Badge tone={g.done ? 'success' : 'neutral'}>{g.done ? 'Done' : 'Open'}</Badge>
                    </li>
                  ))}
                </ul>
                {d.face_template?.state === FACE_TEMPLATE_STATE.enrolling ? (
                  <div className="rv-form">
                    <hr className="rv-sep" />
                    <p className="rv-group__label">Face reference</p>
                    {d.face_image_url ? <img src={d.face_image_url} alt={`Face photo of ${row.display_name}`} style={{ maxWidth: 220, borderRadius: 'var(--radius-card)' }} /> : <p className="cc-item__why">No photo link: the file store is not set up, so there is nothing to look at and the photo cannot be accepted.</p>}
                    <p className="cc-item__why">No automatic face match runs. Approving the case does not accept this photo. Check it is a clear face of the right person, then accept it. After that, every punch waits for a supervisor to compare the punch photo with this one.</p>
                    <Input label="Note (optional)" value={faceReason} onChange={e => setFaceReason(e.target.value)} />
                    <div className="rv-btns"><Button variant="primary" block icon="scan-face" disabled={busy || !d.face_image_url} title={d.face_image_url ? undefined : 'No photo to look at, so it cannot be accepted'} onClick={acceptFace}>Accept this photo as the face reference</Button></div>
                  </div>) : null}
              </Card>
            </div>

            <div className="cc-side">
              <Card title="Case record" subtitle={`${row.display_name}, ${row.employee_code}${row.branch_name ? ', ' + row.branch_name : ''}.`}>
                <dl className="rv-kv">
                  <dt>Enrolled by</dt><dd>{byWho(row)}</dd>
                  <dt>Submitted</dt><dd>{fmtAt(d.submitted_at)}</dd>
                  <dt>Case state</dt><dd><StateBadge code={d.state} /></dd>
                  <dt>Device</dt><dd>{staff.data?.devices[0] ? `${staff.data.devices[0].model ?? 'Phone'}, app ${staff.data.devices[0].app_version}` : 'None yet'}</dd>
                  <dt>Data consent</dt><dd>{consentText(CONSENT_PURPOSE.identity_check)}</dd>
                  <dt>Face consent</dt><dd>{consentText(CONSENT_PURPOSE.face_match)}</dd>
                  <dt>Location consent</dt><dd>{consentText(CONSENT_PURPOSE.location_trail)}</dd>
                  <dt>Face reference</dt><dd>{d.face_template ? (d.face_template.state === FACE_TEMPLATE_STATE.enrolling ? 'Photo waiting for a reviewer' : <StateBadge code={d.face_template.state} />) : 'None'}</dd>
                  <dt>PAN and bank</dt><dd>{d.identifier_recorded ? 'Typed' : 'Not typed yet'}</dd>
                  <dt>Name check</dt><dd>{NC_WORD(d.name_check_result)}</dd>
                  <dt>Progress</dt><dd>{d.onboarding_progress}%</dd>
                </dl>
                <div className="rv-linkrow"><a href="#/users">Open staff record</a></div>
              </Card>
              <Card title="Decision" subtitle="Approve sets the first field role. Send back returns the case to the enroller. Reject closes it.">
                <div className="rv-form">
                  {!waiting ? <Alert tone="info" title="Not waiting for review">Only a submitted case can be approved, sent back or rejected. This case is <StateBadge code={d.state} />.</Alert> : null}
                  {d.identifier_recorded ? <>
                    <div className="rv-group" role="radiogroup" aria-label="Name check decision">
                      <p className="rv-group__label">Name check decision</p>
                      <Radio name="nc" label="The names match the record" hint="Saved as a match." checked={ncPick === 'match'} onChange={() => setNcPick('match')} />
                      <Radio name="nc" label="Accept as the same person" hint="Needs the reason below." checked={ncPick === 'override'} onChange={() => setNcPick('override')} />
                    </div>
                    {ncPick === 'override' ? <Input label="Reason for the name check decision" placeholder="Why the difference is the same person" hint="Required." multiline rows={2} value={ncReason} onChange={e => setNcReason(e.target.value)} /> : null}
                    <div className="rv-btns"><Button variant="secondary" block icon="scale" disabled={busy || (d.state !== C.submitted && d.state !== C.approved) || (ncPick === 'override' && !ncReason.trim())} onClick={nameCheck}>Save name check decision</Button></div>
                  </> : <><p className="rv-group__label">Name check decision</p><p className="cc-item__why">The numbers are not typed yet, so there is nothing to compare.</p></>}
                  <hr className="rv-sep" />
                  <Select label="Role" value={chosen?.role_id ?? ''} onChange={e => setRoleRef(e.target.value)} options={fieldRoles.length ? fieldRoles.map(r => ({ value: r.role_id, label: r.name.charAt(0).toUpperCase() + r.name.slice(1) })) : [{ value: '', label: 'No field role' }]} />
                  <div className="rv-group" role="radiogroup" aria-label="Role type">
                    <p className="rv-group__label">Role type (set by the role)</p>
                    <Radio name="rt" label="Post-bound" checked={chosen?.role_type === 1} readOnly onChange={() => {}} disabled />
                    <Radio name="rt" label="Mobile" checked={chosen?.role_type === 2} readOnly onChange={() => {}} disabled />
                  </div>
                  <Input label="Approval reason" placeholder="Why this record is approved" value={apReason} onChange={e => setApReason(e.target.value)} />
                  <div className="rv-btns"><Button variant="primary" block icon="check" disabled={busy || !waiting || !chosen || !apReason.trim()} onClick={() => decide('approve')}>Approve</Button></div>
                  {waiting && openItems.length ? <Alert tone="warning">Still open: {openItems.map(g => g.item).join(', ')}. You can approve now, but the person cannot be assigned until these are done.</Alert> : null}
                  <p className="cc-item__why">Approve opens once a field role is picked and a reason is written. The server refuses it for your own record, or while the photo, the bank proof, the PAN card or the typed numbers are missing. The checks and the name check may follow.</p>
                  <hr className="rv-sep" />
                  <Select label="Send-back or reject reason" value={why} onChange={e => setWhy(e.target.value)} options={[{ value: '', label: 'Pick a reason' }, ...REASONS]} />
                  <Input label="Note to the enroller" placeholder="What to retake or fix" value={note} onChange={e => setNote(e.target.value)} />
                  <div className="rv-btns">
                    <Button variant="secondary" block icon="undo-2" disabled={busy || !waiting || !why} onClick={() => decide('send_back')}>Send back</Button>
                    <Button variant="ghost" block icon="x" disabled={busy || !waiting || !why} onClick={() => decide('reject')}>Reject case</Button>
                  </div>
                  {err ? <Alert tone="danger">{errorMessage(err)}</Alert> : null}
                  {ok ? <Alert tone="success">{ok}</Alert> : null}
                  <p className="cc-item__why">Send back and reject need a reason.</p>
                </div>
              </Card>
            </div>
          </div></>
        ) : detail.status === 'error' ? <Alert tone="danger" title="Could not open the case">{errorMessage(detail.error)}</Alert> : null}

        <ConfirmDialog open={!!failing} danger title={`Mark the ${failing ? SRC_WORD[failing.source] : ''} as failed`} body="The number or the paper does not hold up. The case stays blocked until it is typed again." confirmLabel="Mark failed"
          onCancel={() => setFailing(null)} onConfirm={async r => { await api.post(`/v1/kyc-checks/${failing!.id}/review`, { decision: 'failed', reason_text: r } satisfies KycReviewBody); setFailing(null); refresh(); }} />

        <Foot
          items={[
            { term: 'Onboarding case', definition: 'The enrolment file for one staff member: what was captured, what was checked, who decided, and whether the deploy gate is met.' },
            { term: 'Progress', definition: 'Share of the checklist done: consent, photo, bank proof, PAN card, typed numbers, the two checks, the name check and the face reference.' },
            { term: 'PAN and bank check', definition: 'You compare the typed PAN and bank account with their papers and mark each one checked, or failed with a reason. No outside service is called.' },
            { term: 'Name check', definition: 'You compare the name on the PAN, the name on the bank account and the record. Record a match, or accept a difference with a reason.' },
            { term: 'Sent back', definition: 'Returned to the enroller with a reason. The case comes back here when it is submitted again.' },
            { term: 'Rejected', definition: 'Not accepted. The case closes with a reason and the person cannot be assigned.' },
            { term: 'Deploy gate', definition: 'Approved, a role set, consent given, both numbers typed and checked, the name check decided and the face reference active. Until then the assignment planner refuses this person.' },
          ]}
          notes="Waiting for review, sent back, approved with gate not met, and gate met do not overlap. Name check needs you is counted over the rows loaded and is part of waiting for review. Rejected cases leave the open count. The face service is not wired, so every check-in waits for a supervisor."
          sources="Screen ADM-14 (S39) in SCREEN-LIST.md. Routes E13, E88, E75, E60, E14, E118 to E121. States from ENTITY-MODEL.md 4.23 to 4.26." />
      </Body>
    </Scope>
  );
}
