import { CONSENT_NOTICE_STATE, PLACES, SETTING_STATE, placeOf } from '@backend/shared/state-codes';
import type { BadgeTone } from './ds';

/** THE alias table: integer state code -> { place, alias }. Derived from backend state-codes.ts (PLACES), so no code is typed here.
 *  The code is the identity and never changes; the alias may be renamed. Never compare or send a word: compare the integer. */
const TABLE = new Map<number, { place: string; alias: string }>();
for (const p of Object.values(PLACES)) for (const [alias, code] of Object.entries(p.states)) TABLE.set(code as number, { place: p.name, alias });

/** Display overrides for an alias that reads badly. Keyed by code, so a rename here never touches the logic. */
/** The mocks say Proposed and Live where the aliases read scheduled and approved_live. */
export const LABEL_OVERRIDES: Record<number, string> = { [SETTING_STATE.scheduled]: 'Proposed', [CONSENT_NOTICE_STATE.approved_live]: 'Live' };

export const stateAlias = (code: number): { place: string; alias: string } | null => TABLE.get(code) ?? null;
/** "on_duty_offline" -> "On duty offline". Unknown code -> "State 9999" (never throws). */
export function stateLabel(code: number): string {
  const o = LABEL_OVERRIDES[code]; if (o) return o;
  const a = TABLE.get(code);
  if (!a) return 'State ' + code;
  const w = a.alias.replace(/_/g, ' ');
  return w.charAt(0).toUpperCase() + w.slice(1);
}
export { placeOf };

// Tone by alias word (one table for every place). Ink only; anything not listed is neutral.
const GOOD = new Set(['active', 'approved', 'accepted', 'resolved', 'closed', 'on_duty', 'granted', 'trusted', 'in_force', 'fulfilled', 'ready', 'sent', 'passed', 'overridden_pass', 'stored', 'current', 'published', 'delivered', 'auto_cleared', 'taken', 'confirmed', 'gate_met']);
const BAD = new Set(['declined', 'rejected', 'failed', 'blocked', 'suspended', 'locked', 'revoked', 'out_of_location', 'no_show', 'missed', 'flagged', 'disputed', 'mismatch_review', 'missing_out', 'parked', 'removed']);
const WAIT = new Set(['pending', 'pending_approval', 'requested', 'raised', 'open', 'escalated', 'submitted', 'proposed', 'sent_back', 'on_duty_offline', 'on_break', 'yet_to_login', 'reopened', 'closing', 'generating', 'queued', 'received', 'invited', 'draft', 'collecting']);
export function stateTone(code: number): BadgeTone {
  const a = TABLE.get(code)?.alias;
  if (!a) return 'neutral';
  return GOOD.has(a) ? 'success' : BAD.has(a) ? 'danger' : WAIT.has(a) ? 'completed' : 'neutral';
}
