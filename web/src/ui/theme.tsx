import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { Logo } from './ds';
import { Icon } from './Icon';

export const THEME_KEY = 'fieldops-cc-theme';
type Theme = 'dark' | 'light';
const readTheme = (): Theme => { try { return localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark'; } catch { return 'dark'; } };

const Ctx = createContext<{ theme: Theme; toggle: () => void }>({ theme: 'dark', toggle: () => {} });

/** The wrapper that carries data-theme. Never put data-theme on <html>: the DS dark block would win (METHOD section 4). Dark is the default. */
export function ThemeFrame({ children, screen }: { children: ReactNode; screen?: string }) {
  const [theme, setTheme] = useState<Theme>(readTheme);
  useEffect(() => { try { localStorage.setItem(THEME_KEY, theme); } catch { /* private window */ } }, [theme]);
  return (
    <Ctx.Provider value={{ theme, toggle: () => setTheme(t => (t === 'dark' ? 'light' : 'dark')) }}>
      <div className="cc-frame" data-theme={theme} data-screen-label={screen}>{children}</div>
    </Ctx.Provider>
  );
}

/** Same markup as the DS ThemeToggle (compact secondary button with a sun or moon). */
export function ThemeToggle({ compact = true }: { compact?: boolean }) {
  const { theme, toggle } = useContext(Ctx);
  const next = theme === 'dark' ? 'light' : 'dark';
  return (
    <button type="button" className={'ui-btn ui-btn--secondary' + (compact ? ' ui-btn--sm' : '')} onClick={toggle} aria-label={'Switch to ' + next + ' mode'}>
      <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={16} />
      {compact ? null : theme === 'dark' ? 'Light' : 'Dark'}
    </button>
  );
}

/** Both lockups sit in the DOM; CSS picks one by the wrapper theme (no src swap). */
export function LogoPair({ height = 20 }: { height?: number }) {
  return (
    <>
      <span className="cc-logo--dark"><Logo variant="horizontal" tone="white" height={height} /></span>
      <span className="cc-logo--light"><Logo variant="horizontal" tone="colour" height={height} /></span>
    </>
  );
}
