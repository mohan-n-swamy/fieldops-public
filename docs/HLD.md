# High-Level Design (HLD) — FieldOps — Unified Field Force Platform + Thin Android GPS Tracker

A mobile-first field force operations platform combining a TypeScript/Drizzle shift, attendance, command-center, and day-ledger backend + web app with a 7-file pure-Kotlin Android foreground GPS tracker (`org.fieldops.tracker`), a ray-cast point-in-polygon geofence hub validator, and an idempotent pre-visit customer alert engine.

## 1. System Topology

```mermaid
flowchart LR
    APK["Thin Kotlin APK (LocationTrailService)"] -->|"FIFO batch flush"| API["FieldOps TypeScript API"]
    SQLite["Android SQLite Offline Buffer"] <--> APK
    Web["Mobile Field Web + Ops Command Center"] --> API
    Geo["plugins/geofence_hub_validator"] --> API
    Pre["plugins/pre_visit_alerts"] --> API
    API --> PG["PostgreSQL Day-Ledger & Trails"]
```

## 2. Architectural Decisions and Rejected Alternatives

| Decision | Why It Holds | Rejected Alternative |
|---|---|---|
| Thin 7-file Kotlin APK + Mobile Web UI | Gives native OS foreground-service GPS reliability while keeping 95% of UI/workflow changes instant on the web. | Full native app duplicating every form and workflow |
| SQLite store-and-forward on device (`TrailDatabase.kt`) | Prevents trail gaps in elevators, basements, and rural dead zones. | Fire-and-forget HTTP location posts |
| Pure ray-cast polygon check over local hub JSON | Validates thousands of coordinates per second at $0 API cost before invoking external geocoders. | Per-order Google Maps Geocoding API calls on every poll |

## 3. Data Flow and Failure Boundaries

1. **Configuration Boundary:** Startup validates `.env` variables and declarative config schemas before accepting traffic or running scheduled jobs.
2. **Adapter Boundary:** External services (databases, chat channels, HRMS, warehouses, or LLM providers) sit behind explicit adapter modules so failures stay isolated and testable with local mocks.
3. **Observability and Audit:** State transitions and job executions emit structured logs and deterministic status records rather than mutating state silently.

## 4. Scaling Notes

- **1x to 10x load:** Single-node Docker Compose or process supervisor handles standard team workloads with indexed database queries and bounded worker concurrency.
- **First bottleneck at 10x+:** High-frequency webhook or batch ingestion queues; mitigate by separating the stateless HTTP receiver from background worker processes sharing Redis or PostgreSQL locks.
