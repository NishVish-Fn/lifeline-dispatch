# LIFELINE Dispatch (POC)

Simulated emergency dispatch and routing web control room built on a free-tier stack with USWDS-inspired accessible design.

> **SIMULATION ONLY**: Never contact 112 or any real emergency service. All ambulances, police, fire/rescue units, volunteers, hospitals, and incidents are fictional demo data around Bengaluru.

## What Is Built
- **Shared Contract & Security Rules:** `DATA_CONTRACT.md`, `firestore.rules`, `scripts/seed-incidents.mjs`.
- **Pure Tested TypeScript Core (`src/lib/`):**
  - `triage.ts` — Sensor triage table + patient-case priority routing rules (demo rules pending medical review; unknown never lowers priority; hazard escalation).
  - `geo.ts` — Haversine distance, service-area check, location freshness/accuracy guard, straight-line fallback labelled explicitly.
  - `routing.ts` — OSRM demo (<=1 req/s rate guard + cache) / optional openrouteservice adapter / straight-line fallback + anti-flap hysteresis.
  - `recommend.ts` — Single-incident recommendation, `"why this unit"`, duplicate detection (100 m / 2 min), road closure detour, limited-hospital fallbacks.
  - `hungarian.ts` — True rectangular Hungarian (Munkres) algorithm, waiting-time weight escalation, strict diversion policy (never diverts `transporting` units).
  - `transactions.ts` — Idempotent optimistic-concurrency dispatch & atomic bed-reservation transactions (prevents double assignment) + sliding-window rate limiter.
  - `hospitalWorkflow.ts` — 60 s pre-arrival offer cascade, multi-patient bed splitting, responder failure reassignment keeping 1 active assignment.
  - `simulation.ts` — Moving-unit step interpolation & junction priority resolver (level, then arrival time).
  - `benchmark.ts` — Reproducible Hungarian vs. Nearest-Unit FCFS benchmark (honestly reports ties and where FCFS wins).
  - `scenarios.ts` — Built-in presets for core, clinical, limited-hospital, and extreme cases.
- **Role-Based Screens (one website, one URL):**
  - `LoginScreen` (role switcher & least-privilege preview; optional Firebase Spark env detection)
  - `DashboardScreen` (3-pane control room, live Leaflet + OSM map, GPS accuracy circles, confirm/override/stand-down)
  - `QueueScreen` (effective waiting weights, Hungarian batch planner, duplicate merge confirmation, multi-patient split)
  - `UnitsScreen` (fleet management, GPS refresh, breakdown/reassign, add fictional unit)
  - `HospitalsScreen` (editable trauma readiness, >30 min unconfirmed warnings, 60 s pre-arrival alert inbox; restricted staff view)
  - `TimelineScreen` (filterable immutable audit log + JSON export)
  - `SimulatorScreen` (all built-in scenario presets, live movement sim Play/Pause/Step, routing outage & DB-offline toggles, rate-limit test, junction conflict tool)
  - `MetricsScreen` (live KPIs + interactive Hungarian vs. FCFS benchmark)
  - `ResponderView` (mobile large-button triage with Unknown, 30 s accept/decline, offline queue & sync, placeholder for owner-approved published first-aid checklist)
- **Cloudflare Workers free-tier entry point:** `cloudflare/worker.ts` + `cloudflare/wrangler.toml`.

## Commands
```bash
npm install
npm test
npm run build
npm run dev          # Starts Vite control room + /health & /notify relay on 0.0.0.0:5173
npm run seed:incidents
```

## Debugging with Phone / Android APK
- Companion Android source repository: https://github.com/NishVish-Fn/lifeline-android
- Built-in phone simulator in browser: open `http://localhost:5173/?mode=phone`
- Over USB with Android Studio / `adb`:
  ```bash
  adb reverse tcp:5173 tcp:5173
  ```
  Then point the Android app (`http://127.0.0.1:5173` for USB, or `http://<PC_LAN_IP>:5173` for Wi-Fi) at the running Vite dev server.
- Zero-account local endpoints in `vite.config.ts` and `cloudflare/worker.ts`: `GET /health`, `POST /notify`, `GET /api/incidents`.
