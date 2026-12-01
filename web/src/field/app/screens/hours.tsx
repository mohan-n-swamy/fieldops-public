// FA-03 My attendance and hours. Ported from design/v2/FA-03-my-attendance.html in pure React DOM.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { AUDIT_REASON, CORRECTION_KIND, CORRECTION_REASON, CORRECTION_STATE, DIRECTION } from '@backend/shared/state-codes';
import type { HoursResponse, MePosts, MeWeek, OwnCorrectionRow } from '@backend/shared/wire';
import type { Phone, TodayState } from '../compose';
import { answerLine, atTime, dayKind, kindsFor, markInfo, periodRange, punchOptions, summarise, type Period } from '../hoursModel';
import { say } from '../messages';
import { syncBadge } from '../../ui/states';
import { Actions, Alert, Answer, Badge, Button, Card, Choice, Definitions, Header, Input, KV, LinkRow, Note, Row, Screen, Select, StatTile, T, Tabs, useTheme } from '../../ui/kit';
import { hairline, sp } from '../../ui/theme';

const REASON_WORD: Record<number, string> = {
  [CORRECTION_REASON.forgot_check_in]: 'Forgot to check in', [CORRECTION_REASON.forgot_check_out]: 'Forgot to check out', [CORRECTION_REASON.no_signal]: 'No signal',
  [CORRECTION_REASON.phone_problem]: 'Phone problem', [CORRECTION_REASON.face_check_failed]: 'Face check failed', [CORRECTION_REASON.wrong_post]: 'Wrong post', [CORRECTION_REASON.other]: 'Other',
};
const KIND_WORD: Record<number, string> = { [CORRECTION_KIND.add_missed_in]: 'check-in', [CORRECTION_KIND.add_missed_out]: 'check-out', [CORRECTION_KIND.change_time]: 'time change', [CORRECTION_KIND.void]: 'remove punch' };
const STATE_BADGE: Record<number, { word: string; tone: 'success' | 'danger' | 'neutral' | 'info' }> = {
  [CORRECTION_STATE.requested]: { word: 'Waiting', tone: 'neutral' }, [CORRECTION_STATE.approved]: { word: 'Approved', tone: 'success' },
  [CORRECTION_STATE.rejected]: { word: 'Rejected', tone: 'danger' }, [CORRECTION_STATE.withdrawn]: { word: 'Withdrawn', tone: 'neutral' }, [CORRECTION_STATE.superseded]: { word: 'Replaced', tone: 'neutral' },
};
const localDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dayLabel = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).replace(',', '');
const dayShort = (d: string) => ({ wd: new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' }), dm: new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }) });
const dayName = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' });
const longDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
const hhmm = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
const hm = (min: number) => `${Math.floor(min / 60)} h${min % 60 ? ` ${String(min % 60).padStart(2, '0')}` : ''}`;
const DIR_WORD: Record<number, string> = { [DIRECTION.in]: 'check-in', [DIRECTION.out]: 'check-out' };

export function HoursScreen({ phone, signOut }: { phone: Phone; signOut(): void }) {
  const { c } = useTheme();
  const today = localDate(phone.ports.now());
  const [period, setPeriod] = useState<Period>('this_week');
  const [week, setWeek] = useState<MeWeek | null>(null);
  const [hours, setHours] = useState<HoursResponse | null>(null);
  const [posts, setPosts] = useState<MePosts | null>(null);
  const [mine, setMine] = useState<OwnCorrectionRow[]>([]);
  const [items, setItems] = useState<TodayState['status']['items']>([]);
  const [shift, setShift] = useState<TodayState['today']['shifts'][number] | null>(null);
  const [offline, setOffline] = useState(false);
  const [pick, setPick] = useState<string | null>(null);
  const [kind, setKind] = useState<number | null>(null);
  const [at, setAt] = useState('');
  const [why, setWhy] = useState('');
  const [reason, setReason] = useState<number>(CORRECTION_REASON.forgot_check_out);
  const [note, setNote] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);

  const load = useCallback(async () => {
    const r = periodRange(period, today);
    const [w, h, p, m, t] = await Promise.all([phone.meWeek(r.from, r.to), phone.meHours(r.from, r.to), phone.mePosts(), phone.myCorrections(), phone.todayState()]);
    setOffline(!w.ok);
    if (w.ok) setWeek(w.data);
    if (h.ok) setHours(h.data);
    if (p.ok) setPosts(p.data);
    if (m.ok) setMine(m.data.items);
    setItems(t?.status.items ?? []); setShift(t?.today.shifts[0] ?? null);
  }, [phone, period, today]);
  useEffect(() => { void load(); }, [load]);

  const sum = useMemo(() => (week ? summarise(week, today) : null), [week, today]);
  const options = useMemo(() => (week && hours ? punchOptions(week, hours, today, (iso, d) => `${dayLabel(localDate(new Date(iso)))}, ${DIR_WORD[d]} ${hhmm(iso)}`, dayLabel, iso => localDate(new Date(iso))) : []), [week, hours, today]);
  const picked = options.find(o => o.key === pick) ?? options[0] ?? null;
  const kinds = picked ? kindsFor(picked) : [];
  const kindNow = kind !== null && kinds.some(k => k.kind === kind) ? kind : kinds[0]?.kind ?? null;
  const sendable = kinds.find(k => k.kind === kindNow)?.send ?? false;
  const needsTime = sendable;
  const instant = picked && kindNow !== null && sendable ? atTime(picked.work_date, at) : null;
  const canSend = sendable && instant !== null && (why.trim() !== '' || reason !== CORRECTION_REASON.other);

  async function send() {
    if (!picked || kindNow === null || instant === null) return;
    const r = await phone.requestCorrection({ kind: kindNow, target_event_ref: picked.target, proposed_value: { effective_at: instant, ...(picked.post_ref ?? shift?.post.post_ref ? { post_ref: (picked.post_ref ?? shift?.post.post_ref)! } : {}) }, reason_code: AUDIT_REASON.other, reason_text: why.trim(), request_reason: reason });
    setNote(r.ok ? { tone: 'success', text: 'Sent. Your supervisor decides.' } : { tone: 'danger', text: say(r.code) });
    if (r.ok) { setAt(''); setWhy(''); void load(); }
  }
  async function withdraw(id: string) {
    const r = await phone.withdrawCorrection(id);
    setNote(r.ok ? { tone: 'success', text: 'Withdrawn.' } : { tone: 'danger', text: say(r.code) });
    void load();
  }
  const schedule = posts?.schedules.find(x => x.schedule_ref === shift?.schedule_ref);
  const weekRange = week ? `${dayShort(week.from).wd} ${dayShort(week.from).dm} to ${dayShort(week.to).wd} ${dayShort(week.to).dm}` : '';
  const total = week?.total_minutes ?? 0;

  return (
    <Screen>
      <Header title="My attendance and hours" sub={new Date(`${today}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })} />
      <Answer>{sum ? answerLine(sum, dayName) : offline ? 'Your hours load when you have signal.' : 'Loading your week.'}</Answer>
      <Tabs tabs={[{ id: 'this_week', label: 'This week' }, { id: 'last_week', label: 'Last week' }, { id: 'month', label: 'Month' }]} active={period} onSelect={id => setPeriod(id as Period)} />
      {offline ? <Note icon="wifi-off">Offline. The week and your requests show when you are online.</Note> : null}

      {week && sum ? (
        <>
          <div style={{ display: 'flex', flexDirection: 'row', gap: `${sp[5]}px` }}>
            <div style={{ flex: 1 }}><StatTile label="Worked" value={String(Math.floor(sum.worked_min / 60))} unit="h" sub="Complete days" /></div>
            <div style={{ flex: 1 }}><StatTile label="Overtime" value="0" unit="h" sub="Not recorded yet" /></div>
            <div style={{ flex: 1 }}><StatTile label="Present" value={String(sum.present)} unit={`of ${sum.planned}`} sub={sum.planned > 0 ? `${Math.round((100 * sum.present) / sum.planned)}% of shift days` : 'No shift days'} /></div>
          </div>

          <Card title={period === 'month' ? 'This month by day' : `${period === 'last_week' ? 'Last week' : 'This week'} by day`} subtitle={period === 'month' ? undefined : weekRange}>
            <div>
              {week.days.map((d, i) => {
                const k = dayKind(d, today); const m = markInfo(d.mark); const ds = dayShort(d.work_date);
                const text = k === 'open' ? `In ${hhmm(d.first_in!)}. Hours count at check-out.`
                  : k === 'missing_out' ? `In ${hhmm(d.first_in!)}, no check-out. Hours count once fixed.`
                  : k === 'done' ? `${hhmm(d.first_in!)} to ${d.last_out ? hhmm(d.last_out) : ''}${d.late_minutes ? `, ${d.late_minutes} min late` : ''}`
                  : k === 'future' ? 'Scheduled' : m ? '' : 'No punch';
                const side = k === 'missing_out' ? 'Not counted' : k === 'open' ? 'Open' : k === 'done' ? hm(d.worked_minutes) : k !== 'future' && m && !m.counts && d.mark !== 'WO' && d.mark !== 'UA' ? '0 h' : '';
                return (
                  <div key={d.work_date} style={{ display: 'flex', flexDirection: 'row', gap: `${sp[5]}px`, padding: `${sp[4]}px 0`, borderBottom: i === week.days.length - 1 ? 'none' : `${hairline}px solid ${c.borderSubtle}` }}>
                    <div style={{ width: 52, flexShrink: 0 }}><T role="label" color="textHeading">{ds.wd}</T><T role="caption">{ds.dm}</T></div>
                    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: `${sp[2]}px` }}>
                      <div style={{ display: 'flex', flexDirection: 'row', flexWrap: 'wrap', gap: `${sp[4]}px` }}>
                        {k === 'future' ? null : m ? <Badge tone={m.tone}>{m.word}</Badge> : null}
                        {k === 'missing_out' ? <Badge tone="danger" dot>Check-out missing</Badge> : k === 'open' ? <Badge tone="info">On shift</Badge> : null}
                      </div>
                      {text ? <T role="table">{text}</T> : null}
                    </div>
                    {side ? <T role="table" color="textHeading" style={{ textAlign: 'right' }}>{side}</T> : null}
                  </div>
                );
              })}
            </div>
          </Card>

          <Card title="Hours for pay" subtitle="Approved and payable hours settle when the day is closed.">
            <KV rows={[
              ['Worked', hm(sum.worked_min)], ['Approved', `${hm(sum.worked_min)} of ${hm(total)}`], ['Overtime', 'Not recorded yet'],
              ['Payable', 'Shown after day-close'],
              ['Day-close', sum.closed_to ? `Closed up to ${longDay(sum.closed_to)}. Later days are open.` : 'No day is closed yet.'],
              ...(schedule ? [['Schedule', `${schedule.name}, ${schedule.start_time} to ${schedule.end_time}`] as [string, string]] : []),
              ...(shift ? [['Post', `${shift.branch.name}, ${shift.post.name}`] as [string, string]] : []),
            ]} />
          </Card>
        </>
      ) : null}

      <Card title="Raise a correction" subtitle="You ask; your supervisor decides. You never edit a punch yourself.">
        {options.length === 0 ? <T role="table">No punch this week to correct.</T> : (
          <>
            <Select<string> label="Which punch" value={picked?.key ?? null} onSelect={v => { setPick(v); setKind(null); }} options={options.map(o => ({ value: o.key, label: o.label }))} />
            <Choice<number> label="What should it be" value={kindNow} onSelect={setKind} options={kinds.map(k => ({ value: k.kind, label: k.label }))} />
            {!sendable && picked ? <Note icon="info">The app sends only a request to add a missing punch. To change or remove a punch, tell your supervisor.</Note> : null}
            {needsTime ? <Input label="Correct time" value={at} onChangeText={setAt} placeholder="hh:mm, 24 hour" hint={`The time you really ${picked?.missing === 'in' ? 'checked in' : 'checked out'}.`} error={at && atTime(picked!.work_date, at) === null ? 'Write it like 18:00.' : undefined} /> : null}
            <Select<number> label="Reason" value={reason} onSelect={setReason} options={Object.entries(REASON_WORD).map(([v, label]) => ({ value: Number(v), label }))} />
            <Input label="Note for your supervisor" value={why} onChangeText={setWhy} multiline placeholder="What happened" />
            <Actions>
              <Button label="Send request" icon="send" disabled={!canSend} onPress={() => void send()} />
              <LinkRow center label="Cancel" onPress={() => { setAt(''); setWhy(''); setPick(null); setKind(null); setNote(null); }} />
            </Actions>
          </>
        )}
        <T role="caption">The request goes to your supervisor&apos;s exception queue. You see the decision here.</T>
      </Card>
      {note ? <Alert tone={note.tone} title={note.tone === 'success' ? 'Done' : 'Not done'}>{note.text}</Alert> : null}

      <Card title="My correction requests" subtitle={`${mine.length} ${mine.length === 1 ? 'request' : 'requests'}`}>
        <div>
          {mine.length === 0 ? <T role="table">You have not asked for a correction.</T> : mine.map((m, i) => {
            const b = STATE_BADGE[m.state] ?? { word: String(m.state), tone: 'neutral' as const };
            return (
              <Row key={m.correction_id} last={i === mine.length - 1}>
                <div style={{ display: 'flex', flexDirection: 'row', justifyContent: 'space-between', gap: `${sp[4]}px` }}>
                  <div style={{ flex: 1 }}>
                    <T role="label" color="textHeading">{`${dayLabel(m.work_date)}, ${KIND_WORD[m.kind] ?? 'correction'}`}</T>
                    <T role="caption">{`${m.proposed_value?.effective_at ? `Asked for ${hhmm(m.proposed_value.effective_at)}. ` : ''}${m.reason_text}${m.decision_note ? ` Supervisor: ${m.decision_note}` : ''}`}</T>
                  </div>
                  <Badge tone={b.tone}>{b.word}</Badge>
                </div>
                {m.state === CORRECTION_STATE.requested ? <LinkRow label="Withdraw" onPress={() => void withdraw(m.correction_id)} /> : null}
              </Row>
            );
          })}
        </div>
      </Card>

      <Card title="Sync queue" subtitle="Punches that are not counted yet.">
        <div>
          {items.length === 0 ? <T role="table">Everything is sent.</T> : items.map((i, n) => {
            const b = syncBadge(i.label);
            return <Row key={i.event_id} last={n === items.length - 1}><div style={{ display: 'flex', flexDirection: 'row', justifyContent: 'space-between', gap: `${sp[4]}px` }}><T role="label" color="textHeading">{`${({ 1: 'Check in', 2: 'Check out', 3: 'Start break', 4: 'End break' } as Record<number, string>)[i.direction]} ${hhmm(i.occurred_at)}`}</T><Badge tone={b.tone}>{b.word}</Badge></div></Row>;
          })}
        </div>
      </Card>

      <Definitions items={[
        { term: 'Worked', definition: 'Hours from complete days. A day with no check-out is not counted until it is fixed.' },
        { term: 'Present', definition: 'Days marked present, against the days you were scheduled so far.' },
        { term: 'Approved', definition: 'Worked hours that a supervisor closed. They settle at day-close.' },
        { term: 'Day-close', definition: 'The point up to which days are final. Later days can still change.' },
        { term: 'Correction request', definition: 'You ask for a change. Your supervisor approves, fixes or rejects it, with a reason.' },
      ]} sources="Screen FA-03 in the design pack. Hours from E08 and E113, requests from E09 and E110." />
      <LinkRow label="Sign out of this phone" onPress={signOut} note={`Version ${phone.device.app_version}`} />
    </Screen>
  );
}
