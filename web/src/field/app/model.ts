// Pure phone rules (A1): which screen opens, which tabs a role gets, the PIN rules, and what FA-01 binds.
// No Expo, no React Native, no clock read, so vitest runs it as is.
import { DIRECTION } from '@backend/shared/state-codes';
import type { ApiRole, Instant, TodayResponse } from '@backend/shared/wire';
import type { Direction } from '@backend/shared/attendance-event';
import type { SyncStatus, TodayView } from '../checkin';

// ---- first run, then tabs (design/v2 METHOD section 6, decided 2026-11-11) ----
export type RootRoute = 'activate' | 'consent' | 'field_tabs' | 'supervisor_tabs';
export interface BootFacts { signed_in: boolean; role: ApiRole | null; consent_due: boolean }

/** Activation (FA-05: number, code and PIN together, E01), then consent (FA-04) while face or location is undecided, then the tabs. */
export function rootRoute(f: BootFacts): RootRoute {
  if (!f.signed_in || f.role === null) return 'activate';
  if (f.consent_due) return 'consent';
  return f.role === 'field_worker' ? 'field_tabs' : 'supervisor_tabs';
}

export interface Tab { id: string; label: string; icon: string; design: string | null }
// Labels and icon names copied from the TABS arrays in FA-01-today.html and SUP-01-coverage.html. design = the screen file, or null.
export const FIELD_TABS: readonly Tab[] = [
  { id: 'today', label: 'Today', icon: 'house', design: 'FA-01-today.html' },
  { id: 'tasks', label: 'Tasks', icon: 'list-checks', design: null },
  { id: 'leave', label: 'Leave', icon: 'calendar-days', design: null },
  { id: 'hours', label: 'Hours', icon: 'clock', design: 'FA-03-my-attendance.html' },
];
export const SUPERVISOR_TABS: readonly Tab[] = [
  { id: 'coverage', label: 'Coverage', icon: 'users', design: 'SUP-01-coverage.html' },
  { id: 'exceptions', label: 'Exceptions', icon: 'circle-alert', design: 'SUP-02-exception-queue.html' },
  { id: 'approvals', label: 'Approvals', icon: 'clipboard-check', design: null },
  { id: 'team', label: 'Team', icon: 'id-card', design: null },
];
/** A field worker gets the field tabs. Supervisor, ops head and owner get the supervisor tabs. */
export const tabsFor = (role: ApiRole): readonly Tab[] => (role === 'field_worker' ? FIELD_TABS : SUPERVISOR_TABS);

/** Only a field worker punches. An owner, ops head or supervisor phone enrols staff and decides exceptions; the worker needs a phone of their own. */
export const canPunch = (role: ApiRole): boolean => role === 'field_worker';
export const CANNOT_PUNCH = 'This phone enrols staff and decides exceptions. It cannot check in, take a break or check out. The worker needs a phone of their own, activated with their own code.';

// ---- PIN rules (FA-05 "PIN rules" card). Length comes from the pin_length setting in force, never from code. ----
export type PinProblem = 'length' | 'not_digits' | 'same_digit' | 'straight_run' | 'mismatch';
export function pinProblems(pin: string, again: string, length: number): PinProblem[] {
  const out: PinProblem[] = [];
  if (pin.length !== length) out.push('length');
  if (!/^\d*$/.test(pin)) out.push('not_digits');
  if (pin.length > 1 && /^(\d)\1*$/.test(pin)) out.push('same_digit');
  const d = [...pin].map(Number);
  const step = (s: number) => d.length > 1 && d.every((x, i) => i === 0 || x === d[i - 1]! + s);
  if (/^\d+$/.test(pin) && (step(1) || step(-1))) out.push('straight_run');
  if (pin !== again) out.push('mismatch');
  return out;
}

// ---- FA-01 Today (FA-01-today.html, FA-01-today-on-duty.html) ----
export interface TodayScreen {
  mode: 'blocked' | 'off' | 'on_duty' | 'on_break';
  blocked: TodayView['blocked'];
  shift: { branch: string; post: string; work_date: string; planned_start: Instant; planned_end: Instant; radius_m: number } | null;
  since: Instant | null;                        // check-in instant while on duty: local row, else E05 open_interval
  break_started_at: Instant | null;             // on break: the open break
  primary: Direction | null;                    // main button: 1 Check in, 2 Check out, 4 End break
  secondary: Direction | null;                  // 3 Start break, only while on duty
  pin_locked: boolean;                          // buttons are off: a locked PIN waits for an ops reset (FA-05)
  readiness: { face: 'granted' | 'declined' | 'needs_consent'; network: 'online' | 'offline' };
  sync: { headline: SyncStatus['headline']; waiting: number };
}

export function todayScreen(view: TodayView, today: TodayResponse, status: SyncStatus,
  f: { pin_locked: boolean; online: boolean; face_consent: 'granted' | 'declined' | 'none'; checked_in_at: Instant | null }): TodayScreen {
  const s = view.shift;
  const face = f.face_consent === 'none' ? 'needs_consent' : f.face_consent;   // D-FACE: staff.face_required is ignored, every field role is face-checked
  const off = f.pin_locked || view.blocked !== null;
  return {
    mode: view.blocked !== null ? 'blocked' : view.duty,
    blocked: view.blocked,
    shift: s ? { branch: s.branch.name, post: s.post.name, work_date: s.work_date, planned_start: s.planned_start, planned_end: s.planned_end, radius_m: s.post.fence.radius_m } : null,
    since: view.duty === 'off' ? null : f.checked_in_at ?? today.open_interval?.effective_at ?? null,
    break_started_at: view.open_break?.started_at ?? null,
    primary: off ? null : view.next_direction,
    secondary: off ? null : view.break_direction,
    pin_locked: f.pin_locked,
    readiness: { face, network: f.online ? 'online' : 'offline' },
    sync: { headline: status.headline, waiting: status.counts.pending + status.counts.inflight + status.media.waiting },
  };
}

/** A check in or check out opens the capture step (FA-02). A break punch takes no selfie, so it runs from Today. */
export const opensCapture = (d: Direction): boolean => d === DIRECTION.in || d === DIRECTION.out;
