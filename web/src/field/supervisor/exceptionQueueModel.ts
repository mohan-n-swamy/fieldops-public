// Supervisor exception queue, phone side. Pure: no Expo, no network, no clock read (A1).
// The server decides every rule. This file only shapes requests and lists. Kind codes come from C01 via the shared contract.
import { actionAllowed, actionsFor, queueActionsFor } from '@backend/modules/dayledger/queue/actions';
import type { ExceptionAction, ExceptionItem, QueueAction, ResolveBody } from '@backend/shared/wire';
import { CORRECTION_REASON, EXCEPTION_KIND } from '@backend/shared/state-codes';

export type QueueItem = ExceptionItem; // same E16 item the server returns
export interface ResolveRequest {
  method: 'POST'; path: string; headers: { 'Idempotency-Key': string };
  body: ResolveBody & { request_reason?: number }; // K15 pick; a hand-back adds the field to wire ResolveBody (C14)
}

// Label keys for the i18n layer (X05), one per C01 EXCEPTION_KIND entry. Words are not hardcoded here.
export const KIND_LABEL_KEY: Record<number, string> = Object.fromEntries(
  Object.entries(EXCEPTION_KIND).map(([alias, code]) => [code, `exception.${alias}`]),
);

export { actionsFor, queueActionsFor };

// Add a page to the list. Same id twice keeps the newest copy in its first position (a refresh must not duplicate).
export function mergePage(existing: QueueItem[], page: QueueItem[]): QueueItem[] {
  const out = existing.slice();
  const at = new Map(out.map((x, i) => [x.exception_id, i] as const));
  for (const it of page) {
    const i = at.get(it.exception_id);
    if (i === undefined) { at.set(it.exception_id, out.length); out.push(it); } else out[i] = it;
  }
  return out;
}

// Same (exception, action) keeps one Idempotency-Key until the call succeeds, so a retry after a dropped
// connection replays instead of acting twice. Call `forget` on success.
export function idempotencyKey(store: Map<string, string>, exception_id: string, action: QueueAction, newId: () => string): string {
  const k = `${exception_id}:${action}`;
  let v = store.get(k);
  if (!v) { v = newId(); store.set(k, v); }
  return v;
}
export const forget = (store: Map<string, string>, exception_id: string, action: QueueAction) => { store.delete(`${exception_id}:${action}`); };

// K15: a correction reason picked from the list (CORRECTION_REASON, apply_correction only). A pick other than `other` may leave the
// text blank: the server stores the pick's word. Any other action needs typed text.
const picked = (action: QueueAction, r: number | undefined): boolean =>
  action === 'apply_correction' && r !== undefined && r !== CORRECTION_REASON.other && (Object.values(CORRECTION_REASON) as number[]).includes(r);
export const canSubmit = (item: Pick<QueueItem, 'kind'>, action: QueueAction, reason_text: string, request_reason?: number): boolean =>
  actionAllowed(action, item.kind) && (reason_text.trim().length > 0 || picked(action, request_reason))
  && (request_reason === undefined || action === 'apply_correction');

export function buildResolveRequest(item: Pick<QueueItem, 'exception_id' | 'kind'>, action: QueueAction, reason_text: string,
  key: string, correction?: ResolveBody['correction'], request_reason?: number, extra?: Pick<ResolveBody, 'assigned_to' | 'cause_text' | 'action_text'>): ResolveRequest | null {
  if (!canSubmit(item, action, reason_text, request_reason)) return null;
  return {
    method: 'POST', path: `/v1/exceptions/${item.exception_id}/resolve`, headers: { 'Idempotency-Key': key },
    body: { action, reason_text: reason_text.trim(), ...(correction ? { correction } : {}), ...(request_reason !== undefined ? { request_reason } : {}), ...(extra ?? {}) },
  };
}

// Overdue only compares two instants the caller passes in. The due value itself is set by the server rule.
export function dueState(item: Pick<QueueItem, 'due_by'>, nowIso: string): 'no_due' | 'overdue' | 'on_time' {
  if (!item.due_by) return 'no_due';
  return Date.parse(nowIso) > Date.parse(item.due_by) ? 'overdue' : 'on_time';
}
