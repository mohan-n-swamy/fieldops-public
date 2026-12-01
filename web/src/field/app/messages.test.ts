import { describe, expect, it } from 'vitest';
import { apiRole } from './api';
import { LANGS, say } from './messages';

describe('messages table', () => {
  it('answers a refusal code in plain words, and a code it does not know with the generic line', () => {
    expect(say('locked')).toBe(LANGS.en.locked);
    expect(say('nonsense_code')).toBe('Something went wrong. Try again.');
  });
  it('has a word for every exception kind alias', () => {
    for (const a of ['failed_check', 'late_login', 'missed_punch', 'sync_conflict', 'late_sync_after_close', 'geo_exit', 'post_short']) expect(LANGS.en[`exception.${a}`], a).toBeTruthy();
  });
});

describe('apiRole', () => {
  it('maps the server role_key like the server does: three named roles, everything else is a field worker', () => {
    expect(['owner', 'ops_head', 'supervisor', 'technician', 'sales', null].map(apiRole)).toEqual(['owner', 'ops_head', 'supervisor', 'field_worker', 'field_worker', 'field_worker']);
  });
});
