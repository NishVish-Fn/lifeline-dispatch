import type { DispatchLevel, DispatchUnit } from '../types/domain';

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
 * Advances a moving unit slightly toward its destination (lat/lng interpolation for demo simulation).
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
