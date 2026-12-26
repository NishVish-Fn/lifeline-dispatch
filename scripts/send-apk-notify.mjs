/**
 * Standalone zero-account workaround script: sends a realistic com.lifeline.poc
 * crash webhook payload to the local Vite `/notify` relay (`http://127.0.0.1:5173/notify`).
 *
 * Usage: npm run simulate:notify
 */
const url = process.env.LIFELINE_NOTIFY_URL ?? 'http://127.0.0.1:5173/notify';
const now = Date.now();
const incidentId = `INC-CLI-${String(now).slice(-5)}`;

const payload = {
  incidentId,
  userId: 'cli-phone-workaround',
  displayName: 'CLI Simulated Rider',
  recipientUserIds: ['local-dispatcher'],
  score: 93,
  priority: 'CRITICAL',
  userResponse: 'NO_RESPONSE_AFTER_COUNTDOWN',
  deliveryStatus: 'ALERT_QUEUED',
  eventTimestampIso: new Date(now - 15_000).toISOString(),
  escalationTimestampIso: new Date(now).toISOString(),
  latitude: 12.9716,
  longitude: 77.5946,
  locationAccuracyMeters: 9.0,
  locationTimestampEpochMs: now - 2_000,
  reasonCodes: ['HIGH_G_IMPACT', 'SEVERE_JERK', 'GPS_SPEED_DROP_TO_STOP', 'SUSTAINED_STILLNESS_8S']
};

const resp = await fetch(url, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(payload)
});

const data = await resp.json();
console.log('POST', url, '->', resp.status, data);
