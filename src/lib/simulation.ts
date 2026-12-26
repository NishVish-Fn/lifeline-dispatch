import type { DispatchLevel, DispatchUnit } from '../types/domain';
import { haversineKm } from './geo';

export interface JunctionConflictEvent {
  unitA: string;
  unitB: string;
  levelA: DispatchLevel;
  levelB: DispatchLevel;
  arrivalA: number;
  arrivalB: number;
  proceedFirst: string;
  reason: string;
}

const RANK: Record<DispatchLevel, number> = { D1: 3, D2: 2, D3: 1 };

/**
 * Simulates junction priority resolution: higher dispatch level proceeds first,
 * breaking ties by earlier arrival time.
 */
export function resolveJunctionConflict(
  unitA: string,
  levelA: DispatchLevel,
  arrivalA: number,
  unitB: string,
  levelB: DispatchLevel,
  arrivalB: number
): JunctionConflictEvent {
  if (RANK[levelA] !== RANK[levelB]) {
    const first = RANK[levelA] > RANK[levelB] ? unitA : unitB;
    return {
      unitA,
      unitB,
      levelA,
      levelB,
      arrivalA,
      arrivalB,
      proceedFirst: first,
      reason: `Priority level rule: ${RANK[levelA] > RANK[levelB] ? levelA : levelB} proceeds ahead of ${RANK[levelA] > RANK[levelB] ? levelB : levelA}.`
    };
  }
  const first = arrivalA <= arrivalB ? unitA : unitB;
  return {
    unitA,
    unitB,
    levelA,
    levelB,
    arrivalA,
    arrivalB,
    proceedFirst: first,
    reason: `Same dispatch level (${levelA}); earlier arrival (${Math.min(arrivalA, arrivalB)} s) proceeds first.`
  };
}

/**
 * Advances a moving unit slightly toward its destination (straight-line fallback).
 */
export function moveUnitToward(
  unit: DispatchUnit,
  targetLat: number,
  targetLng: number,
  stepDegrees = 0.0028,
  nowMs = Date.now()
): { unit: DispatchUnit; arrived: boolean } {
  const dLat = targetLat - unit.latitude;
  const dLng = targetLng - unit.longitude;
  const dist = Math.hypot(dLat, dLng);
  if (dist <= stepDegrees) {
    return {
      unit: { ...unit, latitude: targetLat, longitude: targetLng, locationUpdatedAt: nowMs },
      arrived: true
    };
  }
  const ratio = stepDegrees / dist;
  return {
    unit: {
      ...unit,
      latitude: Number((unit.latitude + dLat * ratio).toFixed(5)),
      longitude: Number((unit.longitude + dLng * ratio).toFixed(5)),
      locationUpdatedAt: nowMs
    },
    arrived: false
  };
}

/**
 * Computes cumulative distance (km) for each vertex along a polyline.
 */
export function computePolylineDistancesKm(coords: Array<[number, number]>): number[] {
  const cum: number[] = [0];
  for (let i = 1; i < coords.length; i++) {
    cum.push(cum[i - 1] + haversineKm(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]));
  }
  return cum;
}

/**
 * Computes compass bearing (degrees 0–360) from point A to point B.
 */
export function bearingDegrees(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLng = toRad(lng2 - lng1);
  const y = Math.sin(dLng) * Math.cos(toRad(lat2));
  const x =
    Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
    Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(dLng);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/**
 * Moves a unit smoothly along a real road polyline by `stepKm`, computing exact interpolated
 * position, heading bearing, remaining coordinates, and whether the unit slowed for a sharp turn.
 */
export function moveAlongPolyline(
  coords: Array<[number, number]>,
  currentDistKm: number,
  baseStepKm: number
): {
  lat: number;
  lng: number;
  headingDeg: number;
  distanceKm: number;
  totalKm: number;
  arrived: boolean;
  segmentIndex: number;
  slowedForTurn: boolean;
} {
  if (coords.length === 0) {
    return {
      lat: 0,
      lng: 0,
      headingDeg: 0,
      distanceKm: 0,
      totalKm: 0,
      arrived: true,
      segmentIndex: 0,
      slowedForTurn: false
    };
  }
  if (coords.length === 1) {
    return {
      lat: coords[0][0],
      lng: coords[0][1],
      headingDeg: 0,
      distanceKm: 0,
      totalKm: 0,
      arrived: true,
      segmentIndex: 0,
      slowedForTurn: false
    };
  }

  const cum = computePolylineDistancesKm(coords);
  const totalKm = cum[cum.length - 1];

  // Slow down slightly at sharp turns / intersections to mimic real traffic flow
  let curSeg = 0;
  for (let i = 0; i < cum.length - 1; i++) {
    if (currentDistKm >= cum[i] && currentDistKm <= cum[i + 1]) {
      curSeg = i;
      break;
    }
  }
  let slowedForTurn = false;
  if (curSeg + 2 < coords.length) {
    const b1 = bearingDegrees(coords[curSeg][0], coords[curSeg][1], coords[curSeg + 1][0], coords[curSeg + 1][1]);
    const b2 = bearingDegrees(
      coords[curSeg + 1][0],
      coords[curSeg + 1][1],
      coords[curSeg + 2][0],
      coords[curSeg + 2][1]
    );
    const diff = Math.abs(((b2 - b1 + 540) % 360) - 180);
    if (diff > 28) slowedForTurn = true;
  }

  const effectiveStep = slowedForTurn ? baseStepKm * 0.55 : baseStepKm;
  const nextDist = Math.min(totalKm, currentDistKm + effectiveStep);
  const arrived = nextDist >= totalKm - 0.002;

  let segIdx = coords.length - 2;
  for (let i = 0; i < cum.length - 1; i++) {
    if (nextDist <= cum[i + 1]) {
      segIdx = i;
      break;
    }
  }

  const segStart = cum[segIdx];
  const segLen = Math.max(1e-9, cum[segIdx + 1] - segStart);
  const t = Math.max(0, Math.min(1, (nextDist - segStart) / segLen));

  const a = coords[segIdx];
  const b = coords[segIdx + 1];
  const lat = Number((a[0] + (b[0] - a[0]) * t).toFixed(6));
  const lng = Number((a[1] + (b[1] - a[1]) * t).toFixed(6));
  const headingDeg = bearingDegrees(a[0], a[1], b[0], b[1]);

  return {
    lat,
    lng,
    headingDeg,
    distanceKm: nextDist,
    totalKm,
    arrived,
    segmentIndex: segIdx,
    slowedForTurn
  };
}
