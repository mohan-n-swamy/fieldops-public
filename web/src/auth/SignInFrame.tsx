import type { ReactNode } from 'react';
import { Card, DefinitionsPanel, Icon, LogoPair, ThemeToggle } from '@/ui';

const WHAT = [
  { id: 'live', icon: 'layout-dashboard', name: 'Live board', why: 'Who is on duty, offline, out of location or on break, by branch and post.' },
  { id: 'exc', icon: 'circle-alert', name: 'Exception queue', why: 'Late logins, missed punches and failed checks that wait for a supervisor.' },
  { id: 'rep', icon: 'file-text', name: 'Reports', why: 'Attendance and hours for payroll, and files that go to clients.' },
];

/** ADM-15 layout (signed-out, no rail): left "about" column, right boxed Card with the form. Shared by sign-in and set-password. */
export function SignInFrame({ title, lead, cardTitle, cardSub, children }: { title: string; lead: string; cardTitle: string; cardSub: string; children: ReactNode }) {
  return (
    <div className="si-page">
      <header className="si-top"><div className="si-top__in"><div><LogoPair height={20} /></div><ThemeToggle compact /></div></header>
      <div className="si-wrap">
        <main className="si-body">
          <section className="si-about" aria-labelledby="si-title">
            <p className="si-over">fieldops command center</p>
            <h1 id="si-title" className="si-title">{title}</h1>
            <p className="gr-answer">{lead}</p>
            <ul className="si-list">
              {WHAT.map(w => (
                <li key={w.id}>
                  <span className="si-list__icon"><Icon name={w.icon} size={20} /></span>
                  <span><p className="si-list__name">{w.name}</p><p className="si-list__why">{w.why}</p></span>
                </li>
              ))}
            </ul>
          </section>
          <Card boxed title={cardTitle} subtitle={cardSub}>{children}</Card>
        </main>
        <footer className="si-foot">
          <DefinitionsPanel
            items={[
              { term: 'Who can sign in', definition: 'Owner, ops head and supervisor accounts that an owner created in Admins and roles. A deactivated account is refused.' },
              { term: "Role's home", definition: "The first screen after sign-in, set by the account's role. Which screen is home for each role is not decided yet." },
              { term: 'Sign-in method', definition: 'Email and password is shown as a proposal. The method (password, one-time code or single sign-on) is not decided yet.' },
              { term: 'Locked', definition: 'A web credential locked by repeated wrong passwords waits for a reset by an owner.' },
            ]}
            notes="Clients do not sign in. They receive files that a person sends."
            sources="Screen ADM-15 (S30) in SCREEN-LIST.md, gap G11. Flows I2 and I3 in FLOWS.md. Credential states in SCOPE-SYNC-R9.md 4.04." />
          <p className="gr-copyright">© 2026 fieldops</p>
        </footer>
      </div>
    </div>
  );
}
