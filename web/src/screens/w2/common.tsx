// Shared helpers for the w2 screens. Reads only; no sample data.
import './w2.css';
import { Fragment, useState, type ReactNode } from 'react';
import { api, errorMessage, isApiError } from '@/api';
import { Alert, Badge, Button, StateBadge, useAsync } from '@/ui';
import { SETTING_STATE, CONSENT_NOTICE_STATE } from '@backend/shared/state-codes';
import type { Page, RegionRow, BranchRow, MeResponse } from '@backend/shared/wire';

/** Wrapper class that scopes the page-local CSS in w2.css. display:contents keeps the cc-main flex column intact. */
export const Scope = ({ id, children }: { id: string; children: ReactNode }) => <div className={'w2-' + id} style={{ display: 'contents' }}>{children}</div>;

/** The six notice languages (D-LANG), by their code. */
export const LANG_NAME: Record<string, string> = { en: 'English', hi: 'Hindi', or: 'Odia', kn: 'Kannada', bn: 'Bengali', te: 'Telugu' };
export const langName = (code: string | null | undefined) => (code ? LANG_NAME[code] ?? code : 'English');
export const words = (k: string) => { const w = k.replace(/_/g, ' '); return w.charAt(0).toUpperCase() + w.slice(1); };
/** Label for an enum code, taken from the key of the backend constant object. */
export const enumWord = (obj: Record<string, number>, code: number | null | undefined): string => {
  if (code == null) return 'None';
  const k = Object.keys(obj).find(x => obj[x] === code);
  return k ? words(k) : String(code);
};
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** 'YYYY-MM-DD' to '10 Nov'. No Date object, so no time zone shift. */
export const fmtDay = (d: string | null | undefined) => (d ? `${+d.slice(8, 10)} ${MON[+d.slice(5, 7) - 1]}` : 'None');
export const fmtDayLong = (d: string) => `${fmtDay(d)} ${d.slice(0, 4)}`;
/** UTC instant to the viewer's local '11 Nov 14:05'. */
export const fmtAt = (iso: string | null | undefined) => {
  if (!iso) return 'Never';
  const t = new Date(iso);
  return `${t.getDate()} ${MON[t.getMonth()]} ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
};
export const fmtAtLong = (iso: string | null | undefined) => (iso ? `${fmtAt(iso)} ${new Date(iso).getFullYear()}` : 'Never');
/** Local calendar day of a branch time zone as YYYY-MM-DD. */
export const todayIn = (tz = 'Asia/Kolkata', offsetDays = 0) => {
  const t = new Date(Date.now() + offsetDays * 86400000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(t);
};
/** YYYY-MM-DD local date (start of that day in the viewer's zone) as a UTC instant. Used for effective_from. */
export const dayToInstant = (d: string) => new Date(d + 'T00:00:00').toISOString();
export const pct = (n: number, of: number) => (of === 0 ? '0.0' : ((n / of) * 100).toFixed(1)) + '%';
export const num = (n: number) => n.toLocaleString('en-US');
export const dayRange = (from: string, to: string): string[] => {
  const out: string[] = []; const d = new Date(from + 'T00:00:00Z'); const end = new Date(to + 'T00:00:00Z');
  while (d <= end && out.length < 62) { out.push(d.toISOString().slice(0, 10)); d.setUTCDate(d.getUTCDate() + 1); }
  return out;
};

/** All pages of a list route, up to `max` rows. For small reference lists (branches, regions, roles). */
export async function getAll<T>(path: string, query: Record<string, string | number | boolean | null | undefined> = {}, max = 400): Promise<T[]> {
  const out: T[] = []; let cursor: string | null = null;
  do {
    const p: Page<T> = await api.get<Page<T>>(path, { ...query, limit: 200, cursor });
    out.push(...p.items); cursor = p.next_cursor;
  } while (cursor && out.length < max);
  return out;
}
export const useBranches = () => useAsync(() => getAll<BranchRow>('/v1/branches'), []);
export const useRegions = () => useAsync(() => getAll<RegionRow>('/v1/regions'), []);
export const useMe = () => useAsync(() => api.get<MeResponse>('/v1/me'), []);

export function Breadcrumbs({ items }: { items: Array<{ label: string; href?: string }> }) {
  return (
    <nav className="ui-crumbs" aria-label="Breadcrumb">
      {items.map((c, i) => <Fragment key={c.label}>{i > 0 ? <span aria-hidden="true">/</span> : null}{c.href ? <a href={c.href}>{c.label}</a> : <span aria-current="page">{c.label}</span>}</Fragment>)}
    </nav>
  );
}

/** One-time secret (link token, activation code): shown once, then gone. */
export function useOnce<T>() { const [v, set] = useState<T | null>(null); return [v, set] as const; }

/** Shows a one-time set-password link. The token exists only in this component's props; closing drops it. */
export function LinkNotice({ title, token, onClose }: { title: string; token: string; onClose: () => void }) {
  const link = `${location.origin}${location.pathname}#/set-password?link_token=${encodeURIComponent(token)}`;
  return (
    <Alert tone="success" title={title} action={<Button size="sm" variant="secondary" onClick={onClose}>Done</Button>}>
      <span>Shown once. Send this link to the person; it sets their password.</span>
      <br /><code style={{ wordBreak: 'break-all' }}>{link}</code>
    </Alert>
  );
}

/** A setting or notice state with the word the mock uses: a setting row waiting for its date is Proposed, a live notice is Live. */
export const SettingBadge = ({ code }: { code: number }) => (code === SETTING_STATE.scheduled ? <Badge tone="info">Proposed</Badge> : <StateBadge code={code} />);
export const NoticeBadge = ({ code }: { code: number }) => (code === CONSENT_NOTICE_STATE.approved_live ? <Badge tone="success">Live</Badge> : <StateBadge code={code} />);

/** What E37 refuses, in words a person can act on: a key no rule reads, an unknown key, a vendor key, a change already waiting. Anything else keeps the generic text. */
export function settingError(e: unknown): string {
  if (!isApiError(e)) return errorMessage(e);
  if (e.code === 'rule_not_built') return 'No rule reads this value yet. ' + e.message;
  if (e.code === 'unknown_key') return 'The server does not know this key. ' + e.message;
  if (e.code === 'vendor_only_key') return 'Only the vendor sets this key. ' + e.message;
  if (e.code === 'change_already_scheduled') return 'A change to this rule is already waiting for its date. Approve or reject it on Settings first.';
  return errorMessage(e);
}
