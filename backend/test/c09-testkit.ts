// Test only. Fake ports and a call() helper for the C09 route tests. Never imported by src.
import { vi } from 'vitest';
import { buildRoutes } from '../src/api/handlers';
import { makeDispatcher, type ApiReq, type ApiRes } from '../src/api/http';
import type { Ports, RouteExtras, Session, Tx } from '../src/api/ports';
import { CORRECTION_STATE, DAY_CLOSE_STATE, EXCEPTION_ITEM_STATE, MEDIA_ITEM_STATE } from '../src/shared/state-codes';
import type { Scope } from '../src/shared/wire';

const U = (hex: string) => `00000000-0000-4000-8000-${hex.padStart(12, '0')}`;
export const W = U('1');      // worker
export const SUP = U('2');    // supervisor
export const OPS = U('3');    // ops head
export const DEV = U('d1');
export const BR = U('a1');    // branch in the supervisor's scope
export const BR2 = U('a2');
export const POST = U('b1');  // post in BR
export const POST2 = U('b2'); // post in BR2
export const SCH = U('c5');
export const EXC = U('e1');
export const COR = U('c1');
export const DC = U('d2');
export const KEY = U('f1');
export const KEY2 = U('f2');
export const ASG = U('a5');   // an assignment at POST

const TOKENS: Record<string, Session> = {
  'Bearer worker': { staff_ref: W, role: 'field_worker', device_ref: DEV },
  'Bearer sup': { staff_ref: SUP, role: 'supervisor', device_ref: DEV },
  'Bearer ops': { staff_ref: OPS, role: 'ops_head', device_ref: null },
};
export const SUP_SCOPE: Scope = { all: false, branch_refs: [BR], post_refs: [] };
const POST_BRANCH: Record<string, string> = { [POST]: BR, [POST2]: BR2 };
const STAFF_PLACES: Record<string, { branch_refs: string[]; post_refs: string[] }> = {
  [W]: { branch_refs: [BR], post_refs: [POST] }, [SUP]: { branch_refs: [BR], post_refs: [] }, [OPS]: { branch_refs: [BR2], post_refs: [] },
};
export const LIMITS = { json_bytes: 1_000_000, media_bytes: 1_000_000, heartbeat_s: 15 };

/** Fake C03 and C07 bindings for the routes buildRoutes takes as its third argument. Each answers 200 {} unless a test overrides it. */
export function fakeExtras(): RouteExtras {
  const h = () => vi.fn(async () => ({ status: 200, body: {} }));
  return {
    identity: {
      signIn: h(), setPassword: h(), activate: h(), unlock: h(), signOut: h(), pinReset: h(), deviceReset: h(),
      createAdmin: h(), setAdminRole: h(), setAdminScope: h(), endAdmin: h(), resetWebSignIn: h(), unlockWebSignIn: h(),
    },
    dayLedger: { rangeMax: 62, correctionReasons: vi.fn(async () => []), syncConflicts: vi.fn(async () => []), dayMarksFor: vi.fn(async () => []) },
  };
}

export function makeKit(over: Partial<Ports> = {}, x: RouteExtras = fakeExtras()) {
  const store = new Map<string, { request_hash: Buffer; response_status: number; response_body: unknown }>();
  const queries: string[] = [];
  const txKinds: string[] = [];
  const commits: string[] = [];
  const feedOff = vi.fn();
  const ports = {
    now: () => '2026-11-12T03:30:00Z',
    authenticate: async (h: string | undefined) => (h ? TOKENS[h] ?? null : null),
    scopeFor: async (s: Session): Promise<Scope> => (s.role === 'supervisor' ? SUP_SCOPE : { all: true }),
    canReopen: vi.fn(async () => false),
    places: {
      postBranch: vi.fn(async (_t: Tx, post: string) => (POST_BRANCH[post] ? { branch_ref: POST_BRANCH[post]! } : null)),
      staffPlaces: vi.fn(async (_t: Tx, s: string) => STAFF_PLACES[s] ?? null),
    },
    withTx: async <T>(kind: string, fn: (tx: Tx) => Promise<T>): Promise<T> => {
      txKinds.push(kind);
      const pending = new Map<string, { request_hash: Buffer; response_status: number; response_body: unknown }>();
      const tx: Tx = {
        query: async (sql: string, params: unknown[] = []) => {
          queries.push(sql);
          if (sql.startsWith('select request_hash')) {
            const r = store.get(`${params[0]}:${params[1]}`);
            return { rows: r ? [r] : [] } as any;
          }
          if (sql.startsWith('insert into api_idempotency')) {
            pending.set(`${params[0]}:${params[1]}`, { request_hash: params[3] as Buffer, response_status: params[4] as number, response_body: JSON.parse(params[5] as string) });
          }
          return { rows: [] };
        },
      };
      const r = await fn(tx);            // a throw skips the commit below: that is the rollback
      for (const [k, v] of pending) store.set(k, v);
      commits.push(kind);
      return r;
    },
    today: vi.fn(async () => ({ server_now: '2026-11-12T03:30:00Z' }) as any),
    sync: vi.fn(async () => ({ server_now: '2026-11-12T03:30:00Z', results: [], ack_through_seq: 0, media_needed: [] })),
    media: { store: vi.fn(async (a: any) => ({ media_id: a.media_id, state: MEDIA_ITEM_STATE.stored, stored_sha256: a.sha256, matches: true })) },
    coverage: vi.fn(async () => ({ status: 'short', required: 2, onduty: 1, expected: 2, pending_approval: 0, short: 1, by_role: [], on_break: 1, not_applicable_roles: [] })),
    corrections: {
      get: vi.fn(async () => null as any),
      create: vi.fn(async (_t: Tx, _a: any, c: any) => ({ correction_id: COR, state: CORRECTION_STATE.requested, ...c }) as any),
      decide: vi.fn(async () => ({ correction: { state: CORRECTION_STATE.approved } }) as any),
    },
    exceptions: {
      list: vi.fn(async () => ({ ok: true, body: { items: [], next_cursor: null } })),
      detail: vi.fn(async () => ({ ok: false, status: 404, code: 'not_found', message: 'not found' })),
      resolve: vi.fn(async () => ({ ok: true, body: { exception: { exception_id: EXC, state: EXCEPTION_ITEM_STATE.resolved, resolution: null } } })),
    },
    dayClose: {
      get: vi.fn(async () => null as any),
      preview: vi.fn(async () => ({ counts: { present: 1, absent: 0, leave: 0, ot_flagged: 0 }, open_exceptions: [], day_close: null })),
      close: vi.fn(async () => ({ day_close: { state: DAY_CLOSE_STATE.closed }, counts: { present: 1, absent: 0, leave: 0, ot_flagged: 0 } }) as any),
      reopen: vi.fn(async () => ({ previous: { state: DAY_CLOSE_STATE.reopened }, current: { state: DAY_CLOSE_STATE.open } }) as any),
    },
    roster: {
      get: vi.fn(async (_t: Tx, id: string) => (id === ASG ? { assignment_ref: ASG, staff_ref: W, post_ref: POST, branch_ref: BR, state: 1802 } : null) as any),
      assign: vi.fn(async () => ({ assignment_ref: ASG, state: 1802, ended: [] })),
      end: vi.fn(async () => ({ assignment_ref: ASG, state: 1802, valid_to: '2026-11-20' })),
    },
    feed: { subscribe: vi.fn(() => feedOff) },
    ...over,
  } as unknown as Ports;
  const onError = vi.fn();
  const dispatch = makeDispatcher(ports, buildRoutes(ports, LIMITS, x), LIMITS, onError);
  async function call(method: string, path: string, o: { token?: string; key?: string; body?: unknown; raw?: Buffer; query?: Record<string, string>; headers?: Record<string, string> } = {}): Promise<ApiRes & { status: number; body?: any }> {
    const headers: Record<string, string | undefined> = { authorization: o.token, 'idempotency-key': o.key, ...o.headers };
    const buf = o.raw ?? (o.body === undefined ? Buffer.alloc(0) : Buffer.from(typeof o.body === 'string' ? o.body : JSON.stringify(o.body)));
    const req: ApiReq = { method, path, query: new URLSearchParams(o.query), headers, readBody: async () => buf };
    return (await dispatch(req)) as any;
  }
  // any: tests call .mockResolvedValue on the vi.fn members.
  return { ports: ports as any, x: x as any, call, onError, queries, txKinds, commits, feedOff, store };
}
