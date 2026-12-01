import { describe, expect, it } from 'vitest';
import { safeError } from '../src/shared/logsafe';

describe('safeError: a log line never carries a row, a coordinate or a PAN', () => {
  it('a database error keeps its code, table and constraint and loses the failing row and the value in the message', () => {
    const e = Object.assign(new Error('new row for relation "location_point" violates check constraint "location_point_lat_e6_check"'),
      { severity: 'ERROR', code: '23514', table: 'location_point', constraint: 'location_point_lat_e6_check', detail: 'Failing row contains (…, 12971600, 77594600, …).', where: 'PL/pgSQL' });
    const out = safeError(e);
    expect(out).toContain('23514'); expect(out).toContain('table=location_point'); expect(out).toContain('constraint=location_point_lat_e6_check');
    expect(out).not.toMatch(/12971600|77594600|Failing row/);
    const v = Object.assign(new Error('invalid input syntax for type integer: "ABCDE1234F"'), { severity: 'ERROR', code: '22P02', routine: 'pg_strtoint32' });
    expect(safeError(v)).not.toContain('ABCDE1234F');
  });
  it('another error keeps its message, with a PAN-shaped token masked', () => {
    expect(safeError(new Error('boom ABCDE1234F'))).not.toContain('ABCDE1234F');
    expect(safeError(new Error('boom'))).toContain('boom');
    expect(safeError(new Error('lat_e6=12971600 bank=123456789012'))).not.toMatch(/12971600|123456789012/);   // a coordinate or an account number in a plain message
  });
});
