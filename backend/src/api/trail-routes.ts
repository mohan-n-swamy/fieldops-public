// Location trail routes (R10, D-LOC, 0010): E122 the phone sends points, E123 a supervisor reads one person's day (audited), E124 the worker reads what is recorded about them today, E130 a supervisor reads the day's movement summary (audited).
// The last known point per on-duty person rides E42 and E101 (commandcenter, board-reads), not a route of its own.
import { appendAudit } from '../modules/platform';
import { anyInScope as _any, inScope, isInstant, isLocalDate, isObj, isUuid } from './rules';
import { ingestPoints, movementForDay, ownTrailToday, trailForDay, TRAIL_BATCH_MAX, type PointIn, type RaiseExit } from '../modules/attendance';
import { AUDIT_REASON, CONSENT_RECORD_STATE } from '../shared/state-codes';
import { autoClear, dayledgerDeps, raise } from '../modules/dayledger';
import { intSettingAt, orgOfStaff, trailSettings } from '../wiring/settings';
import { asOwner } from './bind';
import { ApiError, type AnyRoute, type Ctx } from './http';
import type { Ports } from './ports';
import { body, ok, notFound, v } from './admin-routes';

export function buildTrailRoutes(ports: Ports): AnyRoute[] {
  const stamp = { tx: 'attendance' as const, idempotent: false, deviceOnly: true, body: 'json' as const };
  const settingsOf = (c: Ctx, staff_ref: string, at: string) => trailSettings(c.tx, staff_ref, at);
  // an ended exit is closed by the day ledger's own move, as the system (the trail module does not write exception_item)
  const close = asOwner('dayledger', (tx, id: string, at: string) => autoClear(tx, { ...dayledgerDeps, now: () => new Date(at) }, id, 'back in the post area, on a break, or checked out'));
  // a new exit is raised by the day ledger's own door too: audit creation row, due time and feed row come from one place
  const open: RaiseExit = asOwner('dayledger', (tx: Parameters<RaiseExit>[0], a: Parameters<RaiseExit>[1]) => raise(tx, dayledgerDeps, { ...a, schedule_ref: null }));
  return [
    // E122: a batch of points. Idempotent per device and recorded_at (a resend stores nothing twice). The server refuses a point with a reason code and counts it; it never stores a refused point.
    { ...stamp, id: 'E122', method: 'POST', pattern: '/v1/me/location', run: async (c) => {
        const b = body(c.body);
        if (!Array.isArray(b.points) || b.points.length === 0) throw v('points', 'points must be a non-empty list');
        if (b.points.length > TRAIL_BATCH_MAX) throw new ApiError(413, 'batch_too_large', `at most ${TRAIL_BATCH_MAX} points in one batch`, { max: TRAIL_BATCH_MAX });
        if (!b.points.every(isObj)) throw v('points', 'every point must be an object');
        const sent = b.device_sent_at;
        if (sent !== undefined && sent !== null && !isInstant(sent)) throw v('device_sent_at', 'device_sent_at must be an RFC 3339 UTC instant');
        const now = ports.now();
        const r = await ingestPoints(c.tx, { staff_ref: c.session.staff_ref, device_ref: c.session.device_ref!, device_sent_at: (sent as string | undefined) ?? null, now,
          settings: await settingsOf(c, c.session.staff_ref, now), points: b.points as unknown as PointIn[],
          close, open });
        return ok(r);
      } },
    // E123: one person's points for one local work date. Surveillance data: each read is an audit row (no coordinate in it).
    { tx: 'identity' as const, idempotent: false, deviceOnly: false, body: 'none' as const, id: 'E123', method: 'GET', pattern: '/v1/staff/:staff_ref/location-trail', run: async (c) => {
        const staff_ref = c.params.staff_ref;
        const date = c.query.get('date');
        if (!isUuid(staff_ref)) throw notFound();
        if (!isLocalDate(date)) throw v('date', 'date must be YYYY-MM-DD');
        const places = await ports.places.staffPlaces(c.tx, staff_ref);
        if (!c.scope.all && !(places && _any(c.scope, places))) throw notFound();
        if (!(await c.tx.query('select 1 from staff where staff_id = $1', [staff_ref])).rows.length) throw notFound();
        // a person who moved between branches: a supervisor sees only the points taken inside their own scope
        const now = ports.now(), set = await settingsOf(c, staff_ref, now);
        if (set.retention_days === null) throw new ApiError(422, 'setting_missing', 'retention_location_trail_days is not set', { key: 'retention_location_trail_days' });   // no window, no trail
        const since = new Date(Date.parse(now) - set.retention_days * 86_400_000).toISOString();   // older points are never served, whether or not the retention job has run
        const points = (await trailForDay(c.tx, staff_ref, date, since)).filter((p) => c.scope.all || inScope(c.scope, { branch_ref: p.branch_ref!, post_ref: p.post_ref! })).map(({ branch_ref: _b, post_ref: _p, ...rest }) => rest);
        await appendAudit(c.tx, { entity_type: 11, entity_id: staff_ref, actor_id: c.act.actor, actor_role: c.act.actor_role, via: 'location-trail', reason_code: AUDIT_REASON.other,
          reason_text: `read location trail of ${date} (${points.length} points)`, at: ports.now() });
        return ok({ staff_ref, work_date: date, count: points.length, points });
      } },
    // E130: one person's day in numbers: first and last point, time inside, outside and with no location, distance, exits, breaks. Same scope, audit and retention cut as E123.
    { tx: 'identity' as const, idempotent: false, deviceOnly: false, body: 'none' as const, id: 'E130', method: 'GET', pattern: '/v1/staff/:staff_ref/movement', run: async (c) => {
        const staff_ref = c.params.staff_ref;
        const date = c.query.get('date');
        if (!isUuid(staff_ref)) throw notFound();
        if (!isLocalDate(date)) throw v('date', 'date must be YYYY-MM-DD');
        const places = await ports.places.staffPlaces(c.tx, staff_ref);
        if (!c.scope.all && !(places && _any(c.scope, places))) throw notFound();
        if (!(await c.tx.query('select 1 from staff where staff_id = $1', [staff_ref])).rows.length) throw notFound();
        const now = ports.now(), set = await settingsOf(c, staff_ref, now);
        if (set.stale_after_min == null) throw new ApiError(422, 'setting_missing', 'location_stale_after_min is not set', { key: 'location_stale_after_min' });   // a gap cannot be told without it
        const r = await movementForDay(c.tx, { staff_ref, work_date: date, now, retention_days: set.retention_days, stale_after_min: set.stale_after_min, out_points: set.out_points,
          geo_tolerance_m: set.geo_tolerance_m, visible: (s) => c.scope.all || inScope(c.scope, s) });
        await appendAudit(c.tx, { entity_type: 11, entity_id: staff_ref, actor_id: c.act.actor, actor_role: c.act.actor_role, via: 'location-movement', reason_code: AUDIT_REASON.other,
          reason_text: `read movement summary of ${date} (${r.points} points)`, at: now });
        return ok(r);
      } },
    // E124: the worker's own view. What is recorded about my location today: how many points, the first and the last.
    { tx: 'read' as const, idempotent: false, deviceOnly: true, body: 'none' as const, id: 'E124', method: 'GET', pattern: '/v1/me/location', run: async (c) => {
        const now = ports.now();
        const tz = (await c.tx.query<{ tz: string }>('select default_time_zone as tz from org limit 1')).rows[0]?.tz ?? 'UTC';
        const since = (await c.tx.query<{ s: Date }>(`select (($1::timestamptz at time zone $2)::date::timestamp at time zone $2) as s`, [now, tz])).rows[0]!.s.toISOString();
        const org_ref = await orgOfStaff(c.tx, c.session.staff_ref);
        const retention_days = await intSettingAt(c.tx, { key: 'retention_location_trail_days', at: now, org_ref });
        const consent = (await c.tx.query(`select 1 from consent_record where staff_ref = $1 and purpose = 4 and state = ${CONSENT_RECORD_STATE.granted} and decision = 1 and (expires_at is null or expires_at > $2::timestamptz)`, [c.session.staff_ref, now])).rows.length > 0;
        return ok({ as_of: now, since, ...(await ownTrailToday(c.tx, c.session.staff_ref, since)), retention_days, consent, recording: consent && retention_days !== null });
      } },
  ];
}
