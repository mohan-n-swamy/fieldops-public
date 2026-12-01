import { icons } from 'lucide-react';
import type { CSSProperties, SVGProps } from 'react';

// Lucide glyph, 1.5px stroke, currentColor (DS Icon contract). Names are Lucide kebab-case ("layout-dashboard").
// shortcut: imports the whole icon map (~one chunk), fine for an internal tool; switch to per-icon imports if bundle size matters.
const pascal = (n: string) => n.split(/[-_\s]+/).map(p => p.charAt(0).toUpperCase() + p.slice(1)).join('');
const ALIAS: Record<string, string> = { expand_more: 'ChevronDown', light_mode: 'Sun', dark_mode: 'Moon', close: 'X', error: 'CircleAlert', warning: 'TriangleAlert', check_circle: 'CircleCheck' };

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'name' | 'ref' | 'stroke'> { name: string; size?: number; stroke?: number }
export function Icon({ name, size = 20, stroke = 1.5, style, ...rest }: IconProps) {
  const C = (icons as Record<string, React.ComponentType<SVGProps<SVGSVGElement>> | undefined>)[ALIAS[name] ?? pascal(name)];
  const box: CSSProperties = { width: size, height: size, display: 'inline-block', flex: '0 0 auto', ...style };
  if (!C) return <span aria-hidden="true" style={box} />;
  return <C aria-hidden="true" focusable="false" strokeWidth={stroke} style={box} {...rest} />;
}
