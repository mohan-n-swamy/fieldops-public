import type { ApiRole } from '@backend/shared/wire';
import type { NavGroup } from '@/ui';
import { SCREENS } from './routes';

/** Rail groups and order, decided in design/v2/METHOD.md section 6 (copied from CC-01). `to` is the hash route.
 *  Items whose screen is not in S1 (no route yet) go to /not-built/<id>. */
interface Item { id: string; label: string; icon: string; to: string; roles: ApiRole[] }
const bySid = (sid: string) => SCREENS.find(s => s.id === sid)!;
const scr = (sid: string, id: string, icon: string, label?: string): Item => { const s = bySid(sid); return { id, label: label ?? s.title, icon, to: s.path, roles: s.roles }; };
const OPS: ApiRole[] = ['owner', 'ops_head'];
const later = (id: string, label: string, icon: string, roles: ApiRole[] = OPS): Item => ({ id, label, icon, to: '/not-built/' + id, roles });
const rep = (id: string, kind: string, label: string, icon: string): Item => ({ id, label, icon, to: '/reports?kind=' + kind, roles: OPS });

export const NAV_ALL: Array<{ label: string; items: Item[] }> = [
  { label: 'Live', items: [scr('CC-01', 'cc01', 'layout-dashboard'), scr('CC-02', 'cc02', 'map'), scr('CC-04', 'cc04', 'list'), later('cc03', 'Analytics', 'chart-line')] },
  { label: 'Workforce', items: [scr('ADM-03', 'adm03', 'users'), scr('ADM-04', 'adm04', 'user-round-cog'), scr('SUP-03', 'sup03', 'clock'), scr('ADM-05', 'adm05', 'user-plus'), scr('ADM-06', 'adm06', 'calendar'), scr('ADM-07', 'adm07', 'clipboard-list'), later('adm08', 'Tasks', 'list-checks')] },
  { label: 'Exceptions', items: [scr('SUP-02', 'sup02', 'circle-alert'), scr('ADM-14', 'adm14', 'clipboard-check'), scr('ADM-16', 'adm16', 'calendar-check')] },
  { label: 'Attendance and leave', items: [rep('rep02', 'attendance', 'Attendance', 'calendar-days'), rep('rep03', 'overtime', 'Overtime', 'alarm-clock'), rep('rep05', 'absence', 'Absence', 'user-minus'), rep('rep04', 'shift', 'Shift report', 'chart-column'), later('lv01', 'Leave', 'calendar-x')] },
  { label: 'Sites', items: [scr('ADM-09', 'adm09', 'building-2'), scr('ADM-10', 'adm10', 'map-pin'), later('adm12', 'Inventory', 'archive')] },
  { label: 'Reports and settings', items: [scr('REP-01', 'rep01', 'file-text'), scr('ADM-11', 'adm11', 'shield'), scr('ADM-13', 'adm13', 'settings'), scr('ADM-19', 'adm19', 'lock')] },
];

/** The rail for a role. A null role (server has no /v1/me yet) gets the supervisor rail: the narrowest, so nothing is shown that the server would refuse. */
export function navFor(role: ApiRole | null): { groups: NavGroup[]; to: Record<string, string> } {
  const r: ApiRole = role ?? 'supervisor';
  const to: Record<string, string> = {};
  const groups = NAV_ALL.map(g => ({ label: g.label, items: g.items.filter(i => i.roles.includes(r)).map(i => { to[i.id] = i.to; return { id: i.id, label: i.label, icon: i.icon }; }) })).filter(g => g.items.length);
  return { groups, to };
}
