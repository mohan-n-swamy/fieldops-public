// ADM-01 rules (A1) that are words or locks, kept pure so vitest checks them: which consent button may be tapped, and what the face step says.
// The server decides what a photo is worth (E12, E128); the phone only says what happened.
import { CONSENT_DECISION } from '@backend/shared/state-codes';

/** A button for the choice already on record is off (a second tap wrote a second row), and both are off while a save is on its way. */
export function consentButtons(current: number | null, saving: boolean): { agree: boolean; decline: boolean } {
  return { agree: !saving && current !== CONSENT_DECISION.granted, decline: !saving && current !== CONSENT_DECISION.declined };
}

/** What E12 answered. 202 awaiting_reviewer: stored, no template until a reviewer accepts it (E128). retake: the photo was no use. Anything else is not trusted. */
export type FaceAnswer = 'awaiting_reviewer' | 'enrolled' | 'retake' | 'unknown';
export function faceAnswer(json: unknown): FaceAnswer {
  const s = (json as { status?: unknown } | null)?.status;
  return s === 'awaiting_reviewer' || s === 'enrolled' || s === 'retake' ? s : 'unknown';
}

/** The face card's two lines. `taken`: this phone just stored a photo; `onRecord`: the case already holds one (reopened). No line says a check ran. */
export function faceCopy(f: { taken: FaceAnswer | null; onRecord: boolean; declined: boolean }): { label: string; text: string } {
  if (f.taken === 'enrolled') return { label: 'Selfie taken', text: 'The face reference is saved.' };
  if (f.taken === 'awaiting_reviewer') return { label: 'Selfie taken', text: "The photo is saved. A reviewer accepts it as the worker's face reference." };
  if (f.onRecord) return { label: 'Selfie taken', text: "A photo is on the record. A reviewer accepts it as the worker's face reference." };
  if (f.declined) return { label: 'Face consent declined', text: 'No photo is taken. Check-ins of this worker wait for a supervisor.' };
  return { label: 'Selfie not taken', text: "Take one clear photo of the worker's face. It is saved with the record. A reviewer accepts it as the face reference; no face check runs on it here." };
}
