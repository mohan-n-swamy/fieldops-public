// Region and branch scope plus a date range, shared by the four report kind views. day-marks needs one branch, so there is no "all branches".
import { useState } from 'react';
import type { BranchRow } from '@backend/shared/wire';
import { FilterBand, Input, Select } from '@/ui';
import { todayIn, useBranches, useRegions } from './common';

export function useScope(defFrom: (today: string) => string, defTo: (today: string) => string) {
  const branches = useBranches(), regions = useRegions();
  const [region, setRegion] = useState(''), [branchId, setBranchId] = useState(''), [from, setFrom] = useState(''), [to, setTo] = useState('');
  const bList = (branches.data ?? []).filter(b => !region || b.region_ref === region);
  const branch: BranchRow | undefined = bList.find(b => b.branch_id === branchId) ?? bList[0];
  const today = todayIn(branch?.time_zone);
  return { branch, bid: branch?.branch_id ?? '', today, from: from || defFrom(today), to: to || defTo(today), region, regions: regions.data ?? [], bList, setRegion, setBranchId, setFrom, setTo };
}
export type RepScope = ReturnType<typeof useScope>;

export function ScopeBand({ s, children, noRange }: { s: RepScope; children?: React.ReactNode; noRange?: boolean }) {
  return (
    <FilterBand>
      {noRange ? null : <><Input label="From" type="date" value={s.from} onChange={e => s.setFrom(e.target.value)} /><Input label="To" type="date" value={s.to} onChange={e => s.setTo(e.target.value)} /></>}
      <Select label="Region" value={s.region} onChange={e => { s.setRegion(e.target.value); s.setBranchId(''); }} options={[{ value: '', label: 'All regions' }, ...s.regions.map(r => ({ value: r.region_id, label: r.name }))]} />
      <Select label="Branch" value={s.bid} onChange={e => s.setBranchId(e.target.value)} options={s.bList.length ? s.bList.map(b => ({ value: b.branch_id, label: b.name })) : [{ value: '', label: 'No branch' }]} />
      <Select label="Post" disabled hint="Posts are not on a mark" options={['All posts']} />
      {children}
    </FilterBand>
  );
}
