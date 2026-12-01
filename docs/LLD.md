# Low-Level Design (LLD) & Operations Runbook — FieldOps — Unified Field Force Platform + Thin Android GPS Tracker

This document defines the module responsibilities, environment contract, and operational procedures for `fieldops-public`.

## 1. Module and File Inventory

| Path | Responsibility |
|---|---|
| `backend/src/` | Adapters (geo, face, KYC, device-attest), shift/attendance rules, trail ingestion, and day-ledger API |
| `web/` | Mobile field specialist interface and operations command-center UI |
| `android-shell/` | Pure-Kotlin Android foreground GPS tracker (`org.fieldops.tracker`) |
| `plugins/geofence_hub_validator/` | Point-in-polygon hub resolver and wrong-hub dispatch detector |
| `plugins/pre_visit_alerts/` | Lead-window pre-visit alert selector with idempotency set |
| `backend/test/ & tests_plugins/` | 29 TypeScript unit test suites + Python plugin & Kotlin verification tests |

## 2. Environment Variable Contract

| Variable | Default / Example | Required | Description |
|---|---|---|---|
| `PORT` | `4100` | Yes | HTTP port for the FieldOps backend API |
| `DATABASE_URL` | `postgresql://postgres:postgres@localhost:5432/fieldops` | Yes | PostgreSQL connection URL |
| `FIELDOPS_GPS_PING_SECONDS` | `30` | Yes | Foreground GPS sampling interval for the Android shell |
| `GEOFENCE_ZONES_PATH` | `./plugins/geofence_hub_validator/data/hub_zones.json` | Yes | Polygon definitions for dispatch service hubs |
| `PRE_VISIT_LEAD_WINDOW_MINUTES` | `90` | Yes | Lookahead window for senior-specialist pre-visit alerts |
| `ATTESTATION_MODE` | `mock` | Yes | Device attestation & KYC adapter mode (`mock` for local dev, `live` for prod) |

## 3. Extension Recipe

1. Replace `plugins/geofence_hub_validator/data/hub_zones.json` with your city/warehouse service polygons.
2. Set your backend domain in `android-shell/app/src/main/res/values/strings.xml` and build the signed APK for field devices.
3. Implement live KYC/face/attestation providers in `backend/src/adapters/vendors/` when moving from `ATTESTATION_MODE=mock` to production.

## 4. Operations Runbook

### 1. Verify geofence & pre-visit plugins

```bash
pytest -q tests_plugins/
```

### 2. Run pure TypeScript domain unit suites

```bash
cd backend && npx vitest run test/state-codes.test.ts test/trail.test.ts test/dayledger-rules.test.ts
```

### 3. Export KML polygons to `hub_zones.json`

```bash
Update `plugins/geofence_hub_validator/data/hub_zones.json` with `[{hub, polygon}]` coordinates
```
