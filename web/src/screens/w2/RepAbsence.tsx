// REP-05 absence: daily absent and missing on duty are read from day marks (E104) over 30 days for the staff loaded. Movement orders have no table.
import { useState } from 'react';
import { DAY_MARK } from '@backend/shared/state-codes';
import { Alert, Badge, Body, Button, Card, DataTable, Foot, PageHead, StatTile, Tabs } from '@/ui';
import { Breadcrumbs, Scope, fmtDay, fmtDayLong, num, pct } from './common';
import { absenceRuns } from './marks';
import { ScopeBand, useScope } from './RepScope';
import { useMarks } from './useMarks';

const shift = (d: string, n: number) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };

export default function RepAbsence() {
  const s = useScope(t => t, t => t);
  const [tab, setTab] = useState('absent');
  const since = shift(s.today, -29);
  const d = useMarks(s.bid, since, s.today, 100);
  const inRange = (dd: string) => dd >= s.from && dd <= s.to;
  const absent = d.rows.flatMap(r => r.marks.filter(m => m.mark === DAY_MARK.A && inRange(m.work_date)).map(m => ({ r, date: m.work_date }))).sort((a, b) => b.date.localeCompare(a.date));
  const missing = d.rows.map(r => {
    const runs = absenceRuns(r.marks); const total = r.marks.filter(m => m.mark === DAY_MARK.A).length;
    const lastIn = r.marks.filter(m => m.mark === DAY_MARK.P || m.mark === DAY_MARK.OS).map(m => m.work_date).sort().pop();
    return { r, runs: runs.length, total, longest: Math.max(0, ...runs), lastIn };
  }).filter(x => x.longest >= 2).sort((a, b) => b.total - a.total);
  const leaveToday = d.rows.filter(r => r.marks.find(m => m.work_date === s.today && [5, 6, 7, 8, 9, 10].includes(m.mark))).length;
  const staffName = (r: (typeof d.rows)[number]) => <span className="cc-cell"><span className="cc-num-strong">{r.s.display_name}</span><span className="cc-item__why">{r.s.employee_code}{r.s.role_name ? ', ' + r.s.role_name : ''}</span></span>;
  const NA = <span className="cc-item__why">No data</span>;
  return (
    <Scope id="rep05">
      <PageHead title="Absence" subtitle={`Report centre. ${fmtDayLong(s.from)} to ${fmtDayLong(s.to)}`} />
      <ScopeBand s={s} />
      <Body answer={d.status === 'ready' ? `${absent.length} absent ${absent.length === 1 ? 'day is' : 'days are'} marked from ${fmtDay(s.from)} to ${fmtDay(s.to)} for the ${d.rows.length} staff loaded. ${missing.length} ${missing.length === 1 ? 'has' : 'have'} been missing 2 or more days in a row in the last 30 days. Movement orders are not stored yet.` : undefined}>
        <Breadcrumbs items={[{ label: 'Report centre', href: '#/reports' }, { label: 'Absence' }]} />
        <Card title="Absence at a glance" subtitle={`${s.branch?.name ?? ''}, ${d.rows.length} staff loaded. Staff on approved leave count as leave, not absent: ${leaveToday} today.`}>
          <div className="cc-tiles">
            <StatTile label="Absent in range" value={num(absent.length)} unit="days" sub={pct(absent.length, d.rows.length) + ` of ${d.rows.length} staff loaded`} />
            <StatTile label="Not yet marked" value="–" unit="staff" sub="No supervisor mark on a day mark yet" />
            <StatTile label="Missing on duty" value={num(missing.length)} unit="staff" sub={`Absent 2 or more days in a row, ${pct(missing.length, d.rows.length)} of ${d.rows.length}`} />
            <StatTile label="Not yet deployed" value="–" unit="joiners" sub="Movement orders have no table yet" />
          </div>
        </Card>
        <Card title="Absence lists" subtitle="Each list is a report kind of the report centre. Rows come from day marks.">
          <div className="cc-tabs"><Tabs tabs={[{ id: 'absent', label: 'Daily absent', count: absent.length }, { id: 'missing', label: 'Missing on duty, 2+ days', count: missing.length }, { id: 'joiners', label: 'New joiners not yet deployed', count: 0 }]} active={tab} onSelect={setTab} /></div>
          {tab === 'absent' ? (
            <div className="cc-stack">
              <Alert tone="info" title="Open days are provisional">A day that is not closed can still change. A late check-in removes a row.</Alert>
              <DataTable status={d.status} error={d.error} onRetry={d.staff.reload} rows={absent} rowKey={x => x.r.s.staff_ref + x.date} hasMore={d.staff.hasMore} loadingMore={d.staff.loadingMore} onMore={d.staff.loadMore} emptyTitle="No absences in this range"
                columns={[
                  { key: 'date', label: 'Date', min: 80, render: x => fmtDay(x.date) },
                  { key: 'staff', label: 'Staff', min: 150, flex: 2, render: x => staffName(x.r) },
                  { key: 'branch', label: 'Branch', min: 110, flex: 1, render: () => s.branch?.name ?? '' },
                  { key: 'post', label: 'Post', min: 70, render: () => NA },
                  { key: 'shift', label: 'Shift', min: 90, render: () => NA },
                  { key: 'mark', label: 'Supervisor mark', min: 130, render: () => <Badge tone="neutral" dot>No data</Badge> },
                  { key: 'act', label: 'Action', min: 140, render: () => <span className="cc-act"><a href="#/exceptions">Mark in queue</a></span> },
                ]} />
              <p className="cc-item__why">Showing {absent.length} absent days. The supervisor mark is recorded in the exception queue, not here.</p>
            </div>
          ) : null}
          {tab === 'missing' ? (
            <div className="cc-stack">
              <DataTable status={d.status} error={d.error} onRetry={d.staff.reload} rows={missing} rowKey={x => x.r.s.staff_ref} emptyTitle="Nobody missing 2 or more days in a row"
                columns={[
                  { key: 'staff', label: 'Staff', min: 150, flex: 2, render: x => staffName(x.r) },
                  { key: 'branch', label: 'Branch', min: 110, flex: 1, render: () => s.branch?.name ?? '' },
                  { key: 'post', label: 'Post', min: 70, render: () => NA },
                  { key: 'periods', label: 'Absence periods', unit: 'periods', min: 100, align: 'right', render: x => x.runs },
                  { key: 'total', label: 'Total', unit: 'days', min: 80, align: 'right', render: x => x.total },
                  { key: 'longest', label: 'Longest', unit: 'days', min: 80, align: 'right', render: x => x.longest },
                  { key: 'last', label: 'Last check-in', unit: 'date', min: 110, render: x => (x.lastIn ? fmtDay(x.lastIn) : 'None in 30 days') },
                  { key: 'act', label: 'Action', min: 120, render: () => <Button variant="ghost" size="sm" icon="history" disabled title="No history route yet">History</Button> },
                ]} />
              <p className="cc-item__why">Staff absent on 2 or more days in a row in the last 30 days, most total days first.</p>
            </div>
          ) : null}
          {tab === 'joiners' ? (
            <div className="cc-stack">
              <DataTable rows={[]} emptyTitle="Movement orders are not stored yet" emptyText="There is no movement order table, so new joiners waiting to be deployed cannot be listed. Deploying a joiner is done in Assignments." columns={['Movement order', 'Issued', 'Staff', 'Branch', 'Post', 'Waiting', 'Status', 'Action'].map(l => ({ key: l, label: l }))} />
              <p className="cc-item__why">A row would leave this list at the first check-in. <a href="#/assignments">Open assignments</a>.</p>
            </div>
          ) : null}
          <p className="cc-act cc-handoff">Run history, mark as sent and scheduled runs of these reports live in the <a href="#/reports">Report centre</a>.</p>
        </Card>
        <Foot
          items={[
            { term: 'Daily absent', definition: 'Assigned staff with no check-in and no approved leave or holiday on the day.' },
            { term: 'Missing on duty', definition: 'Staff absent 2 or more days in a row in the last 30 days.' },
            { term: 'Absence period', definition: 'A run of consecutive absent days.' },
            { term: 'Not yet deployed', definition: 'A new joiner with a movement order and no check-in yet. Not stored, so not listed.' },
          ]}
          notes="Counts cover the first 100 staff of the branch. Supervisor marks and movement orders need tables that do not exist yet."
          sources="Route E104. Screen REP-01 kinds daily absent, missing on duty and movement order overdue (S50)." />
      </Body>
    </Scope>
  );
}
