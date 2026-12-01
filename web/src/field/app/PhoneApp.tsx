// Phone surface root mounted inside web/ (/#/phone, or root when defaultPhone / FieldOpsAndroid is active).
// Hydrates IndexedDB outbox + offline media blobs before calling composePhone.
import { useEffect, useState } from 'react';
import { runtimePhoneConfig } from '@/field/platform/bridge';
import { hydrateMediaUri } from '@/field/platform/media';
import { initBrowserStorage } from '@/field/platform/sqlite';
import { sqliteOutbox } from '../checkin/native/sqliteOutbox';
import { composePhone, type Phone } from './compose';
import { say } from './messages';
import { tabsFor, type RootRoute } from './model';
import { ActivateScreen, ConsentScreen } from './screens/firstRun';
import { CaptureScreen, NotInSliceScreen, TodayScreen, TrailScreen, TrailSetupScreen, type Step } from './screens/field';
import { HoursScreen } from './screens/hours';
import { CoverageScreen, EnrolScreen, ExceptionsScreen } from './screens/supervisor';
import { NoticeDialog, PinDialog } from '../ui/dialog';
import { Alert, Answer, Header, Screen, TabBar, ThemeProvider } from '../ui/kit';
import '../ui/fonts.css';

export default function PhoneApp() {
  const [cfg] = useState(runtimePhoneConfig);
  const [phone, setPhone] = useState<Phone | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    let built: Phone | null = null;
    (async () => {
      await initBrowserStorage();
      for (const m of await sqliteOutbox.listMedia().catch(() => [])) {
        await hydrateMediaUri(m.path);
      }
      const p = await composePhone({
        baseUrl: cfg.baseUrl,
        timeoutMs: cfg.timeoutMs,
        pinLength: cfg.pinLength,
        appVersion: cfg.appVersion,
        fetch: (...a) => fetch(...a),
        now: () => new Date(),
      });
      if (!alive) { p.stop(); return; }
      built = p;
      setPhone(p);
    })().catch((e: unknown) => {
      if (alive) setError(e instanceof Error ? e.message : String(e));
    });
    return () => { alive = false; built?.stop(); };
  }, [cfg]);

  return (
    <ThemeProvider>
      {error !== null ? (
        <Screen><Header title="fieldops" /><Alert tone="danger" title="The app cannot start">{error}</Alert></Screen>
      ) : phone ? (
        <PhoneShell phone={phone} pinLength={cfg.pinLength} />
      ) : (
        <Screen><Header title="fieldops" /><Answer>Starting.</Answer></Screen>
      )}
    </ThemeProvider>
  );
}

function PhoneShell({ phone, pinLength }: { phone: Phone; pinLength: number }) {
  const [root, setRoot] = useState<RootRoute>(phone.route());
  const [tab, setTab] = useState(0);
  const [steps, setSteps] = useState<Step[]>([]);
  const [pinAsk, setPinAsk] = useState<((v: string | null) => void) | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const refresh = () => { setRoot(phone.route()); setSteps([]); setTab(0); };
  const signOut = async () => { const r = await phone.signOut(); if (r.ok) refresh(); else setNotice(say(r.code)); };

  useEffect(() => {
    phone.setPinPrompt(() => new Promise<string | null>(res => setPinAsk(() => res)));
    phone.onSignedOut(refresh);
    const onVis = () => {
      if (document.visibilityState === 'visible') {
        void phone.reconcileTrail().then(() => phone.sync()).then(() => setTick(t => t + 1));
      }
    };
    const onPop = () => {
      setSteps(s => (s.length > 0 ? s.slice(0, -1) : s));
    };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('popstate', onPop);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('popstate', onPop);
    };
  }, [phone]);

  const open = (s: Step) => setSteps(x => [...x, s]);
  const back = () => setSteps(x => x.slice(0, -1));
  const answerPin = (v: string | null) => { pinAsk?.(v); setPinAsk(null); };
  const step = steps[steps.length - 1];

  let body;
  if (root === 'activate') body = <ActivateScreen phone={phone} pinLength={pinLength} done={refresh} />;
  else if (root === 'consent' || step?.id === 'consent') body = <ConsentScreen phone={phone} done={() => (step ? back() : refresh())} back={step ? back : undefined} />;
  else if (step?.id === 'capture') body = <CaptureScreen phone={phone} direction={step.direction} usePin={step.usePin} back={back} />;
  else if (step?.id === 'trail') body = <TrailScreen phone={phone} back={back} openConsent={() => open({ id: 'consent' })} />;
  else if (step?.id === 'trail_setup') body = <TrailSetupScreen phone={phone} back={back} />;
  else if (step?.id === 'enrol') body = <EnrolScreen phone={phone} back={back} />;
  else {
    const tabs = tabsFor(phone.session.get()!.actor_role);
    const id = tabs[tab]!.id;
    const goTab = (to: string) => setTab(Math.max(0, tabs.findIndex(t => t.id === to)));
    const props = { phone, open, goTab, signOut: () => void signOut() };
    const tabBar = <TabBar tabs={[...tabs]} active={tab} onSelect={setTab} />;
    const screen = id === 'today' ? <TodayScreen key={tick} {...props} />
      : id === 'hours' ? <HoursScreen key={tick} phone={phone} signOut={props.signOut} />
      : id === 'exceptions' ? <ExceptionsScreen key={tick} phone={phone} signOut={props.signOut} />
      : id === 'coverage' ? <CoverageScreen phone={phone} goTab={goTab} openEnrol={() => open({ id: 'enrol' })} signOut={props.signOut} />
      : <NotInSliceScreen title={tabs[tab]!.label} />;
    body = (
      <div style={{ display: 'flex', flexDirection: 'column', minHeight: '100vh' }}>
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>{screen}</div>
        {tabBar}
      </div>
    );
  }
  return (
    <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>
      {body}
      <PinDialog ask={pinAsk !== null} pinLength={pinLength} onAnswer={answerPin} />
      <NoticeDialog text={notice} onClose={() => setNotice(null)} />
    </div>
  );
}
