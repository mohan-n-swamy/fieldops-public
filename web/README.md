# fieldops web

Vite + React 19 + TypeScript strict + react-router (hash routes). No UI kit, no Tailwind. The styling IS the NorthstarOps design system
(`src/styles/ds`, copied unchanged from design system 7cbced05 in Claude Design). Every screen is ported from its `specs/001-fieldops-platform/design/v2/<ID>-*.html`
mock: same structure, same class recipe, `var(--*)` tokens only, Lucide icons, dark by default. Theme goes on the `.cc-frame` wrapper (`data-theme`), never on `<html>`.

## Run

```
npm install
npm run dev                                   # http://localhost:58201, no API
VITE_API=http://127.0.0.1:PORT npm run dev    # proxies /v1/* (incl. the SSE feed) to a fieldops server
npm run build                                 # tsc + vite build -> web/dist (relative base ./, hash routes: any static server works)
npm test                                      # vitest
```
The server serves `web/dist` at `/`. Links use `#/route`, so no server-side route fallback is needed. The set-password link is `/#/set-password?link_token=...`.

## Write a screen

`src/screens/<ID>.tsx` default-exports the component (the route lazy-loads it). Imports: `import { ... } from '@/ui'`, `import { api, useFeed } from '@/api'`.
Types and constants from the backend by alias: `import type { ExceptionList } from '@backend/shared/wire'`, `import { EXCEPTION_ITEM_STATE } from '@backend/shared/state-codes'` (types and constants only).
Routes: `src/shell/routes.ts` (path and role per screen id; REP-01 = `/reports`, kind view by `?kind=attendance|overtime|absence|shift`, none = report centre).

```tsx
export default function SUP02() {
  const [kind, setKind] = useState<string | null>(null);
  const q = usePaged<ExceptionItem>(c => api.get<ExceptionList>('/v1/exceptions', { kind, cursor: c }), [kind]);
  useFeed({ onMessage: m => { if (m.kind.startsWith('exception')) q.reload(); }, onResync: q.reload });
  return <>
    <PageHead title="Exception queue" subtitle="..." />
    <FilterBand><Select label="Branch" options={[...]} /></FilterBand>
    <Body answer="6 exceptions are open. Each needs a decision with a reason.">
      <PillFilters options={[...]} value={kind} onChange={setKind} />
      <Card title="Queue"><DataTable columns={cols} rows={q.rows} status={q.status} error={q.error} onRetry={q.reload} hasMore={q.hasMore} loadingMore={q.loadingMore} onMore={q.loadMore} /></Card>
      <Foot items={[{ term: '...', definition: '...' }]} sources="Screen SUP-02 ..." />
    </Body>
  </>;
}
```
A screen is `PageHead` first, then optional `FilterBand`, then `Body`. The rail and frame come from the shell.

## Shared components (`@/ui`) - FROZEN API

Layout and patterns (`ui/patterns.tsx`)
- `PageHead { title, subtitle?, actions?, exportable?, onExport?(fmt 'png'|'csv') }` - TopBar; theme toggle always last.
- `FilterBand { children }` - `cc-filters`; children are `Select` / `Input` (each takes a 160-190px slot).
- `Body { answer?, children }` - `cc-body`; `answer` renders the `gr-answer` line first.
- `Tiles { title?, subtitle?, tiles: StatTileProps[], cols=6 }` - a Card of StatTiles. `StatTile { label, value, unit?, sub?, delta?, deltaTone?, meter? }`.
- `Split { children, side }` - main column + side column (`cc-split`). `Foot { items, notes?, sources? }` - DefinitionsPanel + copyright. `Note { children }` - the info line (use only while a screen shows sample data).
- `DataTable<T> { columns: {key,label,unit?,min?,flex?,align?,render?(value,row)}[], rows, caption?, status?('loading'|'error'|'ready'), error?, onRetry?, emptyTitle?, emptyText?, hasMore?, loadingMore?, onMore?, rowKey?, onRowClick? }` - loading, error (with Try again) and empty states built in; "Show more" footer for cursor paging.
  `render(value, row)` is the mock's signature. A render with ONE parameter keeps the old meaning and receives the row; write `(v, _r) =>` for a value-only render.
- `Pager { from, to, total?, hasPrev, hasNext, onPrev, onNext }` + `usePages(fetchPage(cursor), deps, size)` - the mock's "1 to 25 of N records, Previous / Next" for cursor lists (it stores the cursors, so Previous works). Use it where the mock draws a pager; `usePaged` + "Show more" stays for the rest.
- `Status { status, error?, onRetry?, empty?, emptyTitle?, emptyText?, children }` - same three states for any block.
- `usePaged(fetchPage(cursor) => {items,next_cursor}, deps)` -> `{rows,status,error,hasMore,loadingMore,loadMore,reload}` (E16 shape). `useAsync(fn, deps)` -> `{status,data,error,reload}`.
- `Tabs { tabs: {id,label,count?}[], active, onSelect }`. `PillFilters { options: {id,label,count?}[], value|null, onChange, allLabel? }` (single choice).
- `Drawer { open, title, subtitle?, onClose, footer?, children }` (Esc closes). `ConfirmDialog { open, title, body?, confirmLabel?, danger?, reasonLabel?, onConfirm(reason) , onCancel }` - the button stays off until a non-empty reason is typed; the trimmed text goes to `onConfirm` (send it as `reason_text`); a thrown error shows inline.
- Drawer, ConfirmDialog and PillFilters have no mock; they are composed from tokens (`.ui-*` in `styles/layout.css`). Needs a design pass (U3).

Design system parts (`ui/ds.tsx`, same markup as the DS bundle): `Button {variant,size,icon,iconAfter,block}`, `IconButton`, `Badge {tone,dot}`, `Tag`, `Card {title,subtitle,actions,footnote,boxed,flush}`, `Input {label,hint,error,icon,multiline,rows}`, `Select {label,hint,error,options}`, `Checkbox`, `Radio`, `Switch {checked,onChange}`, `Meter {value,max,tone,label,showValue}` (showValue prints the share above the bar, right aligned, one decimal, or the string you pass), `Breadcrumbs {items:[{label,href?}]}`, `BarChart {data:[{label,value,colour}],height,max}` (one per group, share `max` so heights compare) and `ChartFrame {title,subtitle,series,source}` (legend and source line), `Accordion`, `DefinitionsPanel`, `ExportMenu`, `Alert {tone,title,action}`, `EmptyState {icon,title,action}`, `NavRail`, `TopBar`, `Logo`. Icons: `<Icon name="layout-dashboard" size={20} />` (Lucide kebab-case).

State badges (`ui/aliases.ts`, `ui/StateBadge.tsx`) - the one alias table
- `<StateBadge code={4202} />` shows the alias ("Open") with a tone. `stateAlias(code)` -> `{place, alias}`, `stateLabel(code)`, `stateTone(code)`. The table is derived from `PLACES` in `backend/src/shared/state-codes.ts`; nothing is typed twice.
- Rename a label for display only in `LABEL_OVERRIDES` (keyed by code). Never compare or send a word: compare integers, using the constants from `state-codes.ts`.

## API client (`@/api`)
- `api.get<T>(path, query?)`, `api.post<T>(path, body?, opts?)`, `api.put<T>(...)`. Bearer token is added; every POST/PUT also gets `Idempotency-Key` (uuid v7). To retry the SAME write, pass `{ key }` and reuse it.
- Errors throw `ApiError { status, code, message, details }`; `errorMessage(e)` gives the sentence to show. An unmapped 409 or 422 shows the server's refusal in words ("No show not possible: the date is outside the assignment."), never the generic "changed since you opened it". 401 on a signed-in call clears the session and goes to `#/sign-in?next=...`. Network failure is `code: 'network'`.
- `api.signIn` (E31), `api.setPassword` (E50), `api.signOut` (E52), `api.loadMe()` (`GET /v1/me`).
- Session: token in memory + `sessionStorage` (`fieldops-web-session`). Role drives the rail (`shell/nav.ts`) and `RoleGate`.
- Live feed: `useFeed({ onMessage, onResync, onState })`. The server authenticates E39 by the `Authorization` header only; a browser `EventSource` cannot send headers, so the hook reads the stream with `fetch` and reconnects with backoff. The feed is a nudge: on a message or `onResync`, re-read the screen's own data (E16/E17/E20/E38).

## Decisions and open items
- Hash routes + relative base: the server needs no SPA fallback.
- `GET /v1/me` (E66) answers `MeResponse { staff_ref, display_name, role_key, permission_keys, scope }`. `api.loadMe()` maps `role_key` to the four-way role the shell gates on. The server is still the enforcement.
- Rail items for screens outside S1 (Analytics, Tasks, Inventory, Leave) route to `/not-built/<id>` so the rail matches the mock.
- `lucide-react` is imported whole (~1 MB main chunk, ~200 KB gzip). Switch `ui/Icon.tsx` to per-icon imports if size matters.
