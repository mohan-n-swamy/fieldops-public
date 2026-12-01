-- 0010_r10_r11: the four decisions of 2026-11-12 (D-LOC continuous location, D-KYC manual PAN and bank, D-FACE face for every field role, D-LANG six-language notices).
-- Appended; 0001 to 0009 are applied on a live database and are not edited. Everything here is safe on a database that already holds rows:
-- a new NOT NULL column is added with a default and the default is dropped in the same file; a new CHECK on an old table does not exist.
-- Conventions as 0001: ids are uuid minted by code, no column keeps a default, every instant is timestamptz (E4), state is integer xxyy (E1/E1a).
-- No new DB role (a role is cluster-wide). New place: 78 kyc identifier. location_point has no state: it is a plain personal-data table, not history.

-- ---- 1. consent_notice: the five machine-drafted translations are marked, and the flag is not shown to the worker. Old rows read false. ----
alter table consent_notice add column needs_native_review boolean not null default false;
alter table consent_notice alter column needs_native_review drop default;

-- ---- 2. location_point (D-LOC). Owner fo_attendance. PERSONAL DATA, not E5 history: the retention job and an erase request DELETE rows (only fo_attendance may). ----
-- One row is one GPS fix the phone took on shift. recorded_at is the phone clock exactly as sent (the resend key); effective_at is the same instant corrected for a skewed
-- phone clock the way a punch is (stampClock), and is what every read, the retention sweep and the shift test use. The server judged the point against the person's punches at
-- effective_at before it stored it, so shift_event_ref
-- is the check-in that opened that shift. Idempotent per device and recorded_at, so an offline queue can resend. lat/lng are integers x 1e6 (E3).
-- source: 1 device gps, 2 network or fused, 3 other. inside_fence is set for a post-bound role, null for a mobile role (no single post).
create table location_point (
  point_id        uuid primary key,
  staff_ref       uuid not null references staff(staff_id),
  device_ref      uuid not null references device(device_id),
  shift_event_ref uuid not null references attendance_event(event_id),
  post_ref        uuid not null references post(post_id),
  branch_ref      uuid not null references branch(branch_id),
  work_date       date not null,
  recorded_at     timestamptz not null,
  effective_at    timestamptz not null,
  received_at     timestamptz not null,
  lat_e6          integer not null,
  lng_e6          integer not null,
  accuracy_m      integer,
  mock_location   boolean not null,
  source          smallint not null,
  inside_fence    boolean,
  check (lat_e6 between -90000000 and 90000000),
  check (lng_e6 between -180000000 and 180000000),
  check (accuracy_m is null or accuracy_m >= 0),
  check (source between 1 and 3),
  unique (device_ref, recorded_at)
);
create index location_point_staff_time_ix on location_point (staff_ref, effective_at desc);   -- a person's day, and the last point per on-duty person
create index location_point_time_ix on location_point (effective_at);                         -- the retention sweep
create index location_point_shift_ix on location_point (shift_event_ref, effective_at desc);
grant select on location_point to fo_reader;
grant insert, delete on location_point to fo_attendance;

-- The feed nudge of the trail asks "when was this person's last location.updated" on every batch: a small partial index keeps that off a scan of the whole log.
create index event_log_location_ix on event_log (staff_ref, at desc) where kind = 'location.updated';

-- ---- 3. kyc_identifier (D-KYC, place 78). Owner fo_onboarding. The PAN and the bank account the enroller typed, so the reviewer can check them against the papers. ----
-- Erasable: an erase request or the retention job nulls the five value columns and moves the row to 7802; the fact that a check was done stays on kyc_check
-- and in the audit trail (neither holds the number). The name-check decision is the reviewer's: 1 the names match the record, 2 overridden with a reason.
create table kyc_identifier (
  identifier_id       uuid primary key,
  staff_ref           uuid not null references staff(staff_id),
  case_ref            uuid not null references onboarding_case(case_id),
  pan_number          text,
  pan_name            text,
  bank_account_number text,
  ifsc                text,
  bank_holder_name    text,
  recorded_at         timestamptz not null,
  recorded_by         uuid not null,
  name_check_result   smallint,
  name_check_reason   text,
  name_check_by       uuid,
  name_check_at       timestamptz,
  erased_at           timestamptz,
  created_at          timestamptz not null,
  created_by          uuid not null,
  state               integer not null,
  check (state in (7801,7802)),
  check (pan_number is null or pan_number ~ '^[A-Z]{5}[0-9]{4}[A-Z]$'),
  check (ifsc is null or ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
  check (bank_account_number is null or bank_account_number ~ '^[0-9]{9,18}$'),
  check (name_check_result is null or name_check_result in (1,2)),
  check ((name_check_result is null) = (name_check_by is null) and (name_check_result is null) = (name_check_at is null)),
  check (name_check_result is distinct from 2 or length(trim(coalesce(name_check_reason, ''))) > 0),
  check ((state = 7802) = (erased_at is not null)),
  check (state = 7802 or (pan_number is not null and pan_name is not null and bank_account_number is not null and ifsc is not null and bank_holder_name is not null)),
  check (state = 7801 or (pan_number is null and pan_name is null and bank_account_number is null and ifsc is null and bank_holder_name is null))
);
create unique index kyc_identifier_live_uq on kyc_identifier (staff_ref) where state = 7801;
create index kyc_identifier_staff_ix on kyc_identifier (staff_ref);
create trigger kyc_identifier_no_delete before delete on kyc_identifier for each row execute function row_guard();
create trigger kyc_identifier_no_truncate before truncate on kyc_identifier for each statement execute function row_guard();
grant select on kyc_identifier to fo_reader;
grant insert, update on kyc_identifier to fo_onboarding;

-- ---- 4. D-KYC: nothing waits on Aadhaar or EPFO any more. A check of source 3 or 4 that was still asking the vendor is set aside (2506 superseded). ----
-- The rows stay readable. The write is a state change, which kyc_check_no_change allows. Done as the migration owner.
update kyc_check set state = 2506 where source in (3, 4) and state = 2501;

-- ---- 5. owner defaults for the trail (provenance 1). The retention window is seeded at 90 days, the most R12 allows (the settings write path refuses a longer value; an org may set it shorter). ----
-- retention_location_trail_days: how many days a location point is kept (R12: default 90, at most 90).
-- location_out_of_post_points: this many points in a row outside a post fence raise the out-of-location exception, once per shift.
-- location_stale_after_min: on duty, not on break, no point for this long shows "location lost" on the board.
-- location_capture_every_s: how often the phone takes a fix while on shift (the phone reads it).
create function seed_trail_defaults(p_org uuid, p_actor uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_at timestamptz;
begin
  select created_at into v_at from org where org_id = p_org;
  insert into setting (setting_id, org_ref, scope_kind, branch_ref, key, value, unit, provenance, effective_from, note, created_at, created_by, state)
  select gen_random_uuid(), p_org, 1, null, s.key, s.value::jsonb, s.unit, 1, v_at, s.note, now(), p_actor, 6302
  from (values
    ('location_out_of_post_points', '3',  'count', 'owner default (R10): points in a row outside the post fence before the out-of-location exception is raised, once per shift'),
    ('location_stale_after_min',    '10', 'min',   'owner default (R10): minutes with no location point, on duty and not on break, before the board shows "location lost"'),
    ('location_capture_every_s',    '60', 's',     'owner default (R10): seconds between two location fixes the phone takes while on shift'),
    ('retention_location_trail_days', '90', 'day' , 'owner default (R12): days a location point is kept; Mohan set 90 as the most, an org may set it shorter')
  ) as s(key, value, unit, note)
  where not exists (select 1 from setting x where x.org_ref = p_org and x.branch_ref is null and x.key = s.key);
end $$;
revoke all on function seed_trail_defaults(uuid, uuid) from public;
alter function seed_org_defaults(uuid, uuid) rename to seed_org_defaults_0009;
revoke all on function seed_org_defaults_0009(uuid, uuid) from public, fo_config;
create function seed_org_defaults(p_org uuid, p_actor uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform seed_org_defaults_0009(p_org, p_actor);
  perform seed_trail_defaults(p_org, p_actor);
end $$;
revoke all on function seed_org_defaults(uuid, uuid) from public;
grant execute on function seed_org_defaults(uuid, uuid) to fo_config;
-- Orgs that already exist get the same four rows.
select seed_trail_defaults(o.org_id, o.created_by) from org o;
