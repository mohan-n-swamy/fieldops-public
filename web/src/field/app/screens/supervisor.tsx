// Supervisor phone containers: Coverage (SUP-01), Exceptions (SUP-02), and Enrol staff (ADM-01).
// Ported from design/v2/SUP-01-coverage.html, SUP-02-exception-queue.html, and ADM-01-enrol.html in pure React DOM.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CONSENT_DECISION, CONSENT_PURPOSE, DOCUMENT_KIND, EXCEPTION_KIND, ONBOARDING_CASE_STATE } from '@backend/shared/state-codes';
import type { CorrectionQueueRow, CoverageBoard, ExceptionItem, MePosts, MyEnrolmentDetail, MyEnrolmentRow, NoticeLang, NoticesForLanguage } from '@backend/shared/wire';
import { coverageAnswer, coverageView, pct, type Person } from '../../supervisor/coverageModel';
import { buttonsFor, evidenceFor, FIX_LABEL, MEANS, planFor, type Button as Btn, type Outcome } from '../../supervisor/exceptionView';
import { dueState } from '../../supervisor/exceptionQueueModel';
import { EMPTY_IDENTIFIERS, identifierProblems, identifiersComplete, normalise, type IdentifierForm } from '../../supervisor/identifiers';
import { langOptions, preloadScriptFont } from './firstRun';
import { SCRIPT_FONT, scriptOf } from '../lang';
import { CONSENT_WORDS } from '../consentStrings';
import { CANNOT_PUNCH } from '../model';
import { consentButtons, faceAnswer, faceCopy, type FaceAnswer } from '../../supervisor/enrolRules';
import { atTime } from '../hoursModel';
import type { ExceptionDetailCard } from '../api';
import type { Phone } from '../compose';
import { say } from '../messages';
import { Actions, Alert, Answer, Badge, Button, Card, Definitions, Header, Icon, Input, KV, LinkRow, Note, Screen, ScriptFont, Select, StatTile, T, useTheme, type IconName, type Tone } from '../../ui/kit';
import { kindWord } from '../../ui/states';
import { hairline, sp } from '../../ui/theme';

const hhmm = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
const localDate = (iso: string) => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const dayWord = (iso: string, now: string) => localDate(iso) === localDate(now) ? 'today' : new Date(iso).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
const longDate = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
const callPhone = (n: string | null | undefined) => { if (n) window.location.href = `tel:${n}`; };

function ListRow({ name, why, badge, children, last }: { name: string; why: string; badge?: ReactNode; children?: ReactNode; last?: boolean }) {
  const { c } = useTheme();
  return (
    <div style={{ display: 'flex', flexDirection: 'column', padding: `${sp[4]}px 0`, gap: `${sp[3]}px`, borderBottom: last ? 'none' : `${hairline}px solid ${c.borderSubtle}` }}>
      <div style={{ display: 'flex', flexDirection: 'row', justifyContent: 'space-between', gap: `${sp[4]}px` }}>
        <div style={{ flex: 1, minWidth: 0 }}><T role="label" color="textHeading">{name}</T><T role="caption">{why}</T></div>
        {badge}
      </div>
      {children}
    </div>
  );
}

export function CoverageScreen({ phone, openEnrol, goTab, signOut }: { phone: Phone; openEnrol(): void; goTab(id: string): void; signOut(): void }) {
  const [board, setBoard] = useState<CoverageBoard | null>(null);
  const [branch, setBranch] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [fail, setFail] = useState<string | null>(null);
  const load = useCallback(async () => {
    const [b, e] = await Promise.all([phone.coverageBoard(), phone.listExceptions()]);
    if (b.ok) { setBoard(b.data); setFail(null); } else setFail(say(b.code));
    if (e.ok) setOpen(e.list.items.length);
  }, [phone]);
  useEffect(() => { void load(); }, [load]);
  const v = useMemo(() => (board ? coverageView(board, branch) : null), [board, branch]);
  const t = v?.tiles;
  const sub = board ? `My branches. ${longDate(board.as_of)}, updated ${hhmm(board.as_of)}` : 'My branches';
  const shiftWord = (p: Person) => `${p.shift.branch_name}, ${p.shift.post_name}`;
  const web = (path: string) => { window.open(phone.webUrl(path), '_blank', 'noopener,noreferrer'); };
  return (
    <Screen>
      <Header title="Coverage" sub={sub} />
      {v ? <Select<string> label="Branch" value={branch ?? ''} onSelect={x => setBranch(x === '' ? null : x)} options={[{ value: '', label: v.branches.length > 1 ? 'Both my branches' : 'My branches' }, ...v.branches.map(b => ({ value: b.branch_ref, label: b.name }))]} /> : null}
      <Answer>{v ? coverageAnswer(v) : fail ?? 'Loading coverage.'}</Answer>
      <Note icon="info">{CANNOT_PUNCH}</Note>
      {fail ? <Alert tone="danger" title="Not loaded">{fail}</Alert> : null}
      {v && t ? (
        <>
          <Card title="Right now" subtitle="Shifts that have started in my branches. On duty, on break and yet to login add up to required.">
            <div style={{ display: 'flex', flexDirection: 'row', flexWrap: 'wrap', rowGap: `${sp[5]}px`, columnGap: `${sp[5]}px` }}>
              {([
                ['Required', t.required, `${t.posts} ${t.posts === 1 ? 'post' : 'posts'} with a started shift`],
                ['On duty', t.onduty, pct(t.onduty, t.required)],
                ['On break', t.on_break, pct(t.on_break, t.required)],
                ['Yet to login', t.yet, `${pct(t.yet, t.required)}. ${t.late} of them ${t.late === 1 ? 'is' : 'are'} late`],
                ['Short', t.short, `At ${t.short_posts} of ${t.posts} ${t.posts === 1 ? 'post' : 'posts'}, ${pct(t.short, t.required)}`],
              ] as const).map(([label, n, s]) => <div key={label} style={{ width: '46%' }}><StatTile label={label} value={String(n)} unit="staff" sub={s} /></div>)}
            </div>
          </Card>

          <Card title="Posts and schedules" subtitle="Required against on duty, per post and schedule. Short posts first.">
            <div>
              {v.posts.length === 0 ? <T role="table">No shifts today in my branches.</T> : v.posts.map((p, i) => {
                const s = p.shift;
                const badge = p.state === 'short' ? <Badge tone="danger" dot>{`Short by ${p.gap}`}</Badge> : p.state === 'full' ? <Badge tone="success" dot>Full</Badge> : <Badge tone="neutral">No data</Badge>;
                return (
                  <ListRow key={`${s.post_ref}-${s.schedule_ref}-${s.work_date}`} last={i === v.posts.length - 1} name={`${s.branch_name}, ${s.post_name}`}
                    why={`${s.schedule_name}${p.on_break ? `. ${p.on_break} on break` : ''}`}
                    badge={<div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: `${sp[2]}px` }}>{badge}<T role="label" color="textHeading">{p.state === 'nodata' ? `Starts ${hhmm(s.planned_start)}` : `${p.onduty} on duty of ${p.required}`}</T></div>}>
                    {p.state === 'short' ? <LinkRow label="Find cover for this post" onPress={() => web('/#/assignments')} /> : null}
                    {p.state === 'nodata' ? <T role="caption">{s.phase === 'upcoming' ? 'This shift has not started. Not counted as covered.' : 'No plan or check-ins found for this schedule yet. Not counted as covered.'}</T> : null}
                  </ListRow>
                );
              })}
            </div>
          </Card>

          <Card title="Late" subtitle={`${v.late.length} staff, past the schedule's late threshold with no check-in. Each one stays here until an outcome is marked.`}>
            <div>
              {v.late.map((p, i) => (
                <ListRow key={p.staff_ref} last={i === v.late.length - 1} name={p.person?.display_name ?? 'Staff member'} badge={<Badge tone="danger" dot>Late</Badge>}
                  why={`${shiftWord(p)}. Shift started ${hhmm(p.shift.planned_start)}.${p.late_minutes !== null ? ` ${p.late_minutes} min past start.` : ''}`}>
                  <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: `${sp[5]}px` }}>
                    <div style={{ flexShrink: 0 }}><Button label="Call" variant="secondary" icon="phone" size="md" disabled={!p.person?.phone} onPress={() => callPhone(p.person?.phone)} /></div>
                    <LinkRow label="Mark outcome" onPress={() => goTab('exceptions')} />
                  </div>
                </ListRow>
              ))}
            </div>
          </Card>

          <Card title="Yet to login" subtitle={`${v.yet.length} staff whose shift has started and who have not logged in, still inside the late threshold.`}>
            <div>
              {v.yet.map((p, i) => (
                <ListRow key={p.staff_ref} last={i === v.yet.length - 1} name={p.person?.display_name ?? 'Staff member'} badge={<Badge>Yet to login</Badge>}
                  why={`${shiftWord(p)}. Shift started ${hhmm(p.shift.planned_start)}.${p.late_minutes !== null ? ` ${p.late_minutes} min past start.` : ''}`}>
                  <div style={{ display: 'flex', flexDirection: 'row' }}><div style={{ flexShrink: 0 }}><Button label="Call" variant="secondary" icon="phone" size="md" disabled={!p.person?.phone} onPress={() => callPhone(p.person?.phone)} /></div></div>
                </ListRow>
              ))}
            </div>
          </Card>

          <Card title="On break" subtitle={`${v.on_break.length} staff inside an open break.`}>
            <div>
              {v.on_break.map((p, i) => <ListRow key={p.staff_ref} last={i === v.on_break.length - 1} name={p.person?.display_name ?? 'Staff member'} why={shiftWord(p)} badge={<Badge tone="info">On break</Badge>} />)}
            </div>
          </Card>
        </>
      ) : null}

      <Actions>
        <Button label={`Open exception queue${open !== null ? ` (${open})` : ''}`} icon="circle-alert" onPress={() => goTab('exceptions')} />
        <Note>This screen changes nothing. Cover opens the roster planner. Outcomes are marked in the exception queue.</Note>
        <LinkRow label="Export this view, with the branch filter" onPress={() => web('/#/reports')} />
        <Button label="Enrol staff" icon="users" variant="secondary" onPress={openEnrol} />
      </Actions>
      <Definitions items={[
        { term: 'Required', definition: 'Required strength from the workforce plan, per post and schedule, for shifts that have started.' },
        { term: 'On duty', definition: 'Checked in and inside the post area.' },
        { term: 'On break', definition: 'Inside an open break interval of the current shift.' },
        { term: 'Yet to login', definition: 'Assigned to a started shift, no check-in yet. Late is the part of this group past the late threshold.' },
        { term: 'On approved leave', definition: 'Assigned staff with approved leave for this shift. Not expected and not counted as yet to login; the post needs cover instead.' },
        { term: 'Late threshold', definition: 'Minutes after shift start before a missing check-in counts as late. Set per schedule.' },
        { term: 'Short', definition: 'Required minus on duty and on break, for posts below required.', formula: 'max(0, required - on duty - on break) per post and schedule' },
        { term: 'No data', definition: 'The query found no plan or check-ins. It is never shown as covered.' },
      ]} sources="Screen SUP-01 in the design pack. Branch, post and schedule from E101." />
      <LinkRow label="Sign out of this phone" onPress={signOut} note={`Version ${phone.device.app_version}`} />
    </Screen>
  );
}

interface Card1 { detail: ExceptionDetailCard | null; waiting: CorrectionQueueRow | null }

export function ExceptionsScreen({ phone, signOut }: { phone: Phone; signOut(): void }) {
  const [items, setItems] = useState<ExceptionItem[]>([]);
  const [extra, setExtra] = useState<Record<string, Card1>>({});
  const [posts, setPosts] = useState<MePosts | null>(null);
  const [board, setBoard] = useState<CoverageBoard | null>(null);
  const [requests, setRequests] = useState<CorrectionQueueRow[]>([]);
  const [kind, setKind] = useState<number>(0);
  const [note, setNote] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const reload = useCallback(async (quiet = false) => {
    const r = await phone.listExceptions();
    if (!r.ok) { if (!quiet) setNote({ tone: 'danger', text: say(r.code) }); return; }
    setItems(r.list.items);
    const [p, b, q] = await Promise.all([phone.mePosts(), phone.coverageBoard(), phone.waitingCorrections()]);
    if (q.ok) setRequests(q.data.items.filter(c => !r.list.items.some(i => i.kind === EXCEPTION_KIND.missed_punch && i.staff_ref === c.staff_ref)));
    if (p.ok) setPosts(p.data);
    if (b.ok) setBoard(b.data);
    const got = await Promise.all(r.list.items.map(async it => {
      const d = await phone.exceptionDetail(it.exception_id);
      const w = it.kind === EXCEPTION_KIND.missed_punch && it.staff_ref ? await phone.waitingCorrections(it.staff_ref) : null;
      return [it.exception_id, { detail: d.ok ? d.data : null, waiting: w && w.ok ? w.data.items[0] ?? null : null }] as const;
    }));
    setExtra(Object.fromEntries(got));
  }, [phone]);
  useEffect(() => { void reload(); }, [reload]);
  useEffect(() => {
    const onVis = () => { if (document.visibilityState === 'visible') void reload(true); };
    document.addEventListener('visibilitychange', onVis);
    const t = setInterval(() => { void reload(true); }, 30_000);
    return () => { document.removeEventListener('visibilitychange', onVis); clearInterval(t); };
  }, [reload]);
  const now = phone.ports.now().toISOString();
  const counts = useMemo(() => { const m = new Map<number, number>(); for (const i of items) m.set(i.kind, (m.get(i.kind) ?? 0) + 1); return m; }, [items]);
  const shown = items.filter(i => kind === 0 || i.kind === kind);
  return (
    <Screen>
      <Header title="Exceptions" sub={`My branches. ${longDate(now)}, updated ${hhmm(now)}`} />
      <Answer>{items.length === 0 ? 'No exceptions are open in my branches.' : `${items.length} ${items.length === 1 ? 'exception is' : 'exceptions are'} open in my branches. Each needs a decision with a reason.`}</Answer>
      <Alert title="A fix never overwrites">A fix is a new entry that keeps the original. The original punch stays visible in the history.</Alert>
      <Select<number> label="Kind" value={kind} onSelect={setKind} options={[{ value: 0, label: `All kinds (${items.length})` }, ...[...counts.entries()].map(([k, n]) => ({ value: k, label: `${kindWord(k)} (${n})` }))]} />
      {shown.map(it => (
        <ExceptionCard key={it.exception_id} phone={phone} it={it} x={extra[it.exception_id] ?? { detail: null, waiting: null }} posts={posts} board={board} now={now}
          done={(text, ok) => { setNote({ tone: ok ? 'success' : 'danger', text }); void reload(); }} />
      ))}
      {requests.length > 0 ? <T role="runin" color="textHeading">{`Staff requests (${requests.length})`}</T> : null}
      {requests.map(q => <RequestCard key={q.correction_id} phone={phone} q={q} done={(text, ok) => { setNote({ tone: ok ? 'success' : 'danger', text }); void reload(); }} />)}
      {note ? <Alert tone={note.tone} title={note.tone === 'success' ? 'Done' : 'Not done'}>{note.text}</Alert> : null}
      <Note>Your own punches never appear here; they go to your approver. Days already closed go to day close.</Note>
      <Definitions items={[
        { term: 'Late', definition: "No check-in by the schedule's late threshold, or a check-in after it." },
        { term: 'Missed check-out', definition: 'A shift on an open day with a check-in and no check-out after the shift ended.' },
        { term: 'Failed face check', definition: 'The check-in photo did not match the enrolled face, or the face check could not run and the PIN was used.' },
        { term: 'Outside post area', definition: "The punch position is outside the post's circle.", formula: 'distance to post centre > post radius' },
        { term: 'Fix', definition: 'Adds a superseding entry with the corrected value and the reason. The original entry is kept.' },
        { term: 'Staff request', definition: 'A correction the staff member asked for on an open day. Approve, Fix or Reject is the decision on it.' },
        { term: 'Reason', definition: 'Required for Approve, Fix and Reject. A decision without one is refused.' },
        { term: 'Outcome', definition: 'For a late item: Coming, Excused or Absent, marked after a call. The item cannot close without one.' },
        { term: 'Reassign', definition: 'Hands the item to another person in scope. The item stays open.' },
      ]} sources="Screen SUP-02 in the design pack. Items from E16 and E17, decisions through E18 and E19." />
      <LinkRow label="Sign out of this phone" onPress={signOut} note={`Version ${phone.device.app_version}`} />
    </Screen>
  );
}

function RequestCard({ phone, q, done }: { phone: Phone; q: CorrectionQueueRow; done(text: string, ok: boolean): void }) {
  const [reason, setReason] = useState('');
  async function go(decision: 'approve' | 'reject') {
    const r = await phone.decideCorrection(q.correction_id, { decision, reason_text: reason.trim() });
    done(r.ok ? 'Saved. The original punch stays in the history.' : say(r.code), r.ok);
  }
  return (
    <Card boxed title={q.staff_name} subtitle={`${q.post_name}. ${new Date(`${q.work_date}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })}`} actions={<Badge tone="info" dot>Staff request</Badge>}>
      <div style={{ display: 'flex', flexDirection: 'row', gap: `${sp[5]}px` }}>
        <T role="table" style={{ width: 72, flexShrink: 0 }}>Request</T>
        <T role="table" color="textHeading" style={{ flex: 1 }}>{`Add a ${q.kind === 2 ? 'check-out' : 'check-in'}${q.proposed_value?.effective_at ? ` at ${hhmm(q.proposed_value.effective_at)}` : ''}. Their reason: ${q.reason_text || 'picked from the list'}`}</T>
      </div>
      <Input label="Reason" value={reason} onChangeText={setReason} placeholder="Needed for any decision" />
      <div style={{ display: 'flex', flexDirection: 'row', gap: `${sp[3]}px` }}>
        <div style={{ flex: 1 }}><Button label="Approve" icon="check" size="md" variant="success" disabled={!reason.trim()} onPress={() => void go('approve')} /></div>
        <div style={{ flex: 1 }}><Button label="Reject" icon="x" size="md" variant="secondary" disabled={!reason.trim()} onPress={() => void go('reject')} /></div>
      </div>
      <T role="caption">Approve adds the punch the staff member asked for. Reject refuses the request. Each adds an entry with the reason.</T>
    </Card>
  );
}

function ExceptionCard({ phone, it, x, posts, board, now, done }: { phone: Phone; it: ExceptionItem; x: Card1; posts: MePosts | null; board: CoverageBoard | null; now: string; done(text: string, ok: boolean): void }) {
  const { c } = useTheme();
  const [reason, setReason] = useState('');
  const [fixing, setFixing] = useState(false);
  const [fixAt, setFixAt] = useState('');
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [more, setMore] = useState<'reassign' | 'history' | 'cause' | null>(null);
  const [to, setTo] = useState<string | null>(null);
  const [cause, setCause] = useState(''); const [action, setAction] = useState('');
  const card = x.detail?.staff_card ?? null;
  const post = posts?.posts.find(p => p.post_ref === it.post_ref);
  const sched = posts?.schedules.find(s => s.schedule_ref === it.schedule_ref);
  const bs = board?.shifts.find(s => s.post_ref === it.post_ref && s.schedule_ref === it.schedule_ref);
  const late = bs && bs.late.status === 'ok' ? bs.late.late.find(l => l.staff_ref === it.staff_ref)?.late_minutes ?? null : null;
  const at = x.detail?.event?.effective_at;
  const startDelta = bs && typeof at === 'string' ? Math.round((Date.parse(at) - Date.parse(bs.planned_start)) / 60000) : null;
  const rows = evidenceFor(it.kind, x.detail, card, { late_minutes: late, waiting: x.waiting, hhmm, lastSeen: i => `${dayWord(i, now)} ${hhmm(i)}`, startDelta, direction: it.direction ?? null });
  const buttons = buttonsFor(it.kind, x.waiting);
  const overdue = dueState(it, now) === 'overdue';
  const fixBase = x.waiting?.proposed_value?.effective_at ?? it.raised_at;
  const fixInstant = fixing ? atTime(localDate(fixBase), fixAt) : null;
  const photos = it.kind === EXCEPTION_KIND.failed_check;
  const needsReason = !reason.trim();

  async function go(b: Btn) {
    const p = planFor(it.kind, b, { outcome, fixAt: fixInstant, waiting: x.waiting });
    if (!p) return done(b === 'fix' ? 'Enter the corrected time as hh:mm.' : 'Pick the outcome first.', false);
    const r = p.via === 'correction' ? await phone.decideCorrection(p.correction_id, { decision: p.decision, reason_text: reason.trim() }) : await phone.resolveException(it, p.action, reason.trim(), p.correction);
    done(r.ok ? 'Saved. The original punch stays in the history.' : say(r.code), r.ok);
  }
  async function reassign() {
    if (!to) return;
    const r = await phone.resolveException(it, 'reassign', reason.trim(), undefined, { assigned_to: to });
    done(r.ok ? 'Reassigned. The item stays open.' : say(r.code), r.ok);
  }
  async function record() {
    const r = await phone.resolveException(it, 'record_cause', cause.trim() || reason.trim(), undefined, { cause_text: cause.trim(), action_text: action.trim() });
    done(r.ok ? 'Cause and action recorded. The item stays open.' : say(r.code), r.ok);
  }
  const [assignees, setAssignees] = useState<Array<{ staff_ref: string; display_name: string }>>([]);
  useEffect(() => { if (more === 'reassign') void phone.assignees().then(r => { if (r.ok) setAssignees(r.data.items); }); }, [more, phone]);
  const people = assignees.filter(p => p.staff_ref !== it.staff_ref);
  const history = (x.detail?.history ?? []) as Array<{ seq: number; at: string; actor_role: string; reason_text: string | null; from_state: number | null; to_state: number | null }>;
  const subtitle = `${post ? `${post.branch_name}, ${post.post_name}` : ''}${sched ? `. ${sched.name}, ${sched.start_time} to ${sched.end_time}, ${dayWord(it.raised_at, now)}` : ''}`;
  const tone: Tone = 'danger';
  const btnIcon: Record<Btn, IconName> = { approve: 'check', fix: 'pen-line', reject: 'x' };
  const btnWord: Record<Btn, string> = { approve: 'Approve', fix: 'Fix', reject: 'Reject' };
  return (
    <Card boxed title={card?.display_name ?? 'Staff member'} subtitle={subtitle || undefined} actions={<Badge tone={tone} dot>{overdue ? 'Overdue' : kindWord(it.kind)}</Badge>}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: `${sp[3]}px` }}>
        {rows.map(([k, v, flag]) => (
          <div key={k} style={{ display: 'flex', flexDirection: 'row', gap: `${sp[5]}px` }}>
            <T role="table" style={{ width: 72, flexShrink: 0 }}>{k}</T>
            <T role="table" color="textHeading" style={{ flex: 1, fontFamily: flag ? 'Montserrat_600SemiBold' : undefined }}>{v}</T>
          </div>
        ))}
      </div>
      {photos ? (
        <div style={{ display: 'flex', flexDirection: 'row', gap: `${sp[4]}px` }}>
          {([['Check-in photo', x.detail?.selfie_url ?? null, 'camera', 'No check-in photo'], ['Enrolled face', card?.face.image_url ?? null, 'scan-face', 'Enrolled face']] as const).map(([label, url, icon, none]) => (
            <div key={label} style={{ flex: 1, minHeight: 120, border: `${hairline}px dashed ${c.borderDefault}`, backgroundColor: c.surfaceInset, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: `${sp[2]}px`, padding: `${sp[3]}px`, overflow: 'hidden' }}>
              {url ? <img src={url.startsWith('/') ? phone.webUrl(url) : url} alt={label} style={{ width: '100%', height: 120, objectFit: 'cover' }} /> : <><Icon name={url === null && label === 'Check-in photo' ? 'camera-off' : icon} size={20} /><T role="caption" style={{ textAlign: 'center' }}>{none}</T></>}
            </div>
          ))}
        </div>
      ) : null}
      {it.kind === EXCEPTION_KIND.late_login ? (
        <Select<string> label="Outcome after the call" value={outcome ?? ''} onSelect={v => setOutcome(v === '' ? null : v as Outcome)}
          options={[{ value: '', label: 'Pick after the call' }, { value: 'mark_coming', label: 'Coming' }, { value: 'mark_excused', label: 'Excused' }, { value: 'mark_absent', label: 'Absent' }]} />
      ) : null}
      {fixing ? <Input label={FIX_LABEL[it.kind] ?? 'Corrected time'} placeholder="hh:mm, 24 hour" value={fixAt} onChangeText={setFixAt} hint="Saved as a new entry. The original stays in the history." error={fixAt && fixInstant === null ? 'Write it like 17:50.' : undefined} /> : null}
      <Input label="Reason" value={reason} onChangeText={setReason} placeholder="Needed for any decision" />
      <div style={{ display: 'flex', flexDirection: 'row', gap: `${sp[3]}px` }}>
        {buttons.map(b => (
          <div key={b} style={{ flex: 1 }}>
            <Button label={btnWord[b]} icon={btnIcon[b]} size="md" variant={b === 'approve' ? 'success' : 'secondary'} disabled={needsReason && !(b === 'fix' && !fixing)}
              onPress={() => (b === 'fix' && !fixing ? setFixing(true) : void go(b))} />
          </div>
        ))}
      </div>
      <T role="caption">{MEANS[it.kind] ?? 'Dismiss closes the item with your reason. Fix records a corrected time.'}</T>
      <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: `${sp[5]}px` }}>
        <T role="caption" style={{ flex: 1 }}>{`Raised ${hhmm(it.raised_at)}${localDate(it.raised_at) === localDate(now) ? '' : ` ${dayWord(it.raised_at, now)}`}`}</T>
        <LinkRow label="Reassign" onPress={() => setMore(m => (m === 'reassign' ? null : 'reassign'))} />
        <LinkRow label="See history" onPress={() => setMore(m => (m === 'history' ? null : 'history'))} />
      </div>
      {more === 'reassign' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: `${sp[4]}px` }}>
          {people.length === 0 ? <T role="caption">No one else in scope to hand this to.</T> : <Select<string> label="Hand this item to" value={to} onSelect={setTo} options={people.map(p => ({ value: p.staff_ref, label: p.display_name }))} />}
          <Button label="Reassign" size="md" variant="secondary" disabled={!to || needsReason} onPress={() => void reassign()} />
          <LinkRow label="Record cause and action" onPress={() => setMore('cause')} />
        </div>
      ) : null}
      {more === 'cause' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: `${sp[4]}px` }}>
          <Input label="Cause" value={cause} onChangeText={setCause} /><Input label="Action taken" value={action} onChangeText={setAction} />
          <Button label="Record" size="md" variant="secondary" disabled={!cause.trim() || !action.trim()} onPress={() => void record()} />
        </div>
      ) : null}
      {more === 'history' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: `${sp[3]}px` }}>
          {history.length === 0 ? <T role="caption">No entries yet.</T> : history.map(h => <T key={h.seq} role="caption">{`${hhmm(h.at)}, ${h.actor_role}${h.reason_text ? `: ${h.reason_text}` : ''}`}</T>)}
        </div>
      ) : null}
    </Card>
  );
}

const CASE_WORD: Array<[number[], string, Tone]> = [
  [[ONBOARDING_CASE_STATE.sent_back], 'Sent back', 'danger'], [[ONBOARDING_CASE_STATE.collecting], 'Not submitted', 'neutral'], [[ONBOARDING_CASE_STATE.submitted], 'Waiting for review', 'info'],
  [[ONBOARDING_CASE_STATE.approved, ONBOARDING_CASE_STATE.gate_met, ONBOARDING_CASE_STATE.closed], 'Approved', 'success'], [[ONBOARDING_CASE_STATE.rejected], 'Rejected', 'danger'],
];
const caseWord = (s: number) => CASE_WORD.find(([k]) => k.includes(s)) ?? [[], String(s), 'neutral' as Tone];
const DOCS: Array<{ kind: number; name: string; why: string; icon: IconName }> = [
  { kind: DOCUMENT_KIND.photo, name: 'Profile photo', why: 'Taken on this phone.', icon: 'camera' },
  { kind: DOCUMENT_KIND.pan, name: 'PAN card', why: 'The card, front. A reviewer reads it against the PAN you type below.', icon: 'id-card' },
  { kind: DOCUMENT_KIND.bank_proof, name: 'Bank proof', why: 'Passbook page or cancelled cheque. A reviewer reads it against the account you type below.', icon: 'landmark' },
];

export function EnrolScreen({ phone, back }: { phone: Phone; back(): void }) {
  const { c } = useTheme();
  const [code, setCode] = useState(''); const [legal, setLegal] = useState(''); const [display, setDisplay] = useState(''); const [num, setNum] = useState('');
  const [caseId, setCaseId] = useState<string | null>(null); const [staff, setStaff] = useState<string | null>(null);
  const [detail, setDetail] = useState<MyEnrolmentDetail | null>(null);
  const [list, setList] = useState<MyEnrolmentRow[]>([]);
  const [notices, setNotices] = useState<NoticesForLanguage | null>(null);
  const [lang, setLang] = useState<NoticeLang>(phone.preferredLanguage());
  const [ids, setIds] = useState<IdentifierForm>(EMPTY_IDENTIFIERS);
  const [idsSaved, setIdsSaved] = useState<string | null>(null);
  const [faceConsent, setFaceConsent] = useState<number | null>(null);
  const faceDeclined = faceConsent !== null && faceConsent !== CONSENT_DECISION.granted;
  const [selfie, setSelfie] = useState<FaceAnswer | null>(null);
  const [decided, setDecided] = useState<Record<number, number>>({});
  const [saving, setSaving] = useState<number | null>(null);
  const saveLock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const name = detail?.display_name ?? (display.trim() || legal.trim() || 'The worker');
  const w = CONSENT_WORDS[lang]; const script = scriptOf(lang);

  const refresh = useCallback(async (id: string | null) => {
    const l = await phone.myEnrolments(); if (l.ok) setList(l.data.items);
    if (id) { const d = await phone.myEnrolment(id); if (d.ok) setDetail(d.data); }
  }, [phone]);
  useEffect(() => { void refresh(caseId); }, [refresh, caseId]);
  useEffect(() => {
    let live = true;
    void Promise.all([preloadScriptFont(lang), phone.loadNoticesFor(lang)]).then(([, r]) => {
      if (live) setNotices(r.ok ? r.data : null);
    });
    return () => { live = false; };
  }, [phone, lang]);
  const notice = (p: number) => notices?.items.find(i => i.purpose === p)?.notice?.notice_id ?? null;

  const fail = (code: string) => setMsg({ tone: 'danger', text: say(code) });
  async function start() {
    setBusy(true); setMsg(null);
    const r = await phone.createEnrolment({ employee_code: code.trim(), legal_name: legal.trim(), phone: num.trim(), ...(display.trim() ? { display_name: display.trim() } : {}) });
    setBusy(false);
    if (!r.ok) return fail(r.code);
    setCaseId(r.json.case_id); setStaff(r.json.staff_ref); setDecided({});
  }
  async function consent(purpose: number, decision: number) {
    if (!staff || saveLock.current) return;
    saveLock.current = true; setSaving(purpose);
    try {
      const n = notice(purpose); if (!n) return fail('no_live_notice');
      const r = await phone.saveConsent(purpose, n, decision, { staff_ref: staff, reason_text: "Consent entered by the supervisor on the worker's behalf, on this phone, after the worker read the notice." }, lang);
      if (!r.ok) return fail(r.code);
      setDecided(x => ({ ...x, [purpose]: decision }));
      if (purpose === CONSENT_PURPOSE.face_match) setFaceConsent(decision);
      setMsg(null); await refresh(caseId);
    } finally { saveLock.current = false; setSaving(null); }
  }
  async function doc(kind: number) {
    if (!staff || !caseId) return;
    setBusy(true);
    const r = await phone.addDocument(staff, { case_id: caseId, kind });
    setBusy(false); if (!r.ok) return fail(r.code);
    setMsg(null); await refresh(caseId);
  }
  async function saveIds() {
    if (!caseId) return;
    setBusy(true); const r = await phone.putIdentifiers(caseId, normalise(ids)); setBusy(false);
    if (!r.ok) return setMsg({ tone: 'danger', text: `${say(r.code)}${r.field ? ` (${r.field.replace(/_/g, ' ')})` : ''}` });
    setIdsSaved(JSON.stringify(normalise(ids))); setMsg(null);
  }
  async function face() {
    if (!staff) return;
    setBusy(true); const r = await phone.enrolFace(staff); setBusy(false);
    if (!r.ok) return fail(r.code);
    setSelfie(faceAnswer(r.json));
    setMsg(null); await refresh(caseId);
  }
  async function submit() {
    if (!caseId) return;
    setBusy(true); const r = await phone.submitEnrolment(caseId); setBusy(false);
    if (!r.ok) return fail(r.code);
    setMsg({ tone: 'success', text: 'Submitted. A reviewer checks the record next.' }); setCaseId(null); setStaff(null); setDetail(null); setCode(''); setLegal(''); setDisplay(''); setNum(''); setFaceConsent(null); setSelfie(null); setDecided({}); setIds(EMPTY_IDENTIFIERS); setIdsSaved(null);
    await refresh(null);
  }
  async function open(row: MyEnrolmentRow) { setCaseId(row.case_id); setStaff(row.staff_ref); setMsg(null); setFaceConsent(null); setSelfie(null); setDecided({}); setIds(EMPTY_IDENTIFIERS); setIdsSaved(null); }

  const given = detail?.consent_identity?.decision === CONSENT_DECISION.granted;
  const has = (k: number) => detail?.documents.some(d => d.kind === k) ?? false;
  const idsDone = idsSaved !== null && idsSaved === JSON.stringify(normalise(ids));
  const papersTaken = DOCS.every(d => has(d.kind));
  const docsDone = papersTaken && idsDone;
  const problems = identifierProblems(ids);
  const faceDone = detail?.face_enrolled === true || selfie !== null || faceDeclined;
  const fc = faceCopy({ taken: selfie, onRecord: detail?.face_enrolled === true, declined: faceDeclined });
  const ready = !!caseId && given && docsDone && faceDone;
  const done = [given, !!caseId, !!caseId, docsDone, faceDone, false];
  const steps: Array<{ label: string; icon: IconName }> = [{ label: 'Consent', icon: 'shield-check' }, { label: 'Profile', icon: 'user' }, { label: 'Role', icon: 'briefcase' }, { label: 'Papers', icon: 'file-text' }, { label: 'Face', icon: 'scan-face' }, { label: 'Submit', icon: 'send' }];
  const first = done.findIndex(d => !d);
  const state = (d: boolean) => <Badge tone={d ? 'success' : 'neutral'} dot>{d ? 'Done' : 'Not started'}</Badge>;
  const locked = !caseId;

  return (
    <Screen>
      <Header title="Enrol staff" sub={`Supervisor mode${phone.branchName() ? `, ${phone.branchName()}` : ''}`} back={back} backLabel="Back to Coverage" />
      <Answer>{ready ? `${name} is ready to submit. All 5 capture steps are done; a reviewer checks the record next.` : caseId ? `${name}: ${done.slice(0, 5).filter(Boolean).length} of 5 capture steps are done.` : "Start with the worker's name, code and phone. The record is tagged as enrolled by you."}</Answer>
      <ol role="list" style={{ display: 'flex', flexDirection: 'row', justifyContent: 'space-between', listStyle: 'none', margin: 0, padding: 0 }}>
        {steps.map((s, i) => (
          <li key={s.label} aria-current={i === first ? 'step' : undefined} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: `${sp[2]}px`, flex: 1 }}>
            <Icon name={done[i] ? 'circle-check' : s.icon} size={20} color={done[i] ? c.textSuccess : i === first ? c.accent : c.textMuted} />
            <T role="caption" color={i === first ? 'textHeading' : 'textMuted'}>{s.label}</T>
          </li>
        ))}
      </ol>

      <Card title="1. Consent" actions={<Badge tone={given ? 'success' : 'neutral'} dot={given}>{given ? 'Given' : 'Not given'}</Badge>}>
        <T role="table">{`${name} reads the notice on this phone and decides. Capture stays locked until consent is given.`}</T>
        <Select<NoticeLang> label="Notice language" value={lang} onSelect={setLang} options={langOptions} hint="The worker reads the notice in this language. It is saved with the choice and kept as the preferred language." />
        {notices?.any_fallback ? <Note icon="info">This language has no translation yet. The worker is shown the English text.</Note> : null}
        {([[CONSENT_PURPOSE.identity_check, 'Data notice', 'file-text'], [CONSENT_PURPOSE.face_match, 'Face consent', 'scan-face']] as const).map(([p, label, icon]) => {
          const current = decided[p] ?? (p === CONSENT_PURPOSE.identity_check ? detail?.consent_identity?.decision ?? null : null);
          const on = consentButtons(current, saving !== null);
          const given1 = current === CONSENT_DECISION.granted;
          const n = notices?.items.find(i => i.purpose === p)?.notice ?? null;
          return (
            <div key={p} style={{ display: 'flex', flexDirection: 'column', gap: `${sp[3]}px` }}>
              <div style={{ display: 'flex', flexDirection: 'row', gap: `${sp[4]}px`, alignItems: 'flex-start' }}>
                <Icon name={icon} size={20} /><div style={{ flex: 1 }}><T role="label" color="textHeading">{label}</T></div>
                <Badge tone={given1 ? 'success' : 'neutral'}>{current === CONSENT_DECISION.declined ? 'Declined' : given1 ? 'Given' : 'Not asked'}</Badge>
              </div>
              <ScriptFont.Provider value={script ? SCRIPT_FONT[script] : null}>
                {n ? <KV rows={[[w.what, n.data_items.join('. ')], [w.why, n.body_text], [w.keptFor, n.retention_statement]]} /> : <T role="table">{notices === null ? '…' : say('no_live_notice')}</T>}
              </ScriptFont.Provider>
              <div style={{ display: 'flex', flexDirection: 'row', gap: `${sp[3]}px` }}>
                <div style={{ flex: 1 }}><Button label="Agree" size="md" icon="check" variant="secondary" disabled={locked || !n || !on.agree} onPress={() => void consent(p, CONSENT_DECISION.granted)} /></div>
                <div style={{ flex: 1 }}><Button label="Do not agree" size="md" variant="secondary" disabled={locked || !n || !on.decline} onPress={() => void consent(p, CONSENT_DECISION.declined)} /></div>
              </div>
            </div>
          );
        })}
      </Card>

      <Card title="2. Profile" actions={state(!!caseId)}>
        <Input label="Legal name" value={legal} onChangeText={setLegal} hint="As printed on the PAN card." />
        <Input label="Display name" value={display} onChangeText={setDisplay} />
        <Input label="Employee code" value={code} onChangeText={setCode} autoCapitalize="none" />
        <Input label="Phone number" value={num} onChangeText={setNum} keyboardType="phone-pad" hint="The number the worker activates the app with." />
        <Button label={caseId ? 'Record started' : 'Start the record'} icon="user" size="md" disabled={!!caseId || busy || !legal.trim() || !code.trim() || !num.trim()} onPress={() => void start()} />
      </Card>

      <Card title="3. Role" actions={state(!!caseId)}>
        <T role="table">Proposed here. The reviewer confirms role and role type at approval.</T>
        <Note icon="info">Role, role type, date of birth, gender and emergency contact are set by the reviewer. They are not entered on the phone in this version.</Note>
      </Card>

      <Card title="4. Papers" actions={state(docsDone)}>
        <T role="table">{`${DOCS.filter(d => has(d.kind)).length} of 3 captured by you, so each is flagged as assisted. Then type the PAN and the bank account from the papers. A reviewer checks them by hand.`}</T>
        {DOCS.map(d => (
          <div key={d.kind} style={{ display: 'flex', flexDirection: 'column', gap: `${sp[3]}px` }}>
            <div style={{ display: 'flex', flexDirection: 'row', gap: `${sp[4]}px`, alignItems: 'flex-start' }}>
              <Icon name={d.icon} size={20} /><div style={{ flex: 1 }}><T role="label" color="textHeading">{d.name}</T><T role="caption">{d.why}</T></div>
              <div style={{ display: 'flex', alignItems: 'flex-end' }}><Badge tone={has(d.kind) ? 'success' : 'neutral'}>{has(d.kind) ? 'Captured' : 'Not taken'}</Badge></div>
            </div>
            <Button label={has(d.kind) ? 'Retake' : 'Take photo'} icon="camera" size="md" variant="secondary" disabled={locked || !given || busy} onPress={() => void doc(d.kind)} />
          </div>
        ))}
        <div style={{ display: 'flex', flexDirection: 'column', gap: `${sp[4]}px` }}>
          <div style={{ display: 'flex', flexDirection: 'row', gap: `${sp[4]}px`, alignItems: 'flex-start' }}>
            <Icon name="file-text" size={20} /><div style={{ flex: 1 }}><T role="label" color="textHeading">PAN and bank numbers</T><T role="caption">Typed from the papers. A reviewer checks each against its paper. They are not read by the app.</T></div>
            <Badge tone={idsDone ? 'success' : 'neutral'}>{idsDone ? 'Saved' : 'Not saved'}</Badge>
          </div>
          <Input label="PAN number" value={ids.pan_number} onChangeText={t => setIds(x => ({ ...x, pan_number: t }))} autoCapitalize="none" error={ids.pan_number && problems.pan_number ? problems.pan_number : undefined} hint="For example ABCDE1234F." />
          <Input label="Name on the PAN card" value={ids.pan_name} onChangeText={t => setIds(x => ({ ...x, pan_name: t }))} />
          <Input label="Bank account number" value={ids.bank_account_number} onChangeText={t => setIds(x => ({ ...x, bank_account_number: t }))} keyboardType="number-pad" error={ids.bank_account_number && problems.bank_account_number ? problems.bank_account_number : undefined} hint="9 to 18 digits." />
          <Input label="IFSC" value={ids.ifsc} onChangeText={t => setIds(x => ({ ...x, ifsc: t }))} autoCapitalize="none" error={ids.ifsc && problems.ifsc ? problems.ifsc : undefined} hint="For example SBIN0001234." />
          <Input label="Name on the bank account" value={ids.bank_holder_name} onChangeText={t => setIds(x => ({ ...x, bank_holder_name: t }))} />
          <Button label={idsDone ? 'Numbers saved' : 'Save the numbers'} icon="check" size="md" variant="secondary" disabled={locked || !given || busy || !identifiersComplete(ids) || idsDone} onPress={() => void saveIds()} />
        </div>
      </Card>

      <Card title="5. Face" actions={state(faceDone)}>
        <div style={{ display: 'flex', flexDirection: 'row', gap: `${sp[5]}px`, alignItems: 'center' }}>
          <div style={{ width: 80, height: 80, borderRadius: 40, border: `${hairline}px solid ${c.borderDefault}`, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}><Icon name="scan-face" size={40} color={c.textSuccess} /></div>
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: `${sp[2]}px` }}>
            <T role="label" color="textHeading">{fc.label}</T>
            <T role="table">{fc.text}</T>
          </div>
        </div>
        <Button label={detail?.face_enrolled || selfie ? 'Retake selfie' : 'Take selfie'} icon="camera" size="md" variant="secondary" disabled={locked || !given || faceDeclined || busy} onPress={() => void face()} />
      </Card>

      <Actions>
        <Button label="Submit for review" icon="send" disabled={!ready || busy} onPress={() => void submit()} />
        <T role="caption" style={{ textAlign: 'center' }}>Submit stays off while any step is open. The record is tagged as enrolled by you.</T>
      </Actions>
      {msg ? <Alert tone={msg.tone} title={msg.tone === 'success' ? 'Done' : 'Not done'}>{msg.text}</Alert> : null}

      <Card title="Enrolments you started" subtitle={`${list.length} ${list.length === 1 ? 'record' : 'records'}, newest first.${list.some(l => l.state === ONBOARDING_CASE_STATE.sent_back) ? ` ${list.filter(l => l.state === ONBOARDING_CASE_STATE.sent_back).length} needs a retake.` : ''}`}>
        <div>
          {list.length === 0 ? <T role="table">You have not enrolled anyone yet.</T> : list.map((l, i) => {
            const [, word, tone] = caseWord(l.state);
            const fixable = l.state === ONBOARDING_CASE_STATE.sent_back || l.state === ONBOARDING_CASE_STATE.collecting;
            return (
              <ListRow key={l.case_id} last={i === list.length - 1} name={l.display_name} badge={<Badge tone={tone} dot>{word}</Badge>}
                why={`${l.submitted_at ? `Submitted ${new Date(l.submitted_at).toLocaleDateString('en-GB', { weekday: 'long' })}. ` : 'Not submitted. '}${l.review_note ?? ''}`}>
                {fixable ? <LinkRow label="Open and fix" onPress={() => void open(l)} /> : null}
              </ListRow>
            );
          })}
        </div>
      </Card>
      <Definitions items={[
        { term: 'Supervisor mode', definition: "Enrolment run on the supervisor's phone for a worker who has no app set up yet. The record names the supervisor as the person who enrolled." },
        { term: 'Consent', definition: "The worker's own decision on the data notice, shown on this phone. Face consent is a separate decision." },
        { term: 'Role type', definition: 'Post-bound or mobile. Set by the reviewer at approval.' },
        { term: 'Sent back', definition: 'A reviewer returned the record with a reason. Fix the named item and submit again.' },
        { term: 'Deploy gate', definition: 'A record can be assigned to a post only once it is approved and every required item is present.' },
      ]} sources="Screen ADM-01 in the design pack. Records from E04, E10, E11, E12, E89 and E114." />
    </Screen>
  );
}
