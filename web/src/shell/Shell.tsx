import { Suspense } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { Button, LogoPair, NavRail } from '@/ui';
import { useAuth } from '@/auth/AuthProvider';
import { navFor } from './nav';
import { ExitBanner } from './ExitBanner';

/** Authenticated frame: rail + main. Each screen renders its own PageHead (TopBar) as the first child of the outlet. */
export function Shell() {
  const { role, name, signOut } = useAuth();
  const { groups, to } = navFor(role);
  const nav = useNavigate(); const loc = useLocation();
  const here = loc.pathname + (loc.search.includes('kind=') ? loc.search : '');
  const active = Object.keys(to).find(id => to[id] === here) ?? Object.keys(to).find(id => to[id] === loc.pathname) ?? (loc.pathname.startsWith('/staff-day/') ? 'sup03' : undefined);   // the day view hangs under Current shift, as in the SUP-04 mock
  return (
    <div className="cc-row">
      <NavRail groups={groups} active={active} onSelect={id => nav(to[id]!)}
        header={<div className="cc-logo-head"><LogoPair height={20} /></div>}
        footer={<div className="cc-rail-foot" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--sp-3)' }}>
          <span>{name ?? 'Signed in'}{role ? ', ' + role.replace('_', ' ') : ''}</span>
          <Button variant="secondary" size="sm" icon="log-out" onClick={() => { void signOut(); }}>Sign out</Button>
        </div>} />
      <main className="cc-main">
        <ExitBanner />
        <Suspense fallback={<div className="cc-body"><p className="cc-note" role="status">Loading</p></div>}><Outlet /></Suspense>
      </main>
    </div>
  );
}
