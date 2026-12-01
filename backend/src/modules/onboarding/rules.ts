import {
  DOCUMENT_STATE as D, FACE_TEMPLATE_STATE as F, KYC_CHECK_STATE as K, KYC_SOURCE, NAME_CHECK, ONBOARDING_CASE_STATE as C,
} from '../../shared/state-codes';
import { KIND_NAME, MOVES, REQUIRED_DOC_KINDS, SOURCE_NAME, type Kind } from './types';

export const canMove = (kind: Kind, from: number, to: number): boolean => MOVES[kind][from]?.includes(to) ?? false;

// ---- D-KYC (2026-11-12): PAN and bank account, typed by the enroller, checked by a person. No vendor, no Aadhaar, no EPFO. ----
export const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
export const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;
export const BANK_RE = /^[0-9]{9,18}$/;   // shortcut: Indian bank account numbers run 9 to 18 digits; narrow it per bank only if a real one is refused
export interface IdentifierIn { pan_number: string; pan_name: string; bank_account_number: string; ifsc: string; bank_holder_name: string }
/** Normalise (trim, upper-case the codes, drop spaces inside the numbers) and check each field. Returns the clean value or the first bad field. */
export function checkIdentifiers(i: Partial<Record<keyof IdentifierIn, unknown>>): { ok: true; value: IdentifierIn } | { ok: false; code: string; field: string } {
  const t = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const pan = t(i.pan_number).replace(/\s+/g, '').toUpperCase(), ifsc = t(i.ifsc).replace(/\s+/g, '').toUpperCase(), bank = t(i.bank_account_number).replace(/[\s-]+/g, '');
  const pan_name = t(i.pan_name), holder = t(i.bank_holder_name);
  if (!PAN_RE.test(pan)) return { ok: false, code: 'bad_pan', field: 'pan_number' };
  if (!IFSC_RE.test(ifsc)) return { ok: false, code: 'bad_ifsc', field: 'ifsc' };
  if (!BANK_RE.test(bank)) return { ok: false, code: 'bad_bank_account', field: 'bank_account_number' };
  if (pan_name.length === 0 || pan_name.length > 200) return { ok: false, code: 'name_required', field: 'pan_name' };
  if (holder.length === 0 || holder.length > 200) return { ok: false, code: 'name_required', field: 'bank_holder_name' };
  return { ok: true, value: { pan_number: pan, pan_name, bank_account_number: bank, ifsc, bank_holder_name: holder } };
}
/** The mask the reviewer list shows: all but the last four characters hidden. Never the full number. */
export const maskTail = (v: string): string => '*'.repeat(Math.max(0, v.length - 4)) + v.slice(-4);

export interface GateInput {
  case_state: number;
  consent_identity: boolean;
  role: { role_type: number; face_required: boolean } | null;   // the approved role, or null
  documents: Array<{ kind: number; state: number }>;
  kyc: Array<{ source: number; state: number }>;
  identifier: { recorded: boolean; name_check: number | null } | null;   // the live kyc_identifier row, or null
  face_template_state: number | null;                           // newest live template, or null
}
export interface GateResult { met: boolean; missing: string[] }

export const requiredDocKinds = (): number[] => [...REQUIRED_DOC_KINDS];

/** The papers (approval needs them accepted) and the typed numbers (recorded). Approval, not the deploy gate, waits on these. */
function recordItems(i: GateInput): Array<{ item: string; done: boolean }> {
  return [
    ...requiredDocKinds().map((k) => ({ item: `document:${KIND_NAME[k]}`, done: i.documents.some((d) => d.kind === k && d.state === D.accepted) })),
    { item: 'identifier:pan', done: !!i.identifier?.recorded },
    { item: 'identifier:bank', done: !!i.identifier?.recorded },
  ];
}
/** The deploy gate (D-KYC, D-FACE): approved, role, consent, PAN checked, bank checked, name-check decided, enrolled face. Nothing else. */
export function checklist(i: GateInput): Array<{ item: string; done: boolean }> {
  const checked = (s: number) => i.kyc.some((c) => c.source === s && (c.state === K.passed || c.state === K.overridden_pass));
  const items = [
    { item: 'case_approved', done: i.case_state === C.approved || i.case_state === C.gate_met },
    { item: 'role', done: i.role !== null },
    { item: 'consent_identity', done: i.consent_identity },
    { item: 'identifier:pan', done: !!i.identifier?.recorded },
    { item: 'identifier:bank', done: !!i.identifier?.recorded },
    { item: `kyc:${SOURCE_NAME[KYC_SOURCE.pan]}`, done: checked(KYC_SOURCE.pan) },
    { item: `kyc:${SOURCE_NAME[KYC_SOURCE.bank_penny_drop]}`, done: checked(KYC_SOURCE.bank_penny_drop) },
    { item: 'name_check', done: i.identifier?.name_check === NAME_CHECK.match || i.identifier?.name_check === NAME_CHECK.override },
  ];
  if (i.role) items.push({ item: 'face_template', done: i.face_template_state === F.active });   // D-FACE: every field role
  return items;
}

export function deployGate(i: GateInput): GateResult {
  const missing = checklist(i).filter((x) => !x.done).map((x) => x.item);
  return { met: missing.length === 0, missing };
}

/** Approval needs the record complete: papers accepted, numbers typed, consent, a role. The two checks, the name-check and the face may still be open: that is what approved_not_deployable is for. */
export function approvalBlockers(i: GateInput): string[] {
  const g = deployGate({ ...i, case_state: C.approved }).missing.filter((m) => !m.startsWith('kyc:') && m !== 'name_check' && m !== 'face_template' && !m.startsWith('identifier:'));
  return [...recordItems(i).filter((x) => !x.done).map((x) => x.item), ...g];
}

/** staff.onboarding_progress (R9): whole percent of gate items done, 0 to 100. */
export function progressPct(i: GateInput): number {
  const l = [...checklist(i), ...recordItems(i).filter((x) => x.item.startsWith('document:'))];
  return Math.floor((100 * l.filter((x) => x.done).length) / l.length);
}
