import { createBengaluruSeed } from '../data/bengaluruSeed';
import type {
  AppIncident,
  AuditLogEntry,
  DispatchUnit,
  Hospital,
  IncidentDispatchState,
  RoadClosure
} from '../types/domain';
import { EMPTY_TRIAGE_ANSWERS } from './triage';

export interface SimulationScenario {
  id: string;
  category: 'Core' | 'Clinical' | 'Limited Hospital' | 'Extreme';
  title: string;
  description: string;
  build: (nowMs: number) => {
    incidents: AppIncident[];
    dispatchStates: Record<string, IncidentDispatchState>;
    units: DispatchUnit[];
    hospitals: Hospital[];
    closures: RoadClosure[];
    auditLog: AuditLogEntry[];
    routingServiceDown?: boolean;
    offlineBanner?: string | null;
  };
}

const makeIncident = (
  id: string,
  name: string,
  lat: number | null,
  lng: number | null,
  score: number,
  userResponse: AppIncident['userResponse'],
  state: AppIncident['state'],
  nowMs: number,
  accuracy = 15,
  locAgeSec = 15
): AppIncident => ({
  incidentId: id,
  userId: `usr-${id.toLowerCase()}`,
  displayName: name,
  eventTimestamp: nowMs - 40_000,
  escalationTimestamp: state === 'ESCALATED' ? nowMs - 25_000 : null,
  latitude: lat,
  longitude: lng,
  locationAccuracyMeters: lat === null ? null : accuracy,
  locationTimestamp: lat === null ? null : nowMs - locAgeSec * 1000,
  priority: score >= 80 ? 'CRITICAL' : score >= 55 ? 'HIGH' : 'LOW',
  score,
  userResponse,
  deliveryStatus: lat === null ? 'DEGRADED_NO_GPS' : 'DELIVERED',
  state
});

const emptyState = (id: string, notes: string[], flags: string[] = []): IncidentDispatchState => ({
  incidentId: id,
  status: 'AWAITING_CONFIRMATION',
  triageAnswers: { ...EMPTY_TRIAGE_ANSWERS },
  hazards: { fire: false, entrapment: false, hazard: false },
  assignedUnitIds: [],
  recommendedHospitalId: null,
  notes,
  flags,
  version: 1
});

export const SCENARIOS: SimulationScenario[] = [
  {
    id: 'default-bengaluru',
    category: 'Core',
    title: 'Default Bengaluru control room (6 mixed incidents)',
    description: 'D1 unconfirmed, D1 en route, stale location, possible duplicate, pending app, and missing GPS.',
    build: (now) => createBengaluruSeed(now)
  },
  {
    id: 'one-crash',
    category: 'Core',
    title: 'One crash (single D1 HELP)',
    description: 'Clean single D1 escalation with fresh GPS and all resources available.',
    build: (now) => {
      const base = createBengaluruSeed(now);
      const inc = makeIncident('INC-ONE-01', 'Arjun Verma', 12.9718, 77.6412, 91, 'HELP', 'ESCALATED', now);
      return {
        ...base,
        incidents: [inc],
        dispatchStates: { [inc.incidentId]: emptyState(inc.incidentId, ['Single D1 crash scenario.']) },
        units: base.units.map((u) => ({ ...u, status: 'available', activeIncidentId: null }))
      };
    }
  },
  {
    id: 'five-crashes-three-ambs',
    category: 'Core',
    title: 'Five crashes with three ambulances (Hungarian burst)',
    description: 'Simultaneous demand exceeding ambulance supply — ideal for testing Hungarian assignment vs FCFS.',
    build: (now) => {
      const base = createBengaluruSeed(now);
      const list = [
        makeIncident('INC-B5-01', 'Reporter A', 12.9718, 77.6412, 94, 'HELP', 'ESCALATED', now),
        makeIncident('INC-B5-02', 'Reporter B', 12.9352, 77.6245, 89, 'NO_RESPONSE', 'ESCALATED', now),
        makeIncident('INC-B5-03', 'Reporter C', 13.0285, 77.5892, 66, 'NO_RESPONSE', 'ESCALATED', now),
        makeIncident('INC-B5-04', 'Reporter D', 12.9756, 77.6066, 85, 'HELP', 'ESCALATED', now),
        makeIncident('INC-B5-05', 'Reporter E', 12.9279, 77.5831, 61, 'NO_RESPONSE', 'ESCALATED', now)
      ];
      return {
        ...base,
        incidents: list,
        dispatchStates: Object.fromEntries(
          list.map((i) => [i.incidentId, emptyState(i.incidentId, ['Burst scenario — 5 crashes, 3 fresh ambulances.'])])
        ),
        units: base.units
          .filter((u) => ['AMB-A1', 'AMB-A3', 'AMB-B1', 'POL-01', 'VOL-07'].includes(u.unitId))
          .map((u) => ({ ...u, status: 'available', activeIncidentId: null }))
      };
    }
  },
  {
    id: 'no-units',
    category: 'Core',
    title: 'No units available',
    description: 'All ambulances busy or offline; incident must queue and alert dispatcher.',
    build: (now) => {
      const base = createBengaluruSeed(now);
      const inc = makeIncident('INC-NOUNIT-01', 'Kavya Iyer', 12.9718, 77.6412, 92, 'HELP', 'ESCALATED', now);
      return {
        ...base,
        incidents: [inc],
        dispatchStates: { [inc.incidentId]: emptyState(inc.incidentId, ['Zero units available.'], ['QUEUED_NO_UNITS']) },
        units: base.units.map((u) => ({ ...u, status: 'offline', activeIncidentId: null }))
      };
    }
  },
  {
    id: 'blocked-road',
    category: 'Core',
    title: 'Blocked road (detour applied)',
    description: 'Active closure forces routing detour penalty and re-routing alert.',
    build: (now) => {
      const base = createBengaluruSeed(now);
      return {
        ...base,
        closures: [
          { id: 'CLR-SIM-1', label: '100 Feet Road waterlogging', latitude: 12.975, longitude: 77.641, radiusMeters: 420, active: true }
        ]
      };
    }
  },
  {
    id: 'full-hospital',
    category: 'Limited Hospital',
    title: 'Full / declining hospitals (D1 stabilisation fallback)',
    description: 'No accepting hospital with free beds; D1 still displays nearest facility for stabilisation.',
    build: (now) => {
      const base = createBengaluruSeed(now);
      const inc = makeIncident('INC-FULL-01', 'Vikram Rao', 12.9718, 77.6412, 95, 'HELP', 'ESCALATED', now);
      return {
        ...base,
        incidents: [inc],
        dispatchStates: {
          [inc.incidentId]: {
            ...emptyState(inc.incidentId, ['All hospitals full/not accepting.']),
            triageAnswers: { ...EMPTY_TRIAGE_ANSWERS, heavyBleeding: 'yes', patientCount: 1 }
          }
        },
        hospitals: base.hospitals.map((h) => ({ ...h, accepting: false, reservedEmergencyBeds: h.emergencyBeds }))
      };
    }
  },
  {
    id: 'routing-down',
    category: 'Core',
    title: 'Routing service down (straight-line fallback)',
    description: 'External routing API disabled; all ETAs explicitly marked straight-line fallback.',
    build: (now) => ({ ...createBengaluruSeed(now), routingServiceDown: true })
  },
  {
    id: 'stale-hospital',
    category: 'Limited Hospital',
    title: 'Stale hospital readiness (>30 min unconfirmed)',
    description: 'Hospital readiness older than 30 minutes kept as candidate with manual phone call prompt.',
    build: (now) => {
      const base = createBengaluruSeed(now);
      return {
        ...base,
        hospitals: base.hospitals.map((h) => ({ ...h, readinessUpdatedAt: now - 52 * 60_000 }))
      };
    }
  },
  {
    id: 'case-worsening',
    category: 'Clinical',
    title: 'Case worsening en route (fracture → head/spine & unresponsive)',
    description: 'New responder triage escalates D2 to D1 and updates required hospital capability to CT + neurosurgery.',
    build: (now) => {
      const base = createBengaluruSeed(now);
      const inc = makeIncident('INC-WORSEN-01', 'Deepak Nair', 12.9352, 77.6245, 62, 'NO_RESPONSE', 'ESCALATED', now);
      return {
        ...base,
        incidents: [inc],
        dispatchStates: {
          [inc.incidentId]: {
            ...emptyState(inc.incidentId, ['Initially reported limb fracture; patient deteriorated en route.']),
            status: 'EN_ROUTE',
            assignedUnitIds: ['AMB-B1'],
            triageAnswers: {
              ...EMPTY_TRIAGE_ANSWERS,
              conscious: 'no',
              breathingNormally: 'no',
              headNeckBackInjury: 'yes',
              limbFracture: 'yes',
              updatedByRole: 'responder',
              updatedAt: now - 10_000
            }
          }
        }
      };
    }
  },
  {
    id: 'outside-service-area',
    category: 'Extreme',
    title: 'Outside service area (Mysuru coordinates)',
    description: 'Incident falls outside Bengaluru bounds — flagged for manual handling.',
    build: (now) => {
      const base = createBengaluruSeed(now);
      const inc = makeIncident('INC-OUT-01', 'Nikhil Shetty', 12.2958, 76.6394, 88, 'HELP', 'ESCALATED', now);
      return {
        ...base,
        incidents: [inc],
        dispatchStates: {
          [inc.incidentId]: {
            ...emptyState(inc.incidentId, ['Outside Bengaluru service area bounding box.'], ['OUTSIDE_SERVICE_AREA']),
            status: 'OUTSIDE_SERVICE_AREA'
          }
        }
      };
    }
  },
  {
    id: 'offline-db-failure',
    category: 'Extreme',
    title: 'Database / free-quota offline warning',
    description: 'Simulates Firebase quota or network loss; displays explicit stale-data warning.',
    build: (now) => ({
      ...createBengaluruSeed(now),
      offlineBanner: 'Firestore connection unavailable / free quota exhausted (simulated). Displaying cached snapshot — do not treat as live.'
    })
  }
];
