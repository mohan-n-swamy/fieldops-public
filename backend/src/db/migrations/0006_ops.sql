-- 0006_ops: task_type, location, visit, task, incident, notification, report_run. Owner module: ops (C09).
-- All are C01-proposed from ENTITY-MODEL 4.31-4.33, 4.41, 4.46 and SCOPE-SYNC-R9 (ADM-08). The owner component confirms or amends by a NEW migration (rule 8).
-- Media, document and client references are plain uuid: those tables come in a later migration.

-- ---- task_type (xx = 69) ----
create table task_type (
  task_type_id   uuid primary key,
  org_ref        uuid not null references org(org_id),
  name           text not null,
  created_at     timestamptz not null,
  created_by     uuid not null,
  state          integer not null,
  check (state in (6901,6902))
);
create unique index task_type_name_uq on task_type (org_ref, lower(name));

-- ---- location (xx = 70). A named place a mobile worker visits. It may belong to a post. ----
create table location (
  location_id    uuid primary key,
  branch_ref     uuid references branch(branch_id),
  post_ref       uuid references post(post_id),
  name           text not null,
  address        text,
  lat_e6         integer,
  lng_e6         integer,
  created_at     timestamptz not null,
  created_by     uuid not null,
  state          integer not null,
  check (state in (7001,7002)),
  check (lat_e6 is null or lat_e6 between -90000000 and 90000000),
  check (lng_e6 is null or lng_e6 between -180000000 and 180000000),
  check ((lat_e6 is null) = (lng_e6 is null))
);

-- ---- visit (xx = 32). Arrive, do, leave. For mobile roles visits build the day. ----
create table visit (
  visit_id            uuid primary key,
  staff_ref           uuid not null references staff(staff_id),
  post_ref            uuid references post(post_id),
  location_ref        uuid references location(location_id),
  planned_at          timestamptz,
  arrived_at          timestamptz,
  left_at             timestamptz,
  arrive_lat_e6       integer,
  arrive_lng_e6       integer,
  arrive_accuracy_m   integer,
  leave_lat_e6        integer,
  leave_lng_e6        integer,
  purpose             text,
  photo_media_refs    uuid[],
  notes               text,
  outcome             text,
  supersedes_visit_ref uuid references visit(visit_id),
  created_at          timestamptz not null,
  created_by          uuid not null,
  state               integer not null,
  check (state between 3201 and 3206),
  check (post_ref is not null or location_ref is not null),
  check (left_at is null or arrived_at is null or left_at >= arrived_at)
);
create index visit_staff_ix on visit (staff_ref, arrived_at);

-- ---- task (xx = 31). Given to a staff member, a post or a location. ----
create table task (
  task_id               uuid primary key,
  title                 text not null,
  description           text,
  task_type_ref         uuid references task_type(task_type_id),
  assigned_staff_ref    uuid references staff(staff_id),
  branch_ref            uuid references branch(branch_id),
  post_ref              uuid references post(post_id),
  location_ref          uuid references location(location_id),
  visit_ref             uuid references visit(visit_id),
  due_at                timestamptz,
  priority              smallint not null,           -- 1 low, 2 normal, 3 high
  media_refs            uuid[],
  completed_at          timestamptz,
  supersedes_task_ref   uuid references task(task_id),
  created_at            timestamptz not null,
  created_by            uuid not null,
  state                 integer not null,
  check (state between 3101 and 3107),
  check (priority in (1,2,3)),
  check (assigned_staff_ref is not null or post_ref is not null or location_ref is not null)
);
create index task_staff_ix on task (assigned_staff_ref, state);
create index task_post_ix on task (post_ref, state);

-- ---- incident (xx = 33) ----
-- incident_type: 1 equipment_fault, 2 access_refused, 3 safety_concern, 4 client_complaint, 5 other (the list is open in ENTITY-MODEL 4.33).
create table incident (
  incident_id          uuid primary key,
  incident_type        smallint not null,
  severity             smallint not null,            -- 1 low, 2 medium, 3 high
  reporter_ref         uuid not null references staff(staff_id),
  branch_ref           uuid references branch(branch_id),
  post_ref             uuid references post(post_id),
  occurred_at          timestamptz not null,
  lat_e6               integer,
  lng_e6               integer,
  description          text not null,
  media_refs           uuid[],
  assigned_to          uuid,
  resolution_note      text,
  resolved_at          timestamptz,
  created_at           timestamptz not null,
  created_by           uuid not null,
  state                integer not null,
  check (state between 3301 and 3307),
  check (incident_type between 1 and 5),
  check (severity in (1,2,3))
);
create index incident_post_ix on incident (post_ref, occurred_at);

-- ---- notification (xx = 56). Internal staff only. Never to a client. ----
create table notification (
  notification_id     uuid primary key,
  recipient_staff_ref uuid not null references staff(staff_id),
  kind                text not null,
  related_entity_type smallint,
  related_entity_id   uuid,
  channel             smallint not null,             -- 1 push, 2 in_app
  body                text not null,
  delivered_at        timestamptz,
  read_at             timestamptz,
  expires_at          timestamptz,
  created_at          timestamptz not null,
  created_by          uuid not null,
  state               integer not null,
  check (state between 5601 and 5604),
  check (channel in (1,2))
);
create index notification_recipient_ix on notification (recipient_staff_ref, created_at desc);

-- ---- report_run (xx = 38) ----
-- report_kind: 1 attendance_grid (REP-01), 2 ot (REP-02), 3 daily_absent, 4 missing_on_duty, 5 mo_overdue (REP-03), 6 shift (REP-04), 7 attendance_export (E23).
-- scope_kind: 1 org, 2 branch, 3 post, 4 staff. The produced file is immutable; a re-run is a new row.
create table report_run (
  run_id               uuid primary key,
  report_kind          smallint not null,
  scope_kind           smallint not null,
  scope_ref            uuid,
  period_from          date not null,
  period_to            date not null,
  filters              jsonb,
  template_ref         uuid,
  template_version     integer,
  inputs_fingerprint   bytea,
  requested_by         uuid not null,
  requested_at         timestamptz not null,
  generated_at         timestamptz,
  output_media_ref     uuid,
  file_hash            bytea,
  row_count            integer,
  destination_note     text,
  marked_sent_by       uuid,
  marked_sent_at       timestamptz,
  trigger_kind         smallint not null,            -- 1 manual, 2 scheduled
  failure_reason       text,
  supersedes_run_ref   uuid references report_run(run_id),
  created_at           timestamptz not null,
  created_by           uuid not null,
  state                integer not null,
  check (state between 3801 and 3807),
  check (report_kind between 1 and 7),
  check (scope_kind between 1 and 4),
  check (trigger_kind in (1,2)),
  check (period_to >= period_from),
  check (row_count is null or row_count >= 0)
);
create index report_run_kind_ix on report_run (report_kind, requested_at desc);

-- ---- grants ----
grant select on task_type, location, visit, task, incident, notification, report_run to fo_reader;
grant insert, update on task_type, location, visit, task, incident, notification, report_run to fo_ops;
