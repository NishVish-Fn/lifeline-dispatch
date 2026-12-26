# LIFELINE Dispatch — Shared Data Contract & Architecture

> **SIMULATION POC NOTICE**: This project never contacts 112 or any real emergency service. All units, hospitals, and incidents are fictional demo data around Bengaluru. Sensor detection is a suspected accident, **not proof of injury**.

## 1. Free-Stack Architecture & Verified Limits

| Component | Service | Free Plan / Policy Limits (Verified Dec 2026) | Notes |
|---|---|---|---|
| Hosting | Cloudflare Pages | Static assets: free & unlimited | No payment card required |
| Dispatch API / Worker | Cloudflare Workers | 100,000 req/day pooled across account, 10 ms CPU/invocation, 50 subrequests | Resets 00:00 UTC |
| Auth & Realtime DB | Firebase Spark (Auth, Firestore) | Free Spark quota only; no Cloud Functions | Shared with LIFELINE Android app |
| Map Tiles | OpenStreetMap (`tile.openstreetmap.org/{z}/{x}/{y}.png`) | Attribution required; valid `Referer`; respect HTTP caching; no bulk download/prefetch | Keep `<meta name="referrer" content="strict-origin-when-cross-origin">` |
| Routing (Primary) | openrouteservice Standard (free) | 2,000 directions req/day, 40 req/min | Cache aggressively in memory / localStorage / Worker cache |
| Routing (Demo Alt) | OSRM public demo (`router.project-osrm.org`) | Testing/demo only, <= 1 req/s, no SLA, no production use | Never rely on for live SLA |
| Routing (Fallback) | Straight-line estimate (Haversine) | Unlimited (local) | **Always labelled** as `Straight-line estimate (fallback)` |

## 2. Shared Firestore Collections

### 2.1 `incidents` (App-Owned — READ ONLY for Dispatch Web)
The dispatch website **MUST NOT overwrite app fields**.

| Field | Type | Description |
|---|---|---|
| `incidentId` | `string` | Unique document ID |
| `userId` | `string` | Firebase Auth UID of reporting user |
| `displayName` | `string` | Reporter display name (redacted in restricted role views) |
| `eventTimestamp` | `number` (epoch ms) | When sensor detected suspected impact |
| `escalationTimestamp` | `number \| null` | When countdown escalated, if applicable |
| `latitude` | `number \| null` | WGS84 latitude (null if unavailable — never invent!) |
| `longitude` | `number \| null` | WGS84 longitude (null if unavailable — never invent!) |
| `locationAccuracyMeters` | `number \| null` | GPS horizontal accuracy radius in metres |
| `locationTimestamp` | `number \| null` | Timestamp of the location fix (separate from event time!) |
| `priority` | `string` | App-assigned priority label |
| `score` | `number` | Sensor crash confidence score (0–100) |
| `userResponse` | `'HELP' \| 'SAFE' \| 'NO_RESPONSE' \| 'CANCELLED' \| 'PENDING'` | User prompt response |
| `deliveryStatus` | `string` | Network delivery status reported by app |
| `state` | `'PENDING' \| 'ESCALATED' \| 'CANCELLED' \| 'RESOLVED'` | App incident lifecycle state |

### 2.2 `dispatches` (Dispatch-Owned)
Document ID matches `incidentId` for idempotency. Contains:
- `incidentId`, `dispatchLevel` (`D1` | `D2` | `D3`), `levelSource` (`SENSOR` | `RESPONDER_TRIAGE` | `DISPATCHER_OVERRIDE`)
- `status` (`PENDING_APP` | `AWAITING_CONFIRMATION` | `DISPATCHED` | `EN_ROUTE` | `ON_SCENE` | `TRANSPORTING` | `HANDED_OVER` | `CANCELLED` | `SAFE_RELEASED` | `QUEUED_NO_UNITS` | `OUTSIDE_SERVICE_AREA`)
- `assignedUnits` (unitId, role, assignmentStatus, assignedAt, etaSeconds, etaSource)
- `recommendedHospitalId`, `hospitalReservationStatus`, `hospitalOffers`, `preArrivalAlert`
- `patients` (array for multi-patient triage & individual hospital assignment)
- `triageAnswers` (with `'unknown'` allowed; unknown never lowers priority)
- `hazards` (`fire`, `entrapment`, `hazard`)
- `duplicateOf` (only set after dispatcher confirmation)
- `confirmation` (`confirmedBy`, `confirmedAt`, `overridden`, `overrideReason`, `notes`)
- `escalationAlert30s` (timestamp, backupDispatcherNotified)
- `version` (monotonic integer for optimistic concurrency / transactions)

### 2.3 `units` (Dispatch & Responder-Owned)
Fields: `unitId`, `callSign`, `type` (`AMBULANCE_ALS` | `AMBULANCE_BLS` | `POLICE` | `FIRE_RESCUE` | `VOLUNTEER`), `capabilities`, `latitude`, `longitude`, `locationUpdatedAt`, `status` (`available` | `assigned` | `en_route` | `on_scene` | `transporting` | `offline`), `activeIncidentId`, `assignedResponderUid`, `homeZone`, `fictional: true`.

### 2.4 `hospitals` (Dispatch & Hospital Staff-Owned)
Fields: `hospitalId`, `name` (clearly fictional `(Demo)` suffix), `latitude`, `longitude`, `traumaLevel` (`L1` | `L2` | `L3` | `CLINIC`), `emergencyBeds`, `reservedEmergencyBeds`, `icuBeds`, `ventilators`, `hasNeurosurgery`, `hasOrthopaedics`, `hasCT`, `hasBlood`, `hasSurgery`, `canResuscitate`, `accepting`, `readinessUpdatedAt` (> 30 min = unconfirmed), `fictional: true`.

### 2.5 `auditLog` (Append-Only)
Immutable log written inside the same transaction as every dispatch decision:
- `logId`, `timestamp`, `actorUid`, `actorRole`, `actorName`, `action`, `incidentId`, `inputs` (snapshot of scores/ETAs/accuracy/rules), `reason`, `previousState`, `newState`.

### 2.6 `users` (Role Assignments)
Fields: `uid`, `displayName`, `role` (`user` | `dispatcher` | `backup_dispatcher` | `responder` | `hospital`), `unitId?`, `hospitalId?`.

## 3. Changes Needed in the LIFELINE Android App
1. **Role separation**: Assign custom claim or `users/{uid}.role = 'user'` on account creation so rules can distinguish citizens from dispatchers, responders, and hospital staff.
2. **Do not emit fake coordinates**: When GPS is unavailable, write `latitude: null, longitude: null, locationAccuracyMeters: null, locationTimestamp: null`. Never substitute `0, 0`.
3. **Separate timestamps**: Keep `eventTimestamp` distinct from `locationTimestamp` so dispatch can flag stale fixes accurately.
4. **Preserve `deliveryStatus` and `userResponse` enums**: Stick strictly to `'HELP' | 'SAFE' | 'NO_RESPONSE' | 'CANCELLED' | 'PENDING'`.
5. **Authentication required**: Require signed-in Firebase Auth (`request.auth != null`) before writing to `incidents`.
6. **Client rate limiting & duplicate safety**: Use a deterministic `incidentId` per detection event (idempotent retries) and enforce a minimum cooldown between user-initiated SOS submissions.
7. **Post-escalation updates**: When a user taps "I'm safe" after escalation, update only `userResponse: 'SAFE'` and `state: 'CANCELLED'`; do **not** delete the incident document so dispatch can confirm stand-down and release beds/units.
8. **Optional volunteer consent**: If supporting D1 consenting volunteers, store opt-in flag in `users/{uid}.volunteerConsent` with timestamp.

## 4. Patient-Case & Limited-Hospital Rule Notes
- Patient-case priority routing rules and scene safety/first-aid checklists are **demo rules pending medical review**.
- First-aid checklists must only be populated from a recognised published source approved by the project owner, with citations and a `Needs medical review` banner. No AI-authored medical advice.
