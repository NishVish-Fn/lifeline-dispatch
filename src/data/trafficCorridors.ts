export type TrafficLevel = 'free' | 'moderate' | 'heavy';

export interface TrafficCorridorDef {
  id: string;
  name: string;
  start: [number, number];
  end: [number, number];
  baseCongestion: TrafficLevel;
  freeSpeedKmh: number;
}

/**
 * Simulated Bengaluru arterial corridors (fetched via OSRM once and cached locally).
 * All speeds and congestion levels are explicitly simulated for POC demonstration.
 */
export const BENGALURU_TRAFFIC_CORRIDORS: TrafficCorridorDef[] = [
  {
    id: 'TR-100FT',
    name: 'Indiranagar 100ft Rd (sim)',
    start: [12.9784, 77.6408],
    end: [12.9612, 77.6416],
    baseCongestion: 'moderate',
    freeSpeedKmh: 38
  },
  {
    id: 'TR-IRR',
    name: 'Inner Ring Rd — Koramangala (sim)',
    start: [12.9566, 77.6428],
    end: [12.9336, 77.6248],
    baseCongestion: 'heavy',
    freeSpeedKmh: 45
  },
  {
    id: 'TR-MG',
    name: 'MG Rd — Trinity — Ulsoor (sim)',
    start: [12.9756, 77.6066],
    end: [12.9762, 77.6301],
    baseCongestion: 'free',
    freeSpeedKmh: 42
  },
  {
    id: 'TR-SILK',
    name: 'Koramangala — Silk Board approach (sim)',
    start: [12.9352, 77.6245],
    end: [12.9177, 77.6238],
    baseCongestion: 'heavy',
    freeSpeedKmh: 48
  }
];

export function resolveCorridorTraffic(
  base: TrafficLevel,
  trafficFactor: number,
  weatherFactor: number
): { level: TrafficLevel; speedFactor: number; label: string; color: string } {
  const severity =
    (base === 'heavy' ? 2 : base === 'moderate' ? 1 : 0) +
    (trafficFactor >= 1.65 ? 2 : trafficFactor >= 1.3 ? 1 : 0) +
    (weatherFactor > 1.1 ? 1 : 0);

  if (severity >= 2) {
    return { level: 'heavy', speedFactor: 0.42, label: 'Heavy jam', color: '#c62828' };
  }
  if (severity === 1) {
    return { level: 'moderate', speedFactor: 0.68, label: 'Slow traffic', color: '#d98200' };
  }
  return { level: 'free', speedFactor: 1.0, label: 'Clear flow', color: '#2e7d32' };
}

/**
 * Deterministic simulated per-segment traffic pattern along any road route polyline.
 */
export function segmentTrafficAtIndex(
  routeKey: string,
  segmentIndex: number,
  totalSegments: number,
  trafficFactor: number,
  weatherFactor: number
): { level: TrafficLevel; speedFactor: number; label: string; color: string } {
  // Simple stable hash from routeKey + bucketed segment index (~every 4 vertices shares traffic state)
  const bucket = Math.floor(segmentIndex / Math.max(1, Math.min(4, Math.ceil(totalSegments / 5))));
  let h = bucket * 31;
  for (let i = 0; i < routeKey.length; i++) {
    h = (h * 31 + routeKey.charCodeAt(i)) % 997;
  }
  const mod = h % 10;
  const base: TrafficLevel = mod < 3 ? 'heavy' : mod < 6 ? 'moderate' : 'free';
  return resolveCorridorTraffic(base, trafficFactor, weatherFactor);
}
