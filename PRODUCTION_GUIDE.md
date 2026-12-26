# LIFELINE Production Push Guide (100% Free Stack)

> **Safety Reminder:** Even when deployed publicly for live integration testing between your friend's Android app and this web control room, keep the permanent **SIMULATION** banner active and **never** connect to 112 or any real emergency service until full medical review, clinical sign-off, and official licensing are completed.

## 1. Shared Firebase Spark Project Setup (No Payment Card)
1. Create a free Firebase project (Spark plan — do not upgrade to Blaze).
2. Enable **Authentication → Email/Password** (and optionally Anonymous sign-in for POC citizen tests).
3. Enable **Cloud Firestore** in production mode.
4. Deploy the single shared rules file from this repo:
   ```bash
   npx firebase-tools login
   npx firebase-tools use <YOUR_FIREBASE_PROJECT_ID>
   npx firebase-tools deploy --only firestore:rules
   ```
5. Create staff user documents in Firestore `users/{uid}` (cannot be self-assigned by `firestore.rules`):
   - Dispatcher: `{ "uid": "<uid>", "displayName": "Meera Nair", "role": "dispatcher" }`
   - Responder: `{ "uid": "<uid>", "displayName": "Rakesh Kumar", "role": "responder", "unitId": "AMB-A1" }`
   - Hospital Staff: `{ "uid": "<uid>", "displayName": "Dr. Kavita", "role": "hospital", "hospitalId": "HOSP-DEMO-01" }`

## 2. Android App (`com.lifeline.poc`) Production Prep
Inspection of `app-standard-debug.apk` confirmed `google-services.json` was missing at build time (`"Firebase is not configured (google-services.json missing)"`). To push the Android app live:
1. In Firebase Console, add Android app with package name **`com.lifeline.poc`** and download `google-services.json`.
2. Place `google-services.json` into the Android repo's `app/` folder.
3. Set the deployed Cloudflare Worker URL (from Step 3 below) in the app's **Settings → Cloudflare Worker base URL** (`WORKER_BASE_URL`). The APK's `FcmWorkerAlertSender` calls `POST ${WORKER_BASE_URL}/notify`.
4. Build the release/signed APK:
   ```bash
   ./gradlew assembleStandardRelease
   ```

## 3. Cloudflare Worker Deployment (Free Plan: 100k req/day)
1. Authenticate and deploy the Worker:
   ```bash
   cd cloudflare
   npx wrangler login
   npx wrangler deploy
   ```
2. Note the deployed Worker URL, e.g. `https://lifeline-dispatch-worker.<your-subdomain>.workers.dev`.
3. Optionally restrict `ALLOWED_ORIGIN` in `cloudflare/wrangler.toml` to your Cloudflare Pages domain before final push.
4. Verify live health & APK `/notify` endpoint:
   ```bash
   curl https://lifeline-dispatch-worker.<your-subdomain>.workers.dev/health
   ```

## 4. Cloudflare Pages Web Control Room Deployment (Free Unlimited Static)
1. Copy `.env.example` to `.env.local` for local verification, or set the same environment variables in **Cloudflare Pages → Settings → Environment variables**:
   - `VITE_FIREBASE_API_KEY`
   - `VITE_FIREBASE_AUTH_DOMAIN`
   - `VITE_FIREBASE_PROJECT_ID`
   - `VITE_FIREBASE_APP_ID`
   - `VITE_WORKER_URL`
   - Optional `VITE_ORS_API_KEY`
2. Build and deploy:
   ```bash
   npm run build
   npx wrangler pages deploy dist --project-name lifeline-dispatch
   ```
3. Verify end-to-end:
   - Trigger `crash_like` or SOS in the Android app → verify incident appears live in Firestore `incidents` and on the Control Room dashboard map.
   - Confirm dispatch in the web control room → verify atomic write to `dispatches`, `units`, `hospitals`, and `auditLog`.
