import { ROLE_STATE } from '../../shared/state-codes';

const LIVE = [ROLE_STATE.active, ROLE_STATE.closed_to_new, ROLE_STATE.superseded].join(', ');
/**
 * SQL for the role version in force: a `left join lateral ... cur on true` giving the newest live version of the role key of alias `r` (columns: role_id and `cols`), of the same
 * kind (field or web; a version that turns one into the other is not followed). Read it as coalesce(cur.role_type, r.role_type).
 * asOf: a SQL expression such as '$2::timestamptz': only versions published by then, i.e. the role the person had at that moment (a punch, a correction). null: the newest version now.
 * Two rules existed in four copies and both are kept as they were: identity and attendance use asOf; coverage (its comment says why: rows need no re-saving) and the shift report use now.
 * Only coverage has a written reason; for the report over a past date, using today's version has no stated reason, so a re-published role changes an old report. Not decided here: the owner's call.
 */
export function roleVersionInForce(cols: string[], asOf: string | null, r = 'r'): string {
  return `left join lateral (select c.role_id, ${cols.map((x) => `c.${x}`).join(', ')} from role c where c.role_key = ${r}.role_key and c.state in (${LIVE})${asOf ? ` and c.created_at <= ${asOf}` : ''}
                               and (c.role_type is null) = (${r}.role_type is null) order by c.version desc limit 1) cur on true`;
}
