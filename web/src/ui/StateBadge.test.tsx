import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ATTENDANCE_EVENT_STATE, EXCEPTION_ITEM_STATE, LIVE_PRESENCE_STATE, PLACES } from '@backend/shared/state-codes';
import { StateBadge } from './StateBadge';
import { stateAlias, stateLabel, stateTone } from './aliases';

describe('state alias table', () => {
  it('maps an integer code to its alias and a readable label', () => {
    expect(stateAlias(EXCEPTION_ITEM_STATE.open)).toEqual({ place: 'exception-item', alias: 'open' });
    expect(stateLabel(LIVE_PRESENCE_STATE.on_duty_offline)).toBe('On duty offline');
    expect(stateTone(ATTENDANCE_EVENT_STATE.accepted)).toBe('success');
    expect(stateTone(ATTENDANCE_EVENT_STATE.declined)).toBe('danger');
  });
  it('knows every code in state-codes.ts, and shows an unknown code as a number, never a word', () => {
    for (const p of Object.values(PLACES)) for (const code of Object.values(p.states)) expect(stateAlias(code as number)).not.toBeNull();
    expect(stateLabel(9999)).toBe('State 9999');
  });
  it('StateBadge renders the alias for the code', () => {
    render(<StateBadge code={4202} />);
    expect(screen.getByText('Open')).toBeTruthy();
  });
});
