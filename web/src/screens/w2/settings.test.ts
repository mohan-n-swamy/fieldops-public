import { describe, expect, it } from 'vitest';
import { ApiError, errorMessage } from '@/api';
import { DAY_MARK } from '@backend/shared/state-codes';
import { settingError } from './common';
import { toMarkRows } from './useMarks';

describe('settingError', () => {
  it('says what E37 refused, in words', () => {
    expect(settingError(new ApiError(409, 'rule_not_built', 'auto_inactivity_days'))).toMatch(/No rule reads this value yet/);
    expect(settingError(new ApiError(422, 'unknown_key', 'break_allowance_min'))).toMatch(/does not know this key/);
    expect(settingError(new ApiError(409, 'change_already_scheduled', 'x'))).toMatch(/already waiting/);
    expect(settingError(new ApiError(409, 'something_else', 'x'))).toBe(errorMessage(new ApiError(409, 'something_else', 'x')));
  });
});
describe('toMarkRows', () => {
  it('turns E104 mark words into DAY_MARK codes', () => {
    const r = toMarkRows([{ work_date: '2026-11-10', mark: 'P', worked_minutes: 480 }, { work_date: '2026-11-11', mark: 'ZZ', worked_minutes: 0 }]);
    expect(r.map(x => x.mark)).toEqual([DAY_MARK.P, 0]);
  });
});
