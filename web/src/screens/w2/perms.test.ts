import { describe, expect, it } from 'vitest';
import { permCell } from './perms';
describe('permCell', () => {
  it('maps held keys to a word', () => {
    expect(permCell('owner', ['E36', 'E37'], ['E36', 'E37'])).toBe('All');
    expect(permCell('supervisor', ['E28'], ['E28'])).toBe('Own scope');
    expect(permCell('field_worker', ['E05'], ['E05', 'E06'])).toBe('Some');
    expect(permCell('ops_head', ['E02'], ['E36'])).toBe('No');
    expect(permCell('field_worker', undefined, ['E36'])).toBe('No');
    expect(permCell('technician', ['E05', 'E06', 'E08', 'E09'], ['E05', 'E06', 'E08', 'E09'])).toBe('Self');
  });
});

import { permLabel } from './perms';
describe('permLabel', () => {
  it('names every route key E01 to E37 and leaves an unknown key as it is', () => {
    for (let i = 1; i <= 37; i++) { const k = 'E' + String(i).padStart(2, '0'); expect(permLabel(k)).not.toBe(k); expect(permLabel(k)).toContain(k); }
    expect(permLabel('zz.custom')).toBe('zz.custom');
  });
});
