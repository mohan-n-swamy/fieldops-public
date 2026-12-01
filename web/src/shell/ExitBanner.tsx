// W3 live exit banner, in the app frame. Listens to the live feed: exception.created for a geo_exit item (kind 6) shows a danger banner,
// exception.closed for the same item turns it into a quiet "back" line. Name, post and time come from the exception read (E17), not from the feed.
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, useFeed } from '@/api';
import type { ExceptionDetail, FeedMessage } from '@backend/shared/wire';
import { EXCEPTION_KIND } from '@backend/shared/state-codes';
import { Alert, Button } from '@/ui';
import { fmtHM, loadDir } from '@/screens/w3/lib';
import { STALE_MIN_DEFAULT, dismiss, exitIsFresh, feedSaysNotLive, withClose, withExit, type BannerItem } from './exitBanner';

/** A short beep. Browsers refuse audio before the first click: that is fine, the banner is the alert and the sound is a bonus. */
function beep() {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext; if (!Ctx) return;
    const ctx = new Ctx();
    if (ctx.state === 'suspended') { void ctx.close().catch(() => {}); return; }
    const o = ctx.createOscillator(); o.frequency.value = 880; o.connect(ctx.destination); o.start(); o.stop(ctx.currentTime + 0.15);
    o.onended = () => { void ctx.close().catch(() => {}); };
  } catch { /* audio refused: ignore */ }
}

export function ExitBanner() {
  const [list, setList] = useState<BannerItem[]>([]);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const closed = useRef(new Set<string>());   // exits already closed: a slow read of the created item must not bring a stale "left" banner back
  useEffect(() => { const t = timers.current; return () => { t.forEach(clearTimeout); }; }, []);

  const read = useCallback(async (id: string): Promise<Omit<BannerItem, 'mode'> | null> => {
    try {
      const d = await api.get<ExceptionDetail>(`/v1/exceptions/${id}`);
      const x = d.exception as ExceptionDetail['exception'] & { exit?: { still_out?: boolean; left_at?: string } | null };
      if (x.kind !== EXCEPTION_KIND.geo_exit || x.exit?.still_out === false || !exitIsFresh(x.exit?.left_at ?? x.raised_at, Date.now(), STALE_MIN_DEFAULT)) return null;   // old exit that is still open: not a live alert (see exitIsFresh)
      const dir = await loadDir().catch(() => null);
      const post = x.post_ref ? dir?.post.get(x.post_ref) : undefined;
      const tz = (post ? dir?.branch.get(post.branch_ref)?.time_zone : undefined) ?? dir?.branches[0]?.time_zone;
      return { id, staff_ref: x.staff_ref, name: d.staff_card?.display_name ?? (x.staff_ref ? 'Staff ' + x.staff_ref.slice(0, 6) : 'A staff member'), post: post?.name ?? 'the post', time: fmtHM(x.exit?.left_at ?? x.raised_at, tz) };
    } catch { return null; }
  }, []);

  const onMessage = useCallback((m: FeedMessage) => {
    if (m.kind === 'exception.created') {
      if (feedSaysNotLive(m)) return;
      void read(m.entity_id).then(it => { if (it && !closed.current.has(m.entity_id)) { setList(l => withExit(l, it)); beep(); } });
    } else if (m.kind === 'exception.closed') {
      // The server writes two rows for one close (exception.closed and the ledger's exception.moved). Only closed counts; the second closed row, if any, changes nothing.
      if (closed.current.has(m.entity_id)) return;
      closed.current.add(m.entity_id);
      setList(l => withClose(l, m.entity_id));
      timers.current.set(m.entity_id, setTimeout(() => setList(l => dismiss(l, m.entity_id)), 60_000));
    }
  }, [read]);
  useFeed({ onMessage });

  if (!list.length) return null;
  const href = (b: BannerItem) => (b.staff_ref ? `#/staff-day/${b.staff_ref}` : '#/exceptions');
  return (
    <div className="w3-exit" aria-live="assertive">
      {list.map(b => b.mode === 'out'
        ? <Alert key={b.id} tone="danger" action={<><a href={href(b)}>Open</a><Button size="sm" variant="secondary" onClick={() => setList(l => dismiss(l, b.id))}>Dismiss</Button></>}>{b.name} left {b.post} at {b.time}.</Alert>
        : <Alert key={b.id} tone="info" action={<Button size="sm" variant="secondary" onClick={() => setList(l => dismiss(l, b.id))}>Dismiss</Button>}>{b.name} is back at {b.post}.</Alert>)}
    </div>
  );
}
