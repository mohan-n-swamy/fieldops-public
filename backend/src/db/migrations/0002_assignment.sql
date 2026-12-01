-- 0002_assignment: assignment (staff -> post -> schedule), demand (workforce plan). Owner module: roster.
-- R9: assignment was staff -> site -> shift. The shift instance is gone. A day's shift is (schedule, date), derived in code with the branch time zone.

-- ---- assignment (xx = 18) ----
create table assignment (
  assignment_id            uuid primary key,
  staff_ref                uuid not null references staff(staff_id),
  post_ref                 uuid not null references post(post_id),
  schedule_ref             uuid not null references schedule(schedule_id),
  role_ref                 uuid not null references role(role_id),
  valid_from               date not null,                  -- local date, first day in force
  valid_to                 date,                           -- local date, last day in force; NULL = open
  assigned_by              uuid not null,                  -- staff_ref
  source                   smallint not null,              -- 1 manual, 2 pattern, 3 swap, 4 replacement
  replaces_assignment_ref  uuid references assignment(assignment_id),
  created_at               timestamptz not null,
  created_by               uuid not null,
  state                    integer not null,
  check (state in (1801,1802,1803,1804,1805,1806)),
  check (source in (1,2,3,4)),
  check (valid_to is null or valid_to >= valid_from),
  check (source <> 4 or replaces_assignment_ref is not null),
  -- ENTITY-MODEL 4.17: one live assignment per staff member and shift instance (schedule, date), whatever the post.
  -- A replacement ends or cancels the old row before it inserts the new one, in one transaction.
  constraint assignment_no_overlap exclude using gist (
    staff_ref with =, schedule_ref with =, daterange(valid_from, valid_to, '[]') with &&) where (state in (1801,1802))
);
create index assignment_staff_ix on assignment (staff_ref, valid_from);
create index assignment_post_ix on assignment (post_ref) where state in (1801,1802);
create index assignment_schedule_ix on assignment (schedule_ref) where state in (1801,1802);

-- ---- demand (xx = 19). Required strength for one post and schedule by role. ----
-- required has no default: ops enters it through the workforce-plan screen (ADM-07).
create table demand (
  demand_id               uuid primary key,
  post_ref                uuid not null references post(post_id),
  schedule_ref            uuid not null references schedule(schedule_id),
  role_ref                uuid not null references role(role_id),
  required                integer not null,
  sanctioned              integer,                         -- strength under contract; S3 reads it
  valid_from              timestamptz not null,
  valid_to                timestamptz,
  supersedes_demand_ref   uuid references demand(demand_id),
  set_by                  uuid not null,                   -- staff_ref
  created_at              timestamptz not null,
  created_by              uuid not null,
  state                   integer not null,
  check (state in (1901,1902,1903,1904)),
  check (required >= 0),
  check (sanctioned is null or sanctioned >= 0),
  check (valid_to is null or valid_to > valid_from)
);
-- one active row per post, schedule and role; a change is a new row and the old one moves to 1903
create unique index demand_active_uq on demand (post_ref, schedule_ref, role_ref) where state = 1902;

grant select on assignment, demand to fo_reader;
grant insert, update on assignment, demand to fo_roster;
