import type {
  AppIncident,
  AuditLogEntry,
  DispatchUnit,
  Hospital,
  IncidentDispatchState,
  RoadClosure
} from '../types/domain';
import { EMPTY_TRIAGE_ANSWERS } from '../lib/triage';

export function createBengaluruSeed(nowMs: number): {
  incidents: AppIncident[];
  dispatchStates: Record<string, IncidentDispatchState>;
  units: DispatchUnit[];
  hospitals: Hospital[];
  closures: RoadClosure[];
  auditLog: AuditLogEntry[];
} {
  const sec = (s: number) => nowMs - s * 1000;
  const min = (m: number) => nowMs - m * 60 * 1000;

  const incidents: AppIncident[] = [
    {
      incidentId: 'INC-2612-014',
      userId: 'usr-demo-101',
      displayName: 'Karthik Reddy',
      eventTimestamp: sec(42),
      escalationTimestamp: sec(24),
      latitude: 12.9718,
      longitude: 77.6412,
      locationAccuracyMeters: 14,
      locationTimestamp: sec(18),
      priority: 'CRITICAL',
      score: 92,
      userResponse: 'HELP',
      deliveryStatus: 'DELIVERED',
      state: 'ESCALATED'
    },
    {
      incidentId: 'INC-2612-015',
      userId: 'usr-demo-102',
      displayName: 'Ananya Rao',
      eventTimestamp: sec(96),
      escalationTimestamp: sec(61),
      latitude: 12.9352,
      longitude: 77.6245,
      locationAccuracyMeters: 19,
      locationTimestamp: sec(29),
      priority: 'HIGH',
      score: 86,
      userResponse: 'NO_RESPONSE',
      deliveryStatus: 'DELIVERED',
      state: 'ESCALATED'
    },
    {
      incidentId: 'INC-2612-016',
      userId: 'usr-demo-103',
      displayName: 'Suresh Gowda',
      eventTimestamp: min(3.4),
      escalationTimestamp: min(2.8),
      latitude: 12.9896,
      longitude: 77.5944,
      locationAccuracyMeters: 165,
      locationTimestamp: min(4.2),
      priority: 'MEDIUM',
      score: 68,
      userResponse: 'NO_RESPONSE',
      deliveryStatus: 'DELIVERED',
      state: 'ESCALATED'
    },
    {
      incidentId: 'INC-2612-017',
      userId: 'usr-demo-104',
      displayName: 'Divya Krishnan',
      eventTimestamp: sec(55),
      escalationTimestamp: null,
      latitude: 12.9721,
      longitude: 77.6415,
      locationAccuracyMeters: 22,
      locationTimestamp: sec(32),
      priority: 'HIGH',
      score: 79,
      userResponse: 'NO_RESPONSE',
      deliveryStatus: 'DELIVERED',
      state: 'ESCALATED'
    },
    {
      incidentId: 'INC-2612-018',
      userId: 'usr-demo-105',
      displayName: 'Rohan Desai',
      eventTimestamp: min(2.1),
      escalationTimestamp: null,
      latitude: 12.9279,
      longitude: 77.5831,
      locationAccuracyMeters: 31,
      locationTimestamp: sec(48),
      priority: 'LOW',
      score: 38,
      userResponse: 'NO_RESPONSE',
      deliveryStatus: 'DELIVERED',
      state: 'PENDING'
    },
    {
      incidentId: 'INC-2612-019',
      userId: 'usr-demo-106',
      displayName: 'Priya Menon',
      eventTimestamp: sec(74),
      escalationTimestamp: sec(39),
      latitude: null,
      longitude: null,
      locationAccuracyMeters: null,
      locationTimestamp: null,
      priority: 'MEDIUM',
      score: 64,
      userResponse: 'HELP',
      deliveryStatus: 'DEGRADED_NO_GPS',
      state: 'ESCALATED'
    }
  ];

  const dispatchStates: Record<string, IncidentDispatchState> = {
    'INC-2612-014': {
      incidentId: 'INC-2612-014',
      status: 'AWAITING_CONFIRMATION',
      triageAnswers: {
        ...EMPTY_TRIAGE_ANSWERS,
        heavyBleeding: 'yes',
        patientCount: 1,
        updatedAt: sec(15),
        updatedByRole: 'dispatcher'
      },
      hazards: { fire: false, entrapment: false, hazard: false },
      assignedUnitIds: [],
      recommendedHospitalId: 'HOSP-DEMO-01',
      notes: ['Caller reported heavy bleeding near 100 Feet Road junction. Suspected two-wheeler crash.'],
      flags: ['D1_UNCONFIRMED_ESCALATION'],
      version: 2
    },
    'INC-2612-015': {
      incidentId: 'INC-2612-015',
      status: 'EN_ROUTE',
      triageAnswers: { ...EMPTY_TRIAGE_ANSWERS },
      hazards: { fire: false, entrapment: false, hazard: false },
      assignedUnitIds: ['AMB-A2', 'POL-02'],
      recommendedHospitalId: 'HOSP-DEMO-02',
      confirmedBy: 'Meera Nair (Dispatcher)',
      confirmedAt: sec(44),
      notes: ['Confirmed D1 sensor escalation (no response, score 86). AMB-A2 and POL-02 dispatched.'],
      flags: [],
      version: 3
    },
    'INC-2612-016': {
      incidentId: 'INC-2612-016',
      status: 'AWAITING_CONFIRMATION',
      triageAnswers: { ...EMPTY_TRIAGE_ANSWERS },
      hazards: { fire: false, entrapment: false, hazard: false },
      assignedUnitIds: [],
      recommendedHospitalId: 'HOSP-DEMO-03',
      notes: ['Location fix is older than event timestamp and low accuracy (±165 m). Verify landmark by call.'],
      flags: ['STALE_LOCATION'],
      version: 1
    },
    'INC-2612-017': {
      incidentId: 'INC-2612-017',
      status: 'AWAITING_CONFIRMATION',
      triageAnswers: { ...EMPTY_TRIAGE_ANSWERS },
      hazards: { fire: false, entrapment: false, hazard: false },
      assignedUnitIds: [],
      recommendedHospitalId: 'HOSP-DEMO-01',
      potentialDuplicateIds: ['INC-2612-014'],
      notes: ['Within 100 m and 2 min of INC-2612-014. Awaiting dispatcher confirmation before merging.'],
      flags: ['POSSIBLE_DUPLICATE'],
      version: 1
    },
    'INC-2612-018': {
      incidentId: 'INC-2612-018',
      status: 'PENDING_APP',
      triageAnswers: { ...EMPTY_TRIAGE_ANSWERS },
      hazards: { fire: false, entrapment: false, hazard: false },
      assignedUnitIds: [],
      recommendedHospitalId: null,
      notes: ['Pending app countdown. No dispatch recommended yet; watching.'],
      flags: ['APP_UNCONFIRMED'],
      version: 1
    },
    'INC-2612-019': {
      incidentId: 'INC-2612-019',
      status: 'NO_LOCATION',
      triageAnswers: { ...EMPTY_TRIAGE_ANSWERS },
      hazards: { fire: false, entrapment: false, hazard: false },
      assignedUnitIds: [],
      recommendedHospitalId: null,
      notes: ['GPS fix unavailable on reporter device. Do not invent coordinates.'],
      flags: ['NO_LOCATION'],
      version: 1
    }
  };

  const units: DispatchUnit[] = [
    {
      unitId: 'AMB-A1',
      callSign: 'AMB-A1 (ALS)',
      type: 'AMBULANCE_ALS',
      label: 'Indiranagar ALS 1',
      capabilities: ['ALS', 'Ventilator', 'Defibrillator', 'Trauma Kit'],
      latitude: 12.9784,
      longitude: 77.6408,
      locationUpdatedAt: sec(9),
      status: 'available',
      activeIncidentId: null,
      homeZone: 'East Bengaluru',
      fictional: true
    },
    {
      unitId: 'AMB-A2',
      callSign: 'AMB-A2 (ALS)',
      type: 'AMBULANCE_ALS',
      label: 'BTM / Silk Board ALS 2',
      capabilities: ['ALS', 'Ventilator', 'Defibrillator'],
      latitude: 12.9165,
      longitude: 77.6105,
      locationUpdatedAt: sec(7),
      status: 'en_route',
      activeIncidentId: 'INC-2612-015',
      homeZone: 'South-East Bengaluru',
      fictional: true
    },
    {
      unitId: 'AMB-A3',
      callSign: 'AMB-A3 (ALS)',
      type: 'AMBULANCE_ALS',
      label: 'Hebbal ALS 3',
      capabilities: ['ALS', 'Ventilator', 'Defibrillator'],
      latitude: 13.0285,
      longitude: 77.5892,
      locationUpdatedAt: sec(15),
      status: 'available',
      activeIncidentId: null,
      homeZone: 'North Bengaluru',
      fictional: true
    },
    {
      unitId: 'AMB-B1',
      callSign: 'AMB-B1 (BLS)',
      type: 'AMBULANCE_BLS',
      label: 'MG Road BLS 1',
      capabilities: ['BLS', 'Oxygen', 'Splinting'],
      latitude: 12.9756,
      longitude: 77.6066,
      locationUpdatedAt: sec(12),
      status: 'available',
      activeIncidentId: null,
      homeZone: 'Central Bengaluru',
      fictional: true
    },
    {
      unitId: 'AMB-B2',
      callSign: 'AMB-B2 (BLS)',
      type: 'AMBULANCE_BLS',
      label: 'Jayanagar BLS 2',
      capabilities: ['BLS', 'Oxygen', 'Splinting'],
      latitude: 12.9299,
      longitude: 77.5824,
      locationUpdatedAt: min(3.5),
      status: 'available',
      activeIncidentId: null,
      homeZone: 'South Bengaluru',
      fictional: true
    },
    {
      unitId: 'POL-01',
      callSign: 'POL-01',
      type: 'POLICE',
      label: 'Traffic Patrol Indiranagar',
      capabilities: ['Traffic Control', 'Scene Security'],
      latitude: 12.9682,
      longitude: 77.6345,
      locationUpdatedAt: sec(11),
      status: 'available',
      activeIncidentId: null,
      homeZone: 'East Bengaluru',
      fictional: true
    },
    {
      unitId: 'POL-02',
      callSign: 'POL-02',
      type: 'POLICE',
      label: 'Traffic Patrol Ejipura',
      capabilities: ['Traffic Control', 'Scene Security'],
      latitude: 12.9508,
      longitude: 77.6382,
      locationUpdatedAt: sec(8),
      status: 'en_route',
      activeIncidentId: 'INC-2612-015',
      homeZone: 'South-East Bengaluru',
      fictional: true
    },
    {
      unitId: 'FIRE-01',
      callSign: 'FIRE-01',
      type: 'FIRE_RESCUE',
      label: 'Ulsoor Rescue Tender',
      capabilities: ['Extrication', 'Fire Suppression', 'Hazmat Basic'],
      latitude: 12.9817,
      longitude: 77.6203,
      locationUpdatedAt: sec(21),
      status: 'available',
      activeIncidentId: null,
      homeZone: 'East Bengaluru',
      fictional: true
    },
    {
      unitId: 'VOL-07',
      callSign: 'VOL-07',
      type: 'VOLUNTEER',
      label: 'Trained Volunteer (Consenting)',
      capabilities: ['First Aid', 'Scene Check'],
      latitude: 12.9749,
      longitude: 77.6462,
      locationUpdatedAt: sec(14),
      status: 'available',
      activeIncidentId: null,
      homeZone: 'East Bengaluru',
      fictional: true,
      volunteerConsent: true
    }
  ];

  const hospitals: Hospital[] = [
    {
      hospitalId: 'HOSP-DEMO-01',
      name: 'Indiranagar Civic Trauma Centre (Demo)',
      shortName: 'Indiranagar Trauma (Demo)',
      zone: 'East Bengaluru',
      latitude: 12.9781,
      longitude: 77.6491,
      traumaLevel: 'L1',
      emergencyBeds: 8,
      reservedEmergencyBeds: 2,
      icuBeds: 4,
      ventilators: 5,
      hasNeurosurgery: true,
      hasOrthopaedics: true,
      hasCT: true,
      hasBlood: true,
      hasSurgery: true,
      canResuscitate: true,
      accepting: true,
      readinessUpdatedAt: min(4),
      fictional: true
    },
    {
      hospitalId: 'HOSP-DEMO-02',
      name: 'Koramangala Acute Care Hospital (Demo)',
      shortName: 'Koramangala Acute (Demo)',
      zone: 'South-East Bengaluru',
      latitude: 12.9275,
      longitude: 77.6271,
      traumaLevel: 'L2',
      emergencyBeds: 5,
      reservedEmergencyBeds: 1,
      icuBeds: 2,
      ventilators: 2,
      hasNeurosurgery: false,
      hasOrthopaedics: true,
      hasCT: true,
      hasBlood: true,
      hasSurgery: true,
      canResuscitate: true,
      accepting: true,
      readinessUpdatedAt: min(11),
      fictional: true
    },
    {
      hospitalId: 'HOSP-DEMO-03',
      name: 'Hebbal Neuro & Ortho Institute (Demo)',
      shortName: 'Hebbal Neuro (Demo)',
      zone: 'North Bengaluru',
      latitude: 13.0354,
      longitude: 77.597,
      traumaLevel: 'L1',
      emergencyBeds: 6,
      reservedEmergencyBeds: 0,
      icuBeds: 3,
      ventilators: 4,
      hasNeurosurgery: true,
      hasOrthopaedics: true,
      hasCT: true,
      hasBlood: true,
      hasSurgery: true,
      canResuscitate: true,
      accepting: true,
      readinessUpdatedAt: min(43), // Stale > 30 min!
      fictional: true
    },
    {
      hospitalId: 'HOSP-DEMO-04',
      name: 'Jayanagar General Clinic (Demo)',
      shortName: 'Jayanagar Clinic (Demo)',
      zone: 'South Bengaluru',
      latitude: 12.925,
      longitude: 77.5938,
      traumaLevel: 'CLINIC',
      emergencyBeds: 2,
      reservedEmergencyBeds: 2, // Full!
      icuBeds: 0,
      ventilators: 0,
      hasNeurosurgery: false,
      hasOrthopaedics: false,
      hasCT: false,
      hasBlood: false,
      hasSurgery: false,
      canResuscitate: true,
      accepting: false,
      readinessUpdatedAt: min(9),
      fictional: true
    }
  ];

  const closures: RoadClosure[] = [
    {
      id: 'CLR-01',
      label: 'Old Airport Rd metro work (simulated)',
      latitude: 12.9602,
      longitude: 77.6485,
      radiusMeters: 350,
      active: true
    }
  ];

  const auditLog: AuditLogEntry[] = [
    {
      logId: 'LOG-1003',
      timestamp: sec(44),
      actorName: 'Meera Nair',
      actorRole: 'dispatcher',
      action: 'DISPATCH_CONFIRMED',
      incidentId: 'INC-2612-015',
      inputs: { level: 'D1', units: ['AMB-A2', 'POL-02'], hospital: 'HOSP-DEMO-02', score: 86 },
      reason: 'Confirmed recommended D1 response for NO_RESPONSE sensor escalation (score 86).'
    },
    {
      logId: 'LOG-1002',
      timestamp: sec(32),
      actorName: 'System (Recommendation Engine)',
      actorRole: 'dispatcher',
      action: 'DUPLICATE_FLAGGED',
      incidentId: 'INC-2612-017',
      inputs: { candidateParent: 'INC-2612-014', distanceMeters: 46, timeDeltaSeconds: 13 },
      reason: 'Reported within 100 m and 2 min of INC-2612-014; awaiting dispatcher confirmation.'
    },
    {
      logId: 'LOG-1001',
      timestamp: sec(15),
      actorName: 'Meera Nair',
      actorRole: 'dispatcher',
      action: 'TRIAGE_UPDATED',
      incidentId: 'INC-2612-014',
      inputs: { heavyBleeding: 'yes', requiredCapabilities: ['surgery', 'blood', 'icu'] },
      reason: 'Caller reported heavy bleeding; escalated hospital filter to surgery, blood, and ICU.'
    }
  ];

  return { incidents, dispatchStates, units, hospitals, closures, auditLog };
}
