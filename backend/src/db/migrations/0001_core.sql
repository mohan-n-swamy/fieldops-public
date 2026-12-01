-- 0001_core: org, setting, region, branch, post, schedule, staff, role, admin, consent_record, document.
-- C01 is DDL custodian (BACKEND-CONTRACT rule 1). Column authority: ENTITY-MODEL, SCOPE-SYNC-R9, and the owner components (C03 role/consent, C05 document).
-- Conventions: ids are uuid, minted by server code, no default. Every instant is timestamptz (E4). State is integer xxyy, no default (E1/E1a).
-- Money: none in this file (E3). Coordinates are integer degrees x 1,000,000.

-- ---- module database roles (BACKEND-CONTRACT rule 3). NOLOGIN groups; ops attaches login roles. No passwords here. ----
do $$
declare r text;
begin
  foreach r in array array[
    'fo_reader','fo_appender',
    'fo_config','fo_identity','fo_onboarding','fo_roster','fo_attendance','fo_history',
    'fo_dayledger','fo_leave','fo_reporting','fo_ops','fo_commandcenter'
  ] loop
    if not exists (select 1 from pg_roles where rolname = r) then
      execute format('create role %I nologin', r);
    end if;
  end loop;
end $$;
-- every module role reads every table; every writing module role may INSERT into audit_entry, event_log, outbox (fo_commandcenter is read-only).
-- The membership grants are guarded so a second database in the same cluster prints no NOTICE.
do $$
declare m text;
begin
  foreach m in array array['fo_config','fo_identity','fo_onboarding','fo_roster','fo_attendance','fo_history',
                           'fo_dayledger','fo_leave','fo_reporting','fo_ops','fo_commandcenter'] loop
    if not exists (select 1 from pg_auth_members am join pg_roles g on g.oid = am.roleid join pg_roles u on u.oid = am.member
                   where g.rolname = 'fo_reader' and u.rolname = m) then
      execute format('grant fo_reader to %I', m);
    end if;
    if m <> 'fo_commandcenter' and not exists (select 1 from pg_auth_members am join pg_roles g on g.oid = am.roleid join pg_roles u on u.oid = am.member
                   where g.rolname = 'fo_appender' and u.rolname = m) then
      execute format('grant fo_appender to %I', m);
    end if;
  end loop;
end $$;
grant usage on schema public to fo_reader;

-- btree_gist lets an exclusion constraint mix "=" on uuid/text with "&&" on a range (setting, assignment).
create extension if not exists btree_gist;

-- One guard for rows that are history (E5). tg_argv[0]: columns that may change (comma list).
-- tg_argv[1]: write-once columns (NULL to a value, once). Every other column is frozen. DELETE and TRUNCATE are refused.
create function row_guard() returns trigger language plpgsql as $$
declare
  free text[] := string_to_array(coalesce(tg_argv[0], ''), ',');
  once text[] := string_to_array(coalesce(tg_argv[1], ''), ',');
  o jsonb;
  n jsonb;
  c text;
begin
  if tg_op in ('DELETE', 'TRUNCATE') then
    raise exception '%: % denied (E5)', tg_table_name, tg_op using errcode = '42501';
  end if;
  o := to_jsonb(old);
  n := to_jsonb(new);
  if (n - free - once) is distinct from (o - free - once) then
    raise exception '%: only % may change; add a new row instead', tg_table_name, array_to_string(free || once, ', ') using errcode = '42501';
  end if;
  foreach c in array once loop
    if o ->> c is not null and (n -> c) is distinct from (o -> c) then
      raise exception '%: % is write-once', tg_table_name, c using errcode = '42501';
    end if;
  end loop;
  return new;
end $$;

-- ---- org (xx = 65) ----
create table org (
  org_id            uuid primary key,
  org_code          text not null unique,
  name              text not null,
  default_time_zone text not null,                 -- IANA name
  created_at        timestamptz not null,
  created_by        uuid not null,
  state             integer not null,
  check (state in (6501,6502))
);

-- ---- region (xx = 46). Optional grouping above branch. ----
create table region (
  region_id             uuid primary key,
  org_ref               uuid not null references org(org_id),
  region_key            text not null unique,
  name                  text not null,
  parent_region_ref     uuid references region(region_id),
  lead_supervisor_ref   uuid,                       -- staff: foreign key added after staff exists (below)
  created_at            timestamptz not null,
  created_by            uuid not null,
  state                 integer not null,
  check (state in (4601,4602,4603))
);

-- ---- branch (xx = 60). R9: replaces flat site as the location node. total_posts and assigned_users are derived, not stored. ----
create table branch (
  branch_id     uuid primary key,
  org_ref       uuid not null references org(org_id),
  branch_code   text not null unique,
  name          text not null,
  region_ref    uuid references region(region_id),  -- optional (R9)
  time_zone     text not null,                      -- IANA name; used to derive the local work date (lld 7.1)
  address       text,
  notes         text,
  created_at    timestamptz not null,
  created_by    uuid not null,
  state         integer not null,
  check (state in (6001,6002,6003))
);
create index branch_region_ix on branch (region_ref);

-- ---- post (xx = 61). R9: the geo-fence lives HERE. Each post carries its own lat/lng/radius. ----
-- geo_radius_m has no column default. The admin form is pre-filled from setting key post_geo_radius_m effective on the day of creation (seed: 300 m, reference-default).
create table post (
  post_id       uuid primary key,
  branch_ref    uuid not null references branch(branch_id),
  name          text not null,
  description   text,
  lat_e6        integer not null,
  lng_e6        integer not null,
  geo_radius_m  integer not null,
  created_at    timestamptz not null,
  created_by    uuid not null,
  state         integer not null,
  check (state in (6101,6102,6103)),
  check (lat_e6 between -90000000 and 90000000),
  check (lng_e6 between -180000000 and 180000000),
  check (geo_radius_m > 0)
);
create unique index post_name_uq on post (branch_ref, lower(name));
-- Other tables key on post_id, so the fence and name are edited in place (every edit writes an audit row). Identity columns are frozen.
-- A past punch is safe: the event copies geo_radius_m and geo_distance_m.
create trigger post_no_change before update or delete on post
  for each row execute function row_guard('state,name,description,lat_e6,lng_e6,geo_radius_m');
create trigger post_no_truncate before truncate on post
  for each statement execute function row_guard();

-- ---- schedule (xx = 62). A reusable shift pattern. A changed pattern is a new row that supersedes the old one (E5). ----
-- late_threshold_min has no column default. The admin form is pre-filled from setting key schedule_late_threshold_min (seed: 100, reference-default).
-- early_window_min / late_window_min are optional per-schedule overrides. NULL means: use setting early_window_min / late_window_min.
create table schedule (
  schedule_id            uuid primary key,
  org_ref                uuid not null references org(org_id),
  name                   text not null,
  days                   smallint[] not null,        -- 1 Mon .. 7 Sun
  start_time             time not null,              -- local wall time at the branch
  end_time               time not null,
  crosses_midnight       boolean not null,
  late_threshold_min     integer not null,
  early_window_min       integer,
  late_window_min        integer,
  supersedes_schedule_ref uuid references schedule(schedule_id),
  created_at             timestamptz not null,
  created_by             uuid not null,
  state                  integer not null,
  check (state in (6201,6202,6203,6204)),
  check (cardinality(days) between 1 and 7 and days <@ array[1,2,3,4,5,6,7]::smallint[]),
  check (crosses_midnight = (end_time <= start_time)),
  check (late_threshold_min >= 0),
  check (early_window_min is null or early_window_min >= 0),
  check (late_window_min is null or late_window_min >= 0)
);
-- Only state may change. A past day derived from (schedule, date) keeps the values it used.
create trigger schedule_no_change before update or delete on schedule
  for each row execute function row_guard('state');
create trigger schedule_no_truncate before truncate on schedule
  for each statement execute function row_guard();

-- ---- setting (xx = 63). BACKEND-CONTRACT rule 6: one row per key, effective-dated, with unit, scope and provenance. ----
-- In force on instant d  <=>  effective_from <= d < coalesce(effective_to, infinity). The dates decide; state is a display cache.
-- A derived record binds the row in force at its own date (it stores the setting_id in its settings_bound column).
-- A change: set the old row's effective_to = T (T >= now), then insert the new row from T, in one transaction.
create table setting (
  setting_id             uuid primary key,
  org_ref                uuid not null references org(org_id),
  scope_kind             smallint not null,           -- 1 org, 2 branch
  branch_ref             uuid references branch(branch_id),
  key                    text not null,
  value                  jsonb not null,              -- number, boolean or string
  unit                   text not null,               -- min | m | s | ms | h | day | bool | text | json
  provenance             smallint not null,           -- 1 reference_default (Mohan confirms), 2 mohan_set
  effective_from         timestamptz not null,
  effective_to           timestamptz,
  supersedes_setting_ref uuid references setting(setting_id),
  note                   text,
  created_at             timestamptz not null,
  created_by             uuid not null,
  state                  integer not null,
  check (state in (6301,6302,6303)),
  check (scope_kind in (1,2)),
  check ((scope_kind = 1) = (branch_ref is null)),
  check (provenance in (1,2)),
  check (key ~ '^[a-z][a-z0-9_]{2,60}$'),
  check (jsonb_typeof(value) in ('number','boolean','string','array')),
  check (effective_to is null or effective_to > effective_from),
  -- no two rows of one org, scope and key are in force at the same instant (branch_ref null = org scope)
  constraint setting_no_overlap exclude using gist (
    org_ref with =, (coalesce(branch_ref, org_ref)) with =, key with =, tstzrange(effective_from, effective_to) with &&)
);
create index setting_lookup_ix on setting (org_ref, key, effective_from desc);

create function setting_guard() returns trigger language plpgsql as $$
begin
  if tg_op in ('DELETE', 'TRUNCATE') then
    raise exception 'setting: % denied', tg_op using errcode = '42501';
  end if;
  if tg_op = 'INSERT' then
    -- the past is not rewritten: a new row may not start before a later row of the same key and scope
    if exists (select 1 from setting s where s.org_ref = new.org_ref and s.key = new.key
                 and s.branch_ref is not distinct from new.branch_ref and s.effective_from > new.effective_from) then
      raise exception 'setting: % may not start before the latest row of its key and scope', new.key using errcode = '42501';
    end if;
    return new;
  end if;
  if (to_jsonb(new) - 'state' - 'effective_to') is distinct from (to_jsonb(old) - 'state' - 'effective_to') then
    raise exception 'setting: only state and effective_to may change; add a new row instead' using errcode = '42501';
  end if;
  if new.effective_to is distinct from old.effective_to then
    if old.effective_to is not null then
      raise exception 'setting: effective_to is write-once' using errcode = '42501';
    end if;
    if new.effective_to < now() then
      raise exception 'setting: effective_to may not close a row in the past' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;
create trigger setting_insert_check before insert on setting
  for each row execute function setting_guard();
create trigger setting_no_change before update or delete on setting
  for each row execute function setting_guard();
create trigger setting_no_truncate before truncate on setting
  for each statement execute function setting_guard();

-- ---- role (xx = 12). Columns from C03 (owner) + ENTITY-MODEL 4.02. ----
-- face_required: false until D2 says yes for that role. The vendor threshold face_match_min is a setting key, not a column.
create table role (
  role_id          uuid primary key,
  role_key         text not null check (role_key ~ '^[a-z][a-z0-9_]{1,40}$' and position('client' in role_key) = 0),
  name             text not null,
  role_type        smallint check (role_type in (1, 2)),      -- 1 site_bound, 2 mobile. NULL for non-field roles (owner, ops head)
  permission_keys  text[] not null check (cardinality(permission_keys) > 0),
  face_required    boolean not null default false,
  geo_exit_alert   boolean not null default false,            -- S2 feature; on for site_bound when built
  ot_model         smallint check (ot_model in (1, 2)),       -- 1 shift_model, 2 interval_model. S3 reads it
  default_methods  smallint[],                                -- lld 4.2 method values: 1 gps_pin, 2 face
  version          integer not null check (version >= 1),
  supersedes_ref   uuid references role(role_id),
  created_at       timestamptz not null,
  created_by       uuid not null,
  state            integer not null check (state between 1201 and 1205),
  unique (role_key, version),
  check (not ('E06' = any(permission_keys)) or role_type is not null)  -- a role that can punch must say site_bound or mobile
);
create unique index role_one_active on role (role_key) where state = 1202;

-- ---- staff (xx = 11). ENTITY-MODEL 4.01 + R9 (is_supervisor, onboarding_progress, current_branch, current_post). ----
-- home_site_ref of the old entity model is now home_branch_ref.
-- current_branch_ref / current_post_ref are live caches. They are written only through the identity module API.
create table staff (
  staff_id                 uuid primary key,
  employee_code            text not null,
  legal_name               text not null,
  display_name             text not null,
  phone                    text not null,
  email                    text,
  date_of_birth            date,
  gender                   text,
  photo_media_ref          uuid,
  emergency_contact        jsonb,
  home_region_ref          uuid references region(region_id),
  preferred_language       text,
  reporting_supervisor_ref uuid references staff(staff_id),
  join_date                date,
  exit_date                date,
  exit_reason              text,
  payroll_ref              text,
  bank_account_ref         uuid,
  home_branch_ref          uuid references branch(branch_id),
  rehire_of                uuid references staff(staff_id),
  is_supervisor            boolean not null,                 -- R9: can mark attendance for others
  onboarding_progress      smallint not null,                -- R9: percent 0..100
  current_branch_ref       uuid references branch(branch_id),
  current_post_ref         uuid references post(post_id),
  created_at               timestamptz not null,
  created_by               uuid not null,
  state                    integer not null,
  check (state in (1101,1102,1103,1104,1105,1106,1107,1108)),
  check (onboarding_progress between 0 and 100),
  check (exit_date is null or join_date is null or exit_date >= join_date)
);
-- employee_code: unique among non-purged staff (ENTITY-MODEL 4.01), so a rehire (a new row) gets a new code.
-- phone (sign-in key): unique among staff not exited (1107) or purged (1108), so a rehire keeps the phone.
create unique index staff_employee_code_uq on staff (employee_code) where state <> 1108;
create unique index staff_phone_uq on staff (phone) where state not in (1107, 1108);
create index staff_state_ix on staff (state);
create index staff_supervisor_ix on staff (reporting_supervisor_ref);
alter table region add constraint region_lead_fk foreign key (lead_supervisor_ref) references staff(staff_id);

-- ---- admin (xx = 66). A web console login (ADM-11). credential_ref points at the credential row (table made by a later migration, plain ref). ----
create table admin (
  admin_id         uuid primary key,
  staff_ref        uuid references staff(staff_id),
  login_email      text not null,
  display_name     text not null,
  role_ref         uuid not null references role(role_id),
  scope_branch_ref uuid references branch(branch_id),         -- NULL = all branches
  credential_ref   uuid,
  last_login_at    timestamptz,
  created_at       timestamptz not null,
  created_by       uuid not null,
  state            integer not null,
  check (state in (6601,6602,6603,6604)),
  check (login_email = lower(login_email))
);
create unique index admin_email_uq on admin (login_email) where state <> 6604;

-- ---- consent_record (xx = 23). Columns from C03 (owner). A withdrawal is a NEW row (E5). notice_ref is a plain ref (consent_notice is made later). ----
create table consent_record (
  consent_id          uuid primary key,
  staff_ref           uuid not null references staff(staff_id),
  purpose             smallint not null check (purpose between 1 and 6),   -- 1 identity_check 2 face_match 3 location_at_punch 4 location_trail 5 document_storage 6 communications
  notice_ref          uuid not null,
  language            text not null,
  decision            smallint check (decision in (1, 2, 3)),              -- 1 granted 2 declined 3 withdrawn. NULL only while state 2301
  decided_at          timestamptz,
  assisted            boolean not null default false,
  assisted_by         uuid,
  evidence_media_ref  uuid,
  legal_basis_note    text,
  expires_at          timestamptz,
  supersedes_ref      uuid references consent_record(consent_id),
  request_id          uuid not null unique,                                -- Idempotency-Key
  seq                 bigint generated always as identity,                 -- tie-break for "latest"
  state               integer not null check (state between 2301 and 2306),
  created_at          timestamptz not null,
  created_by          uuid not null,
  check (not assisted or assisted_by is not null),
  check (decision is distinct from 3 or supersedes_ref is not null),
  check ((decision is null) = (decided_at is null)),
  check ((state = 2301) = (decision is null))
);
create index consent_record_lookup on consent_record (staff_ref, purpose, seq desc);
create unique index consent_granted_uq on consent_record (staff_ref, purpose) where state = 2302;

-- ---- document (xx = 24). Columns from C05 (owner). owner_ref is polymorphic (staff or leave_request), so a plain ref. ----
-- captured_at / captured_by are this table's created_at / created_by.
create table document (
  document_id             uuid primary key,
  owner_kind              smallint not null check (owner_kind in (1, 2)),       -- 1 staff, 2 leave_request
  owner_ref               uuid not null,
  kind                    smallint not null check (kind in (1,2,3,4,5)),        -- 1 photo 2 id 3 bank_proof 4 pan 5 leave_attachment
  media_ref               uuid not null,
  masked_identifier       text,                                                 -- last digits only. never a raw id (D1)
  captured_at             timestamptz not null,
  captured_by             uuid not null,
  captured_via            smallint not null check (captured_via in (1, 2)),     -- 1 self, 2 supervisor
  expiry_date             date,
  supersedes_document_ref uuid references document(document_id),
  state                   integer not null check (state between 2401 and 2406)
);
create index document_owner on document (owner_ref, kind);

-- ---- grants (rule 3): module role writes its own tables; everyone reads. No DELETE is granted to anyone. ----
grant select on org, region, branch, post, schedule, setting, role, staff, admin, consent_record, document to fo_reader;
grant insert, update on org, region, branch, post, schedule, setting to fo_config;
grant insert, update on staff, role, admin, consent_record to fo_identity;
grant insert, update on document to fo_onboarding;
