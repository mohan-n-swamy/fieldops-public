import { describe, expect, it } from 'vitest';
import { EMPTY_IDENTIFIERS, identifierProblems, identifiersComplete, normalise } from './identifiers';

const good = { pan_number: 'abcde 1234f', pan_name: ' Asha Rao ', bank_account_number: '1234 5678 9012', ifsc: 'sbin0001234', bank_holder_name: 'Asha Rao' };
describe('identifier form', () => {
  it('normalises like the server and accepts a good set', () => {
    expect(normalise(good)).toEqual({ pan_number: 'ABCDE1234F', pan_name: 'Asha Rao', bank_account_number: '123456789012', ifsc: 'SBIN0001234', bank_holder_name: 'Asha Rao' });
    expect(identifiersComplete(good)).toBe(true);
  });
  it('names every wrong field', () => {
    expect(Object.keys(identifierProblems(EMPTY_IDENTIFIERS))).toEqual(['pan_number', 'pan_name', 'bank_account_number', 'ifsc', 'bank_holder_name']);
    expect(Object.keys(identifierProblems({ ...good, pan_number: 'ABCDE12345' }))).toEqual(['pan_number']);
    expect(Object.keys(identifierProblems({ ...good, ifsc: 'SBIN1001234' }))).toEqual(['ifsc']);
    expect(Object.keys(identifierProblems({ ...good, bank_account_number: '12345678' }))).toEqual(['bank_account_number']);      // 8 digits
    expect(Object.keys(identifierProblems({ ...good, bank_account_number: '1234567890123456789' }))).toEqual(['bank_account_number']); // 19 digits
    expect(Object.keys(identifierProblems({ ...good, bank_account_number: '12345678A' }))).toEqual(['bank_account_number']);
  });
});
