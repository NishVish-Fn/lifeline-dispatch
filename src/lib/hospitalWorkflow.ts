import type {
  DispatchLevel,
  DispatchUnit,
  Hospital,
  HospitalCapability,
  RoadClosure
} from '../types/domain';
import { STALE_READINESS_MAX_MINUTES } from './geo';
import { chooseHospital } from './recommend';

export interface PreArrivalOffer {
  hospitalId: string;
  hospitalName: string;
  offeredAt: number;
  expiresAt: number;
  status: 'pending' | 'accepted' | 'declined' | 'timeout';
  caseSummary: string;
  etaMinutes: number;
}

/**
 * Evaluates pre-arrival hospital offers: if the current offer is declined or expires (> 60 s),
 * automatically offers the next suitable hospital. For D1, never leaves a case with no destination shown.
 */
export function advancePreArrivalOffer(
  existingOffers: PreArrivalOffer[],
  lat: number,
  lng: number,
  level: DispatchLevel,
  requiredCapabilities: HospitalCapability[],
  hospitals: Hospital[],
  closures: RoadClosure[],
  nowMs: number,
  caseSummary: string
): { offers: PreArrivalOffer[]; alert: string | null; activeDestinationId: string | null } {
  const offers = existingOffers.map((o) =>
    o.status === 'pending' && nowMs >= o.expiresAt ? { ...o, status: 'timeout' as const } : o
  );

  const accepted = offers.find((o) => o.status === 'accepted');
  if (accepted) {
    return { offers, alert: null, activeDestinationId: accepted.hospitalId };
  }
  const pending = offers.find((o) => o.status === 'pending');
  if (pending) {
    return { offers, alert: null, activeDestinationId: pending.hospitalId };
  }

  const triedIds = new Set(offers.map((o) => o.hospitalId));
  const remaining = hospitals.filter((h) => !triedIds.has(h.hospitalId));

  if (remaining.length > 0) {
    const nextRec = chooseHospital(lat, lng, level, requiredCapabilities, remaining, closures, nowMs);
    if (nextRec) {
      const nextOffer: PreArrivalOffer = {
        hospitalId: nextRec.hospital.hospitalId,
        hospitalName: nextRec.hospital.name,
        offeredAt: nowMs,
        expiresAt: nowMs + 60_000,
        status: 'pending',
        caseSummary,
        etaMinutes: nextRec.route.etaMinutes
      };
      return {
        offers: [...offers, nextOffer],
        alert:
          offers.length > 0
            ? `Previous hospital declined or timed out (60 s). Automatically offered ${nextRec.hospital.shortName}.`
            : null,
        activeDestinationId: nextRec.hospital.hospitalId
      };
    }
  }

  // Limited hospital rule: Only one, and it declines or is full -> D1 still keeps it offered for emergency stabilisation!
  const fallbackRec = chooseHospital(lat, lng, level, requiredCapabilities, hospitals, closures, nowMs);
  if (fallbackRec) {
    return {
      offers,
      alert:
        'All hospitals declined, timed out, or are full. Keeping nearest facility shown for emergency stabilisation — dispatcher must call manually and widen search.',
      activeDestinationId: fallbackRec.hospital.hospitalId
    };
  }

  return {
    offers,
    alert: 'No hospitals configured in simulation dataset.',
    activeDestinationId: null
  };
}

export interface MultiPatientAllocation {
  patientIndex: number;
  level: DispatchLevel;
  hospitalId: string | null;
  hospitalName: string;
  warning?: string;
}

/**
 * Allocates multiple patients to hospitals: most urgent first, splitting across hospitals where safe.
 */
export function allocateMultiplePatients(
  patients: Array<{ patientIndex: number; level: DispatchLevel; requiredCapabilities: HospitalCapability[] }>,
  lat: number,
  lng: number,
  hospitals: Hospital[],
  closures: RoadClosure[],
  nowMs: number
): { allocations: MultiPatientAllocation[]; updatedHospitals: Hospital[]; massCasualtyFlag: boolean } {
  const rank: Record<DispatchLevel, number> = { D1: 3, D2: 2, D3: 1 };
  const ordered = [...patients].sort((a, b) => rank[b.level] - rank[a.level]);
  const workingHospitals = hospitals.map((h) => ({ ...h }));
  const totalFreeBeds = workingHospitals
    .filter((h) => h.accepting)
    .reduce((sum, h) => sum + Math.max(0, h.emergencyBeds - h.reservedEmergencyBeds), 0);
  const massCasualtyFlag = patients.length > totalFreeBeds;

  const allocations: MultiPatientAllocation[] = [];

  for (const p of ordered) {
    const rec = chooseHospital(lat, lng, p.level, p.requiredCapabilities, workingHospitals, closures, nowMs);
    if (!rec) {
      allocations.push({
        patientIndex: p.patientIndex,
        level: p.level,
        hospitalId: null,
        hospitalName: 'Unassigned — call dispatcher',
        warning: 'No hospital available.'
      });
      continue;
    }

    const target = workingHospitals.find((h) => h.hospitalId === rec.hospital.hospitalId)!;
    const free = Math.max(0, target.emergencyBeds - target.reservedEmergencyBeds);
    const readinessAge = Math.max(0, Math.round((nowMs - target.readinessUpdatedAt) / 60000));
    if (free > 0) {
      target.reservedEmergencyBeds += 1;
    }

    const warnings: string[] = [];
    if (free === 0) warnings.push('Hospital at capacity — stabilisation fallback only.');
    if (readinessAge > STALE_READINESS_MAX_MINUTES) warnings.push('Readiness > 30 min unconfirmed.');
    if (rec.missingCapabilities.length > 0) warnings.push(`Missing: ${rec.missingCapabilities.join(', ')}.`);

    allocations.push({
      patientIndex: p.patientIndex,
      level: p.level,
      hospitalId: target.hospitalId,
      hospitalName: target.shortName,
      warning: warnings.length > 0 ? warnings.join(' ') : undefined
    });
  }

  return { allocations, updatedHospitals: workingHospitals, massCasualtyFlag };
}

/**
 * Reassigns an incident when a responder declines, misses the 30 s reply window, breaks down, or goes offline.
 * Guarantees exactly ONE active unit assignment of that type.
 */
export function reassignOnResponderFailure(
  failedUnitId: string,
  incidentId: string,
  units: DispatchUnit[],
  reason: 'declined' | 'timeout_30s' | 'breakdown' | 'offline',
  nowMs: number
): { units: DispatchUnit[]; replacementUnitId: string | null; alert: string } {
  const failed = units.find((u) => u.unitId === failedUnitId);
  if (!failed) {
    return { units, replacementUnitId: null, alert: `Unit ${failedUnitId} not found.` };
  }

  const nextStatus = reason === 'breakdown' || reason === 'offline' ? 'offline' : 'available';
  const candidates = units.filter(
    (u) =>
      u.unitId !== failedUnitId &&
      u.type === failed.type &&
      u.status === 'available' &&
      nowMs - u.locationUpdatedAt <= 120_000
  );
  const replacement = candidates[0] ?? null;

  const updatedUnits = units.map((u) => {
    if (u.unitId === failedUnitId) {
      return { ...u, status: nextStatus as DispatchUnit['status'], activeIncidentId: null };
    }
    if (replacement && u.unitId === replacement.unitId) {
      return { ...u, status: 'assigned' as const, activeIncidentId: incidentId };
    }
    return u;
  });

  return {
    units: updatedUnits,
    replacementUnitId: replacement?.unitId ?? null,
    alert: replacement
      ? `${failed.callSign} (${reason}) cleared; reassigned ${replacement.callSign} as single active assignment for ${incidentId}.`
      : `${failed.callSign} (${reason}) cleared; NO fresh replacement unit available — incident queued and dispatcher alerted.`
  };
}
