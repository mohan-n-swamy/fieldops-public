import { createContext, useCallback, useContext, useEffect, useSyncExternalStore, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import type { ApiRole, WebSignInBody } from '@backend/shared/wire';
import { api, setUnauthorizedHandler } from '@/api';

interface Auth { signedIn: boolean; role: ApiRole | null; name: string | null; signIn: (b: WebSignInBody) => Promise<void>; signOut: () => Promise<void> }
const Ctx = createContext<Auth | null>(null);
export const useAuth = (): Auth => { const c = useContext(Ctx); if (!c) throw new Error('useAuth outside AuthProvider'); return c; };

export function AuthProvider({ children }: { children: ReactNode }) {
  const sess = useSyncExternalStore(cb => api.store.subscribe(cb), () => api.store.get());
  const nav = useNavigate(); const loc = useLocation();
  // 401 anywhere -> sign-in, remembering where the person was.
  useEffect(() => { setUnauthorizedHandler(() => nav('/sign-in?next=' + encodeURIComponent(loc.pathname + loc.search), { replace: true })); }, [nav, loc.pathname, loc.search]);
  // A reloaded tab has a token but no role yet: read it once.
  useEffect(() => { if (sess && sess.role === null) api.loadMe().catch(() => {}); }, [sess]);
  const signIn = useCallback((b: WebSignInBody) => api.signIn(b), []);
  const signOut = useCallback(async () => { await api.signOut(); nav('/sign-in', { replace: true }); }, [nav]);
  return <Ctx.Provider value={{ signedIn: !!sess, role: sess?.role ?? null, name: sess?.name ?? null, signIn, signOut }}>{children}</Ctx.Provider>;
}
