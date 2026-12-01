// Pure React DOM primitives implementing the vendored design/v2/FA-* and ADM-01 NorthstarOps boards.
// Zero react-native dependency; every token comes from theme.ts and every icon from lucide-react.
import { createContext, useContext, useId, useState, type CSSProperties, type ReactNode } from 'react';
import {
  ArrowLeft, Bell, Briefcase, CalendarDays, Camera, CameraOff, Check, ChevronDown, ChevronUp, CircleAlert, CircleCheck, ClipboardCheck,
  Clock, CloudUpload, Coffee, Crosshair, Eye, FileText, House, IdCard, Image as ImageIcon, Info, KeyRound, Landmark, ListChecks, Lock,
  LogIn, LogOut, MapPin, Moon, PenLine, Pencil, Phone, Play, ScanFace, Send, ShieldCheck, Smartphone, Sun, User, UserRoundCog, Users, Wifi, WifiOff, X,
} from 'lucide-react';
import { colors, control, font, hairline, inkTick, meterHeight, radius, screenMax, sp, tabHeight, tap, type, type Colors, type Scheme } from './theme';

const KEY = 'fieldops-fa-theme';
const saved = (): Scheme | null => {
  try {
    const v = globalThis.localStorage?.getItem(KEY);
    return v === 'dark' || v === 'light' ? v : null;
  } catch { return null; }
};

const Ctx = createContext<{ scheme: Scheme; c: Colors; toggle(): void }>({ scheme: 'light', c: colors.light, toggle() {} });
export const useTheme = () => useContext(Ctx);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [scheme, setScheme] = useState<Scheme>(() => saved() ?? 'light');
  const toggle = () => {
    const n: Scheme = scheme === 'dark' ? 'light' : 'dark';
    setScheme(n);
    try { globalThis.localStorage?.setItem(KEY, n); } catch { /* private mode */ }
  };
  return (
    <Ctx.Provider value={{ scheme, c: colors[scheme], toggle }}>
      <div data-theme={scheme} style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', backgroundColor: colors[scheme].surfacePage, color: colors[scheme].textBody }}>
        {children}
      </div>
    </Ctx.Provider>
  );
}

const ICONS = {
  'arrow-left': ArrowLeft, bell: Bell, 'calendar-days': CalendarDays, camera: Camera, check: Check, 'circle-alert': CircleAlert, 'circle-check': CircleCheck, 'clipboard-check': ClipboardCheck,
  clock: Clock, coffee: Coffee, crosshair: Crosshair, eye: Eye, house: House, 'id-card': IdCard, image: ImageIcon, info: Info, 'key-round': KeyRound, 'list-checks': ListChecks, lock: Lock,
  'log-in': LogIn, 'log-out': LogOut, 'map-pin': MapPin, moon: Moon, pencil: Pencil, phone: Phone, play: Play, 'scan-face': ScanFace, send: Send, 'shield-check': ShieldCheck,
  smartphone: Smartphone, sun: Sun, users: Users, wifi: Wifi, 'wifi-off': WifiOff, 'cloud-upload': CloudUpload, 'user-round-cog': UserRoundCog,
  'chevron-down': ChevronDown, 'chevron-up': ChevronUp, 'camera-off': CameraOff, 'pen-line': PenLine, x: X, landmark: Landmark, user: User, 'file-text': FileText, briefcase: Briefcase,
} as const;

export type IconName = keyof typeof ICONS;
export function Icon({ name, size = 20, color }: { name: IconName; size?: number; color?: string }) {
  const { c } = useTheme();
  const I = ICONS[name];
  return <I size={size} color={color ?? c.textBody} strokeWidth={1.75} style={{ flexShrink: 0 }} />;
}

const INDIC_REGULAR = 'NotoSansDevanagari_400Regular, NotoSansTelugu_400Regular, NotoSansKannada_400Regular, NotoSansBengali_400Regular, NotoSansOriya_400Regular';
const INDIC_SEMIBOLD = 'NotoSansDevanagari_600SemiBold, NotoSansTelugu_600SemiBold, NotoSansKannada_600SemiBold, NotoSansBengali_600SemiBold, NotoSansOriya_600SemiBold';

function stackFor(primary: string): string {
  const indic = primary === font.regular ? INDIC_REGULAR : INDIC_SEMIBOLD;
  return `${primary}, Montserrat, ${indic}, system-ui, sans-serif`;
}

function roleCss(r: (typeof type)[keyof typeof type]): CSSProperties {
  return {
    fontFamily: stackFor(r.fontFamily),
    fontSize: `${r.fontSize}px`,
    lineHeight: `${r.lineHeight}px`,
    ...(r.letterSpacing ? { letterSpacing: `${r.letterSpacing}px` } : {}),
    ...(r.textTransform ? { textTransform: r.textTransform } : {}),
    margin: 0,
  };
}

export const ScriptFont = createContext<{ regular: string; semibold: string } | null>(null);

export function T({ role, color, style, children, accessibilityRole, accessibilityLiveRegion }: {
  role: keyof typeof type; color?: keyof Colors; style?: CSSProperties; children?: ReactNode;
  accessibilityRole?: 'header' | 'text'; accessibilityLiveRegion?: 'polite';
}) {
  const { c } = useTheme();
  const sf = useContext(ScriptFont);
  const base = type[role];
  const chosenFamily = sf
    ? ((style?.fontFamily ?? base.fontFamily) === font.regular ? sf.regular : sf.semibold)
    : (style?.fontFamily ?? base.fontFamily);
  const merged: CSSProperties = {
    ...roleCss(base),
    color: c[color ?? 'textBody'],
    ...style,
    fontFamily: stackFor(chosenFamily),
  };
  if (accessibilityRole === 'header') {
    return <h2 style={merged} aria-live={accessibilityLiveRegion}>{children}</h2>;
  }
  return <div style={merged} aria-live={accessibilityLiveRegion}>{children}</div>;
}

export function useScriptFamily(role: keyof typeof type): CSSProperties | undefined {
  const sf = useContext(ScriptFont);
  if (!sf) return undefined;
  const f = type[role].fontFamily === font.regular ? sf.regular : sf.semibold;
  return { fontFamily: stackFor(f) };
}

export const Answer = ({ children }: { children: ReactNode }) => <T role="answer" color="textHeading">{children}</T>;

export function Screen({ children, tabs }: { children: ReactNode; tabs?: ReactNode }) {
  const { c } = useTheme();
  return (
    <div className="fa-screen" style={{ flex: 1, display: 'flex', flexDirection: 'column', backgroundColor: c.surfacePage, width: '100%', maxWidth: screenMax, margin: '0 auto', minHeight: '100vh' }}>
      <div className="fa-main" style={{ flex: 1, display: 'flex', flexDirection: 'column', padding: `${sp[5]}px`, paddingBottom: `${sp[8]}px`, gap: `${sp[6]}px` }}>
        {children}
      </div>
      {tabs}
    </div>
  );
}

export function Header({ title, sub, back, backLabel }: { title: string; sub?: string; back?: () => void; backLabel?: string }) {
  const { c, scheme, toggle } = useTheme();
  const sfHead = useScriptFamily('h4');
  return (
    <header className="fa-head" style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: `${sp[4]}px` }}>
      {back ? <IconButton icon="arrow-left" label={backLabel ?? 'Back'} onPress={back} /> : null}
      <img src="assets/emblem-brand.png" alt="Northstar Operations" style={{ width: 26, height: 26, borderRadius: 13, objectFit: 'contain', flexShrink: 0 }} />
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        <h1 style={{ ...roleCss(type.h4), color: c.textHeading, ...sfHead }}>{title}</h1>
        {sub ? <T role="caption">{sub}</T> : null}
      </div>
      <IconButton icon={scheme === 'dark' ? 'sun' : 'moon'} label={scheme === 'dark' ? 'Switch to light' : 'Switch to dark'} onPress={toggle} />
    </header>
  );
}

export function IconButton({ icon, label, onPress }: { icon: IconName; label: string; onPress(): void }) {
  const { c } = useTheme();
  return (
    <button type="button" aria-label={label} title={label} onClick={onPress}
      style={{ width: tap, height: tap, display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: radius[2], border: `${hairline}px solid ${c.borderDefault}`, background: 'transparent', cursor: 'pointer', padding: 0, flexShrink: 0 }}>
      <Icon name={icon} size={20} color={c.textHeading} />
    </button>
  );
}

export function Card({ title, subtitle, actions, boxed, children }: { title?: string; subtitle?: string; actions?: ReactNode; boxed?: boolean; children?: ReactNode }) {
  const { c } = useTheme();
  const frame: CSSProperties = boxed
    ? { backgroundColor: c.surfaceCard, border: `${hairline}px solid ${c.borderSubtle}`, borderRadius: radius[2], padding: `${sp[5]}px` }
    : { borderTop: `${hairline}px solid ${c.borderDefault}`, paddingTop: `${sp[4]}px` };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: `${sp[4]}px`, minWidth: 0, ...frame }}>
      {title || actions ? (
        <div style={{ display: 'flex', flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: `${sp[4]}px` }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            {title ? <T role="runin" color="textHeading" accessibilityRole="header">{title}</T> : null}
            {subtitle ? <T role="table" color="textMuted" style={{ marginTop: sp[1] }}>{subtitle}</T> : null}
          </div>
          {actions}
        </div>
      ) : null}
      {children}
    </div>
  );
}

export type Tone = 'success' | 'info' | 'danger' | 'neutral' | 'warning';
const TONE: Record<Tone, keyof Colors> = { success: 'textSuccess', info: 'info', danger: 'textDanger', neutral: 'textMuted', warning: 'textAccent' };
export function Badge({ tone = 'neutral', dot, children }: { tone?: Tone; dot?: boolean; children: ReactNode }) {
  const { c } = useTheme();
  const color = c[TONE[tone]];
  const sfBadge = useScriptFamily('sectionLabel');
  return (
    <span style={{ display: 'inline-flex', flexDirection: 'row', alignItems: 'center', gap: `${sp[2]}px`, flexShrink: 0 }}>
      {dot ? <span style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: color, display: 'inline-block' }} /> : null}
      <span style={{ ...roleCss(type.sectionLabel), color, ...sfBadge }}>{children}</span>
    </span>
  );
}

export function Button({ label, onPress, variant = 'primary', icon, disabled, size = 'lg' }: {
  label: string; onPress(): void; variant?: 'primary' | 'secondary' | 'ghost' | 'success'; icon?: IconName; disabled?: boolean; size?: 'md' | 'lg';
}) {
  const { c } = useTheme();
  const sfBtn = useScriptFamily(size === 'lg' ? 'buttonLg' : 'button');
  const fg = variant === 'primary' || variant === 'success' ? c.textOnAccent : variant === 'secondary' ? c.textHeading : c.textBody;
  const bg = variant === 'success' ? c.textSuccess : variant === 'primary' ? c.accent : 'transparent';
  return (
    <button type="button" disabled={!!disabled} onClick={onPress}
      style={{
        display: 'flex', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: `${sp[3]}px`, width: '100%',
        minHeight: size === 'lg' ? control.lg : tap, padding: `0 ${sp[5]}px`, borderRadius: radius[2],
        border: `${hairline}px solid ${variant === 'secondary' ? c.borderDefault : 'transparent'}`,
        opacity: disabled ? 0.45 : 1, backgroundColor: bg, cursor: disabled ? 'not-allowed' : 'pointer',
      }}>
      {icon ? <Icon name={icon} size={size === 'lg' ? 20 : 16} color={fg} /> : null}
      <span style={{ ...roleCss(size === 'lg' ? type.buttonLg : type.button), color: fg, textAlign: 'center', ...sfBtn }}>{label}</span>
    </button>
  );
}

export function LinkRow({ label, onPress, center, note }: { label: string; onPress(): void; center?: boolean; note?: string }) {
  const { c } = useTheme();
  const sfLink = useScriptFamily('bodySm');
  const link = (
    <a href="#action" role="link" onClick={e => { e.preventDefault(); onPress(); }}
      style={{ minHeight: tap, display: 'inline-flex', alignItems: 'center', alignSelf: center ? 'center' : 'flex-start', textDecoration: 'none', borderBottom: 'none', cursor: 'pointer' }}>
      <span style={{ ...roleCss(type.bodySm), color: c.textLink, borderBottom: `${hairline}px solid ${c.textLink}`, ...sfLink }}>{label}</span>
    </a>
  );
  return note
    ? <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: `${sp[4]}px` }}>{link}<T role="caption">{note}</T></div>
    : link;
}

export function KV({ rows }: { rows: Array<[string, string]> }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: `${sp[3]}px` }}>
      {rows.map(([k, v]) => (
        <div key={k} style={{ display: 'flex', flexDirection: 'row', gap: `${sp[5]}px` }}>
          <T role="table" style={{ width: 84, flexShrink: 0 }}>{k}</T>
          <T role="table" color="textHeading" style={{ flex: 1, fontFamily: font.semibold }}>{v}</T>
        </div>
      ))}
    </div>
  );
}

export function StatusRow({ icon, name, why, state, tone = 'neutral', last }: { icon: IconName; name: string; why: string; state: string; tone?: Tone; last?: boolean }) {
  const { c } = useTheme();
  return (
    <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'flex-start', gap: `${sp[4]}px`, padding: `${sp[4]}px 0`, borderBottom: last ? 'none' : `${hairline}px solid ${c.borderSubtle}` }}>
      <div style={{ paddingTop: sp[1] }}><Icon name={icon} size={20} /></div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <T role="label" color="textHeading">{name}</T>
        <T role="caption">{why}</T>
      </div>
      <Badge tone={tone}>{state}</Badge>
    </div>
  );
}

export function Rows({ children }: { children: ReactNode }) { return <div style={{ display: 'flex', flexDirection: 'column' }}>{children}</div>; }
export function Row({ children, last }: { children: ReactNode; last?: boolean }) {
  const { c } = useTheme();
  return <div style={{ display: 'flex', flexDirection: 'column', padding: `${sp[4]}px 0`, gap: `${sp[3]}px`, borderBottom: last ? 'none' : `${hairline}px solid ${c.borderSubtle}` }}>{children}</div>;
}

export function StatTile({ label, value, unit, meter, sub }: { label: string; value: string; unit?: string; meter?: { value: number; max: number; tone: Tone }; sub?: string }) {
  const { c } = useTheme();
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: `${sp[3]}px` }}>
      <T role="sectionLabel" color="textMuted">{label}</T>
      <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'baseline', gap: `${sp[2]}px` }}>
        <T role="metric" color="textHeading">{value}</T>
        {unit ? <T role="unit" color="textMuted">{unit}</T> : null}
      </div>
      {meter ? (
        <div style={{ height: meterHeight, borderRadius: radius.pill, backgroundColor: c.surfaceInset, overflow: 'hidden' }}>
          <div style={{ height: '100%', width: `${Math.max(0, Math.min(100, (100 * meter.value) / meter.max))}%`, borderRadius: radius.pill, backgroundColor: c[TONE[meter.tone]] }} />
        </div>
      ) : null}
      {sub ? <T role="caption" color="textMuted">{sub}</T> : null}
    </div>
  );
}

export function Alert({ tone = 'info', title, children }: { tone?: Tone; title: string; children: ReactNode }) {
  const { c } = useTheme();
  const color = c[TONE[tone]];
  return (
    <div role="alert" style={{ display: 'flex', flexDirection: 'column', borderTop: `${inkTick}px solid ${color}`, padding: `${sp[4]}px 0`, gap: `${sp[2]}px` }}>
      <T role="label" style={{ color }}>{title}</T>
      <T role="table">{children}</T>
    </div>
  );
}

export function Tag({ icon, children }: { icon: IconName; children: ReactNode }) {
  const { c } = useTheme();
  return (
    <span style={{ display: 'inline-flex', flexDirection: 'row', alignItems: 'center', gap: `${sp[2]}px`, padding: `${sp[1]}px ${sp[3]}px`, borderRadius: radius[1], border: `${hairline}px solid ${c.borderDefault}` }}>
      <Icon name={icon} size={14} /><T role="table">{children}</T>
    </span>
  );
}

export function Tabs({ tabs, active, onSelect }: { tabs: Array<{ id: string; label: string }>; active: string; onSelect(id: string): void }) {
  const { c } = useTheme();
  return (
    <div role="tablist" style={{ display: 'flex', flexDirection: 'row', gap: `${sp[5]}px`, borderBottom: `${hairline}px solid ${c.borderSubtle}` }}>
      {tabs.map(t => (
        <button key={t.id} type="button" role="tab" aria-selected={t.id === active} onClick={() => onSelect(t.id)}
          style={{ minHeight: tap, display: 'flex', alignItems: 'center', justifyContent: 'center', border: 0, borderBottom: `${inkTick}px solid ${t.id === active ? c.accent : 'transparent'}`, background: 'transparent', cursor: 'pointer', padding: 0 }}>
          <span style={{ ...roleCss(type.button), color: t.id === active ? c.textAccent : c.textMuted }}>{t.label}</span>
        </button>
      ))}
    </div>
  );
}

export function Input({ label, hint, error, value, onChangeText, secureTextEntry, keyboardType, maxLength, autoCapitalize, autoComplete, multiline, placeholder }: {
  label: string; hint?: string; error?: string; value: string; onChangeText(v: string): void;
  secureTextEntry?: boolean; keyboardType?: 'number-pad' | 'phone-pad' | 'default'; maxLength?: number;
  autoCapitalize?: 'none'; autoComplete?: 'new-password'; multiline?: boolean; placeholder?: string;
}) {
  const { c } = useTheme();
  const [focus, setFocus] = useState(false);
  const id = useId();
  const inputMode = keyboardType === 'number-pad' ? 'numeric' : keyboardType === 'phone-pad' ? 'tel' : undefined;
  const fieldStyle: CSSProperties = {
    ...roleCss(type.bodySm),
    color: c.textHeading,
    backgroundColor: c.surfaceCard,
    border: `${hairline}px solid ${error ? c.danger : focus ? c.borderAccent : c.borderDefault}`,
    borderRadius: radius[2],
    minHeight: tap,
    padding: `${sp[3]}px ${sp[4]}px`,
    outline: 'none',
    width: '100%',
    boxSizing: 'border-box',
  };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: `${sp[2]}px` }}>
      <label htmlFor={id} style={{ ...roleCss(type.label), color: c.textHeading }}>{label}</label>
      {multiline ? (
        <textarea id={id} aria-label={label} value={value} onChange={e => onChangeText(e.target.value)} onFocus={() => setFocus(true)} onBlur={() => setFocus(false)} placeholder={placeholder} rows={3} style={fieldStyle} />
      ) : (
        <input id={id} aria-label={label} type={secureTextEntry ? 'password' : 'text'} inputMode={inputMode} maxLength={maxLength} autoCapitalize={autoCapitalize} autoComplete={autoComplete}
          value={value} onChange={e => onChangeText(e.target.value)} onFocus={() => setFocus(true)} onBlur={() => setFocus(false)} placeholder={placeholder} style={fieldStyle} />
      )}
      {error ? <T role="caption" color="textDanger">{error}</T> : hint ? <T role="caption" color="textMuted">{hint}</T> : null}
    </div>
  );
}

export function Choice<V extends string | number>({ label, options, value, onSelect, chips }: {
  label: string; options: Array<{ value: V; label: string; sub?: string }>; value: V | null; onSelect(v: V): void; chips?: boolean;
}) {
  const { c } = useTheme();
  const sfChoice = useScriptFamily('bodySm');
  if (chips) {
    return (
      <div role="radiogroup" aria-label={label} style={{ display: 'flex', flexDirection: 'column', gap: `${sp[3]}px` }}>
        <T role="label" color="textHeading">{label}</T>
        <div style={{ display: 'flex', flexDirection: 'row', flexWrap: 'wrap', gap: `${sp[3]}px` }}>
          {options.map(o => (
            <button key={String(o.value)} type="button" role="radio" aria-checked={o.value === value} onClick={() => onSelect(o.value)}
              style={{ minHeight: tap, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: `0 ${sp[4]}px`, borderRadius: radius[2], border: `${o.value === value ? inkTick : hairline}px solid ${o.value === value ? c.accent : c.borderDefault}`, background: 'transparent', cursor: 'pointer' }}>
              <span style={{ ...roleCss(type.bodySm), color: o.value === value ? c.textAccent : c.textHeading, ...sfChoice }}>{o.label}</span>
            </button>
          ))}
        </div>
      </div>
    );
  }
  return (
    <div role="radiogroup" aria-label={label} style={{ display: 'flex', flexDirection: 'column', gap: `${sp[2]}px` }}>
      <T role="label" color="textHeading">{label}</T>
      {options.map((o, i) => (
        <button key={String(o.value)} type="button" role="radio" aria-checked={o.value === value} onClick={() => onSelect(o.value)}
          style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: `${sp[4]}px`, minHeight: tap, border: 0, borderBottom: i === options.length - 1 ? 'none' : `${hairline}px solid ${c.borderSubtle}`, background: 'transparent', textAlign: 'left', padding: 0, cursor: 'pointer', width: '100%' }}>
          <span style={{ width: 18, height: 18, borderRadius: 9, border: `${hairline}px solid ${o.value === value ? c.accent : c.borderStrong}`, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
            {o.value === value ? <span style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: c.accent, display: 'inline-block' }} /> : null}
          </span>
          <span style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
            <T role="bodySm" color="textHeading">{o.label}</T>
            {o.sub ? <T role="caption">{o.sub}</T> : null}
          </span>
        </button>
      ))}
    </div>
  );
}

export const Note = ({ icon = 'info', children }: { icon?: IconName; children: ReactNode }) => (
  <div style={{ display: 'flex', flexDirection: 'row', gap: `${sp[3]}px`, alignItems: 'flex-start' }}>
    <Icon name={icon} size={16} /><T role="caption" style={{ flex: 1 }}>{children}</T>
  </div>
);

export const Actions = ({ children }: { children: ReactNode }) => (
  <div style={{ display: 'flex', flexDirection: 'column', gap: `${sp[4]}px`, alignItems: 'stretch' }}>{children}</div>
);

export function TabBar({ tabs, active, onSelect }: { tabs: Array<{ id: string; label: string; icon: string }>; active: number; onSelect(i: number): void }) {
  const { c } = useTheme();
  return (
    <nav role="tablist" style={{ position: 'sticky', bottom: 0, width: '100%', maxWidth: screenMax, margin: '0 auto', display: 'flex', flexDirection: 'row', backgroundColor: c.surfaceCard, borderTop: `${hairline}px solid ${c.borderDefault}` }}>
      {tabs.map((t, i) => {
        const on = i === active;
        const color = on ? c.textAccent : c.textBody;
        return (
          <button key={t.id} type="button" role="tab" aria-selected={on} onClick={() => onSelect(i)}
            style={{ flex: 1, minHeight: tabHeight, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: `${sp[2]}px`, border: 0, borderTop: `${inkTick}px solid ${on ? c.accent : 'transparent'}`, marginTop: -hairline, background: 'transparent', cursor: 'pointer', padding: 0 }}>
            <Icon name={t.icon as IconName} size={20} color={color} />
            <span style={{ ...roleCss(type.caption), color, fontFamily: `${on ? font.semibold : font.regular}, Montserrat, system-ui, sans-serif` }}>{t.label}</span>
          </button>
        );
      })}
    </nav>
  );
}

export function Select<V extends string | number>({ label, options, value, onSelect, hint }: {
  label: string; options: Array<{ value: V; label: string; font?: string }>; value: V | null; onSelect(v: V): void; hint?: string;
}) {
  const { c } = useTheme();
  const [open, setOpen] = useState(false);
  const sel = options.find(o => o.value === value);
  const shown = sel?.label ?? '';
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: `${sp[2]}px` }}>
      <T role="label" color="textHeading">{label}</T>
      <button type="button" role="combobox" aria-label={label} aria-expanded={open} onClick={() => setOpen(o => !o)}
        style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: `${sp[4]}px`, minHeight: tap, padding: `0 ${sp[4]}px`, backgroundColor: c.surfaceCard, border: `${hairline}px solid ${open ? c.borderAccent : c.borderDefault}`, borderRadius: radius[2], cursor: 'pointer', textAlign: 'left', width: '100%' }}>
        <span style={{ ...roleCss(type.bodySm), color: c.textHeading, flex: 1, ...(sel?.font ? { fontFamily: `${sel.font}, Montserrat, system-ui, sans-serif` } : {}) }}>{shown}</span>
        <Icon name={open ? 'chevron-up' : 'chevron-down'} size={16} />
      </button>
      {open ? (
        <div role="menu" style={{ display: 'flex', flexDirection: 'column', border: `${hairline}px solid ${c.borderDefault}`, borderRadius: radius[2], backgroundColor: c.surfaceCard }}>
          {options.map((o, i) => (
            <button key={String(o.value)} type="button" role="menuitem" onClick={() => { onSelect(o.value); setOpen(false); }}
              style={{ minHeight: tap, display: 'flex', alignItems: 'center', padding: `0 ${sp[4]}px`, border: 0, borderBottom: i === options.length - 1 ? 'none' : `${hairline}px solid ${c.borderSubtle}`, background: 'transparent', cursor: 'pointer', textAlign: 'left', width: '100%' }}>
              <span style={{ ...roleCss(type.bodySm), color: o.value === value ? c.textAccent : c.textHeading, ...(o.font ? { fontFamily: `${o.font}, Montserrat, system-ui, sans-serif` } : {}) }}>{o.label}</span>
            </button>
          ))}
        </div>
      ) : null}
      {hint ? <T role="caption" color="textMuted">{hint}</T> : null}
    </div>
  );
}

export function Definitions({ items }: { items: Array<{ term: string; definition: string; formula?: string }>; sources?: string }) {
  const { c } = useTheme();
  const [open, setOpen] = useState(false);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', borderTop: `${hairline}px solid ${c.borderDefault}`, paddingTop: `${sp[4]}px`, gap: `${sp[4]}px` }}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(o => !o)}
        style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: tap, border: 0, background: 'transparent', cursor: 'pointer', padding: 0, textAlign: 'left', width: '100%' }}>
        <div>
          <T role="sectionLabel" color="textMuted">Definitions</T>
          <T role="sectionLabel" color="textMuted">{`${items.length} terms defined`}</T>
        </div>
        <Icon name={open ? 'chevron-up' : 'chevron-down'} size={16} />
      </button>
      {open ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: `${sp[4]}px` }}>
          {items.map(i => (
            <div key={i.term}>
              <T role="label" color="textHeading">{i.term}</T>
              <T role="caption">{i.definition}</T>
              {i.formula ? <T role="caption" color="textMuted">{i.formula}</T> : null}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
