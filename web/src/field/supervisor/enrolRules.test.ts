import { describe, expect, it } from 'vitest';
import { CONSENT_DECISION as D } from '@backend/shared/state-codes';
import { consentButtons, faceAnswer, faceCopy } from './enrolRules';

describe('consent buttons', () => {
  it('both on when nothing is recorded; the recorded choice is off; both off while saving', () => {
    expect(consentButtons(null, false)).toEqual({ agree: true, decline: true });
    expect(consentButtons(D.granted, false)).toEqual({ agree: false, decline: true });
    expect(consentButtons(D.declined, false)).toEqual({ agree: true, decline: false });
    expect(consentButtons(null, true)).toEqual({ agree: false, decline: false });
  });
});
describe('face step', () => {
  it('reads the E12 answer and trusts nothing else', () => {
    expect(faceAnswer({ status: 'awaiting_reviewer', face_template_id: 'x' })).toBe('awaiting_reviewer');
    expect(faceAnswer({ status: 'enrolled' })).toBe('enrolled');
    expect(faceAnswer({ status: 'retake', reason: 'blur' })).toBe('retake');
    for (const j of [{ status: 'unavailable' }, {}, null, undefined, 'x']) expect(faceAnswer(j)).toBe('unknown');
  });
  it('says the photo is stored and a reviewer accepts it, and never that a check ran', () => {
    const t = faceCopy({ taken: 'awaiting_reviewer', onRecord: true, declined: false });
    expect(t.text).toContain('A reviewer accepts it');
    for (const taken of [null, 'awaiting_reviewer', 'enrolled'] as const) for (const onRecord of [false, true]) for (const declined of [false, true])
      expect(faceCopy({ taken, onRecord, declined }).text).not.toMatch(/matched|passed|verified|not switched on/i);
  });
  it('before a photo it says so, and a decline is its own line', () => {
    expect(faceCopy({ taken: null, onRecord: false, declined: false }).label).toBe('Selfie not taken');
    expect(faceCopy({ taken: null, onRecord: false, declined: true }).label).toBe('Face consent declined');
    expect(faceCopy({ taken: null, onRecord: true, declined: false }).label).toBe('Selfie taken');
  });
});
