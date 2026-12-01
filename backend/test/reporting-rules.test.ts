// C17 pure rules: period checks, CSV cells and the file layout. No database.
import { describe, expect, it } from 'vitest';
import { checkExport, csvCell, markWord, payrollCsv } from '../src/modules/reporting';
import { DAY_MARK } from '../src/shared/state-codes';

describe('C17 reporting rules', () => {
  it('checkExport: dates, order, at most 62 days, csv only', () => {
    expect(checkExport({ from: '2026-11-01', to: '2026-11-30' })).toBeNull();
    expect(checkExport({ from: '2026-11-01', to: '2026-11-30', format: 'csv' })).toBeNull();
    expect(checkExport({ from: '2026-11-30', to: '2026-11-01' })).toBe('bad_period');
    expect(checkExport({ from: '2026-02-30', to: '2026-03-01' })).toBe('bad_period');
    expect(checkExport({ from: '2026-11-01T00:00:00Z', to: '2026-11-02' })).toBe('bad_period');
    expect(checkExport({ from: '2026-01-01', to: '2026-03-03' })).toBeNull();               // 62 days: the limit
    expect(checkExport({ from: '2026-01-01', to: '2026-03-04' })).toBe('period_too_long'); // 63 days
    expect(checkExport({ from: '2026-11-01', to: '2026-11-02', format: 'xlsx' })).toBe('bad_format');
  });
  it('csvCell quotes separators and keeps a formula-looking value as text', () => {
    expect(csvCell('E001')).toBe('E001');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('=SUM(A1)')).toBe("'=SUM(A1)");
    expect(csvCell('-1')).toBe("'-1");
    expect(csvCell('@x,y')).toBe(`"'@x,y"`);
  });
  it('payrollCsv: header, one line per staff and day ordered by code then date, CRLF', () => {
    const s = '00000000-0000-4000-8000-000000000001';
    const csv = payrollCsv([
      { employee_code: 'E2', staff_ref: s, work_date: '2026-11-02', mark: DAY_MARK.A, worked_minutes: 0, provisional: true },
      { employee_code: 'E1', staff_ref: s, work_date: '2026-11-02', mark: DAY_MARK.P, worked_minutes: 480, provisional: false },
      { employee_code: 'E1', staff_ref: s, work_date: '2026-11-01', mark: DAY_MARK.WO, worked_minutes: 0, provisional: false },
    ]);
    expect(csv.split('\r\n')).toEqual([
      'employee_code,staff_ref,work_date,mark,worked_minutes,provisional',
      `E1,${s},2026-11-01,WO,0,false`, `E1,${s},2026-11-02,P,480,false`, `E2,${s},2026-11-02,A,0,true`, '']);
    expect(payrollCsv([])).toBe('employee_code,staff_ref,work_date,mark,worked_minutes,provisional\r\n');
    expect(markWord(DAY_MARK.HOL)).toBe('HOL');
    expect(() => markWord(99)).toThrow('unknown day mark 99');
  });
});
