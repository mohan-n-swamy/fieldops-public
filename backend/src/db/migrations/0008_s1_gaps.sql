-- 0008_s1_gaps: slice-1 gaps the screen designs exposed (design/v2-FINDINGS.md section 1). Appended; 0001 to 0007 are not edited (rule 8).
-- C01 is DDL custodian (rule 1). Column authority: sections 1 to 5 C03 identity (K03 scope, K04 web credential, K05 admin rows, K10 placement);
-- section 7 C02 (R1), section 8 and 9 C07 (R3, R6), the pass 4 seed lines C02 R2, C07 R5 R7, C11 R8 (BACKEND-CONTRACT rule 13);
-- section 10 C03 (session, device.key_hash), section 11 C07 (R10), section 12 C17 (R1 to R3), the pass 5 seed lines C03 and C16 (rule 14).
-- Conventions as 0001: no column keeps a default, every instant is timestamptz (E4), state is integer xxyy (E1/E1a). One new table (session, place 73, section 10).
-- Append further changes as new numbered sections at the end of this file, before the first deploy. After a deploy, use 0009.

-- ---- 1. admin scope (K03, C03 owns the rule). One admin row carries its whole scope: all, or lists of regions, branches and posts. ----
-- Replaces scope_branch_ref (one branch per row). C03 expands regions (and their child regions) to branches when it loads the scope,
-- so the wire Scope stays { all } | { branch_refs, post_refs }. A post entry does not add its branch. Empty lists = empty scope (fails closed).
-- The lists hold ids without a foreign key (Postgres has none for array elements); C03 checks every id exists before it writes.
alter table admin
  add column scope_all         boolean not null default false,
  add column scope_region_refs uuid[]  not null default '{}',
  add column scope_branch_refs uuid[]  not null default '{}',
  add column scope_post_refs   uuid[]  not null default '{}';
-- Carry any row 0001 allowed: scope_branch_ref NULL meant all branches.
update admin set scope_all = (scope_branch_ref is null),
                 scope_branch_refs = case when scope_branch_ref is null then '{}'::uuid[] else array[scope_branch_ref] end;
alter table admin
  alter column scope_all drop default,
  alter column scope_region_refs drop default,
  alter column scope_branch_refs drop default,
  alter column scope_post_refs drop default,
  drop column scope_branch_ref,
  add constraint admin_scope_all_alone check (not scope_all or
    (cardinality(scope_region_refs) = 0 and cardinality(scope_branch_refs) = 0 and cardinality(scope_post_refs) = 0));

-- ---- 2. admin is a staff member's web console login (K04, K05). ----
-- credential.staff_ref is NOT NULL and sessions are keyed by staff_ref, so every admin row names a staff row.
-- One live admin row per staff member (invited, active or suspended). An ended row (6604) stays as history.
-- Fails here if a row without staff_ref exists: STOP and report; do not invent a staff row.
alter table admin alter column staff_ref set not null;
create unique index admin_staff_live_uq on admin (staff_ref) where state in (6601, 6602, 6603);
-- Identity columns freeze; no DELETE or TRUNCATE (E5). A new email is a new admin row.
create trigger admin_no_change before update or delete on admin
  for each row execute function row_guard('state,role_ref,credential_ref,last_login_at,display_name,scope_all,scope_region_refs,scope_branch_refs,scope_post_refs');
create trigger admin_no_truncate before truncate on admin for each statement execute function row_guard();

-- ---- 3. one-time set-password link (K04). An issued (4001) web sign-in row holds the hash of the link token and its expiry. ----
alter table credential add column expires_at timestamptz;
alter table credential add constraint credential_issued_web_expires check (kind <> 2 or state <> 4001 or expires_at is not null);

-- ---- 4. staff placement is derived, not cached (K10, C03 owns the definition). ----
-- No spec wrote these caches; a reader would have seen NULL forever. C03 staffPlacement() computes current branch, current post and last active.
alter table staff drop column current_branch_ref, drop column current_post_ref;

-- ---- 5. owner defaults for web sign-in (K04, flow I8). Seeded, provenance 1, note "owner default": the product runs on them; the owner may change them. ----
-- The 0007 function keeps its body under a new name, callable only through the wrapper. Append a key here: one more line in the list.
alter function seed_org_defaults(uuid, uuid) rename to seed_org_defaults_0007;
revoke all on function seed_org_defaults_0007(uuid, uuid) from public, fo_config;
create function seed_org_defaults(p_org uuid, p_actor uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_at timestamptz;
begin
  perform seed_org_defaults_0007(p_org, p_actor);   -- STOPs on a missing id or org, seeds the 0007 keys and leave policies
  select created_at into v_at from org where org_id = p_org;
  insert into setting (setting_id, org_ref, scope_kind, branch_ref, key, value, unit, provenance, effective_from, note, created_at, created_by, state)
  select gen_random_uuid(), p_org, 1, null, s.key, s.value::jsonb, s.unit, 1, v_at, s.note, now(), p_actor, 6302
  from (values
    ('web_sign_in_max_failures', '5',    'count', 'owner default (C03 K04): wrong passwords in a row before a web sign-in locks; unlock is flow I8'),
    ('web_sign_in_link_ttl_min', '1440', 'min',   'owner default (C03 K04): life of a one-time set-password link'),
    ('web_password_min_length',  '12',   'count', 'owner default (C03 K04): shortest web password accepted'),
    -- section 6 (pass 4 integration): C02 R2, C07 R5 and R7, C11 R8
    ('offline_after_s', '600', 's', 'owner default (C02 rule 12 item 41): seconds since the phone last synced before an on-duty staff shows as on duty offline (C12)'),
    ('weekly_off_days', '[7]', 'json', 'owner default (C07 K11): ISO weekdays 1 Monday to 7 Sunday that are weekly off; Sunday as LV-03 shows'),
    ('correction_reasons', '[1,2,3,4,5,6,7]', 'json', 'owner default (C07 K15): CORRECTION_REASON codes a worker or supervisor may pick, in screen order'),
    ('exception_escalate_after_min', '30', 'min', 'owner default (C11 K02): minutes past due-by before an open exception escalates (ADM-13)'),
    ('exception_escalate_to_role', '"ops_head"', 'text', 'owner default (C11 K02): role an escalated exception goes to (ADM-13)'),
    -- section 10 (pass 5 integration): C03 sessions and phone activation, C16 phone settings. pin_max_failures is asked by both: one row.
    ('web_session_idle_min', '720', 'min', 'owner default (C03 sessions): a web session ends after this many minutes with no request'),
    ('phone_session_days', '30', 'day', 'owner default (C03 sessions): a phone session lasts this many days, then E51 asks the PIN again'),
    ('pin_max_failures', '5', 'count', 'owner default (C03 E51, C16): wrong PINs in a row before the PIN locks; E34 issues a new code'),
    ('phone_activation_ttl_min', '1440', 'min', 'owner default (C03 E33, E34): life of a one-time phone activation code'),
    ('pin_length', '6', 'digits', 'owner default (C16 FA-05): digits in a phone PIN, 4 to 12'),
    ('sync_batch_max', '50', 'count', 'owner default (C16, C10): punches per E06 sync batch; was an open key'),
    ('sync_backoff', '[5000,30000,120000,600000]', 'json', 'owner default (C16, C10): ms to wait before each sync retry, never decreasing; was an open key')
  ) as s(key, value, unit, note)
  where not exists (select 1 from setting x where x.org_ref = p_org and x.branch_ref is null and x.key = s.key);
end $$;
revoke all on function seed_org_defaults(uuid, uuid) from public;
grant execute on function seed_org_defaults(uuid, uuid) to fo_config;

-- ---- 6. pass 4 owner defaults (integration, 2026-11-11). The five keys are lines in section 5's list above: ----
-- offline_after_s 600 s (C02 R2), weekly_off_days [7] (C07 R5, was an open key), correction_reasons [1..7] (C07 R7),
-- exception_escalate_after_min 30 min and exception_escalate_to_role "ops_head" (C11 R8). Org scope, provenance 1, from the org's created_at.

-- ---- 7. device_touch (C02 R1). The sync moves device.last_seen_at forward only; no role gets UPDATE on device for it. ----
create function device_touch(p_device uuid, p_at timestamptz) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update device set last_seen_at = p_at
   where device_id = p_device and (last_seen_at is null or last_seen_at < p_at);
  return found;
end $$;
revoke all on function device_touch(uuid, timestamptz) from public;
grant execute on function device_touch(uuid, timestamptz) to fo_attendance;

-- ---- 8. exception_item names the kept and the set-aside punch of a sync conflict (C07 R3, K16). Write-once. ----
alter table exception_item
  add column kept_event_ref       uuid references attendance_event(event_id),
  add column superseded_event_ref uuid references attendance_event(event_id),
  add constraint exception_item_conflict_kind check (kind = 4 or (kept_event_ref is null and superseded_event_ref is null)),
  add constraint exception_item_conflict_distinct check (kept_event_ref is null or superseded_event_ref is null or kept_event_ref <> superseded_event_ref);
create function exception_item_conflict_frozen() returns trigger language plpgsql as $$
begin
  if new.kept_event_ref is distinct from old.kept_event_ref or new.superseded_event_ref is distinct from old.superseded_event_ref then
    raise exception 'exception_item: kept_event_ref and superseded_event_ref are write-once' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger exception_item_conflict_frozen before update on exception_item for each row execute function exception_item_conflict_frozen();
-- The 12-argument raise is replaced by a 14-argument one; the two new parameters default to null, so a 12-argument call still resolves.
drop function exception_item_raise(uuid, smallint, smallint, uuid, uuid, uuid, uuid, uuid, timestamptz, timestamptz, text, uuid);
create function exception_item_raise(
  p_exception_id uuid, p_kind smallint, p_severity smallint, p_staff_ref uuid, p_branch_ref uuid, p_post_ref uuid,
  p_schedule_ref uuid, p_source_ref uuid, p_raised_at timestamptz, p_due_by timestamptz,
  p_idempotency_key text, p_actor uuid, p_kept_event_ref uuid default null, p_superseded_event_ref uuid default null
) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare v uuid;
begin
  insert into exception_item (exception_id, kind, severity, staff_ref, branch_ref, post_ref, schedule_ref, source_ref,
                              raised_at, due_by, idempotency_key, created_at, created_by, state, kept_event_ref, superseded_event_ref)
  values (p_exception_id, p_kind, p_severity, p_staff_ref, p_branch_ref, p_post_ref, p_schedule_ref, p_source_ref,
          p_raised_at, p_due_by, p_idempotency_key, p_raised_at, p_actor, 4201, p_kept_event_ref, p_superseded_event_ref)
  on conflict do nothing
  returning exception_id into v;
  if v is null then
    select e.exception_id into v from exception_item e
      where e.idempotency_key = p_idempotency_key
         or (e.kind = p_kind and e.source_ref = p_source_ref and e.state in (4201,4202,4203))
      order by e.raised_at limit 1;
  end if;
  return v;
end $$;
revoke all on function exception_item_raise(uuid, smallint, smallint, uuid, uuid, uuid, uuid, uuid, timestamptz, timestamptz, text, uuid, uuid, uuid) from public;
grant execute on function exception_item_raise(uuid, smallint, smallint, uuid, uuid, uuid, uuid, uuid, timestamptz, timestamptz, text, uuid, uuid, uuid) to fo_appender;

-- ---- 9. correction.request_reason (C07 R6, K15): the CORRECTION_REASON pick, written once at insert, in no UPDATE grant. ----
alter table correction add column request_reason smallint,
  add constraint correction_request_reason check (request_reason is null or request_reason between 1 and 7);

-- ---- 10. session (xx = 73, C03 pass 5). One row per signed-in browser or bound phone. Only a hash of the bearer token is stored. ----
-- The seven new owner-default keys of pass 5 are lines in section 5's list (C03 four, C16 three more; pin_max_failures is one row).
create table session (
  session_id      uuid primary key,
  staff_ref       uuid not null references staff(staff_id),
  device_ref      uuid references device(device_id),
  credential_ref  uuid not null references credential(credential_id),
  token_hash      text not null unique,
  idle_s          integer,
  last_seen_at    timestamptz not null,
  expires_at      timestamptz not null,
  created_at      timestamptz not null,
  created_by      uuid not null,
  state           integer not null,
  check (state in (7301,7302,7303)),
  check (token_hash ~ '^sha256\$[A-Za-z0-9_-]{43}$'),
  check ((device_ref is null) = (idle_s is not null)),
  check (idle_s is null or idle_s > 0),
  check (expires_at > created_at)
);
create index session_staff_live_ix on session (staff_ref) where state = 7301;
create trigger session_no_change before update or delete on session
  for each row execute function row_guard('state,last_seen_at,expires_at');
create trigger session_no_truncate before truncate on session for each statement execute function row_guard();
grant select on session to fo_reader;
grant insert, update on session to fo_identity;
-- device.key_hash: sha256 of the device key E01 returns once; E51 proves the phone with it (fo_identity UPDATE on device covers it).
alter table device add column key_hash text,
  add constraint device_key_hash check (key_hash is null or key_hash ~ '^sha256\$[A-Za-z0-9_-]{43}$');

-- ---- 11. exception_item.work_date (C07 R10): the late shift's local work date of a kind 2 (late login) item. Write-once. ----
alter table exception_item add column work_date date,
  add constraint exception_item_late_work_date check (kind <> 2 or work_date is not null);
create function exception_item_work_date_frozen() returns trigger language plpgsql as $$
begin
  if new.work_date is distinct from old.work_date then
    raise exception 'exception_item: work_date is write-once' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger exception_item_work_date_frozen before update on exception_item for each row execute function exception_item_work_date_frozen();
-- One open item per (kind, source_ref) as before, except a late login: one per assignment and work date.
drop index exception_open_uq;
create unique index exception_open_uq on exception_item (kind, source_ref, coalesce(work_date, 'infinity'::date)) where state in (4201,4202,4203);
create index exception_late_ix on exception_item (kind, work_date) where work_date is not null;
-- The 14-argument raise is replaced by a 15-argument one; p_work_date defaults to null, so a 12- or 14-argument call still resolves.
drop function exception_item_raise(uuid, smallint, smallint, uuid, uuid, uuid, uuid, uuid, timestamptz, timestamptz, text, uuid, uuid, uuid);
create function exception_item_raise(
  p_exception_id uuid, p_kind smallint, p_severity smallint, p_staff_ref uuid, p_branch_ref uuid, p_post_ref uuid,
  p_schedule_ref uuid, p_source_ref uuid, p_raised_at timestamptz, p_due_by timestamptz,
  p_idempotency_key text, p_actor uuid, p_kept_event_ref uuid default null, p_superseded_event_ref uuid default null,
  p_work_date date default null
) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare v uuid;
begin
  insert into exception_item (exception_id, kind, severity, staff_ref, branch_ref, post_ref, schedule_ref, source_ref,
                              raised_at, due_by, idempotency_key, created_at, created_by, state, kept_event_ref, superseded_event_ref, work_date)
  values (p_exception_id, p_kind, p_severity, p_staff_ref, p_branch_ref, p_post_ref, p_schedule_ref, p_source_ref,
          p_raised_at, p_due_by, p_idempotency_key, p_raised_at, p_actor, 4201, p_kept_event_ref, p_superseded_event_ref, p_work_date)
  on conflict do nothing
  returning exception_id into v;
  if v is null then
    select e.exception_id into v from exception_item e
      where e.idempotency_key = p_idempotency_key
         or (e.kind = p_kind and e.source_ref = p_source_ref and e.work_date is not distinct from p_work_date and e.state in (4201,4202,4203))
      order by e.raised_at limit 1;
  end if;
  return v;
end $$;
revoke all on function exception_item_raise(uuid, smallint, smallint, uuid, uuid, uuid, uuid, uuid, timestamptz, timestamptz, text, uuid, uuid, uuid, date) from public;
grant execute on function exception_item_raise(uuid, smallint, smallint, uuid, uuid, uuid, uuid, uuid, timestamptz, timestamptz, text, uuid, uuid, uuid, date) to fo_appender;

-- ---- 12. report_run is written by reporting (C17 R1 to R3). ops wrote none of it; the payroll export (E23) is C17's. ----
revoke insert, update on report_run from fo_ops;
grant insert on report_run to fo_reporting;
grant update (state) on report_run to fo_reporting;
alter table report_run add column output_storage_ref text,
  add constraint report_run_storage_ref check (output_storage_ref is null or length(trim(output_storage_ref)) > 0),
  add constraint report_run_file_hash check (file_hash is null or octet_length(file_hash) = 32),
  add constraint report_run_ready_has_file check (state not in (3803, 3804)
    or (generated_at is not null and output_media_ref is not null and output_storage_ref is not null and file_hash is not null and row_count is not null));
create unique index report_run_live_uq on report_run (report_kind, scope_kind, scope_ref, period_from, period_to)
  where state in (3801, 3802, 3803, 3804) and scope_ref is not null;
