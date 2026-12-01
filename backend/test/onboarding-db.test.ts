import { randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CONSENT_PURPOSE, DOCUMENT_STATE as D, FACE_TEMPLATE_STATE as F, KYC_CHECK_STATE as K, ONBOARDING_CASE_STATE as C, ROLE_STATE, STAFF_STATE as S,
} from '../src/shared/state-codes';
import { acceptFaceReference, setFaceState, attachDocument, decide, decideNameCheck, enrolFace, isDeployable, openCase, purgeIdentifiers, readIdentifiers, recordIdentifiers, reviewKyc, submitCase } from '../src/modules/onboarding/service';
import { activeFaceTemplate, faceTemplateStatus } from '../src/modules/onboarding';
import type { Actor, Deps } from '../src/modules/onboarding/types';
import { connect, errCode } from './helpers';

let db: Client;
beforeAll(async () => { db = await connect(); });
afterAll(async () => { await db.end(); });
const inTx = (fn: () => Promise<void>) => async () => {
  await db.query('begin');
  try { await fn(); } finally { await db.query('rollback'); }
};

const actor = (role: Actor['role'], id: string = randomUUID()): Actor => ({ id, role, via: 'test' });
const SYSTEM = randomUUID();
const now = () => new Date().toISOString();

function scripted(o: { face?: () => any } = {}) {
  const audit: Array<{ entity_type: number; to_state: number | null | undefined; reason_code: number; reason_text?: string | null; actor_id?: string; actor_role?: string; at?: string }> = [];
  const settings = new Map<string, unknown>();
  const deps: Deps = {
    audit: { append: async (_tx, a) => { audit.push({ entity_type: a.entity_type, to_state: a.to_state, reason_code: a.reason_code, reason_text: a.reason_text, actor_id: a.actor_id, actor_role: a.actor_role, at: a.at }); } },
    identity: {
      createStaff: async (tx, by, s) => {
        const id = randomUUID();
        await tx.query(
          `insert into staff (staff_id, employee_code, legal_name, display_name, phone, is_supervisor, onboarding_progress, created_at, created_by, state)
           values ($1, $2, $3, $4, $5, $6, 0, $7, $8, $9)`,
          [id, s.employee_code, s.legal_name, s.display_name, s.phone, s.is_supervisor, by.at, by.actor_id, S.enrolling]);
        return { ok: true, staff_ref: id };
      },
      moveStaff: async (tx, _by, id, to) => {
        const from = (await tx.query('update staff set state = $2 where staff_id = $1 returning state', [id, to])).rows[0].state;
        return { ok: true, from };
      },
      grantRole: async () => ({ ok: true, role_assignment_id: randomUUID(), replay: false }),
      setOnboardingProgress: async (tx, _by, id, pct) => { await tx.query('update staff set onboarding_progress = $2 where staff_id = $1', [id, pct]); return { ok: true }; },
    },
    settings: { get: async (_tx, k) => settings.get(k) },
    media: { isStored: async () => true, mediaFitsPerson: async () => true },
    actors: { systemActor: async () => SYSTEM },
    face: { enroll: async () => (o.face ? o.face() : { status: 'unavailable' }) },
    now,
  };
  return { deps, audit, settings };
}
const GOOD = { pan_number: 'ABCDE1234F', pan_name: 'A B', bank_account_number: '501012345678', ifsc: 'HDFC0001234', bank_holder_name: 'A B' };   // well-formed test numbers, not real

async function grantConsent(staff_ref: string, purpose: number): Promise<void> {
  await db.query(
    `insert into consent_record (consent_id, staff_ref, purpose, notice_ref, language, decision, decided_at, request_id, state, created_at, created_by)
     values ($1, $2, $3, $4, 'en', 1, now(), $5, 2302, now(), $2)`,
    [randomUUID(), staff_ref, purpose, randomUUID(), randomUUID()]);
}
async function role(state: number = ROLE_STATE.active, role_type: number | null = 1): Promise<string> {
  const id = randomUUID();
  await db.query(
    `insert into role (role_id, role_key, name, role_type, permission_keys, version, created_at, created_by, state) values ($1, $2, 't', $3, '{E01}', 1, now(), $1, $4)`,
    [id, 'r_' + id.slice(0, 8), role_type, state]);
  return id;
}
async function enrolled(k: ReturnType<typeof scripted>, who: Actor = actor('field_worker')) {
  const code = randomUUID().slice(0, 8);
  const r = await openCase(db, k.deps, who, { employee_code: 'E' + code, legal_name: 'A B', phone: '+91' + code });
  if (!r.ok) throw new Error(r.code);
  return { ...r.value, who };
}
async function addDocs(k: ReturnType<typeof scripted>, e: { case_id: string; who: Actor }): Promise<string[]> {
  const ids: string[] = [];
  for (const kind of [1, 3, 4]) {
    const r = await attachDocument(db, k.deps, e.who, { case_id: e.case_id, kind, media_ref: randomUUID(), masked_identifier: kind === 1 ? undefined : '******1234' });
    if (!r.ok) throw new Error(r.code);
    ids.push(r.value.document_id);
  }
  return ids;
}
const staffOf = async (id: string) => (await db.query('select state, onboarding_progress from staff where staff_id = $1', [id])).rows[0];
/** D-KYC: type the numbers, submit, and have the reviewer mark both checks and the name-check. Returns the check ids. */
async function typed(k: ReturnType<typeof scripted>, e: { case_id: string; who: Actor }, v: Record<string, unknown> = GOOD) {
  const r = await recordIdentifiers(db, k.deps, e.who, e.case_id, v);
  if (!r.ok) throw new Error(r.code);
}
const checkIds = async (staff_ref: string) => (await db.query('select kyc_check_id, source from kyc_check where staff_ref = $1 and state = $2 order by source', [staff_ref, K.requested])).rows;
const accept = (ids: string[]) => ids.map((document_id) => ({ document_id, verdict: 'accept' as const }));

describe('onboarding against the C01 schema', () => {
  it('open: case collecting, staff enrolling with every NOT NULL column, supervisor enrol writes reason 11 with text', inTx(async () => {
    const k = scripted(); const sup = actor('supervisor');
    const e = await enrolled(k, sup);
    expect(await staffOf(e.staff_ref)).toEqual({ state: S.enrolling, onboarding_progress: 0 });
    const c = (await db.query('select state, enrolled_via, created_at from onboarding_case where case_id = $1', [e.case_id])).rows[0];
    expect(c.state).toBe(C.collecting); expect(c.enrolled_via).toBe(2); expect(c.created_at).toBeInstanceOf(Date);
    const a = k.audit.find((x) => x.entity_type === 49)!;
    expect(a).toMatchObject({ to_state: C.collecting, reason_code: 11 }); expect(a.reason_text).toContain(sup.id);
  }));
  it('K19: E04 passes the typed phone to C03 createStaff; a bad phone is 422, a taken one 409, and nothing is written', inTx(async () => {
    const k = scripted(); const seen: string[] = [];
    const cases = async () => (await db.query('select count(*)::int as n from onboarding_case')).rows[0].n;
    const before = await cases();
    const real = k.deps.identity.createStaff;
    k.deps.identity.createStaff = async (tx, by, s, reason) => { seen.push(s.phone); return s.phone === 'bad' ? { ok: false, code: 'bad_phone' } : s.phone === '+919800000001' ? { ok: false, code: 'phone_taken' } : real(tx, by, s, reason); };
    const open = (phone: string) => openCase(db, k.deps, actor('supervisor'), { employee_code: 'E' + randomUUID().slice(0, 8), legal_name: 'A B', phone });
    expect(await open('bad')).toMatchObject({ ok: false, code: 'bad_phone', status: 422 });
    expect(await open('+919800000001')).toMatchObject({ ok: false, code: 'phone_taken', status: 409 });
    expect(await open(' ')).toMatchObject({ ok: false, code: 'invalid_input', status: 422 });
    expect(await cases()).toBe(before);
    const r = await open(' +919800000002 ');
    expect(r.ok).toBe(true);
    expect(seen).toEqual(['bad', '+919800000001', '+919800000002']); // trimmed, passed through unchanged
  }));
  it('capture is refused before identity consent', inTx(async () => {
    const k = scripted(); const e = await enrolled(k);
    expect(await attachDocument(db, k.deps, e.who, { case_id: e.case_id, kind: 1, media_ref: randomUUID() })).toMatchObject({ ok: false, code: 'consent_required' });
  }));
  it('a raw 12-digit id is refused', inTx(async () => {
    const k = scripted(); const e = await enrolled(k); await grantConsent(e.staff_ref, CONSENT_PURPOSE.identity_check);
    expect(await attachDocument(db, k.deps, e.who, { case_id: e.case_id, kind: 2, media_ref: randomUUID(), masked_identifier: '123456789012' }))
      .toMatchObject({ ok: false, code: 'raw_identifier_refused' });
  }));
  it('a document row carries captured_at; a new upload of the same kind supersedes the old one', inTx(async () => {
    const k = scripted(); const e = await enrolled(k); await grantConsent(e.staff_ref, CONSENT_PURPOSE.identity_check);
    await attachDocument(db, k.deps, e.who, { case_id: e.case_id, kind: 1, media_ref: randomUUID() });
    await attachDocument(db, k.deps, e.who, { case_id: e.case_id, kind: 1, media_ref: randomUUID() });
    const r = await db.query('select state, captured_at from document where owner_ref = $1', [e.staff_ref]);
    expect(r.rows.map((x: any) => x.state).sort()).toEqual([D.captured, D.superseded]);
    expect(r.rows.every((x: any) => x.captured_at instanceof Date)).toBe(true);
  }));
  it('submit with a document or the typed numbers missing is refused and writes nothing', inTx(async () => {
    const k = scripted(); const e = await enrolled(k); await grantConsent(e.staff_ref, CONSENT_PURPOSE.identity_check);
    await attachDocument(db, k.deps, e.who, { case_id: e.case_id, kind: 1, media_ref: randomUUID() });
    expect(await submitCase(db, k.deps, e.who, e.case_id)).toMatchObject({ ok: false, code: 'item_missing' });
    await addDocs(k, e);
    expect(await submitCase(db, k.deps, e.who, e.case_id)).toMatchObject({ ok: false, code: 'item_missing', details: { missing: ['identifier:pan', 'identifier:bank'] } });
    expect((await db.query('select state from onboarding_case where case_id = $1', [e.case_id])).rows[0].state).toBe(C.collecting);
    expect((await db.query('select count(*)::int as n from kyc_check where staff_ref = $1', [e.staff_ref])).rows[0].n).toBe(0);
  }));
  it('typing the numbers: format is checked at the boundary, consent is needed; a case under review can be typed again and gets fresh checks', inTx(async () => {
    const k = scripted(); const e = await enrolled(k);
    expect(await recordIdentifiers(db, k.deps, e.who, e.case_id, GOOD)).toMatchObject({ ok: false, code: 'consent_required' });
    await grantConsent(e.staff_ref, CONSENT_PURPOSE.identity_check);
    expect(await recordIdentifiers(db, k.deps, e.who, e.case_id, { ...GOOD, pan_number: 'ABCDE12345' })).toMatchObject({ ok: false, code: 'bad_pan', status: 422, details: { field: 'pan_number' } });
    expect(await recordIdentifiers(db, k.deps, e.who, e.case_id, { ...GOOD, ifsc: 'HDFC1001234' })).toMatchObject({ ok: false, code: 'bad_ifsc' });
    expect((await db.query('select count(*)::int as n from kyc_identifier where staff_ref = $1', [e.staff_ref])).rows[0].n).toBe(0);
    await addDocs(k, e); await typed(k, e); await submitCase(db, k.deps, e.who, e.case_id);
    const ids = await checkIds(e.staff_ref); expect(ids.map((x: any) => x.source)).toEqual([1, 2]);
    expect((await db.query('select state from onboarding_case where case_id = $1', [e.case_id])).rows[0].state).toBe(C.submitted);
    // under review the numbers can still be typed again: the checks of the old numbers are set aside and two fresh ones wait
    expect(await recordIdentifiers(db, k.deps, e.who, e.case_id, { ...GOOD, bank_account_number: '501099999999' })).toMatchObject({ ok: true });
    const fresh = await checkIds(e.staff_ref); expect(fresh.map((x: any) => x.source)).toEqual([1, 2]); expect(fresh[0].kyc_check_id).not.toBe(ids[0].kyc_check_id);
    // a case that is closed (here: rejected) is not open for typing
    await decide(db, k.deps, actor('ops_head'), e.case_id, { decision: 'reject', reason_text: 'no' });
    expect(await recordIdentifiers(db, k.deps, e.who, e.case_id, GOOD)).toMatchObject({ ok: false, code: 'case_not_open' });
    expect(await decideNameCheck(db, k.deps, actor('ops_head'), e.case_id, { decision: 'match' })).toMatchObject({ ok: false, code: 'case_not_open' });
  }));
  it('a case approved before 0010 has no numbers and no checks: typing them on the approved case creates the two checks, and finishing them opens the gate', inTx(async () => {
    const k = scripted({ face: () => ({ status: 'enrolled', template_ref: 't-1', quality: 9000 }) });
    const e = await enrolled(k); await grantConsent(e.staff_ref, CONSENT_PURPOSE.identity_check); await grantConsent(e.staff_ref, CONSENT_PURPOSE.face_match);
    const docs = await addDocs(k, e); await typed(k, e); await submitCase(db, k.deps, e.who, e.case_id);
    await enrolFace(db, k.deps, e.who, { staff_ref: e.staff_ref, selfie_media_ref: randomUUID() });
    const rev = actor('ops_head');
    await decide(db, k.deps, rev, e.case_id, { decision: 'approve', reason_text: 'complete', role_ref: await role(), documents: accept(docs) });
    // the world before 0010: approved, nothing typed, no checks (the old checks set aside, the numbers never kept)
    await db.query('update kyc_check set state = $2 where staff_ref = $1', [e.staff_ref, K.superseded]);
    await db.query('update kyc_identifier set state = 7802, erased_at = now(), pan_number = null, pan_name = null, bank_account_number = null, ifsc = null, bank_holder_name = null where staff_ref = $1', [e.staff_ref]);
    expect((await staffOf(e.staff_ref)).state).toBe(S.approved_not_deployable);
    expect(await recordIdentifiers(db, k.deps, e.who, e.case_id, GOOD)).toMatchObject({ ok: true });
    const [pan, bank] = await checkIds(e.staff_ref); expect([pan, bank].every(Boolean)).toBe(true);
    await reviewKyc(db, k.deps, rev, pan.kyc_check_id, { decision: 'checked' }); await reviewKyc(db, k.deps, rev, bank.kyc_check_id, { decision: 'checked' });
    await decideNameCheck(db, k.deps, rev, e.case_id, { decision: 'match' });
    expect(await isDeployable(db, k.deps, e.staff_ref)).toEqual({ ok: true, missing: [] });
    expect((await staffOf(e.staff_ref)).state).toBe(S.active);
  }));
  it('D-KYC happy path: numbers typed, PAN and bank checked by a person, name-check decided, face enrolled, approved: deployable. No vendor call anywhere', inTx(async () => {
    const k = scripted({ face: () => ({ status: 'enrolled', template_ref: 't-1', quality: 9000 }) });
    const e = await enrolled(k); await grantConsent(e.staff_ref, CONSENT_PURPOSE.identity_check); await grantConsent(e.staff_ref, CONSENT_PURPOSE.face_match);
    const docs = await addDocs(k, e); await typed(k, e);
    const s = await submitCase(db, k.deps, e.who, e.case_id);
    expect(s.ok && s.value.kyc_check_ids.length).toBe(2);
    expect((await staffOf(e.staff_ref)).state).toBe(S.pending_review);
    expect(await enrolFace(db, k.deps, e.who, { staff_ref: e.staff_ref, selfie_media_ref: randomUUID() })).toMatchObject({ ok: true, value: { status: 'enrolled' } });
    const rev = actor('ops_head'); const [pan, bank] = await checkIds(e.staff_ref);
    expect(await reviewKyc(db, k.deps, actor('field_worker', e.staff_ref), pan.kyc_check_id, { decision: 'checked' })).toMatchObject({ ok: false, code: 'self_action' });
    expect(await reviewKyc(db, k.deps, rev, pan.kyc_check_id, { decision: 'checked' })).toMatchObject({ ok: true, value: { state: K.passed } });
    expect((await db.query('select masked, result from kyc_check where kyc_check_id = $1', [pan.kyc_check_id])).rows[0]).toEqual({ masked: '******234F', result: 1 });   // the mask, never the number
    const d = await decide(db, k.deps, rev, e.case_id, { decision: 'approve', reason_text: 'complete', role_ref: await role(), documents: accept(docs) });
    expect(d).toMatchObject({ ok: true, value: { case_state: C.approved, staff_state: S.approved_not_deployable } });   // the bank check and the name-check are still open
    expect(await isDeployable(db, k.deps, e.staff_ref)).toEqual({ ok: false, missing: ['kyc:bank_penny_drop', 'name_check'] });
    expect(await reviewKyc(db, k.deps, rev, bank.kyc_check_id, { decision: 'checked' })).toMatchObject({ ok: true });
    expect((await isDeployable(db, k.deps, e.staff_ref)).missing).toEqual(['name_check']);
    expect(await decideNameCheck(db, k.deps, rev, e.case_id, { decision: 'override' })).toMatchObject({ ok: false, code: 'reason_required' });
    expect(await decideNameCheck(db, k.deps, rev, e.case_id, { decision: 'override', reason_text: 'the bank prints the surname first' })).toMatchObject({ ok: true, value: { name_check_result: 2 } });
    expect(await isDeployable(db, k.deps, e.staff_ref)).toEqual({ ok: true, missing: [] });
    expect((await staffOf(e.staff_ref))).toEqual({ state: S.active, onboarding_progress: 100 });
    // the reviewer reads the numbers; the read is an audit row (no number in it)
    const read = await readIdentifiers(db, k.deps, rev, e.case_id);
    expect(read).toMatchObject({ ok: true, value: { pan_number: 'ABCDE1234F', bank_account_number: '501012345678', name_check_result: 2 } });
    expect(k.audit.some((a) => a.entity_type === 78 && a.reason_text === 'read PAN and bank account to review them')).toBe(true);
    expect(JSON.stringify(k.audit)).not.toContain('ABCDE1234F');
    expect(JSON.stringify(k.audit)).not.toContain('501012345678');
  }));
  it('a case with PAN checked but no bank check is not deployable; so is one with the bank checked and no PAN check (the gate needs both)', inTx(async () => {
    for (const keep of [0, 1]) {
      const k = scripted({ face: () => ({ status: 'enrolled', template_ref: 't-1', quality: 9000 }) });
      const e = await enrolled(k); await grantConsent(e.staff_ref, CONSENT_PURPOSE.identity_check); await grantConsent(e.staff_ref, CONSENT_PURPOSE.face_match);
      const docs = await addDocs(k, e); await typed(k, e); await submitCase(db, k.deps, e.who, e.case_id);
      await enrolFace(db, k.deps, e.who, { staff_ref: e.staff_ref, selfie_media_ref: randomUUID() });
      const rev = actor('ops_head'); const ids = await checkIds(e.staff_ref);
      await reviewKyc(db, k.deps, rev, ids[keep].kyc_check_id, { decision: 'checked' }); await decideNameCheck(db, k.deps, rev, e.case_id, { decision: 'match' });
      await decide(db, k.deps, rev, e.case_id, { decision: 'approve', reason_text: 'x', role_ref: await role(), documents: accept(docs) });
      expect(await isDeployable(db, k.deps, e.staff_ref)).toEqual({ ok: false, missing: [keep === 0 ? 'kyc:bank_penny_drop' : 'kyc:pan'] });
    }
  }));
  it('a failed check needs a reason and blocks the gate; an old Aadhaar check still asking the vendor waits for nobody', inTx(async () => {
    const k = scripted(); const e = await enrolled(k); await grantConsent(e.staff_ref, CONSENT_PURPOSE.identity_check);
    await addDocs(k, e); await typed(k, e); await submitCase(db, k.deps, e.who, e.case_id);
    const rev = actor('ops_head'); const [pan] = await checkIds(e.staff_ref);
    expect(await reviewKyc(db, k.deps, rev, pan.kyc_check_id, { decision: 'failed' })).toMatchObject({ ok: false, code: 'reason_required' });
    expect(await reviewKyc(db, k.deps, rev, pan.kyc_check_id, { decision: 'failed', reason_text: 'PAN card unreadable' })).toMatchObject({ ok: true, value: { state: K.failed } });
    expect(await reviewKyc(db, k.deps, rev, pan.kyc_check_id, { decision: 'checked' })).toMatchObject({ ok: false, code: 'bad_state' });
    const doc = (await db.query('select document_id from document where owner_ref = $1 limit 1', [e.staff_ref])).rows[0].document_id;
    const consent = (await db.query('select consent_id from consent_record where staff_ref = $1 limit 1', [e.staff_ref])).rows[0].consent_id;
    await db.query(`insert into kyc_check (kyc_check_id, staff_ref, case_ref, source, consent_ref, evidence_ref, requested_at, created_by, attempts, state) values ($1,$2,$3,3,$4,$5,now(),$2,0,2501)`, [randomUUID(), e.staff_ref, e.case_id, consent, doc]);
    expect(await reviewKyc(db, k.deps, rev, (await db.query('select kyc_check_id from kyc_check where source = 3 and staff_ref = $1', [e.staff_ref])).rows[0].kyc_check_id, { decision: 'checked' })).toMatchObject({ ok: false, code: 'not_found' });
  }));
  it('erase: the typed numbers are nulled, the fact of the check stays (kyc_check and the audit trail hold no number)', inTx(async () => {
    const k = scripted(); const e = await enrolled(k); await grantConsent(e.staff_ref, CONSENT_PURPOSE.identity_check);
    await addDocs(k, e); await typed(k, e); await submitCase(db, k.deps, e.who, e.case_id);
    const rev = actor('ops_head'); const [pan] = await checkIds(e.staff_ref);
    await reviewKyc(db, k.deps, rev, pan.kyc_check_id, { decision: 'checked' });
    expect(await purgeIdentifiers(db, k.deps, rev, e.staff_ref, 'erase request')).toEqual({ rows: 1 });
    const r = (await db.query('select state, pan_number, bank_account_number, ifsc, pan_name, bank_holder_name, erased_at from kyc_identifier where staff_ref = $1', [e.staff_ref])).rows[0];
    expect(r).toMatchObject({ state: 7802, pan_number: null, bank_account_number: null, ifsc: null, pan_name: null, bank_holder_name: null }); expect(r.erased_at).toBeInstanceOf(Date);
    expect((await db.query('select state from kyc_check where kyc_check_id = $1', [pan.kyc_check_id])).rows[0].state).toBe(K.passed);   // a check was done
    expect(await purgeIdentifiers(db, k.deps, rev, e.staff_ref, 'again')).toEqual({ rows: 0 });
    expect(await readIdentifiers(db, k.deps, rev, e.case_id)).toMatchObject({ ok: false, code: 'not_found' });
  }));
  it('sent back, the enroller types different numbers: the name-check is cleared and the checks made on the old numbers are set aside', inTx(async () => {
    const k = scripted(); const e = await enrolled(k); await grantConsent(e.staff_ref, CONSENT_PURPOSE.identity_check);
    await addDocs(k, e); await typed(k, e); await submitCase(db, k.deps, e.who, e.case_id);
    const rev = actor('ops_head'); const [pan] = await checkIds(e.staff_ref);
    await reviewKyc(db, k.deps, rev, pan.kyc_check_id, { decision: 'checked' }); await decideNameCheck(db, k.deps, rev, e.case_id, { decision: 'match' });
    await decide(db, k.deps, rev, e.case_id, { decision: 'send_back', reason_text: 'PAN looks wrong' });
    expect(await recordIdentifiers(db, k.deps, e.who, e.case_id, { ...GOOD, pan_number: 'ZZZZZ9999Z' })).toMatchObject({ ok: true });
    expect((await db.query(`select name_check_result, pan_number from kyc_identifier where staff_ref = $1 and state = 7801`, [e.staff_ref])).rows[0]).toEqual({ name_check_result: null, pan_number: 'ZZZZZ9999Z' });
    expect((await db.query('select state from kyc_check where staff_ref = $1', [e.staff_ref])).rows.every((x: any) => x.state === K.superseded)).toBe(true);
    const again = await submitCase(db, k.deps, e.who, e.case_id);
    expect(again.ok && again.value.kyc_check_ids.length).toBe(2);   // two fresh checks to mark
  }));
  it('self approval is refused', inTx(async () => {
    const k = scripted(); const e = await enrolled(k); await grantConsent(e.staff_ref, CONSENT_PURPOSE.identity_check);
    await addDocs(k, e); await typed(k, e); await submitCase(db, k.deps, e.who, e.case_id);
    expect(await decide(db, k.deps, actor('ops_head', e.staff_ref), e.case_id, { decision: 'reject', reason_text: 'x' })).toMatchObject({ ok: false, code: 'self_action', status: 403 });
  }));
  it('approve with no role, or a role with no role_type, is refused; send back returns staff to enrolling', inTx(async () => {
    const k = scripted(); const e = await enrolled(k); await grantConsent(e.staff_ref, CONSENT_PURPOSE.identity_check);
    await addDocs(k, e); await typed(k, e); await submitCase(db, k.deps, e.who, e.case_id);
    expect(await decide(db, k.deps, actor('ops_head'), e.case_id, { decision: 'approve', reason_text: 'x' })).toMatchObject({ ok: false, code: 'role_required' });
    expect(await decide(db, k.deps, actor('ops_head'), e.case_id, { decision: 'approve', reason_text: 'x', role_ref: await role(ROLE_STATE.active, null) }))
      .toMatchObject({ ok: false, code: 'role_not_assignable' });
    expect(await decide(db, k.deps, actor('ops_head'), e.case_id, { decision: 'send_back', reason_text: 'photo blurry' }))
      .toMatchObject({ ok: true, value: { case_state: C.sent_back, staff_state: S.enrolling } });
  }));
  it('face: no consent refused; unavailable makes no row; enrolled makes an active row; a second one supersedes the first', inTx(async () => {
    const k = scripted(); const e = await enrolled(k);
    expect(await enrolFace(db, k.deps, e.who, { staff_ref: e.staff_ref, selfie_media_ref: randomUUID() })).toMatchObject({ ok: false, code: 'consent_required' });
    await grantConsent(e.staff_ref, CONSENT_PURPOSE.face_match);
    // loop 4 (B1): no vendor answer keeps the photo as a pending reference (enrolling); it is not a template that can be matched
    expect(await enrolFace(db, k.deps, e.who, { staff_ref: e.staff_ref, selfie_media_ref: randomUUID() })).toMatchObject({ ok: true, value: { status: 'awaiting_reviewer' } });
    expect((await db.query('select state, provider_template_ref from face_template where staff_ref = $1', [e.staff_ref])).rows).toEqual([{ state: F.enrolling, provider_template_ref: 'manual-no-vendor' }]);
    expect(await activeFaceTemplate(db, e.staff_ref)).toBeNull();
    const k2 = scripted({ face: () => ({ status: 'enrolled', template_ref: 't-1', quality: 9000 }) });
    expect(await enrolFace(db, k2.deps, e.who, { staff_ref: e.staff_ref, selfie_media_ref: randomUUID() })).toMatchObject({ ok: true, value: { status: 'enrolled' } });
    await enrolFace(db, k2.deps, e.who, { staff_ref: e.staff_ref, selfie_media_ref: randomUUID() });
    const rows = (await db.query('select state from face_template where staff_ref = $1', [e.staff_ref])).rows.map((x: any) => x.state).sort();
    expect(rows).toEqual([F.active, F.superseded, F.superseded]);   // the pending photo and the first vendor template are both set aside by the later one
    // pass 5 reads: the screens get status only; C06 gets the active template's vendor ref
    const live = (await db.query('select face_template_id, quality_bp, enrolled_via from face_template where staff_ref = $1 and state = $2', [e.staff_ref, F.active])).rows[0];
    const st = await faceTemplateStatus(db, e.staff_ref);
    expect(st).toEqual({ face_template_id: live.face_template_id, state: F.active, quality_bp: live.quality_bp, enrolled_at: expect.any(String), enrolled_via: live.enrolled_via });
    expect(Object.keys(st!)).not.toContain('provider_template_ref');
    expect(await activeFaceTemplate(db, e.staff_ref)).toEqual({ face_template_id: live.face_template_id, template_ref: 't-1' });
    await db.query('update face_template set state = $2 where face_template_id = $1', [live.face_template_id, F.suspended]);
    expect(await activeFaceTemplate(db, e.staff_ref)).toBeNull();
    expect((await faceTemplateStatus(db, e.staff_ref))!.state).toBe(F.suspended);
    expect(await faceTemplateStatus(db, randomUUID())).toBeNull();
  }));
  it('B1: a reviewer accepts the stored photo as the face reference; the gate is refreshed in the same transaction; a person cannot accept their own; a vendor template later replaces it', inTx(async () => {
    const k = scripted();   // the face vendor is unwired: every enrol answers 'unavailable'
    const e = await enrolled(k); await grantConsent(e.staff_ref, CONSENT_PURPOSE.identity_check); await grantConsent(e.staff_ref, CONSENT_PURPOSE.face_match);
    const docs = await addDocs(k, e); await typed(k, e); await submitCase(db, k.deps, e.who, e.case_id);
    const r1 = await enrolFace(db, k.deps, e.who, { staff_ref: e.staff_ref, selfie_media_ref: randomUUID() });
    expect(r1).toMatchObject({ ok: true, value: { status: 'awaiting_reviewer' } });
    const rev = actor('ops_head'); const [pan, bank] = await checkIds(e.staff_ref);
    await decide(db, k.deps, rev, e.case_id, { decision: 'approve', reason_text: 'complete', role_ref: await role(), documents: accept(docs) });
    await reviewKyc(db, k.deps, rev, pan.kyc_check_id, { decision: 'checked' }); await reviewKyc(db, k.deps, rev, bank.kyc_check_id, { decision: 'checked' });
    await decideNameCheck(db, k.deps, rev, e.case_id, { decision: 'match' });
    expect((await isDeployable(db, k.deps, e.staff_ref)).missing).toEqual(['face_template']);   // 8 of 9: only the face reference is missing
    // a retake while the photo is pending replaces the pending photo (one live row)
    const r2 = await enrolFace(db, k.deps, e.who, { staff_ref: e.staff_ref, selfie_media_ref: randomUUID() });
    expect(r2).toMatchObject({ ok: true, value: { status: 'awaiting_reviewer' } });
    expect((await db.query('select state from face_template where staff_ref = $1 order by state', [e.staff_ref])).rows.map((x: any) => x.state)).toEqual([F.enrolling, F.superseded]);
    // the worker cannot accept their own photo; with nothing pending there is nothing to accept
    expect(await acceptFaceReference(db, k.deps, actor('owner', e.staff_ref), e.case_id, undefined)).toMatchObject({ ok: false, code: 'self_action', status: 403 });
    const before = (await db.query('select gate_result from onboarding_case where case_id = $1', [e.case_id])).rows[0].gate_result;
    const acc = await acceptFaceReference(db, k.deps, rev, e.case_id, undefined);
    expect(acc).toMatchObject({ ok: true, value: { state: F.active, gate: { met: true, missing: [] } } });
    expect(JSON.stringify(before)).toContain('face_template');
    const after = (await db.query('select state, gate_result from onboarding_case where case_id = $1', [e.case_id])).rows[0];
    expect(after.state).toBe(C.gate_met); expect(JSON.stringify(after.gate_result)).not.toContain('face_template');
    expect((await staffOf(e.staff_ref)).state).toBe(S.active);
    expect(await acceptFaceReference(db, k.deps, rev, e.case_id, undefined)).toMatchObject({ ok: false, code: 'no_pending_photo', status: 409 });
    // who and when sit in the audit row of the move, with the honest words
    const a = k.audit.find((x) => x.entity_type === 26 && x.to_state === F.active && x.actor_id === rev.id)!;
    expect(a).toMatchObject({ actor_id: rev.id, actor_role: 'ops_head' }); expect(a.reason_text).toMatch(/no face vendor/); expect(typeof a.at).toBe('string');
    // the reference is not a vendor template: it is exposed as active with the manual marker, and a retake is refused while it stands
    expect(await activeFaceTemplate(db, e.staff_ref)).toMatchObject({ template_ref: 'manual-no-vendor' });
    expect(await enrolFace(db, k.deps, e.who, { staff_ref: e.staff_ref, selfie_media_ref: randomUUID() })).toMatchObject({ ok: false, code: 'face_reference_exists', status: 409 });
    // suspended, a reference can be replaced by a retake (a wrongly accepted photo is not stuck for ever); the retake waits for a reviewer
    await setFaceState(db, k.deps, rev, e.staff_ref, 'suspend', 'wrong photo');
    expect(await enrolFace(db, k.deps, e.who, { staff_ref: e.staff_ref, selfie_media_ref: randomUUID() })).toMatchObject({ ok: true, value: { status: 'awaiting_reviewer' } });
    expect(await acceptFaceReference(db, k.deps, rev, e.case_id, undefined)).toMatchObject({ ok: true, value: { state: F.active } });
    // suspend and reinstate go through the same refresh (a case already at gate_met keeps its state: only an open case is re-run)
    expect((await setFaceState(db, k.deps, rev, e.staff_ref, 'suspend', 'checked in person'))).toMatchObject({ ok: true, value: { state: F.suspended } });
    expect((await setFaceState(db, k.deps, rev, e.staff_ref, 'reinstate', 'checked in person'))).toMatchObject({ ok: true, value: { state: F.active } });
    // a vendor wired later: its template replaces the manual reference, nothing is undone
    const kv = scripted({ face: () => ({ status: 'enrolled', template_ref: 'v-1', quality: 9000 }) });
    expect(await enrolFace(db, kv.deps, e.who, { staff_ref: e.staff_ref, selfie_media_ref: randomUUID() })).toMatchObject({ ok: true, value: { status: 'enrolled' } });
    expect(await activeFaceTemplate(db, e.staff_ref)).toMatchObject({ template_ref: 'v-1' });
  }));
  it('a second open case for one staff is refused by the database (23505)', inTx(async () => {
    const k = scripted(); const e = await enrolled(k);
    expect(await errCode(db, `insert into onboarding_case (case_id, staff_ref, enrolled_by, enrolled_via, created_at, created_by, state) values ($1, $2, $2, 1, now(), $2, $3)`,
      [randomUUID(), e.staff_ref, C.collecting])).toBe('23505');
  }));
  it('fo_onboarding writes only its five tables and deletes nothing', inTx(async () => {
    const priv = async (t: string, p: string) => (await db.query('select has_table_privilege($1, $2, $3) as ok', ['fo_onboarding', t, p])).rows[0].ok;
    for (const t of ['onboarding_case', 'document', 'kyc_check', 'face_template', 'kyc_identifier']) {
      expect(await priv(t, 'INSERT')).toBe(true);
      expect(await priv(t, 'DELETE')).toBe(false);
    }
    for (const t of ['staff', 'role', 'consent_record']) expect(await priv(t, 'INSERT')).toBe(false);
  }));
});
