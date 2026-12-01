// Which resolve actions fit which exception kind (lld 8.2, E18). The server enforces it. The phone imports this file and only hides buttons.
// Runtime code, so it is not in the types-only wire.ts, and there is no contracts folder (rule 11 item 7). The wire types are in wire.ts.
// Codes are imported from C01's state-codes.ts (rule 5, rule 9 item 7). None is declared here.
import { EXCEPTION_ITEM_STATE as EXC, EXCEPTION_KIND as K } from '../../../shared/state-codes';
import type { ExceptionAction, QueueAction } from '../../../shared/wire';

export type { ExceptionAction, QueueAction };

// Kinds 6 geo_exit and 7 post_short (C01 registry) get dismiss and escalate only until lld names their actions (open point 5).
export const ACTION_KINDS: Record<QueueAction, readonly number[] | 'any'> = {
  approve_event: [K.failed_check],
  decline_event: [K.failed_check],
  apply_correction: [K.failed_check, K.missed_punch, K.late_sync_after_close, K.late_login],
  reassign: 'any',
  record_cause: 'any',
  mark_coming: [K.late_login],
  mark_absent: [K.late_login],
  mark_excused: [K.late_login],
  dismiss: 'any',
  escalate: 'any',
};

export const OPEN_EXCEPTION_STATES = [EXC.raised, EXC.open, EXC.escalated] as const;

const KINDS: readonly number[] = Object.values(K);

export function actionAllowed(action: QueueAction, kind: number): boolean {
  if (!KINDS.includes(kind)) return false; // a kind outside the C01 registry gets no action
  const k = ACTION_KINDS[action];
  return k === 'any' || k.includes(kind);
}

/** Every action the queue takes for a kind, the two that keep the item open included (0009). */
export function queueActionsFor(kind: number): QueueAction[] {
  return (Object.keys(ACTION_KINDS) as QueueAction[]).filter(a => actionAllowed(a, kind));
}
/** The eight actions that settle an item. A client that labels every ExceptionAction keeps compiling; queueActionsFor adds reassign and record_cause. */
export function actionsFor(kind: number): ExceptionAction[] {
  return queueActionsFor(kind).filter((a): a is ExceptionAction => a !== 'reassign' && a !== 'record_cause');
}
