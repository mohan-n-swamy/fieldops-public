-- 0003_attendance: attendance_event (check-in/out, break), work_interval. Writers: attendance (C06) for attendance_event, day-ledger (C07) for work_interval.
-- Column authority: lld 3.1 and 3.3, with the R9 rename (site -> post, shift -> schedule) and the differences listed in C01.md.
-- E5 enforcement (REVOKE and guard trigger) for attendance_event is in 0004_history_append_only.sql.

-- ---- attendance_event (xx = 20). schema_version = 1. Frozen once C06 passes its gate. ----
create table attendance_event (
  event_id             uuid primary key,              -- UUIDv7 minted on the device = idempotency key
  schema_version       smallint not null,
  origin               smallint not null,             -- 1 device, 2 correction
  staff_ref            uuid not null references staff(staff_id),
  created_by           uuid not null,                 -- staff_ref (origin 1) or the deciding actor (origin 2)

  -- GROUP A: device-written. Immutable once stored.
  device_ref           uuid,                          -- device (plain ref). NULL only when origin = 2
  device_seq           bigint,                        -- per-device counter, never reset
  direction            smallint not null,             -- 1 in, 2 out, 3 break_start, 4 break_end (R9 on-break)
  occurred_at          timestamptz not null,          -- device clock (origin 2: the time the correction states)
  assignment_ref       uuid references assignment(assignment_id),
  schedule_ref         uuid references schedule(schedule_id),
  branch_ref           uuid not null references branch(branch_id),
  post_ref             uuid not null references post(post_id),
  off_plan_reason      text,                          -- required text when a mobile role punches off plan
  lat_e6               integer,                       -- NULL = location unavailable
  lng_e6               integer,
  accuracy_m           integer,
  geo_fixed_at         timestamptz,
  method               smallint,                      -- 1 gps_pin, 2 face. NULL only when origin = 2
  fallback_reason      smallint not null default 0,   -- 0 none, 1 face_fail, 2 face_unavailable, 3 consent_declined, 4 role_exempt
  pin_result           smallint,                      -- 1 verified_on_device. NULL when origin = 2
  selfie_media_ref     uuid,
  mock_location        boolean not null default false,
  integrity            smallint not null default 3,   -- 1 trusted, 2 flagged, 3 unknown
  offline              boolean not null,
  sync_attempts        integer not null default 0,

  -- GROUP B: server-stamped at receipt. Immutable.
  received_at          timestamptz not null,
  clock_offset_ms      bigint,
  clock_skew           boolean not null default false,
  effective_at         timestamptz not null,          -- the instant every derivation uses
  role_ref             uuid not null references role(role_id),
  role_type            smallint not null,             -- snapshot: 1 site_bound, 2 mobile
  payload_hash         bytea not null,

  -- GROUP C: server check result. Each column is written once (NULL to a value), then immutable. Written only by attendance_event_set_check().
  geo_radius_m         integer,                       -- the post fence radius used (snapshot; a later post edit does not change it)
  geo_distance_m       integer,                       -- metres from the post centre
  geo_inside           boolean,                       -- NULL for mobile roles and for origin 2
  geo_trust            smallint,                      -- 0 n/a, 1 ok, 2 low, 3 bad
  face_score           integer,                       -- basis points 0..10000
  face_liveness        smallint,                      -- 1 pass, 2 fail, 3 not_run
  template_ref         uuid,                          -- face-template used (plain ref)
  check_result         smallint,                      -- 1 pass, 2 needs_approval. NULL until checked
  check_reasons        smallint[] not null default '{}',
  settings_bound       jsonb,                         -- rule 6: {"geo_accuracy_max_m":"<setting_id>", ...} the thresholds the check used. NULL until checked

  -- links
  supersedes_event_ref uuid references attendance_event(event_id),
  correction_ref       uuid,                          -- correction (plain ref)

  -- cache of the latest history row (E5). Rebuildable from audit_entry.
  state                integer not null,

  check (state in (2002,2003,2004,2005,2006)),        -- 2001 lives only on the phone; 2007 is reserved and not minted (lld 10 item 4)
  check (schema_version >= 1),
  check (origin in (1,2)),
  check (direction in (1,2,3,4)),
  check (role_type in (1,2)),
  check (integrity in (1,2,3)),
  check (fallback_reason between 0 and 4),
  check ((origin = 1 and device_ref is not null and device_seq is not null and method is not null)
      or (origin = 2 and (supersedes_event_ref is not null or correction_ref is not null))),
  check (method is null or method in (1,2)),
  check (method is distinct from 2 or selfie_media_ref is not null or origin = 2),
  check (check_result is null or check_result in (1,2)),
  check (geo_trust is null or geo_trust between 0 and 3),
  check (face_liveness is null or face_liveness between 1 and 3),
  check (face_score is null or face_score between 0 and 10000),
  check (lat_e6 is null or lat_e6 between -90000000 and 90000000),
  check (lng_e6 is null or lng_e6 between -180000000 and 180000000),
  check (settings_bound is null or jsonb_typeof(settings_bound) = 'object'),
  check (check_result is null or settings_bound is not null)
);
-- NOT unique: (device_ref, device_seq) repeats are resolved in code under the per-staff lock (C02 defect D1). A same-seq, new-event_id row must be storable.
create index attendance_event_device_seq_ix on attendance_event (device_ref, device_seq);
create index attendance_event_staff_ix  on attendance_event (staff_ref, effective_at);
create index attendance_event_post_ix   on attendance_event (post_ref, effective_at);
create index attendance_event_branch_ix on attendance_event (branch_ref, effective_at);
create index attendance_event_open_ix   on attendance_event (state) where state in (2002, 2003);

-- ---- work_interval (xx = 21). Derived from events by day-ledger (C07, rule 9 item 5). Columns from lld 3.3 and C07. ----
-- settings_bound lists the setting_id values the derivation used (rule 6); schedule_ref binds the schedule values (schedule rows are frozen).
create table work_interval (
  interval_id             uuid primary key,
  staff_ref               uuid not null references staff(staff_id),
  in_event_ref            uuid not null references attendance_event(event_id),
  out_event_ref           uuid references attendance_event(event_id),   -- NULL while open
  start_at                timestamptz not null,
  end_at                  timestamptz,
  worked_minutes          integer,                                       -- NULL while open
  branch_ref              uuid not null references branch(branch_id),
  post_ref                uuid not null references post(post_id),
  schedule_ref            uuid references schedule(schedule_id),
  work_date               date not null,                                 -- local date in the branch time zone (lld 7.1)
  late_minutes            integer,
  early_leave_minutes     integer,
  roster_delta_minutes    integer,
  derivation_version      smallint not null,
  settings_bound          jsonb not null,
  supersedes_interval_ref uuid references work_interval(interval_id),
  created_at              timestamptz not null,
  created_by              uuid not null,
  state                   integer not null,
  check (state in (2101,2102,2103,2104,2105)),
  check (end_at is null or end_at >= start_at),
  check (worked_minutes is null or worked_minutes >= 0),
  check (jsonb_typeof(settings_bound) = 'object')
);
create unique index work_interval_live_uq on work_interval (staff_ref, in_event_ref) where state <> 2104;
create index work_interval_day_ix on work_interval (staff_ref, work_date);
create index work_interval_post_day_ix on work_interval (post_ref, work_date);

-- ---- grants ----
-- attendance_event is insert-only for every role. State and group C change only through the SECURITY DEFINER functions in 0004.
-- work_interval is written by day-ledger (rule 9 item 5), not attendance.
grant select on attendance_event, work_interval to fo_reader;
grant insert on attendance_event to fo_attendance;
grant insert, update on work_interval to fo_dayledger;
