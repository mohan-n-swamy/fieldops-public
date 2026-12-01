// Supervisor exception queue: E16 list, E17 detail, E18 resolve, and the OT hand-off. Runs in the caller's transaction (C09 opens and commits it).
// C11 writes no row. Exception moves and corrections go to C07 (rule 8); event moves go to C06 (rule 3).
// A Fail is returned only before the first write. After the first write a refusal throws QueueAbort, so C09 rolls the transaction back.
import {
  ATTENDANCE_EVENT_STATE as EV, AUDIT_REASON, CORRECTION_KIND as CK, EXCEPTION_ITEM_STATE as EXC, EXCEPTION_KIND as K, EXCEPTION_RESOLUTION as RES,
} from '../../../shared/state-codes';
import {
  buildQueueQuery, encodeCursor, escalationCandidates, eventById, liveCheckIn, eventDetail, exceptionById, exceptionHistory, postBranch, type QueueFilter, type QueuePage,
} from './repo';
import { correctionReason, escalatesAt, extendedDue, fail, inScope, planResolve, resolveReason, targetStateOk, validateCorrection } from './rules';
import type {
  CorrectionKind, Deps, EscalationDeps, EventRow, ExceptionRow, Fail, OtDecision, Principal, QueueResolveBody, Result, Tx, Uuid, Who,
} from './types';

/** Engineering limit: a correction time may be this far ahead of the server clock (clock jitter); later is refused as time_in_future. */
const FUTURE_SLACK_MS = 60_000;
const VIA = 'SUP-02'; // exception queue screen (SCOPE-SYNC-R9 canonical id)

export class QueueAbort extends Error {
  constructor(public readonly fail: Fail) { super(`${fail.status} ${fail.code}`); this.name = 'QueueAbort'; }
}

export async function listExceptions(tx: Tx, p: Principal, f: QueueFilter): Promise<Result<QueuePage>> {
  const q = buildQueueQuery(p, f);
  if ('ok' in q) return q;
  const rows = (await tx.query<ExceptionRow & { due_key: string }>(q.sql, q.params)).rows;
  const page = rows.slice(0, q.limit);
  const last = page[page.length - 1];
  const next = rows.length > q.limit && last
    ? encodeCursor({ s: -last.severity, d: last.due_key, r: last.raised_at, i: last.exception_id }) : null;
  return { ok: true, body: { items: page.map(({ due_key: _k, ...it }) => it), next_cursor: next } };
}

export interface ExceptionDetail {
  exception: ExceptionRow & { resolution_note: string | null };
  event: Record<string, unknown> | null; selfie_url: string | null; history: unknown[];
}

// Kinds whose source_ref is an attendance_event.
const EVENT_SOURCED: number[] = [K.failed_check, K.sync_conflict, K.late_sync_after_close];

export async function getExceptionDetail(tx: Tx, d: Deps, p: Principal, id: Uuid): Promise<Result<ExceptionDetail>> {
  const ex = await exceptionById(tx, id);
  if (!ex || !inScope(p.scope, ex)) return fail(404, 'not_found', 'not found'); // out of scope looks like not found (lld 8)
  const event = EVENT_SOURCED.includes(ex.kind) ? await eventDetail(tx, ex.source_ref) : null;
  const media = event?.selfie_media_ref as string | undefined;
  const selfie_url = media && d.signSelfieUrl ? await d.signSelfieUrl(media) : null; // NEEDS_LIVE_WIRE: absent = null, never a made-up URL
  return { ok: true, body: { exception: ex, event, selfie_url, history: await exceptionHistory(tx, id) } };
}

export interface ResolveOut {
  exception: { exception_id: Uuid; state: number; resolution: number | null };
  event?: { event_id: Uuid; state: number };
  correction?: { correction_id: Uuid; state: number };
}

export async function resolveException(tx: Tx, d: Deps, p: Principal, id: Uuid, body: QueueResolveBody, request_id: Uuid | null): Promise<Result<ResolveOut>> {
  const row = await exceptionById(tx, id);
  if (!row || !inScope(p.scope, row)) return fail(404, 'not_found', 'not found');
  if (row.staff_ref === p.actor_id) return fail(403, 'self_action', 'you cannot decide your own item');
  const why = resolveReason(body); // K15: a picked reason may stand in for typed text (apply_correction only)
  if ('ok' in why) return why;
  const b = { ...body, reason_text: why.text };
  const plan = planResolve(row.kind, row.state, b);
  if (!plan.ok) return plan;
  const now = d.now().toISOString();
  const who: Who = { actor_id: p.actor_id, actor_role: p.actor_role, via: VIA };

  let newDue: string | undefined;
  if (plan.extend_due) {
    const m = await d.dueMinutes(tx, { branch_ref: row.branch_ref, at: now }); // open setting key; no default (rule 6)
    if (m === null) return fail(422, 'setting_missing', 'setting exception_due_minutes is not set');
    newDue = extendedDue(row.due_by, now, m);
  }

  // ---- checks before any write (reads only) ----
  if (b.action === 'reassign') {
    const to = (await tx.query<{ state: number }>('select state from staff where staff_id = $1', [b.assigned_to])).rows[0];
    if (!to || to.state !== 1104) return fail(422, 'assignee_not_active', 'assigned_to is not an active staff member');
  }
  let ev: EventRow | null = null;
  let ck: CorrectionKind | null = null;
  let place: { branch_ref: Uuid; post_ref: Uuid } | null = null;
  let proposed = plan.work === 'correction' ? (b.correction!.proposed_value ?? null) : null;
  if (proposed && row.kind === K.late_login) proposed = { ...proposed, post_ref: proposed.post_ref ?? row.post_ref ?? undefined, schedule_ref: proposed.schedule_ref ?? row.schedule_ref ?? undefined };   // a late login names its own post and shift
  if (plan.work !== 'none') {
    if (!row.staff_ref) return fail(422, 'no_staff', 'exception has no staff');
    ck = plan.work === 'event_approve' ? CK.approve_failed_check : plan.work === 'correction' ? b.correction!.kind : null;
    const hasTarget = row.kind !== K.missed_punch && row.kind !== K.late_login; // a missed punch or a late login has no event to act on
    if (hasTarget) {
      ev = await eventById(tx, row.source_ref);
      if (!ev || ev.staff_ref !== row.staff_ref) return fail(404, 'not_found', 'event not found');
      const okState = plan.work === 'event_decline' ? ev.state === EV.pending_approval : targetStateOk(ck!, ev.state);
      if (!okState) return fail(409, 'event_state', `event is in ${ev.state}`);
      place = { branch_ref: ev.branch_ref, post_ref: ev.post_ref }; // copied from the target event
    }
    if (ck !== null) {
      const bad = validateCorrection({ kind: ck, target_event_ref: ev?.event_id ?? null, proposed_value: proposed });
      if (bad) return bad;
    }
    if (!place) {
      const post_ref = proposed!.post_ref!; // validateCorrection requires it for kinds 1 and 2
      const branch_ref = await postBranch(tx, post_ref);
      if (!branch_ref) return fail(422, 'unknown_post', 'proposed_value.post_ref is not a post');
      place = { branch_ref, post_ref };
    }
    if (!inScope(p.scope, place)) return fail(404, 'not_found', 'post not found'); // a fix may not land outside the actor's scope
    const at = proposed?.effective_at ?? ev!.effective_at;
    if (proposed?.effective_at && Date.parse(proposed.effective_at) > d.now().getTime() + FUTURE_SLACK_MS) return fail(422, 'time_in_future', 'the time is later than now; choose a time that has passed');
    // A late-login Fix adds a check-in. If the person has punched in meanwhile (even a held punch), a second one would double it and raise a sync conflict (walk 2026-11-12).
    if (row.kind === K.late_login && ck === CK.add_missed_in && await liveCheckIn(tx, id))
      return fail(409, 'check_in_exists', 'the person already has a check-in for this shift; approve or correct that one instead');
    // A closed day is reopened only by the reopen path (Q14 open). Refuse before any write.
    if (await d.dayledger.isDayClosed(tx, { branch_ref: place.branch_ref, at })
        || (ev && await d.dayledger.isDayClosed(tx, { branch_ref: ev.branch_ref, at: ev.effective_at })))
      return fail(409, 'closed_day_reopen_required', 'the day is closed; reopen it first');
  }

  // ---- first write: the exception move claims the row (C07 updates where state = from) ----
  const moved = await d.dayledger.moveException(tx, {
    exception_id: id, from: row.state, to: plan.exception_to, who, reason_code: plan.audit_reason, reason_text: b.reason_text, request_id,
    set: {
      ...(plan.resolution !== null ? { resolution: plan.resolution } : {}),
      ...(plan.terminal ? { resolved_by: p.actor_id, resolved_at: now } : {}),
      resolution_note: b.reason_text,
      ...(newDue ? { due_by: newDue } : {}),
      ...(b.action === 'reassign' ? { assigned_to: b.assigned_to } : {}),
    },
  });
  if (!moved) return fail(409, 'state_changed', 'exception changed; reload it'); // nothing written

  const out: ResolveOut = { exception: { exception_id: id, state: plan.exception_to, resolution: plan.resolution } };
  if (plan.work === 'event_decline') {
    await d.attendance.moveEvent(tx, { event_id: ev!.event_id, from: EV.pending_approval, to: EV.declined, actor_id: p.actor_id,
      actor_role: p.actor_role, via: VIA, reason_code: plan.audit_reason, reason_text: b.reason_text });
    out.event = { event_id: ev!.event_id, state: EV.declined };
    // the day is derived again now, so what the declined punch was holding back (a break or a check-out with no check-in) is raised as a missed punch at once, not at the next derivation
    if (d.dayledger.recompute && !(await d.dayledger.isDayClosed(tx, { branch_ref: ev!.branch_ref, at: ev!.effective_at })))
      await d.dayledger.recompute(tx, { staff_ref: ev!.staff_ref, post_ref: ev!.post_ref, schedule_ref: ev!.schedule_ref, effective_at: ev!.effective_at, who });
  } else if (ck !== null) {
    const r = await d.dayledger.correct(tx, {
      staff_ref: row.staff_ref!, kind: ck, target_event_ref: ev?.event_id ?? null, proposed_value: proposed,
      branch_ref: place!.branch_ref, post_ref: place!.post_ref, reason_code: correctionReason(ck), reason_text: b.reason_text, who, request_id,
      request_reason: why.request_reason,
    });
    if (!r.ok) throw new QueueAbort(fail(409, r.code, 'the day ledger refused the correction'));
    out.correction = { correction_id: r.correction_id, state: r.state };
    if (r.resulting_event_ref) out.event = { event_id: r.resulting_event_ref, state: ck === CK.void ? EV.declined : EV.accepted };
  }
  return { ok: true, body: out };
}

// "Approve OT" (queue action). overtime_record has one writer: the overtime module (S3).
// C11 checks scope, self-action and reason, then hands over. No port = nothing is written.
export async function decideOt(tx: Tx, d: Deps, p: Principal, i: OtDecision): Promise<Result<unknown>> {
  if (!d.overtime) return fail(422, 'ot_not_available', 'overtime_record is built in S3');
  if (!i.reason_text || i.reason_text.trim() === '') return fail(422, 'reason_required', 'reason_text is required');
  const ot = await d.overtime.peek(tx, i.ot_ref);
  if (!ot || !inScope(p.scope, ot)) return fail(404, 'not_found', 'not found');
  if (ot.staff_ref === p.actor_id) return fail(403, 'self_action', 'you cannot decide your own item');
  return d.overtime.decide(tx, p, i);
}

/**
 * K02 job: move each open item (4201, 4202) whose escalation time has passed to 4203 escalated, through C07 moveException
 * (the dayledger system actor, audit reason system_rule). The rule is the one in force when the item was raised (ADM-13: open items
 * keep the time they were raised with). No rule (setting unset or invalid) leaves the item alone and names it in `skipped`.
 * The target role is in the audit text and the resolution note; ops head and owner already see every branch (all scope).
 */
export async function escalateOverdue(tx: Tx, e: EscalationDeps): Promise<{ escalated: Uuid[]; skipped: Array<{ exception_id: Uuid; why: 'no_rule' | 'state_changed' }> }> {
  const now = e.now().getTime();
  const escalated: Uuid[] = []; const skipped: Array<{ exception_id: Uuid; why: 'no_rule' | 'state_changed' }> = [];
  let actor: Uuid | null = null;
  for (const c of await escalationCandidates(tx)) {
    const rule = await e.rule(tx, { branch_ref: c.branch_ref, at: c.raised_at });
    if (!rule) { skipped.push({ exception_id: c.exception_id, why: 'no_rule' }); continue; }
    if (Date.parse(escalatesAt(c, rule.after_min)) > now) continue;
    actor ??= await e.actor(tx);
    const text = `escalated to ${rule.to_role}: open ${rule.after_min} min past due`;
    const moved = await e.moveException(tx, { exception_id: c.exception_id, from: c.state, to: EXC.escalated,
      who: { actor_id: actor, actor_role: 'system', via: 'escalation' }, reason_code: AUDIT_REASON.system_rule, reason_text: text, request_id: null,
      set: { resolution: RES.escalated, resolution_note: text } });
    if (moved) escalated.push(c.exception_id); else skipped.push({ exception_id: c.exception_id, why: 'state_changed' });
  }
  return { escalated, skipped };
}
