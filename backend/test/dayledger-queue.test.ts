import { describe, it, expect } from 'vitest';
import { actionsFor, queueActionsFor } from '../src/modules/dayledger/queue/actions';
import { planResolve, validateCorrection, extendedDue, inScope, escalatesAt, toEscalationRule } from '../src/modules/dayledger/queue/rules';
import { buildQueueQuery, decodeCursor, encodeCursor } from '../src/modules/dayledger/queue/repo';
import { listExceptions, resolveException, decideOt, escalateOverdue, QueueAbort } from '../src/modules/dayledger/queue/service';
import type { Deps, EscalationDeps, Principal, ResolveBody, Tx } from '../src/modules/dayledger/queue/types';

// Test ids only. Every port below is an inline stub of the C07 or C06 API shape; no fake lives in src.
const A = '00000000-0000-4000-8000-00000000000a'; // supervisor
const W = '00000000-0000-4000-8000-0000000000b1'; // worker
const BR = '00000000-0000-4000-8000-0000000000c1'; // branch
const PO = '00000000-0000-4000-8000-0000000000d1'; // post
const PO2 = '00000000-0000-4000-8000-0000000000d2'; // post in another branch
const EV = '00000000-0000-4000-8000-0000000000e1';
const EXC = '00000000-0000-4000-8000-0000000000f1';
const sup: Principal = { actor_id: A, actor_role: 'supervisor', scope: { all: false, branch_refs: [], post_refs: [PO] } };
const body = (b: Partial<ResolveBody> & { action: ResolveBody['action'] }): ResolveBody => ({ reason_text: 'checked with post head', ...b });

describe('planResolve and rules (pure)', () => {
  it('blank reason_text -> 422 reason_required', () => {
    expect(planResolve(1, 4201, body({ action: 'dismiss', reason_text: '  ' }))).toMatchObject({ ok: false, status: 422, code: 'reason_required' });
  });
  it('resolved exception -> 409 not_open', () => {
    expect(planResolve(1, 4204, body({ action: 'dismiss' }))).toMatchObject({ ok: false, status: 409, code: 'not_open' });
  });
  it('approve_event on a late_login -> 422 action_not_valid_for_kind', () => {
    expect(planResolve(2, 4202, body({ action: 'approve_event' }))).toMatchObject({ ok: false, code: 'action_not_valid_for_kind' });
  });
  it('approve_event -> 4204, resolution 1, audit reason 5', () => {
    expect(planResolve(1, 4202, body({ action: 'approve_event' }))).toMatchObject({ ok: true, exception_to: 4204, resolution: 1, audit_reason: 5, work: 'event_approve', terminal: true });
  });
  it('decline_event -> 4204, audit reason 6, no resolution code', () => {
    expect(planResolve(1, 4201, body({ action: 'decline_event' }))).toMatchObject({ ok: true, exception_to: 4204, resolution: null, audit_reason: 6, work: 'event_decline' });
  });
  it('mark_coming from 4201 goes to 4202 and extends due; from 4202 stays', () => {
    expect(planResolve(2, 4201, body({ action: 'mark_coming' }))).toMatchObject({ ok: true, exception_to: 4202, extend_due: true, terminal: false });
    expect(planResolve(2, 4202, body({ action: 'mark_coming' }))).toMatchObject({ ok: true, exception_to: 4202 });
  });
  it('mark_absent -> resolution 6, mark_excused -> resolution 7', () => {
    expect(planResolve(2, 4202, body({ action: 'mark_absent' }))).toMatchObject({ resolution: 6, exception_to: 4204 });
    expect(planResolve(2, 4202, body({ action: 'mark_excused' }))).toMatchObject({ resolution: 7, exception_to: 4204 });
  });
  it('dismiss works for all 7 registry kinds -> 4206; kind 8 is refused', () => {
    for (const k of [1, 2, 3, 4, 5, 6, 7]) expect(planResolve(k, 4202, body({ action: 'dismiss' }))).toMatchObject({ ok: true, exception_to: 4206, resolution: 3 });
    expect(planResolve(8, 4202, body({ action: 'dismiss' }))).toMatchObject({ ok: false, code: 'action_not_valid_for_kind' });
  });
  it('escalate -> 4203; twice -> 409 already_escalated', () => {
    expect(planResolve(3, 4202, body({ action: 'escalate' }))).toMatchObject({ ok: true, exception_to: 4203 });
    expect(planResolve(3, 4203, body({ action: 'escalate' }))).toMatchObject({ ok: false, status: 409, code: 'already_escalated' });
  });
  it('apply_correction needs a correction, and its kind must fit the exception kind', () => {
    expect(planResolve(1, 4202, body({ action: 'apply_correction' }))).toMatchObject({ ok: false, code: 'correction_required' });
    expect(planResolve(1, 4202, body({ action: 'apply_correction', correction: { kind: 3, proposed_value: { effective_at: '2026-11-12T03:00:00Z' } } }))).toMatchObject({ ok: true, resolution: 2, work: 'correction' });
    expect(planResolve(3, 4202, body({ action: 'apply_correction', correction: { kind: 3 } }))).toMatchObject({ ok: false, code: 'correction_kind_not_allowed' });
    expect(planResolve(3, 4202, body({ action: 'apply_correction', correction: { kind: 2, proposed_value: { effective_at: '2026-11-12T03:30:00Z', post_ref: PO } } }))).toMatchObject({ ok: true });
  });
  it('validateCorrection: UTC instant, target and post rules', () => {
    expect(validateCorrection({ kind: 3, target_event_ref: EV, proposed_value: { effective_at: '2026-11-12T03:00:00+05:30' } })).toMatchObject({ code: 'effective_at_required' });
    expect(validateCorrection({ kind: 3, target_event_ref: null, proposed_value: { effective_at: '2026-11-12T03:00:00Z' } })).toMatchObject({ code: 'target_required' });
    expect(validateCorrection({ kind: 2, target_event_ref: null, proposed_value: { effective_at: '2026-11-12T03:00:00Z' } })).toMatchObject({ code: 'post_required' });
    expect(validateCorrection({ kind: 5, target_event_ref: EV })).toBeNull();
  });
  it('extendedDue adds whole minutes to the later of due and now', () => {
    expect(extendedDue('2026-11-12T03:00:00.000Z', '2026-11-12T03:10:00.000Z', 15)).toBe('2026-11-12T03:25:00.000Z');
    expect(extendedDue(null, '2026-11-12T03:10:00.000Z', 15)).toBe('2026-11-12T03:25:00.000Z');
  });
  it('actionsFor: late_login actions; geo_exit and post_short get dismiss and escalate (and reassign, record_cause)', () => {
    expect(actionsFor(2)).toEqual(['apply_correction', 'mark_coming', 'mark_absent', 'mark_excused', 'dismiss', 'escalate']);   // 0009: a late login can also be fixed by adding the check-in
    expect(queueActionsFor(2)).toEqual(['apply_correction', 'reassign', 'record_cause', 'mark_coming', 'mark_absent', 'mark_excused', 'dismiss', 'escalate']);
    expect(actionsFor(6)).toEqual(['dismiss', 'escalate']);
    expect(queueActionsFor(6)).toEqual(['reassign', 'record_cause', 'dismiss', 'escalate']);
    expect(actionsFor(7)).toEqual(['dismiss', 'escalate']);
  });
  it('inScope: post match, branch match, all, and a row with neither', () => {
    expect(inScope(sup.scope, { branch_ref: BR, post_ref: PO })).toBe(true);
    expect(inScope({ all: false, branch_refs: [BR], post_refs: [] }, { branch_ref: BR, post_ref: PO2 })).toBe(true);
    expect(inScope(sup.scope, { branch_ref: BR, post_ref: PO2 })).toBe(false);
    expect(inScope(sup.scope, { branch_ref: null, post_ref: null })).toBe(false);
    expect(inScope({ all: true }, { branch_ref: null, post_ref: null })).toBe(true);
  });
});

describe('queue query (pure)', () => {
  it('defaults to the 3 open states; all sends true; a list scope sends post and branch ids', () => {
    const q = buildQueueQuery({ ...sup, scope: { all: true } }, {});
    if ('ok' in q) throw new Error('unexpected');
    expect(q.params.slice(0, 4)).toEqual([[4201, 4202, 4203], true, [], []]);
    const s = buildQueueQuery({ ...sup, scope: { all: false, branch_refs: [BR], post_refs: [PO] } }, { post_ref: PO, kind: 1 });
    if ('ok' in s) throw new Error('unexpected');
    expect(s.params.slice(1, 7)).toEqual([false, [PO], [BR], 1, PO, null]);
  });
  it('clamps limit to 1..100 and asks for one extra row', () => {
    const hi = buildQueueQuery(sup, { limit: 9999 }); const lo = buildQueueQuery(sup, { limit: 0 });
    if ('ok' in hi || 'ok' in lo) throw new Error('unexpected');
    expect(hi.limit).toBe(100); expect(hi.params[11]).toBe(101);
    expect(lo.limit).toBe(1);
  });
  it('cursor round trips; a bad cursor is 422', () => {
    const c = { s: -3, d: 'infinity', r: '2026-11-12T03:00:00.000000Z', i: EXC };
    expect(decodeCursor(encodeCursor(c))).toEqual(c);
    expect(buildQueueQuery(sup, { cursor: 'not-a-cursor' })).toMatchObject({ ok: false, status: 422, code: 'bad_cursor' });
  });
  it('listExceptions pages: extra row becomes next_cursor and is not returned', async () => {
    const mk = (n: number) => ({ exception_id: `id${n}`, kind: 1, severity: 2, staff_ref: W, branch_ref: BR, post_ref: PO, schedule_ref: null, source_ref: EV,
      assigned_to: null, resolution: null, state: 4201, raised_at: `2026-11-12T03:0${n}:00.000000Z`, due_by: null, due_key: 'infinity' });
    const tx: Tx = { query: async () => ({ rows: [mk(1), mk(2), mk(3)] as any[] }) };
    const r = await listExceptions(tx, sup, { limit: 2 });
    if (!r.ok) throw new Error('unexpected');
    expect(r.body.items.map(x => x.exception_id)).toEqual(['id1', 'id2']);
    expect(decodeCursor(r.body.next_cursor!)).toMatchObject({ s: -2, d: 'infinity', i: 'id2' });
    expect((r.body.items[0] as any).due_key).toBeUndefined();
  });
});

// ---- resolve with a scripted read-only transaction and spy ports ----
type Rule = [RegExp, (p: any[]) => any[]];
function harness(rules: Rule[], over: Partial<Deps> = {}, moveOk = true) {
  const calls: { sql: string; params: any[] }[] = [];
  const exMoves: any[] = []; const evMoves: any[] = []; const corrections: any[] = [];
  const tx: Tx = { query: async (sql: string, params: any[] = []) => {
    calls.push({ sql, params });
    for (const [re, fn] of rules) if (re.test(sql)) return { rows: fn(params) };
    return { rows: [] };
  } } as Tx;
  const d: Deps = {
    now: () => new Date('2026-11-12T04:00:00.000Z'),
    dueMinutes: async () => 15, // test input only, not a product value
    dayledger: {
      moveException: async (_t, a) => { exMoves.push(a); return moveOk; },
      correct: async (_t, r) => { corrections.push(r); return { ok: true, correction_id: 'cor-1', state: 2202, resulting_event_ref: r.kind === 1 || r.kind === 2 || r.kind === 3 ? 'ev-new' : r.target_event_ref }; },
      isDayClosed: async () => false,
    },
    attendance: { moveEvent: async (_t, a) => { evMoves.push(a); } },
    ...over,
  };
  return { tx, d, calls, exMoves, evMoves, corrections };
}
const exRow = (o: object = {}) => ({ exception_id: EXC, kind: 1, severity: 2, staff_ref: W, branch_ref: BR, post_ref: PO, schedule_ref: null, source_ref: EV, raised_at: '2026-11-12T03:00:00.000000Z', due_by: null, assigned_to: null, resolution: null, resolution_note: null, state: 4201, ...o });
const evRow = (o: object = {}) => ({ event_id: EV, staff_ref: W, direction: 1, branch_ref: BR, post_ref: PO, schedule_ref: null, effective_at: '2026-11-12T03:00:00.000000Z', state: 2003, ...o });
const base = (o: object = {}, e: object = {}): Rule[] => [
  [/from exception_item where exception_id/, () => [exRow(o)]],
  [/from attendance_event where event_id/, () => [evRow(e)]],
  [/from post where post_id/, p => (p[0] === PO || p[0] === PO2 ? [{ branch_ref: BR }] : [])],
];

describe('resolveException', () => {
  it('runs no INSERT, UPDATE or row lock itself', async () => {
    const h = harness(base());
    await resolveException(h.tx, h.d, sup, EXC, body({ action: 'approve_event' }), 'req-1');
    expect(h.calls.every(c => /^\s*select/i.test(c.sql) && !/for update/i.test(c.sql))).toBe(true);
  });
  it('out of scope -> 404 and nothing moved', async () => {
    const h = harness(base({ post_ref: PO2 }));
    expect(await resolveException(h.tx, h.d, sup, EXC, body({ action: 'dismiss' }), null)).toMatchObject({ ok: false, status: 404 });
    expect(h.exMoves).toHaveLength(0);
  });
  it('actor is the staff member -> 403 self_action', async () => {
    const h = harness(base());
    expect(await resolveException(h.tx, h.d, { ...sup, actor_id: W }, EXC, body({ action: 'dismiss' }), null)).toMatchObject({ ok: false, status: 403, code: 'self_action' });
  });
  it('approve_event: C07 correct kind 4 on the target with its branch and post; exception moved 4201 -> 4204', async () => {
    const h = harness(base());
    const r = await resolveException(h.tx, h.d, sup, EXC, body({ action: 'approve_event' }), 'req-1');
    if (!r.ok) throw new Error(JSON.stringify(r));
    expect(h.exMoves).toEqual([expect.objectContaining({ exception_id: EXC, from: 4201, to: 4204, reason_code: 5, request_id: 'req-1',
      set: expect.objectContaining({ resolution: 1, resolved_by: A, resolution_note: 'checked with post head' }) })]);
    expect(h.corrections).toEqual([expect.objectContaining({ kind: 4, target_event_ref: EV, branch_ref: BR, post_ref: PO, reason_code: 5, request_id: 'req-1' })]);
    expect(h.evMoves).toHaveLength(0);
    expect(r.body).toMatchObject({ exception: { state: 4204, resolution: 1 }, correction: { state: 2202 }, event: { event_id: EV, state: 2004 } });
  });
  it('decline_event: C06 moveEvent 2003 -> 2005, no correction', async () => {
    const h = harness(base());
    expect(await resolveException(h.tx, h.d, sup, EXC, body({ action: 'decline_event' }), null)).toMatchObject({ ok: true });
    expect(h.evMoves).toEqual([expect.objectContaining({ event_id: EV, from: 2003, to: 2005, actor_id: A, actor_role: 'supervisor', reason_code: 6 })]);
    expect(h.corrections).toHaveLength(0);
    expect(h.exMoves[0].set.resolution).toBeUndefined();
  });
  it('decline when the event already left 2003 -> 409 event_state, nothing written', async () => {
    const h = harness(base({}, { state: 2004 }));
    expect(await resolveException(h.tx, h.d, sup, EXC, body({ action: 'decline_event' }), null)).toMatchObject({ ok: false, status: 409, code: 'event_state' });
    expect(h.exMoves).toHaveLength(0); expect(h.evMoves).toHaveLength(0);
  });
  it('mark_coming with the due setting unset -> 422 setting_missing and nothing moved', async () => {
    const h = harness(base({ kind: 2, state: 4202 }), { dueMinutes: async () => null });
    expect(await resolveException(h.tx, h.d, sup, EXC, body({ action: 'mark_coming' }), null)).toMatchObject({ ok: false, status: 422, code: 'setting_missing' });
    expect(h.exMoves).toHaveLength(0);
  });
  it('mark_coming with the setting set: a 4202 -> 4202 note with due_by pushed out', async () => {
    const h = harness(base({ kind: 2, state: 4202, due_by: '2026-11-12T03:30:00.000000Z' }));
    expect(await resolveException(h.tx, h.d, sup, EXC, body({ action: 'mark_coming' }), null)).toMatchObject({ ok: true });
    expect(h.exMoves[0]).toMatchObject({ from: 4202, to: 4202, set: { due_by: '2026-11-12T04:15:00.000Z', resolution: 5 } });
    expect(h.exMoves[0].set.resolved_by).toBeUndefined();
  });
  it('closed day -> 409 closed_day_reopen_required, nothing written', async () => {
    const h = harness(base(), { dayledger: { ...harness([]).d.dayledger, isDayClosed: async () => true } });
    expect(await resolveException(h.tx, h.d, sup, EXC, body({ action: 'approve_event' }), null)).toMatchObject({ ok: false, status: 409, code: 'closed_day_reopen_required' });
    expect(h.exMoves).toHaveLength(0); expect(h.evMoves).toHaveLength(0);
  });
  it('apply_correction kind 3 on a late-synced event: C07 correct with the target branch and post', async () => {
    const h = harness(base({ kind: 5, state: 4201 }, { state: 2004 }));
    const r = await resolveException(h.tx, h.d, sup, EXC, body({ action: 'apply_correction', correction: { kind: 3, proposed_value: { effective_at: '2026-11-12T02:55:00Z' } } }), null);
    if (!r.ok) throw new Error(JSON.stringify(r));
    expect(h.corrections[0]).toMatchObject({ kind: 3, target_event_ref: EV, branch_ref: BR, post_ref: PO, reason_code: 7, proposed_value: { effective_at: '2026-11-12T02:55:00Z' } });
    expect(r.body).toMatchObject({ exception: { resolution: 2 }, event: { event_id: 'ev-new', state: 2004 } });
  });
  it('a Fix time later than now is refused with time_in_future and nothing is written (walk 2026-11-12: it rolled back a day)', async () => {
    const h = harness(base({ kind: 3 }));
    const r = await resolveException(h.tx, h.d, sup, EXC, body({ action: 'apply_correction', correction: { kind: 2, proposed_value: { effective_at: '2026-11-12T04:05:00Z', post_ref: PO } } }), null);
    expect(r).toMatchObject({ ok: false, status: 422, code: 'time_in_future' });
    expect(h.corrections).toEqual([]);
    const ok = await resolveException(h.tx, h.d, sup, EXC, body({ action: 'apply_correction', correction: { kind: 2, proposed_value: { effective_at: '2026-11-12T04:00:30Z', post_ref: PO } } }), null);
    expect(ok.ok).toBe(true);   // 30 s ahead is clock jitter, inside the 60 s allowance
  });
  it('a late-login Fix is refused 409 check_in_exists when the person already has a received, held or accepted check-in for the shift (no second check-in, no sync conflict)', async () => {
    const late = [...base({ kind: 2, source_ref: '00000000-0000-4000-8000-0000000000a1' }), [/e\.direction = 1 and e\.state in \(2002/, () => [{ "?column?": 1 }]] as [RegExp, () => any[]]];
    const h = harness(late);
    const r = await resolveException(h.tx, h.d, sup, EXC, body({ action: 'apply_correction', correction: { kind: 1, proposed_value: { effective_at: '2026-11-12T03:10:00Z', post_ref: PO } } }), null);
    expect(r).toMatchObject({ ok: false, status: 409, code: 'check_in_exists' });
    expect(h.corrections).toEqual([]); expect(h.exMoves).toEqual([]);
    const free = harness(base({ kind: 2, source_ref: '00000000-0000-4000-8000-0000000000a1' }));   // no check-in row: the Fix goes through
    expect((await resolveException(free.tx, free.d, sup, EXC, body({ action: 'apply_correction', correction: { kind: 1, proposed_value: { effective_at: '2026-11-12T03:10:00Z', post_ref: PO } } }), null)).ok).toBe(true);
  });
  it('missed punch kind 2: post from proposed_value, branch read from post; a post out of scope is 404', async () => {
    const h = harness(base({ kind: 3 }));
    const r = await resolveException(h.tx, h.d, sup, EXC, body({ action: 'apply_correction', correction: { kind: 2, proposed_value: { effective_at: '2026-11-12T03:30:00Z', post_ref: PO } } }), null);
    if (!r.ok) throw new Error(JSON.stringify(r));
    expect(h.corrections[0]).toMatchObject({ kind: 2, target_event_ref: null, branch_ref: BR, post_ref: PO });
    const h2 = harness(base({ kind: 3 }));
    expect(await resolveException(h2.tx, h2.d, sup, EXC, body({ action: 'apply_correction', correction: { kind: 2, proposed_value: { effective_at: '2026-11-12T03:30:00Z', post_ref: PO2 } } }), null))
      .toMatchObject({ ok: false, status: 404 });
    expect(h2.corrections).toHaveLength(0);
  });
  it('K15: request_reason reaches C07 correct; a non-other pick fills blank text with its word; bad or misplaced picks are 422', async () => {
    const fix = { action: 'apply_correction' as const, correction: { kind: 2 as const, proposed_value: { effective_at: '2026-11-12T03:30:00Z', post_ref: PO } } };
    const h = harness(base({ kind: 3 }));
    const r = await resolveException(h.tx, h.d, sup, EXC, { ...fix, reason_text: '  ', request_reason: 2 }, null);
    if (!r.ok) throw new Error(JSON.stringify(r));
    expect(h.corrections[0]).toMatchObject({ request_reason: 2, reason_text: 'Forgot to check out' });
    expect(h.exMoves[0]).toMatchObject({ reason_text: 'Forgot to check out', set: { resolution_note: 'Forgot to check out' } });
    const h2 = harness(base({ kind: 3 }));
    await resolveException(h2.tx, h2.d, sup, EXC, { ...fix, reason_text: 'typed it' }, null);
    expect(h2.corrections[0]).toMatchObject({ request_reason: null, reason_text: 'typed it' });   // no pick: as before pass 5
    const h3 = harness(base({ kind: 3 }));
    expect(await resolveException(h3.tx, h3.d, sup, EXC, { ...fix, reason_text: ' ', request_reason: 7 }, null)).toMatchObject({ ok: false, status: 422, code: 'reason_required' });
    expect(await resolveException(h3.tx, h3.d, sup, EXC, { ...fix, reason_text: 'x', request_reason: 9 }, null)).toMatchObject({ ok: false, status: 422, code: 'bad_request_reason' });
    expect(await resolveException(h3.tx, h3.d, sup, EXC, { action: 'dismiss', reason_text: 'x', request_reason: 2 }, null))
      .toMatchObject({ ok: false, status: 422, code: 'request_reason_not_allowed' });
    expect(h3.exMoves).toHaveLength(0);
  });
  it('a lost race on the exception -> 409 state_changed and no correction', async () => {
    const h = harness(base(), {}, false);
    expect(await resolveException(h.tx, h.d, sup, EXC, body({ action: 'approve_event' }), null)).toMatchObject({ ok: false, status: 409, code: 'state_changed' });
    expect(h.corrections).toHaveLength(0);
  });
  it('C07 refusing after the exception move throws QueueAbort so C09 rolls back', async () => {
    const h = harness(base());
    h.d.dayledger.correct = async () => ({ ok: false, code: 'target_state' });
    await expect(resolveException(h.tx, h.d, sup, EXC, body({ action: 'approve_event' }), null)).rejects.toBeInstanceOf(QueueAbort);
  });
});

describe('decideOt', () => {
  it('no overtime port -> 422 ot_not_available', async () => {
    const h = harness([]);
    expect(await decideOt(h.tx, h.d, sup, { ot_ref: 'ot1', decision: 'approve', reason_text: 'ok', request_id: null })).toMatchObject({ ok: false, code: 'ot_not_available' });
  });
  it('scope and self-action are checked before the port decides', async () => {
    let decided = 0;
    const port = { peek: async () => ({ staff_ref: W, branch_ref: BR, post_ref: PO }), decide: async () => { decided++; return { ok: true as const, body: {} }; } };
    const h = harness([], { overtime: port });
    const i = { ot_ref: 'ot1', decision: 'approve' as const, reason_text: 'ok', request_id: null };
    expect(await decideOt(h.tx, h.d, { ...sup, actor_id: W }, i)).toMatchObject({ ok: false, code: 'self_action' });
    expect(await decideOt(h.tx, h.d, { ...sup, scope: { all: false, branch_refs: [], post_refs: [PO2] } }, i)).toMatchObject({ ok: false, status: 404 });
    expect(decided).toBe(0);
    expect(await decideOt(h.tx, h.d, sup, i)).toMatchObject({ ok: true });
    expect(decided).toBe(1);
  });
});

describe('escalation (K02)', () => {
  it('escalates after_min past the due-by, or past raised_at when there is no due-by', () => {
    expect(escalatesAt({ raised_at: '2026-11-12T03:00:00.000Z', due_by: '2026-11-12T03:15:00.000Z' }, 30)).toBe('2026-11-12T03:45:00.000Z');
    expect(escalatesAt({ raised_at: '2026-11-12T03:00:00.000Z', due_by: null }, 30)).toBe('2026-11-12T03:30:00.000Z');
  });
  it('a setting outside the ADM-13 choices gives no rule', () => {
    expect(toEscalationRule(30, 'ops_head')).toEqual({ after_min: 30, to_role: 'ops_head' });
    expect([toEscalationRule(30, 'supervisor'), toEscalationRule(-1, 'owner'), toEscalationRule(undefined, 'owner'), toEscalationRule(1.5, 'owner')])
      .toEqual([null, null, null, null]);
  });
  const cand = (id: string, branch: string | null, due_by: string | null, state = 4201) =>
    ({ exception_id: id, branch_ref: branch, state, raised_at: '2026-11-12T03:00:00.000000Z', due_by });
  const run = (rows: any[], moveOk = true) => {
    const moves: any[] = []; let actors = 0;
    const tx: Tx = { query: async (sql: string) => ({ rows: /from exception_item where state in/.test(sql) ? rows : [] }) } as Tx;
    const e: EscalationDeps = {
      now: () => new Date('2026-11-12T04:00:00.000Z'),
      moveException: async (_t, a) => { moves.push(a); return moveOk; },
      rule: async (_t, a) => (a.branch_ref === BR ? { after_min: 30, to_role: 'ops_head' } : null), // test input, not the seeded default
      actor: async () => { actors++; return 'sys-dayledger'; },
    };
    return { tx, e, moves, actors: () => actors };
  };
  it('moves only items past their time to 4203 through C07, as the system actor, and names items with no rule', async () => {
    const h = run([cand('due', BR, '2026-11-12T03:15:00.000Z', 4202), cand('later', BR, '2026-11-12T03:45:00.000Z'), cand('norule', null, null)]);
    expect(await escalateOverdue(h.tx, h.e)).toEqual({ escalated: ['due'], skipped: [{ exception_id: 'norule', why: 'no_rule' }] });
    expect(h.moves).toEqual([{ exception_id: 'due', from: 4202, to: 4203, who: { actor_id: 'sys-dayledger', actor_role: 'system', via: 'escalation' },
      reason_code: 1, reason_text: 'escalated to ops_head: open 30 min past due', request_id: null,
      set: { resolution: 4, resolution_note: 'escalated to ops_head: open 30 min past due' } }]);
    expect(h.actors()).toBe(1);
  });
  it('a lost race (C07 matched no row) is reported, not retried', async () => {
    const h = run([cand('raced', BR, null)], false);
    expect(await escalateOverdue(h.tx, h.e)).toEqual({ escalated: [], skipped: [{ exception_id: 'raced', why: 'state_changed' }] });
  });
});
