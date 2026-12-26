import type { AppIncident, DispatchLevel, DispatchUnit, RoadClosure } from '../types/domain';
import { assignSimultaneousIncidents } from './hungarian';
import { computeRouteSync } from './routing';

export interface BenchmarkTrialResult {
  seed: number;
  hungarianMeanD1Eta: number;
  fcfsMeanD1Eta: number;
  hungarianLongestWait: number;
  fcfsLongestWait: number;
  hungarianUnserved: number;
  fcfsUnserved: number;
  winner: 'Hungarian' | 'FCFS' | 'Tie';
}

export interface BenchmarkSummary {
  trials: number;
  hungarianMeanD1Eta: number;
  fcfsMeanD1Eta: number;
  hungarianLongestWait: number;
  fcfsLongestWait: number;
  hungarianUnservedTotal: number;
  fcfsUnservedTotal: number;
  hungarianWins: number;
  fcfsWins: number;
  ties: number;
  samples: BenchmarkTrialResult[];
}

function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (1664525 * s + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

/**
 * Naive baseline: First Come First Served, nearest available unit by ETA regardless of priority.
 */
function runFcfsBaseline(
  jobs: Array<{ incident: AppIncident; level: DispatchLevel; waitMinutes: number }>,
  units: DispatchUnit[],
  closures: RoadClosure[]
): Array<{ level: DispatchLevel; eta: number | null; wait: number }> {
  const ordered = [...jobs].sort((a, b) => a.incident.eventTimestamp - b.incident.eventTimestamp);
  const used = new Set<string>();
  return ordered.map((j) => {
    const avail = units.filter((u) => !used.has(u.unitId));
    if (avail.length === 0) return { level: j.level, eta: null, wait: j.waitMinutes };
    const ranked = avail
      .map((u) => ({
        unitId: u.unitId,
        eta: computeRouteSync(
          u.latitude,
          u.longitude,
          j.incident.latitude!,
          j.incident.longitude!,
          { closures, trafficFactor: 1, weatherFactor: 1 }
        ).etaMinutes
      }))
      .sort((a, b) => a.eta - b.eta);
    used.add(ranked[0].unitId);
    return { level: j.level, eta: ranked[0].eta, wait: j.waitMinutes };
  });
}

/**
 * Runs identical random Bengaluru burst scenarios comparing Hungarian optimization
 * against "nearest unit, first come first served" honestly (including where FCFS wins).
 */
export function runComparisonBenchmark(trials = 25, baseSeed = 2026): BenchmarkSummary {
  const now = 1_700_000_000_000;
  const closures: RoadClosure[] = [];
  const samples: BenchmarkTrialResult[] = [];

  for (let t = 0; t < trials; t++) {
    const rng = makeRng(baseSeed + t * 97);
    const ambCount = 3;
    const incCount = 5;

    const units: DispatchUnit[] = Array.from({ length: ambCount }, (_, i) => ({
      unitId: `SIM-AMB-${i + 1}`,
      callSign: `SIM-AMB-${i + 1}`,
      type: i === 0 ? 'AMBULANCE_ALS' : 'AMBULANCE_BLS',
      label: `Demo Amb ${i + 1}`,
      capabilities: i === 0 ? ['ALS'] : ['BLS'],
      latitude: 12.91 + rng() * 0.13,
      longitude: 77.56 + rng() * 0.12,
      locationUpdatedAt: now - 5_000,
      status: 'available',
      activeIncidentId: null,
      homeZone: `Zone-${i + 1}`,
      fictional: true
    }));

    const jobs: Array<{ incident: AppIncident; level: DispatchLevel; waitMinutes: number }> =
      Array.from({ length: incCount }, (_, i) => {
        const level: DispatchLevel = rng() < 0.45 ? 'D1' : 'D2';
        const waitMinutes = Number((0.2 + rng() * 4.5).toFixed(1));
        return {
          level,
          waitMinutes,
          incident: {
            incidentId: `BM-${t}-${i}`,
            userId: `u-${i}`,
            displayName: `Sim ${i}`,
            eventTimestamp: now - (incCount - i) * 20_000 - Math.round(waitMinutes * 60_000),
            escalationTimestamp: now,
            latitude: 12.91 + rng() * 0.13,
            longitude: 77.56 + rng() * 0.12,
            locationAccuracyMeters: 15,
            locationTimestamp: now - 5_000,
            priority: level === 'D1' ? 'CRITICAL' : 'HIGH',
            score: level === 'D1' ? 88 : 62,
            userResponse: level === 'D1' ? 'HELP' : 'NO_RESPONSE',
            deliveryStatus: 'DELIVERED',
            state: 'ESCALATED'
          }
        };
      });

    const hAssignments = assignSimultaneousIncidents(jobs, units, closures, now);
    const fcfsAssignments = runFcfsBaseline(jobs, units, closures);

    const hD1Etas = hAssignments
      .filter((a) => a.level === 'D1' && a.etaMinutes !== null)
      .map((a) => a.etaMinutes!);
    const fD1Etas = fcfsAssignments
      .filter((a) => a.level === 'D1' && a.eta !== null)
      .map((a) => a.eta!);

    const hMean = hD1Etas.length ? hD1Etas.reduce((a, b) => a + b, 0) / hD1Etas.length : 0;
    const fMean = fD1Etas.length ? fD1Etas.reduce((a, b) => a + b, 0) / fD1Etas.length : 0;

    const hWait = Math.max(
      ...hAssignments.map((a) => (a.etaMinutes !== null ? a.etaMinutes : 25))
    );
    const fWait = Math.max(...fcfsAssignments.map((a) => (a.eta !== null ? a.eta : 25)));

    const hUnserved = hAssignments.filter((a) => a.unitId === null).length;
    const fUnserved = fcfsAssignments.filter((a) => a.eta === null).length;

    let winner: BenchmarkTrialResult['winner'] = 'Tie';
    if (hMean + 0.05 < fMean) winner = 'Hungarian';
    else if (fMean + 0.05 < hMean) winner = 'FCFS';

    samples.push({
      seed: baseSeed + t * 97,
      hungarianMeanD1Eta: Number(hMean.toFixed(2)),
      fcfsMeanD1Eta: Number(fMean.toFixed(2)),
      hungarianLongestWait: Number(hWait.toFixed(2)),
      fcfsLongestWait: Number(fWait.toFixed(2)),
      hungarianUnserved: hUnserved,
      fcfsUnserved: fUnserved,
      winner
    });
  }

  const avg = (arr: number[]) =>
    Number((arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length)).toFixed(2));

  return {
    trials,
    hungarianMeanD1Eta: avg(samples.map((s) => s.hungarianMeanD1Eta)),
    fcfsMeanD1Eta: avg(samples.map((s) => s.fcfsMeanD1Eta)),
    hungarianLongestWait: avg(samples.map((s) => s.hungarianLongestWait)),
    fcfsLongestWait: avg(samples.map((s) => s.fcfsLongestWait)),
    hungarianUnservedTotal: samples.reduce((a, b) => a + b.hungarianUnserved, 0),
    fcfsUnservedTotal: samples.reduce((a, b) => a + b.fcfsUnserved, 0),
    hungarianWins: samples.filter((s) => s.winner === 'Hungarian').length,
    fcfsWins: samples.filter((s) => s.winner === 'FCFS').length,
    ties: samples.filter((s) => s.winner === 'Tie').length,
    samples
  };
}
