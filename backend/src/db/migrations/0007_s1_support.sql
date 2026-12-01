-- 0007_s1_support: the S1 support tables of BACKEND-CONTRACT rule 9 item 1, plus the guards, grants and functions that go with them.
-- C01 is DDL custodian (rule 1). Each table's columns and invariants come from its defining component's "Schema request to C01":
--   C03 role_assignment, consent_notice, credential, device (+ guards on role and consent_record)
--   C05 onboarding_case, kyc_check, face_template
--   C07 correction, day_close
--   C09 api_idempotency, fo_feed_notify() and the event_log_feed trigger
--   C02 media_item, system_actor (BACKEND-CONTRACT rule 11 items 3 and 6)
-- Conventions as 0001: ids are uuid minted by code, every instant is timestamptz (E4), state is integer xxyy (E1/E1a). No column has a default.

-- ---- role_assignment (xx = 44). C03. One live role per staff member (attendance_event.role_ref is single). ----
create table role_assignment (
  role_assignment_id  uuid primary key,
  staff_ref           uuid not null references staff(staff_id),
  role_ref            uuid not null references role(role_id),     -- the role row is versioned, so this names the version
  valid_from          timestamptz not null,
  valid_to            timestamptz,
  granted_by          uuid not null,                              -- staff or system actor id
  reason              text not null,
  supersedes_ref      uuid references role_assignment(role_assignment_id),
  request_id          uuid not null unique,                       -- Idempotency-Key
  created_at          timestamptz not null,
  created_by          uuid not null,
  state               integer not null,
  check (state in (4401,4402,4403,4404)),
  check (valid_to is null or valid_to >= valid_from),
  check (length(trim(reason)) > 0)
);
create unique index role_assignment_live_uq on role_assignment (staff_ref) where state in (4401,4402);

-- ---- consent_notice (xx = 45). C03. The notice text a consent was given against. One live notice per purpose and language. ----
create table consent_notice (
  notice_id            uuid primary key,
  purpose              smallint not null,                         -- CONSENT_PURPOSE 1..6
  language             text not null,
  version              integer not null,
  body_text            text not null,
  data_items           jsonb not null,                            -- non-empty JSON array of strings
  retention_statement  text not null,
  withdrawal_method    text not null,
  grievance_contact    text not null,
  effective_from       timestamptz,                               -- set once, at go-live
  effective_to         timestamptz,                               -- set once, when replaced
  approved_by          uuid,                                      -- set once, at go-live
  counsel_reviewed     boolean not null,
  supersedes_ref       uuid references consent_notice(notice_id), -- set once
  created_at           timestamptz not null,
  created_by           uuid not null,
  state                integer not null,
  check (state in (4501,4502,4503,4504)),
  check (purpose between 1 and 6),
  check (version >= 1),
  check (length(trim(language)) > 0 and length(trim(body_text)) > 0 and length(trim(retention_statement)) > 0
         and length(trim(withdrawal_method)) > 0 and length(trim(grievance_contact)) > 0),
  check (case when jsonb_typeof(data_items) = 'array'
              then jsonb_array_length(data_items) > 0 and not jsonb_path_exists(data_items, '$[*] ? (@.type() != "string")')
              else false end),
  check (state <> 4502 or (effective_from is not null and approved_by is not null)),
  unique (purpose, language, version)
);
create unique index consent_notice_live_uq on consent_notice (purpose, language) where state = 4502;

-- ---- credential (xx = 40). C03. PIN and web sign-in. Counters change in place (no guard); a new secret is a new row that supersedes. ----
create table credential (
  credential_id    uuid primary key,
  staff_ref        uuid not null references staff(staff_id),
  kind             smallint not null,                             -- CREDENTIAL_KIND 1 pin, 2 web_sign_in
  secret_hash      text not null,                                 -- a hash or verifier, never the secret itself
  set_at           timestamptz not null,
  last_used_at     timestamptz,
  failed_attempts  integer not null,                              -- no default: the writer passes 0
  lock_until       timestamptz,
  reset_by         uuid,
  reset_reason     text,
  supersedes_ref   uuid references credential(credential_id),
  created_at       timestamptz not null,
  created_by       uuid not null,
  state            integer not null,
  check (state in (4001,4002,4003,4004,4005)),
  check (kind in (1,2)),
  check (length(trim(secret_hash)) > 0),
  check (failed_attempts >= 0),
  check (reset_by is null or length(trim(coalesce(reset_reason, ''))) > 0)
);
create unique index credential_live_uq on credential (staff_ref, kind) where state in (4001,4002,4003);

-- ---- device (xx = 41). C03. device_id is minted by the app at install (ENTITY-MODEL 4.05). Heartbeat columns change in place (no guard). ----
create table device (
  device_id              uuid primary key,
  staff_ref              uuid not null references staff(staff_id),
  platform               smallint not null,                       -- DEVICE_PLATFORM 1 android, 2 ios
  model                  text,
  app_version            text not null,
  integrity_result       smallint,                                -- INTEGRITY 1 trusted, 2 flagged, 3 unknown
  integrity_checked_at   timestamptz,
  mock_location_seen_at  timestamptz,                             -- the last time; the history is in audit_entry
  push_token             text,
  last_seen_at           timestamptz,
  language               text,
  created_at             timestamptz not null,
  created_by             uuid not null,
  state                  integer not null,
  check (state in (4101,4102,4103,4104,4105)),
  check (platform in (1,2)),
  check (integrity_result is null or integrity_result in (1,2,3)),
  check ((integrity_result is null) = (integrity_checked_at is null))
);
create unique index device_bound_uq on device (staff_ref) where state in (4101,4102,4103);

-- ---- onboarding_case (xx = 49). C05. One open case per staff member. ----
create table onboarding_case (
  case_id            uuid primary key,
  staff_ref          uuid not null references staff(staff_id),
  enrolled_by        uuid not null,                               -- actor id, never null (FLOWS A2)
  enrolled_via       smallint not null,                           -- CAPTURED_VIA 1 self, 2 supervisor
  approved_role_ref  uuid references role(role_id),
  gate_result        jsonb,                                       -- cache of the last gate run {"met": bool, "missing": [text], "at": instant}
  submitted_at       timestamptz,
  reviewed_by        uuid,
  reviewed_at        timestamptz,
  review_note        text,
  created_at         timestamptz not null,
  created_by         uuid not null,
  state              integer not null,
  check (state in (4901,4902,4903,4904,4905,4906,4907)),
  check (enrolled_via in (1,2)),
  check ((reviewed_by is null) = (reviewed_at is null) and (reviewed_at is null) = (review_note is null))
);
create unique index onboarding_case_open_uq on onboarding_case (staff_ref) where state in (4901,4902,4903,4904,4905);

-- ---- kyc_check (xx = 25). C05. requested_at plays created_at. One live check per staff member and source. ----
create table kyc_check (
  kyc_check_id              uuid primary key,
  staff_ref                 uuid not null references staff(staff_id),
  case_ref                  uuid not null references onboarding_case(case_id),
  source                    smallint not null,                    -- KYC_SOURCE 1 pan, 2 bank_penny_drop, 3 aadhaar_digilocker, 4 epfo
  consent_ref               uuid not null references consent_record(consent_id),
  evidence_ref              uuid not null references document(document_id),
  requested_at              timestamptz not null,
  created_by                uuid not null,
  checked_at                timestamptz,
  provider_ref              text,
  result                    smallint,                             -- KYC_RESULT 1 match, 2 near, 3 mismatch, 4 not_found, 5 unavailable
  score                     integer,                              -- basis points
  masked                    text,                                 -- masked detail only, never a full identifier
  attempts                  integer not null,                     -- the writer inserts 0
  override_by               uuid,
  override_reason           text,
  supersedes_kyc_check_ref  uuid references kyc_check(kyc_check_id),
  state                     integer not null,
  check (state in (2501,2502,2503,2504,2505,2506,2507)),
  check (source in (1,2,3,4)),
  check (result is null or result between 1 and 5),
  check (score is null or score between 0 and 10000),
  check (attempts >= 0),
  check ((override_by is null) = (override_reason is null)),
  check (override_reason is null or length(trim(override_reason)) > 0),
  check (state not in (2504,2505) or override_by is not null)
);
create unique index kyc_check_live_uq on kyc_check (staff_ref, source) where state in (2501,2502,2503,2504,2505);
create index kyc_check_staff_source_ix on kyc_check (staff_ref, source);
create index kyc_check_queue_ix on kyc_check (requested_at) where state = 2501;

-- ---- face_template (xx = 26). C05. enrolled_at / enrolled_by play created_at / created_by. One live template per staff member. ----
create table face_template (
  face_template_id              uuid primary key,
  staff_ref                     uuid not null references staff(staff_id),
  consent_ref                   uuid not null references consent_record(consent_id),
  selfie_media_ref              uuid not null,                    -- a media_item id, plain uuid (no FK)
  provider_template_ref         text not null,
  quality_bp                    integer not null,
  enrolled_at                   timestamptz not null,
  enrolled_by                   uuid not null,
  enrolled_via                  smallint not null,                -- CAPTURED_VIA 1 self, 2 supervisor
  supersedes_face_template_ref  uuid references face_template(face_template_id),
  state                         integer not null,
  check (state in (2601,2602,2603,2604,2605)),
  check (quality_bp between 0 and 10000),
  check (enrolled_via in (1,2))
);
create unique index face_template_live_uq on face_template (staff_ref) where state in (2601,2602,2603);

-- ---- correction (xx = 22). C07. correction_id is minted by the client (idempotency key). requested_at / requested_by play created_at / created_by. ----
create table correction (
  correction_id        uuid primary key,
  staff_ref            uuid not null references staff(staff_id),
  target_event_ref     uuid references attendance_event(event_id),  -- NULL for kinds 1 and 2
  kind                 smallint not null,                            -- CORRECTION_KIND 1..5
  proposed_value       jsonb,                                        -- {effective_at, post_ref, schedule_ref}
  branch_ref           uuid not null references branch(branch_id),   -- the post's branch at request time
  post_ref             uuid not null references post(post_id),
  schedule_ref         uuid references schedule(schedule_id),
  work_date            date not null,                                -- local date in the branch time zone, set by the server
  reason_code          smallint not null,                            -- AUDIT_REASON
  reason_text          text not null,
  requested_by         uuid not null,
  requested_at         timestamptz not null,
  decided_by           uuid,
  decided_at           timestamptz,
  decision_note        text,
  resulting_event_ref  uuid references attendance_event(event_id),   -- the C06 origin 2 event
  inside_closed_day    boolean not null,
  state                integer not null,
  check (state between 2201 and 2205),
  check (kind between 1 and 5),
  check (length(trim(reason_text)) > 0),
  check ((state in (2202,2203)) = (decided_by is not null and decided_at is not null and decision_note is not null)),
  check (resulting_event_ref is null or state = 2202)
);
create index correction_staff_day_ix on correction (staff_ref, work_date, state);

-- ---- day_close (xx = 43). C07. Scoped to a branch (rule 9 item 11). version 1, then +1 per reopen. ----
create table day_close (
  day_close_id              uuid primary key,
  branch_ref                uuid not null references branch(branch_id),
  work_date                 date not null,                        -- local date in branch.time_zone
  version                   integer not null,
  closed_at                 timestamptz,
  closed_by                 uuid,
  counts_at_close           jsonb,                                -- {"present":n,"absent":n,"leave":n,"ot_flagged":n}
  open_exception_count      integer,
  carried                   jsonb,                                -- [{"exception_ref":uuid,"reason":text}]
  derivation_version        smallint not null,
  reopen_note               text,
  supersedes_day_close_ref  uuid references day_close(day_close_id),
  created_at                timestamptz not null,
  created_by                uuid not null,
  state                     integer not null,
  check (state between 4301 and 4305),
  check (version >= 1),
  check ((version = 1) = (supersedes_day_close_ref is null)),
  check (open_exception_count is null or open_exception_count >= 0),
  check (state not in (4303,4304,4305)
         or (closed_at is not null and closed_by is not null and counts_at_close is not null and open_exception_count is not null)),
  check (state <> 4304 or reopen_note is not null),
  unique (branch_ref, work_date, version)
);
create unique index day_close_live_uq on day_close (branch_ref, work_date) where state in (4301,4302,4303);

-- ---- api_idempotency. C09. One row per (key, actor) whose request succeeded. Insert-only. No place, no state, no foreign key. ----
create table api_idempotency (
  idem_key         uuid not null,                                 -- the Idempotency-Key header
  actor_ref        uuid not null,                                 -- the caller's staff_ref
  route_id         text not null,
  request_hash     bytea not null,                                -- SHA-256 of canonical JSON of method, path and body
  response_status  smallint not null,
  response_body    jsonb not null,
  created_at       timestamptz not null,                          -- server clock, written by the caller
  primary key (idem_key, actor_ref),
  check (route_id ~ '^E[0-9]{2}$'),
  check (octet_length(request_hash) = 32),
  check (response_status between 200 and 299)                     -- a failed request rolls back and is never stored
);
-- Retention is open (Mohan): no delete is granted and no job exists in S1.

-- ---- media_item (xx = 50). C02 is its only writer (rule 11 item 3). One row per file the server holds; owners refer to it by media_id. ----
-- Columns from ENTITY-MODEL 4.34, cut to what the one insert path has: C09 E07 hands C02 media_id, staff_ref, sha256 and the bytes.
-- 5001 queued lives on the phone only, as 2001 does for attendance_event. A purge (5005) keeps the row as the stub.
create table media_item (
  media_id        uuid primary key,                               -- minted by the app at capture
  staff_ref       uuid not null references staff(staff_id),       -- the uploader
  content_sha256  bytea not null,
  size_bytes      bigint not null,
  storage_ref     text not null,                                  -- where C02 put the bytes
  created_at      timestamptz not null,                           -- server clock at receipt
  created_by      uuid not null,
  state           integer not null,
  check (state in (5002,5003,5004,5005)),
  check (octet_length(content_sha256) = 32),
  check (size_bytes > 0),
  check (length(trim(storage_ref)) > 0)
);

-- ---- system_actor. C02 (rule 11 item 3: systemActor(tx, name) reads it). One row per background job. No place, no state. ----
-- Ids are minted here, once, by the database, so no UUID is typed into code. Insert-only. Rule 11 item 6 and rule 12 item 1 name the five jobs.
create table system_actor (
  actor_id    uuid primary key,
  name        text not null unique,
  created_at  timestamptz not null,
  check (name ~ '^[a-z][a-z_]*$')
);
insert into system_actor (actor_id, name, created_at)
select gen_random_uuid(), j.name, now() from (values ('onboarding'), ('dayledger'), ('retention'), ('reports'), ('sync')) as j(name);

-- ---- guards (E5). row_guard() is defined in 0001. ----
-- C03: role and consent_record change state only.
create trigger role_no_change before update or delete on role for each row execute function row_guard('state');
create trigger role_no_truncate before truncate on role for each statement execute function row_guard();
create trigger consent_record_no_change before update or delete on consent_record for each row execute function row_guard('state');
create trigger consent_record_no_truncate before truncate on consent_record for each statement execute function row_guard();
-- C03: state, plus write-once columns.
create trigger role_assignment_no_change before update or delete on role_assignment
  for each row execute function row_guard('state', 'valid_to');
create trigger role_assignment_no_truncate before truncate on role_assignment for each statement execute function row_guard();
create trigger consent_notice_no_change before update or delete on consent_notice
  for each row execute function row_guard('state', 'effective_from,effective_to,approved_by,supersedes_ref');
create trigger consent_notice_no_truncate before truncate on consent_notice for each statement execute function row_guard();
-- C05: after insert only the listed columns change; no delete.
create trigger onboarding_case_no_change before update or delete on onboarding_case
  for each row execute function row_guard('state,approved_role_ref,gate_result,submitted_at,reviewed_by,reviewed_at,review_note');
create trigger onboarding_case_no_truncate before truncate on onboarding_case for each statement execute function row_guard();
create trigger kyc_check_no_change before update or delete on kyc_check
  for each row execute function row_guard('state,checked_at,provider_ref,result,score,masked,attempts,override_by,override_reason');
create trigger kyc_check_no_truncate before truncate on kyc_check for each statement execute function row_guard();
create trigger face_template_no_change before update or delete on face_template
  for each row execute function row_guard('state');
create trigger face_template_no_truncate before truncate on face_template for each statement execute function row_guard();
-- C09: api_idempotency is insert-only for every role, the owner included.
create trigger api_idempotency_no_change before update or delete on api_idempotency
  for each row execute function history_guard();
create trigger api_idempotency_no_truncate before truncate on api_idempotency
  for each statement execute function history_guard();
-- C02: media_item changes state only; system_actor is insert-only.
create trigger media_item_no_change before update or delete on media_item for each row execute function row_guard('state');
create trigger media_item_no_truncate before truncate on media_item for each statement execute function row_guard();
create trigger system_actor_no_change before update or delete on system_actor for each row execute function history_guard();
create trigger system_actor_no_truncate before truncate on system_actor for each statement execute function history_guard();

-- ---- live feed (C09, shared with C12). NOTIFY is delivered at commit, so a rolled-back insert sends nothing. ----
-- The payload holds ids and the kind only: no names, coordinates or media refs, far below the 8000-byte cap.
-- AFTER INSERT only, so it never meets the before update/delete/truncate history_guard triggers. No grant is needed.
create function fo_feed_notify() returns trigger language plpgsql security invoker as $$
begin
  perform pg_notify('fo_cc_feed', json_build_object(
    'seq', new.event_seq, 'kind', new.kind, 'entity_type', new.entity_type, 'entity_id', new.entity_id,
    'staff_ref', new.staff_ref, 'branch_ref', new.branch_ref, 'post_ref', new.post_ref)::text);
  return null;
end $$;
create trigger event_log_feed after insert on event_log for each row execute function fo_feed_notify();

-- ---- seed_org_defaults (audit2 finding: defaults must exist once an org exists). Rule 6 seeded keys and leave policies. ----
-- Source: SCOPE-SYNC-R9 section 1 and design/reference (ref-settings.png, ref-leave-policies.png). Provenance 1 reference_default (Mohan confirms).
-- Each setting is in force from the org's created_at. Safe to call twice: a key or leave type that already has a row is skipped.
-- SECURITY DEFINER because it writes leave_policy (fo_leave's table) inside fo_config's create-org transaction.
-- NOT seeded on purpose: face_match_min, KYC keys, API endpoints (vendor-only, NEEDS_LIVE_WIRE) and the open keys (no reference value).
create function seed_org_defaults(p_org uuid, p_actor uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_at timestamptz;
begin
  if p_org is null or p_actor is null then
    raise exception 'STOP: seed_org_defaults needs an org id and an actor id. Never guess them.' using errcode = '22023';
  end if;
  select created_at into v_at from org where org_id = p_org;
  if v_at is null then
    raise exception 'STOP: org % does not exist. Create the org through the product first.', p_org using errcode = '23503';
  end if;

  insert into setting (setting_id, org_ref, scope_kind, branch_ref, key, value, unit, provenance, effective_from, note, created_at, created_by, state)
  select gen_random_uuid(), p_org, 1, null, s.key, s.value::jsonb, s.unit, 1, v_at, s.note, now(), p_actor, 6302
  from (values
    ('early_window_min',            '180',   'min',  'ref-settings.png: Default Early Window'),
    ('late_window_min',             '180',   'min',  'ref-settings.png: Default Late Window'),
    ('allow_any_site',              'false', 'bool', 'ref-settings.png: Allow attendance at any site, off'),
    ('auto_inactivity_enabled',     'false', 'bool', 'ref-settings.png: Enable Auto-Inactivity, off'),
    ('post_geo_radius_m',           '300',   'm',    'SCOPE-SYNC-R9 seeded default: post geo-radius'),
    ('schedule_late_threshold_min', '100',   'min',  'SCOPE-SYNC-R9 seeded default: schedule late threshold'),
    ('ot_same_site_24h_min',        '1440',  'min',  'SCOPE-SYNC-R9 seeded default: OT 24h same-site back-to-back'),
    ('ot_same_site_36h_min',        '2160',  'min',  'SCOPE-SYNC-R9 seeded default: OT 36h same-site back-to-back')
  ) as s(key, value, unit, note)
  where not exists (select 1 from setting x where x.org_ref = p_org and x.branch_ref is null and x.key = s.key);

  -- leave_type: 1 CL, 2 SL, 3 EL, 4 UL, 5 EM, 6 CO, 7 HD. Amounts are days x 100.
  insert into leave_policy (policy_id, org_ref, leave_type, name, paid, entitlement_x100, accrual_kind, accrual_per_month_x100,
                            carry_forward_max_x100, half_day_allowed, attachment_after_days, provenance, valid_from,
                            created_at, created_by, state)
  select gen_random_uuid(), p_org, p.leave_type, p.name, p.paid, p.entitlement_x100, p.accrual_kind, p.accrual_per_month_x100,
         p.carry_forward_max_x100, p.half_day_allowed, p.attachment_after_days, 1, (v_at at time zone 'UTC')::date,
         now(), p_actor, 2702
  from (values
    (1::smallint, 'Casual',    null::boolean, 1200, null::smallint, null::int, null::int, null::boolean, null::int),
    (2::smallint, 'Sick',      null::boolean, 1000, null::smallint, null::int, null::int, null::boolean, 2),
    (3::smallint, 'Earned',    null::boolean, 1500, 2::smallint,    125,       500,       null::boolean, null::int),
    (4::smallint, 'Unpaid',    false,         null::int, null::smallint, null::int, null::int, null::boolean, null::int),
    (5::smallint, 'Emergency', null::boolean, 300,  null::smallint, null::int, null::int, null::boolean, null::int),
    (6::smallint, 'Comp Off',  null::boolean, null::int, null::smallint, null::int, null::int, null::boolean, null::int),
    (7::smallint, 'Half Day',  null::boolean, null::int, null::smallint, null::int, null::int, true,          null::int)
  ) as p(leave_type, name, paid, entitlement_x100, accrual_kind, accrual_per_month_x100, carry_forward_max_x100, half_day_allowed, attachment_after_days)
  where not exists (select 1 from leave_policy x where x.org_ref = p_org and x.leave_type = p.leave_type);
end $$;
revoke all on function seed_org_defaults(uuid, uuid) from public;
grant execute on function seed_org_defaults(uuid, uuid) to fo_config;

-- ---- grants (rule 3). No DELETE or TRUNCATE for any role. ----
grant select on role_assignment, consent_notice, credential, device, onboarding_case, kyc_check, face_template,
                correction, day_close, api_idempotency, media_item, system_actor to fo_reader;
-- C03 identity
grant insert, update on role_assignment, consent_notice, credential, device to fo_identity;
-- C05 onboarding: UPDATE only on the columns the request lists
grant insert on onboarding_case, kyc_check, face_template to fo_onboarding;
grant update (state, approved_role_ref, gate_result, submitted_at, reviewed_by, reviewed_at, review_note) on onboarding_case to fo_onboarding;
grant update (state, checked_at, provider_ref, result, score, masked, attempts, override_by, override_reason) on kyc_check to fo_onboarding;
grant update (state) on face_template to fo_onboarding;
-- C07 day-ledger: UPDATE only on the columns the request lists
grant insert on correction, day_close to fo_dayledger;
grant update (state, decided_by, decided_at, decision_note, resulting_event_ref, inside_closed_day) on correction to fo_dayledger;
grant update (state, closed_at, closed_by, counts_at_close, open_exception_count, carried, reopen_note) on day_close to fo_dayledger;
-- C09: the caller's module role writes the row inside its own transaction (today fo_dayledger). Insert only.
grant insert on api_idempotency to fo_appender;
-- C02 history: the only writer of media_item (UPDATE on state only) and system_actor (insert only).
grant insert on media_item, system_actor to fo_history;
grant update (state) on media_item to fo_history;
