import { haversineKm } from '../lib/geo';

export type TrafficLevel = 'free' | 'moderate' | 'heavy' | 'severe';

export interface TrafficCorridorDef {
  id: string;
  name: string;
  start: [number, number];
  end: [number, number];
  baseCongestion: TrafficLevel;
  freeSpeedKmh: number;
}

/**
 * 10 major Bengaluru arterial corridors (fetched via OSRM once and cached in localStorage).
 * All speeds and congestion levels are explicitly simulated for POC demonstration.
 */
export const BENGALURU_TRAFFIC_CORRIDORS: TrafficCorridorDef[] = [
  {
    id: 'TR-100FT',
    name: 'Indiranagar 100ft Rd (sim)',
    start: [12.9796, 77.6406],
    end: [12.9602, 77.6416],
    baseCongestion: 'moderate',
    freeSpeedKmh: 38
  },
  {
    id: 'TR-OAR',
    name: 'Old Airport Rd — Domlur to Trinity (sim)',
    start: [12.9592, 77.6615],
    end: [12.9722, 77.6199],
    baseCongestion: 'heavy',
    freeSpeedKmh: 44
  },
  {
    id: 'TR-IRR',
    name: 'Inner Ring Rd — Domlur to Koramangala (sim)',
    start: [12.9566, 77.6428],
    end: [12.9336, 77.6248],
    baseCongestion: 'heavy',
    freeSpeedKmh: 46
  },
  {
    id: 'TR-SILK',
    name: 'Koramangala — Silk Board approach (sim)',
    start: [12.9352, 77.6245],
    end: [12.9175, 77.6236],
    baseCongestion: 'severe',
    freeSpeedKmh: 48
  },
  {
    id: 'TR-MG',
    name: 'MG Rd — Anil Kumble to Ulsoor (sim)',
    start: [12.9756, 77.6012],
    end: [12.9762, 77.6301],
    baseCongestion: 'free',
    freeSpeedKmh: 42
  },
  {
    id: 'TR-CMH',
    name: 'CMH Rd — Indiranagar Metro corridor (sim)',
    start: [12.9784, 77.6322],
    end: [12.9806, 77.6561],
    baseCongestion: 'moderate',
    freeSpeedKmh: 36
  },
  {
    id: 'TR-HOSUR',
    name: 'Hosur Rd — Dairy Circle to Koramangala (sim)',
    start: [12.9412, 77.6018],
    end: [12.9275, 77.6192],
    baseCongestion: 'heavy',
    freeSpeedKmh: 46
  },
  {
    id: 'TR-JAY',
    name: 'Jayanagar 4th Block — South End Circle (sim)',
    start: [12.9255, 77.5938],
    end: [12.9369, 77.5801],
    baseCongestion: 'free',
    freeSpeedKmh: 36
  },
  {
    id: 'TR-RICH',
    name: 'Richmond Rd — Residency corridor (sim)',
    start: [12.9661, 77.5988],
    end: [12.9672, 77.6194],
    baseCongestion: 'moderate',
    freeSpeedKmh: 40
  },
  {
    id: 'TR-SARJ',
    name: 'Sarjapur Main Rd — Sony Signal east (sim)',
    start: [12.9352, 77.6245],
    end: [12.9228, 77.6524],
    baseCongestion: 'moderate',
    freeSpeedKmh: 42
  }
];

export function resolveCorridorTraffic(
  base: TrafficLevel,
  trafficFactor: number,
  weatherFactor: number
): { level: TrafficLevel; speedFactor: number; label: string; color: string } {
  const baseScore =
    base === 'severe' ? 3 : base === 'heavy' ? 2 : base === 'moderate' ? 1 : 0;
  const shift =
    (trafficFactor >= 1.65 ? 2 : trafficFactor >= 1.3 ? 1 : 0) +
    (weatherFactor > 1.1 ? 1 : 0);
  const score = Math.min(3, baseScore + shift);

  if (score >= 3) {
    return { level: 'severe', speedFactor: 0.28, label: 'Severe jam', color: '#8c1d18' };
  }
  if (score === 2) {
    return { level: 'heavy', speedFactor: 0.48, label: 'Heavy traffic', color: '#d93025' };
  }
  if (score === 1) {
    return { level: 'moderate', speedFactor: 0.72, label: 'Slow traffic', color: '#f29900' };
  }
  return { level: 'free', speedFactor: 1.0, label: 'Free flow', color: '#188038' };
}

function pointToSegmentDistKm(
  lat: number,
  lng: number,
  a: [number, number],
  b: [number, number]
): number {
  const ax = a[1];
  const ay = a[0];
  const bx = b[1];
  const by = b[0];
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((lng - ax) * dx + (lat - ay) * dy) / len2));
  const pLat = ay + t * dy;
  const pLng = ax + t * dx;
  return haversineKm(lat, lng, pLat, pLng);
}

/**
 * Single source of truth for spatial simulated traffic at any geographic coordinate (lat, lng).
 * Used identically by route optimization (`routing.ts`), vehicle kinematics (`App.tsx`),
 * and map rendering (`LiveMap.tsx`) so displayed congestion always matches route choice and speed.
 */
export function spatialTrafficAtCoord(
  lat: number,
  lng: number,
  trafficFactor: number,
  weatherFactor: number
): { level: TrafficLevel; speedFactor: number; label: string; color: string } {
  // Check proximity to defined Bengaluru arterial traffic corridors (within ~240 m)
  let worstCorridorLevel: TrafficLevel | null = null;
  const rank: Record<TrafficLevel, number> = { free: 0, moderate: 1, heavy: 2, severe: 3 };

  for (const c of BENGALURU_TRAFFIC_CORRIDORS) {
    const distKm = pointToSegmentDistKm(lat, lng, c.start, c.end);
    if (distKm <= 0.24) {
      if (!worstCorridorLevel || rank[c.baseCongestion] > rank[worstCorridorLevel]) {
        worstCorridorLevel = c.baseCongestion;
      }
    }
  }

  if (worstCorridorLevel) {
    return resolveCorridorTraffic(worstCorridorLevel, trafficFactor, weatherFactor);
  }

  // Deterministic street-cell congestion (~300m grid) for non-corridor side streets (mostly clear/moderate)
  const cellLat = Math.round(lat * 350);
  const cellLng = Math.round(lng * 350);
  const hash = Math.abs((cellLat * 73856093) ^ (cellLng * 19349663)) % 10;
  const base: TrafficLevel = hash === 0 ? 'heavy' : hash <= 3 ? 'moderate' : 'free';
  return resolveCorridorTraffic(base, trafficFactor, weatherFactor);
}
