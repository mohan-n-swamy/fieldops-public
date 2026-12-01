import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { BarChart, Breadcrumbs, DataTable, Meter, Pager, usePages } from '@/ui';

describe('shared layer', () => {
  it('DataTable: a two-argument render gets (value, row); a one-argument render still gets the row', () => {
    const rows = [{ id: 'a', n: 7 }];
    render(<DataTable rows={rows} columns={[
      { key: 'n', label: 'N', render: (v, r) => <span>{`v=${v} r=${r.id}`}</span> },
      { key: 'id', label: 'Id', render: (r: { id: string }) => <span>{`row=${r.id}`}</span> },
    ]} />);
    expect(screen.getByText('v=7 r=a')).toBeTruthy();
    expect(screen.getByText('row=a')).toBeTruthy();
  });
  it('Meter showValue prints the share to one decimal, or the string it is given', () => {
    const { rerender } = render(<Meter value={80} showValue />);
    expect(screen.getByText('80.0%')).toBeTruthy();
    rerender(<Meter value={3} max={4} showValue="3 of 4" />);
    expect(screen.getByText('3 of 4')).toBeTruthy();
  });
  it('Breadcrumbs: links for parents, the current page marked', () => {
    render(<Breadcrumbs items={[{ label: 'Users', href: '#/users' }, { label: 'Supervisors' }]} />);
    expect(screen.getByText('Users').getAttribute('href')).toBe('#/users');
    expect(screen.getByText('Supervisors').getAttribute('aria-current')).toBe('page');
  });
  it('BarChart: heights share one scale and a zero value keeps a 2px stub', () => {
    const { container } = render(<BarChart height={100} max={200} data={[{ label: 'a', value: 100, colour: 'red' }, { label: 'b', value: 0, colour: 'blue' }]} />);
    const bars = container.querySelectorAll<HTMLElement>('.ui-bars__bar');
    expect(bars[0]!.style.height).toBe('50px');
    expect(bars[1]!.style.height).toBe('2px');
  });
  it('Pager and usePages: Next stores the cursor, Previous goes back to the same page', async () => {
    const pages: Record<string, { items: number[]; next_cursor: string | null }> = { first: { items: [1, 2], next_cursor: 'c2' }, c2: { items: [3], next_cursor: null } };
    const fetchPage = vi.fn(async (c: string | null) => pages[c ?? 'first']!);
    const { result } = renderHook(() => usePages<number>(fetchPage, [], 2));
    await waitFor(() => expect(result.current.rows).toEqual([1, 2]));
    expect(result.current.hasPrev).toBe(false);
    act(() => result.current.next());
    await waitFor(() => expect(result.current.rows).toEqual([3]));
    expect([result.current.from, result.current.to, result.current.hasNext]).toEqual([3, 3, false]);
    act(() => result.current.prev());
    await waitFor(() => expect(result.current.rows).toEqual([1, 2]));
    const onNext = vi.fn();
    render(<Pager from={1} to={2} total={1300} hasPrev={false} hasNext onPrev={() => undefined} onNext={onNext} />);
    expect(screen.getByText('1 to 2 of 1,300 records')).toBeTruthy();
    fireEvent.click(screen.getByText('Next'));
    expect(onNext).toHaveBeenCalled();
  });
});
