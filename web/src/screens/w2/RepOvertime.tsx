// REP-03 overtime report. Overtime is not recorded on the server (E87 overtime_waiting is null), so every figure is empty and says so.
import { Alert, Body, Button, Card, DataTable, Foot, PageHead, Select, StatTile } from '@/ui';
import { Breadcrumbs, Scope, fmtDayLong } from './common';
import { ScopeBand, useScope } from './RepScope';

export default function RepOvertime() {
  const s = useScope(t => t.slice(0, 8) + '01', t => t);
  const NA = 'Overtime is not recorded yet';
  return (
    <Scope id="rep03">
      <PageHead title="Overtime report" subtitle={`${fmtDayLong(s.from)} to ${fmtDayLong(s.to)}`} />
      <ScopeBand s={s}>
        <Select label="Flag" disabled options={['All flags', 'Past 24 hours', 'Past 36 hours']} />
        <Select label="Status" disabled options={['All statuses']} />
      </ScopeBand>
      <Body answer="No overtime is recorded yet. The server does not build overtime stretches, so this report stays empty until it does.">
        <Breadcrumbs items={[{ label: 'Report centre', href: '#/reports' }, { label: 'Overtime report' }]} />
        <Card title="Stretches flagged" subtitle="Same post, no real break between shifts. Past 24 and past 36 hours do not overlap and add up to the total.">
          <div className="cc-tiles">{['Total', 'Ongoing now', 'Past 24 hours', 'Past 36 hours'].map(l => <StatTile key={l} label={l} value="–" unit="stretches" sub={NA} />)}</div>
        </Card>
        <Card title="Hours" subtitle="Worked, approved and payable stay three separate numbers. Payable follows approval; worked time is never erased.">
          <div className="cc-tiles">{['Worked', 'Approved', 'Payable', 'Awaiting decision'].map(l => <StatTile key={l} label={l} value="–" unit="hours" sub={NA} />)}</div>
        </Card>
        <Alert tone="info" title="Hours on open days can still change">Overtime figures will be marked provisional for days that are not closed.</Alert>
        <Card title="Overtime stretches" subtitle="Ongoing first, then those needing a decision, then newest.">
          <div className="cc-bar">
            <span className="cc-item__why">Review opens the approval in Approvals. Approving your own overtime is refused.</span>
            <span className="cc-bar__acts">
              <Button variant="ghost" size="sm" icon="calendar" onClick={() => { location.hash = '#/reports'; }} title="Schedules are set in the report centre">Schedule</Button>
              <Button variant="secondary" size="sm" icon="file-text" disabled>Download PDF</Button>
              <Button variant="primary" size="sm" icon="download" disabled>Download Excel</Button>
            </span>
          </div>
          <DataTable rows={[]} emptyTitle={NA} emptyText="No route lists overtime records. When one exists, stretches appear here."
            columns={['Staff', 'From', 'To', 'Flag', 'Worked', 'Approved', 'Payable', 'Status', 'Action'].map(l => ({ key: l, label: l }))} />
        </Card>
        <Foot
          items={[
            { term: 'Stretch', definition: 'Back-to-back time on duty at one post with no real break. It is flagged once it passes a threshold.' },
            { term: 'Past 24 hours, past 36 hours', definition: 'Two bands set on Settings (ot_same_site_24h_min and ot_same_site_36h_min). They do not overlap.' },
            { term: 'Worked, approved, payable', definition: 'Three numbers, never merged. Payable follows approval.' },
          ]}
          notes="No overtime table or route exists, so nothing is counted. The thresholds are already settings."
          sources="Screen REP-01 kind overtime (S50). ENTITY-MODEL 4.30. Settings ot_same_site_24h_min and ot_same_site_36h_min." />
      </Body>
    </Scope>
  );
}
