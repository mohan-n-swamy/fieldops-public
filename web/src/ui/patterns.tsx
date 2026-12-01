// Repeated patterns from the mocks as components. Markup and classes match design/v2 (cc-body, cc-filters, cc-tiles, cc-split ...).
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Alert, Button, Card, DefinitionsPanel, EmptyState, ExportMenu, Input, StatTile, TopBar, type StatTileProps } from './ds';
import { Icon } from './Icon';
import { ThemeToggle } from './theme';
import { errorMessage } from '@/api/errors';

/** Page header: TopBar with title, subtitle, optional actions and the theme toggle (always last). */
export function PageHead({ title, subtitle, actions, exportable, onExport }: { title: string; subtitle?: string; actions?: ReactNode; exportable?: boolean; onExport?: (f: 'png' | 'csv') => void }) {
  return <TopBar title={title} subtitle={subtitle} actions={<>{actions}{exportable ? <ExportMenu onExport={onExport} /> : null}<ThemeToggle compact /></>} />;
}
/** Filter band under the header (cc-filters). Children are Select / Input fields. */
export const FilterBand = ({ children }: { children: ReactNode }) => <div className="cc-filters" role="group" aria-label="Filters">{children}</div>;
/** Screen body (cc-body): answer line first, then cards. */
export const Body = ({ answer, children }: { answer?: ReactNode; children?: ReactNode }) => (
  <div className="cc-body">{answer ? <p className="gr-answer">{answer}</p> : null}{children}</div>
);
/** A row of StatTiles inside a Card. cols sets the grid (default 6, the mock CC-01). */
export function Tiles({ title, subtitle, tiles, cols = 6 }: { title?: string; subtitle?: string; tiles: StatTileProps[]; cols?: number }) {
  return (
    <Card title={title} subtitle={subtitle}>
      <div className="cc-tiles" style={{ gridTemplateColumns: `repeat(${cols},minmax(140px,1fr))` }}>{tiles.map(t => <StatTile key={t.label} {...t} />)}</div>
    </Card>
  );
}
/** Main column + side column (cc-split). Put the side Cards in `side`. */
export const Split = ({ children, side }: { children: ReactNode; side: ReactNode }) => (
  <div className="cc-split"><div className="cc-left">{children}</div><div className="cc-side">{side}</div></div>
);
/** Closing block: definitions panel, sample-data note (only while a screen shows sample data), copyright. */
// "1 post", "2 posts": a count with its noun in the right number.
export const one = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;
export function Foot({ items, notes, sources }: { items: Array<{ term: string; definition: string; formula?: string }>; notes?: string; sources?: string }) {
  return <><DefinitionsPanel items={items} notes={notes} sources={sources} /><p className="gr-copyright">© 2026 fieldops</p></>;
}
export const Note = ({ children }: { children: ReactNode }) => <p className="cc-note"><Icon name="info" size={16} /><span>{children}</span></p>;

/** Loading / error / empty / ready for any fetch. Screens use useAsync + this, or usePaged + DataTable. */
export function Status({ status, error, onRetry, emptyTitle = 'Nothing here yet', emptyText, empty, children }: { status: 'loading' | 'error' | 'ready'; error?: unknown; onRetry?: () => void; emptyTitle?: string; emptyText?: ReactNode; empty?: boolean; children?: ReactNode }) {
  if (status === 'loading') return <p className="cc-note" role="status"><Icon name="loader" size={16} /><span>Loading</span></p>;
  if (status === 'error') return <Alert tone="danger" title="Could not load this" action={onRetry ? <Button size="sm" variant="secondary" onClick={onRetry}>Try again</Button> : undefined}>{errorMessage(error)}</Alert>;
  if (empty) return <EmptyState title={emptyTitle}>{emptyText}</EmptyState>;
  return <>{children}</>;
}

// ---- hooks ----
export interface Async<T> { status: 'loading' | 'error' | 'ready'; data: T | null; error: unknown; reload: () => void }
/** Run a fetcher on mount and whenever `deps` change. Stale answers are dropped. */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]): Async<T> {
  const [s, set] = useState<{ status: Async<T>['status']; data: T | null; error: unknown }>({ status: 'loading', data: null, error: null });
  const [n, setN] = useState(0);
  const ref = useRef(fn); ref.current = fn;
  useEffect(() => {
    let live = true;
    set(p => ({ ...p, status: 'loading' }));
    ref.current().then(d => live && set({ status: 'ready', data: d, error: null }), e => live && set({ status: 'error', data: null, error: e }));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [n, ...deps]);
  return { ...s, reload: () => setN(x => x + 1) };
}
export interface Page<T> { items: T[]; next_cursor: string | null }
export interface Paged<T> { rows: T[]; status: 'loading' | 'error' | 'ready'; error: unknown; hasMore: boolean; loadingMore: boolean; loadMore: () => void; reload: () => void }
/** Cursor paging: fetchPage(cursor) returns { items, next_cursor } (the E16 shape). Re-fetches the first page when `deps` change. */
export function usePaged<T>(fetchPage: (cursor: string | null) => Promise<Page<T>>, deps: unknown[]): Paged<T> {
  const [st, setSt] = useState<{ rows: T[]; next: string | null; status: Paged<T>['status']; error: unknown; more: boolean }>({ rows: [], next: null, status: 'loading', error: null, more: false });
  const [n, setN] = useState(0);
  const f = useRef(fetchPage); f.current = fetchPage;
  const gen = useRef(0);
  useEffect(() => {
    const my = ++gen.current;
    setSt({ rows: [], next: null, status: 'loading', error: null, more: false });
    f.current(null).then(p => { if (gen.current === my) setSt({ rows: p.items, next: p.next_cursor, status: 'ready', error: null, more: false }); },
      e => { if (gen.current === my) setSt(s => ({ ...s, status: 'error', error: e })); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [n, ...deps]);
  const stRef = useRef(st); stRef.current = st;
  const loadMore = useCallback(() => {
    const s = stRef.current, my = gen.current;
    if (!s.next || s.more) return;
    setSt(x => ({ ...x, more: true }));
    f.current(s.next).then(p => { if (gen.current === my) setSt(x => ({ ...x, rows: [...x.rows, ...p.items], next: p.next_cursor, more: false })); },
      e => { if (gen.current === my) setSt(x => ({ ...x, more: false, error: e })); });
  }, []);
  return { rows: st.rows, status: st.status, error: st.error, hasMore: st.next !== null, loadingMore: st.more, loadMore, reload: () => setN(x => x + 1) };
}

// ---- DataTable ----
/** render(value, row) like the mocks. A one-argument render keeps the old meaning and receives the row (value-only renderers write `(v, _r) =>`). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface Column<T> { key: string; label: string; unit?: string; min?: number; flex?: number; align?: 'left' | 'right'; render?: (value: any, row: T) => ReactNode }
const cell = <T,>(c: Column<T>, row: T): ReactNode => {
  const value = (row as Record<string, unknown>)[c.key];
  if (!c.render) return String(value ?? '');
  return c.render.length >= 2 ? c.render(value, row) : (c.render as unknown as (r: T) => ReactNode)(row);
};
export interface DataTableProps<T> {
  columns: Array<Column<T>>; rows: T[]; caption?: string;
  status?: 'loading' | 'error' | 'ready'; error?: unknown; onRetry?: () => void;
  emptyTitle?: string; emptyText?: ReactNode;
  hasMore?: boolean; loadingMore?: boolean; onMore?: () => void;
  rowKey?: (row: T, i: number) => string; onRowClick?: (row: T) => void;
}
/** Same markup as the DS DataTable (ui-table), plus loading, error, empty and a cursor "Show more" footer. */
export function DataTable<T>({ columns, rows, caption, status = 'ready', error, onRetry, emptyTitle = 'No rows', emptyText, hasMore, loadingMore, onMore, rowKey, onRowClick }: DataTableProps<T>) {
  if (status !== 'ready' || rows.length === 0) return <Status status={status} error={error} onRetry={onRetry} empty={rows.length === 0} emptyTitle={emptyTitle} emptyText={emptyText} />;
  const template = columns.map(c => `minmax(${c.min ?? 120}px, ${c.flex ?? 1}fr)`).join(' ');
  const floors = columns.reduce((s, c) => s + (c.min ?? 120) + 13, 0);
  return (
    <>
      <div className="ui-table__scroll">
        {caption ? <p style={{ font: 'var(--type-caption)', color: 'var(--text-muted)', margin: 0, padding: 'var(--space-sm) var(--space-md) 0' }}>{caption}</p> : null}
        <div className="ui-table" role="table" style={{ minWidth: floors }}>
          <div className="ui-table__row ui-table__row--head" role="row" style={{ gridTemplateColumns: template }}>
            {columns.map(c => (
              <span key={c.key} role="columnheader" className="ui-table__cell ui-table__cell--head" style={{ textAlign: c.align ?? 'left' }}>
                {c.label}{c.unit ? <span style={{ textTransform: 'none', letterSpacing: 0, fontWeight: 400 }}> ({c.unit})</span> : null}
              </span>
            ))}
          </div>
          {rows.map((row, i) => (
            <div key={rowKey ? rowKey(row, i) : i} role="row" className="ui-table__row" style={{ gridTemplateColumns: template, cursor: onRowClick ? 'pointer' : undefined }} onClick={onRowClick ? () => onRowClick(row) : undefined}>
              {columns.map(c => <span key={c.key} role="cell" className="ui-table__cell" style={{ textAlign: c.align ?? 'left' }}>{cell(c, row)}</span>)}
            </div>
          ))}
        </div>
      </div>
      {hasMore ? <div className="ui-more"><Button variant="secondary" size="sm" onClick={onMore} disabled={loadingMore}>{loadingMore ? 'Loading' : 'Show more'}</Button></div> : null}
    </>
  );
}

/** Previous / Next pager with "1 to 25 of 1,300 records" (the mock's cc-pager). Cursor lists have no random access, so it steps one page at a time. */
export function Pager({ from, to, total, noun = 'records', hasPrev, hasNext, onPrev, onNext }: { from: number; to: number; total?: number | null; noun?: string; hasPrev: boolean; hasNext: boolean; onPrev: () => void; onNext: () => void }) {
  return (
    <div className="ui-pager">
      <span>{to === 0 ? `0 ${noun}` : `${from} to ${to}${total != null ? ' of ' + total.toLocaleString('en-US') : ''} ${noun}`}</span>
      <span className="ui-pager__btns">
        <Button variant="secondary" size="sm" icon="chevron-left" disabled={!hasPrev} onClick={onPrev}>Previous</Button>
        <Button variant="secondary" size="sm" iconAfter="chevron-right" disabled={!hasNext} onClick={onNext}>Next</Button>
      </span>
    </div>
  );
}
export interface Pages<T> { rows: T[]; status: 'loading' | 'error' | 'ready'; error: unknown; page: number; from: number; to: number; hasPrev: boolean; hasNext: boolean; prev: () => void; next: () => void; reload: () => void }
/** Page-by-page cursor reading for Pager. Going Previous reuses the stored cursor. Changing `deps` returns to page 1. */
export function usePages<T>(fetchPage: (cursor: string | null) => Promise<Page<T>>, deps: unknown[], size = 25): Pages<T> {
  const key = JSON.stringify(deps);
  const [s, setS] = useState<{ key: string; cursors: Array<string | null>; i: number }>({ key, cursors: [null], i: 0 });
  const cur = s.key === key ? s : { key, cursors: [null as string | null], i: 0 };
  const q = useAsync(() => fetchPage(cur.cursors[cur.i] ?? null), [key, cur.i]);
  const rows = q.data?.items ?? [];
  const nxt = q.data?.next_cursor ?? null;
  return {
    rows, status: q.status, error: q.error, page: cur.i, from: cur.i * size + 1, to: cur.i * size + rows.length, hasPrev: cur.i > 0, hasNext: nxt !== null,
    prev: () => setS({ ...cur, i: Math.max(0, cur.i - 1) }),
    next: () => { if (nxt) setS({ key, cursors: [...cur.cursors.slice(0, cur.i + 1), nxt], i: cur.i + 1 }); },
    reload: q.reload,
  };
}

// ---- pill filters, drawer, confirm dialog ----
/** Single-choice filter chips. value null = "All". */
export function PillFilters({ options, value, onChange, allLabel = 'All' }: { options: Array<{ id: string; label: string; count?: number }>; value: string | null; onChange: (id: string | null) => void; allLabel?: string }) {
  const all = [{ id: '', label: allLabel } as { id: string; label: string; count?: number }, ...options];
  return (
    <div className="ui-pills" role="group" aria-label="Filter">
      {all.map(o => <button key={o.id} type="button" className="ui-pill" aria-pressed={(value ?? '') === o.id} onClick={() => onChange(o.id === '' ? null : o.id)}>{o.label}{o.count != null ? <span style={{ color: 'var(--text-faint)' }}> ({o.count})</span> : null}</button>)}
    </div>
  );
}
/** Right side panel. Esc or the scrim closes it. */
export function Drawer({ open, title, subtitle, onClose, footer, children }: { open: boolean; title: string; subtitle?: string; onClose: () => void; footer?: ReactNode; children?: ReactNode }) {
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <>
      <div className="ui-drawer__scrim" onClick={onClose} />
      <aside className="ui-drawer" role="dialog" aria-label={title}>
        <div className="ui-drawer__head"><div><h3 className="ui-card__title">{title}</h3>{subtitle ? <p className="ui-card__sub">{subtitle}</p> : null}</div><button type="button" className="ui-iconbtn ui-iconbtn--sm" aria-label="Close" onClick={onClose}><Icon name="x" size={16} /></button></div>
        <div className="ui-drawer__body">{children}</div>
        {footer ? <div className="ui-drawer__foot">{footer}</div> : null}
      </aside>
    </>
  );
}
/** Confirm with a required reason (lld 4.2: every human decision carries reason_text). onConfirm gets the trimmed reason; a thrown error shows inline. */
export function ConfirmDialog({ open, title, body, confirmLabel = 'Confirm', danger, reasonLabel = 'Reason', reasonHint = 'Required. It is kept in the audit record.', onConfirm, onCancel }: {
  open: boolean; title: string; body?: ReactNode; confirmLabel?: string; danger?: boolean; reasonLabel?: string; reasonHint?: string; onConfirm: (reason: string) => Promise<void> | void; onCancel: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [reason, setReason] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState<unknown>(null);
  useEffect(() => {
    const d = ref.current; if (!d) return;
    if (open && !d.open) { setReason(''); setErr(null); d.showModal?.(); } else if (!open && d.open) d.close();
  }, [open]);
  const ok = reason.trim().length > 0 && !busy;
  const go = async () => { setBusy(true); setErr(null); try { await onConfirm(reason.trim()); } catch (e) { setErr(e); } finally { setBusy(false); } };
  return (
    <dialog ref={ref} className="ui-dialog" onCancel={e => { e.preventDefault(); onCancel(); }} aria-label={title}>
      <div className="ui-dialog__in">
        <div><h3 className="ui-card__title">{title}</h3>{body ? <p className="ui-card__sub">{body}</p> : null}</div>
        <Input label={reasonLabel} hint={reasonHint} multiline rows={3} value={reason} onChange={e => setReason(e.target.value)} />
        {err ? <Alert tone="danger">{errorMessage(err)}</Alert> : null}
        <div className="ui-dialog__acts">
          <Button variant="secondary" onClick={onCancel} disabled={busy}>Cancel</Button>
          <Button variant={danger ? 'danger' : 'primary'} onClick={go} disabled={!ok}>{confirmLabel}</Button>
        </div>
      </div>
    </dialog>
  );
}
