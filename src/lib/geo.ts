import type { RouteEstimate } from '../types/domain';

const EARTH_RADIUS_KM = 6371;
export const FRESH_LOCATION_MAX_SECONDS = 120;
export const GOOD_ACCURACY_MAX_METERS = 50;
export const STALE_READINESS_MAX_MINUTES = 30;

// Approximate Bengaluru service area bounding box (POC)
export const BENGALURU_BOUNDS = {
  minLat: 12.78,
  maxLat: 13.18,
  minLng: 77.42,
  maxLng: 77.82
};

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function isWithinServiceArea(lat: number, lng: number): boolean {
  return (
    lat >= BENGALURU_BOUNDS.minLat &&
    lat <= BENGALURU_BOUNDS.maxLat &&
    lng >= BENGALURU_BOUNDS.minLng &&
    lng <= BENGALURU_BOUNDS.maxLng
  );
}

export interface LocationTrust {
  status: 'fresh' | 'stale' | 'inaccurate' | 'missing';
  label: string;
  ageSeconds: number | null;
  accuracyMeters: number | null;
  warning: string | null;
}

export function evaluateLocationTrust(
  latitude: number | null,
  longitude: number | null,
  locationAccuracyMeters: number | null,
  locationTimestamp: number | null,
  nowMs: number
): LocationTrust {
  if (latitude === null || longitude === null || locationTimestamp === null) {
    return {
      status: 'missing',
      label: 'No location',
      ageSeconds: null,
      accuracyMeters: null,
      warning: 'Do not invent coordinates. Prompt a voice call to the user and emergency contacts.'
    };
  }

  const ageSeconds = Math.max(0, Math.round((nowMs - locationTimestamp) / 1000));
  const accuracy = locationAccuracyMeters ?? null;

  if (ageSeconds > FRESH_LOCATION_MAX_SECONDS) {
    return {
      status: 'stale',
      label: `Stale (${formatAge(ageSeconds)})`,
      ageSeconds,
      accuracyMeters: accuracy,
      warning: `Position is ${formatAge(ageSeconds)} old. Do not display as an exact live location.`
    };
  }

  if (accuracy !== null && accuracy > GOOD_ACCURACY_MAX_METERS) {
    return {
      status: 'inaccurate',
      label: `Low accuracy (±${Math.round(accuracy)} m)`,
      ageSeconds,
      accuracyMeters: accuracy,
      warning: `GPS error circle is ±${Math.round(accuracy)} m. Verify exact landmark with caller.`
    };
  }

  return {
    status: 'fresh',
    label: accuracy !== null ? `Fresh (±${Math.round(accuracy)} m)` : 'Fresh',
    ageSeconds,
    accuracyMeters: accuracy,
    warning: null
  };
}

export function formatAge(seconds: number): string {
  if (seconds < 60) return `${seconds} s`;
  const mins = Math.floor(seconds / 60);
  if (mins < 60) return `${mins} min ${seconds % 60} s`;
  const hours = Math.floor(mins / 60);
  return `${hours} h ${mins % 60} min`;
}

export function formatTimerMMSS(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

/**
 * Fallback straight-line route estimate with road detour factor and traffic multiplier.
 * Always explicitly labelled as straight-line-fallback.
 */
export function estimateStraightLineRoute(
  fromLat: number,
  fromLng: number,
  toLat: number,
  toLng: number,
  trafficFactor = 1.0,
  weatherFactor = 1.0
): RouteEstimate {
  const straightKm = haversineKm(fromLat, fromLng, toLat, toLng);
  // 1.32× urban road detour approximation for Bengaluru street grid
  const estimatedRoadKm = Number((straightKm * 1.32).toFixed(2));
  const avgSpeedKmh = 28;
  const etaMinutes = Number(
    Math.max(0.8, ((estimatedRoadKm / avgSpeedKmh) * 60) * trafficFactor * weatherFactor).toFixed(1)
  );
  // Midpoint slight offset so lines look clean on demo map without pretending to be turn-by-turn
  return {
    distanceKm: estimatedRoadKm,
    etaMinutes,
    source: 'straight-line-fallback',
    coordinates: [
      [fromLat, fromLng],
      [toLat, toLng]
    ],
    note: 'Straight-line estimate (1.32× urban road factor; routing service fallback).'
  };
}
