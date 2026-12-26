import type {
  AppIncident,
  DispatchLevel,
  DispatchUnit,
  Hospital,
  HospitalCapability,
  HospitalRecommendation,
  RoadClosure,
  UnitRecommendation
} from '../types/domain';
import {
  estimateStraightLineRoute,
  FRESH_LOCATION_MAX_SECONDS,
  haversineKm,
  STALE_READINESS_MAX_MINUTES
} from './geo';
import type { TriageResult } from './triage';

export const DUPLICATE_DISTANCE_METERS = 100;
export const DUPLICATE_WINDOW_MS = 2 * 60 * 1000;

export function findPotentialDuplicates(
  target: AppIncident,
  allIncidents: AppIncident[]
): string[] {
  if (target.latitude === null || target.longitude === null) return [];
  return allIncidents
    .filter((other) => other.incidentId !== target.incidentId)
    .filter((other) => other.latitude !== null && other.longitude !== null)
    .filter((other) => {
      const distMeters =
        haversineKm(target.latitude!, target.longitude!, other.latitude!, other.longitude!) * 1000;
      const dt = Math.abs(target.eventTimestamp - other.eventTimestamp);
      return distMeters <= DUPLICATE_DISTANCE_METERS && dt <= DUPLICATE_WINDOW_MS;
    })
    .map((o) => o.incidentId);
}

function hospitalHasCapability(hospital: Hospital, cap: HospitalCapability): boolean {
  switch (cap) {
    case 'resuscitate':
      return hospital.canResuscitate;
    case 'surgery':
      return hospital.hasSurgery;
    case 'blood':
      return hospital.hasBlood;
    case 'icu':
      return hospital.icuBeds > 0;
    case 'ct':
      return hospital.hasCT;
    case 'neurosurgery':
      return hospital.hasNeurosurgery;
    case 'orthopaedics':
      return hospital.hasOrthopaedics;
    case 'generalEmergency':
      return hospital.emergencyBeds - hospital.reservedEmergencyBeds > 0 || hospital.canResuscitate;
  }
}

export function isRouteAffectedByClosure(
  fromLat: number,
  fromLng: number,
  toLat: number,
  toLng: number,
  closures: RoadClosure[]
): RoadClosure | null {
  for (const closure of closures) {
    if (!closure.active) continue;
    // Simple segment-to-circle distance approximation in local plane
    const latScale = 111320;
    const lngScale = 111320 * Math.cos(((fromLat + toLat) / 2) * (Math.PI / 180));
    const ax = (fromLng - closure.longitude) * lngScale;
    const ay = (fromLat - closure.latitude) * latScale;
    const bx = (toLng - closure.longitude) * lngScale;
    const by = (toLat - closure.latitude) * latScale;
    const abx = bx - ax;
    const aby = by - ay;
    const ab2 = abx * abx + aby * aby;
    const t = ab2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * abx + ay * aby) / ab2));
    const cx = ax + t * abx;
    const cy = ay + t * aby;
    const dist = Math.hypot(cx, cy);
    if (dist <= closure.radiusMeters) {
      return closure;
    }
  }
  return null;
}

export interface DispatchRecommendation {
  units: UnitRecommendation[];
  hospital: HospitalRecommendation | null;
  unmetNeeds: string[];
  potentialDuplicateIds: string[];
}

export function buildSingleIncidentRecommendation(
  incident: AppIncident,
  triage: TriageResult,
  units: DispatchUnit[],
  hospitals: Hospital[],
  allIncidents: AppIncident[],
  closures: RoadClosure[],
  nowMs: number,
  trafficFactor = 1.0,
  weatherFactor = 1.0
): DispatchRecommendation {
  const potentialDuplicateIds = findPotentialDuplicates(incident, allIncidents);
  const unmetNeeds: string[] = [];

  if (incident.latitude === null || incident.longitude === null) {
    return {
      units: [],
      hospital: null,
      unmetNeeds: ['No GPS coordinates available — call user and contacts before routing.'],
      potentialDuplicateIds
    };
  }

  if (triage.level === 'D3' && !triage.needsFireRescue) {
    return {
      units: [],
      hospital: null,
      unmetNeeds: [],
      potentialDuplicateIds
    };
  }

  const pickBestUnit = (
    predicate: (u: DispatchUnit) => boolean,
    roleLabel: string,
    preferTypePenalty?: (u: DispatchUnit) => number
  ): UnitRecommendation | null => {
    const candidates = units
      .filter(predicate)
      .filter((u) => u.status === 'available')
      .map((u) => {
        const positionAgeSeconds = Math.max(0, Math.round((nowMs - u.locationUpdatedAt) / 1000));
        const positionStale = positionAgeSeconds > FRESH_LOCATION_MAX_SECONDS;
        const baseRoute = estimateStraightLineRoute(
          u.latitude,
          u.longitude,
          incident.latitude!,
          incident.longitude!,
          trafficFactor,
          weatherFactor
        );
        const closure = isRouteAffectedByClosure(
          u.latitude,
          u.longitude,
          incident.latitude!,
          incident.longitude!,
          closures
        );
        const route = closure
          ? {
              ...baseRoute,
              distanceKm: Number((baseRoute.distanceKm * 1.45).toFixed(2)),
              etaMinutes: Number((baseRoute.etaMinutes * 1.55).toFixed(1)),
              note: `Detour applied around closed road: ${closure.label}.`
            }
          : baseRoute;

        const sameZoneAvailableCount = units.filter(
          (other) =>
            other.status === 'available' &&
            other.homeZone === u.homeZone &&
            other.type === u.type &&
            other.unitId !== u.unitId
        ).length;
        const coveragePenalty = sameZoneAvailableCount === 0 ? 1.5 : 0;
        const typePenalty = preferTypePenalty ? preferTypePenalty(u) : 0;
        const stalePenalty = positionStale ? 999 : 0;
        const score = route.etaMinutes + coveragePenalty + typePenalty + stalePenalty;

        const reasons: string[] = [
          `Estimated travel time ${route.etaMinutes.toFixed(1)} min (${route.distanceKm.toFixed(1)} km, ${route.source === 'straight-line-fallback' ? 'straight-line fallback' : route.source}).`,
          `Position updated ${positionAgeSeconds} s ago${positionStale ? ' (STALE — excluded from auto-pick)' : ' (fresh)'}.`
        ];
        if (closure) {
          reasons.push(`Detour penalty applied for active closure: ${closure.label}.`);
        }
        if (coveragePenalty > 0) {
          reasons.push(`Coverage note: last available ${u.type} in ${u.homeZone} (+${coveragePenalty} min penalty).`);
        } else {
          reasons.push(`Backup unit remains available in ${u.homeZone}.`);
        }
        if (typePenalty > 0) {
          reasons.push(`Over-qualification note: ALS unit reserved for D1 when BLS suffices (+${typePenalty} min penalty).`);
        }

        return {
          unit: u,
          roleLabel,
          route,
          positionAgeSeconds,
          positionStale,
          reasons,
          penaltyScore: coveragePenalty + typePenalty,
          score
        };
      })
      .filter((c) => !c.positionStale)
      .sort((a, b) => a.score - b.score);

    if (candidates.length === 0) return null;
    const { score: _s, ...best } = candidates[0];
    return best;
  };

  const chosenUnits: UnitRecommendation[] = [];

  if (triage.needsAdvancedAmbulance) {
    const als = pickBestUnit((u) => u.type === 'AMBULANCE_ALS', 'Primary ambulance (ALS)');
    if (als) chosenUnits.push(als);
    else {
      const blsFallback = pickBestUnit((u) => u.type === 'AMBULANCE_BLS', 'Fallback ambulance (BLS — no ALS available)');
      if (blsFallback) {
        blsFallback.reasons.push('No fresh ALS ambulance available; recommending nearest BLS as temporary bridge.');
        chosenUnits.push(blsFallback);
      }
      unmetNeeds.push('No available Advanced Life Support (ALS) ambulance with fresh position.');
    }
  } else if (triage.level === 'D2') {
    const amb = pickBestUnit(
      (u) => u.type === 'AMBULANCE_BLS' || u.type === 'AMBULANCE_ALS',
      'Primary ambulance (BLS preferred)',
      (u) => (u.type === 'AMBULANCE_ALS' ? 3.0 : 0)
    );
    if (amb) chosenUnits.push(amb);
    else unmetNeeds.push('No available ambulance with fresh position — queue incident and alert dispatcher.');
  }

  if (triage.needsPolice) {
    const pol = pickBestUnit((u) => u.type === 'POLICE', 'Traffic & scene control (Police)');
    if (pol) chosenUnits.push(pol);
    else unmetNeeds.push('No available police unit with fresh position.');
  }

  if (triage.needsFireRescue) {
    const fire = pickBestUnit((u) => u.type === 'FIRE_RESCUE', 'Fire & rescue unit');
    if (fire) chosenUnits.push(fire);
    else unmetNeeds.push('Fire/rescue requested by flags, but no available unit.');
  }

  if (triage.needsVolunteer) {
    const vol = pickBestUnit(
      (u) => u.type === 'VOLUNTEER' && Boolean(u.volunteerConsent),
      'Consenting first-aid volunteer (D1 support)'
    );
    if (vol) chosenUnits.push(vol);
  }

  const hospitalRec = chooseHospital(
    incident.latitude,
    incident.longitude,
    triage.level,
    triage.requiredCapabilities,
    hospitals,
    closures,
    nowMs,
    trafficFactor,
    weatherFactor
  );

  return {
    units: chosenUnits,
    hospital: hospitalRec,
    unmetNeeds,
    potentialDuplicateIds
  };
}

export function chooseHospital(
  lat: number,
  lng: number,
  level: DispatchLevel,
  requiredCaps: HospitalCapability[],
  hospitals: Hospital[],
  closures: RoadClosure[],
  nowMs: number,
  trafficFactor = 1.0,
  weatherFactor = 1.0
): HospitalRecommendation | null {
  if (hospitals.length === 0) return null;

  const evaluated = hospitals.map((h) => {
    const baseRoute = estimateStraightLineRoute(lat, lng, h.latitude, h.longitude, trafficFactor, weatherFactor);
    const closure = isRouteAffectedByClosure(lat, lng, h.latitude, h.longitude, closures);
    const route = closure
      ? {
          ...baseRoute,
          distanceKm: Number((baseRoute.distanceKm * 1.4).toFixed(2)),
          etaMinutes: Number((baseRoute.etaMinutes * 1.5).toFixed(1)),
          note: `Detour applied around closed road: ${closure.label}.`
        }
      : baseRoute;
    const matched = requiredCaps.filter((c) => hospitalHasCapability(h, c));
    const missing = requiredCaps.filter((c) => !hospitalHasCapability(h, c));
    const availableEmergency = Math.max(0, h.emergencyBeds - h.reservedEmergencyBeds);
    const readinessAgeMinutes = Math.max(0, Math.round((nowMs - h.readinessUpdatedAt) / 60000));
    const readinessUnconfirmed = readinessAgeMinutes > STALE_READINESS_MAX_MINUTES;
    const fullyCapable = missing.length === 0;
    const acceptable = h.accepting && availableEmergency > 0;
    return {
      hospital: h,
      route,
      matchedCapabilities: matched,
      missingCapabilities: missing,
      readinessAgeMinutes,
      readinessUnconfirmed,
      fullyCapable,
      acceptable,
      availableEmergency
    };
  });

  const qualified = evaluated
    .filter((e) => e.fullyCapable && e.acceptable)
    .sort((a, b) => {
      if (a.route.etaMinutes !== b.route.etaMinutes) return a.route.etaMinutes - b.route.etaMinutes;
      // Tie-breaker: confirmed readiness, then available beds
      if (a.readinessUnconfirmed !== b.readinessUnconfirmed) return a.readinessUnconfirmed ? 1 : -1;
      return b.availableEmergency - a.availableEmergency;
    });

  const warnings: string[] = [];

  if (qualified.length > 0) {
    const chosen = qualified[0];
    if (qualified.length === 1) {
      warnings.push('Only one suitable accepting hospital available — no backup hospital.');
    }
    if (chosen.readinessUnconfirmed) {
      warnings.push(`Readiness is ${chosen.readinessAgeMinutes} min old (>30 min unconfirmed). Prompt manual phone check.`);
    }
    if (chosen.route.etaMinutes > 60) {
      warnings.push('No suitable hospital within 60 minutes. Flagged for wider search / stabilisation clinic.');
    }
    return {
      hospital: chosen.hospital,
      route: chosen.route,
      matchedCapabilities: chosen.matchedCapabilities,
      missingCapabilities: chosen.missingCapabilities,
      readinessAgeMinutes: chosen.readinessAgeMinutes,
      readinessUnconfirmed: chosen.readinessUnconfirmed,
      warnings
    };
  }

  // Fallback when no hospital meets all required capabilities & accepting status
  const byEta = [...evaluated].sort((a, b) => a.route.etaMinutes - b.route.etaMinutes);
  const nearest = byEta[0];
  warnings.push(
    level === 'D1'
      ? 'No fully capable accepting hospital found — offering nearest ED for emergency stabilisation and alerting dispatcher.'
      : 'No fully capable accepting hospital found — showing nearest emergency department.'
  );
  if (nearest.missingCapabilities.length > 0) {
    warnings.push(`Missing capabilities: ${nearest.missingCapabilities.join(', ')}.`);
  }
  if (!nearest.hospital.accepting || nearest.availableEmergency === 0) {
    warnings.push('Hospital is marked full or not accepting — call manually before diversion.');
  }
  if (nearest.readinessUnconfirmed) {
    warnings.push(`Readiness unconfirmed (${nearest.readinessAgeMinutes} min old). Prompt manual call.`);
  }

  const capableLater = evaluated
    .filter((e) => e.fullyCapable && e.hospital.hospitalId !== nearest.hospital.hospitalId)
    .sort((a, b) => a.route.etaMinutes - b.route.etaMinutes)[0];

  return {
    hospital: nearest.hospital,
    route: nearest.route,
    matchedCapabilities: nearest.matchedCapabilities,
    missingCapabilities: nearest.missingCapabilities,
    readinessAgeMinutes: nearest.readinessAgeMinutes,
    readinessUnconfirmed: nearest.readinessUnconfirmed,
    warnings,
    stabiliseThenTransferOption:
      level === 'D1' && capableLater
        ? {
            directHospital: capableLater.hospital,
            directEtaMinutes: capableLater.route.etaMinutes,
            stabiliseEtaMinutes: nearest.route.etaMinutes
          }
        : undefined
  };
}
