import { describe, expect, it } from 'vitest';
import { createBengaluruSeed } from '../../data/bengaluruSeed';
import { runComparisonBenchmark } from '../benchmark';
import { isWithinServiceArea } from '../geo';
import {
  advancePreArrivalOffer,
  allocateMultiplePatients,
  reassignOnResponderFailure
} from '../hospitalWorkflow';
import {
  assignSimultaneousIncidents,
  effectivePriorityWeight,
  evaluateDivertPolicy,
  solveHungarian
} from '../hungarian';
import { chooseHospital, findPotentialDuplicates } from '../recommend';
import { polylineHitsClosure, selectOptimalConditionRoute, selectStableRoute } from '../routing';
import { moveAlongPolyline, resolveJunctionConflict } from '../simulation';
import {
  checkReportRateLimit,
  txAssignUnitsAndReserveBeds,
  txReleaseIncidentResources
} from '../transactions';
import { EMPTY_TRIAGE_ANSWERS, evaluateTriage } from '../triage';
import type { AppIncident, Hospital } from '../../types/domain';

const NOW = 1_700_000_000_000;

describe('Hungarian multi-incident optimisation & diversion policy', () => {
  it('solves a rectangular cost matrix optimally', () => {
    const assignment = solveHungarian([
      [10, 2, 9],
      [3, 1, 8]
    ]);
    // Optimal: row0 -> col1 (2), row1 -> col0 (3) = 5 (vs col0+col1=11)
    expect(assignment).toEqual([1, 0]);
  });

  it('prioritises D1 over D2 when 5 crashes compete for 3 ambulances', () => {
    const seed = createBengaluruSeed(NOW);
    const units = seed.units
      .filter((u) => ['AMB-A1', 'AMB-A3', 'AMB-B1'].includes(u.unitId))
      .map((u) => ({ ...u, status: 'available' as const, activeIncidentId: null }));
    const makeJob = (id: string, level: 'D1' | 'D2', lat: number, lng: number, wait = 0.5) => ({
      level,
      waitMinutes: wait,
      incident: {
        incidentId: id,
        userId: id,
        displayName: id,
        eventTimestamp: NOW,
        escalationTimestamp: NOW,
        latitude: lat,
        longitude: lng,
        locationAccuracyMeters: 15,
        locationTimestamp: NOW,
        priority: level === 'D1' ? 'CRITICAL' : 'HIGH',
        score: level === 'D1' ? 92 : 60,
        userResponse: level === 'D1' ? ('HELP' as const) : ('NO_RESPONSE' as const),
        deliveryStatus: 'DELIVERED',
        state: 'ESCALATED' as const
      }
    });

    const jobs = [
      makeJob('J1', 'D1', 12.9718, 77.6412),
      makeJob('J2', 'D1', 12.9352, 77.6245),
      makeJob('J3', 'D2', 13.0285, 77.5892),
      makeJob('J4', 'D2', 12.9756, 77.6066),
      makeJob('J5', 'D2', 12.9279, 77.5831)
    ];

    const res = assignSimultaneousIncidents(jobs, units, [], NOW);
    const served = res.filter((r) => r.unitId !== null);
    const unserved = res.filter((r) => r.unitId === null);
    expect(served).toHaveLength(3);
    expect(unserved).toHaveLength(2);
    // Both D1 incidents MUST be served
    expect(res.find((r) => r.incidentId === 'J1')?.unitId).not.toBeNull();
    expect(res.find((r) => r.incidentId === 'J2')?.unitId).not.toBeNull();
    // Waiting weight increases over time
    expect(effectivePriorityWeight('D2', 10)).toBeGreaterThan(effectivePriorityWeight('D2', 0));
  });

  it('never diverts a transporting unit; permits en_route divert only for higher level + gain + replacement', () => {
    const seed = createBengaluruSeed(NOW);
    const transporting = { ...seed.units[0], status: 'transporting' as const };
    const enRoute = { ...seed.units[0], status: 'en_route' as const };
    const replacement = { ...seed.units[2], status: 'available' as const };

    expect(evaluateDivertPolicy(transporting, 'D2', 'D1', 3, replacement, 8).allowed).toBe(false);
    expect(evaluateDivertPolicy(enRoute, 'D2', 'D2', 3, replacement, 8).allowed).toBe(false);
    expect(evaluateDivertPolicy(enRoute, 'D2', 'D1', 3, null, 8).allowed).toBe(false);
    expect(evaluateDivertPolicy(enRoute, 'D2', 'D1', 5, replacement, 6).allowed).toBe(false);
    expect(evaluateDivertPolicy(enRoute, 'D2', 'D1', 3, replacement, 7).allowed).toBe(true);
  });
});

describe('Transactions, idempotency, double-assignment lock & rate limit', () => {
  it('blocks double assignment by two dispatchers and honors idempotency key replay', () => {
    const seed = createBengaluruSeed(NOW);
    const snap = {
      units: seed.units,
      hospitals: seed.hospitals,
      dispatchStates: seed.dispatchStates,
      auditLog: seed.auditLog,
      processedKeys: [] as string[]
    };

    const first = txAssignUnitsAndReserveBeds(snap, {
      idempotencyKey: 'key-1',
      incidentId: 'INC-2612-014',
      unitIds: ['AMB-A1'],
      expectedVersion: snap.dispatchStates['INC-2612-014'].version,
      hospitalReservations: [{ hospitalId: 'HOSP-DEMO-01', beds: 1 }],
      actorName: 'Dispatcher A',
      actorRole: 'dispatcher',
      reason: 'Confirm D1',
      nowMs: NOW
    });
    expect(first.ok).toBe(true);

    // Exact replay is an idempotent no-op
    const replay = txAssignUnitsAndReserveBeds(first.next, {
      idempotencyKey: 'key-1',
      incidentId: 'INC-2612-014',
      unitIds: ['AMB-A1'],
      expectedVersion: snap.dispatchStates['INC-2612-014'].version,
      actorName: 'Dispatcher A',
      actorRole: 'dispatcher',
      reason: 'Retry click',
      nowMs: NOW
    });
    expect(replay.ok).toBe(true);
    expect(replay.idempotentReplay).toBe(true);

    // Second dispatcher trying to grab AMB-A1 for another incident is blocked!
    const doubleBook = txAssignUnitsAndReserveBeds(first.next, {
      idempotencyKey: 'key-2',
      incidentId: 'INC-2612-016',
      unitIds: ['AMB-A1'],
      expectedVersion: first.next.dispatchStates['INC-2612-016'].version,
      actorName: 'Dispatcher B',
      actorRole: 'dispatcher',
      reason: 'Attempt double assign',
      nowMs: NOW + 1000
    });
    expect(doubleBook.ok).toBe(false);
    expect(doubleBook.reason).toMatch(/Double-assignment blocked/i);

    // Stand down releases both unit and reserved hospital bed
    const bedsBeforeRelease = first.next.hospitals.find((h) => h.hospitalId === 'HOSP-DEMO-01')!.reservedEmergencyBeds;
    const released = txReleaseIncidentResources(first.next, {
      incidentId: 'INC-2612-014',
      hospitalIdToRelease: 'HOSP-DEMO-01',
      bedsToRelease: 1,
      actorName: 'Dispatcher A',
      actorRole: 'dispatcher',
      reason: 'False alarm confirmed',
      nowMs: NOW + 2000
    });
    expect(released.ok).toBe(true);
    expect(released.next.units.find((u) => u.unitId === 'AMB-A1')!.status).toBe('available');
    expect(released.next.hospitals.find((h) => h.hospitalId === 'HOSP-DEMO-01')!.reservedEmergencyBeds).toBe(
      bedsBeforeRelease - 1
    );
  });

  it('flags repeated reports from same user rather than silently discarding', () => {
    const check = checkReportRateLimit('usr-spam', { 'usr-spam': [NOW - 10_000, NOW - 5_000] }, NOW);
    expect(check.flagged).toBe(true);
    expect(check.reason).toMatch(/not discarded/i);
  });
});

describe('All Limited Hospital cases (7 rows)', () => {
  const baseHosp = (id: string, overrides: Partial<Hospital>): Hospital => ({
    hospitalId: id,
    name: id,
    shortName: id,
    zone: 'Test',
    latitude: 12.97,
    longitude: 77.64,
    traumaLevel: 'L1',
    emergencyBeds: 4,
    reservedEmergencyBeds: 0,
    icuBeds: 2,
    ventilators: 2,
    hasNeurosurgery: true,
    hasOrthopaedics: true,
    hasCT: true,
    hasBlood: true,
    hasSurgery: true,
    canResuscitate: true,
    accepting: true,
    readinessUpdatedAt: NOW - 5 * 60_000,
    fictional: true,
    ...overrides
  });

  it('row 1: only one hospital nearby and suitable -> chooses it and warns no backup', () => {
    const rec = chooseHospital(12.97, 77.64, 'D1', ['ct', 'neurosurgery'], [baseHosp('H1', {})], [], NOW);
    expect(rec!.warnings.some((w) => /no backup/i.test(w))).toBe(true);
  });

  it('row 2: only one nearby lacking specialty -> compares stabilise-then-transfer vs direct', () => {
    const nearbyNoNeuro = baseHosp('H-Near', { hasNeurosurgery: false, latitude: 12.972, longitude: 77.642 });
    const farCapable = baseHosp('H-Far', { hasNeurosurgery: true, latitude: 13.06, longitude: 77.72 });
    const rec = chooseHospital(12.97, 77.64, 'D1', ['neurosurgery', 'ct'], [nearbyNoNeuro, farCapable], [], NOW);
    expect(rec!.hospital.hospitalId).toBe('H-Far');
    expect(rec!.missingCapabilities).toHaveLength(0);
    // When nearby is the only accepting one, returns stabiliseThenTransferOption
    const recFallback = chooseHospital(
      12.97,
      77.64,
      'D1',
      ['neurosurgery'],
      [{ ...nearbyNoNeuro }, { ...farCapable, accepting: false }],
      [],
      NOW
    );
    expect(recFallback!.stabiliseThenTransferOption).toBeDefined();
  });

  it('row 3: only one hospital and it declines/full -> D1 still shows it for stabilisation', () => {
    const onlyFull = baseHosp('H-Full', { accepting: false, reservedEmergencyBeds: 4 });
    const rec = chooseHospital(12.97, 77.64, 'D1', ['resuscitate'], [onlyFull], [], NOW);
    expect(rec!.hospital.hospitalId).toBe('H-Full');
    expect(rec!.warnings.some((w) => /stabilisation/i.test(w))).toBe(true);
  });

  it('row 4: no reply in 60 s / stale readiness -> unconfirmed warning and next offer', () => {
    const h1 = baseHosp('H1', { readinessUpdatedAt: NOW - 45 * 60_000 });
    const h2 = baseHosp('H2', { latitude: 12.98, longitude: 77.65 });
    const staleRec = chooseHospital(12.97, 77.64, 'D1', ['resuscitate'], [h1], [], NOW);
    expect(staleRec!.readinessUnconfirmed).toBe(true);

    const step1 = advancePreArrivalOffer([], 12.97, 77.64, 'D1', ['resuscitate'], [h1, h2], [], NOW, 'Crash');
    expect(step1.offers[0].hospitalId).toBe('H1');
    const step2 = advancePreArrivalOffer(
      step1.offers,
      12.97,
      77.64,
      'D1',
      ['resuscitate'],
      [h1, h2],
      [],
      NOW + 61_000,
      'Crash'
    );
    expect(step2.offers[0].status).toBe('timeout');
    expect(step2.activeDestinationId).toBe('H2');
  });

  it('row 5: several patients with limited beds -> most urgent first, split & mass casualty flagged', () => {
    const h1 = baseHosp('H1', { emergencyBeds: 1, reservedEmergencyBeds: 0 });
    const h2 = baseHosp('H2', { emergencyBeds: 1, reservedEmergencyBeds: 0, latitude: 12.99 });
    const result = allocateMultiplePatients(
      [
        { patientIndex: 1, level: 'D2', requiredCapabilities: ['orthopaedics'] },
        { patientIndex: 2, level: 'D1', requiredCapabilities: ['surgery', 'blood'] },
        { patientIndex: 3, level: 'D1', requiredCapabilities: ['resuscitate'] }
      ],
      12.97,
      77.64,
      [h1, h2],
      [],
      NOW
    );
    expect(result.massCasualtyFlag).toBe(true);
    expect(result.allocations[0].level).toBe('D1');
  });

  it('row 6: no hospital within 60 min -> flags wider search', () => {
    const veryFar = baseHosp('H-Far', { latitude: 13.8, longitude: 78.2 });
    const rec = chooseHospital(12.97, 77.64, 'D1', ['resuscitate'], [veryFar], [], NOW);
    expect(rec!.warnings.some((w) => /60 minutes/i.test(w))).toBe(true);
  });

  it('row 7: road to hospital blocked -> detour penalty applied', () => {
    const h1 = baseHosp('H1', { latitude: 12.97, longitude: 77.66 });
    const openRec = chooseHospital(12.97, 77.64, 'D1', ['resuscitate'], [h1], [], NOW);
    const blockedRec = chooseHospital(
      12.97,
      77.64,
      'D1',
      ['resuscitate'],
      [h1],
      [{ id: 'C1', label: 'Bridge closed', latitude: 12.97, longitude: 77.65, radiusMeters: 300, active: true }],
      NOW
    );
    expect(blockedRec!.route.etaMinutes).toBeGreaterThan(openRec!.route.etaMinutes);
  });
});

describe('Extreme cases, routing stability, junction conflicts & benchmark', () => {
  it('handles responder decline/timeout/breakdown/offline keeping one active assignment', () => {
    const seed = createBengaluruSeed(NOW);
    const res = reassignOnResponderFailure('AMB-A1', 'INC-2612-014', seed.units, 'timeout_30s', NOW);
    expect(res.replacementUnitId).toBe('AMB-A3');
    const assignedToInc = res.units.filter((u) => u.activeIncidentId === 'INC-2612-014');
    expect(assignedToInc).toHaveLength(1);
  });

  it('flags coordinates outside Bengaluru service area', () => {
    expect(isWithinServiceArea(12.9718, 77.6412)).toBe(true);
    expect(isWithinServiceArea(12.2958, 76.6394)).toBe(false);
  });

  it('prevents route flapping on negligible ETA differences', () => {
    const prev = { distanceKm: 3.0, etaMinutes: 6.5, source: 'cached' as const, coordinates: [] };
    const slightlyFaster = { distanceKm: 2.9, etaMinutes: 6.0, source: 'cached' as const, coordinates: [] };
    const muchFaster = { distanceKm: 2.2, etaMinutes: 4.5, source: 'cached' as const, coordinates: [] };
    expect(selectStableRoute(slightlyFaster, prev, false, 1.2).switched).toBe(false);
    expect(selectStableRoute(muchFaster, prev, false, 1.2).switched).toBe(true);
    expect(selectStableRoute(slightlyFaster, prev, true, 1.2).switched).toBe(true);
  });

  it('chooses the fastest condition-weighted route and avoids blocked road closures', () => {
    const closure = {
      id: 'CLR-TEST',
      label: 'Blocked bridge',
      latitude: 12.97,
      longitude: 77.64,
      radiusMeters: 300,
      active: true
    };
    const blockedShort = {
      distanceKm: 2.1,
      baseDurationMin: 4.0,
      source: 'osrm' as const,
      coordinates: [
        [12.97, 77.635] as [number, number],
        [12.97, 77.64] as [number, number],
        [12.97, 77.645] as [number, number]
      ]
    };
    const clearDetour = {
      distanceKm: 2.9,
      baseDurationMin: 5.5,
      source: 'osrm' as const,
      coordinates: [
        [12.97, 77.635] as [number, number],
        [12.976, 77.64] as [number, number],
        [12.97, 77.645] as [number, number]
      ]
    };

    expect(polylineHitsClosure(blockedShort.coordinates, [closure])?.id).toBe('CLR-TEST');
    expect(polylineHitsClosure(clearDetour.coordinates, [closure])).toBeNull();

    const chosen = selectOptimalConditionRoute([blockedShort, clearDetour], {
      closures: [closure],
      trafficFactor: 1.35,
      weatherFactor: 1.25,
      fromLabel: 'Indiranagar ALS 1',
      toLabel: 'Indiranagar Trauma (Demo)'
    });
    expect(chosen.distanceKm).toBeCloseTo(2.9, 1);
    expect(chosen.avoidedClosure).toBe(true);
    expect(chosen.rejectedAlternatives).toHaveLength(1);
    expect(chosen.fromLabel).toBe('Indiranagar ALS 1');
    expect(chosen.toLabel).toBe('Indiranagar Trauma (Demo)');
  });

  it('picks a faster clear green road route over a jammed Inner Ring Rd route', () => {
    // Route A goes straight down Inner Ring Rd (heavy/severe corridor)
    const jammedIrr = {
      distanceKm: 2.7,
      baseDurationMin: 4.5,
      source: 'osrm' as const,
      coordinates: [
        [12.9566, 77.6428] as [number, number],
        [12.945, 77.634] as [number, number],
        [12.9336, 77.6248] as [number, number]
      ]
    };
    // Route B bypasses along MG Rd / clear side streets (2.6 km free flow)
    const clearBypass = {
      distanceKm: 2.6,
      baseDurationMin: 4.2,
      source: 'osrm' as const,
      coordinates: [
        [12.9756, 77.6012] as [number, number],
        [12.976, 77.615] as [number, number],
        [12.9762, 77.6301] as [number, number]
      ]
    };
    const chosen = selectOptimalConditionRoute([jammedIrr, clearBypass], {
      closures: [],
      trafficFactor: 1.35,
      weatherFactor: 1.0
    });
    expect(chosen.distanceKm).toBeCloseTo(2.6, 1);
    expect(chosen.rejectedAlternatives?.[0].etaMinutes).toBeGreaterThan(chosen.etaMinutes);
  });

  it('resolves junction conflicts by dispatch level then arrival time', () => {
    expect(resolveJunctionConflict('A', 'D2', 1, 'B', 'D1', 5).proceedFirst).toBe('B');
    expect(resolveJunctionConflict('A', 'D1', 2, 'B', 'D1', 6).proceedFirst).toBe('A');
  });

  it('moves units smoothly along road polylines with realistic acceleration and sharp-turn braking', () => {
    // 90-degree turn: north (~20 m segment) then east
    const LShape: Array<[number, number]> = [
      [12.97, 77.64],
      [12.9702, 77.64],
      [12.9702, 77.642]
    ];
    const step = moveAlongPolyline(LShape, 0, 10, 38, 1);
    expect(step.arrived).toBe(false);
    expect(step.slowedForTurn).toBe(true);
    expect(step.speedKmh).toBeLessThanOrEqual(16);
    expect(step.lat).toBeGreaterThan(12.97);
    expect(step.lng).toBeCloseTo(77.64, 5);
    const done = moveAlongPolyline(LShape, 0.3, 25, 38, 5);
    expect(done.arrived).toBe(true);
    expect(done.lat).toBeCloseTo(12.9702, 4);
    expect(done.lng).toBeCloseTo(77.642, 4);
  });

  it('detects duplicate reports and validates clinical worsening recalculation', () => {
    const seed = createBengaluruSeed(NOW);
    expect(findPotentialDuplicates(seed.incidents[0], seed.incidents)).toContain('INC-2612-017');

    const inc: AppIncident = { ...seed.incidents[0], score: 58, userResponse: 'NO_RESPONSE' };
    const worsened = evaluateTriage(
      inc,
      { ...EMPTY_TRIAGE_ANSWERS, conscious: 'no', headNeckBackInjury: 'yes' },
      { fire: false, entrapment: false, hazard: false }
    );
    expect(worsened.level).toBe('D1');
    expect(worsened.requiredCapabilities).toEqual(expect.arrayContaining(['resuscitate', 'ct', 'neurosurgery']));
  });

  it('runs honest benchmark comparing Hungarian vs FCFS across identical random scenarios', () => {
    const summary = runComparisonBenchmark(20, 2026);
    expect(summary.trials).toBe(20);
    expect(summary.hungarianWins + summary.fcfsWins + summary.ties).toBe(20);
    expect(summary.hungarianMeanD1Eta).toBeGreaterThan(0);
    expect(summary.fcfsMeanD1Eta).toBeGreaterThan(0);
  });
});
