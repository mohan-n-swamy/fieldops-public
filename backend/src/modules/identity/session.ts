// Sessions (C03): mint, check, end, revoke. A session row stores only sha256 of its bearer token (session.token_hash); the token
// goes back once, in the sign-in answer. Web: idle limit web_session_idle_min (owner default 720), bound at sign-in and slid on use.
// Phone: phone_session_days (owner default 30) from activation or PIN unlock, never slid; then the PIN is asked again.
import { randomUUID } from 'node:crypto';
import { AUDIT_REASON, ROLE_ASSIGNMENT_STATE as RA, SESSION_STATE as SS, STAFF_STATE as ST } from '../../shared/state-codes';
import type { Session } from '../../shared/wire';
import { LIVE_DEVICE, SESSION_MOVES, apiRoleOf, bearerToken, newLinkToken, tokenHash } from './rules';
import * as repo from './repo';
import type { By, Fail, Instant, Reason, Tx, Uuid } from './types';

export type Minted = { ok: true; session_token: string; expires_at: Instant };

/** One new session for `by.actor_id`, proved by `credential_ref`. device_ref null = a web session. */
export async function mintSession(tx: Tx, by: By, a: { device_ref: Uuid | null; credential_ref: Uuid }): Promise<Minted | Fail> {
  const web = a.device_ref === null;
  const n = await repo.settingInt(tx, web ? 'web_session_idle_min' : 'phone_session_days', by.at);
  if (n === null || n <= 0) return { ok: false, code: 'setting_missing' };
  const life_s = web ? n * 60 : n * 86_400;
  const token = newLinkToken();
  const session_id = randomUUID();
  const expires_at = new Date(Date.parse(by.at) + life_s * 1_000).toISOString();
  await tx.query(
    `insert into session (session_id, staff_ref, device_ref, credential_ref, token_hash, idle_s, last_seen_at, expires_at, created_at, created_by, state)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $7, $2, $9)`,
    [session_id, by.actor_id, a.device_ref, a.credential_ref, tokenHash(token), web ? life_s : null, by.at, expires_at, SS.active]);
  await repo.auditBorn(tx, by, session_id, SS.active, { code: AUDIT_REASON.system_rule, text: null });
  return { ok: true, session_token: token, expires_at };
}

/**
 * C09 Ports.authenticate (bound by C09 bindAuthenticate). Null = no usable session: no or malformed bearer, unknown token, signed out,
 * revoked, expired, staff suspended or ended, no role in force now, or (phone) the device no longer bound to this staff member.
 * The role is read on every call, so a role change counts at once. Returns the C14 Session C09 builds its Principal from.
 */
export async function authenticate(tx: Tx, authorization: string | undefined, at: Instant): Promise<Session | null> {
  const token = bearerToken(authorization);
  if (token === null) return null;
  const r = (await tx.query<{ session_id: Uuid; staff_ref: Uuid; device_ref: Uuid | null; role_key: string; touch: boolean }>(
    `select s.session_id, s.staff_ref, s.device_ref, r.role_key, s.last_seen_at < $2::timestamptz - interval '60 seconds' as touch
       from session s
       join staff st on st.staff_id = s.staff_ref
       join role_assignment ra on ra.staff_ref = s.staff_ref and ra.state = $4 and ra.valid_from <= $2 and (ra.valid_to is null or ra.valid_to > $2)
       join role r on r.role_id = ra.role_ref
       left join device d on d.device_id = s.device_ref
      where s.token_hash = $1 and s.state = $3 and s.expires_at > $2 and st.state <> all($5::int[])
        and (s.device_ref is null or (d.staff_ref = s.staff_ref and d.state = any($6::int[])))
      limit 1`,
    [tokenHash(token), at, SS.active, RA.active, [ST.suspended, ST.exited, ST.purged], LIVE_DEVICE])).rows[0];
  if (!r) return null;
  // shortcut: last_seen_at and the web idle window move at most once a minute (one write per session per minute, not per request),
  // so a web session may live up to 60 s past its idle limit. Upgrade: a per-request touch if that minute matters.
  if (r.touch) {
    await tx.query(
      `update session set last_seen_at = $2,
              expires_at = case when idle_s is null then expires_at else $2::timestamptz + make_interval(secs => idle_s) end
        where session_id = $1`, [r.session_id, at]);
  }
  return { staff_ref: r.staff_ref, role: apiRoleOf(r.role_key), device_ref: r.device_ref };
}

/** E52 sign-out: end the session of this bearer token (7301 to 7302). The person is the actor of the audit row. */
export async function signOut(tx: Tx, authorization: string | undefined, at: Instant): Promise<{ ok: true } | Fail> {
  const token = bearerToken(authorization);
  const s = token === null ? undefined : (await tx.query<{ session_id: Uuid; staff_ref: Uuid; role_key: string | null }>(
    `select s.session_id, s.staff_ref, (select r.role_key from role_assignment ra join role r on r.role_id = ra.role_ref
             where ra.staff_ref = s.staff_ref and ra.state = $3 limit 1) as role_key
       from session s where s.token_hash = $1 and s.state = $2`, [tokenHash(token), SS.active, RA.active])).rows[0];
  if (!s) return { ok: false, code: 'not_found' };
  const by: By = { actor_id: s.staff_ref, actor_role: s.role_key ? apiRoleOf(s.role_key) : 'system', via: 'E52', at };
  const m = await repo.moveState(tx, by, 'session', SESSION_MOVES, s.session_id, SS.signed_out, { code: AUDIT_REASON.system_rule, text: null });
  return m.ok ? { ok: true } : m;
}

/** Revoke every live session of a staff member (a credential reset, an ended admin row, a suspended or ended staff row). Returns how many.
 *  phoneOnly: only sessions bound to a phone (device_ref set). A new PIN code ends the phone's sessions; it must not sign the person out of the web console
 *  (an owner who issues a code for their own phone would lose the screen the code is shown on). */
export async function revokeSessions(tx: Tx, by: By, staff_ref: Uuid, reason: Reason, request_id: Uuid | null, phoneOnly = false): Promise<number> {
  const ids = (await tx.query<{ session_id: Uuid }>(
    'select session_id from session where staff_ref = $1 and state = $2 and ($3::boolean = false or device_ref is not null) order by session_id for update', [staff_ref, SS.active, phoneOnly])).rows;
  for (const x of ids) {
    const m = await repo.moveState(tx, by, 'session', SESSION_MOVES, x.session_id, SS.revoked, reason, request_id);
    if (!m.ok) throw new Error(`revokeSessions: ${m.code}`); // the row is locked above, so only a broken move table gets here
  }
  return ids.length;
}
