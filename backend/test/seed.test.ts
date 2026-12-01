import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Client } from 'pg';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { connect, errCode, fixtures } from './helpers';

const SEED = readFileSync(join(__dirname, '../src/db/seed/0001_defaults.sql'), 'utf8');
let db: Client;
beforeAll(async () => { db = await connect(); });
afterAll(async () => { await db.end(); });

async function runSeed(org: string | null, actor: string | null) {
  await db.query(`select set_config('fieldops.org_id', $1, true), set_config('fieldops.seed_actor', $2, true)`, [org ?? '', actor ?? '']);
  await db.query(SEED);
}

describe('seed: setting and leave-policy defaults', () => {
  it('STOPs when the org id or actor is not given, or the org does not exist', async () => {
    await db.query('begin');
    try {
      await db.query('savepoint a');
      await expect(runSeed(null, null)).rejects.toThrow(/STOP/);
      await db.query('rollback to savepoint a');
      await db.query('savepoint b');
      await expect(runSeed(randomUUID(), randomUUID())).rejects.toThrow(/STOP: org .* does not exist/);
      await db.query('rollback to savepoint b');
    } finally { await db.query('rollback'); }
  });

  it('seeds 36 settings (8 from 0007, 15 owner defaults from 0008, 4 from 0010 incl. the 90-day location retention, R12, 9 cold-start keys from 0011) and 7 leave policies, effective from the org creation, once', async () => {
    await db.query('begin');
    try {
      const f = await fixtures(db);
      await runSeed(f.org, f.actor);
      await runSeed(f.org, f.actor); // second run adds nothing
      const s = await db.query(`select key, value, unit, provenance, state, effective_from = (select created_at from org where org_id = $1) as from_org from setting where org_ref = $1 order by key`, [f.org]);
      expect(s.rows.length).toBe(36);
      const byKey = Object.fromEntries(s.rows.map((r) => [r.key, r]));
      // 0011 cold start: the nine keys a punch, the jobs and the exception queue read
      expect(Object.fromEntries(['clock_skew_tolerance_ms', 'geo_tolerance_m', 'geo_accuracy_max_m', 'geo_fix_max_age_s', 'geo_max_speed_mps', 'adapter_deadline_ms', 'name_noise_tokens', 'media_wait_budget_s', 'exception_due_minutes']
        .map((k) => [k, [byKey[k]?.value, byKey[k]?.unit, byKey[k]?.provenance, byKey[k]?.from_org]])))
        .toEqual({ clock_skew_tolerance_ms: [300000, 'ms', 1, true], geo_tolerance_m: [25, 'm', 1, true], geo_accuracy_max_m: [100, 'm', 1, true], geo_fix_max_age_s: [300, 's', 1, true],
          geo_max_speed_mps: [50, 'm/s', 1, true], adapter_deadline_ms: [5000, 'ms', 1, true], name_noise_tokens: [[], 'json', 1, true], media_wait_budget_s: [600, 's', 1, true], exception_due_minutes: [120, 'min', 1, true] });
      expect(byKey.web_sign_in_max_failures.value).toBe(5);
      expect(byKey.web_sign_in_link_ttl_min.value).toBe(1440);
      expect(byKey.web_password_min_length.value).toBe(12);
      expect(byKey.offline_after_s.value).toBe(600);
      expect(byKey.weekly_off_days.value).toEqual([7]);
      expect(byKey.correction_reasons.value).toEqual([1, 2, 3, 4, 5, 6, 7]);
      expect(byKey.exception_escalate_after_min.value).toBe(30);
      expect(byKey.exception_escalate_to_role.value).toBe('ops_head');
      expect(byKey.web_session_idle_min.value).toBe(720);
      expect(byKey.phone_session_days.value).toBe(30);
      expect(byKey.pin_max_failures.value).toBe(5);
      expect(byKey.phone_activation_ttl_min.value).toBe(1440);
      expect(byKey.pin_length.value).toBe(6);
      expect(byKey.sync_batch_max.value).toBe(50);
      expect(byKey.sync_backoff.value).toEqual([5000, 30000, 120000, 600000]);
      expect(byKey.post_geo_radius_m.value).toBe(300);
      expect(byKey.schedule_late_threshold_min.value).toBe(100);
      expect(byKey.ot_same_site_24h_min.value).toBe(1440);
      expect(byKey.ot_same_site_36h_min.value).toBe(2160);
      expect(byKey.early_window_min.value).toBe(180);
      expect(byKey.allow_any_site.value).toBe(false);
      expect(byKey.late_window_min.value).toBe(180);
      for (const r of s.rows) { expect(r.provenance, r.key).toBe(1); expect(r.state, r.key).toBe(6302); expect(r.from_org, r.key).toBe(true); }
      const p = await db.query(`select leave_type, entitlement_x100, accrual_per_month_x100, carry_forward_max_x100, attachment_after_days, provenance from leave_policy where org_ref = $1 order by leave_type`, [f.org]);
      expect(p.rows.length).toBe(7);
      expect(p.rows[0]).toMatchObject({ leave_type: 1, entitlement_x100: 1200 });
      expect(p.rows[1]).toMatchObject({ leave_type: 2, entitlement_x100: 1000, attachment_after_days: 2 });
      expect(p.rows[2]).toMatchObject({ leave_type: 3, entitlement_x100: 1500, accrual_per_month_x100: 125, carry_forward_max_x100: 500 });
      expect(p.rows[4]).toMatchObject({ leave_type: 5, entitlement_x100: 300 });
      for (const r of p.rows) expect(r.provenance).toBe(1);
    } finally { await db.query('rollback'); }
  });

  it('the config role seeds a new org in the create-org transaction (SECURITY DEFINER writes leave_policy)', async () => {
    await db.query('begin');
    try {
      const f = await fixtures(db);
      await db.query('set local role fo_config');
      expect(await errCode(db, `insert into leave_policy (policy_id, org_ref, leave_type, name, provenance, valid_from, created_at, created_by, state)
        values ($1, $2, 1, 'x', 2, current_date, now(), $3, 2702)`, [randomUUID(), f.org, f.actor]), 'no direct leave_policy write').toBe('42501');
      await db.query('select seed_org_defaults($1, $2)', [f.org, f.actor]);
      await db.query('select seed_org_defaults($1, $2)', [f.org, f.actor]); // a second call adds nothing
      const n = await db.query(`select (select count(*) from setting where org_ref = $1)::int s, (select count(*) from leave_policy where org_ref = $1)::int p`, [f.org]);
      expect(n.rows[0]).toEqual({ s: 36, p: 7 });
    } finally { await db.query('rollback'); }
  });

  it('does not seed a vendor-only or open key', async () => {
    await db.query('begin');
    try {
      const f = await fixtures(db);
      await runSeed(f.org, f.actor);
      const r = await db.query(`select key from setting where org_ref = $1 and key in
        ('face_match_min','kyc_match_min','kyc_near_min','kyc_retry_budget','face_api_endpoint','kyc_api_endpoint','auto_inactivity_days','late_grace','no_show_after_min','notice_live_requires_counsel','day_close_open_exceptions','onboarding_required_kyc_sources')`, [f.org]);
      expect(r.rows).toEqual([]);
    } finally { await db.query('rollback'); }
  });
});
