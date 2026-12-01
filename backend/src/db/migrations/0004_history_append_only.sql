-- 0004_history_append_only: audit_entry, event_log, outbox, and E5 enforcement in the database.
-- E5: history is insert-only. REVOKE UPDATE/DELETE/TRUNCATE + guard triggers that also stop the table owner.
-- Owner of the writing code: history/sync (C02). C02 does not create these tables.
-- Redaction (audit state 3902) is not built, by decision (C01.md Differences 18): personal staff fields never carry values in
-- changed_fields (CHECK below), so a staff purge leaves no copy here. STOP: do not add an exception path to the audit guard.

-- ---- audit_entry (xx = 39). lld 3.2. One row per change, same transaction as the change. ----
create table audit_entry (
  audit_id         bigint generated always as identity primary key,
  entity_type      smallint not null,      -- the xx place code (20 = attendance_event, 22 = correction, ...)
  entity_id        uuid not null,
  seq              integer not null,       -- monotonic per entity, starts at 1
  at               timestamptz not null,
  actor_id         uuid not null,          -- staff, or a system actor. Never null.
  actor_role       text not null,          -- owner | ops_head | supervisor | field_worker | system
  via              text not null,          -- screen id or job name
  reason_code      smallint not null,      -- lld 4.2 audit.reason_code
  reason_text      text,
  from_state       integer,
  to_state         integer,
  changed_fields   jsonb,                  -- {"field": {"old": .., "new": ..}}; a personal field is {"field": {"changed": true}}
  source_event_id  uuid,
  request_id       uuid,
  prev_hash        bytea,
  unique (entity_type, entity_id, seq),
  check (seq >= 1),
  check (reason_code not in (5,6,7,8,9,10,11,12,14) or length(coalesce(reason_text,'')) > 0),
  -- retention: no old or new value of a personal staff field is ever stored in history
  constraint audit_entry_no_personal_values check (changed_fields is null or not jsonb_path_exists(changed_fields,
    '$.keyvalue() ? (@.key like_regex "^(legal_name|display_name|phone|email|date_of_birth|gender|emergency_contact|photo_media_ref|bank_account_ref|payroll_ref)$" && (exists(@.value.old) || exists(@.value.new)))',
    '{}', true))
);
create index audit_entry_at_ix on audit_entry (at);
create index audit_entry_request_ix on audit_entry (request_id) where request_id is not null;

-- ---- event_log. C01-proposed (no owner definition exists); history/sync owner confirms. ----
-- The ordered stream of domain events. It feeds the live feed (CC-01) and the events screen (CC-04). Insert-only.
create table event_log (
  event_seq     bigint generated always as identity primary key,
  at            timestamptz not null,
  kind          text not null,             -- dotted name, e.g. attendance.accepted
  entity_type   smallint not null,         -- xx place code
  entity_id     uuid not null,
  staff_ref     uuid,
  branch_ref    uuid,
  post_ref      uuid,
  actor_id      uuid not null,
  request_id    uuid,
  payload       jsonb not null,
  check (kind ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$')
);
create index event_log_at_ix on event_log (at);
create index event_log_staff_ix on event_log (staff_ref, at) where staff_ref is not null;
create index event_log_branch_ix on event_log (branch_ref, at) where branch_ref is not null;
create index event_log_entity_ix on event_log (entity_type, entity_id);

-- ---- outbox (xx = 72). C01-proposed (no owner definition exists); history/sync owner confirms. ----
-- Transactional outbox: a module inserts a row in its own business transaction; the dispatcher (history/sync) sends it later.
-- Rows are NOT append-only: the dispatcher moves state and counts attempts.
create table outbox (
  outbox_id      uuid primary key,
  topic          text not null,            -- e.g. notification.push
  dedupe_key     text not null unique,     -- a retried insert does not double-send
  payload        jsonb not null,
  available_at   timestamptz not null,
  attempts       integer not null,
  last_error     text,
  dispatched_at  timestamptz,
  created_at     timestamptz not null,
  created_by     uuid not null,
  state          integer not null,
  check (state in (7201,7202,7203,7204)),
  check (attempts >= 0)
);
create index outbox_due_ix on outbox (available_at) where state = 7201;

-- ---- E5 at the database ----
revoke all on attendance_event, audit_entry, event_log from public;
revoke update, delete, truncate on attendance_event, audit_entry, event_log
  from fo_reader, fo_appender, fo_config, fo_identity, fo_onboarding, fo_roster, fo_attendance, fo_history,
       fo_dayledger, fo_leave, fo_reporting, fo_ops, fo_commandcenter;

grant select on audit_entry, event_log, outbox to fo_reader;
-- every writing module inserts into the three tables (the C02 writer runs in the caller's transaction)
grant insert on audit_entry, event_log, outbox to fo_appender;
-- only history/sync moves outbox state
grant update on outbox to fo_history;
-- attendance_event: no role holds UPDATE. The attendance module uses the two SECURITY DEFINER functions at the end of this file.

-- audit_entry and event_log: no update, no delete, no truncate, for every role including the owner.
create function history_guard() returns trigger language plpgsql as $$
begin
  raise exception '% is append-only: % denied', tg_table_name, tg_op using errcode = '42501';
end $$;
create trigger audit_entry_no_change before update or delete on audit_entry
  for each row execute function history_guard();
create trigger audit_entry_no_truncate before truncate on audit_entry
  for each statement execute function history_guard();
create trigger event_log_no_change before update or delete on event_log
  for each row execute function history_guard();
create trigger event_log_no_truncate before truncate on event_log
  for each statement execute function history_guard();

-- attendance_event: no delete; update only state + group C; each group C column is write-once on its own (lld 3.1);
-- state moves only along lld 4.1 arrows (E1). The trigger binds the owner and the SECURITY DEFINER functions too.
create function attendance_event_guard() returns trigger language plpgsql as $$
declare
  group_c text[] := array['geo_radius_m','geo_distance_m','geo_inside','geo_trust','face_score',
                          'face_liveness','template_ref','check_result','settings_bound'];
  o jsonb;
  n jsonb;
  c text;
begin
  if tg_op = 'DELETE' then
    raise exception 'attendance_event is append-only: delete denied' using errcode = '42501';
  end if;
  o := to_jsonb(old);
  n := to_jsonb(new);
  if (n - group_c - 'state' - 'check_reasons') is distinct from (o - group_c - 'state' - 'check_reasons') then
    raise exception 'attendance_event is append-only: only state and group C may change' using errcode = '42501';
  end if;
  foreach c in array group_c loop
    if o ->> c is not null and (n -> c) is distinct from (o -> c) then
      raise exception 'attendance_event is append-only: group C column % is write-once', c using errcode = '42501';
    end if;
  end loop;
  -- check_reasons is never NULL: it freezes once it is not empty or the check result is stored
  if (old.check_reasons <> '{}' or old.check_result is not null) and new.check_reasons is distinct from old.check_reasons then
    raise exception 'attendance_event is append-only: group C column check_reasons is write-once' using errcode = '42501';
  end if;
  if new.state <> old.state and not (
       (old.state = 2002 and new.state in (2003, 2004)) or
       (old.state = 2003 and new.state in (2004, 2005)) or
       (old.state = 2004 and new.state in (2005, 2006))) then
    raise exception 'attendance_event: illegal state move % -> %', old.state, new.state using errcode = '23514';
  end if;
  return new;
end $$;
create trigger attendance_event_no_change before update or delete on attendance_event
  for each row execute function attendance_event_guard();
create trigger attendance_event_no_truncate before truncate on attendance_event
  for each statement execute function history_guard();

-- The only write paths after insert. SECURITY DEFINER, EXECUTE to fo_attendance only (same pattern as exception_item_raise in 0005).
-- Both are compare-and-set: they return false when the row is not in the expected state. The guard above still runs.
create function attendance_event_set_check(
  p_event_id uuid, p_to_state integer, p_geo_radius_m integer, p_geo_distance_m integer, p_geo_inside boolean,
  p_geo_trust smallint, p_face_score integer, p_face_liveness smallint, p_template_ref uuid, p_check_result smallint,
  p_check_reasons smallint[], p_settings_bound jsonb
) returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if p_to_state not in (2003, 2004) or p_check_result is null or p_settings_bound is null then
    raise exception 'attendance_event_set_check: to_state must be 2003 or 2004; check_result and settings_bound are required'
      using errcode = '22023';
  end if;
  update attendance_event
     set geo_radius_m = p_geo_radius_m, geo_distance_m = p_geo_distance_m, geo_inside = p_geo_inside, geo_trust = p_geo_trust,
         face_score = p_face_score, face_liveness = p_face_liveness, template_ref = p_template_ref,
         check_result = p_check_result, check_reasons = coalesce(p_check_reasons, '{}'), settings_bound = p_settings_bound,
         state = p_to_state
   where event_id = p_event_id and state = 2002;
  return found;
end $$;

create function attendance_event_move(p_event_id uuid, p_from integer, p_to integer)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update attendance_event set state = p_to where event_id = p_event_id and state = p_from;
  return found;
end $$;

revoke all on function attendance_event_set_check(uuid, integer, integer, integer, boolean, smallint, integer, smallint, uuid, smallint, smallint[], jsonb) from public;
revoke all on function attendance_event_move(uuid, integer, integer) from public;
grant execute on function attendance_event_set_check(uuid, integer, integer, integer, boolean, smallint, integer, smallint, uuid, smallint, smallint[], jsonb) to fo_attendance;
grant execute on function attendance_event_move(uuid, integer, integer) to fo_attendance;
