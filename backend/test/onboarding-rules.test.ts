import { describe, expect, it } from 'vitest';
import {
  DOCUMENT_STATE as D, FACE_TEMPLATE_STATE as F, KYC_CHECK_STATE as K, KYC_SOURCE, ONBOARDING_CASE_STATE as C,
} from '../src/shared/state-codes';
import { approvalBlockers, canMove, checkIdentifiers, deployGate, maskTail, progressPct, type GateInput } from '../src/modules/onboarding/rules';
import { MOVES } from '../src/modules/onboarding/types';

// D-KYC and D-FACE: the gate is approved, a role, consent, PAN and bank recorded and checked by a person, the name-check decided, and an enrolled face. Nothing else.
const base = (): GateInput => ({
  case_state: C.approved, consent_identity: true, role: { role_type: 1, face_required: false },   // face_required is ignored: every field role needs a face
  documents: [{ kind: 1, state: D.accepted }, { kind: 3, state: D.accepted }, { kind: 4, state: D.accepted }],
  kyc: [{ source: KYC_SOURCE.pan, state: K.passed }, { source: KYC_SOURCE.bank_penny_drop, state: K.passed }],
  identifier: { recorded: true, name_check: 1 }, face_template_state: F.active,
});

describe('moves', () => {
  it('the case path to deploy is legal and has no shortcut', () => {
    expect(canMove('case', C.collecting, C.submitted)).toBe(true);
    expect(canMove('case', C.submitted, C.approved)).toBe(true);
    expect(canMove('case', C.approved, C.gate_met)).toBe(true);
    expect(canMove('case', C.collecting, C.gate_met)).toBe(false);
    expect(canMove('case', C.submitted, C.gate_met)).toBe(false);
  });
  it('end states have no moves out', () => {
    expect(MOVES.case[C.rejected]).toEqual([]);
    expect(MOVES.case[C.closed]).toEqual([]);
    expect(MOVES.document[D.purged]).toEqual([]);
    expect(MOVES.face[F.purged]).toEqual([]);
  });
  it('a mismatch never goes straight to passed', () => {
    expect(canMove('kyc', K.mismatch_review, K.passed)).toBe(false);
    expect(canMove('kyc', K.mismatch_review, K.overridden_pass)).toBe(true);
    expect(canMove('kyc', K.mismatch_review, K.failed)).toBe(true);
  });
  it('every state of each place has a row in the move table', () => {
    for (const [kind, set] of [['case', C], ['document', D], ['kyc', K], ['face', F]] as const)
      expect(Object.keys(MOVES[kind]).map(Number).sort()).toEqual(Object.values(set).slice().sort());
  });
});

describe('deployGate', () => {
  it('met when everything is present', () => expect(deployGate(base())).toEqual({ met: true, missing: [] }));
  it('case not approved', () => expect(deployGate({ ...base(), case_state: C.submitted }).missing).toEqual(['case_approved']));
  it('no role', () => expect(deployGate({ ...base(), role: null }).missing).toEqual(['role']));
  it('no consent', () => expect(deployGate({ ...base(), consent_identity: false }).missing).toEqual(['consent_identity']));
  it('the papers are not part of the deploy gate (approval holds them); the typed numbers, the two checks and the name-check are', () => {
    expect(deployGate({ ...base(), documents: [] }).met).toBe(true);
    expect(deployGate({ ...base(), identifier: null }).missing).toEqual(['identifier:pan', 'identifier:bank', 'name_check']);
    expect(deployGate({ ...base(), kyc: [{ source: KYC_SOURCE.bank_penny_drop, state: K.passed }] }).missing).toEqual(['kyc:pan']);   // PAN missing: not deployable
    expect(deployGate({ ...base(), kyc: [{ source: KYC_SOURCE.pan, state: K.passed }] }).missing).toEqual(['kyc:bank_penny_drop']);   // bank missing: not deployable
    expect(deployGate({ ...base(), kyc: [{ source: KYC_SOURCE.pan, state: K.requested }, { source: KYC_SOURCE.bank_penny_drop, state: K.requested }] }).missing).toEqual(['kyc:pan', 'kyc:bank_penny_drop']);
    expect(deployGate({ ...base(), identifier: { recorded: true, name_check: null } }).missing).toEqual(['name_check']);
    expect(deployGate({ ...base(), identifier: { recorded: true, name_check: 2 } }).met).toBe(true);   // an override with a reason decides it too
  });
  it('a check the reviewer failed, or one that is still open, blocks; an old Aadhaar or EPFO row waits for nobody', () => {
    expect(deployGate({ ...base(), kyc: [{ source: KYC_SOURCE.pan, state: K.failed }, { source: KYC_SOURCE.bank_penny_drop, state: K.passed }] }).missing).toEqual(['kyc:pan']);
    expect(deployGate({ ...base(), kyc: [...base().kyc, { source: KYC_SOURCE.aadhaar_digilocker, state: K.requested }, { source: KYC_SOURCE.epfo, state: K.mismatch_review }] }).met).toBe(true);
  });
  it('D-FACE: the face is needed for every field role, whatever face_required says', () => {
    expect(deployGate({ ...base(), face_template_state: F.enrolling }).missing).toEqual(['face_template']);
    expect(deployGate({ ...base(), face_template_state: null, role: { role_type: 2, face_required: false } }).missing).toEqual(['face_template']);
  });
});

describe('approvalBlockers and progressPct', () => {
  it('approval needs the papers accepted and the numbers typed; open checks, name-check and face may wait, so approval can land in approved_not_deployable', () => {
    expect(approvalBlockers({ ...base(), kyc: [], identifier: { recorded: true, name_check: null }, face_template_state: null, case_state: C.submitted })).toEqual([]);
    expect(approvalBlockers({ ...base(), documents: [{ kind: 1, state: D.accepted }], identifier: null })).toEqual(['document:bank_proof', 'document:pan', 'identifier:pan', 'identifier:bank']);
  });
  it('progress is 100 when the gate is met', () => expect(progressPct(base())).toBe(100));
  it('progress is the whole percent of items done', () =>
    // 11 items: case, role, consent, 2 typed, 2 checks, name-check, 3 papers (no face item while there is no role); case and role not done: floor(900 / 11) = 81
    expect(progressPct({ ...base(), case_state: C.collecting, role: null })).toBe(81));
});

describe('checkIdentifiers (the boundary: PAN 5 letters 4 digits 1 letter, IFSC 4 letters 0 and 6 characters)', () => {
  const ok = { pan_number: ' abcde1234f ', pan_name: 'Asha Rao', bank_account_number: '5010 1234 5678', ifsc: 'hdfc0001234', bank_holder_name: 'Asha Rao' };
  it('normalises case and spaces and accepts a good set', () =>
    expect(checkIdentifiers(ok)).toEqual({ ok: true, value: { pan_number: 'ABCDE1234F', pan_name: 'Asha Rao', bank_account_number: '501012345678', ifsc: 'HDFC0001234', bank_holder_name: 'Asha Rao' } }));
  it('refuses each bad field with its own code', () => {
    expect(checkIdentifiers({ ...ok, pan_number: 'ABCD1234FF' })).toEqual({ ok: false, code: 'bad_pan', field: 'pan_number' });
    expect(checkIdentifiers({ ...ok, pan_number: 'ABCDE12345' })).toMatchObject({ code: 'bad_pan' });
    expect(checkIdentifiers({ ...ok, ifsc: 'HDFC1001234' })).toEqual({ ok: false, code: 'bad_ifsc', field: 'ifsc' });   // the fifth character must be 0
    expect(checkIdentifiers({ ...ok, ifsc: 'HDF0001234' })).toMatchObject({ code: 'bad_ifsc' });
    expect(checkIdentifiers({ ...ok, bank_account_number: '1234' })).toEqual({ ok: false, code: 'bad_bank_account', field: 'bank_account_number' });
    expect(checkIdentifiers({ ...ok, bank_account_number: '12345678901234567890' })).toMatchObject({ code: 'bad_bank_account' });
    expect(checkIdentifiers({ ...ok, pan_name: ' ' })).toEqual({ ok: false, code: 'name_required', field: 'pan_name' });
    expect(checkIdentifiers({ ...ok, bank_holder_name: 7 })).toMatchObject({ code: 'name_required' });
  });
  it('the mask shows the last four characters only', () => expect(maskTail('ABCDE1234F')).toBe('******234F'));
});
