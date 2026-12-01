// React port of the NorthstarOps design system components the mocks use. Same markup and class names as
// _ds_bundle.js (design system 7cbced05), so the stylesheet in styles/ds applies unchanged. Do not restyle.
import { Fragment, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from 'react';
import { Icon } from './Icon';

const cx = (...a: Array<string | false | null | undefined>) => a.filter(Boolean).join(' ');

// ---- core ----
export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'success'; size?: 'sm' | 'md' | 'lg'; icon?: string; iconAfter?: string; block?: boolean; children?: ReactNode;
}
export function Button({ variant = 'primary', size = 'md', icon, iconAfter, block, type = 'button', children, ...rest }: ButtonProps) {
  const ic = size === 'lg' ? 20 : 16;
  return (
    <button type={type} className={cx('ui-btn', 'ui-btn--' + variant, size !== 'md' && 'ui-btn--' + size, block && 'ui-btn--block')} {...rest}>
      {icon ? <Icon name={icon} size={ic} /> : null}{children}{iconAfter ? <Icon name={iconAfter} size={ic} /> : null}
    </button>
  );
}
export function IconButton({ icon, label, size = 'md', outline, ...rest }: { icon: string; label: string; size?: 'sm' | 'md'; outline?: boolean } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'>) {
  return (
    <button type="button" className={cx('ui-iconbtn', size === 'sm' && 'ui-iconbtn--sm', outline && 'ui-iconbtn--outline')} aria-label={label} title={label} {...rest}>
      <Icon name={icon} size={size === 'sm' ? 16 : 20} />
    </button>
  );
}
export type BadgeTone = 'certified' | 'distinction' | 'completed' | 'audited' | 'assigned' | 'success' | 'danger' | 'info' | 'neutral';
const TONES: Record<BadgeTone, string> = {
  certified: 'var(--cert-certified)', distinction: 'var(--cert-distinction)', completed: 'var(--cert-completed)', audited: 'var(--cert-audited)', assigned: 'var(--cert-assigned)',
  success: 'var(--trend-good)', danger: 'var(--trend-bad)', info: 'var(--ink-person)', neutral: 'var(--text-muted)',
};
/** Status label: ink and an optional dot, never a fill. */
export function Badge({ tone = 'neutral', dot, children, style }: { tone?: BadgeTone; dot?: boolean; children: ReactNode; style?: CSSProperties }) {
  return <span className={cx('ui-badge', dot && 'ui-badge--dot')} style={{ color: TONES[tone], ...style }}>{children}</span>;
}
export function Tag({ children, onRemove, icon }: { children: ReactNode; onRemove?: () => void; icon?: string }) {
  return (
    <span className="ui-tag">
      {icon ? <Icon name={icon} size={14} /> : null}{children}
      {onRemove ? <button type="button" aria-label="Remove" onClick={onRemove}><Icon name="x" size={14} /></button> : null}
    </span>
  );
}
export interface CardProps { title?: ReactNode; subtitle?: ReactNode; actions?: ReactNode; footnote?: ReactNode; tone?: 'default' | 'sunken'; flush?: boolean; boxed?: boolean; children?: ReactNode; style?: CSSProperties }
export function Card({ title, subtitle, actions, footnote, tone = 'default', flush, boxed, children, style }: CardProps) {
  return (
    <section className={cx('ui-card', tone === 'sunken' && 'ui-card--sunken', flush && 'ui-card--flush', boxed && 'ui-card--boxed')} style={style}>
      {title || actions ? (
        <header className="ui-card__head">
          <div style={{ minWidth: 0 }}>
            {title ? <h3 className="ui-card__title">{title}</h3> : null}
            {subtitle ? <p className="ui-card__sub">{subtitle}</p> : null}
          </div>
          {actions ? <div style={{ display: 'flex', gap: 'var(--space-sm)', alignItems: 'center', flexWrap: 'wrap' }}>{actions}</div> : null}
        </header>
      ) : null}
      {children}
      {footnote ? <p className="ui-card__foot">{footnote}</p> : null}
    </section>
  );
}
const LOGO = { horizontal: { colour: 'logo-horizontal-colour.png', white: 'logo-horizontal-white.png', ratio: 3300 / 554 }, emblem: { colour: 'emblem-brand.png', white: 'emblem-brand.png', ratio: 1 } };
/** Official lockups from public/assets. Never redraw or recolour the mark. */
export function Logo({ variant = 'horizontal', tone = 'colour', height = 32, alt = 'Northstar Operations' }: { variant?: 'horizontal' | 'emblem'; tone?: 'colour' | 'white'; height?: number; alt?: string }) {
  const s = LOGO[variant];
  return <img src={'assets/' + s[tone]} alt={alt} style={{ height, width: Math.round(height * s.ratio), display: 'block', objectFit: 'contain' }} />;
}

// ---- forms ----
interface FieldExtras { label?: string; hint?: string; error?: string; style?: CSSProperties }
export function Input({ label, hint, error, icon, multiline, rows = 3, id, style, ...rest }: FieldExtras & { icon?: string; multiline?: boolean; rows?: number } & InputHTMLAttributes<HTMLInputElement> & InputHTMLAttributes<HTMLTextAreaElement> & { id?: string }) {
  const uid = useId(); const fid = id || uid;
  const common = { id: fid, className: 'ui-input', 'aria-invalid': error ? ('true' as const) : undefined };
  const field = multiline
    ? <textarea {...common} rows={rows} {...(rest as object)} />
    : <input {...common} {...(rest as InputHTMLAttributes<HTMLInputElement>)} />;
  return (
    <div className="ui-field" style={style}>
      {label ? <label className="ui-field__label" htmlFor={fid}>{label}</label> : null}
      {icon && !multiline ? <span className="ui-inputwrap"><span className="ui-inputicon"><Icon name={icon} size={18} /></span>{field}</span> : field}
      {hint && !error ? <span className="ui-field__hint">{hint}</span> : null}
      {error ? <span className="ui-field__error">{error}</span> : null}
    </div>
  );
}
export type Option = string | { value: string; label: string };
export function Select({ label, hint, error, options = [], id, style, ...rest }: FieldExtras & { options?: Option[] } & SelectHTMLAttributes<HTMLSelectElement>) {
  const uid = useId(); const fid = id || uid;
  return (
    <div className="ui-field" style={style}>
      {label ? <label className="ui-field__label" htmlFor={fid}>{label}</label> : null}
      <span className="ui-selectwrap">
        <select id={fid} className="ui-input ui-select" aria-invalid={error ? 'true' : undefined} {...rest}>
          {options.map(o => { const v = typeof o === 'string' ? o : o.value; const l = typeof o === 'string' ? o : o.label; return <option key={v} value={v}>{l}</option>; })}
        </select>
        <span className="ui-selecticon"><Icon name="chevron-down" size={18} /></span>
      </span>
      {hint && !error ? <span className="ui-field__hint">{hint}</span> : null}
      {error ? <span className="ui-field__error">{error}</span> : null}
    </div>
  );
}
export function Checkbox({ label, hint, disabled, style, ...rest }: { label: ReactNode; hint?: string; style?: CSSProperties } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className={cx('ui-check', disabled && 'ui-check--disabled')} style={style}>
      <input type="checkbox" disabled={disabled} {...rest} />
      <span>{label}{hint ? <span className="ui-field__hint" style={{ display: 'block' }}>{hint}</span> : null}</span>
    </label>
  );
}
export function Radio({ label, hint, name, disabled, style, ...rest }: { label: ReactNode; hint?: string; style?: CSSProperties } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className={cx('ui-check', disabled && 'ui-check--disabled')} style={style}>
      <input type="radio" name={name} disabled={disabled} {...rest} />
      <span>{label}{hint ? <span className="ui-field__hint" style={{ display: 'block' }}>{hint}</span> : null}</span>
    </label>
  );
}
export function Switch({ label, checked, onChange, disabled }: { label?: ReactNode; checked: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  return (
    <label className="ui-switch" data-on={String(checked)} style={{ opacity: disabled ? 0.5 : 1 }}>
      <span className="ui-switch__track"><span className="ui-switch__knob" /></span>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={e => onChange(e.target.checked)} style={{ position: 'absolute', opacity: 0, width: 1, height: 1 }} />
      {label ? <span>{label}</span> : null}
    </label>
  );
}

// ---- data ----
export function Meter({ value, max = 100, tone = 'accent', label, showValue }: { value: number; max?: number; tone?: 'accent' | 'success' | 'danger' | 'info'; label?: string; showValue?: boolean | string }) {
  const pct = Math.max(0, Math.min(100, (value / max) * 100));
  const colour = { accent: 'var(--accent)', success: 'var(--green-500)', danger: 'var(--red-500)', info: 'var(--blue-500)' }[tone];
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3xs)', minWidth: 0 }}>
      {showValue ? <span className="ui-meter__value">{typeof showValue === 'string' ? showValue : pct.toFixed(1) + '%'}</span> : null}
      <div className="ui-meter" role="progressbar" aria-valuenow={value} aria-valuemin={0} aria-valuemax={max} aria-label={label}><div className="ui-meter__fill" style={{ width: pct + '%', background: colour }} /></div>
    </div>
  );
}
export interface StatTileProps { label: string; value: ReactNode; unit?: string; sub?: string; delta?: string; deltaTone?: 'success' | 'danger' | 'neutral'; meter?: { value: number; max: number; tone?: 'accent' | 'success' | 'danger' | 'info' } }
export function StatTile({ label, value, unit, sub, delta, deltaTone, meter }: StatTileProps) {
  const neg = !!delta && delta.trim().startsWith('-');
  const tone = deltaTone ?? (neg ? 'danger' : 'success');
  const colour = tone === 'danger' ? 'var(--text-danger)' : tone === 'neutral' ? 'var(--text-muted)' : 'var(--text-success)';
  return (
    <div className="ui-stat">
      <span className="ui-stat__label">{label}</span>
      <span className="ui-stat__value">{value}{unit ? <span className="ui-stat__unit">{unit}</span> : null}
        {delta ? <span className="ui-delta" style={{ color: colour }}><Icon name={neg ? 'trending-down' : 'trending-up'} size={14} />{delta}</span> : null}
      </span>
      {meter ? <Meter value={meter.value} max={meter.max} tone={meter.tone} /> : null}
      {sub ? <span className="ui-stat__sub">{sub}</span> : null}
    </div>
  );
}

// ---- disclosure and feedback ----
export function Accordion({ title, subtitle, defaultOpen = false, children }: { title: ReactNode; subtitle?: ReactNode; defaultOpen?: boolean; children?: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="ui-disc" data-open={String(open)}>
      <button type="button" className="ui-disc__head" aria-expanded={open} onClick={() => setOpen(o => !o)}>
        <span style={{ minWidth: 0 }}>{title}{subtitle ? <span style={{ display: 'block', font: 'var(--type-caption)', color: 'var(--text-muted)', fontWeight: 400 }}>{subtitle}</span> : null}</span>
        <span className="ui-disc__chev"><Icon name="chevron-down" size={20} /></span>
      </button>
      {open ? <div className="ui-disc__body">{children}</div> : null}
    </div>
  );
}
export function DefinitionsPanel({ title = 'Definitions and formulas', items = [], notes, sources }: { title?: string; items?: Array<{ term: string; definition: string; formula?: string }>; notes?: string; sources?: string }) {
  return (
    <Accordion title={title} subtitle={items.length + ' terms defined'}>
      <dl className="ui-defs">
        {items.map((it, i) => (
          <div key={i} style={{ minWidth: 0 }}><dt>{it.term}</dt><dd>{it.definition}{it.formula ? <span style={{ display: 'block', fontFamily: 'var(--font-mono)', color: 'var(--text-muted)', marginTop: 2 }}>{it.formula}</span> : null}</dd></div>
        ))}
      </dl>
      {notes ? <p style={{ font: 'var(--type-caption)', color: 'var(--text-muted)', margin: 'var(--space-md) 0 0' }}>{notes}</p> : null}
    </Accordion>
  );
}
/** PNG and CSV are always both offered. */
export function ExportMenu({ onExport, label = 'Export' }: { onExport?: (fmt: 'png' | 'csv') => void; label?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const away = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, []);
  const pick = (f: 'png' | 'csv') => { setOpen(false); onExport?.(f); };
  return (
    <span className="ui-menu" ref={ref}>
      <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(o => !o)}><Icon name="download" size={16} />{label}<Icon name="chevron-down" size={16} /></button>
      {open ? (
        <span className="ui-menu__pop" role="menu">
          <button type="button" className="ui-menu__item" role="menuitem" onClick={() => pick('png')}><Icon name="image" size={18} /><span>PNG image<span style={{ display: 'block', font: 'var(--type-caption)', color: 'var(--text-faint)' }}>Current theme, full background</span></span></button>
          <button type="button" className="ui-menu__item" role="menuitem" onClick={() => pick('csv')}><Icon name="table" size={18} /><span>CSV data<span style={{ display: 'block', font: 'var(--type-caption)', color: 'var(--text-faint)' }}>Raw rows behind this view</span></span></button>
        </span>
      ) : null}
    </span>
  );
}
const ALERT = {
  info: { fg: 'var(--blue-500)', bg: 'var(--surface-info-soft)', icon: 'info' }, success: { fg: 'var(--text-success)', bg: 'var(--surface-success-soft)', icon: 'circle-check' },
  warning: { fg: 'var(--text-accent)', bg: 'var(--surface-accent-soft)', icon: 'triangle-alert' }, danger: { fg: 'var(--text-danger)', bg: 'var(--surface-danger-soft)', icon: 'circle-alert' },
};
export function Alert({ tone = 'info', title, children, action }: { tone?: keyof typeof ALERT; title?: string; children?: ReactNode; action?: ReactNode }) {
  const t = ALERT[tone];
  return (
    <div className="ui-alert" style={{ background: t.bg, borderColor: 'transparent' }} role={tone === 'danger' ? 'alert' : 'status'}>
      <span style={{ color: t.fg, display: 'flex', flex: '0 0 auto', marginTop: 1 }}><Icon name={t.icon} size={20} /></span>
      <div style={{ minWidth: 0, flex: 1 }}>{title ? <p className="ui-alert__title" style={{ color: 'var(--text-heading)' }}>{title}</p> : null}<div style={{ color: 'var(--text-body)' }}>{children}</div></div>
      {action ? <div style={{ flex: '0 0 auto' }}>{action}</div> : null}
    </div>
  );
}
export function EmptyState({ icon = 'inbox', title, children, action }: { icon?: string; title?: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="ui-empty">
      <span style={{ color: 'var(--text-faint)', display: 'flex' }}><Icon name={icon} size={34} /></span>
      {title ? <p className="ui-empty__title">{title}</p> : null}
      {children ? <p style={{ margin: 0, maxWidth: '46ch', font: 'var(--type-body-sm)' }}>{children}</p> : null}
      {action}
    </div>
  );
}


/** Breadcrumb trail (ui-crumbs). The last item has no href and is the current page. */
export function Breadcrumbs({ items }: { items: Array<{ label: string; href?: string }> }) {
  return (
    <nav className="ui-crumbs" aria-label="Breadcrumb">
      {items.map((c, i) => <Fragment key={c.label}>{i > 0 ? <span aria-hidden="true">/</span> : null}{c.href ? <a href={c.href}>{c.label}</a> : <span aria-current="page">{c.label}</span>}</Fragment>)}
    </nav>
  );
}
/** Vertical bars on a shared scale (REP-04 pairs, one BarChart per day with the same `max`). Each bar is a role="img" with its label and value; no fill outside the bars. */
export function BarChart({ data, height = 150, max }: { data: Array<{ label: string; value: number; colour: string }>; height?: number; max?: number }) {
  const top = max ?? Math.max(1, ...data.map(d => d.value));
  return (
    <div className="ui-bars" style={{ height }} role="img" aria-label={data.map(d => `${d.label ? d.label + ' ' : ''}${d.value}`).join(', ')}>
      {data.map((d, i) => <div key={i} className="ui-bars__bar" title={`${d.label ? d.label + ': ' : ''}${d.value}`} style={{ height: Math.max(2, Math.min(1, d.value / top) * height), background: d.colour }} />)}
    </div>
  );
}
/** Title, subtitle, legend, chart, source line (ui-chart). */
export function ChartFrame({ title, subtitle, series = [], source, children }: { title?: string; subtitle?: string; series?: Array<{ label: string; colour: string }>; source?: string; children?: ReactNode }) {
  return (
    <div className="ui-chart">
      {title ? <div><h3 className="ui-chart__title">{title}</h3>{subtitle ? <p className="ui-chart__sub">{subtitle}</p> : null}</div> : null}
      {series.length ? <div className="ui-legend">{series.map(x => <span key={x.label} className="ui-legend__item"><span className="ui-legend__swatch" style={{ background: x.colour }} />{x.label}</span>)}</div> : null}
      {children}
      {source ? <p className="ui-chart__sub">{source}</p> : null}
    </div>
  );
}

// ---- navigation ----
export interface NavItem { id: string; label: string; icon?: string; badge?: number | string }
export interface NavGroup { label?: string; items: NavItem[] }
export function NavRail({ groups, active, onSelect, header, footer }: { groups: NavGroup[]; active?: string; onSelect?: (id: string) => void; header?: ReactNode; footer?: ReactNode }) {
  return (
    <nav className="ui-rail" aria-label="Primary">
      {header}
      {groups.map((g, gi) => (
        <div key={gi} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          {g.label ? <span className="ui-rail__group">{g.label}</span> : null}
          {g.items.map(it => (
            <button key={it.id} type="button" className="ui-rail__item" aria-current={active === it.id ? 'page' : undefined} onClick={() => onSelect?.(it.id)}>
              {it.icon ? <Icon name={it.icon} size={18} /> : null}
              <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{it.label}</span>
              {it.badge != null ? <span className="ui-rail__badge">{it.badge}</span> : null}
            </button>
          ))}
        </div>
      ))}
      {footer ? <div style={{ marginTop: 'auto' }}>{footer}</div> : null}
    </nav>
  );
}
export function Tabs({ tabs, active, onSelect }: { tabs: Array<{ id: string; label: string; count?: number }>; active: string; onSelect: (id: string) => void }) {
  return (
    <div className="ui-tabs" role="tablist">
      {tabs.map(t => (
        <button key={t.id} type="button" role="tab" className="ui-tabs__tab" aria-selected={active === t.id} onClick={() => onSelect(t.id)}>
          {t.label}{t.count != null ? <span style={{ color: 'var(--text-faint)', fontWeight: 400 }}> ({t.count})</span> : null}
        </button>
      ))}
    </div>
  );
}
export function TopBar({ title, subtitle, actions }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="ui-topbar">
      <div style={{ minWidth: 0 }}><h2 className="ui-topbar__title">{title}</h2>{subtitle ? <span className="ui-topbar__sub">{subtitle}</span> : null}</div>
      {actions ? <div className="ui-topbar__actions">{actions}</div> : null}
    </header>
  );
}
