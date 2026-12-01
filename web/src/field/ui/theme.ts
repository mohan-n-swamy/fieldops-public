// NorthstarOps design tokens, transcribed from the design system's tokens (colors.css, ladder.css, typography.css, radius.css,
// spacing.css) as the v2 mocks load them. Dark and light are the two colour sets; every other value is on the 16px x phi^(n/2) ladder.
// No colour, size or space is set anywhere else in the app: screens read this file only.
export type Scheme = 'light' | 'dark';

export interface Colors {
  surfacePage: string; surfaceCard: string; surfaceInset: string; surfaceAccentSoft: string; surfaceSuccessSoft: string; surfaceInfoSoft: string; surfaceDangerSoft: string;
  textHeading: string; textBody: string; textMuted: string; textFaint: string; textOnAccent: string; textAccent: string; textSuccess: string; textDanger: string; textLink: string;
  borderSubtle: string; borderDefault: string; borderStrong: string; borderAccent: string;
  accent: string; accentHover: string; accentActive: string; info: string; danger: string;
}
export const colors: Record<Scheme, Colors> = {
  light: {
    surfacePage: '#FBF9F3', surfaceCard: '#FBF9F3', surfaceInset: '#EFEFEF', surfaceAccentSoft: '#FFF4E6', surfaceSuccessSoft: '#E5F7F1', surfaceInfoSoft: '#E5EFFA', surfaceDangerSoft: '#FBE7E7',
    textHeading: '#333333', textBody: '#616262', textMuted: '#878888', textFaint: '#A1A2A2', textOnAccent: '#FFFFFF', textAccent: '#F7941D', textSuccess: '#17A578', textDanger: '#D32F2F', textLink: '#17A578',
    borderSubtle: '#EFEFEF', borderDefault: '#D5D6D6', borderStrong: '#A1A2A2', borderAccent: '#F7941D',
    accent: '#F7941D', accentHover: '#E5850F', accentActive: '#C9720B', info: '#2D7DD2', danger: '#D32F2F',
  },
  dark: {
    surfacePage: '#0C0B09', surfaceCard: '#141210', surfaceInset: '#141210', surfaceAccentSoft: '#3A2A11', surfaceSuccessSoft: '#12332A', surfaceInfoSoft: '#152738', surfaceDangerSoft: '#3A1D1D',
    textHeading: '#EAE6DC', textBody: '#B8B3A7', textMuted: '#B8B3A7', textFaint: '#7E7A70', textOnAccent: '#231703', textAccent: '#FFAC3B', textSuccess: '#4DC9A1', textDanger: '#F08A8A', textLink: '#4DC9A1',
    borderSubtle: '#221F1B', borderDefault: '#332F2A', borderStrong: '#7E7A70', borderAccent: '#FFAC3B',
    accent: '#FFA122', accentHover: '#FFB653', accentActive: '#F7941D', info: '#6BA6E0', danger: '#F08A8A',
  },
};

// type ladder (--ft-N) and space ladder (--sp-N)
export const ft = { 1: 7.7, 2: 9.9, 3: 12.6, 4: 16, 5: 20.4, 6: 25.9, 7: 33, 8: 41.9 } as const;
export const sp = { 1: 2.4, 2: 3.8, 3: 6.1, 4: 9.9, 5: 16, 6: 25.9, 7: 41.9, 8: 67.8 } as const;
export const lh = { tight: 1, body: 1.272, loose: 1.618, snug: 1.25, normal: 1.5 } as const;
export const radius = { 1: 2.4, 2: 3.8, pill: 999 } as const;
export const hairline = 1;      // --hairline
export const inkTick = 1.5;     // --ink-tick
export const control = { md: 40, lg: 48 } as const;   // --control-md, --control-lg
export const tap = 44;          // minimum tap target (METHOD section 3)
export const tabHeight = 56;
export const meterHeight = 4;   // --meter-height
export const screenMax = 390;   // mobile shell width (METHOD section 6)
export const tracking = { section: 0.14, caps: 0.08 } as const;   // em

// Montserrat 400 / 600 / 700, loaded in App.tsx from @expo-google-fonts/montserrat
export const font = { regular: 'Montserrat_400Regular', semibold: 'Montserrat_600SemiBold', bold: 'Montserrat_700Bold' } as const;

interface Role { fontFamily: string; fontSize: number; lineHeight: number; letterSpacing?: number; textTransform?: 'uppercase' }
const role = (family: string, size: number, line: number, track = 0, upper = false): Role =>
  ({ fontFamily: family, fontSize: size, lineHeight: Math.round(size * line * 10) / 10, ...(track ? { letterSpacing: Math.round(size * track * 100) / 100 } : {}), ...(upper ? { textTransform: 'uppercase' as const } : {}) });
// named roles: typography.css and ladder.css
export const type = {
  h4: role(font.semibold, ft[5], lh.snug),
  answer: role(font.regular, ft[5], lh.body),
  runin: role(font.semibold, ft[4], lh.body),
  body: role(font.regular, ft[4], lh.normal),
  bodySm: role(font.regular, 14.2, lh.normal),
  label: role(font.semibold, ft[3], lh.snug),
  caption: role(font.regular, ft[3], lh.normal),
  table: role(font.regular, ft[3], lh.body),
  sectionLabel: role(font.semibold, ft[2], lh.body, tracking.section, true),
  metric: role(font.bold, ft[8], lh.tight),
  unit: role(font.semibold, 14.2, 1),
  button: role(font.semibold, 14.2, 1),
  buttonLg: role(font.semibold, ft[4], 1),
  copyright: role(font.regular, ft[2], lh.body),
} as const;
export type Theme = { scheme: Scheme; c: Colors };
