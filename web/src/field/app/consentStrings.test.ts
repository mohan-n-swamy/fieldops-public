import { describe, expect, it } from 'vitest';
import { NOTICE_LANGS } from '@backend/modules/identity/notice-text';
import { CONSENT_WORDS } from './consentStrings';
import { LANGS, SCRIPT_FONT, isLang, startLang } from './lang';

const BLOCK: Record<string, RegExp> = { hi: /[ऀ-ॿ]/, or: /[଀-୿]/, kn: /[ಀ-೿]/, bn: /[ঀ-৿]/, te: /[ఀ-౿]/ };
describe('six-language consent screens (D-LANG)', () => {
  it('offers exactly the languages the server publishes', () => expect(LANGS.map(l => l.code)).toEqual([...NOTICE_LANGS]));
  it('has every word in every language, and the script of that language in each', () => {
    const keys = Object.keys(CONSENT_WORDS.en).filter(k => k !== 'tally');
    for (const l of LANGS) {
      const w = CONSENT_WORDS[l.code];
      for (const k of keys) {
        const v = (w as unknown as Record<string, string>)[k] as string;
        expect(typeof v === 'string' && v.length > 0, `${l.code}.${k}`).toBe(true);
        if (l.code !== 'en') expect(BLOCK[l.code]!.test(v), `${l.code}.${k} has no ${l.code} letters`).toBe(true);
      }
      expect(w.tally(2, 4, 1)).toMatch(/2/);
    }
  });
  it('gives each non-English language a bundled font family (Montserrat has none of these glyphs)', () => {
    for (const l of LANGS) expect(l.script === null ? l.code === 'en' : SCRIPT_FONT[l.script].regular.length > 0).toBe(true);
  });
  it('starts in the saved language, else English', () => { expect(startLang('te')).toBe('te'); expect(startLang('ta')).toBe('en'); expect(startLang(null)).toBe('en'); expect(isLang('or')).toBe(true); });
});
