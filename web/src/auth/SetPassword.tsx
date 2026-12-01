import { useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Alert, Button, Input } from '@/ui';
import { api, errorMessage } from '@/api';
import { SignInFrame } from './SignInFrame';

/** E50: set a password from a one-time link: #/set-password?link_token=... (token is also read from ?token=). */
export default function SetPassword() {
  const [q] = useSearchParams();
  const token = q.get('link_token') ?? q.get('token') ?? '';
  const [pw, setPw] = useState(''); const [pw2, setPw2] = useState('');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<unknown>(null); const [done, setDone] = useState(false);
  const mismatch = pw2.length > 0 && pw !== pw2;
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try { await api.setPassword({ link_token: token, password: pw }); setDone(true); } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  return (
    <SignInFrame title="Set your password" lead="You were invited to the fieldops command center. Choose a password, then sign in."
      cardTitle="Set password" cardSub="This link works once.">
      {done ? (
        <div className="si-form"><Alert tone="success" title="Password set">You can sign in now.</Alert><Link to="/sign-in"><Button block size="lg">Go to sign in</Button></Link></div>
      ) : (
        <form className="si-form" onSubmit={submit}>
          {!token ? <Alert tone="warning">This page needs the link from your invite. Open the link again, or ask an owner for a new one.</Alert> : null}
          <Input label="New password" type="password" autoComplete="new-password" required value={pw} onChange={e => setPw(e.target.value)} />
          <Input label="Repeat password" type="password" autoComplete="new-password" required value={pw2} onChange={e => setPw2(e.target.value)} error={mismatch ? 'The two passwords differ.' : undefined} />
          {err ? <Alert tone="danger">{errorMessage(err)}</Alert> : null}
          <Button type="submit" size="lg" block disabled={busy || !token || !pw || pw !== pw2}>{busy ? 'Saving' : 'Set password'}</Button>
        </form>
      )}
    </SignInFrame>
  );
}
