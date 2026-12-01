// bind.ts without a database: role switching order, the C11 QueueAbort mapping, and the setting read SQL.
import { describe, expect, it, vi } from 'vitest';
import { asOwner, bindQueue } from '../src/api/bind';
import { ApiError } from '../src/api/http';
import { CORRECTION_STATE, EXCEPTION_ITEM_STATE, EXCEPTION_KIND } from '../src/shared/state-codes';

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SUP = U(2), BR = U(10), PO = U(20), EXC = U(30), W = U(1);
const principal = { actor_id: SUP, actor_role: 'supervisor' as const, scope: { all: false as const, branch_refs: [BR], post_refs: [] } };

/** A fake transaction that answers the few reads the queue makes and logs every statement. */
function fakeTx(role = 'fo_dayledger') {
  const log: string[] = [];
  let current = role;
  const tx = {
    log,
    query: vi.fn(async (sql: string, p: unknown[] = []): Promise<{ rows: any[] }> => {
      log.push(sql.startsWith('select set_config') ? `role ${p[0]}` : sql.split('\n')[0]!.trim().slice(0, 40));
      if (sql.startsWith('select current_user')) return { rows: [{ r: current }] };
      if (sql.startsWith('select set_config')) { current = p[0] as string; return { rows: [] }; }
      if (sql.includes('from exception_item where exception_id')) return { rows: [{
        exception_id: EXC, kind: EXCEPTION_KIND.missed_punch, severity: 1, staff_ref: W, branch_ref: BR, post_ref: PO, schedule_ref: null,
        source_ref: U(40), raised_at: '2026-11-12T03:00:00.000000Z', due_by: null, assigned_to: null, resolution: null,
        state: EXCEPTION_ITEM_STATE.raised, resolution_note: null }] };
      if (sql.startsWith('select branch_ref from post')) return { rows: [{ branch_ref: BR }] };
      return { rows: [] };
    }),
  };
  return tx;
}

describe('asOwner', () => {
  it('sets the owner role around the call and gives the previous role back', async () => {
    const tx = fakeTx('fo_dayledger');
    const f = asOwner('attendance', async (t, n: number) => { await t.query('select 1'); return n + 1; });
    expect(await f(tx, 1)).toBe(2);
    expect(tx.log).toEqual(['select current_user as r', 'role fo_attendance', 'select 1', 'role fo_dayledger']);
  });
  it('on a throw it rethrows and leaves the role for the rollback to undo', async () => {
    const tx = fakeTx();
    const f = asOwner('dayledger', async () => { throw new Error('refused'); });
    await expect(f(tx)).rejects.toThrow('refused');
    expect(tx.log.at(-1)).toBe('role fo_dayledger');
  });
});

describe('bindQueue', () => {
  const body = { action: 'apply_correction' as const, reason_text: 'he was at the gate', correction: { kind: 1 as const, proposed_value: { effective_at: '2026-11-12T03:05:00Z', post_ref: PO } } };
  it('a C07 refusal after the exception move throws ApiError with its code, so the request rolls back', async () => {
    const dayledger = {
      moveException: vi.fn(async () => true),
      correct: vi.fn(async () => ({ ok: false as const, code: 'day_closed' })),
      isDayClosed: vi.fn(async () => false),
    };
    const q = bindQueue({ now: () => new Date('2026-11-12T03:30:00Z'), dayledger, attendance: { moveEvent: vi.fn(async () => undefined) } });
    const tx = fakeTx();
    const e = await q.resolve(tx, principal, EXC, body, U(50)).catch(x => x);
    expect(e).toBeInstanceOf(ApiError);
    expect(e).toMatchObject({ status: 409, code: 'day_closed' });
    expect(dayledger.moveException).toHaveBeenCalledTimes(1);
    // isDayClosed, moveException and correct each ran as fo_dayledger: set, then restore, three times
    expect(tx.log.filter(l => l.startsWith('role '))).toEqual(Array(6).fill('role fo_dayledger'));
  });
  it('K15: request_reason from the body reaches C07 correct through C11; without it C11 sends null', async () => {
    const dayledger = {
      moveException: vi.fn(async () => true),
      correct: vi.fn(async (_t: unknown, _a: unknown) => ({ ok: true as const, correction_id: U(60), state: CORRECTION_STATE.approved, resulting_event_ref: null })),
      isDayClosed: vi.fn(async () => false),
    };
    const q = bindQueue({ now: () => new Date('2026-11-12T03:30:00Z'), dayledger, attendance: { moveEvent: vi.fn(async () => undefined) } });
    await q.resolve(fakeTx(), principal, EXC, { ...body, request_reason: 1 }, U(50));
    await q.resolve(fakeTx(), principal, EXC, body, U(51));
    expect(dayledger.correct.mock.calls[0]![1]).toMatchObject({ request_reason: 1 });
    expect(dayledger.correct.mock.calls[1]![1]).toMatchObject({ request_reason: null });
  });
  it('a field worker never reaches the queue', async () => {
    const q = bindQueue({ now: () => new Date(), dayledger: {} as never, attendance: {} as never });
    expect(() => q.list(fakeTx(), { ...principal, actor_role: 'field_worker' }, {})).toThrow(ApiError);
  });
});
