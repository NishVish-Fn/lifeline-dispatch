import type {
  AppIncident,
  DispatchLevel,
  DispatchUnit,
  RoadClosure
} from '../types/domain';
import { FRESH_LOCATION_MAX_SECONDS } from './geo';
import { computeRouteSync } from './routing';

export const PRIORITY_WEIGHT: Record<DispatchLevel, number> = {
  D1: 10,
  D2: 4,
  D3: 1
};

/**
 * Solves the rectangular minimum-cost assignment problem using the Hungarian (Munkres) algorithm.
 * Returns an array `assignment` of length `rows`, where `assignment[r]` is the assigned column
 * index or `-1` if unassigned (when dummy padding column is chosen).
 */
export function solveHungarian(costMatrix: number[][]): number[] {
  const rows = costMatrix.length;
  if (rows === 0) return [];
  const cols = costMatrix[0]?.length ?? 0;
  if (cols === 0) return Array(rows).fill(-1);

  const n = Math.max(rows, cols);
  let maxVal = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (costMatrix[r][c] > maxVal && Number.isFinite(costMatrix[r][c])) {
        maxVal = costMatrix[r][c];
      }
    }
  }
  const padVal = maxVal + 10_000;

  // 1-indexed Kuhn-Munkres implementation
  const u = new Array<number>(n + 1).fill(0);
  const v = new Array<number>(n + 1).fill(0);
  const p = new Array<number>(n + 1).fill(0);
  const way = new Array<number>(n + 1).fill(0);

  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Array<number>(n + 1).fill(Infinity);
    const used = new Array<boolean>(n + 1).fill(false);

    do {
      used[j0] = true;
      const i0 = p[j0];
      let delta = Infinity;
      let j1 = 0;
      for (let j = 1; j <= n; j++) {
        if (!used[j]) {
          const val =
            i0 <= rows && j <= cols
              ? costMatrix[i0 - 1][j - 1]
              : i0 <= rows
                ? padVal
                : 0;
          const cur = val - u[i0] - v[j];
          if (cur < minv[j]) {
            minv[j] = cur;
            way[j] = j0;
          }
          if (minv[j] < delta) {
            delta = minv[j];
            j1 = j;
          }
        }
      }
      for (let j = 0; j <= n; j++) {
        if (used[j]) {
          u[p[j]] += delta;
          v[j] -= delta;
        } else {
          minv[j] -= delta;
        }
      }
      j0 = j1;
    } while (p[j0] !== 0);

    do {
      const j1 = way[j0];
      p[j0] = p[j1];
      j0 = j1;
    } while (j0 !== 0);
  }

  const result = new Array<number>(rows).fill(-1);
  for (let j = 1; j <= n; j++) {
    if (p[j] >= 1 && p[j] <= rows && j <= cols) {
      result[p[j] - 1] = j - 1;
    }
  }
  return result;
}

export interface MultiIncidentJob {
  incident: AppIncident;
  level: DispatchLevel;
  waitMinutes: number;
}

export interface HungarianAssignment {
  incidentId: string;
  level: DispatchLevel;
  unitId: string | null;
  etaMinutes: number | null;
  cost: number | null;
  effectiveWeight: number;
  unservedReason?: string;
}

export interface DivertDecision {
  allowed: boolean;
  reason: string;
  timeGainMinutes: number;
  replacementUnitId: string | null;
}

/**
 * Raises priority weight smoothly as an incident waits longer so lower-priority incidents never starve.
 */
export function effectivePriorityWeight(level: DispatchLevel, waitMinutes: number): number {
  const base = PRIORITY_WEIGHT[level];
  return Number((base + Math.min(12, waitMinutes * 0.6)).toFixed(2));
}

/**
 * Jointly assigns ambulances (ALS/BLS) to simultaneous incidents using the Hungarian algorithm.
 * Minimises sum(effectiveWeight * ETA) + coveragePenalty + overQualificationPenalty.
 */
export function assignSimultaneousIncidents(
  jobs: MultiIncidentJob[],
  units: DispatchUnit[],
  closures: RoadClosure[],
  nowMs: number,
  trafficFactor = 1.0,
  weatherFactor = 1.0
): HungarianAssignment[] {
  const routableJobs = jobs.filter(
    (j) =>
      j.level !== 'D3' &&
      j.incident.latitude !== null &&
      j.incident.longitude !== null
  );
  const availableAmbulances = units.filter((u) => {
    const isAmb = u.type === 'AMBULANCE_ALS' || u.type === 'AMBULANCE_BLS';
    const ageSec = Math.max(0, Math.round((nowMs - u.locationUpdatedAt) / 1000));
    return isAmb && u.status === 'available' && ageSec <= FRESH_LOCATION_MAX_SECONDS;
  });

  if (routableJobs.length === 0) return [];
  if (availableAmbulances.length === 0) {
    return routableJobs.map((j) => ({
      incidentId: j.incident.incidentId,
      level: j.level,
      unitId: null,
      etaMinutes: null,
      cost: null,
      effectiveWeight: effectivePriorityWeight(j.level, j.waitMinutes),
      unservedReason: 'No available ambulance with fresh GPS position — queued.'
    }));
  }

  const dummyPenalty = 10_000;
  // Add dummy columns so high-priority jobs win scarce ambulances cleanly
  const costMatrix: number[][] = [];
  const etaMatrix: number[][] = [];

  for (const job of routableJobs) {
    const weight = effectivePriorityWeight(job.level, job.waitMinutes);
    const costRow: number[] = [];
    const etaRow: number[] = [];

    for (const unit of availableAmbulances) {
      const route = computeRouteSync(
        unit.latitude,
        unit.longitude,
        job.incident.latitude!,
        job.incident.longitude!,
        { closures, trafficFactor, weatherFactor }
      );
      const sameZoneCount = availableAmbulances.filter(
        (other) => other.homeZone === unit.homeZone && other.unitId !== unit.unitId
      ).length;
      const coveragePenalty = sameZoneCount === 0 ? 6 : 0;
      const overQualPenalty =
        job.level === 'D2' && unit.type === 'AMBULANCE_ALS' ? 14 : 0;
      const underQualPenalty =
        job.level === 'D1' && unit.type === 'AMBULANCE_BLS' ? 18 : 0;

      etaRow.push(route.etaMinutes);
      costRow.push(Number((weight * route.etaMinutes + coveragePenalty + overQualPenalty + underQualPenalty).toFixed(2)));
    }

    // Leaving a higher-priority incident unserved costs proportionally more!
    const unservedCost = weight * 500 + dummyPenalty;
    for (let d = 0; d < routableJobs.length; d++) {
      costRow.push(unservedCost);
    }

    costMatrix.push(costRow);
    etaMatrix.push(etaRow);
  }

  const assignment = solveHungarian(costMatrix);

  return routableJobs.map((job, r) => {
    const col = assignment[r];
    const weight = effectivePriorityWeight(job.level, job.waitMinutes);
    if (col === -1 || col >= availableAmbulances.length) {
      return {
        incidentId: job.incident.incidentId,
        level: job.level,
        unitId: null,
        etaMinutes: null,
        cost: null,
        effectiveWeight: weight,
        unservedReason: `Resources exhausted (${availableAmbulances.length} ambulance(s) for ${routableJobs.length} active incident(s)).`
      };
    }
    const unit = availableAmbulances[col];
    return {
      incidentId: job.incident.incidentId,
      level: job.level,
      unitId: unit.unitId,
      etaMinutes: etaMatrix[r][col],
      cost: costMatrix[r][col],
      effectiveWeight: weight
    };
  });
}

/**
 * Enforces strict diversion policy:
 * - NEVER divert a unit carrying a patient (`transporting`).
 * - Divert an `en_route` unit ONLY for a higher dispatch level, >= 2.0 min gain, AND a replacement unit exists.
 */
export function evaluateDivertPolicy(
  unit: DispatchUnit,
  currentLevel: DispatchLevel,
  newLevel: DispatchLevel,
  currentEtaToNewUnitMin: number,
  replacementAvailable: DispatchUnit | null,
  replacementEtaToNewMin: number
): DivertDecision {
  if (unit.status === 'transporting') {
    return {
      allowed: false,
      reason: 'Never divert a unit that is transporting a patient.',
      timeGainMinutes: 0,
      replacementUnitId: null
    };
  }
  if (unit.status !== 'en_route') {
    return {
      allowed: false,
      reason: `Unit status is ${unit.status}; diversion rule only applies to en_route units.`,
      timeGainMinutes: 0,
      replacementUnitId: null
    };
  }
  if (PRIORITY_WEIGHT[newLevel] <= PRIORITY_WEIGHT[currentLevel]) {
    return {
      allowed: false,
      reason: `Cannot divert ${unit.callSign}: new level (${newLevel}) is not higher than current (${currentLevel}).`,
      timeGainMinutes: 0,
      replacementUnitId: null
    };
  }
  if (!replacementAvailable) {
    return {
      allowed: false,
      reason: 'Cannot divert without an available replacement unit to cover the original incident.',
      timeGainMinutes: 0,
      replacementUnitId: null
    };
  }
  const timeGain = Number((replacementEtaToNewMin - currentEtaToNewUnitMin).toFixed(1));
  if (timeGain < 2.0) {
    return {
      allowed: false,
      reason: `Time gain (${timeGain} min) is below the 2.0 min threshold required to divert.`,
      timeGainMinutes: timeGain,
      replacementUnitId: replacementAvailable.unitId
    };
  }
  return {
    allowed: true,
    reason: `Divert permitted: higher priority (${newLevel} > ${currentLevel}), ${timeGain} min gain, replacement ${replacementAvailable.callSign} assigned to original incident.`,
    timeGainMinutes: timeGain,
    replacementUnitId: replacementAvailable.unitId
  };
}
