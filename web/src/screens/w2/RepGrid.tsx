// REP-02 attendance grid: one row per staff member, one mark per day. Marks come from E104 (one call for the branch).
import { useState } from 'react';
import { DAY_MARK } from '@backend/shared/state-codes';
import { Alert, Badge, Body, Button, Card, DataTable, DefinitionsPanel, Foot, PageHead, Select, StatTile, Status } from '@/ui';
import { Breadcrumbs, Scope, dayRange, fmtDay, fmtDayLong, num, pct } from './common';
import { MARKS, isLeave, markOf, rowTotals, totals } from './marks';
import { ScopeBand, useScope } from './RepScope';
import { useMarks } from './useMarks';

const shift = (d: string, n: number) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
export const markCell = (n: number) => { const m = markOf(n); return <Badge tone={m?.tone ?? 'neutral'} style={{ whiteSpace: 'normal', overflowWrap: 'normal', wordBreak: 'keep-all' }}>{m?.word ?? String(n)}</Badge>; };

export default function RepGrid() {
  const s = useScope(t => shift(t, -7), t => shift(t, -1));
  const days = dayRange(s.from, s.to);
  const [markF, setMarkF] = useState('');
  const d = useMarks(s.bid, s.from, s.to);
  const rows = d.rows.filter(r => !markF || r.marks.some(m => (markF === 'leave' ? isLeave(m.mark) : String(m.mark) === markF)));
  const t = totals(d.rows.map(r => r.marks));
  const days0 = days.length;
  const sub = (n: number) => pct(n, t.staffDays) + ` of ${num(t.staffDays)} staff-days`;
  const unclosed = days.length;
  return (
    <Scope id="rep02">
      <PageHead title="Attendance grid" subtitle={`${fmtDayLong(s.from)} to ${fmtDayLong(s.to)}`} />
      <ScopeBand s={s}>
        <Select label="Mark" value={markF} onChange={e => setMarkF(e.target.value)} options={[{ value: '', label: 'All marks' }, { value: String(DAY_MARK.P), label: 'Present' }, { value: String(DAY_MARK.H), label: 'Half day' }, { value: String(DAY_MARK.A), label: 'Absent' }, { value: String(DAY_MARK.HOL), label: 'Holiday' }, { value: 'leave', label: 'Any leave' }, { value: String(DAY_MARK.OS), label: 'Other post' }]} />
      </ScopeBand>
      <Body answer={d.status === 'ready' ? `${fmtDay(s.from)} to ${fmtDay(s.to)}: ${pct(t.present, t.staffDays)} of ${num(t.staffDays)} staff-days were present and ${t.absent} were absent, for the ${d.rows.length} staff loaded. Figures on days that are not closed are provisional.` : undefined}>
        <Breadcrumbs items={[{ label: 'Report centre', href: '#/reports' }, { label: 'Attendance grid' }]} />
        <Card title="Marks in range" subtitle={`Every staff-day carries exactly one mark. Counted over the ${d.rows.length} staff loaded and ${days0} days.`}>
          <div className="cc-tiles">
            <StatTile label="Marked present" value={num(t.present)} unit="days" sub={sub(t.present) + ', other post included, half days not'} />
            <StatTile label="Half day" value={num(t.half)} unit="days" sub={sub(t.half)} />
            <StatTile label="On leave" value={num(t.leave)} unit="days" sub={sub(t.leave) + ', all six leave types'} />
            <StatTile label="Absent" value={num(t.absent)} unit="days" sub={sub(t.absent)} />
            <StatTile label="Holiday" value={num(t.holiday)} unit="days" sub={sub(t.holiday)} />
          </div>
        </Card>
        <Alert tone="info" title={`${unclosed} days in range`}>Marks on a day that is not closed can still change through a correction or a leave decision. Close days on Day close. Weekly offs and unassigned days are not in the five figures above.</Alert>
        <Card title="Staff by day" subtitle={`Showing ${rows.length} staff${d.staff.hasMore ? ', more to load' : ''}. One row per staff member, one mark per day.`}>
          <div className="cc-bar">
            <span className="cc-item__why">Scope: {s.branch?.name ?? 'no branch'}. Supervisors see their own branches only.</span>
            <span className="cc-bar__acts">
              <Button variant="ghost" size="sm" icon="calendar" onClick={() => { location.hash = '#/reports'; }} title="Schedules are set in the report centre">Schedule</Button>
              <Button variant="secondary" size="sm" icon="file-text" disabled title="The server writes CSV only">Download PDF</Button>
              <Button variant="primary" size="sm" icon="download" onClick={() => { location.hash = '#/reports'; }} title="The payroll export runs from the report centre">Run the export</Button>
            </span>
          </div>
          <DataTable status={d.status} error={d.error} onRetry={d.staff.reload} rows={rows} rowKey={r => r.s.staff_ref} hasMore={d.staff.hasMore} loadingMore={d.staff.loadingMore} onMore={d.staff.loadMore}
            emptyTitle="No staff in this scope" emptyText="Pick another branch or range."
            columns={[
              { key: 'staff', label: 'Staff', min: 130, flex: 2, render: r => <span className="cc-cell"><span className="cc-num-strong">{r.s.display_name}</span><span className="cc-item__why">{r.s.employee_code}</span></span> },
              ...days.map(dd => ({ key: dd, label: fmtDay(dd), min: 80, render: (r: typeof rows[number]) => { const m = r.marks.find(x => x.work_date === dd); return m ? markCell(m.mark) : <span className="cc-item__why">None</span>; } })),
              { key: 'present', label: 'Present', unit: 'days', min: 64, align: 'right' as const, render: (r: typeof rows[number]) => rowTotals(r.marks).present },
              { key: 'leave', label: 'Leave', unit: 'days', min: 64, align: 'right' as const, render: (r: typeof rows[number]) => rowTotals(r.marks).leave },
              { key: 'absent', label: 'Absent', unit: 'days', min: 64, align: 'right' as const, render: (r: typeof rows[number]) => rowTotals(r.marks).absent },
              { key: 'ot', label: 'OT', unit: 'hours', min: 64, align: 'right' as const, render: () => <span className="cc-item__why">No data</span> },
            ]} />
        </Card>
        <Card title="Legend" subtitle={`${MARKS.length} marks. The grid shows the word; the downloaded file carries the code.`}>
          <Status status="ready"><ul className="cc-legend" aria-label="Legend of attendance marks">
            {MARKS.map(m => <li key={m.code}><span>{markCell(DAY_MARK[m.code])} <span className="cc-item__why">Code {m.code} in the file</span></span><span className="cc-item__why">{m.what}</span></li>)}
          </ul></Status>
        </Card>
        <Foot
          items={[
            { term: 'Staff-day', definition: 'One staff member on one day of the range.', formula: 'staff loaded x days in range' },
            { term: 'Mark', definition: 'The one attendance outcome for a staff-day, read from attendance events, approved leave and the branch holiday calendar.' },
            { term: 'Marked present (tile)', definition: 'Staff-days whose one mark is present or other post. Half days have their own tile.', formula: 'count(P) + count(OS)' },
            { term: 'Present (grid column)', definition: 'Days present per staff member, plus half of each half day.', formula: 'count(P) + count(OS) + 0.5 x count(H)' },
            { term: 'Leave', definition: 'Days on any of the six leave types, plus half of each half day.' },
            { term: 'Absent', definition: 'Assigned days with no check-in and no approved leave or holiday.' },
            { term: 'OT', definition: 'Worked overtime hours. Overtime is not recorded yet, so no figure is shown.' },
            { term: 'Provisional', definition: 'A mark on a day that is not yet closed. It can still change.' },
          ]}
          notes="Marks do not overlap: each staff-day has one. The half day split between present and leave is a proposal. Totals cover every staff member with a mark in the range."
          sources="Route E104 (staff period). Canonical screen REP-01 (S50) in SCREEN-LIST.md section 10. Mark enum DAY_MARK in state-codes.ts." />
      </Body>
    </Scope>
  );
}
