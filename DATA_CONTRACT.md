# LIFELINE Dispatch — Shared Data Contract & APK Inspection Findings

> **SIMULATION POC NOTICE**: This project never contacts 112 or any real emergency service. All units, hospitals, and incidents are fictional demo data around Bengaluru. Sensor detection is a suspected accident, **not proof of injury**.

## 1. Free-Stack Architecture & Verified Limits

| Component | Service | Free Plan / Policy Limits (Verified Dec 2026) | Notes |
|---|---|---|---|
| Hosting | Cloudflare Pages | Static assets: free & unlimited | No payment card required |
| Dispatch API / Worker | Cloudflare Workers | 100,000 req/day pooled across account, 10 ms CPU/invocation, 50 subrequests | Resets 00:00 UTC |
| Auth & Realtime DB | Firebase Spark (Auth, Firestore) | Free Spark quota only; no Cloud Functions | Shared with LIFELINE Android app |
| Map Tiles | OpenStreetMap (`tile.openstreetmap.org/{z}/{x}/{y}.png`) | Attribution required; valid `Referer`; respect HTTP caching; no bulk download/prefetch | Keep `<meta name="referrer" content="strict-origin-when-cross-origin">` |
| Routing (Primary) | OSRM (`router.project-osrm.org`) or openrouteservice | OSRM demo `<= 1` req/s (POC only, no SLA); ORS free `2,000` req/day, `40`/min | Cached in `localStorage` + straight-line fallback |

## 2. Exact Findings from `app-standard-debug.apk` (`com.lifeline.poc`)
Inspecting the compiled Android debug APK revealed the following exact runtime details:

1. **`google-services.json` is NOT yet bundled in `app-standard-debug.apk`:**
   - The APK logs `"Firebase is not configured (google-services.json missing). Incident saved locally."` and does not contain `google_app_id` in `resources.arsc`.
   - Adding `google-services.json` from the shared Firebase Spark project and rebuilding the APK enables live Firestore sync.
2. **Cloudflare Worker endpoint (`FcmWorkerAlertSender.kt`):**
   - The app reads `WORKER_BASE_URL` (configurable in the app's **Settings → Cloudflare Worker base URL**) and sends `POST ${WORKER_BASE_URL}/notify` with JSON fields:
     `incidentId`, `recipientUserIds`, `score`, `priority`, `userResponse`, `deliveryStatus`, `eventTimestampIso`, `escalationTimestampIso`, `locationAccuracyMeters`, `locationTimestampEpochMs`, `latitude`, `longitude`, `reasonCodes`.
   - Our `cloudflare/worker.ts` now implements `POST /notify` and `POST /api/incidents` + `GET /api/incidents` directly matching this schema!
3. **Field name & enum differences handled by `normalizeAppIncident()` (`src/lib/appContract.ts`) & `firestore.rules`:**
   - **Timestamps:** APK sends ISO-8601 strings `eventTimestampIso` & `escalationTimestampIso`, and `locationTimestampEpochMs` (epoch ms), instead of numeric `eventTimestamp` / `escalationTimestamp` / `locationTimestamp`.
   - **`userResponse` enums:** APK also emits `'USER_I_NEED_HELP_P0'`, `'NO_RESPONSE_AFTER_COUNTDOWN'`, `'CANCELLED_SAFE'`.
   - **`state` enums:** APK emits `'ESCALATING'`, `'ALERT_QUEUED'`, `'ALERT_SENT'`, `'DELIVERY_FAILED'`, `'OPEN'`, `'ACKNOWLEDGED'`, `'RESOLVED'`.
   - Both `firestore.rules` and `normalizeAppIncident()` now accept **both** the canonical names and the exact APK names seamlessly!
4. **Sensor detection traces (`assets/synthetic/*.csv`):**
   - 8 synthetic 50 Hz CSV recordings (`crash_like.csv`, `hard_braking.csv`, `holder_removal.csv`, `phone_drop.csv`, `pothole.csv`, `sharp_turn.csv`, `smooth_ride.csv`, `speed_breaker.csv`) are bundled inside the APK with columns: `timestamp,ax,ay,az,gx,gy,gz,lat,lon,speed,accuracy,label,device,placement,session`.
   - `src/lib/crashDetector.ts` mirrors this Stage-A + Stage-B physics scoring pipeline and is verified across all 8 CSV traces in `src/lib/__tests__/apkCrashDetector.test.ts`.

## 3. Shared Firestore Collections

### 3.1 `incidents` (App-Owned — READ ONLY for Dispatch Web)
The dispatch website **MUST NOT overwrite app fields**.

| Field | Type | Description |
|---|---|---|
| `incidentId` | `string` | Unique document ID |
| `userId` | `string` | Firebase Auth UID of reporting user |
| `displayName` | `string?` | Reporter display name (optional in APK) |
| `eventTimestamp` / `eventTimestampIso` | `number \| string` | When sensor detected suspected impact |
| `escalationTimestamp` / `escalationTimestampIso` | `number \| string \| null` | When countdown escalated |
| `latitude` | `number \| null` | WGS84 latitude (null if unavailable — never invent!) |
| `longitude` | `number \| null` | WGS84 longitude (null if unavailable — never invent!) |
| `locationAccuracyMeters` | `number \| null` | GPS horizontal accuracy radius in metres |
| `locationTimestamp` / `locationTimestampEpochMs` | `number \| null` | Timestamp of the location fix |
| `priority` | `string` | App-assigned priority label |
| `score` | `number` | Sensor crash confidence score (0–100) |
| `userResponse` | `string` | `HELP` / `USER_I_NEED_HELP_P0` / `NO_RESPONSE` / `NO_RESPONSE_AFTER_COUNTDOWN` / `SAFE` / `CANCELLED_SAFE` / `PENDING` |
| `deliveryStatus` | `string` | Network delivery status reported by app |
| `state` | `string` | App lifecycle state (`ESCALATING`, `ALERT_QUEUED`, `ALERT_SENT`, `DELIVERY_FAILED`, `OPEN`, `ACKNOWLEDGED`, `RESOLVED`, etc.) |
| `reasonCodes` | `string[]?` | Stage-A/B detection reason tags |

### 3.2 `dispatches`, `units`, `hospitals`, `auditLog`, `users`
- `dispatches/{incidentId}` — Dispatch-owned workflow record, assignments, triage overrides, hospital offers, and monotonic `version`.
- `units/{unitId}` — Simulated emergency fleet status & GPS.
- `hospitals/{hospitalId}` — Simulated trauma readiness, beds, and accepting state.
- `auditLog/{logId}` — Append-only decision trail.
- `users/{uid}` — Role registry (`user`, `dispatcher`, `backup_dispatcher`, `responder`, `hospital`).

## 4. Remaining Changes Recommended in the LIFELINE Android App Before Production
1. **Add `google-services.json`:** Place your shared Firebase Spark project's `google-services.json` into `app/google-services.json` and rebuild a signed release APK.
2. **Set `WORKER_BASE_URL`:** Configure the deployed Cloudflare Worker URL in `BuildConfig` or Settings so `FcmWorkerAlertSender` pushes to `POST /notify`.
3. **Always attach `displayName` & `userId` on `incidents/{incidentId}`:** Ensure Firestore writes include `userId = auth.currentUser.uid` to satisfy `firestore.rules`.
4. **Do not emit `0, 0` coordinates:** Continue passing `null` when GPS fix is absent.
5. **Preserve document on post-escalation "I'm safe":** Update `userResponse = "CANCELLED_SAFE"` / `state = "RESOLVED"` rather than deleting the Firestore doc so dispatch stands down units and releases beds cleanly.
