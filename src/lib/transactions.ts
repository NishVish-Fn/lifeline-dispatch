import type {
  AuditLogEntry,
  DispatchUnit,
  Hospital,
  IncidentDispatchState,
  UserRole
} from '../types/domain';

/**
 * Pure optimistic-concurrency transaction helper mirroring Firestore `runTransaction`.
 * Ensures:
 * - Two dispatchers cannot assign the same unit simultaneously.
 * - Multi-patient hospital bed reservations are atomic (all-or-nothing).
 * - Duplicate calls with the same idempotencyKey are safely no-ops.
 */
export interface DispatchStoreSnapshot {
  units: DispatchUnit[];
  hospitals: Hospital[];
  dispatchStates: Record<string, IncidentDispatchState>;
  auditLog: AuditLogEntry[];
  processedKeys: string[];
}

export interface TransactionResult {
  ok: boolean;
  reason: string;
  idempotentReplay?: boolean;
  next: DispatchStoreSnapshot;
}

export function txAssignUnitsAndReserveBeds(
  snapshot: DispatchStoreSnapshot,
  params: {
    idempotencyKey: string;
    incidentId: string;
    unitIds: string[];
    expectedVersion: number;
    hospitalReservations?: Array<{ hospitalId: string; beds: number }>;
    actorName: string;
    actorRole: UserRole;
    reason: string;
    overridden?: boolean;
    overrideReason?: string;
    nowMs: number;
  }
): TransactionResult {
  if (snapshot.processedKeys.includes(params.idempotencyKey)) {
    return {
      ok: true,
      idempotentReplay: true,
      reason: 'Action already applied (idempotent replay).',
      next: snapshot
    };
  }

  const currentDispatch = snapshot.dispatchStates[params.incidentId];
  if (!currentDispatch) {
    return { ok: false, reason: `Incident ${params.incidentId} not found.`, next: snapshot };
  }
  if (currentDispatch.version !== params.expectedVersion) {
    return {
      ok: false,
      reason: `Conflict: ${params.incidentId} was modified by another dispatcher (version ${currentDispatch.version} != ${params.expectedVersion}).`,
      next: snapshot
    };
  }

  // Verify every unit is still available (prevent double assignment!)
  const uniqueUnitIds = Array.from(new Set(params.unitIds));
  for (const uid of uniqueUnitIds) {
    const u = snapshot.units.find((x) => x.unitId === uid);
    if (!u) {
      return { ok: false, reason: `Unit ${uid} does not exist.`, next: snapshot };
    }
    if (u.status !== 'available' && u.activeIncidentId !== params.incidentId) {
      return {
        ok: false,
        reason: `Double-assignment blocked: ${u.callSign} is already ${u.status} (incident ${u.activeIncidentId ?? 'none'}).`,
        next: snapshot
      };
    }
  }

  // Verify atomic bed reservations
  const reservations = params.hospitalReservations ?? [];
  for (const res of reservations) {
    const h = snapshot.hospitals.find((x) => x.hospitalId === res.hospitalId);
    if (!h) {
      return { ok: false, reason: `Hospital ${res.hospitalId} does not exist.`, next: snapshot };
    }
    const free = h.emergencyBeds - h.reservedEmergencyBeds;
    if (free < res.beds) {
      return {
        ok: false,
        reason: `Bed reservation conflict at ${h.shortName}: requested ${res.beds}, available ${Math.max(0, free)}.`,
        next: snapshot
      };
    }
  }

  const nextUnits = snapshot.units.map((u) =>
    uniqueUnitIds.includes(u.unitId)
      ? { ...u, status: 'assigned' as const, activeIncidentId: params.incidentId }
      : u
  );

  const nextHospitals = snapshot.hospitals.map((h) => {
    const add = reservations
      .filter((r) => r.hospitalId === h.hospitalId)
      .reduce((sum, r) => sum + r.beds, 0);
    return add > 0 ? { ...h, reservedEmergencyBeds: h.reservedEmergencyBeds + add } : h;
  });

  const nextDispatch: IncidentDispatchState = {
    ...currentDispatch,
    status: 'DISPATCHED',
    assignedUnitIds: uniqueUnitIds,
    recommendedHospitalId: reservations[0]?.hospitalId ?? currentDispatch.recommendedHospitalId,
    confirmedBy: params.actorName,
    confirmedAt: params.nowMs,
    overridden: Boolean(params.overridden),
    overrideReason: params.overrideReason,
    version: currentDispatch.version + 1
  };

  const logEntry: AuditLogEntry = {
    logId: `LOG-${params.nowMs}-${Math.floor(Math.random() * 999)}`,
    timestamp: params.nowMs,
    actorName: params.actorName,
    actorRole: params.actorRole,
    action: params.overridden ? 'DISPATCH_OVERRIDDEN' : 'DISPATCH_CONFIRMED',
    incidentId: params.incidentId,
    inputs: {
      unitIds: uniqueUnitIds,
      hospitalReservations: reservations,
      idempotencyKey: params.idempotencyKey
    },
    reason: params.reason
  };

  return {
    ok: true,
    reason: `Assigned ${uniqueUnitIds.join(', ')} atomically.`,
    next: {
      units: nextUnits,
      hospitals: nextHospitals,
      dispatchStates: { ...snapshot.dispatchStates, [params.incidentId]: nextDispatch },
      auditLog: [logEntry, ...snapshot.auditLog].slice(0, 100),
      processedKeys: [...snapshot.processedKeys, params.idempotencyKey].slice(-200)
    }
  };
}

export function txReleaseIncidentResources(
  snapshot: DispatchStoreSnapshot,
  params: {
    incidentId: string;
    hospitalIdToRelease?: string | null;
    bedsToRelease?: number;
    actorName: string;
    actorRole: UserRole;
    reason: string;
    nowMs: number;
  }
): TransactionResult {
  const ds = snapshot.dispatchStates[params.incidentId];
  if (!ds) {
    return { ok: false, reason: `Incident ${params.incidentId} not found.`, next: snapshot };
  }

  const nextUnits = snapshot.units.map((u) =>
    ds.assignedUnitIds.includes(u.unitId) || u.activeIncidentId === params.incidentId
      ? { ...u, status: 'available' as const, activeIncidentId: null }
      : u
  );

  const releaseBeds = params.bedsToRelease ?? 1;
  const nextHospitals = snapshot.hospitals.map((h) =>
    params.hospitalIdToRelease && h.hospitalId === params.hospitalIdToRelease
      ? { ...h, reservedEmergencyBeds: Math.max(0, h.reservedEmergencyBeds - releaseBeds) }
      : h
  );

  const nextDispatch: IncidentDispatchState = {
    ...ds,
    status: 'CANCELLED',
    assignedUnitIds: [],
    version: ds.version + 1
  };

  const logEntry: AuditLogEntry = {
    logId: `LOG-${params.nowMs}-${Math.floor(Math.random() * 999)}`,
    timestamp: params.nowMs,
    actorName: params.actorName,
    actorRole: params.actorRole,
    action: 'INCIDENT_STAND_DOWN',
    incidentId: params.incidentId,
    inputs: {
      releasedUnits: ds.assignedUnitIds,
      releasedHospitalId: params.hospitalIdToRelease ?? null,
      releasedBeds: params.hospitalIdToRelease ? releaseBeds : 0
    },
    reason: params.reason
  };

  return {
    ok: true,
    reason: `Released ${ds.assignedUnitIds.length} unit(s) and reserved bed(s).`,
    next: {
      units: nextUnits,
      hospitals: nextHospitals,
      dispatchStates: { ...snapshot.dispatchStates, [params.incidentId]: nextDispatch },
      auditLog: [logEntry, ...snapshot.auditLog].slice(0, 100),
      processedKeys: snapshot.processedKeys
    }
  };
}

/**
 * Simple sliding-window rate limiter to flag fake or repeated citizen reports rather than silently discarding.
 */
export function checkReportRateLimit(
  userId: string,
  recentEventsByUser: Record<string, number[]>,
  nowMs: number,
  windowMs = 60_000,
  maxReports = 2
): { flagged: boolean; countInWindow: number; reason: string | null } {
  const history = (recentEventsByUser[userId] ?? []).filter((t) => nowMs - t <= windowMs);
  const countInWindow = history.length + 1;
  if (countInWindow > maxReports) {
    return {
      flagged: true,
      countInWindow,
      reason: `Rate-limit flag: ${countInWindow} reports from user ${userId} within ${windowMs / 1000} s (flagged for review, not discarded).`
    };
  }
  return { flagged: false, countInWindow, reason: null };
}
