# 2026 Open-Source Field Force Management & GPS Architecture Research

Open-source field service stacks in 2026 typically force an awkward choice between heavyweight logistics platforms (Fleetbase, Odoo FSM) and standalone telematics servers (Traccar) while leaving mobile app maintenance split across large React Native / Flutter codebases that break on Android background-location policy updates.

`fieldops-public` demonstrates the **Thin-Native-Shell + Web-Core** pattern:
1. **7-File Pure-Kotlin Android Shell (`org.fieldops.tracker`):** Handles the *only* capability browsers cannot do reliably — persistent foreground GPS collection (`LocationTrailService`), boot recovery (`BootReceiver`), watchdog restarts, and offline SQLite store-and-forward (`TrailDatabase`).
2. **Instant-Deploy Web & TypeScript Backend (`web/`, `backend/`):** Keeps 95% of business workflows (onboarding, shift rosters, attendance evaluation, command-center live map, and day-ledger close) deployable in seconds without app-store gatekeeping.
3. **Zero-Cost Geospatial & Pre-Visit Plugins (`plugins/`):** Ray-cast point-in-polygon hub validation runs in pure Python over exported GeoJSON/KML polygons before hitting paid geocoding APIs.
