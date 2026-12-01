// backend/src/db/schema.ts  (C01 owns it). The FROZEN contract that C02 to C12 read.
// It describes the tables made by db/migrations/0001..0008. The migrations are the source; this file must match them
// (backend/test/c01-schema.test.ts compares the two). Property names equal column names (snake_case) so row objects match lld.
// Instants use mode 'string': values stay RFC 3339 UTC strings (E4), never local Date objects. Dates (local work dates) are 'YYYY-MM-DD' strings.
// CHECK constraints, indexes and triggers live in the SQL only. An applied migration is never edited; a change is a new appended migration.
import { pgTable, uuid, text, integer, smallint, bigint, boolean, date, time, jsonb, timestamp, customType, primaryKey, type AnyPgColumn } from 'drizzle-orm/pg-core';

const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({ dataType: () => 'bytea' });

export const org = pgTable('org', {
  org_id: uuid('org_id').notNull().primaryKey(),
  org_code: text('org_code').notNull(),
  name: text('name').notNull(),
  default_time_zone: text('default_time_zone').notNull(),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
});

export const region = pgTable('region', {
  region_id: uuid('region_id').notNull().primaryKey(),
  org_ref: uuid('org_ref').notNull().references((): AnyPgColumn => org.org_id),
  region_key: text('region_key').notNull(),
  name: text('name').notNull(),
  parent_region_ref: uuid('parent_region_ref').references((): AnyPgColumn => region.region_id),
  lead_supervisor_ref: uuid('lead_supervisor_ref').references((): AnyPgColumn => staff.staff_id),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
});

export const branch = pgTable('branch', {
  branch_id: uuid('branch_id').notNull().primaryKey(),
  org_ref: uuid('org_ref').notNull().references((): AnyPgColumn => org.org_id),
  branch_code: text('branch_code').notNull(),
  name: text('name').notNull(),
  region_ref: uuid('region_ref').references((): AnyPgColumn => region.region_id),
  time_zone: text('time_zone').notNull(),
  address: text('address'),
  notes: text('notes'),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
  client_label: text('client_label'), // 0009 section 1
  contract_label: text('contract_label'),
  lat_e6: integer('lat_e6'),
  lng_e6: integer('lng_e6'),
  default_schedule_ref: uuid('default_schedule_ref').references((): AnyPgColumn => schedule.schedule_id),
});

export const post = pgTable('post', {
  post_id: uuid('post_id').notNull().primaryKey(),
  branch_ref: uuid('branch_ref').notNull().references((): AnyPgColumn => branch.branch_id),
  name: text('name').notNull(),
  description: text('description'),
  lat_e6: integer('lat_e6').notNull(),
  lng_e6: integer('lng_e6').notNull(),
  geo_radius_m: integer('geo_radius_m').notNull(),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
});

export const schedule = pgTable('schedule', {
  schedule_id: uuid('schedule_id').notNull().primaryKey(),
  org_ref: uuid('org_ref').notNull().references((): AnyPgColumn => org.org_id),
  name: text('name').notNull(),
  days: smallint('days').array().notNull(),
  start_time: time('start_time').notNull(),
  end_time: time('end_time').notNull(),
  crosses_midnight: boolean('crosses_midnight').notNull(),
  late_threshold_min: integer('late_threshold_min').notNull(),
  early_window_min: integer('early_window_min'),
  late_window_min: integer('late_window_min'),
  supersedes_schedule_ref: uuid('supersedes_schedule_ref').references((): AnyPgColumn => schedule.schedule_id),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
});

export const setting = pgTable('setting', {
  setting_id: uuid('setting_id').notNull().primaryKey(),
  org_ref: uuid('org_ref').notNull().references((): AnyPgColumn => org.org_id),
  scope_kind: smallint('scope_kind').notNull(),
  branch_ref: uuid('branch_ref').references((): AnyPgColumn => branch.branch_id),
  key: text('key').notNull(),
  value: jsonb('value').notNull(),
  unit: text('unit').notNull(),
  provenance: smallint('provenance').notNull(),
  effective_from: timestamp('effective_from', { withTimezone: true, mode: 'string' }).notNull(),
  effective_to: timestamp('effective_to', { withTimezone: true, mode: 'string' }),
  supersedes_setting_ref: uuid('supersedes_setting_ref').references((): AnyPgColumn => setting.setting_id),
  note: text('note'),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
});

export const role = pgTable('role', {
  role_id: uuid('role_id').notNull().primaryKey(),
  role_key: text('role_key').notNull(),
  name: text('name').notNull(),
  role_type: smallint('role_type'),
  permission_keys: text('permission_keys').array().notNull(),
  face_required: boolean('face_required').notNull().default(false),
  geo_exit_alert: boolean('geo_exit_alert').notNull().default(false),
  ot_model: smallint('ot_model'),
  default_methods: smallint('default_methods').array(),
  version: integer('version').notNull(),
  supersedes_ref: uuid('supersedes_ref').references((): AnyPgColumn => role.role_id),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
});

export const staff = pgTable('staff', {
  staff_id: uuid('staff_id').notNull().primaryKey(),
  employee_code: text('employee_code').notNull(),
  legal_name: text('legal_name').notNull(),
  display_name: text('display_name').notNull(),
  phone: text('phone').notNull(),
  email: text('email'),
  date_of_birth: date('date_of_birth', { mode: 'string' }),
  gender: text('gender'),
  photo_media_ref: uuid('photo_media_ref'),
  emergency_contact: jsonb('emergency_contact'),
  home_region_ref: uuid('home_region_ref').references((): AnyPgColumn => region.region_id),
  preferred_language: text('preferred_language'),
  reporting_supervisor_ref: uuid('reporting_supervisor_ref').references((): AnyPgColumn => staff.staff_id),
  join_date: date('join_date', { mode: 'string' }),
  exit_date: date('exit_date', { mode: 'string' }),
  exit_reason: text('exit_reason'),
  payroll_ref: text('payroll_ref'),
  bank_account_ref: uuid('bank_account_ref'),
  home_branch_ref: uuid('home_branch_ref').references((): AnyPgColumn => branch.branch_id),
  rehire_of: uuid('rehire_of').references((): AnyPgColumn => staff.staff_id),
  is_supervisor: boolean('is_supervisor').notNull(),
  onboarding_progress: smallint('onboarding_progress').notNull(),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
});

export const admin = pgTable('admin', {
  admin_id: uuid('admin_id').notNull().primaryKey(),
  staff_ref: uuid('staff_ref').notNull().references((): AnyPgColumn => staff.staff_id), // NOT NULL since 0008
  login_email: text('login_email').notNull(),
  display_name: text('display_name').notNull(),
  role_ref: uuid('role_ref').notNull().references((): AnyPgColumn => role.role_id),
  credential_ref: uuid('credential_ref'),
  last_login_at: timestamp('last_login_at', { withTimezone: true, mode: 'string' }),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
  // 0008 (K03): the whole scope of the row. scope_all, or lists; C03 expands regions to branches. Ids without a foreign key.
  scope_all: boolean('scope_all').notNull(),
  scope_region_refs: uuid('scope_region_refs').array().notNull(),
  scope_branch_refs: uuid('scope_branch_refs').array().notNull(),
  scope_post_refs: uuid('scope_post_refs').array().notNull(),
});

export const consent_record = pgTable('consent_record', {
  consent_id: uuid('consent_id').notNull().primaryKey(),
  staff_ref: uuid('staff_ref').notNull().references((): AnyPgColumn => staff.staff_id),
  purpose: smallint('purpose').notNull(),
  notice_ref: uuid('notice_ref').notNull(),
  language: text('language').notNull(),
  decision: smallint('decision'),
  decided_at: timestamp('decided_at', { withTimezone: true, mode: 'string' }),
  assisted: boolean('assisted').notNull().default(false),
  assisted_by: uuid('assisted_by'),
  evidence_media_ref: uuid('evidence_media_ref'),
  legal_basis_note: text('legal_basis_note'),
  expires_at: timestamp('expires_at', { withTimezone: true, mode: 'string' }),
  supersedes_ref: uuid('supersedes_ref').references((): AnyPgColumn => consent_record.consent_id),
  request_id: uuid('request_id').notNull(),
  seq: bigint('seq', { mode: 'number' }).notNull().generatedAlwaysAsIdentity(),
  state: integer('state').notNull(),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  created_by: uuid('created_by').notNull(),
});

export const document = pgTable('document', {
  document_id: uuid('document_id').notNull().primaryKey(),
  owner_kind: smallint('owner_kind').notNull(),
  owner_ref: uuid('owner_ref').notNull(),
  kind: smallint('kind').notNull(),
  media_ref: uuid('media_ref').notNull(),
  masked_identifier: text('masked_identifier'),
  captured_at: timestamp('captured_at', { withTimezone: true, mode: 'string' }).notNull(),
  captured_by: uuid('captured_by').notNull(),
  captured_via: smallint('captured_via').notNull(),
  expiry_date: date('expiry_date', { mode: 'string' }),
  supersedes_document_ref: uuid('supersedes_document_ref').references((): AnyPgColumn => document.document_id),
  state: integer('state').notNull(),
});

export const assignment = pgTable('assignment', {
  assignment_id: uuid('assignment_id').notNull().primaryKey(),
  staff_ref: uuid('staff_ref').notNull().references((): AnyPgColumn => staff.staff_id),
  post_ref: uuid('post_ref').notNull().references((): AnyPgColumn => post.post_id),
  schedule_ref: uuid('schedule_ref').notNull().references((): AnyPgColumn => schedule.schedule_id),
  role_ref: uuid('role_ref').notNull().references((): AnyPgColumn => role.role_id),
  valid_from: date('valid_from', { mode: 'string' }).notNull(),
  valid_to: date('valid_to', { mode: 'string' }),
  assigned_by: uuid('assigned_by').notNull(),
  source: smallint('source').notNull(),
  replaces_assignment_ref: uuid('replaces_assignment_ref').references((): AnyPgColumn => assignment.assignment_id),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
});

export const demand = pgTable('demand', {
  demand_id: uuid('demand_id').notNull().primaryKey(),
  post_ref: uuid('post_ref').notNull().references((): AnyPgColumn => post.post_id),
  schedule_ref: uuid('schedule_ref').notNull().references((): AnyPgColumn => schedule.schedule_id),
  role_ref: uuid('role_ref').notNull().references((): AnyPgColumn => role.role_id),
  required: integer('required').notNull(),
  sanctioned: integer('sanctioned'),
  valid_from: timestamp('valid_from', { withTimezone: true, mode: 'string' }).notNull(),
  valid_to: timestamp('valid_to', { withTimezone: true, mode: 'string' }),
  supersedes_demand_ref: uuid('supersedes_demand_ref').references((): AnyPgColumn => demand.demand_id),
  set_by: uuid('set_by').notNull(),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
  weekday_required: integer('weekday_required').array(), // 0009 section 2: Monday..Sunday, null element = not running that day
});

export const attendance_event = pgTable('attendance_event', {
  event_id: uuid('event_id').notNull().primaryKey(),
  schema_version: smallint('schema_version').notNull(),
  origin: smallint('origin').notNull(),
  staff_ref: uuid('staff_ref').notNull().references((): AnyPgColumn => staff.staff_id),
  created_by: uuid('created_by').notNull(),
  device_ref: uuid('device_ref'),
  device_seq: bigint('device_seq', { mode: 'number' }),
  direction: smallint('direction').notNull(),
  occurred_at: timestamp('occurred_at', { withTimezone: true, mode: 'string' }).notNull(),
  assignment_ref: uuid('assignment_ref').references((): AnyPgColumn => assignment.assignment_id),
  schedule_ref: uuid('schedule_ref').references((): AnyPgColumn => schedule.schedule_id),
  branch_ref: uuid('branch_ref').notNull().references((): AnyPgColumn => branch.branch_id),
  post_ref: uuid('post_ref').notNull().references((): AnyPgColumn => post.post_id),
  off_plan_reason: text('off_plan_reason'),
  lat_e6: integer('lat_e6'),
  lng_e6: integer('lng_e6'),
  accuracy_m: integer('accuracy_m'),
  geo_fixed_at: timestamp('geo_fixed_at', { withTimezone: true, mode: 'string' }),
  method: smallint('method'),
  fallback_reason: smallint('fallback_reason').notNull().default(0),
  pin_result: smallint('pin_result'),
  selfie_media_ref: uuid('selfie_media_ref'),
  mock_location: boolean('mock_location').notNull().default(false),
  integrity: smallint('integrity').notNull().default(3),
  offline: boolean('offline').notNull(),
  sync_attempts: integer('sync_attempts').notNull().default(0),
  received_at: timestamp('received_at', { withTimezone: true, mode: 'string' }).notNull(),
  clock_offset_ms: bigint('clock_offset_ms', { mode: 'number' }),
  clock_skew: boolean('clock_skew').notNull().default(false),
  effective_at: timestamp('effective_at', { withTimezone: true, mode: 'string' }).notNull(),
  role_ref: uuid('role_ref').notNull().references((): AnyPgColumn => role.role_id),
  role_type: smallint('role_type').notNull(),
  payload_hash: bytea('payload_hash').notNull(),
  geo_radius_m: integer('geo_radius_m'),
  geo_distance_m: integer('geo_distance_m'),
  geo_inside: boolean('geo_inside'),
  geo_trust: smallint('geo_trust'),
  face_score: integer('face_score'),
  face_liveness: smallint('face_liveness'),
  template_ref: uuid('template_ref'),
  check_result: smallint('check_result'),
  check_reasons: smallint('check_reasons').array().notNull().default([]),
  settings_bound: jsonb('settings_bound'),
  supersedes_event_ref: uuid('supersedes_event_ref').references((): AnyPgColumn => attendance_event.event_id),
  correction_ref: uuid('correction_ref'),
  state: integer('state').notNull(),
});

export const work_interval = pgTable('work_interval', {
  interval_id: uuid('interval_id').notNull().primaryKey(),
  staff_ref: uuid('staff_ref').notNull().references((): AnyPgColumn => staff.staff_id),
  in_event_ref: uuid('in_event_ref').notNull().references((): AnyPgColumn => attendance_event.event_id),
  out_event_ref: uuid('out_event_ref').references((): AnyPgColumn => attendance_event.event_id),
  start_at: timestamp('start_at', { withTimezone: true, mode: 'string' }).notNull(),
  end_at: timestamp('end_at', { withTimezone: true, mode: 'string' }),
  worked_minutes: integer('worked_minutes'),
  branch_ref: uuid('branch_ref').notNull().references((): AnyPgColumn => branch.branch_id),
  post_ref: uuid('post_ref').notNull().references((): AnyPgColumn => post.post_id),
  schedule_ref: uuid('schedule_ref').references((): AnyPgColumn => schedule.schedule_id),
  work_date: date('work_date', { mode: 'string' }).notNull(),
  late_minutes: integer('late_minutes'),
  early_leave_minutes: integer('early_leave_minutes'),
  roster_delta_minutes: integer('roster_delta_minutes'),
  derivation_version: smallint('derivation_version').notNull(),
  settings_bound: jsonb('settings_bound').notNull(),
  supersedes_interval_ref: uuid('supersedes_interval_ref').references((): AnyPgColumn => work_interval.interval_id),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
});

export const audit_entry = pgTable('audit_entry', {
  audit_id: bigint('audit_id', { mode: 'number' }).notNull().generatedAlwaysAsIdentity().primaryKey(),
  entity_type: smallint('entity_type').notNull(),
  entity_id: uuid('entity_id').notNull(),
  seq: integer('seq').notNull(),
  at: timestamp('at', { withTimezone: true, mode: 'string' }).notNull(),
  actor_id: uuid('actor_id').notNull(),
  actor_role: text('actor_role').notNull(),
  via: text('via').notNull(),
  reason_code: smallint('reason_code').notNull(),
  reason_text: text('reason_text'),
  from_state: integer('from_state'),
  to_state: integer('to_state'),
  changed_fields: jsonb('changed_fields'),
  source_event_id: uuid('source_event_id'),
  request_id: uuid('request_id'),
  prev_hash: bytea('prev_hash'),
});

export const event_log = pgTable('event_log', {
  event_seq: bigint('event_seq', { mode: 'number' }).notNull().generatedAlwaysAsIdentity().primaryKey(),
  at: timestamp('at', { withTimezone: true, mode: 'string' }).notNull(),
  kind: text('kind').notNull(),
  entity_type: smallint('entity_type').notNull(),
  entity_id: uuid('entity_id').notNull(),
  staff_ref: uuid('staff_ref'),
  branch_ref: uuid('branch_ref'),
  post_ref: uuid('post_ref'),
  actor_id: uuid('actor_id').notNull(),
  request_id: uuid('request_id'),
  payload: jsonb('payload').notNull(),
});

export const outbox = pgTable('outbox', {
  outbox_id: uuid('outbox_id').notNull().primaryKey(),
  topic: text('topic').notNull(),
  dedupe_key: text('dedupe_key').notNull(),
  payload: jsonb('payload').notNull(),
  available_at: timestamp('available_at', { withTimezone: true, mode: 'string' }).notNull(),
  attempts: integer('attempts').notNull(),
  last_error: text('last_error'),
  dispatched_at: timestamp('dispatched_at', { withTimezone: true, mode: 'string' }),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
});

export const day_mark = pgTable('day_mark', {
  day_mark_id: uuid('day_mark_id').notNull().primaryKey(),
  staff_ref: uuid('staff_ref').notNull().references((): AnyPgColumn => staff.staff_id),
  work_date: date('work_date', { mode: 'string' }).notNull(),
  mark: smallint('mark').notNull(),
  branch_ref: uuid('branch_ref').references((): AnyPgColumn => branch.branch_id),
  post_ref: uuid('post_ref').references((): AnyPgColumn => post.post_id),
  schedule_ref: uuid('schedule_ref').references((): AnyPgColumn => schedule.schedule_id),
  leave_request_ref: uuid('leave_request_ref').references((): AnyPgColumn => leave_request.leave_request_id),
  worked_minutes: integer('worked_minutes'),
  needs_correction: boolean('needs_correction').notNull(),
  excused: boolean('excused').notNull(),
  derivation_version: smallint('derivation_version').notNull(),
  settings_bound: jsonb('settings_bound').notNull(),
  supersedes_day_mark_ref: uuid('supersedes_day_mark_ref').references((): AnyPgColumn => day_mark.day_mark_id),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
});

export const overtime_record = pgTable('overtime_record', {
  ot_id: uuid('ot_id').notNull().primaryKey(),
  staff_ref: uuid('staff_ref').notNull().references((): AnyPgColumn => staff.staff_id),
  work_date: date('work_date', { mode: 'string' }).notNull(),
  ot_model: smallint('ot_model').notNull(),
  flag_kind: smallint('flag_kind').notNull(),
  version: integer('version').notNull(),
  interval_refs: uuid('interval_refs').array().notNull(),
  worked_minutes: integer('worked_minutes').notNull(),
  approved_minutes: integer('approved_minutes'),
  payable_minutes: integer('payable_minutes'),
  settings_bound: jsonb('settings_bound').notNull(),
  approved_by: uuid('approved_by'),
  approved_at: timestamp('approved_at', { withTimezone: true, mode: 'string' }),
  decision_reason: text('decision_reason'),
  supersedes_ot_ref: uuid('supersedes_ot_ref').references((): AnyPgColumn => overtime_record.ot_id),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
});

export const exception_item = pgTable('exception_item', {
  exception_id: uuid('exception_id').notNull().primaryKey(),
  kind: smallint('kind').notNull(),
  severity: smallint('severity').notNull(),
  staff_ref: uuid('staff_ref').references((): AnyPgColumn => staff.staff_id),
  branch_ref: uuid('branch_ref').references((): AnyPgColumn => branch.branch_id),
  post_ref: uuid('post_ref').references((): AnyPgColumn => post.post_id),
  schedule_ref: uuid('schedule_ref').references((): AnyPgColumn => schedule.schedule_id),
  source_ref: uuid('source_ref').notNull(),
  raised_at: timestamp('raised_at', { withTimezone: true, mode: 'string' }).notNull(),
  due_by: timestamp('due_by', { withTimezone: true, mode: 'string' }),
  assigned_to: uuid('assigned_to'),
  resolution: smallint('resolution'),
  resolved_by: uuid('resolved_by'),
  resolved_at: timestamp('resolved_at', { withTimezone: true, mode: 'string' }),
  resolution_note: text('resolution_note'),
  idempotency_key: text('idempotency_key').notNull(),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
  kept_event_ref: uuid('kept_event_ref').references((): AnyPgColumn => attendance_event.event_id), // 0008 section 8 (C07 R3)
  superseded_event_ref: uuid('superseded_event_ref').references((): AnyPgColumn => attendance_event.event_id), // 0008 section 8
  work_date: date('work_date'), // 0008 section 11 (C07 R10): kind 2 only, write-once
});

export const leave_policy = pgTable('leave_policy', {
  policy_id: uuid('policy_id').notNull().primaryKey(),
  org_ref: uuid('org_ref').notNull().references((): AnyPgColumn => org.org_id),
  leave_type: smallint('leave_type').notNull(),
  name: text('name').notNull(),
  paid: boolean('paid'),
  entitlement_x100: integer('entitlement_x100'),
  accrual_kind: smallint('accrual_kind'),
  accrual_per_month_x100: integer('accrual_per_month_x100'),
  carry_forward_max_x100: integer('carry_forward_max_x100'),
  half_day_allowed: boolean('half_day_allowed'),
  attachment_after_days: integer('attachment_after_days'),
  max_consecutive_days: integer('max_consecutive_days'),
  notice_days: integer('notice_days'),
  coverage_check: boolean('coverage_check'),
  applies_to_role_keys: text('applies_to_role_keys').array(),
  provenance: smallint('provenance').notNull(),
  valid_from: date('valid_from', { mode: 'string' }).notNull(),
  valid_to: date('valid_to', { mode: 'string' }),
  supersedes_policy_ref: uuid('supersedes_policy_ref').references((): AnyPgColumn => leave_policy.policy_id),
  approved_by: uuid('approved_by'),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
});

export const leave_request = pgTable('leave_request', {
  leave_request_id: uuid('leave_request_id').notNull().primaryKey(),
  staff_ref: uuid('staff_ref').notNull().references((): AnyPgColumn => staff.staff_id),
  leave_type: smallint('leave_type').notNull(),
  policy_ref: uuid('policy_ref').notNull().references((): AnyPgColumn => leave_policy.policy_id),
  from_date: date('from_date', { mode: 'string' }).notNull(),
  to_date: date('to_date', { mode: 'string' }).notNull(),
  half_day: boolean('half_day').notNull(),
  half_day_part: smallint('half_day_part'),
  reason_text: text('reason_text'),
  attachment_document_refs: uuid('attachment_document_refs').array(),
  coverage_check: jsonb('coverage_check'),
  submitted_at: timestamp('submitted_at', { withTimezone: true, mode: 'string' }),
  decided_by: uuid('decided_by'),
  decided_at: timestamp('decided_at', { withTimezone: true, mode: 'string' }),
  decision_note: text('decision_note'),
  supersedes_request_ref: uuid('supersedes_request_ref').references((): AnyPgColumn => leave_request.leave_request_id),
  request_key: uuid('request_key').notNull(),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
});

export const leave_balance = pgTable('leave_balance', {
  balance_id: uuid('balance_id').notNull().primaryKey(),
  staff_ref: uuid('staff_ref').notNull().references((): AnyPgColumn => staff.staff_id),
  leave_type: smallint('leave_type').notNull(),
  period_year: smallint('period_year').notNull(),
  policy_ref: uuid('policy_ref').notNull().references((): AnyPgColumn => leave_policy.policy_id),
  opening_x100: integer('opening_x100').notNull(),
  carried_in_x100: integer('carried_in_x100').notNull(),
  accrued_x100: integer('accrued_x100').notNull(),
  used_x100: integer('used_x100').notNull(),
  reserved_x100: integer('reserved_x100').notNull(),
  adjusted_x100: integer('adjusted_x100').notNull(),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
});

export const holiday = pgTable('holiday', {
  holiday_id: uuid('holiday_id').notNull().primaryKey(),
  org_ref: uuid('org_ref').notNull().references((): AnyPgColumn => org.org_id),
  holiday_date: date('holiday_date', { mode: 'string' }).notNull(),
  name: text('name').notNull(),
  holiday_type: text('holiday_type').notNull(),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
});

export const movement_order = pgTable('movement_order', {
  mo_id: uuid('mo_id').notNull().primaryKey(),
  mo_no: text('mo_no').notNull(),
  date_issued: date('date_issued', { mode: 'string' }).notNull(),
  staff_ref: uuid('staff_ref').notNull().references((): AnyPgColumn => staff.staff_id),
  branch_ref: uuid('branch_ref').notNull().references((): AnyPgColumn => branch.branch_id),
  post_ref: uuid('post_ref').references((): AnyPgColumn => post.post_id),
  role_ref: uuid('role_ref').notNull().references((): AnyPgColumn => role.role_id),
  first_deployed_on: date('first_deployed_on', { mode: 'string' }),
  issued_by: uuid('issued_by').notNull(),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
});

export const task_type = pgTable('task_type', {
  task_type_id: uuid('task_type_id').notNull().primaryKey(),
  org_ref: uuid('org_ref').notNull().references((): AnyPgColumn => org.org_id),
  name: text('name').notNull(),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
});

export const location = pgTable('location', {
  location_id: uuid('location_id').notNull().primaryKey(),
  branch_ref: uuid('branch_ref').references((): AnyPgColumn => branch.branch_id),
  post_ref: uuid('post_ref').references((): AnyPgColumn => post.post_id),
  name: text('name').notNull(),
  address: text('address'),
  lat_e6: integer('lat_e6'),
  lng_e6: integer('lng_e6'),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
});

export const visit = pgTable('visit', {
  visit_id: uuid('visit_id').notNull().primaryKey(),
  staff_ref: uuid('staff_ref').notNull().references((): AnyPgColumn => staff.staff_id),
  post_ref: uuid('post_ref').references((): AnyPgColumn => post.post_id),
  location_ref: uuid('location_ref').references((): AnyPgColumn => location.location_id),
  planned_at: timestamp('planned_at', { withTimezone: true, mode: 'string' }),
  arrived_at: timestamp('arrived_at', { withTimezone: true, mode: 'string' }),
  left_at: timestamp('left_at', { withTimezone: true, mode: 'string' }),
  arrive_lat_e6: integer('arrive_lat_e6'),
  arrive_lng_e6: integer('arrive_lng_e6'),
  arrive_accuracy_m: integer('arrive_accuracy_m'),
  leave_lat_e6: integer('leave_lat_e6'),
  leave_lng_e6: integer('leave_lng_e6'),
  purpose: text('purpose'),
  photo_media_refs: uuid('photo_media_refs').array(),
  notes: text('notes'),
  outcome: text('outcome'),
  supersedes_visit_ref: uuid('supersedes_visit_ref').references((): AnyPgColumn => visit.visit_id),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
});

export const task = pgTable('task', {
  task_id: uuid('task_id').notNull().primaryKey(),
  title: text('title').notNull(),
  description: text('description'),
  task_type_ref: uuid('task_type_ref').references((): AnyPgColumn => task_type.task_type_id),
  assigned_staff_ref: uuid('assigned_staff_ref').references((): AnyPgColumn => staff.staff_id),
  branch_ref: uuid('branch_ref').references((): AnyPgColumn => branch.branch_id),
  post_ref: uuid('post_ref').references((): AnyPgColumn => post.post_id),
  location_ref: uuid('location_ref').references((): AnyPgColumn => location.location_id),
  visit_ref: uuid('visit_ref').references((): AnyPgColumn => visit.visit_id),
  due_at: timestamp('due_at', { withTimezone: true, mode: 'string' }),
  priority: smallint('priority').notNull(),
  media_refs: uuid('media_refs').array(),
  completed_at: timestamp('completed_at', { withTimezone: true, mode: 'string' }),
  supersedes_task_ref: uuid('supersedes_task_ref').references((): AnyPgColumn => task.task_id),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
});

export const incident = pgTable('incident', {
  incident_id: uuid('incident_id').notNull().primaryKey(),
  incident_type: smallint('incident_type').notNull(),
  severity: smallint('severity').notNull(),
  reporter_ref: uuid('reporter_ref').notNull().references((): AnyPgColumn => staff.staff_id),
  branch_ref: uuid('branch_ref').references((): AnyPgColumn => branch.branch_id),
  post_ref: uuid('post_ref').references((): AnyPgColumn => post.post_id),
  occurred_at: timestamp('occurred_at', { withTimezone: true, mode: 'string' }).notNull(),
  lat_e6: integer('lat_e6'),
  lng_e6: integer('lng_e6'),
  description: text('description').notNull(),
  media_refs: uuid('media_refs').array(),
  assigned_to: uuid('assigned_to'),
  resolution_note: text('resolution_note'),
  resolved_at: timestamp('resolved_at', { withTimezone: true, mode: 'string' }),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
});

export const notification = pgTable('notification', {
  notification_id: uuid('notification_id').notNull().primaryKey(),
  recipient_staff_ref: uuid('recipient_staff_ref').notNull().references((): AnyPgColumn => staff.staff_id),
  kind: text('kind').notNull(),
  related_entity_type: smallint('related_entity_type'),
  related_entity_id: uuid('related_entity_id'),
  channel: smallint('channel').notNull(),
  body: text('body').notNull(),
  delivered_at: timestamp('delivered_at', { withTimezone: true, mode: 'string' }),
  read_at: timestamp('read_at', { withTimezone: true, mode: 'string' }),
  expires_at: timestamp('expires_at', { withTimezone: true, mode: 'string' }),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
});

export const report_run = pgTable('report_run', {
  run_id: uuid('run_id').notNull().primaryKey(),
  report_kind: smallint('report_kind').notNull(),
  scope_kind: smallint('scope_kind').notNull(),
  scope_ref: uuid('scope_ref'),
  period_from: date('period_from', { mode: 'string' }).notNull(),
  period_to: date('period_to', { mode: 'string' }).notNull(),
  filters: jsonb('filters'),
  template_ref: uuid('template_ref'),
  template_version: integer('template_version'),
  inputs_fingerprint: bytea('inputs_fingerprint'),
  requested_by: uuid('requested_by').notNull(),
  requested_at: timestamp('requested_at', { withTimezone: true, mode: 'string' }).notNull(),
  generated_at: timestamp('generated_at', { withTimezone: true, mode: 'string' }),
  output_media_ref: uuid('output_media_ref'),
  output_storage_ref: text('output_storage_ref'), // 0008 section 12 (C17 R2)
  file_hash: bytea('file_hash'),
  row_count: integer('row_count'),
  destination_note: text('destination_note'),
  marked_sent_by: uuid('marked_sent_by'),
  marked_sent_at: timestamp('marked_sent_at', { withTimezone: true, mode: 'string' }),
  trigger_kind: smallint('trigger_kind').notNull(),
  failure_reason: text('failure_reason'),
  supersedes_run_ref: uuid('supersedes_run_ref').references((): AnyPgColumn => report_run.run_id),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
});

const tz = (name: string) => timestamp(name, { withTimezone: true, mode: 'string' });

// ---- 0007_s1_support (BACKEND-CONTRACT rule 9 item 1) ----
export const role_assignment = pgTable('role_assignment', {
  role_assignment_id: uuid('role_assignment_id').notNull().primaryKey(),
  staff_ref: uuid('staff_ref').notNull().references((): AnyPgColumn => staff.staff_id),
  role_ref: uuid('role_ref').notNull().references((): AnyPgColumn => role.role_id),
  valid_from: tz('valid_from').notNull(),
  valid_to: tz('valid_to'),
  granted_by: uuid('granted_by').notNull(),
  reason: text('reason').notNull(),
  supersedes_ref: uuid('supersedes_ref').references((): AnyPgColumn => role_assignment.role_assignment_id),
  request_id: uuid('request_id').notNull(),
  created_at: tz('created_at').notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
});

export const consent_notice = pgTable('consent_notice', {
  notice_id: uuid('notice_id').notNull().primaryKey(),
  purpose: smallint('purpose').notNull(),
  language: text('language').notNull(),
  version: integer('version').notNull(),
  body_text: text('body_text').notNull(),
  data_items: jsonb('data_items').notNull(),
  retention_statement: text('retention_statement').notNull(),
  withdrawal_method: text('withdrawal_method').notNull(),
  grievance_contact: text('grievance_contact').notNull(),
  effective_from: tz('effective_from'),
  effective_to: tz('effective_to'),
  approved_by: uuid('approved_by'),
  counsel_reviewed: boolean('counsel_reviewed').notNull(),
  needs_native_review: boolean('needs_native_review').notNull(), // 0010: a machine-drafted translation nobody who reads the language has checked
  supersedes_ref: uuid('supersedes_ref').references((): AnyPgColumn => consent_notice.notice_id),
  created_at: tz('created_at').notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
});

export const credential = pgTable('credential', {
  credential_id: uuid('credential_id').notNull().primaryKey(),
  staff_ref: uuid('staff_ref').notNull().references((): AnyPgColumn => staff.staff_id),
  kind: smallint('kind').notNull(),
  secret_hash: text('secret_hash').notNull(),
  set_at: tz('set_at').notNull(),
  last_used_at: tz('last_used_at'),
  failed_attempts: integer('failed_attempts').notNull(),
  lock_until: tz('lock_until'),
  reset_by: uuid('reset_by'),
  reset_reason: text('reset_reason'),
  supersedes_ref: uuid('supersedes_ref').references((): AnyPgColumn => credential.credential_id),
  created_at: tz('created_at').notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
  expires_at: tz('expires_at'), // 0008 (K04): required on an issued (4001) web sign-in row, the one-time link
});

export const device = pgTable('device', {
  device_id: uuid('device_id').notNull().primaryKey(),
  staff_ref: uuid('staff_ref').notNull().references((): AnyPgColumn => staff.staff_id),
  platform: smallint('platform').notNull(),
  model: text('model'),
  app_version: text('app_version').notNull(),
  integrity_result: smallint('integrity_result'),
  integrity_checked_at: tz('integrity_checked_at'),
  mock_location_seen_at: tz('mock_location_seen_at'),
  push_token: text('push_token'),
  last_seen_at: tz('last_seen_at'),
  language: text('language'),
  created_at: tz('created_at').notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
  key_hash: text('key_hash'), // 0008 section 10 (C03 pass 5): sha256$ of the device key
});

// 0008 section 10 (C03 pass 5): one row per signed-in browser or bound phone; only the token hash is stored.
export const session = pgTable('session', {
  session_id: uuid('session_id').notNull().primaryKey(),
  staff_ref: uuid('staff_ref').notNull().references((): AnyPgColumn => staff.staff_id),
  device_ref: uuid('device_ref').references((): AnyPgColumn => device.device_id),
  credential_ref: uuid('credential_ref').notNull().references((): AnyPgColumn => credential.credential_id),
  token_hash: text('token_hash').notNull(),
  idle_s: integer('idle_s'),
  last_seen_at: tz('last_seen_at').notNull(),
  expires_at: tz('expires_at').notNull(),
  created_at: tz('created_at').notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
});

export const onboarding_case = pgTable('onboarding_case', {
  case_id: uuid('case_id').notNull().primaryKey(),
  staff_ref: uuid('staff_ref').notNull().references((): AnyPgColumn => staff.staff_id),
  enrolled_by: uuid('enrolled_by').notNull(),
  enrolled_via: smallint('enrolled_via').notNull(),
  approved_role_ref: uuid('approved_role_ref').references((): AnyPgColumn => role.role_id),
  gate_result: jsonb('gate_result'),
  submitted_at: tz('submitted_at'),
  reviewed_by: uuid('reviewed_by'),
  reviewed_at: tz('reviewed_at'),
  review_note: text('review_note'),
  created_at: tz('created_at').notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
});

export const kyc_check = pgTable('kyc_check', {
  kyc_check_id: uuid('kyc_check_id').notNull().primaryKey(),
  staff_ref: uuid('staff_ref').notNull().references((): AnyPgColumn => staff.staff_id),
  case_ref: uuid('case_ref').notNull().references((): AnyPgColumn => onboarding_case.case_id),
  source: smallint('source').notNull(),
  consent_ref: uuid('consent_ref').notNull().references((): AnyPgColumn => consent_record.consent_id),
  evidence_ref: uuid('evidence_ref').notNull().references((): AnyPgColumn => document.document_id),
  requested_at: tz('requested_at').notNull(),
  created_by: uuid('created_by').notNull(),
  checked_at: tz('checked_at'),
  provider_ref: text('provider_ref'),
  result: smallint('result'),
  score: integer('score'),
  masked: text('masked'),
  attempts: integer('attempts').notNull(),
  override_by: uuid('override_by'),
  override_reason: text('override_reason'),
  supersedes_kyc_check_ref: uuid('supersedes_kyc_check_ref').references((): AnyPgColumn => kyc_check.kyc_check_id),
  state: integer('state').notNull(),
});

export const face_template = pgTable('face_template', {
  face_template_id: uuid('face_template_id').notNull().primaryKey(),
  staff_ref: uuid('staff_ref').notNull().references((): AnyPgColumn => staff.staff_id),
  consent_ref: uuid('consent_ref').notNull().references((): AnyPgColumn => consent_record.consent_id),
  selfie_media_ref: uuid('selfie_media_ref').notNull(),
  provider_template_ref: text('provider_template_ref').notNull(),
  quality_bp: integer('quality_bp').notNull(),
  enrolled_at: tz('enrolled_at').notNull(),
  enrolled_by: uuid('enrolled_by').notNull(),
  enrolled_via: smallint('enrolled_via').notNull(),
  supersedes_face_template_ref: uuid('supersedes_face_template_ref').references((): AnyPgColumn => face_template.face_template_id),
  state: integer('state').notNull(),
});

export const correction = pgTable('correction', {
  correction_id: uuid('correction_id').notNull().primaryKey(),
  staff_ref: uuid('staff_ref').notNull().references((): AnyPgColumn => staff.staff_id),
  target_event_ref: uuid('target_event_ref').references((): AnyPgColumn => attendance_event.event_id),
  kind: smallint('kind').notNull(),
  proposed_value: jsonb('proposed_value'),
  branch_ref: uuid('branch_ref').notNull().references((): AnyPgColumn => branch.branch_id),
  post_ref: uuid('post_ref').notNull().references((): AnyPgColumn => post.post_id),
  schedule_ref: uuid('schedule_ref').references((): AnyPgColumn => schedule.schedule_id),
  work_date: date('work_date', { mode: 'string' }).notNull(),
  reason_code: smallint('reason_code').notNull(),
  reason_text: text('reason_text').notNull(),
  requested_by: uuid('requested_by').notNull(),
  requested_at: tz('requested_at').notNull(),
  decided_by: uuid('decided_by'),
  decided_at: tz('decided_at'),
  decision_note: text('decision_note'),
  resulting_event_ref: uuid('resulting_event_ref').references((): AnyPgColumn => attendance_event.event_id),
  inside_closed_day: boolean('inside_closed_day').notNull(),
  state: integer('state').notNull(),
  request_reason: smallint('request_reason'), // 0008 section 9 (C07 R6): CORRECTION_REASON
});

export const day_close = pgTable('day_close', {
  day_close_id: uuid('day_close_id').notNull().primaryKey(),
  branch_ref: uuid('branch_ref').notNull().references((): AnyPgColumn => branch.branch_id),
  work_date: date('work_date', { mode: 'string' }).notNull(),
  version: integer('version').notNull(),
  closed_at: tz('closed_at'),
  closed_by: uuid('closed_by'),
  counts_at_close: jsonb('counts_at_close'),
  open_exception_count: integer('open_exception_count'),
  carried: jsonb('carried'),
  derivation_version: smallint('derivation_version').notNull(),
  reopen_note: text('reopen_note'),
  supersedes_day_close_ref: uuid('supersedes_day_close_ref').references((): AnyPgColumn => day_close.day_close_id),
  created_at: tz('created_at').notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
});

/** Insert-only (C09). Primary key (idem_key, actor_ref). No state. */
export const api_idempotency = pgTable('api_idempotency', {
  idem_key: uuid('idem_key').notNull(),
  actor_ref: uuid('actor_ref').notNull(),
  route_id: text('route_id').notNull(),
  request_hash: bytea('request_hash').notNull(),
  response_status: smallint('response_status').notNull(),
  response_body: jsonb('response_body').notNull(),
  created_at: tz('created_at').notNull(),
}, (t) => ({ pk: primaryKey({ columns: [t.idem_key, t.actor_ref] }) }));

/** Written only by C02 (rule 11 item 3). Changes state only. 5001 queued never reaches the server. */
export const media_item = pgTable('media_item', {
  media_id: uuid('media_id').notNull().primaryKey(),
  staff_ref: uuid('staff_ref').notNull().references((): AnyPgColumn => staff.staff_id),
  content_sha256: bytea('content_sha256').notNull(),
  size_bytes: bigint('size_bytes', { mode: 'number' }).notNull(),
  storage_ref: text('storage_ref').notNull(),
  created_at: tz('created_at').notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
});

/** Insert-only (C02). Seeded by 0007 with onboarding, dayledger, retention, reports, sync. C02 systemActor(tx, name) reads it. No state. */
export const system_actor = pgTable('system_actor', {
  actor_id: uuid('actor_id').notNull().primaryKey(),
  name: text('name').notNull(),
  created_at: tz('created_at').notNull(),
});

// ---- 0009_s1_complete ----
export const plan_change = pgTable('plan_change', {
  plan_change_id: uuid('plan_change_id').notNull().primaryKey(),
  post_ref: uuid('post_ref').notNull().references((): AnyPgColumn => post.post_id),
  schedule_ref: uuid('schedule_ref').notNull().references((): AnyPgColumn => schedule.schedule_id),
  work_date: date('work_date', { mode: 'string' }).notNull(),
  change_kind: smallint('change_kind').notNull(),
  end_time: time('end_time'),
  reason_text: text('reason_text').notNull(),
  created_at: tz('created_at').notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
});
export const data_request = pgTable('data_request', {
  request_id: uuid('request_id').notNull().primaryKey(),
  request_no: integer('request_no').notNull(),
  staff_ref: uuid('staff_ref').notNull().references((): AnyPgColumn => staff.staff_id),
  kind: smallint('kind').notNull(),
  categories: smallint('categories').array().notNull(),
  received_at: tz('received_at').notNull(),
  logged_by: uuid('logged_by').notNull(),
  outcome_note: text('outcome_note'),
  closed_at: tz('closed_at'),
  closed_by: uuid('closed_by'),
  output_media_ref: uuid('output_media_ref'),
  output_storage_ref: text('output_storage_ref'),
  created_at: tz('created_at').notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
});
export const legal_hold = pgTable('legal_hold', {
  hold_id: uuid('hold_id').notNull().primaryKey(),
  category: smallint('category').notNull(),
  staff_ref: uuid('staff_ref').references((): AnyPgColumn => staff.staff_id),
  reason_text: text('reason_text').notNull(),
  hold_until: date('hold_until', { mode: 'string' }),
  placed_by: uuid('placed_by').notNull(),
  placed_at: tz('placed_at').notNull(),
  lifted_by: uuid('lifted_by'),
  lifted_at: tz('lifted_at'),
  lift_reason: text('lift_reason'),
  created_at: tz('created_at').notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
});
export const retention_run = pgTable('retention_run', {
  run_id: uuid('run_id').notNull().primaryKey(),
  mode: smallint('mode').notNull(),
  started_at: tz('started_at').notNull(),
  finished_at: tz('finished_at'),
  run_by: uuid('run_by').notNull(),
  created_at: tz('created_at').notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
});
export const retention_action = pgTable('retention_action', {
  retention_action_id: uuid('retention_action_id').notNull().primaryKey(),
  run_ref: uuid('run_ref').references((): AnyPgColumn => retention_run.run_id),
  data_request_ref: uuid('data_request_ref').references((): AnyPgColumn => data_request.request_id),
  staff_ref: uuid('staff_ref').references((): AnyPgColumn => staff.staff_id),
  category: smallint('category').notNull(),
  period_days: integer('period_days'),
  cutoff_at: tz('cutoff_at'),
  due_count: integer('due_count').notNull(),
  held_count: integer('held_count').notNull(),
  purged_count: integer('purged_count').notNull(),
  run_at: tz('run_at'),
  run_by: uuid('run_by').notNull(),
  outcome: text('outcome'),
  created_at: tz('created_at').notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
});
export const report_schedule = pgTable('report_schedule', {
  report_schedule_id: uuid('report_schedule_id').notNull().primaryKey(),
  report_kind: smallint('report_kind').notNull(),
  scope_kind: smallint('scope_kind').notNull(),
  scope_ref: uuid('scope_ref'),
  rhythm: smallint('rhythm').notNull(),
  weekday: smallint('weekday'),
  at_time: time('at_time').notNull(),
  next_run_at: tz('next_run_at').notNull(),
  last_run_ref: uuid('last_run_ref').references((): AnyPgColumn => report_run.run_id),
  supersedes_ref: uuid('supersedes_ref').references((): AnyPgColumn => report_schedule.report_schedule_id),
  owner_staff_ref: uuid('owner_staff_ref').notNull(),
  created_at: tz('created_at').notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
});


// ---- 0010 (R10, R11) ----
export const location_point = pgTable('location_point', {
  point_id: uuid('point_id').notNull().primaryKey(),
  staff_ref: uuid('staff_ref').notNull().references((): AnyPgColumn => staff.staff_id),
  device_ref: uuid('device_ref').notNull().references((): AnyPgColumn => device.device_id),
  shift_event_ref: uuid('shift_event_ref').notNull().references((): AnyPgColumn => attendance_event.event_id),
  post_ref: uuid('post_ref').notNull().references((): AnyPgColumn => post.post_id),
  branch_ref: uuid('branch_ref').notNull().references((): AnyPgColumn => branch.branch_id),
  work_date: date('work_date', { mode: 'string' }).notNull(),
  recorded_at: tz('recorded_at').notNull(),
  effective_at: tz('effective_at').notNull(),
  received_at: tz('received_at').notNull(),
  lat_e6: integer('lat_e6').notNull(),
  lng_e6: integer('lng_e6').notNull(),
  accuracy_m: integer('accuracy_m'),
  mock_location: boolean('mock_location').notNull(),
  source: smallint('source').notNull(),
  inside_fence: boolean('inside_fence'),
});

export const kyc_identifier = pgTable('kyc_identifier', {
  identifier_id: uuid('identifier_id').notNull().primaryKey(),
  staff_ref: uuid('staff_ref').notNull().references((): AnyPgColumn => staff.staff_id),
  case_ref: uuid('case_ref').notNull().references((): AnyPgColumn => onboarding_case.case_id),
  pan_number: text('pan_number'),
  pan_name: text('pan_name'),
  bank_account_number: text('bank_account_number'),
  ifsc: text('ifsc'),
  bank_holder_name: text('bank_holder_name'),
  recorded_at: tz('recorded_at').notNull(),
  recorded_by: uuid('recorded_by').notNull(),
  name_check_result: smallint('name_check_result'),
  name_check_reason: text('name_check_reason'),
  name_check_by: uuid('name_check_by'),
  name_check_at: tz('name_check_at'),
  erased_at: tz('erased_at'),
  created_at: tz('created_at').notNull(),
  created_by: uuid('created_by').notNull(),
  state: integer('state').notNull(),
});

export const TABLES = { org, region, branch, post, schedule, setting, role, staff, admin, consent_record, document, assignment, demand, attendance_event, work_interval, audit_entry, event_log, outbox, day_mark, overtime_record, exception_item, leave_policy, leave_request, leave_balance, holiday, movement_order, task_type, location, visit, task, incident, notification, report_run, role_assignment, consent_notice, credential, device, onboarding_case, kyc_check, face_template, correction, day_close, api_idempotency, media_item, system_actor, session, plan_change, data_request, legal_hold, retention_run, retention_action, report_schedule, location_point, kyc_identifier } as const;

// ---- setting keys (rule 6). Rows live in `setting`; this list is the registry of key names. Code never hard-codes a value. ----
/** Seeded by seed_org_defaults() at org creation, provenance reference_default (Mohan confirms). The last fifteen come from 0008, note "owner default". */
export const SEEDED_SETTING_KEYS = [
  'early_window_min', 'late_window_min', 'allow_any_site', 'auto_inactivity_enabled',
  'post_geo_radius_m', 'schedule_late_threshold_min', 'ot_same_site_24h_min', 'ot_same_site_36h_min',
  'web_sign_in_max_failures', 'web_sign_in_link_ttl_min', 'web_password_min_length', // C03 K04, 0008
  'offline_after_s', 'weekly_off_days', 'correction_reasons', 'exception_escalate_after_min', 'exception_escalate_to_role', // pass 4, 0008: C02 R2, C07 R5 R7, C11 R8
  'web_session_idle_min', 'phone_session_days', 'pin_max_failures', 'phone_activation_ttl_min', // pass 5, 0008: C03 sessions
  'pin_length', 'sync_batch_max', 'sync_backoff', // pass 5, 0008: C16 (sync_batch_max and sync_backoff were open keys)
  'location_out_of_post_points', 'location_stale_after_min', 'location_capture_every_s', // 0010: R10 location trail
  'clock_skew_tolerance_ms', 'geo_tolerance_m', 'geo_accuracy_max_m', 'geo_fix_max_age_s', 'geo_max_speed_mps', 'adapter_deadline_ms', 'name_noise_tokens', // 0011: cold start (were open keys)
  'media_wait_budget_s', 'exception_due_minutes',                                                                                                            // 0011: cold start (were open keys)
] as const;
/** Vendor-only values. NEEDS_LIVE_WIRE: never seeded, never defaulted. A read of an unset key returns undefined and the caller reports setting_missing. */
export const VENDOR_ONLY_SETTING_KEYS = [
  'face_match_min', 'kyc_match_min', 'kyc_near_min', 'kyc_retry_budget', 'face_api_endpoint', 'kyc_api_endpoint',
] as const;
/** No reference value exists. Mohan or the ops head sets them on ADM-13. Unset blocks go-live, not the build (lld section 12 item 1). */
export const OPEN_SETTING_KEYS = [
  'auto_inactivity_days', 'late_grace', 'day_close_open_exceptions',   // the nine others became seeded owner defaults in 0011
  'notice_live_requires_counsel', // C03: bool, org scope. Unset refuses notice go-live
  'onboarding_required_kyc_sources', // C05: json array of KYC_SOURCE names
] as const;
