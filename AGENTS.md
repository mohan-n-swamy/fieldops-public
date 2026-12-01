# AGENTS.md — FieldOps — Unified Field Force Platform + Thin Android GPS Tracker

Read this file first before modifying `fieldops-public`.

## Purpose

A mobile-first field force operations platform combining a TypeScript/Drizzle shift, attendance, command-center, and day-ledger backend + web app with a 7-file pure-Kotlin Android foreground GPS tracker (`org.fieldops.tracker`), a ray-cast point-in-polygon geofence hub validator, and an idempotent pre-visit customer alert engine.

## Commands

```bash
pytest -q tests_plugins/                    # verify geofence polygon engine, pre-visit alerts & Kotlin package
cd backend && npm install && npx vitest run test/state-codes.test.ts test/trail.test.ts test/attendance-evaluate.test.ts
# Open android-shell/ in Android Studio to build the thin org.fieldops.tracker APK
```

## Module Map

  - `backend/src/`: Adapters (geo, face, KYC, device-attest), shift/attendance rules, trail ingestion, and day-ledger API
  - `web/`: Mobile field specialist interface and operations command-center UI
  - `android-shell/`: Pure-Kotlin Android foreground GPS tracker (`org.fieldops.tracker`)
  - `plugins/geofence_hub_validator/`: Point-in-polygon hub resolver and wrong-hub dispatch detector
  - `plugins/pre_visit_alerts/`: Lead-window pre-visit alert selector with idempotency set
  - `backend/test/ & tests_plugins/`: 29 TypeScript unit test suites + Python plugin & Kotlin verification tests

## Invariants

1. Keep all organization names, credentials, domains, and thresholds in `.env` or external config files. Never hardcode company names, host IPs, or secrets in source files.
2. Deterministic business logic belongs in code and lookup tables, not inside LLM prompts.
3. Update `docs/HLD.md`, `docs/LLD.md`, and `.env.example` in the same commit whenever an interface or environment variable changes.
4. Run the repository smoke check and secret scan before opening a pull request.
