// REP-04 shift report. Assigned and checked-in shifts per day are counted from the day marks of the staff loaded (E104).
import { useMemo, useState } from 'react';
import type { DayCloseChecks } from '@backend/shared/wire';
import { DAY_MARK } from '@backend/shared/state-codes';
import { api } from '@/api';
import { Alert, Badge, Body, Card, DataTable, Foot, PageHead, Select, Status, useAsync } from '@/ui';
import { Breadcrumbs, Scope, dayRange, fmtDay, fmtDayLong, num, pct } from './common';
import { markOf } from './marks';
import { ScopeBand, useScope } from './RepScope';
import { useMarks } from './useMarks';

const shift = (d: string, n: number) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const PLANNED: number[] = [DAY_MARK.P, DAY_MARK.H, DAY_MARK.A, DAY_MARK.OS];
const CHECKED: number[] = [DAY_MARK.P, DAY_MARK.H, DAY_MARK.OS];

export default function RepShift() {
  const s = useScope(t => shift(t, -6), t => t);
  const days = dayRange(s.from, s.to);
  const [issueF, setIssueF] = useState('');
  const d = useMarks(s.bid, s.from, s.to, 100);
  const perDay = days.map(dd => {
    const ms = d.rows.map(r => r.marks.find(m => m.work_date === dd)).filter((m): m is NonNullable<typeof m> => !!m);
    return { day: dd, assigned: ms.filter(m => PLANNED.includes(m.mark)).length, checked: ms.filter(m => CHECKED.includes(m.mark)).length };
  });
  const A = perDay.reduce((n, x) => n + x.assigned, 0), C = perDay.reduce((n, x) => n + x.checked, 0);
  const max = Math.max(1, ...perDay.map(x => x.assigned));
  const detailDay = s.to;
  const checks = useAsync(() => (s.bid ? api.get<DayCloseChecks>('/v1/day-close/checks', { branch_ref: s.bid, date: detailDay }) : Promise.resolve(null)), [s.bid, detailDay]);
  const open = new Set((checks.data?.unpaired ?? []).map(u => u.staff_ref));
  const detail = useMemo(() => d.rows.map(r => ({ r, m: r.marks.find(m => m.work_date === detailDay) })).filter(x => x.m && PLANNED.includes(x.m.mark))
    .map(x => ({ ...x, issue: open.has(x.r.s.staff_ref) ? 'No check-out' : x.m!.needs_correction ? 'Needs correction' : x.m!.mark === DAY_MARK.A ? 'Absent' : null }))
    .filter(x => !issueF || (issueF === 'any' ? x.issue : x.issue === issueF))
    .sort((a, b) => (a.issue ? 0 : 1) - (b.issue ? 0 : 1)), [d.rows, detailDay, checks.data, issueF]);
  const NA = <span className="cc-item__why">No data</span>;
  return (
    <Scope id="rep04">
      <PageHead title="Shift report" subtitle={`Report centre, ${s.branch?.name ?? 'no branch'}, ${fmtDayLong(s.from)} to ${fmtDayLong(s.to)}`} />
      <ScopeBand s={s}>
        <Select label="Staff" disabled options={['All staff']} />
        <Select label="Issues" value={issueF} onChange={e => setIssueF(e.target.value)} options={[{ value: '', label: 'All issues' }, { value: 'any', label: 'With an issue' }, { value: 'No check-out', label: 'No check-out' }, { value: 'Needs correction', label: 'Needs correction' }, { value: 'Absent', label: 'Absent' }]} />
      </ScopeBand>
      <Body answer={d.status === 'ready' ? `${num(C)} of ${num(A)} assigned shifts from ${fmtDay(s.from)} to ${fmtDay(s.to)} were checked in, ${pct(C, A)}, for the ${d.rows.length} staff loaded. ${checks.data ? `${checks.data.unpaired.length} ${checks.data.unpaired.length === 1 ? 'shift has' : 'shifts have'} no check-out on ${fmtDay(detailDay)}.` : ''}` : undefined}>
        <Breadcrumbs items={[{ label: 'Report centre', href: '#/reports' }, { label: 'Shift report' }]} />
        <Card>
          <div className="ui-card__head"><h3 className="ui-card__title">Assigned against checked in</h3><p className="ui-card__sub">Shifts per day, one pair of bars per day. An assigned shift is a planned day: present, half day, other post or absent. Checked in is the present kinds.</p></div>
          <Status status={d.status} error={d.error} onRetry={d.staff.reload} empty={perDay.length === 0}>
            <div className="sr-bars">
              {perDay.map(x => (
                <div className="sr-day" key={x.day}>
                  <div style={{ display: 'flex', gap: 'var(--sp-2)', alignItems: 'end', height: 150 }} role="img" aria-label={`${fmtDay(x.day)}: ${x.assigned} assigned, ${x.checked} checked in`}>
                    <div style={{ flex: 1, height: (x.assigned / max) * 150, background: 'var(--chart-5)', minHeight: 2 }} />
                    <div style={{ flex: 1, height: (x.checked / max) * 150, background: 'var(--chart-1)', minHeight: 2 }} />
                  </div>
                  <p className="sr-day__label"><strong>{fmtDay(x.day)}</strong>{x.assigned ? pct(x.checked, x.assigned) : 'No shifts'}</p>
                </div>
              ))}
            </div>
            <p className="cc-item__why">Legend: grey is assigned, orange is checked in. Source: day marks (E104) for the staff loaded. n = {num(A)} assigned shifts.</p>
          </Status>
        </Card>
        <Card title="Shift details" subtitle={`${fmtDayLong(detailDay)}, ${s.branch?.name ?? ''}. Showing ${detail.length} shifts, shifts with an issue first.`}
          actions={<div className="sr-act"><a href="#/exceptions">Open exception queue</a></div>}>
          <DataTable status={d.status} error={d.error} onRetry={d.staff.reload} rows={detail} rowKey={x => x.r.s.staff_ref} emptyTitle="No planned shifts on this day" emptyText="Pick a different last day."
            columns={[
              { key: 'name', label: 'Name', min: 130, flex: 2, render: x => <span className="cc-num-strong">{x.r.s.display_name}</span> },
              { key: 'issue', label: 'Issues', min: 140, flex: 2, render: x => (x.issue == null ? <span className="sr-none">None</span> : x.issue === 'No check-out' ? <Badge tone="danger" dot>{x.issue}</Badge> : <Badge tone="neutral" dot>{x.issue}</Badge>) },
              { key: 'mark', label: 'Mark', min: 100, render: x => markOf(x.m!.mark)?.word ?? '' },
              { key: 'start', label: 'Start', min: 70, render: () => NA },
              { key: 'end', label: 'End', min: 70, render: () => NA },
              { key: 'shift', label: 'Shift duration', unit: 'h:mm', min: 100, align: 'right', render: () => NA },
              { key: 'brk', label: 'Break duration', unit: 'min', min: 100, align: 'right', render: () => NA },
              { key: 'outside', label: 'Time outside post area', unit: 'min', min: 120, align: 'right', render: () => NA },
            ]} />
        </Card>
        <Alert tone="info" title="Times and durations are not listed yet">No route lists a person's punches for another person, so start, end, break and time outside the post area stay empty.</Alert>
        <Foot
          items={[
            { term: 'Assigned shift', definition: 'A planned day for a staff member: marked present, half day, other post or absent.' },
            { term: 'Checked in', definition: 'A planned day marked present, half day or other post.' },
            { term: 'No check-out', definition: 'A check-in with no check-out at the end of the day. It waits in the exception queue.' },
            { term: 'Provisional', definition: 'A day that is not closed. Its figures can still change.' },
          ]}
          notes="Counts cover the first 100 staff of the branch. Start, end, break and outside-post minutes need a per-person punch route that does not exist for managers."
          sources="Routes E104, E87. Screen REP-01 kind shift (S50) in SCREEN-LIST.md." />
      </Body>
    </Scope>
  );
}
