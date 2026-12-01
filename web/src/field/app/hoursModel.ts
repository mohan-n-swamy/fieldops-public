// Pure rules for FA-03 (A1): date ranges, mark words, the three summary numbers, the "Which punch" list and the one-line answer.
// No Expo, no clock read: the caller passes today as a local date (YYYY-MM-DD).
// shortcut: "today" is the phone's calendar date, not the branch's. They match for a worker on site; upgrade if E05 sends the branch date.
import type { HoursResponse, LocalDate, MeWeek } from '@backend/shared/wire';
import { CORRECTION_KIND, DIRECTION } from '@backend/shared/state-codes';

export type Period = 'this_week' | 'last_week' | 'month';
const DAY = 86_400_000;
const addDays = (d: LocalDate, n: number): LocalDate => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const weekday = (d: LocalDate) => (new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7;   // Monday 0

/** This week and last week run Monday to Sunday. Month runs from the 1st to today (the route takes 32 days at most). */
export function periodRange(p: Period, today: LocalDate): { from: LocalDate; to: LocalDate } {
  const monday = addDays(today, -weekday(today));
  if (p === 'this_week') return { from: monday, to: addDays(monday, 6) };
  if (p === 'last_week') return { from: addDays(monday, -7), to: addDays(monday, -1) };
  return { from: `${today.slice(0, 8)}01`, to: today };
}

// DAY_MARK words (state-codes) to what the mock shows.
const MARK: Record<string, { word: string; tone: 'success' | 'danger' | 'neutral' | 'info' | 'warning'; counts: boolean }> = {
  P: { word: 'Present', tone: 'success', counts: true }, H: { word: 'Half day', tone: 'warning', counts: true }, A: { word: 'Absent', tone: 'danger', counts: false },
  HOL: { word: 'Holiday', tone: 'neutral', counts: false }, CL: { word: 'Leave, casual', tone: 'neutral', counts: false }, SL: { word: 'Leave, sick', tone: 'neutral', counts: false },
  EL: { word: 'Leave, earned', tone: 'neutral', counts: false }, UL: { word: 'Leave, unpaid', tone: 'neutral', counts: false }, EM: { word: 'Leave, emergency', tone: 'neutral', counts: false },
  CO: { word: 'Comp off', tone: 'neutral', counts: false }, OS: { word: 'Other site', tone: 'info', counts: true }, WO: { word: 'Weekly off', tone: 'neutral', counts: false },
  UA: { word: 'Not scheduled', tone: 'neutral', counts: false }, FD: { word: 'Scheduled', tone: 'neutral', counts: false },
};
export const markInfo = (m: string | null) => (m ? MARK[m] ?? { word: m, tone: 'neutral' as const, counts: false } : null);

export type DayKind = 'future' | 'open' | 'missing_out' | 'done' | 'none';
/** What one row of "This week by day" says. open: today, checked in, no check-out yet. missing_out: an earlier day with a check-in and no check-out. */
export function dayKind(d: MeWeek['days'][number], today: LocalDate): DayKind {
  if (d.work_date > today) return 'future';
  if (d.first_in && !d.last_out) return d.work_date === today ? 'open' : 'missing_out';
  return d.first_in ? 'done' : 'none';
}

export function summarise(w: MeWeek, today: LocalDate) {
  const closed = w.days.filter(d => d.closed);
  const counted = w.days.filter(d => d.work_date <= today && markInfo(d.mark)?.counts);
  const planned = w.days.filter(d => d.work_date <= today && d.mark !== null && !['WO', 'HOL', 'UA', 'FD'].includes(d.mark));
  const missing = w.days.filter(d => dayKind(d, today) === 'missing_out');
  return {
    worked_min: closed.reduce((n, d) => n + d.worked_minutes, 0),   // hours settle when the day is closed
    present: counted.length, planned: planned.length,
    closed_to: closed.length ? closed[closed.length - 1]!.work_date : null,
    missing, open_today: w.days.some(d => dayKind(d, today) === 'open'),
  };
}

/** The headline for FA-03. */
export function answerLine(s: ReturnType<typeof summarise>, label: (d: LocalDate) => string): string {
  const hrs = `${Math.floor(s.worked_min / 60)} h`;
  const lead = s.worked_min === 0 ? 'No hours count yet.' : `${hrs} count so far.`;
  if (s.missing.length > 0) return `${lead} ${label(s.missing[0]!.work_date)} has no check-out${s.open_today ? ' and today is still open' : ''}, so raise a correction for ${label(s.missing[0]!.work_date)}.`;
  if (s.open_today) return `${lead} Today is still open. Hours count at check-out.`;
  return `${lead} No punch needs a correction.`;
}

export interface PunchOption { key: string; label: string; work_date: LocalDate; target: string | null; missing: 'in' | 'out' | null; post_ref: string | null }
/** "Which punch": a real punch from E08 (change or remove) or a missing check-out found in the week (add). */
export function punchOptions(week: MeWeek, hours: HoursResponse, today: LocalDate, label: (iso: string, dir: number) => string, dayLabel: (d: LocalDate) => string, localDay: (iso: string) => LocalDate = iso => iso.slice(0, 10)): PunchOption[] {
  const out: PunchOption[] = [];
  for (const d of week.days.filter(x => x.work_date <= today)) {
    if (dayKind(d, today) === 'missing_out') out.push({ key: `miss-${d.work_date}`, label: `${dayLabel(d.work_date)}, check-out (missing)`, work_date: d.work_date, target: null, missing: 'out', post_ref: hours.intervals.find(i => i.work_date === d.work_date)?.post_ref ?? null });
  }
  // a day the worker was marked absent or unscheduled, with no punch at all: they may have worked and forgotten both
  for (const d of week.days.filter(x => x.work_date <= today && dayKind(x, today) === 'none' && (x.mark === 'A' || x.mark === 'UA')))
    out.push({ key: `miss-in-${d.work_date}`, label: `${dayLabel(d.work_date)}, check-in (missing)`, work_date: d.work_date, target: null, missing: 'in', post_ref: null });
  for (const e of hours.events.filter(x => x.direction === DIRECTION.in || x.direction === DIRECTION.out)) {
    const day = week.days.find(d => d.first_in && d.first_in <= e.effective_at && (d.last_out ?? e.effective_at) >= e.effective_at)?.work_date ?? localDay(e.effective_at);
    out.push({ key: e.event_id, label: label(e.effective_at, e.direction), work_date: day, target: e.event_id, missing: null, post_ref: e.post_ref });
  }
  return out;
}

/** "What should it be" for the picked punch: add the missing one, change its time, or remove it. */
export const kindsFor = (o: PunchOption): Array<{ kind: number; label: string; send: boolean }> => o.missing
  ? [{ kind: o.missing === 'out' ? CORRECTION_KIND.add_missed_out : CORRECTION_KIND.add_missed_in, label: 'Add the missing punch', send: true }]
  // E09 takes a worker's request only as an add (kinds 1 and 2); changing or removing a punch is a supervisor's call, so these two are shown but not sent
  : [{ kind: CORRECTION_KIND.change_time, label: 'Change the time', send: false }, { kind: CORRECTION_KIND.void, label: 'Remove this punch', send: false }];

/** "17:50" on a local date as an instant. null when it is not a 24 hour time. */
export function atTime(date: LocalDate, hhmm: string): string | null {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(hhmm.trim());
  if (!m) return null;
  const [y, mo, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(y, mo - 1, d, Number(m[1]), Number(m[2])).toISOString();
}
