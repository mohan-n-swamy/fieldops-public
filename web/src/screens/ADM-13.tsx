import { useMemo, useState } from 'react';
import type { SettingReadiness, SettingReadinessRow, SettingDecisionBody, SettingHistoryBatch, SettingPutBody, SettingRow } from '@backend/shared/wire';
import { SETTING_STATE } from '@backend/shared/state-codes';
import { api, errorMessage, useFeed } from '@/api';
import { Alert, Badge, Body, Button, Card, ConfirmDialog, DefinitionsPanel, FilterBand, Foot, Icon, Input, PageHead, Select, StateBadge, stateLabel, Status, Switch, useAsync } from '@/ui';
import { exportCsv } from './w1/kit';
import { Scope, SettingBadge, dayToInstant, settingError, fmtAtLong, getAll, todayIn, useMe } from './w2/common';

type Kind = 'num' | 'switch' | 'select' | 'text' | 'json';
interface Rule { key: string; name: string; desc: string; kind: Kind; unit: string; u: string; options?: string[]; fwd: string }
const F = 'Applies forward only. Closed days keep the value they were computed with.';
const GROUPS: Array<{ id: string; title: string; subtitle: string; rules: Rule[] }> = [
  { id: 'windows', title: 'Check-in windows', subtitle: 'When a check-in counts for a shift.', rules: [
    { key: 'early_window_min', name: 'Early window', desc: 'How long before the shift start a check-in is accepted for that shift.', kind: 'num', unit: 'Minutes before start', u: 'min', fwd: 'Applies forward only. Days already closed keep the window they were computed with.' },
    { key: 'late_window_min', name: 'Late window', desc: 'How long after the shift start a check-in still counts before it is marked late. The late-login exception is raised at shift start plus this grace.', kind: 'num', unit: 'Minutes after start', u: 'min', fwd: 'Applies forward only. A change marks no past check-in late or on time again.' }] },
  { id: 'where', title: 'Where staff can check in', subtitle: 'Whether a check-in must be at the post the staff member is assigned to.', rules: [
    { key: 'allow_any_site', name: 'Attendance at any post', desc: "When on, staff may check in at any post's geo-fence, not only their assigned post. The check-in is flagged for a supervisor.", kind: 'switch', unit: 'On or off', u: 'bool', fwd: 'Applies forward only. Check-ins made while it was off stay as they were recorded.' },
    { key: 'geo_tolerance_m', name: 'Geo-fence tolerance', desc: 'Metres outside a post fence that still count as inside.', kind: 'num', unit: 'Metres', u: 'm', fwd: F },
    { key: 'geo_accuracy_max_m', name: 'Worst GPS accuracy', desc: 'A location fix less accurate than this is not trusted.', kind: 'num', unit: 'Metres', u: 'm', fwd: F },
    { key: 'geo_fix_max_age_s', name: 'Oldest GPS fix', desc: 'A location fix older than this is not trusted.', kind: 'num', unit: 'Seconds', u: 's', fwd: F },
    { key: 'geo_max_speed_mps', name: 'Fastest plausible move', desc: 'Between two fixes, a faster move is flagged.', kind: 'num', unit: 'Metres per second', u: 'm', fwd: F }] },
  { id: 'inactivity', title: 'Auto-inactivity', subtitle: 'Marks a staff record inactive after a run of absence days with no leave or reason.', rules: [
    { key: 'auto_inactivity_enabled', name: 'Auto-inactivity', desc: 'Turn the rule on or off for the whole organisation.', kind: 'switch', unit: 'On or off', u: 'bool', fwd: 'Applies forward only. Absence days before the effective date do not count toward the run.' },
    { key: 'auto_inactivity_days', name: 'Absence days before inactive', desc: 'Consecutive days absent with no approved leave and no recorded reason.', kind: 'num', unit: 'Days in a row', u: 'day', fwd: 'Applies forward only. Records already marked inactive are not reopened by a change.' }] },
  { id: 'exceptions', title: 'Exception timing and escalation', subtitle: 'How long an exception may stay open and who is told when it is not cleared.', rules: [
    { key: 'exception_due_minutes', name: 'Exception due-by', desc: 'Time a supervisor has to clear an exception after it is raised.', kind: 'num', unit: 'Minutes after raised', u: 'min', fwd: 'Applies forward only. Exceptions raised earlier keep the due-by they were raised with.' },
    { key: 'exception_escalate_after_min', name: 'Escalate after', desc: 'Time past the due-by before the exception moves up to the escalation role.', kind: 'num', unit: 'Minutes past due-by', u: 'min', fwd: 'Applies forward only. Open exceptions keep the escalation time they were raised with.' },
    { key: 'exception_escalate_to_role', name: 'Escalate to', desc: 'The role that receives an exception not cleared by its due-by.', kind: 'select', unit: 'Role', u: 'text', options: ['ops_head', 'owner'], fwd: 'Applies forward only. Exceptions already escalated stay with the role they went to.' },
    { key: 'day_close_open_exceptions', name: 'Open exceptions at day close', desc: 'Carry: an open exception moves past the close with a reason. Block: it must be resolved first.', kind: 'select', unit: 'Policy', u: 'text', options: ['carry', 'block'], fwd: F }] },
  { id: 'trail', title: 'Location trail', subtitle: 'Location is kept through the shift: it starts at check-in, pauses on a break and stops at check-out. A location point is kept at most 90 days.', rules: [
    { key: 'retention_location_trail_days', name: 'Location trail kept for', desc: 'How many days a location point is kept. The default is 90 and the most allowed is 90.', kind: 'num', unit: 'Days, at most 90', u: 'day', fwd: 'Applies forward only. Points older than the period are removed by the retention run.' },
    { key: 'location_capture_every_s', name: 'Location capture interval', desc: 'Seconds between two location points the phone sends while on shift.', kind: 'num', unit: 'Seconds', u: 's', fwd: F },
    { key: 'location_out_of_post_points', name: 'Out-of-location run', desc: 'Points in a row certainly outside the post fence before an out-of-location exception is raised. Post-bound roles only.', kind: 'num', unit: 'Points in a row', u: 'count', fwd: F },
    { key: 'location_stale_after_min', name: 'Location lost after', desc: 'Minutes without a new point, on duty and not on a break, before the boards show location lost.', kind: 'num', unit: 'Minutes', u: 'min', fwd: F }] },
  { id: 'notices', title: 'Consent notices', subtitle: 'Whether a consent notice may go live before a lawyer has read it.', rules: [
    { key: 'notice_live_requires_counsel', name: 'Counsel read before a notice goes live', desc: 'On: a notice can go live only after counsel has read it. Off: the owner may publish it for a trial. This is a legal decision, so it has no default.', kind: 'switch', unit: 'On or off', u: 'bool', fwd: F }] },
  { id: 'phone', title: 'Phone clock, checks and no-show', subtitle: 'How far a phone clock may differ, how long a vendor call may take, and when a missing person is marked.', rules: [
    { key: 'clock_skew_tolerance_ms', name: 'Phone clock tolerance', desc: 'How far a phone clock may differ from the server before a punch is held as "clock differs".', kind: 'num', unit: 'Milliseconds', u: 'ms', fwd: F },
    { key: 'adapter_deadline_ms', name: 'Vendor call deadline', desc: 'Longest a vendor call (face, identity) may take before the answer is "unavailable".', kind: 'num', unit: 'Milliseconds', u: 'ms', fwd: F },
    { key: 'media_wait_budget_s', name: 'Selfie wait', desc: 'How long a punch waits for its selfie before it is checked without it and held for a person.', kind: 'num', unit: 'Seconds', u: 's', fwd: F },
    { key: 'name_noise_tokens', name: 'Words dropped in a name check', desc: 'Words ignored when two names are compared. A list in JSON, for example ["mr","mrs"]. Empty until a vendor is wired.', kind: 'json', unit: 'List', u: 'json', fwd: F },
    { key: 'no_show_after_min', name: 'No-show after', desc: 'Minutes after a shift starts with no check-in before the person is marked a no-show. Not set means nobody is marked.', kind: 'num', unit: 'Minutes after start', u: 'min', fwd: F }] },
  { id: 'pay', title: 'Overtime and lockout', subtitle: 'The owner sets each value. A rule with no value shows Not set.', rules: [
    { key: 'ot_same_site_24h_min', name: 'Overtime flag, past 24 hours', desc: 'Minutes on duty at one post, back to back, before a stretch is flagged as the first overtime band.', kind: 'num', unit: 'Minutes on duty', u: 'min', fwd: 'Applies forward only. Pay periods already closed keep the overtime they were computed with.' },
    { key: 'ot_same_site_36h_min', name: 'Overtime flag, past 36 hours', desc: 'Minutes on duty at one post, back to back, before a stretch is flagged as the second overtime band.', kind: 'num', unit: 'Minutes on duty', u: 'min', fwd: 'Applies forward only. Pay periods already closed keep the overtime they were computed with.' },
    { key: 'pin_max_failures', name: 'PIN lockout limit', desc: 'Wrong PIN tries in a row before the field app locks.', kind: 'num', unit: 'Wrong tries', u: 'count', fwd: 'Applies forward only. Tries counted before the effective date are not counted again.' },] },
];
/** Keys the server keeps but no longer reads. The identity-document list names services that are not used (D-KYC), so it is not shown. */
const HIDDEN = new Set(['onboarding_required_kyc_sources']);
const KNOWN = new Set(GROUPS.flatMap(g => g.rules.map(r => r.key)));
const kindOf = (v: unknown): Kind => (typeof v === 'number' ? 'num' : typeof v === 'boolean' ? 'switch' : typeof v === 'string' ? 'text' : 'json');
const show = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));

export default function ADM13() {
  const me = useMe(); const isOwner = me.data?.role_key === 'owner';
  const rows = useAsync(() => getAll<SettingRow>('/v1/settings'), []);
  // E129: which keys block a go-live and which the server refuses. Owner and ops head only; anyone else sees the page without the banner.
  const ready = useAsync(() => api.get<SettingReadiness>('/v1/settings-readiness'), []);
  const need = useMemo(() => new Map<string, SettingReadinessRow>((ready.data?.keys ?? []).map(k => [k.key, k])), [ready.data]);
  const refused = (k: string) => need.get(k)?.writable === false;
  const blocking = (k: string) => (ready.data?.missing_required.includes(k) || ready.data?.missing_owner_decision.includes(k)) ?? false;
  useFeed({ onMessage: () => {}, onResync: () => { rows.reload(); ready.reload(); } });
  const all = (rows.data ?? []).filter(r => !HIDDEN.has(r.key));
  const cur = (k: string) => all.find(r => r.key === k && r.state === SETTING_STATE.in_force) ?? null;
  const next = (k: string) => all.find(r => r.key === k && r.state === SETTING_STATE.scheduled) ?? null;
  const other: Rule[] = useMemo(() => Array.from(new Set(all.map(r => r.key))).filter(k => !KNOWN.has(k)).sort().map(k => {
    const r = cur(k) ?? next(k)!;
    return { key: k, name: k.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase()), desc: r.note ?? '', kind: kindOf(r.value), unit: r.unit, u: r.unit, fwd: F };
  }), [rows.data]);
  const groups = other.length ? [...GROUPS, { id: 'other', title: 'Other settings', subtitle: 'Every other key the server holds, with its value now.', rules: other }] : GROUPS;

  const [draft, setDraft] = useState<Record<string, unknown>>({});
  const [group, setGroup] = useState(''), [stateF, setStateF] = useState('');
  const [eff, setEff] = useState(''), [reason, setReason] = useState('');
  const [decide, setDecide] = useState<{ row: SettingRow; decision: SettingDecisionBody['decision'] } | null>(null);
  const [busy, setBusy] = useState(false), [err, setErr] = useState<unknown>(null), [done, setDone] = useState<string | null>(null);
  const history = useAsync(async () => {
    // one call for up to 50 keys (E36 batch); more keys go in further calls
    const keys = Array.from(new Set(all.filter(r => r.provenance === 2 || r.state === SETTING_STATE.scheduled).map(r => r.key)));
    const parts = await Promise.all(Array.from({ length: Math.ceil(keys.length / 50) }, (_, i) => api.get<SettingHistoryBatch>('/v1/settings-history', { keys: keys.slice(i * 50, i * 50 + 50).join(',') })));
    return parts.flatMap(p => p.items).flatMap(x => x.history.filter(h => h.provenance === 2 || h.state === SETTING_STATE.scheduled)).sort((a, b) => b.effective_from.localeCompare(a.effective_from));
  }, [rows.data]);

  const ruleRows = groups.flatMap(g => g.rules.map(r => ({ g: g.id, r })));
  const askable = ruleRows.filter(x => !refused(x.r.key));   // rules the server refuses are not counted as "not set"
  const setCount = askable.filter(x => cur(x.r.key)).length;
  const nameOf = (k: string) => ruleRows.find(x => x.r.key === k)?.r.name ?? k.replace(/_/g, ' ');
  const gaps = [...(ready.data?.missing_required ?? []), ...(ready.data?.missing_owner_decision ?? [])];
  const waiting = all.filter(r => r.state === SETTING_STATE.scheduled);
  const changed = Object.keys(draft).filter(k => { const c = cur(k)?.value; return JSON.stringify(c) !== JSON.stringify(draft[k]); });
  const val = (r: Rule) => (r.key in draft ? draft[r.key] : cur(r.key)?.value);
  const ruleState = (r: Rule) => (cur(r.key) ? 'set' : 'notset');
  const visible = groups.filter(g => !group || g.id === group).map(g => ({ ...g, rules: g.rules.filter(r => !stateF || (stateF === 'notset' ? !cur(r.key) : stateF === 'proposed' ? !!next(r.key) : !!cur(r.key))) })).filter(g => g.rules.length);

  const save = async () => {
    setBusy(true); setErr(null); setDone(null);
    const when = eff && eff > todayIn() ? dayToInstant(eff) : undefined;
    const failed: string[] = [];
    for (const k of changed) {
      const rule = ruleRows.find(x => x.r.key === k)!.r;
      const base = cur(k);
      let value = draft[k];
      if (rule.kind === 'json') { try { value = JSON.parse(String(value)); } catch { failed.push(`${k}: not valid JSON`); continue; } }
      if (rule.kind === 'num') value = Number(value);
      try {
        await api.put(`/v1/settings/${k}`, { value, unit: base?.unit ?? rule.u, reason_text: reason.trim(), ...(when ? { effective_from: when } : {}) } satisfies SettingPutBody);
      } catch (e) { failed.push(`${rule.name}: ${settingError(e)}`); }
    }
    setBusy(false);
    if (failed.length) setErr(new Error(failed.join(' | '))); else { setDone(`${changed.length} ${changed.length === 1 ? 'change' : 'changes'} saved.`); setDraft({}); setReason(''); setEff(''); }
    rows.reload(); history.reload();
  };
  const input = (r: Rule) => {
    const v = val(r);
    if (refused(r.key)) return <p className="cc-item__why">{need.get(r.key)?.refusal === 'vendor_only_key' ? 'Only the vendor sets this value.' : 'No rule reads this value yet, so it cannot be set.'}</p>;
    if (r.kind === 'switch') return <div className="cc-rule__switch"><Switch label={v ? 'On' : 'Off'} checked={!!v} onChange={on => setDraft({ ...draft, [r.key]: on })} /></div>;
    if (r.kind === 'select') return <Select label={r.unit} value={String(v ?? '')} onChange={e => setDraft({ ...draft, [r.key]: e.target.value })} options={[...(v == null ? [{ value: '', label: 'Not set' }] : []), ...(r.options ?? []).map(o => ({ value: o, label: o.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase()) }))]} />;
    const n = cur(r.key); const pend = next(r.key);
    return <Input label={r.unit} type={r.kind === 'num' ? 'number' : 'text'} min={r.kind === 'num' ? 0 : undefined} placeholder="Not set" value={v == null ? '' : r.kind === 'json' ? show(v) : String(v)}
      onChange={e => setDraft({ ...draft, [r.key]: e.target.value })} hint={pend && n ? `In force now: ${show(n.value)}.` : undefined} />;
  };

  return (
    <Scope id="adm13">
      <PageHead title="Settings" subtitle="Operating rules for the whole organisation" exportable onExport={exportCsv('settings', ['Rule', 'Value', 'Effective from', 'State'], all.map(r => [r.key, show(r.value), r.effective_from, stateLabel(r.state)]))} />
      <FilterBand>
        <Select label="Rule group" value={group} onChange={e => setGroup(e.target.value)} options={[{ value: '', label: 'All groups' }, ...groups.map(g => ({ value: g.id, label: g.title }))]} />
        <Select label="State" value={stateF} onChange={e => setStateF(e.target.value)} options={[{ value: '', label: 'All states' }, { value: 'inforce', label: 'In force' }, { value: 'proposed', label: 'Proposed' }, { value: 'notset', label: 'Not set' }]} />
      </FilterBand>
      <Body answer={rows.status === 'ready' ? `${setCount} of ${askable.length} rules are in force and ${askable.length - setCount} are not set yet${gaps.length ? `; ${gaps.length} of them ${gaps.length === 1 ? 'blocks' : 'block'} go-live` : ''}.${waiting.length ? ` ${waiting.length} ${waiting.length === 1 ? 'change waits' : 'changes wait'} to start: ${waiting.map(w => `${w.key.replace(/_/g, ' ')} becomes ${show(w.value)} from ${fmtAtLong(w.effective_from)}`).join('; ')}.` : ''}` : undefined}>
        {ready.data && gaps.length ? <Alert tone="warning" title={`${gaps.length} ${gaps.length === 1 ? 'rule blocks' : 'rules block'} go-live`}>
          {gaps.map(k => <span key={k} style={{ display: 'block' }}><b>{nameOf(k)}</b>: {need.get(k)?.blocks ?? 'not set'}</span>)}
        </Alert> : ready.data ? <Alert tone="success" title="Ready to go live">Every rule a go-live needs is in force.</Alert> : null}
        <Alert tone="info" title="Every change applies forward only">
          A new value takes effect from its effective date, at the next day close. Closed days keep the values they were computed with, and the old value stays in the change history.
        </Alert>
        <Status status={rows.status} error={rows.error} onRetry={rows.reload}>
          <div className="cc-split">
            <div className="cc-col">
              {visible.map(g => (
                <Card key={g.id} title={g.title} subtitle={g.subtitle}>
                  <ul className="cc-rules">{g.rules.map(r => {
                    const n = cur(r.key), p = next(r.key);
                    return (
                      <li className="cc-rule" key={r.key}>
                        <div className="cc-rule__what">
                          <p className="cc-rule__name">{r.name} {n ? <SettingBadge code={n.state} /> : r.key === 'retention_location_trail_days' ? <Badge tone="danger" dot>Not set: location is not being recorded</Badge> : blocking(r.key) ? <Badge tone="danger" dot>Not set: blocks go-live</Badge> : refused(r.key) ? <Badge tone="neutral">Not built yet</Badge> : <Badge tone="neutral">Not set</Badge>}{p ? <SettingBadge code={p.state} /> : null}</p>
                          <p className="cc-rule__desc">{r.desc}</p>
                        </div>
                        {input(r)}
                        <div className="cc-eff">
                          <span className="cc-eff__label">Effective from</span>
                          <span className="cc-eff__date">{n ? fmtAtLong(n.effective_from) : 'Not set'}</span>
                          <span className="cc-eff__sub">{p ? `Proposed by ${p.created_by_name ?? 'a staff member'}, waiting for the owner` : n ? (n.provenance === 2 ? `Set by ${n.created_by_name ?? 'the owner'}` : 'Reference default') : r.key === 'retention_location_trail_days' ? 'No period found: no location is recorded until one is saved (at most 90 days)' : blocking(r.key) ? need.get(r.key)?.blocks ?? 'Owner to decide' : need.get(r.key)?.off_means ? `Not set means: ${need.get(r.key)!.off_means}` : 'Owner to decide'}</span>
                        </div>
                        <p className="cc-rule__fwd"><Icon name="info" size={16} /><span>{r.fwd}{p ? ` Proposed: ${show(p.value)} from ${fmtAtLong(p.effective_from)}.` : ''}</span></p>
                      </li>
                    );
                  })}</ul>
                </Card>
              ))}
              {visible.length === 0 ? <Card><p className="cc-item__why">No rule matches these filters.</p></Card> : null}
            </div>

            <div className="cc-col">
              <Card boxed title="Waiting for the owner" subtitle={`${waiting.length} proposed ${waiting.length === 1 ? 'change' : 'changes'}.`}>
                {waiting.length === 0 ? <p className="cc-item__why">Nothing is waiting. A change with a later effective date waits here until it starts.</p> : waiting.map(w => (
                  <div className="cc-save" key={w.setting_id}>
                    <dl className="cc-kv">
                      <dt>Rule</dt><dd>{w.key.replace(/_/g, ' ')}</dd>
                      <dt>Now</dt><dd>{show(cur(w.key)?.value ?? 'Not set')}</dd>
                      <dt>Proposed</dt><dd>{show(w.value)}</dd>
                      <dt>Effective from</dt><dd>{fmtAtLong(w.effective_from)}</dd>
                      <dt>Proposed by</dt><dd>{w.created_by_name ?? 'Not a staff member'}</dd>
                    </dl>
                    <p className="cc-item__why">Reason given: {w.note ?? 'none recorded'}.</p>
                    <p className="cc-item__why">It starts by itself on its date. Approve adds an audit entry. Reject removes it and keeps the value now in force.</p>
                    <div className="cc-save__btns">
                      <Button variant="primary" size="sm" icon="check" disabled={!isOwner} onClick={() => setDecide({ row: w, decision: 'approve' })}>Approve</Button>
                      <Button variant="secondary" size="sm" icon="x" disabled={!isOwner} onClick={() => setDecide({ row: w, decision: 'reject' })}>Reject</Button>
                    </div>
                  </div>
                ))}
              </Card>
              <Card title="Save changes" subtitle="Changed values are saved as new rows. A later effective date makes them proposed until that date.">
                <div className="cc-save">
                  <Input label="Effective from" type="date" value={eff} onChange={e => setEff(e.target.value)} hint="Empty means now. Takes effect at the next day close on or after this date. Closed days cannot change." />
                  <Input label="Reason for change" placeholder="Required for every change" value={reason} onChange={e => setReason(e.target.value)} />
                  {err ? <Alert tone="danger">{errorMessage(err)}</Alert> : null}
                  {done ? <Alert tone="success">{done}</Alert> : null}
                  <div className="cc-save__btns">
                    <Button variant="primary" icon="save" disabled={busy || !isOwner || changed.length === 0 || !reason.trim()} onClick={save}>{eff && eff > todayIn() ? 'Save as proposed' : 'Save now'}</Button>
                    <Button variant="ghost" onClick={() => { setDraft({}); setErr(null); setDone(null); }} disabled={changed.length === 0}>Discard changes</Button>
                  </div>
                  {!isOwner && me.status === 'ready' ? <p className="cc-save__note">Only the owner can save settings.</p> : null}
                  <p className="cc-save__note">{changed.length} {changed.length === 1 ? 'value' : 'values'} changed. Each save adds a new row with who made it, the reason and the effective date. Nothing is overwritten.</p>
                </div>
              </Card>
              <Card title="Change history" subtitle={`Newest first. ${(history.data ?? []).length} owner changes.`}>
                <Status status={history.status} error={history.error} onRetry={history.reload} empty={(history.data ?? []).length === 0} emptyTitle="No owner changes yet" emptyText="Reference defaults are not listed here. A value the owner sets appears here.">
                  <ul className="cc-list">
                    {(history.data ?? []).map(h => (
                      <li key={h.setting_id}>
                        <div className="cc-item__head">
                          <p className="cc-item__title">{h.key.replace(/_/g, ' ')}, {show(h.value)}</p>
                          <SettingBadge code={h.state} />
                        </div>
                        <p className="cc-item__why">Effective {fmtAtLong(h.effective_from)}.{h.effective_to ? ` Replaced ${fmtAtLong(h.effective_to)}.` : ''}{h.created_by_name ? ` ${h.state === SETTING_STATE.scheduled ? 'Proposed' : 'Set'} by ${h.created_by_name}.` : ''}{h.note ? ` ${h.note}` : ''}</p>
                      </li>
                    ))}
                  </ul>
                </Status>
              </Card>
            </div>
          </div>
        </Status>
        <ConfirmDialog open={!!decide} danger={decide?.decision === 'reject'} title={`${decide?.decision === 'reject' ? 'Reject' : 'Approve'} the change to ${decide?.row.key.replace(/_/g, ' ') ?? ''}`}
          body={decide ? `Proposed ${show(decide.row.value)} from ${fmtAtLong(decide.row.effective_from)}.` : undefined} confirmLabel={decide?.decision === 'reject' ? 'Reject' : 'Approve'}
          onCancel={() => setDecide(null)} onConfirm={async r => { await api.post(`/v1/setting-changes/${decide!.row.setting_id}/decision`, { decision: decide!.decision, reason_text: r } satisfies SettingDecisionBody); setDecide(null); rows.reload(); history.reload(); }} />
        <Foot
          items={[
            { term: 'Early window', definition: 'Minutes before the shift start from which a check-in counts for that shift.' },
            { term: 'Late window', definition: 'Minutes after the shift start before a check-in is marked late.', formula: 'late = first check-in > shift start + late window' },
            { term: 'Attendance at any post', definition: "When on, a check-in inside any post's geo-fence is accepted and flagged for a supervisor." },
            { term: 'Auto-inactivity', definition: 'A staff record turns inactive after the set run of absence days with no leave and no reason.', formula: 'inactive when consecutive unexplained absence days >= days set' },
            { term: 'Exception due-by', definition: 'Minutes a supervisor has to clear an exception after it is raised.' },
            { term: 'Escalation', definition: 'An exception still open past its due-by plus the escalate-after time moves to the escalation role.' },
            { term: 'Effective from', definition: 'The first moment a value applies. A change applies forward only, from the next day close.' },
            { term: 'Overtime flag', definition: 'Minutes on duty at one post, back to back, before a stretch is flagged. Past 24 and past 36 hours are two bands.' },
            { term: 'PIN lockout limit', definition: 'Wrong PIN tries in a row before the field app locks.' },
            { term: 'Proposed, In force, Not set', definition: 'A change with a later effective date is Proposed (scheduled) until it starts, then In force. The value it replaces stays in the history. Not set means no value exists yet.' },
          ]}
          notes="Rules without a value are open keys: the owner sets them before go-live. A proposed change starts on its date; approving adds an audit entry and rejecting drops it. Auto-inactivity and the overtime flags are refused until a rule reads them."
          sources="Screen ADM-13 in SCREEN-LIST.md section 10 and card S46. Routes E36, E37. Setting keys in backend/src/db/schema.ts." />
      </Body>
    </Scope>
  );
}
