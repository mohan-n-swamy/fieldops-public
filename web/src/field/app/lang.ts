// D-LANG (Mohan, 2026-11-12): the consent and notice screens in six languages from slice 1; the rest of the app stays English until slice 5.
// Pure data. No Expo import, so vitest loads it. The notice TEXTS come from the server (E126); the words around them are in consentStrings.ts.
import type { NoticeLang } from '@backend/shared/wire';

export const LANGS: ReadonlyArray<{ code: NoticeLang; name: string; native: string; script: Script | null }> = [
  { code: 'en', name: 'English', native: 'English', script: null },
  { code: 'hi', name: 'Hindi', native: 'हिन्दी', script: 'devanagari' },
  { code: 'or', name: 'Odia', native: 'ଓଡ଼ିଆ', script: 'oriya' },
  { code: 'kn', name: 'Kannada', native: 'ಕನ್ನಡ', script: 'kannada' },
  { code: 'bn', name: 'Bengali', native: 'বাংলা', script: 'bengali' },
  { code: 'te', name: 'Telugu', native: 'తెలుగు', script: 'telugu' },
];
export type Script = 'devanagari' | 'oriya' | 'kannada' | 'bengali' | 'telugu';

export const isLang = (v: unknown): v is NoticeLang => LANGS.some(l => l.code === v);
/** The language to open the consent screen in: the worker's saved preference, else English. */
export const startLang = (preferred: string | null | undefined): NoticeLang => (isLang(preferred) ? preferred : 'en');
export const scriptOf = (code: string): Script | null => LANGS.find(l => l.code === code)?.script ?? null;

/** Montserrat has no Indic glyphs (checked 2026-11-12 with fc-query: no range between U+0900 and U+0C7F), so each script has a bundled Noto Sans family.
 *  The names are the ones @expo-google-fonts registers. */
export const SCRIPT_FONT: Record<Script, { regular: string; semibold: string }> = {
  devanagari: { regular: 'NotoSansDevanagari_400Regular', semibold: 'NotoSansDevanagari_600SemiBold' },
  oriya: { regular: 'NotoSansOriya_400Regular', semibold: 'NotoSansOriya_600SemiBold' },
  kannada: { regular: 'NotoSansKannada_400Regular', semibold: 'NotoSansKannada_600SemiBold' },
  bengali: { regular: 'NotoSansBengali_400Regular', semibold: 'NotoSansBengali_600SemiBold' },
  telugu: { regular: 'NotoSansTelugu_400Regular', semibold: 'NotoSansTelugu_600SemiBold' },
};
