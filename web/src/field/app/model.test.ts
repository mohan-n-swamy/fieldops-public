import { describe, expect, it } from 'vitest';
import { DIRECTION } from '@backend/shared/state-codes';
import { CANNOT_PUNCH, FIELD_TABS, SUPERVISOR_TABS, canPunch, opensCapture, pinProblems, rootRoute, tabsFor } from './model';

describe('rootRoute', () => {
  const f = { signed_in: true, role: 'field_worker' as const, consent_due: false };
  it('walks activation, consent, then tabs by role', () => {
    expect(rootRoute({ ...f, signed_in: false, role: null })).toBe('activate');
    expect(rootRoute({ ...f, consent_due: true })).toBe('consent');
    expect(rootRoute(f)).toBe('field_tabs');   // a decided decline is not due: declining never blocks work (FA-04)
    for (const role of ['supervisor', 'ops_head', 'owner'] as const) expect(rootRoute({ ...f, role })).toBe('supervisor_tabs');
  });
  it('gives each role its four tabs from the design', () => {
    expect(tabsFor('field_worker')).toBe(FIELD_TABS);
    expect(tabsFor('supervisor').map(t => t.id)).toEqual(['coverage', 'exceptions', 'approvals', 'team']);
    expect([...FIELD_TABS, ...SUPERVISOR_TABS].filter(t => t.design === null).map(t => t.id)).toEqual(['tasks', 'leave', 'approvals', 'team']);
  });
});

describe('canPunch', () => {
  it('only a field worker punches; every other role gets the plain line', () => {
    expect(canPunch('field_worker')).toBe(true);
    for (const role of ['supervisor', 'ops_head', 'owner'] as const) expect(canPunch(role)).toBe(false);
    expect(CANNOT_PUNCH).toMatch(/cannot check in/);
  });
});

describe('pinProblems (FA-05 rules)', () => {
  it('accepts a good PIN of the set length', () => { expect(pinProblems('135790', '135790', 6)).toEqual([]); });
  it('names each broken rule', () => {
    expect(pinProblems('654321', '654321', 6)).toEqual(['straight_run']);
    expect(pinProblems('777777', '777777', 6)).toEqual(['same_digit']);
    expect(pinProblems('12a456', '12a456', 6)).toEqual(['not_digits']);
    expect(pinProblems('1357', '1358', 6)).toEqual(['length', 'mismatch']);
  });
  it('length comes from the setting, not from code', () => { expect(pinProblems('1357', '1357', 4)).toEqual([]); });
});

describe('opensCapture', () => {
  it('check in and out open FA-02; breaks do not', () => {
    expect([DIRECTION.in, DIRECTION.out, DIRECTION.break_start, DIRECTION.break_end].map(opensCapture)).toEqual([true, true, false, false]);
  });
});
