// First-run containers: activation with the PIN (FA-05), then consent (FA-04).
// Ported from design/v2/FA-05-activate-pin.html and FA-04-consent.html in pure React DOM.
import { useEffect, useState } from 'react';
import { CONSENT_DECISION, CONSENT_PURPOSE } from '@backend/shared/state-codes';
import type { NoticeLang, NoticesForLanguage } from '@backend/shared/wire';
import type { Phone } from '../compose';
import { say } from '../messages';
import { pinProblems, type PinProblem } from '../model';
import { LANGS, SCRIPT_FONT, scriptOf } from '../lang';
import { CONSENT_WORDS } from '../consentStrings';
import { sp } from '../../ui/theme';
import { Actions, Alert, Answer, Badge, Button, Card, Choice, Definitions, Header, Icon, Input, KV, Note, Screen, ScriptFont, Select, T, useTheme } from '../../ui/kit';

const RULE: Record<PinProblem, (n: number) => string> = {
  length: n => `Exactly ${n} digits.`, not_digits: n => `${n} digits. Only numbers.`,
  same_digit: () => 'Not the same digit throughout, such as 000000.', straight_run: () => 'Not a straight run, such as 123456 or 654321.',
  mismatch: () => 'Both entries match.',
};

export function ActivateScreen({ phone, pinLength, done }: { phone: Phone; pinLength: number; done(): void }) {
  const { c } = useTheme();
  const [step, setStep] = useState<1 | 2>(1);
  const [num, setNum] = useState(''); const [code, setCode] = useState('');
  const [pin, setPin] = useState(''); const [again, setAgain] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const problems = pinProblems(pin, again, pinLength);

  async function go() {
    setBusy(true);
    const r = await phone.activate(num, code, pin, again);
    setBusy(false);
    if (r.ok) return done();
    if ('problems' in r) return setNote(r.problems.map(p => RULE[p](pinLength)).join(' '));
    if (r.code === 'link_invalid' || r.code === 'link_expired') setStep(1);
    setNote(say(r.code));
  }
  return (
    <Screen>
      <Header title="Activate your app" sub="First time on this phone" back={step === 2 ? () => { setStep(1); setNote(null); } : undefined} backLabel="Back to your number" />
      <ol role="list" style={{ display: 'flex', flexDirection: 'row', gap: `${sp[4]}px`, listStyle: 'none', margin: 0, padding: 0 }}>
        {([['Step 1', 'Your number', step > 1 ? 'done' : 'now'], ['Step 2', 'Your PIN', step === 2 ? 'now' : 'todo'], ['Step 3', 'Your face', 'todo']] as const).map(([k, v, st]) => (
          <li key={k} style={{ flex: 1, borderTop: `1.5px solid ${st === 'done' ? c.textSuccess : st === 'now' ? c.accent : c.borderDefault}`, paddingTop: `${sp[3]}px` }}>
            <T role="sectionLabel" color="textMuted">{st === 'done' ? `${k}, done` : k}</T>
            <T role="label" color={st === 'now' ? 'textHeading' : 'textMuted'}>{v}</T>
          </li>
        ))}
      </ol>
      {step === 1 ? (
        <>
          {note ? <Alert tone="danger" title="Not done">{note}</Alert> : null}
          <Answer>Enter the number you were invited with and the activation code the ops desk gave you.</Answer>
          <Card title="Your number" subtitle="Both come from your invite. Nobody else can activate this phone for you.">
            <Input label="Invited number" keyboardType="phone-pad" value={num} onChangeText={setNum} hint="The mobile number on your record." />
            <Input label="Activation code" autoCapitalize="none" value={code} onChangeText={setCode} hint="One use only. It expires." />
          </Card>
          <Actions><Button label="Continue" icon="key-round" disabled={!num.trim() || !code.trim()} onPress={() => { setNote(null); setStep(2); }} /></Actions>
        </>
      ) : (
        <>
          <Answer>{`Set a ${pinLength}-digit PIN to finish activating this phone.`}</Answer>
          <Card title="Set your PIN" subtitle="You use it to check in when the face check cannot run.">
            <Input label="New PIN" secureTextEntry keyboardType="number-pad" autoComplete="new-password" maxLength={pinLength} value={pin} onChangeText={setPin} hint={`${pinLength} digits. Only numbers.`} />
            <Input label="Enter the PIN again" secureTextEntry keyboardType="number-pad" autoComplete="new-password" maxLength={pinLength} value={again} onChangeText={setAgain} hint="Both PINs match." />
          </Card>
          <Card title="PIN rules" subtitle={problems.length === 0 ? 'All four are met, so you can continue.' : 'Meet all four to continue.'}>
            <div style={{ display: 'flex', flexDirection: 'column' }}>
              {(['length', 'same_digit', 'straight_run', 'mismatch'] as const).map(p => (
                <div key={p} style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: `${sp[4]}px`, padding: `${sp[3]}px 0` }}>
                  <Icon name={problems.includes(p) ? 'circle-alert' : 'circle-check'} size={20} color={problems.includes(p) ? c.textMuted : c.textSuccess} />
                  <T role="table" style={{ flex: 1 }}>{RULE[p](pinLength)}</T>
                  <Badge tone={problems.includes(p) ? 'neutral' : 'success'}>{problems.includes(p) ? 'Not met' : 'Met'}</Badge>
                </div>
              ))}
            </div>
          </Card>
          <Actions>
            <Button label="Set PIN and continue" icon="lock" disabled={problems.length > 0 || busy} onPress={() => void go()} />
            <T role="caption" style={{ textAlign: 'center' }}>Next you read the consent notice and choose. This phone is then linked to you.</T>
          </Actions>
        </>
      )}
      {note && step === 2 ? <Alert tone="danger" title="Not done">{note}</Alert> : null}
      <Definitions items={[
        { term: 'Activation code', definition: 'A one-use code from the ops desk. It expires, and it works only for the number you were invited with.' },
        { term: 'PIN', definition: 'A number only you know. It is checked on this phone and used for a check-in when the face check cannot run.' },
        { term: 'PIN rules', definition: 'The length comes from a setting. It is not the same digit throughout and not a straight run.' },
        { term: 'Linked phone', definition: 'One phone per person. A new phone needs the ops desk to unlink the old one.' },
      ]} sources="Screen FA-05 in the design pack. The activation call is E01." />
      <T role="caption">{`Version ${phone.device.app_version}`}</T>
      <Card title="Lost your phone or forgot your PIN?">
        <Note icon="smartphone">Your PIN works only on this phone. Nobody at the office can see it.</Note>
        <Note icon="lock">Too many wrong PINs lock it. A locked PIN stays locked until it is reset.</Note>
        <Note icon="user-round-cog">Tell the ops desk. They reset the PIN or unlink the lost phone, with a reason, and you activate again.</Note>
      </Card>
    </Screen>
  );
}

const CATS_ALL = [
  { purpose: CONSENT_PURPOSE.face_match, word: 'itemFace' },
  { purpose: CONSENT_PURPOSE.location_at_punch, word: 'itemLoc' },
  { purpose: CONSENT_PURPOSE.location_trail, word: 'itemTrail' },
  { purpose: CONSENT_PURPOSE.document_storage, word: 'itemDocs' },
] as const;

export const langOptions = LANGS.map(l => ({ value: l.code, label: l.code === 'en' ? 'English' : `${l.native} (${l.name})`, font: l.script ? SCRIPT_FONT[l.script].regular : undefined }));

export async function preloadScriptFont(lang: NoticeLang): Promise<void> {
  const s = scriptOf(lang);
  if (!s || typeof document === 'undefined' || !document.fonts?.load) return;
  const f = SCRIPT_FONT[s];
  await Promise.all([
    document.fonts.load(`16px "${f.regular}"`),
    document.fonts.load(`16px "${f.semibold}"`),
  ]).catch(() => undefined);
}

export function ConsentScreen({ phone, done, back }: { phone: Phone; done(): void; back?: () => void }) {
  const [lang, setLang] = useState<NoticeLang>(phone.preferredLanguage());
  const [data, setData] = useState<NoticesForLanguage | null>(null);
  const [choice, setChoice] = useState<Record<number, number>>({});
  const [note, setNote] = useState<string | null>(null);
  const field = phone.session.get()?.actor_role === 'field_worker';
  const CATS = CATS_ALL.filter(c => field || c.purpose !== CONSENT_PURPOSE.location_trail);
  const w = CONSENT_WORDS[lang]; const script = scriptOf(lang);
  useEffect(() => {
    let live = true; setData(null);
    void Promise.all([preloadScriptFont(lang), phone.loadNoticesFor(lang)]).then(([, r]) => {
      if (live) setData(r.ok ? r.data : null);
    });
    return () => { live = false; };
  }, [phone, lang]);
  const noticeOf = (purpose: number) => data?.items.find(i => i.purpose === purpose)?.notice ?? null;
  const agreed = CATS.filter(c => choice[c.purpose] === CONSENT_DECISION.granted).length;
  const decided = CATS.filter(c => choice[c.purpose] !== undefined).length;
  const any = CATS.map(c => noticeOf(c.purpose)).find(n => n) ?? null;

  async function save() {
    for (const c of CATS) {
      const n = noticeOf(c.purpose);
      if (!n) { setNote(`${w[c.word]}: ${say('no_live_notice')}`); return; }
      const r = await phone.saveConsent(c.purpose, n.notice_id, choice[c.purpose]!, undefined, lang);
      if (!r.ok) { setNote(say(r.code)); return; }
    }
    done();
  }
  return (
    <ScriptFont.Provider value={script ? SCRIPT_FONT[script] : null}>
      <Screen>
        <Header title={w.title} sub={any ? `${w.version} ${any.version}` : undefined} back={back} backLabel="Back" />
        <Answer>{w.choose}</Answer>
        <Select<NoticeLang> label={w.langLabel} value={lang} onSelect={setLang} options={langOptions} />
        {data?.any_fallback ? <Note icon="info">{w.fallback}</Note> : null}
        {CATS.map(c => {
          const n = noticeOf(c.purpose); const v = choice[c.purpose]; const title = w[c.word];
          const state = v === undefined ? { tone: 'neutral' as const, word: w.notChosen } : v === CONSENT_DECISION.granted ? { tone: 'success' as const, word: w.agreed } : { tone: 'warning' as const, word: w.notAgreed };
          return (
            <Card key={c.purpose} title={title} actions={<Badge tone={state.tone} dot={v === CONSENT_DECISION.granted}>{state.word}</Badge>}>
              {n ? <KV rows={[[w.what, n.data_items.join('. ')], [w.why, n.body_text], [w.keptFor, n.retention_statement]]} /> : <T role="table">{data === null ? '…' : say('no_live_notice')}</T>}
              <Choice<number> label={title} value={v ?? null} onSelect={d => setChoice(x => ({ ...x, [c.purpose]: d }))}
                options={[{ value: CONSENT_DECISION.granted, label: w.agree }, { value: CONSENT_DECISION.declined, label: w.dontAgree }]} />
              {c.purpose === CONSENT_PURPOSE.face_match && v === CONSENT_DECISION.declined ? <Alert title="You will check in with your PIN">You set a PIN when you activate the app. Each check-in still records the time and place, and your supervisor reviews it.</Alert> : null}
            </Card>
          );
        })}
        {any ? (
          <>
            <Card title={w.changeMind}><T role="table">{any.withdrawal_method}</T></Card>
            <Card title={w.questions}><KV rows={[[w.contact, any.grievance_contact]]} /></Card>
          </>
        ) : null}
        <T role="caption" accessibilityLiveRegion="polite">{w.tally(agreed, CATS.length, decided - agreed)}</T>
        <Actions>
          <Button label={w.save} icon="check" disabled={decided < CATS.length || data === null} onPress={() => void save()} />
          <Button label={w.dontAgreeAny} variant="secondary" onPress={() => setChoice(Object.fromEntries(CATS.map(c => [c.purpose, CONSENT_DECISION.declined])))} />
          <T role="caption" style={{ textAlign: 'center' }}>{w.noAll}</T>
        </Actions>
        {note ? <Alert tone="danger" title="Not saved">{note}</Alert> : null}
        <Definitions items={[
          { term: 'Notice', definition: 'What is collected, why, how long it is kept and who sees it. Each item has its own choice.' },
          { term: 'Face template', definition: 'A set of numbers made from your face photo, not the photo itself. Used only for the face match.' },
          { term: 'Agree and Do not agree', definition: 'Your choice for one item. Nothing is collected for an item until you agree to it.' },
          { term: 'Supervisor as helper', definition: "On a supervisor's phone the choice is still yours. The supervisor is recorded as the helper." },
        ]} sources="Screen FA-04 in the design pack. The notice is E126, your choices go through E03." />
      </Screen>
    </ScriptFont.Provider>
  );
}
