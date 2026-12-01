// SUP-02 Exception queue and fix, web layout of design/v2/SUP-02-exception-queue.html. Reads E16 (paged), E17 per card (with the staff card), E109 (waiting corrections) and E117 (people to reassign to). Writes E18 and E19 with a reason on every decision.
import { Fragment, useRef, useState, type ReactNode } from 'react';
import { api, ApiError, errorMessage, uuidv7 } from '@/api';
import { queueActionsFor } from '@backend/modules/dayledger/queue/actions';
import { ATTENDANCE_EVENT_STATE as EV, CHECK_REASON, CORRECTION_KIND as CK, CORRECTION_STATE as CS, EXCEPTION_ITEM_STATE as EXC, EXCEPTION_KIND as K } from '@backend/shared/state-codes';
import type { AssigneeRow, CorrectionDecisionBody, CorrectionQueueRow, ExceptionDetail, ExceptionItem, ExceptionList, Page, QueueAction, ResolveBody, ResolveResponse, StaffCardView } from '@backend/shared/wire';
import { Alert, Badge, Body, Button, Card, FilterBand, Foot, Icon, Input, Note, PageHead, Select, Status, StateBadge, usePaged, useAsync } from '@/ui';
import { exportCsv } from './w1/kit';
import { EXC_KIND_LABEL, NO_SCOPE, dayLine, fmtHM, localDate, localToInstant, telHref, tzOf, useDir, useNudge, type Dir } from './w3/lib';
import { ScopeSelects, plural, useNow } from './w3/parts';
import './w3/w3.css';

const OPEN: number[] = [EXC.raised, EXC.open, EXC.escalated];
const GEO = new Set<number>([CHECK_REASON.geo_outside, CHECK_REASON.geo_low_trust, CHECK_REASON.geo_bad_trust, CHECK_REASON.geo_missing]);
type Ev = Record<string, unknown>;
/** E17 carries the staff card; wire.ts ExceptionDetail does not declare it yet. */
type Detail = ExceptionDetail;
const CORR_WORD: Record<number, string> = { [CK.add_missed_in]: 'add a missed check-in', [CK.add_missed_out]: 'add a missed check-out', [CK.change_time]: 'change a punch time', [CK.approve_failed_check]: 'approve a failed check', [CK.void]: 'void a punch' };
/** Plain words for the check reasons a held punch carries (the server sends the numbers). */
const CHECK_WORD: Record<number, string> = {
  [CHECK_REASON.geo_outside]: 'the punch was outside the post area', [CHECK_REASON.geo_low_trust]: 'the position was not accurate enough', [CHECK_REASON.geo_bad_trust]: 'the position looked unreliable',
  [CHECK_REASON.geo_missing]: 'no position was sent', [CHECK_REASON.device_flagged]: 'the phone was flagged', [CHECK_REASON.face_fail]: 'the face did not match',
  [CHECK_REASON.face_unavailable_required]: 'the face check could not run, so a person compares the photo', [CHECK_REASON.clock_skew]: 'the phone clock differs from the server',
  [CHECK_REASON.off_plan]: 'the person is not planned at this post', [CHECK_REASON.staff_not_active]: 'the person is not active', [CHECK_REASON.settings_missing]: 'a setting the check reads was missing',
};
const DIR_WORD: Record<number, string> = { 1: 'Check-in', 2: 'Check-out', 3: 'Break start', 4: 'Break end' };
const num = (v: unknown) => (typeof v === 'number' ? v : null);

/** The mock's four kinds, told apart from the server's: a failed check is a face failure or a location failure by its check reasons. */
function kindLabel(it: ExceptionItem, ev: Ev | null): string {
  if (it.kind === K.failed_check) { const r = (ev?.check_reasons as number[] | undefined) ?? []; if (r.includes(CHECK_REASON.settings_missing)) return 'Settings were missing'; if (r.some(x => GEO.has(x)) && !r.includes(CHECK_REASON.face_fail)) return 'Outside post area'; if (r.length) return 'Failed face check'; }
  return EXC_KIND_LABEL[it.kind] ?? 'Exception';
}
const MEANS: Record<number, string> = {
  [K.late_login]: 'After the call, pick the outcome. Approve closes the item with that outcome ("Coming" keeps it open with a later due time). Fix enters the check-in time as a new entry. Reject dismisses an item raised in error. Each adds an entry with the reason.',
  [K.missed_punch]: 'Fix enters the missing check-out time as a new entry; the original punch stays. Reject dismisses the item. Each adds an entry with the reason.',
  [K.geo_exit]: 'Reject dismisses the item, for example when the person was sent away on a task. Escalate hands it to the next level. Each adds an entry with the reason. The location trail stays.',
  [K.failed_check]: 'Approve accepts the punch. Reject declines it. Fix records a corrected time on an accepted punch. Each adds a decision entry with the reason; the original punch stays.',
};
const MEANS_OTHER = 'This kind can be dismissed with a reason. The original entry stays in the history.';

/** Reassign: E18 `reassign` to an active supervisor in scope (E117, open to every role that works the queue). */
function Reassign({ it, reason, onDone }: { it: ExceptionItem; reason: string; onDone: () => void }) {
  const list = useAsync(() => api.get<{ items: AssigneeRow[] }>('/v1/exceptions/assignees'), []);
  const [to, setTo] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState<unknown>(null);
  const opts = (list.data?.items ?? []).map(a => ({ value: a.staff_ref, label: `${a.display_name}, ${a.employee_code}` }));
  const go = async () => { setBusy(true); setErr(null); try { await api.post(`/v1/exceptions/${it.exception_id}/resolve`, { action: 'reassign', reason_text: reason.trim(), assigned_to: to } satisfies ResolveBody, { key: uuidv7() }); onDone(); } catch (e) { setErr(e); } finally { setBusy(false); } };
  return (
    <div className="sup-body">
      {list.status === 'error' ? <Alert tone="danger">{errorMessage(list.error)}</Alert> : <Select label="Hand this item to" value={to} onChange={e => setTo(e.target.value)} options={[{ value: '', label: 'Pick a person' }, ...opts]} hint="Needs the reason typed above" />}
      {err ? <Alert tone="danger">{errorMessage(err)}</Alert> : null}
      <Button variant="secondary" icon="user-round-cog" disabled={busy || !to || !reason.trim()} onClick={() => void go()}>Reassign</Button>
    </div>);
}

function Item({ it, dir, corr, onDone }: { it: ExceptionItem; dir: Dir | null; corr: CorrectionQueueRow | undefined; onDone: () => void }) {
  const tz = dir?.branch.get(it.branch_ref ?? '')?.time_zone;
  const det = useAsync(() => api.get<Detail>(`/v1/exceptions/${it.exception_id}`), [it.exception_id]);
  const card = det.data?.staff_card ?? null;
  const who = card?.display_name ?? 'Staff member';
  const [reassigning, setReassigning] = useState(false);
  const ev = (det.data?.event ?? null) as Ev | null;
  const open = OPEN.includes(it.state);
  const allowed: QueueAction[] = queueActionsFor(it.kind);
  const [fixing, setFixing] = useState(false);
  const [fixTime, setFixTime] = useState('');
  const [outcome, setOutcome] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [showHist, setShowHist] = useState(false);
  const key = useRef<string | null>(null);

  const post = it.post_ref ? dir?.post.get(it.post_ref) : undefined;
  const sched = it.schedule_ref ? dir?.schedule.get(it.schedule_ref) : undefined;
  const raised = new Date(it.raised_at);
  const today = localDate(new Date(), tz);
  const shiftTxt = sched ? `${sched.name}, ${sched.start_time} to ${sched.end_time}, ${localDate(raised, tz) === today ? 'today' : dayLine(raised, tz)}` : 'No schedule';
  const evState = num(ev?.state);
  const label = kindLabel(it, ev);

  // evidence rows (label, value, flag). Only what the server returned; a missing fact is said so.
  const reasons = (ev?.check_reasons as number[] | undefined) ?? [];
  const rows: Array<[string, ReactNode, boolean?]> = [];
  if (it.kind === K.late_login) {
    const start = sched ? localToInstant(localDate(raised, tz), sched.start_time, tz) : null;
    rows.push(['Time', start ? `No check-in yet. ${Math.max(0, Math.round((Date.now() - Date.parse(start)) / 60000))} min past shift start` : 'No check-in yet', true], ['Location', 'No position: no punch received'], ['Source', 'Raised by the system at the late threshold']);
  } else if (it.kind === K.missed_punch) {
    rows.push(['Time', 'A check-in with no check-out after the shift ended', true], ['Source', 'Raised by the system when the shift ended']);
  } else if (it.kind === K.geo_exit) {
    const x = it.exit;   // the server's own reading of the exit (R10), the same one the alert rule used
    const dayLink = it.staff_ref ? <a href={`#/staff-day/${it.staff_ref}?date=${localDate(new Date(x?.left_at ?? it.raised_at), tz)}`}>Open the day and trail</a> : null;
    rows.push(['Time', x ? `Left the post area at ${fmtHM(x.left_at, tz)}, ${x.max_distance_m} m away. ${x.still_out ? 'Still out.' : x.returned_at ? `Back at ${fmtHM(x.returned_at, tz)}.` : ''}` : `Left the post area, raised ${fmtHM(it.raised_at, tz)}. The trail points are no longer stored, so the details are not available.`, true], ['Location', dayLink ?? 'Several location points in a row were outside the post area'], ['Source', 'Raised by the system from the location trail']);
  } else if (ev) {
    const at = typeof ev.effective_at === 'string' ? ev.effective_at : null;
    const st = sched && at ? Math.round((Date.parse(at) - Date.parse(localToInstant(localDate(new Date(at), tz), sched.start_time, tz) ?? at)) / 60000) : null;
    const dirn = it.direction ?? num(ev.direction) ?? 1;   // E16 item direction, else the event's own: 1 in, 2 out, 3 break start, 4 break end
    rows.push(['Time', `${DIR_WORD[dirn] ?? 'Check-in'} ${fmtHM(at, tz)}${st === null || dirn !== 1 ? '' : st < 0 ? `, ${-st} min before start` : `, ${st} min after start`}`]);
    const dist = num(ev.geo_distance_m), rad = num(ev.geo_radius_m);
    rows.push(['Location', ev.geo_inside === true ? `Inside the post area${dist !== null ? `. ${dist} m from the centre, radius ${rad} m` : ''}` : dist !== null ? `Outside the post area. ${dist} m from the centre, radius ${rad} m` : 'No position was sent with this punch', ev.geo_inside !== true]);
    rows.push(['Face check', reasons.includes(CHECK_REASON.face_fail) ? 'Did not match the enrolled face' : reasons.includes(CHECK_REASON.face_unavailable_required) ? 'Could not run' : num(ev.face_score) !== null ? 'Matched' : 'Not used for this punch', reasons.includes(CHECK_REASON.face_fail) || reasons.includes(CHECK_REASON.face_unavailable_required)]);
    rows.push(['Phone clock', ev.clock_skew ? 'Phone clock differs from the server' : 'Matches the server', ev.clock_skew === true]);
    rows.push(['Source', `Held at the punch: ${reasons.length ? reasons.map(n => CHECK_WORD[n] ?? `check ${n}`).join('; ') : 'no check reason'}`]);
  } else rows.push(['Source', `${label}. The source record is not returned for this kind.`]);
  if (card) rows.push(['Device', card.device ? (card.device.new_phone ? `New phone, not yet registered${card.device.last_seen_at ? `. Seen ${fmtHM(card.device.last_seen_at, tz)}` : ''}` : `Registered phone${card.device.last_seen_at ? `, last seen ${localDate(new Date(card.device.last_seen_at), tz) === today ? 'today' : localDate(new Date(card.device.last_seen_at), tz)} ${fmtHM(card.device.last_seen_at, tz)}` : ', not seen yet'}`) : 'No phone registered', !!card.device?.new_phone]);
  if (corr) rows.push(['Request', `${who} asked to ${CORR_WORD[corr.kind] ?? 'correct a punch'}${corr.proposed_value?.effective_at ? ` at ${fmtHM(corr.proposed_value.effective_at, tz)}` : ''}. Their reason: ${corr.reason_text || 'not given'}`]);
  if (it.assigned_to) rows.push(['Assigned to', it.assigned_to === api.store.get()?.staff_ref ? 'You' : det.data?.assigned_to_name ?? 'Another supervisor']);   // the name comes with E17
  rows.push(['Raised', `${fmtHM(it.raised_at, tz)}${it.due_by ? `, due by ${fmtHM(it.due_by, tz)}` : ''}`]);

  // action plan: which server action each button sends
  const viaCorr = !!corr && (it.kind === K.missed_punch || it.kind === K.late_sync_after_close);   // the worker's own request is decided with E19
  const approve: QueueAction | null = it.kind === K.failed_check ? 'approve_event' : it.kind === K.late_login ? ({ coming: 'mark_coming', excused: 'mark_excused', absent: 'mark_absent' } as Record<string, QueueAction>)[outcome] ?? null : null;
  const reject: QueueAction = it.kind === K.failed_check ? 'decline_event' : 'dismiss';
  const canFix = allowed.includes('apply_correction');   // a held punch is declined and a new one accepted (kind 3); a late item takes a missed check-in (kind 1)
  const fixWhy = canFix ? undefined : 'The server has no correction for this kind';
  const lateNeedsOutcome = it.kind === K.late_login && !outcome;

  const decide = async (decision: CorrectionDecisionBody['decision']) => {
    if (!corr) return; setBusy(true); setErr(null);
    const k = (key.current ??= uuidv7());
    try { await api.post(`/v1/corrections/${corr.correction_id}/decision`, { decision, reason_text: reason.trim() } satisfies CorrectionDecisionBody, { key: k }); key.current = null; onDone(); }
    catch (e) { if (!(e instanceof ApiError) || e.code !== 'network') key.current = null; setErr(e); } finally { setBusy(false); }
  };
  const send = async (action: QueueAction, correction?: ResolveBody['correction']) => {
    setBusy(true); setErr(null);
    const k = (key.current ??= uuidv7());
    try {
      await api.post<ResolveResponse>(`/v1/exceptions/${it.exception_id}/resolve`, { action, reason_text: reason.trim(), ...(correction ? { correction } : {}) } satisfies ResolveBody, { key: k });
      key.current = null; onDone();
    } catch (e) { if (!(e instanceof ApiError) || e.code !== 'network') key.current = null; setErr(e); } finally { setBusy(false); }
  };
  const fix = () => {
    // a missed check-out is typed against the day the item was raised (rolls back a day when later than the raise); a late check-in is typed for today
    const base = it.kind === K.missed_punch ? localDate(raised, tz) : it.kind === K.late_login ? localDate(new Date(), tz) : localDate(new Date(String(ev?.effective_at ?? it.raised_at)), tz);
    let at = localToInstant(base, fixTime, tz);
    if (!at) { setErr(new Error('Enter the time as hh:mm, 24 hour.')); return; }
    if (it.kind === K.missed_punch && Date.parse(at) > raised.getTime()) at = new Date(Date.parse(at) - 86_400_000).toISOString();
    if (it.kind !== K.missed_punch && Date.parse(at) > Date.now()) { setErr(new Error('That time is later than now. A check-in cannot be entered for the future. Type a time that has already passed.')); return; }   // never moved to yesterday on its own
    return send('apply_correction', it.kind === K.missed_punch
      ? { kind: CK.add_missed_out, proposed_value: { effective_at: at, post_ref: it.post_ref ?? undefined, schedule_ref: it.schedule_ref ?? undefined } }
      : it.kind === K.late_login ? { kind: CK.add_missed_in, proposed_value: { effective_at: at } }   // post and shift come from the item
      : { kind: CK.change_time, proposed_value: { effective_at: at } });
  };
  const noReason = reason.trim() === '';
  const hist = (det.data?.history ?? []) as Array<{ seq: number; at: string; actor_role: string; reason_text: string | null; from_state: number | null; to_state: number | null }>;
  const selfie = det.data?.selfie_url;

  return (
    <Card title={who} subtitle={`${post ? `${post.branch_name}, ${post.name}` : 'Unknown post'}. ${shiftTxt}`} actions={open ? <Badge tone="danger" dot>{label}</Badge> : <StateBadge code={it.state} />}>
      <div className="sup-body">
        <Status status={det.status} error={det.error} onRetry={det.reload}>
          <dl className="sup-kv">{rows.map(([t, v, flag]) => <Fragment key={t}><dt>{t}</dt><dd className={flag ? 'is-flag' : undefined}>{v}</dd></Fragment>)}</dl>
        </Status>
        {it.kind === K.failed_check ? (
          <div className="sup-photos">
            <div className="sup-photo">{selfie ? <img src={selfie} alt="Check-in photo" /> : <><Icon name="camera-off" size={20} /><span>No check-in photo</span></>}</div>
            <div className="sup-photo">{card?.face.image_url ? <img src={card.face.image_url} alt="Enrolled face" /> : <><Icon name="scan-face" size={20} /><span>{card?.face.enrolled ? 'Enrolled face: no image file' : 'No enrolled face'}</span></>}</div>
          </div>) : null}
        {open && it.kind === K.late_login ? <Select label="Outcome after the call" value={outcome} onChange={e => setOutcome(e.target.value)} options={[{ value: '', label: 'Pick after the call' }, { value: 'coming', label: 'Coming' }, { value: 'excused', label: 'Excused' }, { value: 'absent', label: 'Absent' }]} /> : null}
        {open && fixing ? <Input label={it.kind === K.missed_punch ? 'Corrected check-out time' : it.kind === K.late_login ? 'Check-in time to add' : 'Corrected punch time'} inputMode="numeric" placeholder="hh:mm, 24 hour" value={fixTime} onChange={e => setFixTime(e.target.value)} hint="Saved as a new entry. The original stays in the history." /> : null}
        {open ? <>
          <Input label="Reason" placeholder="Needed for any decision" value={reason} onChange={e => setReason(e.target.value)} />
          {err ? <Alert tone="danger">{errorMessage(err)}</Alert> : null}
          <div className="sup-acts">
            {it.kind === K.geo_exit ? null : <Button variant="success" icon="check" disabled={busy || noReason || (!viaCorr && (!approve || !allowed.includes(approve)))} title={!approve ? (lateNeedsOutcome ? 'Pick an outcome first' : 'The server has no approve for this kind') : undefined} onClick={() => (viaCorr ? void decide('approve') : approve && void send(approve))}>Approve</Button>}
            {it.kind === K.geo_exit ? null : <Button variant="secondary" icon="pen-line" aria-pressed={fixing} disabled={busy || !canFix} title={fixWhy} onClick={() => { if (fixing && !noReason && fixTime) void fix(); else setFixing(f => !f); }}>{fixing ? 'Save fix' : 'Fix'}</Button>}
            {it.kind === K.geo_exit ? <Button variant="secondary" icon="arrow-up" disabled={busy || noReason || !allowed.includes('escalate')} onClick={() => void send('escalate')}>Escalate</Button> : null}
            <Button variant="secondary" icon="x" disabled={busy || noReason || (!viaCorr && !allowed.includes(reject))} onClick={() => (viaCorr ? void decide('reject') : void send(reject))}>Reject</Button>
          </div>
          <p className="sup-means">{MEANS[it.kind] ?? MEANS_OTHER}</p>
        </> : <p className="sup-means">{det.data?.exception.resolution_note ? `Closed with the note: ${det.data.exception.resolution_note}` : 'This item is closed.'}</p>}
        <div className="sup-foot"><span>Raised {fmtHM(it.raised_at, tz)}</span>{open && allowed.includes('reassign') ? <a href="#reassign" onClick={e => { e.preventDefault(); setReassigning(r => !r); }}>{reassigning ? 'Cancel reassign' : 'Reassign'}</a> : null}{telHref(card?.phone) ? <a href={telHref(card?.phone)!}>Call</a> : null}<a href="#history" onClick={e => { e.preventDefault(); setShowHist(h => !h); }}>{showHist ? 'Hide history' : 'See history'}</a></div>
        {reassigning && open ? <Reassign it={it} reason={reason} onDone={onDone} /> : null}
        {showHist ? <ul className="cc-list">{hist.length ? hist.map(h => <li key={h.seq}><p className="cc-item__title">{h.from_state ? <><StateBadge code={h.from_state} /> to </> : 'Raised as '}{h.to_state ? <StateBadge code={h.to_state} /> : null}</p><p className="cc-item__why">{fmtHM(h.at, tz)}, {h.actor_role}{h.reason_text ? `. ${h.reason_text}` : ''}</p></li>) : <li><p className="cc-item__why">No history rows yet.</p></li>}</ul> : null}
      </div>
    </Card>
  );
}

/** A waiting correction a worker asked for with no open exception beside it (E109). Decided with E19 and a reason. */
function CorrectionCard({ c, tz, onDone }: { c: CorrectionQueueRow; tz?: string; onDone: () => void }) {
  const [reason, setReason] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState<unknown>(null);
  const key = useRef<string | null>(null);
  const go = async (decision: CorrectionDecisionBody['decision']) => {
    setBusy(true); setErr(null); const k = (key.current ??= uuidv7());
    try { await api.post(`/v1/corrections/${c.correction_id}/decision`, { decision, reason_text: reason.trim() } satisfies CorrectionDecisionBody, { key: k }); key.current = null; onDone(); }
    catch (e) { if (!(e instanceof ApiError) || e.code !== 'network') key.current = null; setErr(e); } finally { setBusy(false); }
  };
  return (
    <Card title={c.staff_name} subtitle={`${c.post_name}. ${c.work_date}`} actions={<Badge tone="info" dot>Correction request</Badge>}>
      <div className="sup-body">
        <dl className="sup-kv">
          <dt>Request</dt><dd>{`Asked to ${CORR_WORD[c.kind] ?? 'correct a punch'}${c.proposed_value?.effective_at ? ` at ${fmtHM(c.proposed_value.effective_at, tz)}` : ''}`}</dd>
          <dt>Reason</dt><dd>{c.reason_text || 'Not given'}</dd>
          <dt>Asked</dt><dd>{fmtHM(c.requested_at, tz)}{c.inside_closed_day ? ', the day is already closed' : ''}</dd>
        </dl>
        <Input label="Reason" placeholder="Needed for any decision" value={reason} onChange={e => setReason(e.target.value)} />
        {err ? <Alert tone="danger">{errorMessage(err)}</Alert> : null}
        <div className="sup-acts">
          <Button variant="success" icon="check" disabled={busy || !reason.trim()} onClick={() => void go('approve')}>Approve</Button>
          <Button variant="secondary" icon="x" disabled={busy || !reason.trim()} onClick={() => void go('reject')}>Reject</Button>
        </div>
        <p className="sup-means">Approve applies the time the staff member asked for. Reject keeps the record as it is. Either adds an entry with the reason.</p>
      </div>
    </Card>);
}

export default function SUP02() {
  const now = useNow();
  const { dir } = useDir();
  const [scope, setScope] = useState(NO_SCOPE);
  const [kind, setKind] = useState('');
  const q = usePaged<ExceptionItem>(c => api.get<ExceptionList>('/v1/exceptions', { kind, branch_ref: scope.branch, post_ref: scope.post, limit: 20, cursor: c }), [kind, scope]);
  const corrs = useAsync(() => api.get<Page<CorrectionQueueRow>>('/v1/corrections', { state: CS.requested, branch_ref: scope.branch, post_ref: scope.post, limit: 100 }), [scope]);
  const reloadAll = () => { q.reload(); corrs.reload(); };
  useNudge(reloadAll, k => k.startsWith('exception') || k.startsWith('attendance') || k.startsWith('correction'));
  const rows = q.rows.filter(r => !scope.region || dir?.branch.get(r.branch_ref ?? '')?.region_ref === scope.region);
  const tz = tzOf(dir, scope.branch);
  const open = rows.filter(r => OPEN.includes(r.state)).length;
  const waiting = corrs.data?.items ?? [];
  const corrOf = (it: ExceptionItem) => waiting.find(c => c.staff_ref === it.staff_ref && c.post_ref === it.post_ref);
  const matched = new Set(rows.map(corrOf).filter(Boolean).map(c => c!.correction_id));
  const loose = waiting.filter(c => !matched.has(c.correction_id) && (!scope.region || dir?.branch.get(c.branch_ref)?.region_ref === scope.region) && (!kind));
  const kinds = [{ value: '', label: 'All kinds' }, ...Object.entries(EXC_KIND_LABEL).map(([k, l]) => ({ value: k, label: l }))];

  return (
    <div className="w3-sup" style={{ display: 'contents' }}>
      <PageHead title="Exception queue" subtitle={`My branches. ${dayLine(now, tz)}, updated ${fmtHM(now.toISOString(), tz)}`} exportable onExport={exportCsv('exceptions', ['Staff ref', 'Kind', 'Raised', 'State'], rows.map(r => [r.staff_ref, EXC_KIND_LABEL[r.kind] ?? r.kind, r.raised_at, r.state]))} />
      <FilterBand>
        <Select label="Kind" options={kinds} value={kind} onChange={e => setKind(e.target.value)} />
        <ScopeSelects dir={dir} scope={scope} onChange={setScope} />
      </FilterBand>
      <Body answer={q.status === 'ready' ? (open ? `${open}${q.hasMore ? ' or more' : ''} ${open === 1 ? 'exception is' : 'exceptions are'} open${scope.branch || kind ? ' in this view' : ' in my branches'}. Each needs a decision with a reason.` : 'No exception is open. Nothing waits for a decision.') : undefined}>
        <Alert tone="info" title="A fix never overwrites">A fix is a new entry that keeps the original. The original punch stays visible in the history.</Alert>
        <Status status={q.status} error={q.error} onRetry={q.reload} empty={rows.length === 0 && loose.length === 0} emptyTitle="No exceptions" emptyText="Nothing is open for this view. Late check-ins, held punches and missed check-outs appear here.">
          <div className="sup-grid">{rows.map(it => <Item key={it.exception_id} it={it} dir={dir} corr={corrOf(it)} onDone={reloadAll} />)}</div>
          {loose.length ? <div className="sup-grid">{loose.map(c => <CorrectionCard key={c.correction_id} c={c} tz={tz} onDone={reloadAll} />)}</div> : null}
          {q.hasMore ? <div className="ui-more"><Button variant="secondary" size="sm" onClick={q.loadMore} disabled={q.loadingMore}>{q.loadingMore ? 'Loading' : `Show more (${plural(rows.length, 'shown', 'shown')})`}</Button></div> : null}
        </Status>
        <Note>You cannot decide your own item; the server refuses it. Days already closed go to day close.</Note>
        <Foot items={[
          { term: 'Late', definition: "No check-in by the schedule's late threshold, or a check-in after it. The threshold is the schedule's own setting." },
          { term: 'Missed check-out', definition: 'A shift with a check-in and no check-out after the shift ended.' },
          { term: 'Failed face check', definition: 'The check-in did not pass its checks: the face did not match or could not run, so the punch is held.' },
          { term: 'Outside post area', definition: "The punch position is outside the post's circle.", formula: 'distance to post centre > post radius' },
          { term: 'Fix', definition: 'Adds a superseding entry with the corrected value and the reason. The original entry is kept.' },
          { term: 'Reason', definition: 'Required for Approve, Fix and Reject. A decision without one is refused.' },
          { term: 'Outcome', definition: 'For a late item: Coming, Excused or Absent, marked after a call. Coming keeps the item open with a later due time.' },
          { term: 'Reassign', definition: 'Hands the item to another supervisor in scope. The item stays open.' },
        ]} notes="A failed check never rejects a punch on its own. A supervisor decides." sources="Screen SUP-02 in SCREEN-LIST.md section 10 (card S21). Flows C5, C6, C12, G2 in FLOWS.md. Reads E16, E17, E109 and E117; writes E18 and E19." />
      </Body>
    </div>
  );
}
