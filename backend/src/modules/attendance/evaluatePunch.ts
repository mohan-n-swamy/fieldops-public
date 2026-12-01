// lld section 6, with the R9 changes (post replaces site, breaks, allow_any_site). A1: pure, no clock read, no model, no I/O.
import { check, distanceM } from '../../adapters/geo'; // C04 owns geo.ts (rule 9 item 3)
import { ASSIGNMENT_STATE, CHECK_REASON as R, DEVICE_STATE, DIRECTION, STAFF_STATE } from '../../shared/state-codes';
import type { CheckOut, EvalCtx, EventAB } from './types';

const TRUST = { ok: 1, low: 2, bad: 3 } as const;
const LIVE = { pass: 1, fail: 2, not_run: 3 } as const;

export function evaluatePunch(e: EventAB, ctx: EvalCtx): CheckOut {
  const reasons: number[] = [];
  const siteBound = e.role_type === 1;
  const isBreak = e.direction === DIRECTION.break_start || e.direction === DIRECTION.break_end;

  // 1
  if (ctx.staff.state !== STAFF_STATE.active) reasons.push(R.staff_not_active);
  // 2
  if (ctx.device?.state === DEVICE_STATE.flagged || e.integrity === 2) reasons.push(R.device_flagged);
  // 3. The fence is used only for a site-bound role. Mobile roles get trust, never inside.
  const fence = siteBound ? ctx.fence : null;
  const geo = check({
    fence, lat_e6: e.lat_e6, lng_e6: e.lng_e6, accuracy_m: e.accuracy_m, fixed_at: e.geo_fixed_at,
    mock_location: e.mock_location, integrity: e.integrity, prev: ctx.prev, at: e.effective_at,
  }, ctx.geoSettings);
  if (geo.trust === 'bad') {
    reasons.push(R.geo_bad_trust);
    if (geo.reasons.includes('missing')) reasons.push(R.geo_missing);
  }
  if (geo.trust === 'low') reasons.push(R.geo_low_trust);
  // A worker on break may step out of the circle: a break punch is never "outside" (decision B1, open for Mohan).
  if (siteBound && !isBreak && geo.inside === false) reasons.push(R.geo_outside);

  // 4 face. Not run for a break punch (decision B1). D-FACE (Mohan, 2026-11-12): every field role is face-checked. role.face_required, a declined
  // consent and fallback 4 (role_exempt) no longer excuse anyone; with the face vendor unwired (NEEDS_LIVE_WIRE) every face punch is held for a supervisor.
  let faceScore: number | null = null;
  let liveness: 1 | 2 | 3 = LIVE.not_run;
  let templateRef: string | null = null;
  if (!isBreak) {
    if (e.method === 2) {
      const f = ctx.face ?? { pass: false, score: null, liveness: 'not_run' as const, reason: 'unavailable' as const };
      faceScore = f.score;
      liveness = LIVE[f.liveness];
      templateRef = ctx.template?.template_ref ?? null;
      if (!f.pass) reasons.push(f.reason === 'no_template' || f.reason === 'unavailable' ? R.face_unavailable_required : R.face_fail); // below_threshold, liveness_fail, no_face
    } else if (e.fallback_reason === 1) {
      reasons.push(R.face_fail);
    } else {
      reasons.push(R.face_unavailable_required);   // fallback 0, 2, 3 (declined), 4 (exempt): no face was checked
    }
  }

  // 5
  if (e.clock_skew) reasons.push(R.clock_skew);

  // 6 off plan. Break punches follow the check-in that opened the day. allow_any_site switches the rule off.
  if (!isBreak && !ctx.allowAnySite) {
    const confirmed = ctx.assignments.filter(a => a.state === ASSIGNMENT_STATE.confirmed);
    if (siteBound) {
      if (!confirmed.some(a => a.schedule_ref === e.schedule_ref && a.post_ref === e.post_ref)) reasons.push(R.off_plan);
    } else if (!confirmed.some(a => a.post_ref === e.post_ref) && !(e.off_plan_reason ?? '').trim()) {
      reasons.push(R.off_plan);
    }
  }

  // 7. C04's GeoCheckOut is verbatim lld 5 and carries no distance; snapshot it with C04's distanceM (one earth radius).
  const distance = fence && e.lat_e6 !== null && e.lng_e6 !== null && !geo.reasons.includes('invalid_coordinates')
    ? distanceM(e.lat_e6, e.lng_e6, fence.center_lat_e6, fence.center_lng_e6) : null;
  return {
    geo_radius_m: fence ? fence.radius_m : null,
    geo_distance_m: distance,
    geo_inside: geo.inside,
    geo_trust: TRUST[geo.trust],
    face_score: faceScore, face_liveness: liveness, template_ref: templateRef,
    check_reasons: reasons, check_result: reasons.length ? 2 : 1,
  };
}
