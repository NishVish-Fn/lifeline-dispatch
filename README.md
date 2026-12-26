# LIFELINE Dispatch (POC)

Simulated emergency dispatch and routing web control room built on a free-tier stack with USWDS-inspired accessible design.

> **SIMULATION ONLY**: Never contact 112 or any real emergency service. All ambulances, police, fire/rescue units, volunteers, hospitals, and incidents are fictional demo data around Bengaluru.

## Current Milestone: Dashboard Preview for Approval
Before building all remaining screens and role views, this commit delivers:
- `DATA_CONTRACT.md` — Shared Firestore schema with the LIFELINE Android app, required app changes, and verified free-tier limits.
- `firestore.rules` — Single shared least-privilege security rules file (`user`, `dispatcher`, `backup_dispatcher`, `responder`, `hospital`).
- `scripts/seed-incidents.mjs` — Generates fictional Android `incidents` payloads matching the contract.
- Pure TypeScript core modules (`src/lib/triage.ts`, `src/lib/geo.ts`, `src/lib/recommend.ts`) with Vitest unit tests.
- Interactive **Dashboard** control room screen (`src/components/DashboardScreen.tsx`) with Bengaluru seed data, Leaflet + OpenStreetMap map, accuracy rings, plain-language "why this unit" explanations, human confirm/override/stand-down actions, hazard flags, and live audit bar.

## Commands
```bash
npm install
npm test
npm run build
npm run dev
npm run seed:incidents
```
