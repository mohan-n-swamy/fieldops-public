// Permission summary for ADM-11, derived from the roles the server returns (E73). Each task is a group of permission keys (lld 8.3).
export const PERM_GROUPS: Array<{ what: string; keys: string[] }> = [
  { what: 'Grant roles and set scope', keys: ['E32'] },
  { what: 'Settings and integrations', keys: ['E36', 'E37'] },
  { what: 'Branches, posts, schedules and demand', keys: ['E24', 'E25', 'E26', 'E27'] },
  { what: 'Review and approve enrolment', keys: ['E13', 'E14', 'E15'] },
  { what: 'Reset a device or PIN', keys: ['E33', 'E34'] },
  { what: 'Day close and attendance export', keys: ['E20', 'E21', 'E23', 'E29'] },
  { what: 'Assign staff to posts', keys: ['E28'] },
  { what: 'Clear exceptions and decide corrections', keys: ['E16', 'E17', 'E18', 'E19'] },
  { what: 'Read history', keys: ['E30'] },
  { what: 'Assisted enrolment and consent', keys: ['E02', 'E03', 'E04', 'E10', 'E11'] },
  { what: 'Check in, own hours, raise a correction', keys: ['E05', 'E06', 'E08', 'E09'] },
];
/** One cell: 'All' when the role holds every key of the group, 'Own scope' for a supervisor, 'Self' for a field role, 'Some' for part, 'No' for none. */
export function permCell(role_key: string, held: string[] | undefined, keys: string[]): string {
  if (!held) return 'No';
  const n = keys.filter(k => held.includes(k)).length;
  if (n === 0) return 'No';
  if (n < keys.length) return 'Some';
  return role_key === 'supervisor' ? 'Own scope' : role_key === 'owner' || role_key === 'ops_head' ? 'All' : 'Self';
}

/** What each permission key lets a role do, in words (names from backend/ROUTES.md). A key not listed shows as it is. */
const PERM_WORD: Record<string, string> = {
  E01: 'Activate the phone app', E02: 'Read consent notices', E03: 'Record consent', E04: 'Start an enrolment', E05: "See today's shift", E06: 'Sync punches from the phone', E07: 'Upload photos',
  E08: 'See own hours', E09: 'Ask for a correction', E10: 'Upload enrolment papers', E11: 'Submit an enrolment', E12: 'Take the face photo', E13: 'List enrolments for review',
  E14: 'Approve, send back or reject an enrolment', E15: 'Override an old identity check', E16: 'List exceptions', E17: 'Open one exception', E18: 'Resolve an exception',
  E19: 'Decide a correction', E20: 'Read day close', E21: 'Close or reopen a day', E22: 'Day close follow-up and sync conflicts', E23: 'Export attendance', E24: 'Regions and branches', E25: 'Posts and fences',
  E26: 'Schedules', E27: 'Demand per post', E28: 'Assign staff to posts', E29: 'Download a report', E30: 'Read the audit history', E31: 'Sign in on the web', E32: 'Grant a role to a person',
  E33: 'Unbind a device', E34: 'Reset a PIN or issue an activation code', E35: "See a person's placement", E36: 'Read settings', E37: 'Change settings',
  'admin.manage': 'Manage admins', 'staff.manage': 'Manage staff records', 'day_close.reopen': 'Reopen a closed day',
};
export const permLabel = (k: string): string => (PERM_WORD[k] ? `${PERM_WORD[k]} (${k})` : k);
