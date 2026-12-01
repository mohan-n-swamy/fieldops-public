// Field worker containers: Today (FA-01), punch capture (FA-02), location trail status & setup, and unscheduled tabs.
// Ported from design/v2/FA-01-today.html, FA-01-today-on-duty.html, and FA-02-capture.html in pure React DOM.
import { useCallback, useEffect, useState } from 'react';
import { DIRECTION } from '@backend/shared/state-codes';
import type { Direction } from '@backend/shared/attendance-event';
import type { MePosts, OwnLocationToday } from '@backend/shared/wire';
import { androidBridge } from '@/field/platform/bridge';
import { trailFixes, trailLine, type TrailStatus } from '../../location/trailRules';
import type { Phone, TodayState } from '../compose';
import { say } from '../messages';
import { opensCapture } from '../model';
import { distanceM } from '../../checkin/geo';
import { punchUnsettled, reviewLine } from '../../checkin/status';
import { hairline, radius, sp } from '../../ui/theme';
import { Actions, Alert, Answer, Badge, Button, Card, Choice, Definitions, Header, Icon, Input, KV, LinkRow, Note, Screen, StatTile, StatusRow, T, Tag, useTheme } from '../../ui/kit';

export type Step = { id: 'capture'; direction: Direction; usePin?: boolean } | { id: 'consent' } | { id: 'enrol' } | { id: 'trail' } | { id: 'trail_setup' };
export interface TabProps { phone: Phone; open(step: Step): void; goTab(id: string): void; signOut(): void }

const hhmm = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
const longDate = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
const BUTTON: Record<Direction, string> = { 1: 'Check in', 2: 'Check out', 3: 'Start break', 4: 'End break' };
const BUTTON_ICON = { 1: 'log-in', 2: 'log-out', 3: 'coffee', 4: 'play' } as const;
const BLOCKED = { staff_not_active: say('not_active'), no_assignment: 'You have no shift today.' } as const;
const failWord = (r: { ok: false; code: string } | { ok: false; reason: string }) => say('reason' in r ? r.reason : r.code);
const TODAY_POLL_MS = 45_000;
const hm = (min: number) => `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`;

export function TodayScreen({ phone, open, goTab, signOut }: TabProps) {
  const [st, setSt] = useState<TodayState | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [sched, setSched] = useState<{ name: string } | null>(null);
  const [fix, setFix] = useState<{ lat_e6: number; lng_e6: number; accuracy_m: number } | null>(null);
  const [trail, setTrail] = useState<TrailStatus | null>(null);
  const reload = useCallback(async () => {
    const t = await phone.loadToday(); setSt(t); setLoaded(true); setTrail(await phone.refreshTrailStatus());
    const p = await phone.mePosts(); const ref = t?.today.shifts[0]?.schedule_ref;
    setSched(p.ok ? p.data.schedules.find(x => x.schedule_ref === ref) ?? null : null);
    const last = [...(await phone.ports.outbox.list())].reverse().find(r => r.status !== 'parked' && r.payload.geo);
    setFix(last?.payload.geo ?? null);
  }, [phone]);
  useEffect(() => { void reload(); }, [reload]);
  const unsettled = st !== null && punchUnsettled(st.status);
  useEffect(() => {
    if (!unsettled) return;
    const t = setInterval(() => { void phone.sync().then(reload); }, TODAY_POLL_MS);
    return () => clearInterval(t);
  }, [unsettled, phone, reload]);
  const onDuty = st !== null && st.screen.mode !== 'off' && st.screen.mode !== 'blocked';
  useEffect(() => {
    if (!onDuty) return;
    const t = setInterval(() => { void phone.refreshTrailStatus().then(setTrail); }, 15_000);
    return () => clearInterval(t);
  }, [onDuty, phone]);
  const now = phone.ports.now();
  if (st === null) {
    return (
      <Screen><Header title="Today" sub={longDate(now.toISOString())} />
        <Answer>{loaded ? say('today_not_loaded') : 'Loading your shift.'}</Answer>
        <LinkRow label="Sign out of this phone" onPress={signOut} note={`Version ${phone.device.app_version}`} />
      </Screen>
    );
  }
  const s = st.screen; const sh = s.shift;
  const review = reviewLine(st.status.items);
  async function press(d: Direction) {
    if (opensCapture(d)) return open({ id: 'capture', direction: d });
    const r = await phone.punch(d);
    setNote(r.ok ? null : failWord(r));
    await reload();
  }
  const answer = s.mode === 'blocked' ? BLOCKED[s.blocked!]
    : s.pin_locked ? say('pin_locked')
    : s.mode === 'off' ? `${review.state === 'Clear' ? 'You are ready to check in.' : 'Your last punch is waiting for a supervisor.'}${sh ? ` Your shift starts at ${hhmm(sh.planned_start)}.` : ''}`
    : s.mode === 'on_break' ? `You are on break. Started at ${hhmm(s.break_started_at!)}.`
    : `You are on duty at ${sh?.post ?? 'your post'}, on shift for ${s.since ? hm(Math.max(0, Math.round((now.getTime() - Date.parse(s.since)) / 60000))) + ' min' : ''}.${review.state === 'Held' ? ' A supervisor has to confirm your last punch.' : ''}`;
  const brk = { count: st.today.day?.breaks_taken ?? 0, minutes: st.today.day?.break_minutes ?? 0 };
  const day = st.today.day;
  const onMin = day?.on_shift_since && s.mode === 'on_duty' ? day.minutes_on_shift + Math.max(0, Math.round((now.getTime() - Date.parse(st.today.server_now)) / 60000))
    : s.since ? Math.max(0, Math.round((now.getTime() - Date.parse(s.since)) / 60000)) : 0;
  const planMin = sh ? Math.round((Date.parse(sh.planned_end) - Date.parse(sh.planned_start)) / 60000) : 0;
  const face = s.readiness.face;
  const sync = s.sync.headline;
  return (
    <Screen>
      <Header title="Today" sub={longDate(st.today.server_now)} />
      <Answer>{answer}</Answer>
      {trail && phone.session.get()?.actor_role === 'field_worker' && onDuty && trailFixes(trail).length > 0 ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: `${sp[3]}px` }}>
          {trailFixes(trail).map(f => <Alert key={f.kind} tone={f.kind === 'permission' ? 'danger' : 'warning'} title={f.title}>{f.text}</Alert>)}
          <Button label="Fix it now" icon="map-pin" onPress={() => open({ id: 'trail_setup' })} />
        </div>
      ) : null}
      {st.cached ? <Note icon="wifi-off">Offline. Showing the last loaded shift.</Note> : null}
      {st.status.media.waiting > 0 ? <Note icon="cloud-upload">Your photo is still sending. Your punch waits for it.</Note> : null}

      {s.mode === 'off' || s.mode === 'blocked' ? (
        sh || st.view.needs_post_pick ? (
          <Card title="Today's shift" actions={<Badge tone="success" dot>Assigned</Badge>}>
            {sh ? <KV rows={[['Shift', `${hhmm(sh.planned_start)} to ${hhmm(sh.planned_end)}`], ['Branch', sh.branch], ['Post', sh.post]]} />
              : <KV rows={st.view.shifts.map((x, i): [string, string] => [`Post ${i + 1}`, `${x.post.name}, ${x.branch.name}`])} />}
          </Card>
        ) : null
      ) : (
        <Card title={s.mode === 'on_break' ? 'On break' : 'On shift'} actions={s.mode === 'on_break' ? <Badge tone="info" dot>On break</Badge> : <Badge tone="success" dot>On duty</Badge>}>
          {s.mode === 'on_break'
            ? <StatTile label="Break time" value={String(Math.max(0, Math.round((now.getTime() - Date.parse(s.break_started_at!)) / 60000)))} unit="min" sub={`On shift before the break: ${hm(Math.max(0, Math.round((Date.parse(s.break_started_at!) - Date.parse(s.since ?? s.break_started_at!)) / 60000)))} min.`} />
            : <StatTile label="Time on shift" value={hm(onMin)} unit="min" meter={planMin > 0 ? { value: onMin, max: planMin, tone: 'success' } : undefined}
                sub={s.since ? `Checked in at ${hhmm(s.since)}.${sh && planMin > 0 ? ` ${Math.min(100, Math.round((100 * onMin) / planMin))}% of the ${hm(planMin).replace(' h 00', ' h')} shift. Ends at ${hhmm(sh.planned_end)}.` : ''}` : undefined} />}
          <KV rows={[
            ...(sh ? [['Shift', `${sched ? `${sched.name}, ` : ''}${hhmm(sh.planned_start)} to ${hhmm(sh.planned_end)}`] as [string, string], ['Branch', sh.branch] as [string, string], ['Post', sh.post] as [string, string]] : []),
            ...(s.since ? [['Check-in', `${hhmm(s.since)}, ${face === 'granted' ? 'face and location' : 'PIN and location'}`] as [string, string]] : []),
            ['Breaks', `${brk.count} taken, ${brk.minutes} min`],
          ]} />
        </Card>
      )}

      <Actions>
        {s.primary ? <Button label={BUTTON[s.primary]} icon={BUTTON_ICON[s.primary]} onPress={() => void press(s.primary!)} /> : null}
        {s.secondary ? <Button label={BUTTON[s.secondary]} icon={BUTTON_ICON[s.secondary]} variant="secondary" onPress={() => void press(s.secondary!)} /> : null}
        {s.mode === 'off' && s.primary === DIRECTION.in && face === 'granted' ? <LinkRow center label="Face check not working? Use your PIN" onPress={() => open({ id: 'capture', direction: DIRECTION.in, usePin: true })} /> : null}
        {s.primary === DIRECTION.out ? <T role="caption" style={{ textAlign: 'center' }}>{face === 'granted' ? 'Check out takes a photo and your location.' : 'Check out takes your PIN and your location.'}</T> : null}
        {s.primary === DIRECTION.in ? <T role="caption" style={{ textAlign: 'center' }}>{face === 'granted' ? 'The next screen takes a photo and your location.' : 'The next screen takes your PIN and your location.'}</T> : null}
        {face === 'needs_consent' ? <Button label="Consent and notice" variant="secondary" icon="shield-check" onPress={() => open({ id: 'consent' })} /> : null}
      </Actions>

      {s.mode === 'off' || s.mode === 'blocked' ? (
        <Card title="Readiness" subtitle="What the phone checks before a punch.">
          <div>
            <StatusRow icon="map-pin" name="Location" why={sh ? `Taken when you check in. Post radius ${sh.radius_m} m.` : 'Taken when you check in.'} state="At punch" />
            <StatusRow icon="scan-face" name="Face" tone={face === 'granted' ? 'success' : 'neutral'}
              why={face === 'granted' ? 'It is matched when you take the check-in photo.' : face === 'needs_consent' ? 'Choose on the consent screen first.' : 'Check in with your PIN and location.'}
              state={face === 'granted' ? 'Ready' : face === 'needs_consent' ? 'Choose' : 'PIN'} />
            {trail && phone.session.get()?.actor_role === 'field_worker' ? (() => { const l = trailLine(trail, hhmm); return <StatusRow icon="map-pin" name="Location trail" tone={l.tone} why={l.why} state={l.state} />; })() : null}
            {review.state !== 'Clear' ? <StatusRow icon="shield-check" name="Check-in review" tone={review.tone} why={review.why} state={review.state} /> : null}
            <StatusRow icon={s.readiness.network === 'online' ? 'wifi' : 'wifi-off'} name="Network" tone={s.readiness.network === 'online' ? 'success' : 'warning'} last
              why={s.readiness.network === 'online' ? 'Online. If the signal drops, the punch is saved and sent later.' : 'Offline. The punch is saved and sent later.'} state={s.readiness.network === 'online' ? 'Ready' : 'Offline'} />
          </div>
        </Card>
      ) : (
        <Card title="Status" subtitle="Checked live while you are on duty.">
          <div>
            {fix && sh ? (() => {
              const d = distanceM(fix, { lat_e6: st.today.shifts[0]!.post.fence.lat_e6, lng_e6: st.today.shifts[0]!.post.fence.lng_e6 }); const inside = d <= sh.radius_m;
              return <StatusRow icon="map-pin" name="Location" tone={inside ? 'success' : 'warning'} why={`${inside ? 'Inside' : 'Outside'} the post area. ${d} m from the centre, radius ${sh.radius_m} m.`} state={inside ? 'Inside' : 'Outside'} />;
            })() : null}
            {trail && phone.session.get()?.actor_role === 'field_worker' ? (() => { const l = trailLine(trail, hhmm); return <StatusRow icon="map-pin" name="Location trail" tone={l.tone} why={l.why} state={l.state} />; })() : null}
            <StatusRow icon="shield-check" name="Check-in review" tone={review.tone} why={review.why} state={review.state} />
            <StatusRow icon="smartphone" name="Phone" tone={phone.device.rooted || phone.device.emulator ? 'warning' : 'success'}
              why={phone.device.rooted || phone.device.emulator ? 'This phone has a device warning. A supervisor sees it.' : 'No device warnings on this phone.'} state={phone.device.rooted || phone.device.emulator ? 'Warning' : 'OK'} />
            <StatusRow icon="cloud-upload" name="Sync" tone={sync === 'all_synced' ? 'success' : sync === 'needs_support' ? 'danger' : 'warning'}
              why={sync === 'all_synced' ? 'Your punches reached the server. Nothing is waiting on the phone.' : sync === 'waiting_to_send' ? `${s.sync.waiting} waiting on the phone. They go when the signal returns.` : sync === 'waiting_for_manager' ? 'Held for a supervisor to review.' : 'Tell the ops desk.'}
              state={sync === 'all_synced' ? 'Sent' : sync === 'waiting_to_send' ? 'Waiting' : sync === 'waiting_for_manager' ? 'Held' : 'Support'} />
            <StatusRow icon="bell" name="Messages" last why="Messages from your supervisor are not available yet." state="Later" />
          </div>
          <LinkRow label="Open the sync queue" onPress={() => goTab('hours')} />
        </Card>
      )}
      {s.mode === 'on_break' ? <Note>A supervisor sees you as on break until you end it.</Note> : null}
      {phone.session.get()?.actor_role === 'field_worker' ? <LinkRow label="What is recorded about my location today" onPress={() => open({ id: 'trail' })} /> : null}
      {note ? <Alert tone="danger" title="Not done">{note}</Alert> : null}
      <Definitions items={[
        { term: 'On shift', definition: 'Time since your check-in, less your breaks, against the shift length.' },
        { term: 'Check-in review', definition: 'Whether a supervisor has to look at one of your punches.' },
        { term: 'Sync', definition: 'Punches are saved on the phone first and sent when there is signal.' },
        { term: 'Post area', definition: 'The circle around your post where a punch counts as inside.' },
        { term: 'Break', definition: 'A break stops your time on shift until you end it.' },
      ]} sources="Screens FA-01 and FA-01 on duty in the design pack. Shift from E05." />
      <LinkRow label="Sign out of this phone" onPress={signOut} note={`Version ${phone.device.app_version}`} />
    </Screen>
  );
}

export function CaptureScreen({ phone, direction, usePin, back }: { phone: Phone; direction: Direction; usePin?: boolean; back(): void }) {
  const { c } = useTheme();
  const [st, setSt] = useState<TodayState | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pin, setPin] = useState(!!usePin);
  const [post, setPost] = useState<string | null>(null);
  const [fixNow, setFixNow] = useState<{ lat_e6: number; lng_e6: number; accuracy_m: number } | null>(null);
  const [sched, setSched] = useState<string | null>(null);
  const [allPosts, setAllPosts] = useState<MePosts['posts']>([]);
  const [offPlan, setOffPlan] = useState('');
  useEffect(() => {
    void phone.todayState().then(setSt);
    void phone.mePosts().then(p => setAllPosts(p.ok ? p.data.posts : []));
    void phone.ports.geo.getFix().then(f => setFixNow(f ? { lat_e6: Math.round(f.lat_deg * 1e6), lng_e6: Math.round(f.lng_deg * 1e6), accuracy_m: f.accuracy_m } : null));
    void Promise.all([phone.mePosts(), phone.todayState()]).then(([p, t]) => setSched(p.ok ? p.data.schedules.find(x => x.schedule_ref === t?.today.shifts[0]?.schedule_ref)?.name ?? null : null));
  }, [phone]);
  const needsPost = !!st?.view.needs_post_pick && direction === DIRECTION.in;
  const face = st?.screen.readiness.face === 'granted' && !pin;
  const pickable = needsPost ? allPosts : [];
  const picked = pickable.find(x => x.post_ref === post);
  const onPlan = !picked || (st?.view.plan_post_refs.includes(picked.post_ref) ?? false);
  const shown = st?.screen.shift ? { post: st.screen.shift.post, branch: st.screen.shift.branch } : picked ? { post: picked.post_name, branch: picked.branch_name } : null;
  async function go() {
    setBusy(true); setNote(null);
    const r = await phone.punch(direction, needsPost ? { post_ref: post, off_plan_reason: onPlan ? null : offPlan.trim() } : undefined, { usePin: pin });
    setBusy(false);
    if (r.ok) back(); else setNote(failWord(r));
  }
  const word = BUTTON[direction];
  const fence = picked?.fence ?? st?.today.shifts[0]?.post.fence ?? null;
  const where = fixNow && fence ? { d: distanceM(fixNow, fence), inside: distanceM(fixNow, fence) <= fence.radius_m } : null;
  const sh = st?.screen.shift;
  return (
    <Screen>
      <Header title={word} sub={shown ? `${shown.post}, ${shown.branch}` : undefined} back={back} backLabel="Back to Today" />
      <Answer>{face ? 'Take one clear photo of your face. Your location is taken with it.' : 'Your PIN and your location are taken with this punch.'}</Answer>
      {needsPost ? (
        <Card title="Your post" subtitle="Choose the post you are at now.">
          <Choice<string> label="Post" value={post} onSelect={setPost} options={pickable.map(x => ({ value: x.post_ref, label: x.post_name, sub: `${x.branch_name}${st?.view.plan_post_refs.includes(x.post_ref) ? '. On your plan' : ''}` }))} />
          {!onPlan ? <Input label="Why this post" value={offPlan} onChangeText={setOffPlan} hint="This post is not on your plan. A supervisor sees the reason." /> : null}
        </Card>
      ) : null}
      {face ? (
        <div style={{ minHeight: 180, backgroundColor: c.surfaceInset, border: `${hairline}px solid ${c.borderSubtle}`, borderRadius: radius[2], padding: `${sp[4]}px`, display: 'flex', flexDirection: 'column', gap: `${sp[4]}px`, alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', flexDirection: 'row', justifyContent: 'space-between', alignSelf: 'stretch' }}><T role="caption">Front camera</T><Badge tone="neutral">Opens when you tap</Badge></div>
          <div style={{ width: 96, height: 128, borderRadius: 48, border: `${hairline}px dashed ${c.accent}`, display: 'flex', alignItems: 'center', justifyContent: 'center' }}><Icon name="scan-face" size={40} /></div>
          <div style={{ display: 'flex', flexDirection: 'row', gap: `${sp[3]}px`, alignItems: 'center' }}><Icon name="eye" size={16} /><T role="label" color="textHeading">Liveness check: blink once</T></div>
        </div>
      ) : null}
      <div style={{ display: 'flex', flexDirection: 'row', flexWrap: 'wrap', gap: `${sp[3]}px` }}>
        {where ? <Tag icon="map-pin">{`${where.inside ? 'Inside' : 'Outside'} post area, ${where.d} m`}</Tag> : <Tag icon="map-pin">Location taken at the punch</Tag>}
        {fixNow ? <Tag icon="crosshair">{`Accuracy ${Math.round(fixNow.accuracy_m)} m`}</Tag> : null}
        <Tag icon={phone.online() ? 'wifi' : 'wifi-off'}>{phone.online() ? 'Online' : 'Offline'}</Tag>
      </div>
      <Actions>
        <Button label={face ? `Take photo and ${word.toLowerCase()}` : word} icon={face ? 'camera' : BUTTON_ICON[direction]} disabled={busy || (needsPost && (post === null || (!onPlan && !offPlan.trim())))} onPress={() => void go()} />
        {st?.screen.readiness.face === 'granted' ? <LinkRow center label={pin ? 'Use the face check instead' : 'Face check not working? Use your PIN'} onPress={() => setPin(x => !x)} /> : null}
      </Actions>
      {note ? <Alert tone="danger" title="Not saved">{note}</Alert> : null}
      <Note icon="shield-check">{face ? 'Your photo is matched to the face you enrolled. If it does not match, the punch is still saved and a supervisor reviews it.' : 'A supervisor reviews a punch made with the PIN.'}</Note>
      <Card title="This punch" subtitle="No signal? It waits on the phone and is sent later.">
        <KV rows={[
          ['Type', word], ...(sh ? [['Shift', `${sched ? `${sched}, ` : ''}${hhmm(sh.planned_start)} to ${hhmm(sh.planned_end)}`] as [string, string]] : []), ['Post', shown?.post ?? ''], ['Time', `${hhmm(phone.ports.now().toISOString())}, phone clock`],
          ...(where && fence ? [['Location', `${where.d} m from the post centre, radius ${fence.radius_m} m${fixNow ? `, accuracy ${Math.round(fixNow.accuracy_m)} m` : ''}`] as [string, string]] : []),
          ['Method', face ? 'Face and location' : 'PIN and location'],
          ['Phone', `${phone.device.model ?? 'This phone'}, ${phone.device.rooted || phone.device.emulator ? 'device warning' : 'no device warnings'}`], ['Network', phone.online() ? 'Online, sent at once' : 'Offline, sent when the signal returns'],
          ['Rules', 'Face check on. A check-in waits for a supervisor to confirm it. Outside the post area the punch still saves and goes to review.'],
        ]} />
      </Card>
      <Definitions items={[
        { term: 'Face check', definition: 'Your photo is matched to the face you enrolled. A mismatch never blocks the punch; a supervisor reviews it.' },
        { term: 'Liveness', definition: 'A blink shows the photo is of a person, not a picture.' },
        { term: 'Post area', definition: 'The circle around the post. A punch outside it is saved and goes to review.' },
        { term: 'Accuracy', definition: 'How close the phone says its position is, in metres.' },
        { term: 'Phone clock', definition: 'The time on this phone. The server also records when it received the punch.' },
        { term: 'Saved on the phone', definition: 'With no signal the punch waits on the phone and is sent later, with its original time.' },
      ]} sources="Screen FA-02 in the design pack." />
    </Screen>
  );
}

export function NotInSliceScreen({ title }: { title: string }) {
  return (
    <Screen>
      <Header title={title} />
      <Answer>This section is not available yet.</Answer>
      <Card><Note>Nothing is lost: your punches and hours are on Today and Hours.</Note></Card>
    </Screen>
  );
}

export function TrailScreen({ phone, back, openConsent }: { phone: Phone; back(): void; openConsent(): void }) {
  const [r, setR] = useState<{ ok: true; data: OwnLocationToday } | { ok: false; code: string } | null>(null);
  const [trail, setTrail] = useState<TrailStatus | null>(null);
  useEffect(() => { void phone.myLocationToday().then(setR); void phone.refreshTrailStatus().then(setTrail); }, [phone]);
  const d = r?.ok ? r.data : null;
  const line = trail ? trailLine(trail, hhmm) : null;
  return (
    <Screen>
      <Header title="My location today" sub="What is recorded about it" back={back} backLabel="Back to Today" />
      <Answer>{d ? (d.count === 0 ? 'Nothing is recorded about your location today.' : `${d.count} ${d.count === 1 ? 'point is' : 'points are'} recorded about your location today.`) : r && !r.ok ? say(r.code) : 'Loading.'}</Answer>
      {d ? (
        <Card title="Recorded today" subtitle="Counted by the server since midnight, in the branch time zone.">
          <KV rows={[
            ['Points', String(d.count)], ['First', d.first_at ? hhmm(d.first_at) : 'None yet'], ['Last', d.last_at ? hhmm(d.last_at) : 'None yet'],
            ['Kept for', d.retention_days === null ? 'The office has not set this yet, so nothing is stored' : `${d.retention_days} days, then deleted`],
            ['Your consent', d.consent ? 'You agreed' : 'Not given'], ['Recording', d.recording ? 'Yes, while you are on shift' : 'No'],
          ]} />
        </Card>
      ) : null}
      {line ? (
        <Card title="On this phone" actions={<Badge tone={line.tone} dot>{line.state}</Badge>}>
          <T role="table">{line.why}</T>
          {trail ? <KV rows={[['Waiting to send', String(trail.waiting)], ['Last point taken', trail.last_at ? hhmm(trail.last_at) : 'None yet']]} /> : null}
        </Card>
      ) : null}
      <Card title="When it is recorded">
        <Note icon="log-in">It starts when you check in, also when a supervisor still has to confirm the check-in.</Note>
        <Note icon="coffee">It pauses during a break and starts again when you end the break.</Note>
        <Note icon="log-out">It stops when you check out or sign out.</Note>
        <Note icon="eye">Your supervisor, your ops head and the owner can see it. It is never recorded while you are off shift.</Note>
      </Card>
      <Actions><Button label="Change my location choice" variant="secondary" icon="shield-check" onPress={openConsent} /></Actions>
      <T role="caption">Stopping it does not stop you working. Your supervisor will see that location is off.</T>
    </Screen>
  );
}

export function TrailSetupScreen({ phone, back }: { phone: Phone; back(): void }) {
  const [trail, setTrail] = useState<TrailStatus | null>(null);
  const look = useCallback(async () => setTrail(await phone.refreshTrailStatus()), [phone]);
  useEffect(() => {
    void look();
    const onVis = () => { if (document.visibilityState === 'visible') void look(); };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('focus', onVis);
    return () => { document.removeEventListener('visibilitychange', onVis); window.removeEventListener('focus', onVis); };
  }, [look]);
  const always = trail?.perm === 'always';
  async function allow() {
    androidBridge()?.openLocationSettings();
    await phone.trailAskAlways();
    await look();
  }
  const battery = () => { androidBridge()?.requestBatteryExemption(); };
  return (
    <Screen>
      <Header title="Keep location on" sub="Two settings, once" back={back} backLabel="Back to Today" />
      <Answer>Your phone will stop the app when the screen is off unless you set these two things.</Answer>
      <Card title="1. Location: Allow all the time" actions={<Badge tone={always ? 'success' : 'danger'} dot>{always ? 'Done' : 'Not done'}</Badge>}>
        <T role="table">fieldops records where you are while you are on shift, with the screen off. For that, the phone needs Allow all the time. While using the app is not enough.</T>
        <T role="table">Tap the button. On the page that opens, choose Location, then Allow all the time.</T>
        <Button label="Open location settings" icon="map-pin" onPress={() => void allow()} />
        <LinkRow label="The page did not open? Open the app settings" onPress={() => { androidBridge()?.openAppSettings(); }} />
      </Card>
      <Card title="2. Battery: no limits for this app" actions={<Badge tone={trail?.battery_ok ? 'success' : 'warning'} dot>{trail?.battery_ok ? 'Done' : 'Not done'}</Badge>}>
        <T role="table">Phones save battery by stopping apps. Open the battery settings, find fieldops, and choose Don&apos;t optimise or Allow background activity.</T>
        <T role="table">Tap below after turning battery restrictions off.</T>
        <Button label="Open battery settings" icon="shield-check" variant="secondary" onPress={battery} />
        <Button label={trail?.battery_ok ? 'I turned it back on' : 'Done, I turned it off'} variant="ghost" onPress={() => void phone.trailBatteryDone(!trail?.battery_ok).then(look)} />
      </Card>
      <T role="caption">Your check-in does not wait for this. But if these are not set, your trail can have gaps.</T>
    </Screen>
  );
}
