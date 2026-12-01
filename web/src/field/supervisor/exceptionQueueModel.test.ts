import { describe, it, expect } from 'vitest';
import { buildResolveRequest, canSubmit, dueState, forget, idempotencyKey, mergePage, actionsFor, KIND_LABEL_KEY, type QueueItem } from './exceptionQueueModel';

const it1 = (id: string, extra: Partial<QueueItem> = {}): QueueItem => ({ exception_id: id, kind: 1, severity: 2, staff_ref: 's', branch_ref: 'b', post_ref: 'p', schedule_ref: null, source_ref: 'e', raised_at: '2026-11-12T03:00:00Z', due_by: null, assigned_to: null, state: 4201, resolution: null, ...extra });

describe('exceptionQueueModel', () => {
  it('mergePage dedupes by id and keeps order', () => {
    const r = mergePage([it1('a'), it1('b')], [it1('b', { state: 4202 }), it1('c')]);
    expect(r.map(x => x.exception_id)).toEqual(['a', 'b', 'c']);
    expect(r[1]!.state).toBe(4202);
  });
  it('idempotency key is reused for a retry and replaced after success', () => {
    const store = new Map<string, string>(); let n = 0;
    const k1 = idempotencyKey(store, 'a', 'dismiss', () => `k${++n}`);
    expect(idempotencyKey(store, 'a', 'dismiss', () => `k${++n}`)).toBe(k1);
    expect(idempotencyKey(store, 'a', 'escalate', () => `k${++n}`)).not.toBe(k1);
    forget(store, 'a', 'dismiss');
    expect(idempotencyKey(store, 'a', 'dismiss', () => `k${++n}`)).not.toBe(k1);
  });
  it('canSubmit needs a valid action for the kind and a non-blank reason', () => {
    expect(canSubmit({ kind: 1 }, 'approve_event', 'seen at the post')).toBe(true);
    expect(canSubmit({ kind: 1 }, 'approve_event', '   ')).toBe(false);
    expect(canSubmit({ kind: 2 }, 'approve_event', 'x')).toBe(false);
  });
  it('buildResolveRequest sets path, key and trimmed reason; null when not allowed', () => {
    const r = buildResolveRequest({ exception_id: 'a', kind: 2 }, 'mark_absent', ' no show ', 'k1');
    expect(r).toEqual({ method: 'POST', path: '/v1/exceptions/a/resolve', headers: { 'Idempotency-Key': 'k1' }, body: { action: 'mark_absent', reason_text: 'no show' } });
    expect(buildResolveRequest({ exception_id: 'a', kind: 2 }, 'approve_event', 'x', 'k1')).toBeNull();
  });
  it('K15: a picked correction reason other than `other` may leave the text blank, for apply_correction only', () => {
    const c = { kind: 2 as const, proposed_value: { effective_at: '2026-11-12T13:00:00Z', post_ref: 'p' } };
    expect(buildResolveRequest({ exception_id: 'a', kind: 3 }, 'apply_correction', ' ', 'k1', c, 2)!.body)
      .toEqual({ action: 'apply_correction', reason_text: '', correction: c, request_reason: 2 });
    expect(canSubmit({ kind: 3 }, 'apply_correction', ' ', 7)).toBe(false);   // `other` needs typed text
    expect(canSubmit({ kind: 3 }, 'apply_correction', ' ', 99)).toBe(false);  // not a correction reason
    expect(canSubmit({ kind: 2 }, 'mark_absent', 'no show', 2)).toBe(false);  // a pick goes with apply_correction only
    expect(canSubmit({ kind: 3 }, 'apply_correction', 'typed', 7)).toBe(true);
  });
  it('dueState compares two instants only', () => {
    expect(dueState({ due_by: null }, '2026-11-12T04:00:00Z')).toBe('no_due');
    expect(dueState({ due_by: '2026-11-12T03:00:00Z' }, '2026-11-12T04:00:00Z')).toBe('overdue');
    expect(dueState({ due_by: '2026-11-12T05:00:00Z' }, '2026-11-12T04:00:00Z')).toBe('on_time');
  });
  it('actionsFor(1) offers approve, decline, correct, dismiss, escalate; all 7 kinds have a label key', () => {
    expect(actionsFor(1)).toEqual(['approve_event', 'decline_event', 'apply_correction', 'dismiss', 'escalate']);
    expect(Object.keys(KIND_LABEL_KEY)).toEqual(['1', '2', '3', '4', '5', '6', '7']);
    expect(KIND_LABEL_KEY[7]).toBe('exception.post_short');
  });
});
