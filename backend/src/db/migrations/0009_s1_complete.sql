-- 0009_s1_complete: what the slice-1 screens still lacked after 0008. Appended; 0001 to 0008 are not edited (rule 8).
-- Conventions as 0001: ids are uuid minted by code, no column keeps a default, every instant is timestamptz (E4), state is integer xxyy (E1/E1a).
-- No new DB role: each new table has one existing owner (rule 3). New places: 74 data request, 75 legal hold, 76 retention run, 77 plan change.
-- Places 54 (report schedule) and 57 (retention action) and the demand draft code 1901 already existed in ENTITY-MODEL.

-- ---- 1. branch: client and contract label, position, default schedule (ADM-09, ADM-06). Owner fo_config (branch has no row guard). ----
alter table branch
  add column client_label        text,
  add column contract_label      text,
  add column lat_e6              integer,
  add column lng_e6              integer,
  add column default_schedule_ref uuid references schedule(schedule_id),
  add constraint branch_position check ((lat_e6 is null) = (lng_e6 is null)
    and (lat_e6 is null or (lat_e6 between -90000000 and 90000000 and lng_e6 between -180000000 and 180000000)));

-- ---- 2. workforce plan per weekday (ADM-07). Owner fo_roster (demand has no row guard). ----
-- weekday_required[1..7] = Monday..Sunday; a NULL element = the post does not run that day; a NULL array = `required` applies every day.
-- A draft plan row is state 1901 (one per post, schedule and role); publishing moves the active row to 1903 and the draft to 1902 (same as setDemand).
alter table demand add column weekday_required integer[],
  add constraint demand_weekday_shape check (weekday_required is null or (cardinality(weekday_required) = 7 and 0 <= all (weekday_required)));
create unique index demand_draft_uq on demand (post_ref, schedule_ref, role_ref) where state = 1901;

-- ---- 3. plan_change (xx = 77): a single-date change to a post's schedule (ADM-07 "date changes"). Owner fo_roster. ----
-- change_kind: 1 not running that date, 2 ends at end_time that date. Only state may change after insert (E5).
create table plan_change (
  plan_change_id  uuid primary key,
  post_ref        uuid not null references post(post_id),
  schedule_ref    uuid not null references schedule(schedule_id),
  work_date       date not null,                -- local date at the post's branch
  change_kind     smallint not null,
  end_time        time,
  reason_text     text not null,
  created_at      timestamptz not null,
  created_by      uuid not null,
  state           integer not null,
  check (state in (7701,7702)),
  check (change_kind in (1,2)),
  check ((change_kind = 2) = (end_time is not null)),
  check (length(trim(reason_text)) > 0)
);
create unique index plan_change_live_uq on plan_change (post_ref, schedule_ref, work_date, change_kind) where state = 7701;
create index plan_change_date_ix on plan_change (work_date);
create trigger plan_change_no_change before update or delete on plan_change for each row execute function row_guard('state');
create trigger plan_change_no_truncate before truncate on plan_change for each statement execute function row_guard();
grant select on plan_change to fo_reader;
grant insert, update on plan_change to fo_roster;

-- The one place the required strength of a demand row on a date is decided. Every reader calls it (coverage, command center, plan).
create function demand_required(d demand, p_date date) returns integer language sql stable as $$
  select case
    when exists (select 1 from plan_change c where c.post_ref = d.post_ref and c.schedule_ref = d.schedule_ref and c.work_date = p_date
                   and c.change_kind = 1 and c.state = 7701) then 0
    when d.weekday_required is null then d.required
    else coalesce(d.weekday_required[extract(isodow from p_date)::int], 0)
  end
$$;
grant execute on function demand_required(demand, date) to fo_reader;

-- ---- 4. privacy (ADM-19). Owner fo_identity (consent is C03's). ----
-- data_request (xx = 74). kind: 1 withdraw consent, 2 erase data, 3 copy of data. categories: DATA_CATEGORY codes (1 face template, 2 selfie,
-- 3 location trail, 4 kyc identifiers, 5 attendance record). request_no is the screen's "Request 6": max + 1 under an advisory lock.
create table data_request (
  request_id    uuid primary key,
  request_no    integer not null unique,
  staff_ref     uuid not null references staff(staff_id),
  kind          smallint not null,
  categories    smallint[] not null,
  received_at   timestamptz not null,
  logged_by     uuid not null,
  outcome_note  text,
  closed_at     timestamptz,
  closed_by     uuid,
  output_media_ref   uuid,                      -- a copy request's export file (a blob id, no media_item row)
  output_storage_ref text,
  created_at    timestamptz not null,
  created_by    uuid not null,
  state         integer not null,
  check (state in (7401,7402,7403,7404)),
  check (kind in (1,2,3)),
  check (cardinality(categories) between 1 and 5 and categories <@ array[1,2,3,4,5]::smallint[]),
  check ((state in (7403,7404)) = (closed_at is not null and closed_by is not null and outcome_note is not null))
);
create index data_request_staff_ix on data_request (staff_ref);
create trigger data_request_no_change before update or delete on data_request
  for each row execute function row_guard('state,outcome_note,closed_at,closed_by,output_media_ref,output_storage_ref');
create trigger data_request_no_truncate before truncate on data_request for each statement execute function row_guard();

-- legal_hold (xx = 75). A hold pauses purge and erase of a category, for one staff member or (staff_ref null) for the whole category.
create table legal_hold (
  hold_id       uuid primary key,
  category      smallint not null,
  staff_ref     uuid references staff(staff_id),
  reason_text   text not null,
  hold_until    date,
  placed_by     uuid not null,
  placed_at     timestamptz not null,
  lifted_by     uuid,
  lifted_at     timestamptz,
  lift_reason   text,
  created_at    timestamptz not null,
  created_by    uuid not null,
  state         integer not null,
  check (state in (7501,7502)),
  check (category between 1 and 5),
  check (length(trim(reason_text)) > 0),
  check ((state = 7502) = (lifted_by is not null and lifted_at is not null and lift_reason is not null))
);
create index legal_hold_live_ix on legal_hold (category, staff_ref) where state = 7501;
create trigger legal_hold_no_change before update or delete on legal_hold
  for each row execute function row_guard('state,lifted_by,lifted_at,lift_reason');
create trigger legal_hold_no_truncate before truncate on legal_hold for each statement execute function row_guard();

-- retention_run (xx = 76): one pass over the categories with a period in force. mode: 1 plan (counts only), 2 execute.
create table retention_run (
  run_id       uuid primary key,
  mode         smallint not null,
  started_at   timestamptz not null,
  finished_at  timestamptz,
  run_by       uuid not null,
  created_at   timestamptz not null,
  created_by   uuid not null,
  state        integer not null,
  check (state in (7601,7602,7603)),
  check (mode in (1,2))
);
create trigger retention_run_no_change before update or delete on retention_run for each row execute function row_guard('state,finished_at');
create trigger retention_run_no_truncate before truncate on retention_run for each statement execute function row_guard();

-- retention_action (xx = 57): one purge (or planned purge) of one category, for a run or for one data request.
create table retention_action (
  retention_action_id uuid primary key,
  run_ref             uuid references retention_run(run_id),
  data_request_ref    uuid references data_request(request_id),
  staff_ref           uuid references staff(staff_id),
  category            smallint not null,
  period_days         integer,
  cutoff_at           timestamptz,
  due_count           integer not null,
  held_count          integer not null,
  purged_count        integer not null,
  run_at              timestamptz,
  run_by              uuid not null,
  outcome             text,
  created_at          timestamptz not null,
  created_by          uuid not null,
  state               integer not null,
  check (state in (5701,5702,5703,5704)),
  check (category between 1 and 5),
  check (due_count >= 0 and held_count >= 0 and purged_count >= 0),
  check ((run_ref is not null) <> (data_request_ref is not null))
);
create index retention_action_run_ix on retention_action (run_ref);
create index retention_action_request_ix on retention_action (data_request_ref);
create trigger retention_action_no_change before update or delete on retention_action
  for each row execute function row_guard('state,run_at,purged_count,outcome');
create trigger retention_action_no_truncate before truncate on retention_action for each statement execute function row_guard();
grant select on data_request, legal_hold, retention_run, retention_action to fo_reader;
grant insert, update on data_request, legal_hold, retention_run, retention_action to fo_identity;

-- ---- 5. report centre (REP-01). Owner fo_reporting. ----
-- report_kind now runs 1 to 20: 8 attendance detail, 9 absentee, 10 understaffed, 11 shortage, 12 visit, 13 late (REPORT_KIND in state-codes.ts).
alter table report_run drop constraint report_run_report_kind_check;
alter table report_run add constraint report_run_report_kind_check check (report_kind between 1 and 20);
-- Mark as sent: the ops head says where the file went. state 3803 -> 3804 plus these three columns, once.
grant update (marked_sent_by, marked_sent_at, destination_note) on report_run to fo_reporting;
alter table report_run add constraint report_run_sent_marked check ((marked_sent_at is null) = (marked_sent_by is null));

-- report_schedule (xx = 54): a standing instruction. rhythm: 1 daily, 2 weekly (weekday 1 Mon .. 7 Sun), 3 monthly (on the 1st). at_time is local at the scope's
-- branch (the org time zone for an all-branch scope). An edit is a new row that supersedes the old one.
create table report_schedule (
  report_schedule_id uuid primary key,
  report_kind        smallint not null,
  scope_kind         smallint not null,
  scope_ref          uuid,
  rhythm             smallint not null,
  weekday            smallint,
  at_time            time not null,
  next_run_at        timestamptz not null,
  last_run_ref       uuid references report_run(run_id),
  supersedes_ref     uuid references report_schedule(report_schedule_id),
  owner_staff_ref    uuid not null,
  created_at         timestamptz not null,
  created_by         uuid not null,
  state              integer not null,
  check (state in (5401,5402,5403)),
  check (report_kind between 1 and 20 and report_kind <> 7),
  check (scope_kind between 1 and 3),
  check ((scope_kind = 1) = (scope_ref is null)),
  check (rhythm in (1,2,3)),
  check ((rhythm = 2) = (weekday is not null)),
  check (weekday is null or weekday between 1 and 7)
);
create index report_schedule_due_ix on report_schedule (next_run_at) where state = 5401;
create trigger report_schedule_no_change before update or delete on report_schedule
  for each row execute function row_guard('state,next_run_at,last_run_ref');
create trigger report_schedule_no_truncate before truncate on report_schedule for each statement execute function row_guard();
grant select on report_schedule to fo_reader;
grant insert, update on report_schedule to fo_reporting;

-- ---- 6. route ids run past E99 (E100 to E116 are loop 2 routes): the idempotency row accepts three digits. ----
alter table api_idempotency drop constraint api_idempotency_route_id_check;
alter table api_idempotency add constraint api_idempotency_route_id_check check (route_id ~ '^E[0-9]{2,3}$');

-- ---- 7. rejecting a proposed setting (ADM-13). A row's effective_to stays write-once once it has taken effect. Two things more are allowed: ----
-- (a) a close that has not taken effect yet (effective_to still ahead) may be undone, back to open; (b) a row that has not started may be closed at its own
-- start (an empty range [from, from)), so a rejected proposal reads as never in force and its predecessor is open again. Nothing in the past changes.
alter table setting drop constraint setting_check1;
alter table setting add constraint setting_effective_order check (effective_to is null or effective_to >= effective_from);
create or replace function setting_guard() returns trigger language plpgsql as $$
begin
  if tg_op in ('DELETE', 'TRUNCATE') then
    raise exception 'setting: % denied', tg_op using errcode = '42501';
  end if;
  if tg_op = 'INSERT' then
    -- the past is not rewritten: a new row may not start before a later row of the same key and scope. A rejected proposal (empty range) is not a later row.
    if exists (select 1 from setting s where s.org_ref = new.org_ref and s.key = new.key and s.branch_ref is not distinct from new.branch_ref
                 and s.effective_from > new.effective_from and (s.effective_to is null or s.effective_to > s.effective_from)) then
      raise exception 'setting: % may not start before the latest row of its key and scope', new.key using errcode = '42501';
    end if;
    return new;
  end if;
  if (to_jsonb(new) - 'state' - 'effective_to') is distinct from (to_jsonb(old) - 'state' - 'effective_to') then
    raise exception 'setting: only state and effective_to may change; add a new row instead' using errcode = '42501';
  end if;
  if new.effective_to is distinct from old.effective_to then
    if old.effective_to is not null then
      if not (new.effective_to is null and old.effective_to > now()) then
        raise exception 'setting: effective_to is write-once' using errcode = '42501';
      end if;
    elsif new.effective_to < now() then
      raise exception 'setting: effective_to may not close a row in the past' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;
