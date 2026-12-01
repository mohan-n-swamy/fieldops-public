import { describe, expect, it } from 'vitest';
import { csvEscape } from './kit';

describe('csvEscape', () => {
  it('quotes commas, quotes and newlines', () => {
    expect(csvEscape('a,b')).toBe('"a,b"');
    expect(csvEscape('say "hi"')).toBe('"say ""hi"""');
    expect(csvEscape(null)).toBe('');
  });
  it('defuses a spreadsheet formula in a name', () => {
    for (const bad of ['=HYPERLINK("http://x")', '+1', '-1', '@SUM(A1)', '\tx']) expect(csvEscape(bad).replace(/^"/, '')).toMatch(/^'/);
    expect(csvEscape(-5)).toBe('-5');   // a real number stays a number
  });
});
