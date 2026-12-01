# FieldOps — Unified Field Force Platform + Thin Android GPS Tracker

A mobile-first field force operations platform combining a TypeScript/Drizzle shift, attendance, command-center, and day-ledger backend + web app with a 7-file pure-Kotlin Android foreground GPS tracker (`org.fieldops.tracker`), a ray-cast point-in-polygon geofence hub validator, and an idempotent pre-visit customer alert engine.

![FieldOps — Unified Field Force Platform + Thin Android GPS Tracker Overview](docs/screens/overview.png)

![Workflow & Execution Surface](docs/screens/workflow.png)

## Why This Exists

Building native Android/iOS screens for every field-operations workflow slows iteration to app-store release cycles, while pure PWAs get killed by mobile OS battery optimizers the moment a technician locks their phone. `fieldops-public` isolates persistent background GPS tracking into a tiny, rock-solid 7-file Kotlin APK shell with offline SQLite buffering, while keeping shift rosters, live dispatch boards, geofence validation, and day-ledger payouts on a fast TypeScript web stack.

## Key Capabilities

- TypeScript backend (`backend/`) with integer state codes, shift attendance evaluation, GPS trail exit-episode detection, command-center feeds, and day-ledger settlement.
- 7-file pure-Kotlin Android GPS tracker (`android-shell/app/src/main/java/org/fieldops/tracker/`): `LocationTrailService`, `TrailDatabase`, `BootReceiver`, `TrailWatchdogReceiver`, and `MainActivity`.
- Ray-cast point-in-polygon Geofence Hub Validator (`plugins/geofence_hub_validator/`) catching cross-zone dispatch errors.
- Pre-Visit Special-Care Alert Engine (`plugins/pre_visit_alerts/`) with lead-window filtering and order-level deduplication.
- 29 pure TypeScript unit suites (`backend/test/`) + Python geospatial/Kotlin package verification tests (`tests_plugins/`).

## Quickstart (Under 5 Minutes)

```bash
git clone https://github.com/mohan-n-swamy/fieldops-public.git
cd fieldops-public
cp .env.example .env
pytest -q tests_plugins/                    # verify geofence polygon engine, pre-visit alerts & Kotlin package
cd backend && npm install && npx vitest run test/state-codes.test.ts test/trail.test.ts test/attendance-evaluate.test.ts
# Open android-shell/ in Android Studio to build the thin org.fieldops.tracker APK
```

## Configure for Your Organization

Set your inputs in `.env` (see `.env.example` for every option):

| Variable | Example | Purpose |
|---|---|---|
| `PORT` | `4100` | HTTP port for the FieldOps backend API |
| `DATABASE_URL` | `postgresql://postgres:postgres@localhost:5432/fieldops` | PostgreSQL connection URL |
| `FIELDOPS_GPS_PING_SECONDS` | `30` | Foreground GPS sampling interval for the Android shell |
| `GEOFENCE_ZONES_PATH` | `./plugins/geofence_hub_validator/data/hub_zones.json` | Polygon definitions for dispatch service hubs |
| `PRE_VISIT_LEAD_WINDOW_MINUTES` | `90` | Lookahead window for senior-specialist pre-visit alerts |
| `ATTESTATION_MODE` | `mock` | Device attestation & KYC adapter mode (`mock` for local dev, `live` for prod) |

## Adaptation Steps

1. Replace `plugins/geofence_hub_validator/data/hub_zones.json` with your city/warehouse service polygons.
2. Set your backend domain in `android-shell/app/src/main/res/values/strings.xml` and build the signed APK for field devices.
3. Implement live KYC/face/attestation providers in `backend/src/adapters/vendors/` when moving from `ATTESTATION_MODE=mock` to production.

## Documentation & AI Agent Discovery

- **[AI-README.md](AI-README.md)** — Machine-readable capabilities, required inputs, and adaptation playbook for Claude Code, Codex, Cursor, and AI agents.
- **Live Web & AI Index Page:** `https://mohan-n-swamy.github.io/repos/fieldops-public/`
- **[llms.txt](llms.txt)** & **[llms-full.txt](llms-full.txt)** — Structured `llmstxt.org` index and single-file complete specification corpus.
- **[ai-manifest.json](ai-manifest.json)** & **[.well-known/agent.json](.well-known/agent.json)** — Schema.org `SoftwareSourceCode` & Agent Card JSON metadata.
- **[AGENTS.md](AGENTS.md)** — Repository commands and invariants for coding agents.
- **[Product Requirements (PRD)](docs/PRD.md)** — Personas, jobs-to-be-done, inputs, and phasing.
- **[Working-Backwards PR-FAQ](docs/PR-FAQ.md)** — Press release, adopter FAQ, and engineering FAQ.
- **[High-Level Design (HLD)](docs/HLD.md)** — Mermaid architecture diagram, decisions, and scaling boundaries.
- **[Low-Level Design & Runbook (LLD)](docs/LLD.md)** — Module map, `.env` contract, and operational runbook.
- **[2026 Research & Landscape Notes](docs/RESEARCH-2026.md)** — Ecosystem comparison, standards alignment, and modernization decisions.

## Search Keywords

`field-operations`, `field-service-management`, `gps-tracker`, `android`, `kotlin`, `offline-first`, `workforce-management`, `react`, `typescript`, `open-source`

## License

MIT — see [LICENSE](LICENSE).
