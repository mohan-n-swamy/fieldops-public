import { describe, expect, it } from 'vitest';
import { ageText, distanceM, lostRefs, localDate, localToInstant, personName, shiftRunning, shiftTone, telHref } from './lib';

const day = { days: [1, 2, 3, 4, 5, 6, 7], start_time: '09:00', end_time: '17:00', crosses_midnight: false };
const night = { days: [1], start_time: '22:00', end_time: '06:00', crosses_midnight: true };
describe('w3 lib', () => {
  it('shiftRunning: same-day shift', () => {
    expect(shiftRunning(day, new Date('2026-11-12T05:00:00Z'), 'Asia/Kolkata')).toBe(true);   // 10:30 IST
    expect(shiftRunning(day, new Date('2026-11-12T12:00:00Z'), 'Asia/Kolkata')).toBe(false);  // 17:30 IST
  });
  it('shiftRunning: night shift runs after midnight on the day after a listed day', () => {
    expect(shiftRunning(night, new Date('2026-11-09T17:30:00Z'), 'Asia/Kolkata')).toBe(true);  // Mon 23:00 IST
    expect(shiftRunning(night, new Date('2026-11-09T23:00:00Z'), 'Asia/Kolkata')).toBe(true);  // Tue 04:30 IST
    expect(shiftRunning(night, new Date('2026-11-10T23:00:00Z'), 'Asia/Kolkata')).toBe(false); // Wed 04:30 IST
  });
  it('localToInstant converts a branch-local time to UTC and refuses bad text', () => {
    expect(localToInstant('2026-11-12', '09:00', 'Asia/Kolkata')).toBe('2026-11-12T03:30:00.000Z');
    expect(localToInstant('2026-11-12', '25:00', 'Asia/Kolkata')).toBeNull();
  });
  it('localDate uses the zone', () => expect(localDate(new Date('2026-11-11T21:00:00Z'), 'Asia/Kolkata')).toBe('2026-11-12'));
  it('distanceM is about 111 m per 0.001 degree of latitude', () => expect(distanceM(12_972_500, 77_595_300, 12_973_500, 77_595_300)).toBe(111));
  it('telHref keeps digits and the plus, and is null without a phone', () => { expect(telHref('+91 98452-20001')).toBe('tel:+919845220001'); expect(telHref(null)).toBeNull(); });
  it('personName reads the board people map, else a short id', () => {
    const board = { as_of: '', shifts: [], people: { a1b2c3d4: { staff_ref: 'a1b2c3d4', display_name: 'Asha', employee_code: 'E1', phone: null } } };
    expect(personName(board, 'a1b2c3d4')).toBe('Asha'); expect(personName(board, 'ffeeddcc')).toBe('Staff ffeedd'); expect(personName(board, null)).toBe('No staff');
  });
  it('shiftTone: only a running shift with demand can be full or short', () => {
    const cov = (o: object) => ({ status: 'ok', required: 3, onduty: 3, expected: 3, pending_approval: 0, short: 0, by_role: [], on_break: 0, not_applicable_roles: [], ...o });
    const sh = (phase: string, c: object) => ({ phase, coverage: cov(c) }) as never;
    expect(shiftTone(sh('running', { short: 2 }))).toBe('short'); expect(shiftTone(sh('running', {}))).toBe('full');
    expect(shiftTone(sh('upcoming', { short: 2 }))).toBe('nodata'); expect(shiftTone(sh('running', { status: 'no_demand' }))).toBe('nodata');
  });
  it('ageText: now, minutes, hours', () => { expect(ageText(20)).toBe('now'); expect(ageText(12 * 60)).toBe('12 min'); expect(ageText(65 * 60)).toBe('1 h 05 min'); expect(ageText(null)).toBe(''); });
  it('lostRefs: one entry per person over every shift, only where location_lost', () => {
    const st = (staff_ref: string, location_lost?: boolean) => ({ staff_ref, assignment_ref: 'a', status: 'on_duty' as const, location_lost });
    expect([...lostRefs([{ staff: [st('p1', true), st('p2', false)] }, { staff: [st('p1', true), st('p3')] }] as never)]).toEqual(['p1']);
  });
});
