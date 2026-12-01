import { useEffect, useState } from 'react';
import { Select } from '@/ui';
import type { Dir, Scope } from './lib';

/** Region, Branch, Post selects (the cc-filters slots of the mocks). Post stays off until a branch is picked. */
export function ScopeSelects({ dir, scope, onChange, post = true }: { dir: Dir | null; scope: Scope; onChange: (s: Scope) => void; post?: boolean }) {
  const regions = [{ value: '', label: 'All regions' }, ...(dir?.regions ?? []).map(r => ({ value: r.region_id, label: r.name }))];
  const branches = [{ value: '', label: 'All branches' }, ...(dir?.branches ?? []).filter(b => !scope.region || b.region_ref === scope.region).map(b => ({ value: b.branch_id, label: b.name }))];
  const posts = [{ value: '', label: 'All posts' }, ...(dir?.posts ?? []).filter(p => p.branch_ref === scope.branch).map(p => ({ value: p.post_id, label: p.name }))];
  return (
    <>
      <Select label="Region" options={regions} value={scope.region} onChange={e => onChange({ region: e.target.value, branch: '', post: '' })} />
      <Select label="Branch" options={branches} value={scope.branch} onChange={e => onChange({ ...scope, branch: e.target.value, post: '' })} />
      {post ? <Select label="Post" options={posts} value={scope.post} disabled={!scope.branch} hint={scope.branch ? undefined : 'Pick a branch first'} onChange={e => onChange({ ...scope, post: e.target.value })} /> : null}
    </>
  );
}

/** Re-renders once a minute so "updated" and "minutes ago" stay true without a read. */
export function useNow(everyMs = 60_000) {
  const [now, set] = useState(() => new Date());
  useEffect(() => { const t = setInterval(() => set(new Date()), everyMs); return () => clearInterval(t); }, [everyMs]);
  return now;
}

export const pct = (n: number, of: number) => (of > 0 ? (n / of * 100).toFixed(1) : '0.0') + '%';
export const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;
