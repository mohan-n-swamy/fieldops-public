# fieldops routes (server)

Authority: the code. Loop 2 (migration 0009) added the sections "Loop 2" and "Call patterns that changed" at the end. Written by the server builder; the integrator added `GET /staff/counts`, `post_ref` on `GET /staff`, `reason_text` on `PUT /schedules/{id}`, E86 across schedules, and 409 `no_role_in_force` on E18. Route table = `src/api/handlers.ts` (C09 attendance set), `src/api/admin-routes.ts` (pass 6), `src/modules/commandcenter/routes.ts` (C12), roles in `src/api/rules.ts` `ROUTE_ROLES`. Wire types: `src/shared/wire.ts`.
Every path is under `/v1`. Bodies are JSON. Auth: `Authorization: Bearer <session_token>`. Every POST and PUT except E06, E07, E52 and the four public routes needs `Idempotency-Key: <uuid>`.
Errors: `{ "error": { "code", "message", "details" } }`. Out of scope is 404, a wrong role is 403, bad input is 422 with `details.field`.
Lists answer `Page<T>` = `{ items, next_cursor }` and take `?limit=` (1 to 200, default 50) and `?cursor=` (opaque). `next_cursor: null` ends the list. Exceptions: E30 (cursor is the last `seq`), E16 (C11's own cursor), E43 (event_seq).
Dates named `date`, `work_date`, `valid_from`/`valid_to` (assignment), `period_*` are local calendar days `YYYY-MM-DD`. All other times are UTC instants ending in `Z`. States are integers (see `shared/state-codes.ts`). Money: none in slice 1.
Roles: O owner, H ops head, S supervisor, W field worker. "dev" = needs a phone session (`device_ref`).

## Rows with no route

Every read and write named by the S1 mocks (design/v2, grepped for columns, buttons and row actions) has a route below, except the rows in **Gaps** at the end. Gaps all come from a missing table or an S3 dependency, not from missing code.

## Public (no session)

| id | method path | body -> answer | notes |
|---|---|---|---|
| E50 | POST /auth/web/set-password | `SetPasswordBody` -> `{ok, staff_ref}` | one-time `link_token` from bootstrap, E53 or E57 |
| E31 | POST /auth/web/sign-in | `WebSignInBody` -> `SessionIssued` | 401 `bad_credentials` for every account-hinting refusal; 423 `locked` |
| E01 | POST /activate | `ActivateBody` -> `ActivateResponse` (201) | **server shape wins**: `activation_code` (from E34/E33), invited `phone`, phone-minted `device.device_id`, `pin_verifier` (16 to 512 chars), `attestation_token`. Answer adds `device_settings` and `staff` |
| E51 | POST /auth/phone/unlock | `PhoneUnlockBody` -> `PhoneSessionIssued` | `device_ref`, `device_key`, `pin_verifier`. Answer adds `device_settings` and `staff`. A refusal has neither |

`device_settings` = `{ pin_length, sync_batch_max, sync_backoff[], pin_max_failures }` read from the seeded settings (owner defaults 6, 50, [5000,30000,120000,600000], 5); a field is `null` if its setting row is missing. `staff` = `{ staff_ref, display_name, role (role_key), is_supervisor, preferred_language }`.

## Any signed-in caller

| id | method path | roles | request -> response | owner / tables |
|---|---|---|---|---|
| E52 | POST /auth/sign-out | WHSO | -> `{}` | identity / session |
| E66 | GET /me | WHSO | -> `MeResponse` (`role_key`, `permission_keys`, `scope`) | identity |
| E02 | GET /consent/notices?purpose=&language= | WHSO | -> live notice in that language; if it has none, the English one with `fallback: true`, `requested_language` (404 `no_live_notice`) | identity / consent_notice |
| E03 | POST /consent | WHSO | `{staff_ref, purpose, notice_ref, decision 1\|2\|3, reason_text?, evidence_media_ref?, preferred_language?}` (the row keeps the language of the notice shown; `preferred_language` en hi or kn bn te sets `staff.preferred_language`, else 422 `unknown_language`) -> consent row (201, 200 on replay) | identity / consent_record |
| E04 | POST /enrolments | WHSO | `{employee_code, legal_name, phone, display_name?}` -> `{case_id, staff_ref}` (201) | onboarding / staff via identity, onboarding_case |
| E10 | POST /documents | WHSO | `{case_id, kind 1\|2\|3\|4, media_ref, masked_identifier?, expiry_date?}` -> `{document_id}` (201) | onboarding / document |
| E11 | POST /enrolments/{case_id}/submit | WHSO | -> `{kyc_check_ids}` (two checks, PAN and bank, waiting for a person: loop 3). Needs consent, photo, bank-proof and PAN papers, and the typed numbers (E118): else 422 `item_missing` with `details.missing` | onboarding / onboarding_case, kyc_check |
| E64 | GET /staff/{staff_ref}/face-template | WHSO (W: self only) | -> `FaceTemplateStatus` or 404 | onboarding (read) |
| E08 | GET /me/hours?from=&to= | WHSO | -> `HoursResponse` (max 93 days) | read: work_interval, attendance_event |
| E47 | GET /correction-reasons?branch_ref= | WHSO | existing | |
| E49 | GET /day-marks?staff_ref=&branch_ref=&from=&to= | WHSO | existing | |

## Phone (dev)

E05 `GET /me/today`, E06 `POST /sync`, E07 `PUT /media/{media_id}` (bytes + `X-Content-SHA256`), E12 `POST /staff/{staff_ref}/face-template` `{selfie_media_ref}` (W self, S for people they enrolled, H, O), E09 `POST /corrections` (all roles; **now takes `request_reason`**: a CORRECTION_REASON 1 to 7; `reason_text` may be empty with a pick other than 7), E39 `GET /feed` (SSE, S up).

## Web: structure and setup (O, H unless noted; reads S up with scope)

| id | method path | request -> response | owner / tables |
|---|---|---|---|
| E65 | GET /regions?state= | -> Page<RegionRow> | config / region |
| E24 | POST /regions | `RegionBody` -> `{region_id}` 201 | config / region |
| E24 | PUT /regions/{region_id} | `RegionPatch` -> `{changed}` | config / region |
| E67 | GET /branches?region_ref=&state=&q= | -> Page<BranchRow> (adds derived `total_posts`, `assigned_users`) | read: branch, post, assignment |
| E68 | GET /branches/{branch_id} | -> `BranchDetail` (posts with fences + `strength` K24) | read + coverage getBranchStrength |
| E24 | POST /branches | `BranchBody` -> `{branch_id}` 201 (`time_zone` IANA, not editable later) | config / branch |
| E24 | PUT /branches/{branch_id} | `BranchPatch` -> `{changed}` | config / branch |
| E69 | GET /posts?branch_ref=&state=&q= | -> Page<PostRow> (fence = `{lat_e6,lng_e6,radius_m}`) | read: post |
| E78 | GET /posts/{post_id} | -> `PostRow` | read: post |
| E25 | POST /posts | `PostBody` -> `{post_id}` 201. `geo_radius_m` left out: filled from setting `post_geo_radius_m` | config / post |
| E25 | PUT /posts/{post_id} | `PostPatch` (name, description, fence, state) -> `{changed}`; every edit writes an audit row with old and new | config / post |
| E70 | GET /schedules?state=&q= | -> Page<ScheduleRow> (`assigned_users`) | read: schedule |
| E26 | POST /schedules | `ScheduleBody` -> `{schedule_id}` 201 (`late_threshold_min` left out: setting `schedule_late_threshold_min`) | config / schedule |
| E26 | PUT /schedules/{schedule_id} | `ScheduleBody` -> `{schedule_id, superseded_ref}`: **an edit is a new row**; the old moves to 6203. Assignments and demand stay on the old row until re-made | config / schedule |
| E26 | PUT /schedules/{schedule_id}/state | `{state 6201\|6202\|6204, reason_text?}` -> `{changed}` | config / schedule |
| E86 | GET /posts/{post_id}/candidates?schedule_ref=&on= | -> Page<CandidateRow>: active, deploy gate met, a field role, no overlap on that schedule that day, no approved leave (ADM-05 "Add person") | read |
| E71 | GET /posts/{post_id}/plan | -> `PostPlan` (shifts = schedules with demand or live assignments; per role: required, sanctioned, assigned) | read: demand, assignment |
| E27 | PUT /posts/{post_id}/demand | `DemandBody` (+ `weekday_required`, `draft`) -> `DemandResult` (+ `state` 1901 draft or 1902; new row; old moves to 1903; a published draft moves to 1904) | roster (coverage setDemand) / demand |
| E72 | GET /assignments?branch_ref=&post_ref=&schedule_ref=&staff_ref=&role_ref=&state=&on=&from=&to=&live=false | -> Page<AssignmentListRow> (live only by default) | read: assignment |
| E28 | POST /assignments, POST /assignments/{id}/cancel | `AssignBody` (+ `propose`: state 1801). Cancel of a proposed row leaves a cancelled (1805) row whatever the dates | roster / assignment |

There is **no shift table**: a shift is (schedule, date). "Shift instance" writes are the schedule (E26) plus demand per post (E27).

## Web: people, roles, onboarding

| id | method path | roles | request -> response | owner / tables |
|---|---|---|---|---|
| E59 | GET /staff?q=&state=&role_key=&is_supervisor=&branch_ref=&post_ref= | H O | -> Page<StaffListRow> | read: staff, role_assignment |
| E59 | GET /staff/counts?q=&role_key=&is_supervisor=&branch_ref=&post_ref= | H O | -> `{counts: {state: n}}`, same scope and filters as the list, ignoring `state` (ADM-03 tab counts) | read: staff |
| E60 | GET /staff/{staff_ref} | H O | -> `StaffDetail` (role, placement, face template, devices, credential state, consents, case, live assignments; no hashes) | read |
| E35 | GET /staff/{staff_ref}/placement | S up | -> `Placement` | identity |
| E61 | PUT /staff/{staff_ref}/phone | H O | `PhonePatchBody` -> `{ok, changed}` | identity / staff |
| E62 | PUT /staff/{staff_ref}/supervisor-flag | H O | `SupervisorFlagBody` | identity / staff |
| E83 | PUT /staff/{staff_ref}/employment | H O | `EmploymentBody` (code, email, reporting supervisor, home region/branch, join date, payroll ref; reason required) -> `{changed}`; audit says which personal fields changed, never the value | identity / staff |
| E84 | POST /staff/{staff_ref}/state | H O | `StaffStateBody` `{to 1104\|1105\|1106\|1107, reason_text, exit_date?}` -> `{from,to}`; reinstate only from suspended or long leave; exit needs `exit_date`; not on yourself | identity / staff |
| E85 | POST /staff/{staff_ref}/face-template/suspend, .../reinstate | H O | `FaceStateBody` -> `FaceStateResult` | onboarding / face_template |
| E63 | GET /staff/{staff_ref}/supervisor-flag/history | H O | -> `FlagHistory` | identity (read) |
| E32 | POST /staff/{staff_ref}/roles | O (C03 checks) | `GrantRoleBody` -> `{role_assignment_id}` | identity / role_assignment |
| E34 | POST /credentials/{staff_ref}/reset-pin | H O | `ReasonBody` -> `ActivationIssued` (`activation_code` shown once) | identity / credential |
| E33 | POST /devices/{device_ref}/reset | H O | `ReasonBody` -> `ActivationIssued` | identity / device |
| E73 | GET /roles?all=true | H O | -> Page<RoleRow> (active only unless `all=true`; `holders`) | read: role |
| E81 | POST /roles | O | `RoleBody` -> `{role_id, version}` 201 (a new version supersedes the active one) | identity / role |
| E74 | GET /admins?state=&q=&all=true | H O (scope all) | -> Page<AdminRow> (scope, credential state, lock, link expiry; no hash) | read: admin, credential |
| E53 to E58 | POST /admins, PUT /admins/{id}/role, PUT /admins/{id}/scope, POST /admins/{id}/end, POST .../web-sign-in/reset, POST .../web-sign-in/unlock | H O | existing; E53 and E57 answer a one-time `link_token` | identity |
| E13 | GET /enrolments?state=&q= | H O | -> Page<EnrolmentListRow> (newest submitted first; `enrolled_by_name`, `name_check_state`, `kyc_sources[]`: newest check per source) | read: onboarding_case |
| E88 | GET /enrolments/counts | H O | -> `{counts: {"<state>": n}}` for the ADM-14 tiles | read |
| E89 | GET /enrolments/mine | WHSO | -> Page<MyEnrolmentRow> cases the caller enrolled, with the reviewer's note (ADM-01 list on the phone) | read |
| E75 | GET /enrolments/{case_id} | H O | -> `EnrolmentDetail` (documents each with `file_url`, KYC checks, gate result, face status, `face_image_url`) | read |
| E14 | POST /enrolments/{case_id}/decision | H O | `{decision approve\|send_back\|reject, reason_text, role_ref?, documents?[{document_id, verdict}]}` -> `{case_state, staff_state, gate}` | onboarding |
| E15 | POST /kyc-checks/{id}/override | H O | old rows only (loop 3): `{decision pass\|fail, reason_text}` on a check still in 2503 mismatch_review. Nothing enters 2503 any more; use E119 | onboarding / kyc_check |

## Web: day close, reports, audit, settings, privacy

| id | method path | roles | request -> response | owner / tables |
|---|---|---|---|---|
| E20, E21, E22, E48 | GET/POST /day-close..., GET /sync-conflicts | H O | existing | dayledger |
| E87 | GET /day-close/checks?branch_ref=&date= | H O (scope) | -> `DayCloseChecks`: open check-ins with no check-out, phones that punched there and whether they synced after the day ended, `overtime_waiting: null` (S3) | read: work_interval, device |
| E76 | GET /day-closes?branch_ref=&state=&from=&to= | H O (scope) | -> Page<DayCloseListRow> (newest date first) | read: day_close |
| E23 | POST /exports/attendance | H O | existing -> `ReportRunView` | reporting / report_run |
| E77 | GET /report-runs?report_kind=&branch_ref=&state= | H O (scope) | -> Page<ReportRunListRow> | read: report_run |
| E29 | GET /report-runs/{run_id} | H O | -> `ReportRunView` + `file_url` (signed, short-lived; `null` with no blob provider) | reporting (read) |
| E30 | GET /audit?entity_type=&entity_id=&from_seq=&limit= | S H O (S: only posts, branches, assignments, plans, exceptions, corrections and staff in scope; else 404) | -> `{items: AuditRow[], next_cursor}`; entity_type is the place number (60 branch, 61 post, 62 schedule, 63 setting, 11 staff ...) | read: audit_entry |
| E36 | GET /settings?q=&branch_ref= | H O | -> Page<SettingRow> in force now, with `provenance` (1 reference default, 2 owner set), `unit`, `note` | read: setting |
| E36 | GET /settings/{key} | H O | -> `{key, current, history[]}` | read |
| E36 | GET /settings-history?keys=a,b,c | H O | 1 to 50 keys -> `{items: [{key, current, scheduled, history[]}]}` in one call (ADM-13); a key with no row is left out. `SettingRow.created_by_name` is the "Proposed by" name | read |
| E37 | PUT /settings/{key} | O | `SettingPutBody` -> `SettingPutResult` 201. New row from the database clock, or from a later `effective_from` (a proposed change: the row in force runs until then, `state` 6301 until it starts, one waiting change per key, then 409 `change_already_scheduled`); the old row closes at the same instant and moves to 6303. Vendor-only keys: 409 `vendor_only_key`. A key no rule reads (`auto_inactivity_enabled`, `auto_inactivity_days`, `ot_same_site_24h_min`, `ot_same_site_36h_min`): 409 `rule_not_built`. A key outside the registry and not `retention_<selfie\|face_template\|location_trail\|kyc_identifier\|attendance>_days` or `no_show_after_min`: 422 `unknown_key`. Value type of an existing key cannot change | config / setting |
| E82 | GET /consent/notices/all?purpose=&state= | H O | -> Page<NoticeRow> (all versions) | read: consent_notice |
| E79 | POST /consent/notices | H O | `NoticeBody` -> `{notice_id, version}` 201 (draft) | identity |
| E80 | POST /consent/notices/{notice_id}/approve | H O | `{reason_text}` -> `{superseded_ref}`; needs setting `notice_live_requires_counsel` | identity |

## S2 screens (existing)

CC-01/02/04, SUP-03: C12 `GET /command-center/overview`, `/live`, `/activity`, `/stream` (SSE), `/staff-presence?staff_refs=`, `/staff-day?staff_ref=&work_date=` (E41 to E46). Coverage `GET /coverage?post_ref=&schedule_ref=&work_date=` (E38). SUP-01/02: E16 to E19. ADM-04: E59 filter `is_supervisor`, E62, E63, E45. CC and SUP read through E67/E69/E70 for names.

## Screen matrix (S1)

| screen | reads | writes |
|---|---|---|
| FA-01 Today | E05 (with `day`), E112 | none |
| FA-02 Capture | E05 | E06, E07 |
| FA-03 My attendance | E08, E113, E110 | E09 (+`request_reason`), E111 withdraw |
| FA-04 Consent | E02 | E03 |
| FA-05 Activate, PIN | E01 answer carries settings + staff card | E01, E51 |
| ADM-01 Enrol | E02, E89, E114 | E04, E03, E07, E10, E11, E12 |
| SUP-01 Coverage board | E101, E102, E112 | none |
| SUP-02 Exception queue | E16, E17 (with `staff_card`), E109, E117 | E18 (incl. reassign, record_cause), E19, E09 |
| ADM-03 Users | E59, E60, E103, E75, E91 (matched on staff), E30 (audit history) | E83, E61, E34 (reset PIN and unlock), E33, E85, E84 |
| ADM-05 Assignments | E72, E86, E59, E69, E70, E73, E71 | E28 (propose), E99 confirm, E100 no-show |
| ADM-06 Schedules | E70 | E26 |
| ADM-07 Workforce plan | E95 | E27 (weekday, draft), E96 |
| ADM-09 Branches, regions | E65, E67, E68 | E24 |
| ADM-10 Posts, fence | E69, E78 | E25 |
| ADM-11 Admins, roles | E74, E73, E116 | E53 to E58, E81, E32 |
| ADM-13 Settings | E36 | E37, E94 (approve, reject) |
| ADM-14 Onboarding review | E13 (with `kyc_sources`), E88, E75, E107, E108 | E14, E15 |
| ADM-15 Web sign-in | | E50, E31, E52 |
| ADM-16 Day close | E76, E20, E87, E48, E16 | E21, E22, E19 |
| ADM-19 Privacy | E90 (overview, retention, runs, holds), E91, E82, E02, E36 | E79, E80, E91, E92, E93, E37 |
| REP-01 Report centre | E98 kinds, E77, E29, E97 schedules, E104 | E98 run, E115 mark sent, E97, E23 |

## Blob and static (outside the dispatcher, `wiring/edge.ts`)

| path | notes |
|---|---|
| GET /v1/media/{media_id}?exp=&sig= | signed link from E17 `selfie_url` and E29 `file_url`; only with `BLOB_DIR` set; 403 on a bad or expired signature |
| GET / and any other non-`/v1` path | the built web app in `WEB_DIR` (default `../web/dist` from the server's folder) with SPA fallback for paths without an extension |
| OPTIONS * | CORS preflight, only when `WEB_DEV_ORIGIN` is set and equals the request `Origin` |

## Boot

Env (required, no defaults): `DATABASE_URL`, `PORT`, `API_JSON_BYTES`, `API_MEDIA_BYTES`, `API_HEARTBEAT_S`, `CC_TICK_MS`, `JOB_MEDIA_EVERY_MS`, `JOB_ESCALATION_EVERY_MS`, `JOB_LATE_LOGIN_EVERY_MS`.
Optional: `BLOB_DIR` (turns on the local-disk blob provider; then `BLOB_SIGNING_KEY` (32+ chars) and `BLOB_LINK_TTL_S` are required), `WEB_DIR`, `WEB_DEV_ORIGIN`.
The login role must be a member of `fo_reader fo_dayledger fo_attendance fo_history fo_roster fo_onboarding fo_identity fo_commandcenter fo_reporting fo_config` (a superuser is). There is no `tsx`; run TypeScript with `npx vite-node` from `backend/`.

```
cd backend
DATABASE_URL=... bash src/db/migrate.sh                                   # empty database only
DATABASE_URL=... npx vite-node ../tools/bootstrap/bootstrap.ts -- --org-code ACME --org-name "Acme" --time-zone Asia/Kolkata \
  --owner-email owner@example.com --owner-name "First Owner" --owner-phone +919800000001 --owner-code OWN-001   # prints the one-time set-password token
<env above> npx vite-node src/main.ts
# dev install only, with the server running:
BASE_URL=http://127.0.0.1:PORT OWNER_EMAIL=... LINK_TOKEN=<token> NEW_PASSWORD=<12+ chars> DATABASE_URL=... BLOB_DIR=... BLOB_SIGNING_KEY=... npx vite-node ../tools/bootstrap/dev-seed.ts
```

## Loop 2 (migration 0009)

Types are in `src/shared/wire.ts` (one place; module files re-export `Coverage`, `LateLists`, `Overview`, `LiveBoard`, `ActivityRow`, `StaffDay`, `StaffPresence` from it). Roles: O owner, H ops head, S supervisor (own scope), W field worker, "dev" = phone session. Every POST and PUT needs `Idempotency-Key`. Ids E90 to E117 are new.

### ADM-19 privacy (O H; E94 owner only)

| id | method path | body -> answer |
|---|---|---|
| E90 | GET /privacy/overview | -> `PrivacyOverview` (tiles of the screen) |
| E90 | GET /privacy/retention | -> `{items: RetentionRow[]}`: one row per DATA_CATEGORY 1 to 5 with the period (`none`, `proposed`, `in_force`), `due_count`, `hold_count`, last run. `purgeable:false` rows carry `why_kept` |
| E90 | GET /privacy/retention/runs?limit= | -> `{items: RetentionRunRow[]}` with their actions |
| E90 | GET /privacy/holds?state=active\|lifted\|all | -> Page<`LegalHoldRow`> with `record_count` |
| E91 | GET /privacy/requests?tab=open\|done\|all&q= | -> Page<`DataRequestRow`> |
| E91 | GET /privacy/requests/{id} | -> `DataRequestDetail` (holds per category, record counts, consents, `file_url` of a copy) |
| E91 | POST /privacy/requests | `LogRequestBody` -> `{request_id, request_no}` 201 |
| E91 | POST /privacy/requests/{id}/act | `ActRequestBody` -> `ActRequestResult`. withdraw: ends the consent of each category's purpose. erase: purges selfies (files deleted, then the row to 5005) and face templates; a legal hold keeps a category; location trail, KYC identifiers and the attendance record are named as kept. copy: JSON export to the file store. Closed `done` (7403) or `done_in_part` (7404); a store that cannot delete leaves it `in_progress` |
| E92 | POST /privacy/holds | `PlaceHoldBody` -> `{hold_id}` 201 (`staff_ref` null = the whole category) |
| E92 | POST /privacy/holds/{id}/lift | `LiftHoldBody` -> `{}` (409 `not_active` the second time) |
| E93 | POST /privacy/retention/runs | `RetentionRunBody {mode 1 plan \| 2 execute}` -> `RetentionRunResult` 201. A category with no period in force is skipped, never defaulted |
| E94 | POST /setting-changes/{setting_id}/decision | `SettingDecisionBody` -> `SettingDecisionResult`. Approve = an audit entry. Reject closes the proposed row at its own start (empty range, so it was never in force) and opens the row it was to replace again; `restored_ref` is that row; the key can be changed at once. 409 `not_proposed` otherwise. E36 does not show the approval yet |
| E116 | GET /permission-keys | -> `PermissionKeyList` (ADM-11 role editor) |
| E117 | GET /exceptions/assignees | S/H/O: -> `{items: AssigneeRow[]}`, active supervisors whose home branch is in scope (SUP-02 Reassign) |

`GET /consent/notices/all` rows now carry `accepted` (staff whose latest decision on that version is granted).

### ADM-07, ADM-06, ADM-09, assignments (S up read, H O write)

| id | method path | body -> answer |
|---|---|---|
| E95 | GET /workforce-plan?branch_ref= | -> `WorkforcePlan`: every post x schedule x role as `WorkforcePlanRow` (`state` 1902 active, 1901 draft, null unset; `weekday_required` Monday first, null element = not running), `branches[]` summaries, `changes[]` |
| E95 | GET /plan-changes?branch_ref=&from=&to=&state=all | -> `{items: PlanChangeRow[]}` (state=all adds withdrawn changes) |
| E96 | POST /posts/{post_id}/plan-changes | `PlanChangeBody` -> `{plan_change_id}` 201 (409 `change_exists`). "Not running" makes E38, branch strength and the shortage tile read 0 required that date; "ends at" is stored and shown, no rule reads it yet |
| E96 | POST /plan-changes/{id}/withdraw | `{reason_text}` -> `{}` |
| E27 | PUT /posts/{post_id}/demand | adds `weekday_required` and `draft`. A weekday-only edit is a change. `required` is stored as the largest weekday value |
| E24 | POST/PUT /branches | adds `client_label`, `contract_label`, `lat_e6`, `lng_e6` (both or neither: 422 `position_incomplete`), `default_schedule_ref` (422 `unknown_schedule`). `BranchRow` and `BranchDetail` carry them and `default_schedule_name` |
| E28 | POST /assignments | `propose: true` stores state 1801 |
| E99 | POST /assignments/{id}/confirm | -> `ConfirmResult` (gate and leave checked again; 409 `not_proposed`) |
| E100 | POST /assignments/{id}/no-show | `NoShowBody` -> `NoShowResult` 201. The day becomes its own row in 1804; the range is cut around it; the days after become a new confirmed row. A replacement is `POST /assignments` with `source 4` and `replaces_assignment_ref = no_show_ref`; `GET /assignments` rows carry `replaces_assignment_ref` and `replaces_staff_name`. 409 `no_show_not_possible` for a person who punched, a future day, or a day outside the range |

Job `roster.no_show` marks the same thing by itself when setting `no_show_after_min` (open key, unset = off) minutes have passed since the shift began with no punch, no leave and no "not running" change. It shares the late-login interval.

### REP-01 report centre

| id | method path | roles | body -> answer |
|---|---|---|---|
| E98 | GET /report-kinds | S up | -> `{items: ReportKindRow[]}`: 16 kinds, `available`, `refusal`. PDF is not built (`formats` is `["csv"]`) |
| E98 | POST /report-runs | S up (in scope; all-branch scope needs every branch) | `ReportRunBody` -> `ReportRunView` + `file_url` (201; 200 when a live run of the same kind, scope and period is returned; `rerun:true` supersedes it). Kinds answered: 1 weekly grid, 3 daily absent, 4 missing on duty, 6 shift, 8 attendance, 9 absentee, 10 understaffed, 11 shortage, 13 late, 14 movement_summary, 15 exceptions_summary, 16 coverage_by_post. 409 `needs_slice_3` for 2 overtime, 5 movement order overdue, 12 visit. 422 `use_payroll_export` for 7. Track round (2026-11-13): **8 attendance** gained columns `early_leave_minutes, breaks, break_minutes, held_punches, corrected_punches` (daily attendance report; the first nine columns are unchanged). **14 movement_summary**: one row per person and day (`row=day`: first and last point, points, minutes inside, outside, unjudged, no location, distance_m, exits) and one row per exit (`row=exit`: left_at, returned_at or `still out`, max_distance_m, exit_points); post scope cuts to that post; 422 `setting_missing` if `location_stale_after_min` is unset. **15 exceptions_summary**: per day, kind, post and person, the outcome (`open`, `open, escalated`, `resolved: <resolution>`, `cleared by the system`, `dismissed`), `count`, `avg_minutes_to_close`, `max_minutes_to_close` (raised to closed) and, only for exit rows (kind `geo exit`), `avg_minutes_out`, `max_minutes_out`. For an exit `resolved_at` is the time the worker came back (the true end of the exit), so raised to resolved is how long he was out, not how long anyone took to handle it: exit rows leave the `minutes_to_close` columns empty and fill the `minutes_out` ones; all other kinds do the reverse. Kind 14 reads its settings (retention, stale limit, N, tolerance) through the same reader as E130, at the org level, so the CSV and SUP-04 give the same figures for the same person and day. **16 coverage_by_post**: per post, shift and date `required, assigned, present, short_by, short_minutes` (person-minutes below `required` inside the shift window, a break counts as absent, the part of the shift still to come is not counted). Kinds 6, 10 and 11 give required against present but no minutes. No schema change: `report_kind` already runs 1 to 20 |
| E115 | POST /report-runs/{id}/sent | H O | `ReportSentBody` -> `ReportRunView` (state 3804; who, when and where it went; 409 `not_ready`) |
| E97 | GET /report-schedules?all= | H O | -> Page<`ReportScheduleRow`> |
| E97 | POST /report-schedules, PUT /report-schedules/{id} (new row, the old one ends), PUT /report-schedules/{id}/state `{state 5401\|5402\|5403}` | H O | `ReportScheduleBody` -> `{report_schedule_id, next_run_at}` |

Job `reports.schedules` fires due schedules (daily = yesterday, weekly = the seven days to yesterday, monthly = the month before; local time of the scope). It shares the late-login interval.

### Batch and aggregate reads (S up, scope enforced, out of scope 404)

| id | method path | answer |
|---|---|---|
| E101 | GET /coverage/board?branch_ref=&post_ref= | `CoverageBoard`: every shift of today (and one still running from yesterday) at the posts in scope with `coverage` (the E38 answer), `late` (the E46-style lists), `staff[]` with a status, and a `people` map with name, code and phone. For CC-01, SUP-01, SUP-03 |
| E102 | GET /coverage/late?branch_ref=&post_ref= | `LateBoard`: late and yet-to-login people flattened with phone and shift |
| E103 | GET /staff/placements?staff_refs=a,b,c (max 200) | `PlacementBatch` |
| E104 | GET /reports/staff-period?branch_ref=&from=&to= (max 62 days) | `StaffPeriod`: per person mark counts, minutes and days (C07 branchPeriod) for REP-02, 04, 05 |
| E105 | GET /staff/{ref}/day-positions?work_date= | `DayPositions` (punch positions of the day) |
| E106 | GET /staff/{ref}/card | `StaffCardView`: phone, state, placement, device (`last_seen_at`, `new_phone`), face + `image_url`. No credentials, no consents |
| E107 | GET /staff/{ref}/face-image | `FileLink` (signed, short-lived) |
| E108 | GET /documents/{id}/file (H O) | `FileLink` |
| E109 | GET /corrections?state=2201&branch_ref=&post_ref=&staff_ref= | Page<`CorrectionQueueRow`> with `correction_id` (E19 works from it) |
| E17 | GET /exceptions/{id} | adds `staff_card` (`StaffCardView` or null) |
| E18 | POST /exceptions/{id}/resolve | new actions `reassign {assigned_to}` and `record_cause {cause_text, action_text}` (item stays open, raised becomes open); `apply_correction` now also on a late item (kind 1, the post and shift come from the item) and `kind 3` on a held punch (the held one is declined, the new one accepted) |
| E43 | GET /command-center/activity | adds `from`, `to` (instants) and `before` (event_seq) and `total` in the answer |

### Phone

| id | method path | answer |
|---|---|---|
| E05 | GET /me/today | adds `day {work_date, breaks_taken, break_minutes, minutes_on_shift, on_shift_since}` |
| E112 | GET /me/posts | `MePosts`. W with a mobile role: every active post of their branches; W site-bound: assigned posts; S up: posts in scope. With the schedules at them |
| E113 | GET /me/week?from=&to= (max 32 days) | `MeWeek`: mark word, minutes, first in, last out, late minutes, closed, per day |
| E110 | GET /me/corrections?state= | Page<`OwnCorrectionRow`> |
| E111 | POST /corrections/{id}/withdraw | `{state: 2204}` (own, still waiting; 404 not yours, 409 `not_requested`) |
| E114 | GET /enrolments/mine/{case_id} | `MyEnrolmentDetail` (the enroller's own case) |
| E12 | POST /staff/{ref}/face-template | now open to S for people they enrolled |
| E01, E51 | answers | `staff.branch_name` (home branch, else the branch of a live assignment) |

## Call patterns that changed (web and phone authors)

| Old | New |
|---|---|
| CC-01, SUP-01, SUP-03: E71 per post + E38 per shift, E72 + E46 per person (capped 40 posts / 300 assignments) | `GET /coverage/board` once (+ `GET /coverage/late` for the late list) |
| ADM-03: E35 per row | `GET /staff/placements?staff_refs=` once per page |
| REP-02/04/05: E49 per person | `GET /reports/staff-period` once per branch |
| ADM-14 queue: E75 per row for KYC detail | `kyc_sources[]` on E13 |
| ADM-14 documents: no link | `documents[].file_url` and `face_image_url` on E75; `GET /documents/{id}/file`; `GET /staff/{ref}/face-image` |
| SUP-02: no way to see waiting corrections | `GET /corrections`; E19 with its `correction_id` |
| SUP-02 Call button: phone only for H O (E60) | `GET /staff/{ref}/card`, `staff_card` on E17, `people[].phone` on the board |
| ADM-13 key list: any key accepted | 409 `rule_not_built` for four S3 keys; 422 `unknown_key` for others. Show these two codes |
| ADM-07 required per post | `weekday_required` (Monday first) and `draft`; read the whole grid with `GET /workforce-plan`. `PlanRole` gains `weekday_required` and `draft` |
| ADM-06 default schedule: setting `default_schedule_ref` | `default_schedule_ref` on E24 branch PUT. `PUT /settings/default_schedule_ref` now answers 422 `unknown_key` |
| ADM-19 retention periods: settings only | still settings `retention_<category>_days` for the period; runs and holds are the new routes. `NoticeRow.accepted` replaces the count the screen invented |
| ADM-05 "Replaces": always empty | `AssignmentListRow.replaces_staff_name` once a no-show is covered |
| `DemandResult` | adds `state` |
| `TodayResponse` | adds `day` |
| `StaffCard` | adds `branch_name` |
| Types imported from module files (`modules/coverage/types`, `modules/commandcenter/types`) | import `Coverage`, `LateLists`, `Overview`, `LiveBoard`, `ActivityRow`, `StaffDay`, `StaffPresence` from `shared/wire`. The module files still re-export them, so nothing breaks until you switch |
| Route ids | `api_idempotency.route_id` accepts E100 to E117 (3 digits) |
| `ExceptionDetail` (E17) | declares `staff_card` (it was sent but not typed) |
| `WorkforcePlanRow` | `status` (words) became `state`: 1901 draft, 1902 active, null no demand row |
| `StaffListRow` | adds `supervisor_since` (ADM-04) |
| E95 `GET /plan-changes` | `state=all` also returns withdrawn changes (7702) |
| E77, E29, E115, E98 last-run | a supervisor sees branch runs of their branches and post runs of their posts |
| SUP-02 Reassign for a supervisor | `GET /exceptions/assignees` (E117) |
| Feed (E39) | onboarding case moves and report runs write `onboarding.created`, `onboarding.moved`, `report_run.created`, `report_run.moved` |
| Errors | 422 `date_before_settings` when a day-ledger read has no setting in force on the asked date; 422 for a calendar date that does not exist or an `effective_from` that is not an RFC 3339 UTC instant |

## Gaps (no route, with the reason)

| screen part | why |
|---|---|
| ADM-19 erase of location trail and KYC identifiers | the trail is in the append-only punch history; KYC identifiers are held with the KYC vendor (NEEDS_LIVE_WIRE). A request names them as kept |
| ADM-19 erase with a cloud store | `BlobStore.remove` exists on the local-disk provider only. The vendor store (NEEDS_LIVE_WIRE) cannot delete, so a request that needs a file removed stays `in_progress` rather than being marked done |
| REP-01 PDF; overtime, movement-order overdue, visit reports | PDF is not built. The other three need slice-3 tables: 409 `needs_slice_3` |
| ADM-07 "ends 22:00" date change | stored and shown; no attendance or late rule reads it yet |
| ADM-03 exit "refused while overtime or leave is open" | S3; `shortcut` in `changeStaffState` |
| ADM-10 fence "Draft" and version list | the fence lives on `post` (R9). The version list is the post's audit trail: `GET /audit?entity_type=61&entity_id=` |
| ADM-14 per-source name-check beyond the stored result | the KYC vendor is NEEDS_LIVE_WIRE; rows stay `requested` until it is wired |
| KYC and face vendors, cloud storage, device attestation | NEEDS_LIVE_WIRE, untouched |
| E17 `selfie_url`, `file_url`, `image_url` | signed only with `BLOB_DIR` set; without it they are `null` |

## Loop 3 (migration 0010: D-LOC location trail, D-KYC manual KYC, D-FACE, D-LANG)

New ids E118 to E127. `L` = phone with a device session. Wire types are in `shared/wire.ts` ("loop 3" block at the end).

### R10 location trail (continuous through the shift: starts at check-in, pauses on a break, stops at check-out)

| Id | Route | Who | Body and answer | Owner / tables |
|---|---|---|---|---|
| E122 | POST /me/location | L | `{device_sent_at?, points[1..200]: {recorded_at, lat_e6, lng_e6, accuracy_m?, mock_location?, source? 1\|2\|3}}` -> `{code ok\|retention_not_set\|consent_missing, stored, duplicate, refused, not_stored, refused_points[{recorded_at, reason}]}`. Idempotent per device and `recorded_at`. Reasons: `consent_missing`, `outside_shift` (no accepted or held check-in before the point, or after check-out), `on_break`, `older_than_retention`, `future_timestamp` (past the clock tolerance of the punch path, after the same skew correction), `invalid_point`. A refused point is counted and never stored. No coordinate is ever echoed. Send the punches (E06) first: a point is judged against the punches the server already has | attendance (fo_attendance) / location_point |
| E123 | GET /staff/{staff_ref}/location-trail?date=YYYY-MM-DD | S H O (scope; out of scope 404) | -> `{staff_ref, work_date, count, points[]}`. Each read writes an audit row (entity 11, via `location-trail`, no coordinate in it) | identity tx / read location_point |
| E124 | GET /me/location | L | -> `{as_of, since, count, first_at, last_at, retention_days, consent, recording}`: what is recorded about my location today | read |
| E130 | GET /staff/{staff_ref}/movement?date=YYYY-MM-DD | S H O (scope; out of scope 404) | -> `MovementSummary` (wire.ts): `{staff_ref, work_date, as_of, retention_days, stale_after_min, first_point_at, last_point_at, points, minutes_inside, minutes_outside, minutes_unjudged, minutes_no_location, distance_m, exits[{left_at, returned_at, still_out, max_distance_m, points}], breaks[{start_at, end_at}]}`. Same scope rule, same audit row (entity 11, via `location-movement`, no coordinate), same retention cut as E123. 422 `setting_missing` when `location_stale_after_min` is unset | identity tx / read location_point, attendance_event |

E123 now also cuts at the retention window: a point older than `retention_location_trail_days` is not served, whether or not the retention job has run (422 `setting_missing` when the key is unset). Also changed: E42 `GET /command-center/live` is now `kind: 'trail'`: each point is the newest trail point of the shift (`source: 'trail'`, `position_at`) or, with none, the last punch (`source: 'punch'`); `location_lost` per point and per `without_location` entry. The out-of-location code 7103 follows the newest evidence. E101 `GET /coverage/board`: each `staff[]` entry also carries `work_date`, `login_at`, `logout_at`, `role_name`, `location_lost` (typed optional, always sent). No new job: the out-of-location rule runs when points arrive.

Rules (all code, no model): the retention key is `retention_location_trail_days` (the one ADM-19 already used; PRD R12: seeded at 90 days, at most 90, E37 refuses more with 422 `retention_over_max`, a value must be a whole number from 1 to 90; if the row is absent in an old database no point is stored and E122 answers `retention_not_set`); `location_out_of_post_points` (default 3) points in a row certainly outside the post fence (fix minus its own accuracy beyond radius plus `geo_tolerance_m`; mock fixes and weak fixes break the run) raise exception kind 6 for that exit (see "Exit episodes" below), post-bound roles only; `location_stale_after_min` (default 10) drives `location_lost`; `location_capture_every_s` (default 60) is for the phone. The feed gets a `location.updated` event, no coordinate, at most once a minute per person (`TRAIL_FEED_MIN_S`); it is not a line of the events log.

#### Exit episodes (track round, 2026-11-13)

One item for each time the worker moves out of the post area without telling anyone, closed when he is back. Plain words:
- **One rule for inside or outside** (`classifyFix`, `adapters/geo.ts`; debt round 2026-11-13). A trail fix is *out* when its distance from the post, minus its own accuracy, is beyond the radius plus `geo_tolerance_m`. It is *in* when the fix itself is within the radius plus `geo_tolerance_m` and its accuracy is at most half the radius (never asked below 25 m). Anything else is *weak*: a fix with no stated accuracy, a mock fix, a poor fix. A weak fix is no evidence either way, and a point of a break belongs to no run. Three readers use this one function: ingest (`location_point.inside_fence`: in `true`, out `false`, weak `null`), the exit episodes, and the movement summary (E130 `minutes_inside`, `minutes_outside`, `minutes_unjudged`; a mobile role has no fence so all its time is unjudged). `inside_fence` null means "not judged": E123 sends it as is, the web trail draws it uncoloured, and E42 treats only `false` as out of location (7103), so a weak newest point leaves the person on duty.
  - Rows stored before this rule keep the `inside_fence` they were given then (history is not rewritten). Old rule: a missing accuracy counted as 0 and a mock fix was judged by distance, so such a row may hold `false` or `true` where the rule now says `null`. E123 and E42 still read the stored value; E130 and the exit episodes judge from the stored coordinates, the fence and `geo_tolerance_m` in force at read time, so for an old row the map colour can differ from the E130 minutes. New rows agree everywhere.
  - The punch geo check (`check` in `adapters/geo.ts`) is not this rule and is left as it was: it asks whether a punch's position is trusted as at the post (distance only; accuracy is a separate trust reason `low_accuracy`), while the trail asks whether the person is certainly away.
- The exit **starts** at the first of `location_out_of_post_points` (N) certainly-outside points in a row. It **ends** at the first of N certainly-inside points in a row (the same N, so the fence edge does not flap), or when a break starts, or at check-out.
- It is computed from the shift's stored points in time order (`effective_at`), never from the order batches arrived in. A batch of up to 200 points sent long after the fact gives the same answer; an exit that started and ended inside one batch is raised and closed in the same call.
- Each exit is one exception item (kind 6, state 4201), key `geo_exit:<check-in event>:<left_at in ms>`, raised through the day ledger's own `raise` (the same door as the other kinds, same transaction): `raised_at` is the first outside point's time, `due_by` is `raised_at` plus `exception_due_minutes` (null while that setting is unset), and the audit creation row (from null to 4201) and the feed row are written there. The escalation job reads `due_by` and falls back to `raised_at` when it is null, so an exit now escalates `exception_escalate_after_min` after its due time, like every other kind. A later or late batch that sees the same exit (the key's start lies inside it) raises nothing. When it ends the item moves 4201/4202/4203 -> 4205 `auto_cleared`, by the system actor, the move a late-login item makes when it clears itself. A dismissed, resolved or cleared item is never reopened. A second exit in the same shift is a second item.
- A break or a check-out ends no points (none are accepted after them), so a sweep (`attendance.exit_sweep`, every `JOB_LATE_LOGIN_EVERY_MS`) closes the items of a shift whose break or check-out has come. It never raises an item.
- Feed: `exception.created` (payload `{from: null, to: 4201, kind: 6, live}`: the day ledger's `{from, to}` plus `GeoExitFeedPayload`) and the new `exception.closed` (`{kind: 6, live}`) carry `GeoExitFeedPayload`. `live` is true only while the exit is open and its newest point is not older than `location_stale_after_min`; an old exit that arrives late says false. The web banner shows live exits only. No coordinate in any payload.
- Closing writes two feed rows: the day ledger's own `exception.moved` and `exception.closed` (`GeoExitFeedPayload`).
- Queue read: E16 list items and E17 `exception` of kind 6 carry `exit: {left_at, returned_at | null, still_out, max_distance_m} | null` (`GeoExit`), read from the stored points (null once retention or an erase has removed them). "Still out" = `still_out: true`.
- Role: only a post-bound role (`role_type` 1) has a fence. A newer version of the same role key is the one in force: see "Changing a mobile role to post-bound" below.
- B3 silent stop: E42 `GET /command-center/live` already says it per person: `location_lost` (on duty, not on break, a trail expected, no point for `location_stale_after_min`; counted from the shift start when there is none) and `position_at` (the age of the newest point). It is not `on_duty_offline` (7102), which is the phone not syncing for `offline_after_s`. No exception item is raised for it. Held check-ins: see "Undecided check-ins" below.

#### Undecided check-ins (track round, second pass)

With no face vendor every check-in is held (2003) until a person approves it. Rule, in code (`coverage/repo.ts`, one place): a person whose latest check-in or check-out, as of now and in the shift's local date, is a check-in that is received (2002) or held (2003) is **on duty**, with the flag `check_in_undecided: true`. A later check-out (any counted state) ends it; a declined check-in (2005) is not read, so a rejection removes him at once. He is counted as on duty because he is at the post and a human will decide; the number is exposed, not hidden.
- E42 `GET /command-center/live`: `LivePoint` and each `without_location[]` row carry `check_in_undecided`. The same presence rules apply: on a break (7104), out of location (7103, by his newest trail point), `location_lost`. His position is his newest trail point; with none he is in `without_location`. The tiles and `counts` derive from the same snapshot, so they include him (E41 `/overview` on duty, out of location, on break).
- E101 `GET /coverage/board` (SUP-03 shift list): his staff row is `on_duty` or `on_break`, `login_at` is his check-in time, `check_in_undecided: true`.
- E38 `GET /coverage` (SUP-01): he counts in `onduty` and in `by_role[].onduty`; `coverage.undecided` says how many of `onduty` are undecided. A shortage that is covered only by undecided people still reads as covered; read `undecided` next to it.
- E05 and the users list (K10 presence) read the same snapshot and now include him. Reports (kinds 1 to 16) read decided work intervals only: an undecided check-in is not in them until it is approved.
- A declined check-in recomputes the day at once (queue `decline_event`): a break or check-out left with no check-in is raised as a missed punch (kind 3) in the same call, not at the next derivation. While any other check-in of that work date is still undecided, kind 3 stays held back (existing rule).

#### Changing a mobile role to post-bound

The role grant (E32), the assignment (E28) and the demand (E27) name one *version* of a role. A new version of the same `role_key` (E81 `POST /roles`) supersedes the old one, but those three rows stay on the old version. Since the track round the person's role is read as the newest version of that key published at the time of the punch (`identity.staffRole`, `attendance.roleAt`; a version that turns a field role into a web role is not followed). So the owner does: **ADM-11 Roles -> the role (`technician`) -> publish a new version with role type post-bound (`POST /v1/roles` with the same `role_key`, `role_type: 1`, the same `permission_keys` from `GET /v1/roles`, `face_required: true`, a reason)**. Nothing else: no re-grant, no new enrolment, no new activation. The worker's next check-in is stored with `role_type` 1 and the new `role_ref`, and his points from then on are judged against the fence. A shift already open when the version is published keeps its role type (it is a property of the check-in). The assignment, the grant and the demand still name the old version, but coverage (E38, E101, E41 shortage, branch strength) and report kind 16 read each one as the newest version of its key (id and type), so nothing needs re-saving. The ADM-07 workforce plan edit screen still shows the stored rows. The leave-coverage read (K13) is not changed.

### R11 manual KYC: PAN and bank account only, checked by a person

| Id | Route | Who | Body and answer | Owner / tables |
|---|---|---|---|---|
| E118 | PUT /enrolments/{case_id}/identifiers | WHSO (a worker or supervisor: own case or own enrolment) | `{pan_number, pan_name, bank_account_number, ifsc, bank_holder_name}` -> `{identifier_id}`. Normalised (upper case, spaces dropped). 422 `bad_pan` (5 letters, 4 digits, 1 letter), `bad_ifsc` (4 letters, 0, 6 characters), `bad_bank_account` (9 to 18 digits), `name_required`, each with `details.field`; 409 `consent_required`, `case_not_open` (open while collecting, sent back, submitted or approved: a case approved before 0010 has no numbers, and typing them there creates its two checks; 409 `paper_missing` if the person has no paper at all). A different set clears the name-check and sets the checks made on the old numbers aside | onboarding / kyc_identifier |
| E121 | GET /enrolments/{case_id}/identifiers | H O | -> `IdentifierView` with the numbers, `name_check_result`, the two checks. Each read is an audit row | onboarding / kyc_identifier |
| E119 | POST /kyc-checks/{kyc_check_id}/review | H O | `{decision checked\|failed, reason_text?}` (failed needs a reason) -> `{state}` 2502 or 2505. 403 `self_action`, 409 `bad_state`, 409 `identifier_missing`. The check keeps a mask (last four), never the number | onboarding / kyc_check |
| E120 | POST /enrolments/{case_id}/name-check | H O | `{decision match\|override, reason_text?}` (override needs a reason) -> `{name_check_result 1\|2}`; 409 `case_not_open` unless the case is submitted or approved. The reviewer compares the name on the PAN, the name on the bank account and the record | onboarding / kyc_identifier |

The deploy gate (`gate.missing` on E14, E75, `isDeployable`) is now exactly: `case_approved`, `role`, `consent_identity`, `identifier:pan`, `identifier:bank`, `kyc:pan`, `kyc:bank_penny_drop` (the bank check), `name_check`, `face_template`. Approval (E14) waits for the papers (`document:photo`, `document:bank_proof`, `document:pan`) and the typed numbers; the checks, the name-check and the face may follow (`approved_not_deployable`). Aadhaar and EPFO are not asked for; old rows read; any still waiting were set aside by 0010. The vendor adapter and `JOB_KYC_EVERY_MS` are not used. The setting `onboarding_required_kyc_sources` is ignored.

### D-FACE: face check for every field role

E81 `POST /roles`: a field role (`role_type` 1 or 2) with `face_required: false` is 422 `face_required_fixed`; omitted means true. `evaluatePunch` ignores `role.face_required` and fallback 3 and 4: every punch with no passing face is held (code 7 or 6) for a supervisor. The phone's `staff.face_required` is always true. With the face vendor unwired every punch is held.

### D-LANG: notices in en, hi, or, kn, bn, te

| Id | Route | Who | Body and answer | Owner / tables |
|---|---|---|---|---|
| E126 | GET /consent/notices/for-language?language= | WHSO | -> `{language, items[{purpose, notice, served_language, fallback}], any_fallback}`: all six purposes in that language; a missing translation is the English text with `fallback: true`. `needs_native_review` is never sent | read |
| E125 | GET /consent/notice-sets | H O | -> `{items[{purpose, languages[{language, live_notice_id, version, needs_native_review}], same_version, complete}], languages}` | read |
| E127 | POST /consent/notice-sets | H O | `NoticeSetBody` -> 201 `{version, published[], unchanged[], missing[], notice_ids}`. 422 `languages_missing` (`details.missing`) unless all six texts are present or the absent ones are named in `missing`; `unknown_language`. One version number for the set; `at_version` adds the languages not live at that version and leaves the others (no one is asked again) | identity / consent_notice |

E79 and E80 (one language at a time) stay for correcting a single text; a new version goes out through E127. `consent_notice.needs_native_review` is true for the five machine drafts (`tools/bootstrap/seed-notices.ts` publishes them; dev-seed does too).

### Other server gaps closed in loop 3

E32 `POST /staff/{ref}/roles`: a web role over a field role answers 409 `would_replace_field_role` first (`details.current_role_key`, `current_role_name`); send `confirm_replaces_field_role: true` to go on. E13 `GET /enrolments?branch_ref=` and `branch_ref`, `branch_name` per row (the person's home branch, else the enroller's). PUT /schedules/{id} with nothing changed: 422 `nothing_changed`. 409 `schedule_not_active`, `post_not_active`, `role_not_active` carry a sentence in `message` and the id in `details.ref`. Every privacy write (request, hold, lift, run) writes a `privacy.changed` feed event (ids only).

### Erase and retention (ADM-19)

Category 3 (location trail) and 4 (KYC identifiers) are now purgeable: an erase request deletes the person's `location_point` rows and nulls the typed PAN and bank values (`kyc_identifier` state 7802; the fact that the checks were done stays on `kyc_check`). A legal hold on the category keeps them. The retention run purges category 3 by `retention_location_trail_days` (points older than the window) and category 4 by `retention_kyc_identifier_days` (after exit plus the period). Category 5, the attendance record, is kept; the coordinates of a punch belong to it.

### Jobs in two processes

Every sweep (media arrival, escalation, late login, no-show, report schedules) holds a PostgreSQL session advisory lock named for the job while it runs; a second process skips that turn. No sweep needs `JOB_KYC_EVERY_MS` now. There is still no scheduled retention run: ADM-19 or `POST /privacy/retention/runs` starts it.

E05 `GET /me/today` also carries `location_capture_every_s` (seconds between fixes while on shift; null with no shift today). E13 and E75 rows carry `identifier_recorded` and `name_check_result` (no number). `name_check_state` on E13 is the state of the latest KYC check.

Known limits, stated plainly: a check-in that is held (every face punch is, while the face vendor is unwired) opens no work interval until a supervisor approves it, so the live map and the boards show nobody on duty until then, while trail points are already stored for that shift; points stay if a held check-in is later declined; `location.updated` adds about one append-only feed row per person per minute; the copy-export file (ADM-19 kind copy) holds PAN and coordinates and stays on the file store after an erase; E79 and E80 still publish one language alone (a new version should go through E127).

### Loop 3 integration changes

- E122: a new refusal reason `rate_limited` (at most 20,000 stored points per person per 24 hours, counted by arrival time). Body checks: every point must be an object (422), `device_sent_at` an RFC 3339 UTC instant (422), `accuracy_m` at most 100000 (else the point is `invalid_point`), more than 200 points 413.
- E123: a supervisor sees only the points taken inside their own scope (a person who moved between branches shows the supervisor of each branch only that branch's points). Points of a check-in that was declined are not shown (E123, E124); the retention job still purges them.
- E114 (`GET /enrolments/mine/{case_id}`) carries `identifier_recorded` (a flag, never a number).
- E53 `POST /admins`: answers 409 `would_replace_field_role` first, like E32, and takes `confirm_replaces_field_role: true`. `details` now reach the client on every identity refusal.
- An impossible calendar date (`2026-13-45`) is 422 on every route that takes a date.
- Erase of the trail takes the same per-person lock as ingestion, so an in-flight batch cannot land after an erase.
- Server log: a database error is written as class, code, table and constraint only (`shared/logsafe.ts`); the failing row is never logged.

### Loop 4 (walk of a blank install)

New ids E128 and E129. Migration 0011 seeds nine more settings (see OWNER-DEFAULTS.md, "Loop 4: server").

| Id | Route | Who | Notes |
|---|---|---|---|
| E128 | POST /enrolments/{case_id}/face-reference/accept `{reason_text?}` | H O | Accepts the stored enrolment photo as the face reference (no vendor). -> `{face_template_id, state: 2602, gate: {met, missing[]}}`. 403 `self_action`; 409 `no_pending_photo`. Refreshes the gate in the same transaction; the audit row names who and when |
| E129 | GET /settings-readiness | H O | -> `SettingReadiness {ready, missing_required[], missing_owner_decision[], keys[SettingReadinessRow]}`. `need` is `required`, `owner_decision`, `optional_off`, `vendor`, `not_built` or `unread`. `writable: false` with `refusal` `vendor_only_key` or `rule_not_built` = E37 refuses the key. `break_allowance_min` is not a key and is not listed |

Changed answers:

- E12 `POST /staff/{ref}/face-template`: with no vendor answer it is **202** `{status: 'awaiting_reviewer', face_template_id}` (it was 201 `unavailable`). 409 `face_reference_exists` while an accepted reference stands. `FaceEnrolResult` in `wire.ts` is updated.
- E34 and E33 answers carry `kind: 'first_issue' | 'reset'`. They end the person's **phone** sessions only; the web session of the issuer (even for their own row) stays.
- E05 carries `duty_now` (`on_duty`, `on_break`, `off`): by the latest received, held or accepted punch, so a held check-in counts. `open_interval` is unchanged.
- E16 list items carry `direction`.
- E18 `apply_correction`: 422 `time_in_future` (more than 60 s ahead of the server clock); 409 `check_in_exists` for a late-login Fix when the person already has a check-in for that shift. E09 `add_missed_in` (request, apply, and E19 approve) answers the same 409 `check_in_exists` when the person already has a received, held or accepted check-in for that shift and work date. E10 and E12: 409 `media_not_for_person` when the file was uploaded by neither the caller nor the person being enrolled, or is already bound to another person's document, face photo or punch (`media_item.staff_ref` is the uploader). E09 and E18 corrections: a correction dated before the person's first role on the same local day as that role takes that role (audit says so).
- A punch whose check cannot run because a setting was not in force at its instant is settled held (2003) with check reason 11 `settings_missing`, not left at received.


## Loop 4: integrator changes (2026-11-12)

- E32 `POST /staff/{ref}/roles`: 409 `scope_needed` for role Supervisor when the person has no admin row (the row holds the scope). Use E53 `POST /admins` with `scope`. Owner and Ops head (all scope) need no row.
- E34 `POST /credentials/{ref}/reset-pin`: for another person it ends all their sessions (phone and web); for the caller's own row only the phone's sessions end. The answer has `kind: 'first_issue' | 'reset'`.
- E17 `staff_card.face.image_url` is signed (it was always null before): the reviewer sees the enrolled face beside the selfie.
- E128 `POST /enrolments/{case_id}/face-reference/accept`: also 409 `case_closed` on a rejected or closed case.
- E05 is unchanged. The phone settles its stored 2002 and 2003 answers by reading E08 (`events[].state`) after each E05.
