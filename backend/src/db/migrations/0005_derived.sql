-- 0005_derived: day_mark, overtime_record, exception_item, leave_request, leave_policy, leave_balance, holiday, movement_order.
-- Owner modules: day-ledger (day_mark, overtime_record, exception_item), leave (leave_*, holiday), reporting (movement_order).
-- Tables marked "C01-proposed" have no owner definition yet. Their owner component confirms or amends by a NEW migration (rule 8).
-- Money: none. Leave and OT amounts are integers (minutes, or days x 100). No float anywhere (E3).

-- ---- day_mark (xx = 67). C01-proposed. One mark per staff per local work date. Derived by dayMark() (lld 7.4, R9 codes). ----
-- mark: 1 P present, 2 H half-day, 3 A absent, 4 HOL holiday, 5 CL, 6 SL, 7 EL, 8 UL, 9 EM, 10 CO, 11 OS other-site.
-- settings_bound lists the setting_id values this mark was computed with (rule 6): {"early_window_min":"<uuid>", ...}.
-- 6702 frozen = the day was closed. A later change is a new row that supersedes (6703).
create table day_mark (
  day_mark_id            uuid primary key,
  staff_ref              uuid not null references staff(staff_id),
  work_date              date not null,
  mark                   smallint not null,
  branch_ref             uuid references branch(branch_id),
  post_ref               uuid references post(post_id),
  schedule_ref           uuid references schedule(schedule_id),
  leave_request_ref      uuid,                                  -- leave_request (below); plain ref to keep creation order simple
  worked_minutes         integer,
  needs_correction       boolean not null,
  excused                boolean not null,
  derivation_version     smallint not null,
  settings_bound         jsonb not null,
  supersedes_day_mark_ref uuid references day_mark(day_mark_id),
  created_at             timestamptz not null,
  created_by             uuid not null,
  state                  integer not null,
  check (state in (6701,6702,6703)),
  check (mark between 1 and 11),
  check (worked_minutes is null or worked_minutes >= 0),
  check (jsonb_typeof(settings_bound) = 'object')
);
create unique index day_mark_live_uq on day_mark (staff_ref, work_date) where state in (6701,6702);
create index day_mark_day_ix on day_mark (work_date, branch_ref);

-- ---- overtime_record (xx = 30). ENTITY-MODEL 4.30. C01-proposed columns. Three numbers, never merged: worked, approved, payable. ----
-- flag_kind: 1 past_shift, 2 back_to_back, 3 h24, 4 h36, 5 mobile_excess. ot_model: 1 shift_model, 2 interval_model.
-- The thresholds used are recorded in settings_bound (rule 6).
create table overtime_record (
  ot_id                  uuid primary key,
  staff_ref              uuid not null references staff(staff_id),
  work_date              date not null,
  ot_model               smallint not null,
  flag_kind              smallint not null,
  version                integer not null,
  interval_refs          uuid[] not null,
  worked_minutes         integer not null,
  approved_minutes       integer,
  payable_minutes        integer,
  settings_bound         jsonb not null,
  approved_by            uuid,
  approved_at            timestamptz,
  decision_reason        text,
  supersedes_ot_ref      uuid references overtime_record(ot_id),
  created_at             timestamptz not null,
  created_by             uuid not null,
  state                  integer not null,
  check (state between 3001 and 3007),
  check (ot_model in (1,2)),
  check (flag_kind between 1 and 5),
  check (version >= 1),
  check (worked_minutes >= 0),
  check (approved_minutes is null or approved_minutes >= 0),
  check (payable_minutes is null or payable_minutes >= 0),
  check (jsonb_typeof(settings_bound) = 'object'),
  unique (staff_ref, work_date, flag_kind, version)
);

-- ---- exception_item (xx = 42). lld 3.5 + C07, with post/branch/schedule (R9). ----
-- kind registry (shared enum): 1 failed_check, 2 late_login, 3 missed_punch, 4 sync_conflict, 5 late_sync_after_close, 6 geo_exit, 7 post_short.
-- Many modules RAISE; only day-ledger MUTATES (rule 8). Raisers call exception_item_raise() below, never INSERT.
-- idempotency_key: built by the raiser as '<kind>:<source_ref>:<version>'. A retried raise returns the existing row.
create table exception_item (
  exception_id     uuid primary key,
  kind             smallint not null,
  severity         smallint not null,         -- 1 info, 2 warn, 3 act_now (set by rule, lld 7.5)
  staff_ref        uuid references staff(staff_id),
  branch_ref       uuid references branch(branch_id),
  post_ref         uuid references post(post_id),
  schedule_ref     uuid references schedule(schedule_id),
  source_ref       uuid not null,             -- event, interval, assignment or demand id
  raised_at        timestamptz not null,
  due_by           timestamptz,
  assigned_to      uuid,
  resolution       smallint,                  -- 1 approved, 2 corrected, 3 dismissed, 4 escalated, 5 marked_coming, 6 marked_absent, 7 marked_excused
  resolved_by      uuid,
  resolved_at      timestamptz,
  resolution_note  text,
  idempotency_key  text not null unique,
  created_at       timestamptz not null,
  created_by       uuid not null,
  state            integer not null,
  check (state in (4201,4202,4203,4204,4205,4206)),
  check (kind between 1 and 7),
  check (severity in (1,2,3)),
  check (resolution is null or resolution between 1 and 7)
);
create unique index exception_open_uq on exception_item (kind, source_ref) where state in (4201,4202,4203);
create index exception_post_ix on exception_item (post_ref, state);
create index exception_branch_ix on exception_item (branch_ref, state);

-- The one write path for raisers outside day-ledger. SECURITY DEFINER so the caller's own role needs no INSERT right.
-- It only inserts a state-4201 row; an existing open row for the same (kind, source_ref) or the same key is returned unchanged.
create function exception_item_raise(
  p_exception_id uuid, p_kind smallint, p_severity smallint, p_staff_ref uuid, p_branch_ref uuid, p_post_ref uuid,
  p_schedule_ref uuid, p_source_ref uuid, p_raised_at timestamptz, p_due_by timestamptz,
  p_idempotency_key text, p_actor uuid
) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare v uuid;
begin
  insert into exception_item (exception_id, kind, severity, staff_ref, branch_ref, post_ref, schedule_ref, source_ref,
                              raised_at, due_by, idempotency_key, created_at, created_by, state)
  values (p_exception_id, p_kind, p_severity, p_staff_ref, p_branch_ref, p_post_ref, p_schedule_ref, p_source_ref,
          p_raised_at, p_due_by, p_idempotency_key, p_raised_at, p_actor, 4201)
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
revoke all on function exception_item_raise(uuid, smallint, smallint, uuid, uuid, uuid, uuid, uuid, timestamptz, timestamptz, text, uuid) from public;
grant execute on function exception_item_raise(uuid, smallint, smallint, uuid, uuid, uuid, uuid, uuid, timestamptz, timestamptz, text, uuid) to fo_appender;

-- ---- leave_policy (xx = 27). ENTITY-MODEL 4.27, reference columns. Amounts: days x 100 (1.25 per month = 125). NULL = rule does not apply / unlimited. ----
-- leave_type: 1 CL casual, 2 SL sick, 3 EL earned, 4 UL unpaid, 5 EM emergency, 6 CO comp-off, 7 HD half-day.
-- accrual_kind: 1 annual_grant, 2 monthly. paid, half_day_allowed and coverage_check are NULL until Mohan sets them (the reference shows no value).
-- provenance: 1 reference_default (Mohan confirms), 2 mohan_set. Policy edits never change past approved leave or balances.
create table leave_policy (
  policy_id                 uuid primary key,
  org_ref                   uuid not null references org(org_id),
  leave_type                smallint not null,
  name                      text not null,
  paid                      boolean,
  entitlement_x100          integer,
  accrual_kind              smallint,
  accrual_per_month_x100    integer,
  carry_forward_max_x100    integer,
  half_day_allowed          boolean,
  attachment_after_days     integer,
  max_consecutive_days      integer,
  notice_days               integer,
  coverage_check            boolean,
  applies_to_role_keys      text[],
  provenance                smallint not null,
  valid_from                date not null,
  valid_to                  date,
  supersedes_policy_ref     uuid references leave_policy(policy_id),
  approved_by               uuid,
  created_at                timestamptz not null,
  created_by                uuid not null,
  state                     integer not null,
  check (state between 2701 and 2704),
  check (leave_type between 1 and 7),
  check (accrual_kind is null or accrual_kind in (1,2)),
  check (provenance in (1,2)),
  check (entitlement_x100 is null or entitlement_x100 >= 0),
  check (accrual_per_month_x100 is null or accrual_per_month_x100 >= 0),
  check (carry_forward_max_x100 is null or carry_forward_max_x100 >= 0),
  check (valid_to is null or valid_to >= valid_from),
  unique (org_ref, leave_type, valid_from)
);
create unique index leave_policy_active_uq on leave_policy (org_ref, leave_type) where state = 2702;

-- ---- leave_request (xx = 28). ENTITY-MODEL 4.28. ----
create table leave_request (
  leave_request_id        uuid primary key,
  staff_ref               uuid not null references staff(staff_id),
  leave_type              smallint not null,
  policy_ref              uuid not null references leave_policy(policy_id),   -- the version in force at request time
  from_date               date not null,
  to_date                 date not null,
  half_day                boolean not null,
  half_day_part           smallint,                                           -- 1 first half, 2 second half
  reason_text             text,
  attachment_document_refs uuid[],
  coverage_check          jsonb,                                              -- shortage at affected posts and schedules
  submitted_at            timestamptz,
  decided_by              uuid,
  decided_at              timestamptz,
  decision_note           text,
  supersedes_request_ref  uuid references leave_request(leave_request_id),
  request_key             uuid not null unique,                               -- Idempotency-Key
  created_at              timestamptz not null,
  created_by              uuid not null,
  state                   integer not null,
  check (state between 2801 and 2807),
  check (leave_type between 1 and 7),
  check (to_date >= from_date),
  check (half_day_part is null or half_day_part in (1,2)),
  check (half_day or half_day_part is null)
);
create index leave_request_staff_ix on leave_request (staff_ref, from_date);
create index leave_request_state_ix on leave_request (state, from_date);
alter table day_mark add constraint day_mark_leave_fk foreign key (leave_request_ref) references leave_request(leave_request_id);

-- ---- leave_balance (xx = 29). One row per staff, leave type and year. Amounts are days x 100. ----
-- The ledger of entries is the audit_entry history of this row (entity_type 29): accrual, use, adjustment and carry-forward are changed_fields with actor and reason.
-- The columns below are the cache of that ledger. Current balance = opening + carried_in + accrued + adjusted - used. Reserved is shown separately.
create table leave_balance (
  balance_id         uuid primary key,
  staff_ref          uuid not null references staff(staff_id),
  leave_type         smallint not null,
  period_year        smallint not null,
  policy_ref         uuid not null references leave_policy(policy_id),
  opening_x100       integer not null,
  carried_in_x100    integer not null,
  accrued_x100       integer not null,
  used_x100          integer not null,
  reserved_x100      integer not null,
  adjusted_x100      integer not null,
  created_at         timestamptz not null,
  created_by         uuid not null,
  state              integer not null,
  check (state between 2901 and 2904),
  check (leave_type between 1 and 7),
  check (used_x100 >= 0 and reserved_x100 >= 0),
  unique (staff_ref, leave_type, period_year)
);

-- ---- holiday (xx = 68). C01-proposed from the reference (Date, Name, Type). Weekly-off days are the setting key weekly_off_days. ----
create table holiday (
  holiday_id      uuid primary key,
  org_ref         uuid not null references org(org_id),
  holiday_date    date not null,
  name            text not null,
  holiday_type    text not null,
  created_at      timestamptz not null,
  created_by      uuid not null,
  state           integer not null,
  check (state in (6801,6802))
);
create unique index holiday_live_uq on holiday (org_ref, holiday_date) where state = 6801;

-- ---- movement_order (xx = 64). R9 MO: a new hire assigned but not yet first-deployed. Overdue is derived from date_issued, never stored. ----
create table movement_order (
  mo_id             uuid primary key,
  mo_no             text not null unique,
  date_issued       date not null,
  staff_ref         uuid not null references staff(staff_id),
  branch_ref        uuid not null references branch(branch_id),
  post_ref          uuid references post(post_id),
  role_ref          uuid not null references role(role_id),
  first_deployed_on date,
  issued_by         uuid not null,
  created_at        timestamptz not null,
  created_by        uuid not null,
  state             integer not null,
  check (state in (6401,6402,6403)),
  check ((state = 6402) = (first_deployed_on is not null))
);
create index movement_order_open_ix on movement_order (date_issued) where state = 6401;

-- ---- grants ----
grant select on day_mark, overtime_record, exception_item, leave_policy, leave_request, leave_balance, holiday, movement_order to fo_reader;
grant insert, update on day_mark, overtime_record, exception_item to fo_dayledger;
grant insert, update on leave_policy, leave_request, leave_balance, holiday to fo_leave;
grant insert, update on movement_order to fo_reporting;
