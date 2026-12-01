import { lazy, type ComponentType, type LazyExoticComponent } from 'react';
import type { ApiRole } from '@backend/shared/wire';

const OWNER: ApiRole[] = ['owner'];
const OPS: ApiRole[] = ['owner', 'ops_head'];
const SUP: ApiRole[] = ['owner', 'ops_head', 'supervisor'];

/** One row per screen. `id` is the design/v2 screen id. Roles follow lld 8.3 and backend ROUTE_ROLES (the server enforces; this only hides). */
export interface ScreenDef { id: string; path: string; title: string; roles: ApiRole[]; Comp: LazyExoticComponent<ComponentType> }
const S = (id: string, path: string, title: string, roles: ApiRole[], Comp: ScreenDef['Comp']): ScreenDef => ({ id, path, title, roles, Comp });

export const SCREENS: ScreenDef[] = [
  S('CC-01', '/live', 'Live board', SUP, lazy(() => import('@/screens/CC-01'))),
  S('CC-02', '/map', 'Live map', SUP, lazy(() => import('@/screens/CC-02'))),
  S('CC-04', '/events', 'Events log', SUP, lazy(() => import('@/screens/CC-04'))),
  S('SUP-01', '/coverage', 'Coverage', SUP, lazy(() => import('@/screens/SUP-01'))),
  S('SUP-02', '/exceptions', 'Exception queue', SUP, lazy(() => import('@/screens/SUP-02'))),
  S('SUP-04', '/staff-day/:staff_ref', 'Staff day', SUP, lazy(() => import('@/screens/SUP-04'))),
  S('SUP-03', '/current-shift', 'Current shift', SUP, lazy(() => import('@/screens/SUP-03'))),
  S('ADM-03', '/users', 'Users', OPS, lazy(() => import('@/screens/ADM-03'))),
  S('ADM-04', '/supervisors', 'Supervisors', OPS, lazy(() => import('@/screens/ADM-04'))),
  S('ADM-05', '/assignments', 'Assignments', SUP, lazy(() => import('@/screens/ADM-05'))),
  S('ADM-06', '/schedules', 'Schedules', OPS, lazy(() => import('@/screens/ADM-06'))),
  S('ADM-07', '/workforce-plan', 'Workforce plan', OPS, lazy(() => import('@/screens/ADM-07'))),
  S('ADM-09', '/branches', 'Branches and regions', OPS, lazy(() => import('@/screens/ADM-09'))),
  S('ADM-10', '/posts', 'Posts and geo-fence', OPS, lazy(() => import('@/screens/ADM-10'))),
  S('ADM-11', '/admins', 'Admins and roles', OPS, lazy(() => import('@/screens/ADM-11'))),
  S('ADM-13', '/settings', 'Settings', OWNER, lazy(() => import('@/screens/ADM-13'))),
  S('ADM-14', '/onboarding-review', 'Onboarding review', OPS, lazy(() => import('@/screens/ADM-14'))),
  S('ADM-16', '/day-close', 'Day close', OPS, lazy(() => import('@/screens/ADM-16'))),
  S('ADM-19', '/privacy', 'Privacy', OPS, lazy(() => import('@/screens/ADM-19'))),
  // REP-01 holds four kind views, picked by ?kind= (attendance, overtime, absence, shift). No kind = the report centre.
  S('REP-01', '/reports', 'Report centre', OPS, lazy(() => import('@/screens/REP-01'))),
];
export const HOME = '/live';
export const REPORT_KINDS = ['attendance', 'overtime', 'absence', 'shift'] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];
