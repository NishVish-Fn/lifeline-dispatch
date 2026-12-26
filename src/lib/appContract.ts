import type { AppIncident, AppIncidentState, AppUserResponse } from '../types/domain';

/**
 * Exact raw payload shape emitted by `com.lifeline.poc` (app-standard-debug.apk)
 * to Firestore `incidents/{incidentId}` and Cloudflare Worker `POST /notify`.
 */
export interface RawApkIncidentPayload {
  incidentId: string;
  userId?: string;
  displayName?: string;
  eventTimestamp?: number;
  eventTimestampIso?: string;
  escalationTimestamp?: number | null;
  escalationTimestampIso?: string | null;
  latitude: number | null;
  longitude: number | null;
  locationAccuracyMeters: number | null;
  locationTimestamp?: number | null;
  locationTimestampEpochMs?: number | null;
  priority: string;
  score: number;
  userResponse: string;
  deliveryStatus: string;
  state: string;
  reasonCodes?: string[];
  reasonCodesCsv?: string;
  configVersion?: string;
}

export function normalizeUserResponse(raw: string): AppUserResponse {
  const up = (raw || '').toUpperCase();
  if (up === 'HELP' || up === 'USER_I_NEED_HELP_P0') return 'HELP';
  if (up === 'SAFE' || up === 'CANCELLED_SAFE') return 'SAFE';
  if (up === 'NO_RESPONSE' || up === 'NO_RESPONSE_AFTER_COUNTDOWN') return 'NO_RESPONSE';
  if (up === 'CANCELLED') return 'CANCELLED';
  return 'PENDING';
}

export function normalizeIncidentState(raw: string, userResponse: AppUserResponse): AppIncidentState {
  if (userResponse === 'SAFE' || userResponse === 'CANCELLED') return 'CANCELLED';
  const up = (raw || '').toUpperCase();
  if (up === 'RESOLVED') return 'RESOLVED';
  if (up === 'CANCELLED') return 'CANCELLED';
  if (up === 'PENDING') return 'PENDING';
  // APK active escalated states: ESCALATING, ALERT_QUEUED, ALERT_SENT, DELIVERY_FAILED, OPEN, ACKNOWLEDGED
  return 'ESCALATED';
}

function parseTimestampMs(epoch?: number | null, iso?: string | null, fallback = Date.now()): number {
  if (typeof epoch === 'number' && Number.isFinite(epoch) && epoch > 0) return epoch;
  if (typeof iso === 'string' && iso.trim()) {
    const parsed = Date.parse(iso);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return fallback;
}

/**
 * Normalizes either the web contract or the exact Android APK Firestore/Worker payload
 * into the canonical `AppIncident` model without mutating the source document.
 */
export function normalizeAppIncident(raw: RawApkIncidentPayload, nowMs = Date.now()): AppIncident {
  const userResponse = normalizeUserResponse(raw.userResponse);
  const state = normalizeIncidentState(raw.state, userResponse);
  const eventTimestamp = parseTimestampMs(raw.eventTimestamp, raw.eventTimestampIso, nowMs);
  const escalationTimestamp =
    raw.escalationTimestamp !== undefined && raw.escalationTimestamp !== null
      ? raw.escalationTimestamp
      : raw.escalationTimestampIso
        ? parseTimestampMs(null, raw.escalationTimestampIso, nowMs)
        : null;
  const locationTimestamp =
    raw.latitude === null || raw.longitude === null
      ? null
      : parseTimestampMs(raw.locationTimestamp ?? raw.locationTimestampEpochMs, null, eventTimestamp);

  return {
    incidentId: raw.incidentId,
    userId: raw.userId ?? 'apk-user',
    displayName: raw.displayName ?? 'LIFELINE App User',
    eventTimestamp,
    escalationTimestamp,
    latitude: raw.latitude ?? null,
    longitude: raw.longitude ?? null,
    locationAccuracyMeters: raw.latitude === null ? null : (raw.locationAccuracyMeters ?? null),
    locationTimestamp,
    priority: raw.priority || (raw.score >= 80 ? 'CRITICAL' : 'MEDIUM'),
    score: Number(raw.score ?? 0),
    userResponse,
    deliveryStatus: raw.deliveryStatus || 'ALERT_QUEUED',
    state
  };
}
