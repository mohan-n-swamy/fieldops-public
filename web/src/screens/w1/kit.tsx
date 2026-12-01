// Shared helpers for the w1 screens. Own folder only: shell and ui are not edited.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import './w1.css';
import { api, errorMessage } from '@/api';
import { Alert, Badge, Button, Input, useAsync, type Async } from '@/ui';
import type { BranchRow, PostRow, RegionRow, RoleRow, ScheduleRow } from '@backend/shared/wire';

export type Q = Record<string, string | number | boolean | null | undefined>;
interface Pg<T> { items: T[]; next_cursor: string | null }

/** Read every page of a list route (lookups only). shortcut: stops after `max` pages of 200; upgrade to server-side search past ~2,000 rows. */
export async function listAll<T>(path: string, query: Q = {}, max = 10): Promise<T[]> {
  const out: T[] = []; let cursor: string | null = null;
  for (let i = 0; i < max; i++) {
    const p: Pg<T> = await api.get<Pg<T>>(path, { ...query, limit: 200, cursor });
    out.push(...p.items); cursor = p.next_cursor;
    if (!cursor) break;
  }
  return out;
}
export const byId = <T,>(rows: T[], key: (r: T) => string) => new Map(rows.map(r => [key(r), r] as const));

export interface Lookups { branches: BranchRow[]; posts: PostRow[]; regions: RegionRow[]; schedules: ScheduleRow[]; roles: RoleRow[] }
/** Branches, posts, regions, schedules and roles, loaded once per screen (names for ids, select options). */
export function useLookups(): Async<Lookups> {
  return useAsync(async () => {
    const [branches, posts, regions, schedules, roles] = await Promise.all([
      listAll<BranchRow>('/v1/branches'), listAll<PostRow>('/v1/posts'), listAll<RegionRow>('/v1/regions'),
      listAll<ScheduleRow>('/v1/schedules'), listAll<RoleRow>('/v1/roles'),
    ]);
    return { branches, posts, regions, schedules, roles };
  }, []);
}

/** Debounce a text value (search boxes). */
export function useDebounced<T>(v: T, ms = 300): T {
  const [d, setD] = useState(v);
  useEffect(() => { const t = setTimeout(() => setD(v), ms); return () => clearTimeout(t); }, [v, ms]);
  return d;
}

export const Cell2 = ({ top, sub, strong }: { top: ReactNode; sub?: ReactNode; strong?: boolean }) => (
  <span className="w1-cell2"><span className={strong ? 'cc-num-strong' : undefined}>{top}</span>{sub ? <span className="w1-sub">{sub}</span> : null}</span>
);
export const Muted = ({ children }: { children: ReactNode }) => <span className="w1-sub">{children}</span>;

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "2026-11-12" -> "12 Nov 2026". */
export function fmtDay(d: string | null | undefined): string {
  if (!d) return '';
  const [y, m, dd] = d.slice(0, 10).split('-').map(Number);
  return `${dd} ${MON[(m ?? 1) - 1]} ${y}`;
}
/** UTC instant -> "12 Nov 10:42" in the viewer's time zone. */
export function fmtInstant(i: string | null | undefined): string {
  if (!i) return '';
  const t = new Date(i); const p = (n: number) => String(n).padStart(2, '0');
  return `${t.getDate()} ${MON[t.getMonth()]} ${p(t.getHours())}:${p(t.getMinutes())}`;
}
export const todayLocal = () => { const t = new Date(); const p = (n: number) => String(n).padStart(2, '0'); return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}`; };
/** Today's calendar day in an IANA zone (the server judges dates in the branch zone). */
export const todayIn = (tz: string | undefined) => { try { return new Date().toLocaleDateString('en-CA', { timeZone: tz }); } catch { return todayLocal(); } };
export const addDays = (d: string, n: number) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
export const pct = (n: number, d: number) => (d > 0 ? (n / d * 100).toFixed(1) + '%' : '0.0%');

export const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DAY_LET = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
export const DayStrip = ({ days }: { days: number[] }) => (
  <ul className="w1-daystrip" aria-label={days.map(d => DAY_NAMES[d - 1]).join(', ')}>
    {DAY_LET.map((l, i) => <li key={i} className={'w1-day' + (days.includes(i + 1) ? ' w1-day--on' : '')}>{l}</li>)}
  </ul>
);
export const daysText = (days: number[]) => days.length === 7 ? 'Every day' : days.map(d => DAY_NAMES[d - 1]).join(', ');

/** The success / failure line under a page head. */
export function useNotice(): [ReactNode, (m: string | null) => void, (e: unknown) => void] {
  const [m, setM] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const node = m ? <Alert tone={m.tone}>{m.text}</Alert> : null;
  return [node, t => setM(t ? { tone: 'success', text: t } : null), e => setM({ tone: 'danger', text: errorMessage(e) })];
}

/** A modal form with a required reason (every human decision carries reason_text). onSubmit gets the trimmed reason; a thrown error shows inline. */
export function FormDialog({ open, title, body, confirmLabel = 'Save', danger, needReason = true, reasonLabel = 'Reason', canSubmit = true, onSubmit, onCancel, children }: {
  open: boolean; title: string; body?: ReactNode; confirmLabel?: string; danger?: boolean; needReason?: boolean; reasonLabel?: string; canSubmit?: boolean;
  onSubmit: (reason: string) => Promise<void> | void; onCancel: () => void; children?: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [reason, setReason] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState<unknown>(null);
  useEffect(() => {
    const d = ref.current; if (!d) return;
    if (open && !d.open) { setReason(''); setErr(null); d.showModal?.(); } else if (!open && d.open) d.close();
  }, [open]);
  const ok = canSubmit && !busy && (!needReason || reason.trim().length > 0);
  const go = async () => { setBusy(true); setErr(null); try { await onSubmit(reason.trim()); } catch (e) { setErr(e); } finally { setBusy(false); } };
  return (
    <dialog ref={ref} className="ui-dialog" onCancel={e => { e.preventDefault(); onCancel(); }} aria-label={title}>
      <div className="ui-dialog__in">
        <div><h3 className="ui-card__title">{title}</h3>{body ? <p className="ui-card__sub">{body}</p> : null}</div>
        {open ? children : null}
        {needReason ? <Input label={reasonLabel} hint="Required. It is kept in the audit record." multiline rows={3} value={reason} onChange={e => setReason(e.target.value)} /> : null}
        {err ? <Alert tone="danger">{errorMessage(err)}</Alert> : null}
        <div className="ui-dialog__acts">
          <Button variant="secondary" onClick={onCancel} disabled={busy}>Cancel</Button>
          <Button variant={danger ? 'danger' : 'primary'} onClick={go} disabled={!ok}>{confirmLabel}</Button>
        </div>
      </div>
    </dialog>
  );
}

export const SelectAll = (label: string, rows: Array<{ id: string; name: string }>) => [{ value: '', label }, ...rows.map(r => ({ value: r.id, label: r.name }))];
export { Badge };

export const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export const nowHM = () => { const t = new Date(); return `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`; };
/** The Export menu: CSV of the rows on screen. PNG is not offered by the server-free page, so it is ignored. */
/** One CSV cell. A cell that starts with = + - @ tab or CR gets a leading quote so a spreadsheet never runs it as a formula (same rule as the server's csvCell). */
export const csvEscape = (v: unknown): string => {
  const raw = v == null ? '' : String(v), s = typeof v === 'string' && /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
export function exportCsv(name: string, head: string[], rows: Array<Array<string | number | null | undefined>>): (f: 'png' | 'csv') => void {
  return f => {
    if (f !== 'csv') return;
    const blob = new Blob([[head, ...rows].map(r => r.map(csvEscape).join(',')).join('\n')], { type: 'text/csv' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name + '.csv'; a.click(); URL.revokeObjectURL(a.href);
  };
}
