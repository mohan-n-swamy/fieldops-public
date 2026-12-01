import { describe, it, expect } from 'vitest';
import * as S from '../src/shared/state-codes';

describe('state codes (E1, E1a)', () => {
  const places = Object.entries(S.PLACES);

  it('has 66 places: 47 from ENTITY-MODEL, 13 R9 places (60 to 72), session (73, pass 5), 0009 (74 to 77) and 0010 (78)', () => {
    expect(places.length).toBe(66);
    expect(S.PLACES[73].states).toBe(S.SESSION_STATE);
    for (let xx = 60; xx <= 72; xx++) expect(S.PLACES[xx as keyof typeof S.PLACES], `place ${xx}`).toBeDefined();
  });

  it('every code is an xxyy integer whose xx is its own place, and no code or alias repeats', () => {
    const seen = new Set<number>();
    for (const [xx, p] of places) {
      const aliases = new Set<string>();
      for (const [alias, code] of Object.entries(p.states)) {
        expect(Number.isInteger(code), `${p.name}.${alias}`).toBe(true);
        expect(code >= 1000 && code <= 9999, `${p.name}.${alias}`).toBe(true);
        expect(S.placeOf(code), `${p.name}.${alias}`).toBe(Number(xx));
        expect(seen.has(code), `duplicate code ${code}`).toBe(false);
        seen.add(code);
        expect(aliases.has(alias), `duplicate alias ${p.name}.${alias}`).toBe(false);
        aliases.add(alias);
      }
    }
    expect(seen.size).toBe(299);
  });

  it('keeps the codes other components rely on', () => {
    expect(S.STAFF_STATE.active).toBe(1104);
    expect(S.ATTENDANCE_EVENT_STATE.accepted).toBe(2004);
    expect(S.ATTENDANCE_EVENT_STATE.pending_approval).toBe(2003);
    expect(S.EXCEPTION_ITEM_STATE.raised).toBe(4201);
    expect(S.LIVE_PRESENCE_STATE.on_break).toBe(7104);
    expect(S.LIVE_PRESENCE_STATE.no_shift_today).toBe(7106);
    expect(S.LIVE_PRESENCE_STATE.off_duty).toBe(7107);
    expect(S.SETTING_STATE.in_force).toBe(6302);
  });

  it('enum domains are not state codes', () => {
    expect(S.DIRECTION.break_start).toBe(3);
    expect(S.DAY_MARK.HOL).toBe(4);
    expect(S.DAY_MARK.FD).toBe(14);
    expect(S.CORRECTION_REASON.other).toBe(7);
    expect(S.EXCEPTION_KIND.post_short).toBe(7);
    expect(S.CREDENTIAL_KIND.web_sign_in).toBe(2);
    expect(S.DEVICE_PLATFORM.ios).toBe(2);
    expect(S.KYC_SOURCE.epfo).toBe(4);
    expect(S.KYC_RESULT.unavailable).toBe(5);
  });
});
