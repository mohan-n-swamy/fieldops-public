// Keyset paging for every list a web table reads: `?limit=&cursor=` in, `{ items, next_cursor }` out (the E16 shape).
// The cursor is opaque to the client: base64url of [sort key as text, id]. A bad cursor is 422 bad_cursor.
import type { Page, Scope } from '../shared/wire';
import type { Tx } from './ports';
import { ApiError } from './http';
import { isUuid } from './rules';

export const PAGE = { default: 50, max: 200 } as const;   // an engineering limit, not a business setting

export interface PageArgs { limit: number; cursor: [string, string] | null }
export function pageArgs(q: URLSearchParams): PageArgs {
  const l = q.get('limit');
  const limit = l === null ? PAGE.default : Number(l);
  if (!Number.isInteger(limit) || limit < 1 || limit > PAGE.max) throw new ApiError(422, 'validation_failed', `limit must be 1 to ${PAGE.max}`, { field: 'limit' });
  const c = q.get('cursor');
  if (!c) return { limit, cursor: null };
  try {
    const v = JSON.parse(Buffer.from(c, 'base64url').toString('utf8'));
    if (Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && isUuid(v[1])) return { limit, cursor: [v[0], v[1]] };
  } catch { /* fall through */ }
  throw new ApiError(422, 'bad_cursor', 'cursor is not one this server gave', { field: 'cursor' });
}

export interface PagedSql {
  select: string;            // columns; may use aliases of `from`
  from: string;
  where: string[];           // AND-ed; use $1.. for params
  params: unknown[];
  key: string;               // sort expression, unique together with id
  keyType: string;           // SQL type the key is cast to when it comes back in a cursor
  id: string;                // uuid expression
  desc?: boolean;
}
/** One keyset page. Rows come back as the select gives them; the helper adds nothing to them. */
export async function paged<T>(tx: Tx, a: PagedSql, p: PageArgs, map?: (r: any) => T): Promise<Page<T>> {
  const params = [...a.params];
  const where = [...a.where];
  if (p.cursor) {
    params.push(p.cursor[0], p.cursor[1]);
    where.push(`((${a.key}), ${a.id}) ${a.desc ? '<' : '>'} ($${params.length - 1}::${a.keyType}, $${params.length}::uuid)`);
  }
  const dir = a.desc ? 'desc' : 'asc';
  const r = await tx.query(`select ${a.select}, (${a.key})::text as _k, (${a.id})::text as _i from ${a.from} ${where.length ? 'where ' + where.join(' and ') : ''}
     order by ${a.key} ${dir}, ${a.id} ${dir} limit ${p.limit + 1}`, params);
  const more = r.rows.length > p.limit;
  const rows = more ? r.rows.slice(0, p.limit) : r.rows;
  const last = rows[rows.length - 1];
  const items = rows.map((x: any) => { const { _k, _i, ...rest } = x; return map ? map(rest) : (rest as T); });
  return { items, next_cursor: more && last ? Buffer.from(JSON.stringify([last._k, last._i])).toString('base64url') : null };
}

/** SQL for "this row is in the caller's scope" (rule 9 item 8). Pushes its params. `all` is true. */
export function scopeSql(scope: Scope, col: { branch?: string; post?: string }, params: unknown[]): string {
  if (scope.all) return 'true';
  const parts: string[] = [];
  if (col.branch) { params.push(scope.branch_refs); parts.push(`${col.branch} = any($${params.length}::uuid[])`); }
  if (col.post) { params.push(scope.post_refs); parts.push(`${col.post} = any($${params.length}::uuid[])`); }
  return parts.length ? `(${parts.join(' or ')})` : 'false';
}

/** A listed scope sees branch-kind reports of its branches and post-kind reports of its posts. */
export function reportScopeSql(scope: Scope, alias: string, params: unknown[]): string {
  if (scope.all) return 'true';
  params.push(scope.branch_refs, scope.post_refs);
  return `(${alias}.scope_kind = 2 and ${alias}.scope_ref = any($${params.length - 1}::uuid[])) or (${alias}.scope_kind = 3 and ${alias}.scope_ref = any($${params.length}::uuid[]))`;
}
