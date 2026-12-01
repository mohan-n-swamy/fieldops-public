// ADM-01 D-KYC: PAN and bank account typed on the phone, checked by a person on the review screen. The same format rules as the server
// (E118: backend ROUTES.md "Loop 3"), so a typo is caught before the call. The server still decides; this only saves a round trip.
import type { IdentifierBody } from '@backend/shared/wire';

export type IdentifierField = keyof IdentifierBody;
export interface IdentifierForm { pan_number: string; pan_name: string; bank_account_number: string; ifsc: string; bank_holder_name: string }
export const EMPTY_IDENTIFIERS: IdentifierForm = { pan_number: '', pan_name: '', bank_account_number: '', ifsc: '', bank_holder_name: '' };

/** Upper case, no spaces: what the server stores. Names keep their spaces and are trimmed. */
export const normalise = (f: IdentifierForm): IdentifierBody => ({
  pan_number: f.pan_number.replace(/\s+/g, '').toUpperCase(), ifsc: f.ifsc.replace(/\s+/g, '').toUpperCase(),
  bank_account_number: f.bank_account_number.replace(/\s+/g, ''), pan_name: f.pan_name.trim(), bank_holder_name: f.bank_holder_name.trim(),
});

const RULES: Array<[IdentifierField, (b: IdentifierBody) => boolean, string]> = [
  ['pan_number', b => /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(b.pan_number), 'PAN is 5 letters, 4 digits, 1 letter, for example ABCDE1234F.'],
  ['pan_name', b => b.pan_name.length > 0, 'Type the name as printed on the PAN card.'],
  ['bank_account_number', b => /^[0-9]{9,18}$/.test(b.bank_account_number), 'Bank account number is 9 to 18 digits.'],
  ['ifsc', b => /^[A-Z]{4}0[A-Z0-9]{6}$/.test(b.ifsc), 'IFSC is 4 letters, a zero, then 6 letters or digits, for example SBIN0001234.'],
  ['bank_holder_name', b => b.bank_holder_name.length > 0, 'Type the name as printed on the bank account.'],
];

/** One message per wrong field, in form order. An untouched (empty) field is reported too: the form is complete only with none. */
export function identifierProblems(f: IdentifierForm): Partial<Record<IdentifierField, string>> {
  const b = normalise(f);
  return Object.fromEntries(RULES.filter(([, ok]) => !ok(b)).map(([k, , msg]) => [k, msg]));
}
export const identifiersComplete = (f: IdentifierForm): boolean => Object.keys(identifierProblems(f)).length === 0;
