-- 0011 cold start (loop 4). A blank install (migrate + bootstrap) must be able to take a check-in without anyone first finding nine keys on ADM-13.
-- The walk of 2026-11-12 found them unset: every phone punch was held "clock differs", a punch with a selfie could not be evaluated, and the media job stopped on it.
-- Nine keys are seeded as owner defaults (provenance 1), in force from the org's created_at like every other seed, so a punch made before this migration
-- also finds them (settings are read at the punch's own instant). A key that already has an org-level row (set by the owner) is left alone.
-- Deliberately NOT seeded (unset has a documented meaning): no_show_after_min (unset = the no-show job marks nothing; it changes assignments, so it stays an opt-in),
-- day_close_open_exceptions (unset = carry), retention_*_days (unset = keep; a DPDP decision), notice_live_requires_counsel (a legal decision: tools/bootstrap/trial-setup.sh asks),
-- the vendor keys (face_match_min and the rest: NEEDS_LIVE_WIRE), and the keys no rule reads yet (auto_inactivity_*, ot_same_site_*, late_grace, onboarding_required_kyc_sources).
create function seed_cold_start_defaults(p_org uuid, p_actor uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_at timestamptz;
begin
  select created_at into v_at from org where org_id = p_org;
  if v_at is null then
    raise exception 'STOP: org % does not exist. Create the org through the product first.', p_org using errcode = '23503';
  end if;
  insert into setting (setting_id, org_ref, scope_kind, branch_ref, key, value, unit, provenance, effective_from, note, created_at, created_by, state)
  select gen_random_uuid(), p_org, 1, null, s.key, s.value::jsonb, s.unit, 1, v_at, s.note, now(), p_actor, 6302
  from (values
    ('clock_skew_tolerance_ms', '300000', 'ms',  'owner default (loop 4): how far a phone clock may differ from the server before the punch is held "clock differs"; 5 minutes'),
    ('geo_tolerance_m',         '25',     'm',   'owner default (loop 4): metres beyond a post''s radius that still count as inside'),
    ('geo_accuracy_max_m',      '100',    'm',   'owner default (loop 4): a location fix less accurate than this is low trust'),
    ('geo_fix_max_age_s',       '300',    's',   'owner default (loop 4): a location fix older than this at the punch is low trust'),
    ('geo_max_speed_mps',       '50',     'm/s', 'owner default (loop 4): travel faster than this between two punches is bad trust (180 km/h)'),
    ('adapter_deadline_ms',     '5000',   'ms',  'owner default (loop 4): longest a vendor call (face, KYC) may take before the answer is "unavailable"'),
    ('name_noise_tokens',       '[]',     'json','owner default (loop 4): words dropped before two names are compared by the KYC vendor; none until a vendor is wired'),
    ('media_wait_budget_s',     '600',    's',   'owner default (loop 4): how long a punch waits for its selfie before it is checked without it (then held for a person)'),
    ('exception_due_minutes',   '120',    'min', 'owner default (loop 4): minutes from raising to the due time of an exception')
  ) as s(key, value, unit, note)
  where not exists (select 1 from setting x where x.org_ref = p_org and x.branch_ref is null and x.key = s.key);
end $$;
revoke all on function seed_cold_start_defaults(uuid, uuid) from public;

alter function seed_org_defaults(uuid, uuid) rename to seed_org_defaults_0010;
revoke all on function seed_org_defaults_0010(uuid, uuid) from public, fo_config;
create function seed_org_defaults(p_org uuid, p_actor uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform seed_org_defaults_0010(p_org, p_actor);
  perform seed_cold_start_defaults(p_org, p_actor);
end $$;
revoke all on function seed_org_defaults(uuid, uuid) from public;
grant execute on function seed_org_defaults(uuid, uuid) to fo_config;

-- The org that already exists gets the same nine rows (a key the owner already set is skipped).
select seed_cold_start_defaults(o.org_id, o.created_by) from org o;
