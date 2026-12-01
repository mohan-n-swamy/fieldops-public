import { useState, type FormEvent } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { Alert, Button, Input } from '@/ui';
import { errorMessage } from '@/api';
import { HOME } from '@/shell/routes';
import { useAuth } from './AuthProvider';
import { SignInFrame } from './SignInFrame';

/** ADM-15 web sign-in (E31). */
export default function SignIn() {
  const { signedIn, signIn } = useAuth();
  const nav = useNavigate(); const [q] = useSearchParams();
  const [email, setEmail] = useState(''); const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<unknown>(null);
  const next = q.get('next');
  const to = next && next.startsWith('/') && !next.startsWith('//') ? next : HOME;
  if (signedIn) return <Navigate to={to} replace />;
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try { await signIn({ login_email: email.trim(), password }); nav(to, { replace: true }); } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  return (
    <SignInFrame title="Sign in to run today's field work"
      lead="Staff check in from the field app with face and location. Here, ops and supervisors watch the live board, clear exceptions and send reports."
      cardTitle="Sign in" cardSub="Use the work email an owner set up for you.">
      <form className="si-form" onSubmit={submit}>
        <Input label="Work email" type="email" autoComplete="username" required value={email} onChange={e => setEmail(e.target.value)} />
        <Input label="Password" type="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)} />
        {err ? <Alert tone="danger">{errorMessage(err)}</Alert> : null}
        <Button type="submit" variant="primary" size="lg" block icon="log-in" disabled={busy || !email || !password}>{busy ? 'Signing in' : 'Sign in'}</Button>
        <div className="si-help">
          <p>Forgot your password? Ask an owner to reset it.</p>
          <p>A deactivated account is refused, even with the right password.</p>
          <p>After sign-in you land on your role's home. Field staff do not sign in here; they use the field app.</p>
        </div>
      </form>
    </SignInFrame>
  );
}
