// Logic of the live exit banner (W3). Kept apart from the component so it can be tested without a browser.
// The feed is a nudge: a message names an item (entity_id) and its kind (event name); name, post and time come from the exception read.
export interface BannerItem { id: string; mode: 'out' | 'back'; name: string; post: string; time: string; staff_ref: string | null }

/** The server marks an exit that is no longer live with live === false, either on the message or in its payload. Absent means "show it". */
export function feedSaysNotLive(m: unknown): boolean {
  const x = m as { live?: unknown; payload?: { live?: unknown } } | null;
  return x?.live === false || x?.payload?.live === false;
}
/** Is this exit new enough to be a live alert? The feed strips payloads, so the server's `live: false` mark never reaches us, and E17's `still_out` is true for any exit still open, however old.
 *  Rule: the exit started (left_at; the item's raised_at is the same instant) no more than FRESH_STALE_LIMITS stale limits ago (the stale limit, default 10 min, the limit the map uses for an old position).
 *  Why a multiple: the server raises the item only after location_out_of_post_points outside points in a row, and live points come at most one stale limit apart, so a live exit is already a few limits old when it appears.
 *  The point count is a setting a supervisor cannot read, so 3 limits is a fixed allowance (enough for 4 points); a late upload of an old exit is hours, not minutes.
 *  Not used: the person's live position time (E42 position_at). The banner does not load E42, and one more read per message is not worth it. */
/** The reference value of location_stale_after_min. The banner is on every screen and a supervisor cannot read settings (403), so it does not read the setting: it uses the default, as useStaleMin does when the read is refused. */
export const STALE_MIN_DEFAULT = 10;
export const FRESH_STALE_LIMITS = 3;
export function exitIsFresh(startedAt: string | null | undefined, now: number, staleMin: number): boolean {
  const t = Date.parse(startedAt ?? '');
  return Number.isFinite(t) && now - t <= FRESH_STALE_LIMITS * staleMin * 60_000;
}
/** A new open exit puts its banner first. Any older banner for the same item is replaced. */
export function withExit(list: BannerItem[], it: Omit<BannerItem, 'mode'>): BannerItem[] {
  return [{ ...it, mode: 'out' }, ...list.filter(b => b.id !== it.id)];
}
/** A close event turns the banner of the same item into the quiet "back" line. No banner for it, no line. */
export function withClose(list: BannerItem[], id: string): BannerItem[] {
  return list.map(b => (b.id === id ? { ...b, mode: 'back' as const } : b));
}
export const dismiss = (list: BannerItem[], id: string) => list.filter(b => b.id !== id);
