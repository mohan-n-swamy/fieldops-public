# Product Requirements Document — FieldOps — Unified Field Force Platform + Thin Android GPS Tracker

A mobile-first field force operations platform combining a TypeScript/Drizzle shift, attendance, command-center, and day-ledger backend + web app with a 7-file pure-Kotlin Android foreground GPS tracker (`org.fieldops.tracker`), a ray-cast point-in-polygon geofence hub validator, and an idempotent pre-visit customer alert engine.

## 1. Problem

Building native Android/iOS screens for every field-operations workflow slows iteration to app-store release cycles, while pure PWAs get killed by mobile OS battery optimizers the moment a technician locks their phone. `fieldops-public` isolates persistent background GPS tracking into a tiny, rock-solid 7-file Kotlin APK shell with offline SQLite buffering, while keeping shift rosters, live dispatch boards, geofence validation, and day-ledger payouts on a fast TypeScript web stack.

## 2. Users and Jobs-to-be-Done

| Persona | Job-to-be-Done |
|---|---|
| Field Operations Director | Track live specialist locations, hub coverage, shift attendance, and wrong-hub dispatch exceptions from one command center. |
| Mobile / Platform Engineer | Maintain reliable Android background GPS trails with 7 auditable Kotlin files instead of a 100-package cross-platform native build. |
| Dispatch Coordinator | Receive automated pre-visit alerts 90 minutes before appointments requiring a senior technician. |

## 3. Core Capabilities

- TypeScript backend (`backend/`) with integer state codes, shift attendance evaluation, GPS trail exit-episode detection, command-center feeds, and day-ledger settlement.
- 7-file pure-Kotlin Android GPS tracker (`android-shell/app/src/main/java/org/fieldops/tracker/`): `LocationTrailService`, `TrailDatabase`, `BootReceiver`, `TrailWatchdogReceiver`, and `MainActivity`.
- Ray-cast point-in-polygon Geofence Hub Validator (`plugins/geofence_hub_validator/`) catching cross-zone dispatch errors.
- Pre-Visit Special-Care Alert Engine (`plugins/pre_visit_alerts/`) with lead-window filtering and order-level deduplication.
- 29 pure TypeScript unit suites (`backend/test/`) + Python geospatial/Kotlin package verification tests (`tests_plugins/`).

## 4. Configurable Inputs

Adopters configure the system for their own organization without editing core application logic:

| Variable | Default / Example | Purpose |
|---|---|---|
| `PORT` | `4100` | HTTP port for the FieldOps backend API |
| `DATABASE_URL` | `postgresql://postgres:postgres@localhost:5432/fieldops` | PostgreSQL connection URL |
| `FIELDOPS_GPS_PING_SECONDS` | `30` | Foreground GPS sampling interval for the Android shell |
| `GEOFENCE_ZONES_PATH` | `./plugins/geofence_hub_validator/data/hub_zones.json` | Polygon definitions for dispatch service hubs |
| `PRE_VISIT_LEAD_WINDOW_MINUTES` | `90` | Lookahead window for senior-specialist pre-visit alerts |
| `ATTESTATION_MODE` | `mock` | Device attestation & KYC adapter mode (`mock` for local dev, `live` for prod) |

## 5. Phasing and Stability Exit Criteria

1. **Phase 1 (Local Synthetic Run):** Clone the repository, copy `.env.example` to `.env`, and run the quickstart commands against synthetic seed data. Exit criterion: smoke checks pass with zero external credentials.
2. **Phase 2 (Read-Only Shadow Wiring):** Connect read-only credentials or webhook listeners in shadow/dry-run mode. Exit criterion: 100 consecutive events or queries reconcile cleanly against source records.
3. **Phase 3 (Production Cutover):** Enable live writes, alerts, or routing behind bounded retry and idempotency guards.

## 6. Non-Goals

- Shipping organization-specific business rules hardcoded in application source.
- Storing credentials, personal customer records, or tenant URLs inside version control.
- Replacing deterministic validation or arithmetic with unconstrained model prompts.
