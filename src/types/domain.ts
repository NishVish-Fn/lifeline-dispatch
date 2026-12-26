export type UserRole = 'user' | 'dispatcher' | 'backup_dispatcher' | 'responder' | 'hospital';

export type AppUserResponse = 'HELP' | 'SAFE' | 'NO_RESPONSE' | 'CANCELLED' | 'PENDING';
export type AppIncidentState = 'PENDING' | 'ESCALATED' | 'CANCELLED' | 'RESOLVED';

/**
 * Shared read-only contract with the LIFELINE Android app (`incidents` collection).
 * Dispatch code must never overwrite these fields.
 */
export interface AppIncident {
  incidentId: string;
  userId: string;
  displayName: string;
  eventTimestamp: number;
  escalationTimestamp: number | null;
  latitude: number | null;
  longitude: number | null;
  locationAccuracyMeters: number | null;
  locationTimestamp: number | null;
  priority: string;
  score: number;
  userResponse: AppUserResponse;
  deliveryStatus: string;
  state: AppIncidentState;
}

export type DispatchLevel = 'D1' | 'D2' | 'D3';
export type TriBoolean = 'yes' | 'no' | 'unknown';

export interface TriageAnswers {
  conscious: TriBoolean;
  breathingNormally: TriBoolean;
  heavyBleeding: TriBoolean;
  headNeckBackInjury: TriBoolean;
  chestInjury: TriBoolean;
  limbFracture: TriBoolean;
  trapped: TriBoolean;
  patientCount: number | 'unknown';
  updatedAt?: number;
  updatedByRole?: 'responder' | 'dispatcher';
}

export type HospitalCapability =
  | 'resuscitate'
  | 'surgery'
  | 'blood'
  | 'icu'
  | 'ct'
  | 'neurosurgery'
  | 'orthopaedics'
  | 'generalEmergency';

export type UnitType = 'AMBULANCE_ALS' | 'AMBULANCE_BLS' | 'POLICE' | 'FIRE_RESCUE' | 'VOLUNTEER';
export type UnitStatus = 'available' | 'assigned' | 'en_route' | 'on_scene' | 'transporting' | 'offline';

export interface DispatchUnit {
  unitId: string;
  callSign: string;
  type: UnitType;
  label: string;
  capabilities: string[];
  latitude: number;
  longitude: number;
  locationUpdatedAt: number;
  status: UnitStatus;
  activeIncidentId: string | null;
  homeZone: string;
  fictional: true;
  volunteerConsent?: boolean;
}

export type TraumaLevel = 'L1' | 'L2' | 'L3' | 'CLINIC';

export interface Hospital {
  hospitalId: string;
  name: string;
  shortName: string;
  zone: string;
  latitude: number;
  longitude: number;
  traumaLevel: TraumaLevel;
  emergencyBeds: number;
  reservedEmergencyBeds: number;
  icuBeds: number;
  ventilators: number;
  hasNeurosurgery: boolean;
  hasOrthopaedics: boolean;
  hasCT: boolean;
  hasBlood: boolean;
  hasSurgery: boolean;
  canResuscitate: boolean;
  accepting: boolean;
  readinessUpdatedAt: number;
  fictional: true;
}

export type DispatchStatus =
  | 'PENDING_APP'
  | 'AWAITING_CONFIRMATION'
  | 'DISPATCHED'
  | 'EN_ROUTE'
  | 'ON_SCENE'
  | 'TRANSPORTING'
  | 'HANDED_OVER'
  | 'SAFE_PENDING_CONFIRM'
  | 'CANCELLED'
  | 'QUEUED_NO_UNITS'
  | 'OUTSIDE_SERVICE_AREA'
  | 'NO_LOCATION';

export interface HazardFlags {
  fire: boolean;
  entrapment: boolean;
  hazard: boolean;
}

export interface RouteEstimate {
  distanceKm: number;
  etaMinutes: number;
  source: 'osrm' | 'ors' | 'straight-line-fallback' | 'cached';
  coordinates: Array<[number, number]>;
  note?: string;
  alternativesChecked?: number;
  avoidedClosure?: boolean;
  optimizationReason?: string;
  fromLabel?: string;
  toLabel?: string;
  rejectedAlternatives?: Array<{
    distanceKm: number;
    etaMinutes: number;
    reason: string;
    coordinates: Array<[number, number]>;
  }>;
}

export interface UnitRecommendation {
  unit: DispatchUnit;
  roleLabel: string;
  route: RouteEstimate;
  positionAgeSeconds: number;
  positionStale: boolean;
  reasons: string[];
  penaltyScore: number;
}

export interface HospitalRecommendation {
  hospital: Hospital;
  route: RouteEstimate;
  matchedCapabilities: HospitalCapability[];
  missingCapabilities: HospitalCapability[];
  readinessAgeMinutes: number;
  readinessUnconfirmed: boolean;
  warnings: string[];
  stabiliseThenTransferOption?: {
    directHospital: Hospital;
    directEtaMinutes: number;
    stabiliseEtaMinutes: number;
  };
}

export interface IncidentDispatchState {
  incidentId: string;
  status: DispatchStatus;
  triageAnswers: TriageAnswers;
  hazards: HazardFlags;
  assignedUnitIds: string[];
  recommendedHospitalId: string | null;
  confirmedBy?: string;
  confirmedAt?: number;
  overridden?: boolean;
  overrideReason?: string;
  duplicateOf?: string | null;
  potentialDuplicateIds?: string[];
  notes: string[];
  flags: string[];
  version: number;
}

export interface AuditLogEntry {
  logId: string;
  timestamp: number;
  actorName: string;
  actorRole: UserRole;
  action: string;
  incidentId: string | null;
  inputs: Record<string, unknown>;
  reason: string;
}

export interface RoadClosure {
  id: string;
  label: string;
  latitude: number;
  longitude: number;
  radiusMeters: number;
  active: boolean;
}
