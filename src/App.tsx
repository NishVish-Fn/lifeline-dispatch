import { useEffect, useMemo, useRef, useState } from 'react';
import { createBengaluruSeed } from './data/bengaluruSeed';
import { BENGALURU_TRAFFIC_CORRIDORS, spatialTrafficAtCoord } from './data/trafficCorridors';
import { normalizeAppIncident, type RawApkIncidentPayload } from './lib/appContract';
import {
  buildApkIncidentFromAnalysis,
  parseApkSensorCsv,
  scoreSensorTrace,
  type CrashDetectionAnalysis
} from './lib/crashDetector';
import {
  commitFirestoreDispatchTransaction,
  getLiveFirebaseClients,
  subscribeLiveIncidents
} from './lib/firebaseLive';
import {
  advancePreArrivalOffer,
  allocateMultiplePatients,
  reassignOnResponderFailure,
  type PreArrivalOffer
} from './lib/hospitalWorkflow';
import { assignSimultaneousIncidents, type HungarianAssignment } from './lib/hungarian';
import {
  planMlAutoDispatch,
  trainDispatchModelWithKFoldCV,
  type TrainedDispatchMLModel
} from './lib/mlDispatchModel';
import { buildSingleIncidentRecommendation } from './lib/recommend';
import { fetchRoadRouteQueued } from './lib/routing';
import type { SimulationScenario } from './lib/scenarios';
import { moveAlongPolyline } from './lib/simulation';
import {
  checkReportRateLimit,
  txAssignUnitsAndReserveBeds,
  txReleaseIncidentResources
} from './lib/transactions';
import { EMPTY_TRIAGE_ANSWERS, evaluateTriage } from './lib/triage';
import type {
  AppIncident,
  AuditLogEntry,
  DispatchLevel,
  DispatchUnit,
  HazardFlags,
  Hospital,
  IncidentDispatchState,
  RoadClosure,
  RouteEstimate,
  TriageAnswers
} from './types/domain';
import { DashboardScreen } from './components/DashboardScreen';
import {
  type ActiveUnitRouteState,
  type LoadedCorridor,
  type UnitOriginPoint
} from './components/LiveMap';
import { HospitalsScreen } from './components/HospitalsScreen';
import { LoginScreen, type SessionUser } from './components/LoginScreen';
import { MetricsScreen } from './components/MetricsScreen';
import { PhoneAppSim } from './components/PhoneAppSim';
import { QueueScreen } from './components/QueueScreen';
import { ResponderView } from './components/ResponderView';
import { SimulatorScreen } from './components/SimulatorScreen';
import { TimelineScreen } from './components/TimelineScreen';
import { UnitsScreen } from './components/UnitsScreen';

type NavTab =
  | 'Dashboard'
  | 'Queue'
  | 'Units'
  | 'Hospitals'
  | 'Timeline'
  | 'Simulator'
  | 'Phone Sim'
  | 'Metrics'
  | 'Responder view'
  | 'Hospital view';

export function App() {
  const [initialSeed] = useState(() => createBengaluruSeed(Date.now()));
  const [sessionUser, setSessionUser] = useState<SessionUser | null>({
    uid: 'disp-01',
    displayName: 'Meera Nair',
    role: 'dispatcher'
  });
  const [activeNav, setActiveNav] = useState<NavTab>(() => {
    if (typeof window !== 'undefined') {
      const mode = new URLSearchParams(window.location.search).get('mode');
      if (mode === 'phone') return 'Phone Sim';
      if (mode === 'responder') return 'Responder view';
      if (mode === 'hospital') return 'Hospital view';
    }
    return 'Dashboard';
  });
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [autoDispatchDemo, setAutoDispatchDemo] = useState(false);

  const [incidents, setIncidents] = useState<AppIncident[]>(initialSeed.incidents);
  const [dispatchStates, setDispatchStates] = useState<Record<string, IncidentDispatchState>>(
    initialSeed.dispatchStates
  );
  const [units, setUnits] = useState<DispatchUnit[]>(initialSeed.units);
  const [hospitals, setHospitals] = useState<Hospital[]>(initialSeed.hospitals);
  const [closures, setClosures] = useState<RoadClosure[]>(initialSeed.closures);
  const [auditLog, setAuditLog] = useState<AuditLogEntry[]>(initialSeed.auditLog);
  const [processedKeys, setProcessedKeys] = useState<string[]>([]);

  const [trafficFactor, setTrafficFactor] = useState(1.0);
  const [weatherFactor, setWeatherFactor] = useState(1.0);
  const [simSpeed, setSimSpeed] = useState(1);
  const [routingServiceDown, setRoutingServiceDown] = useState(false);
  const [offlineBanner, setOfflineBanner] = useState<string | null>(null);
  const [simRunning, setSimRunning] = useState(true);
  const onSceneTicksRef = useRef<Record<string, number>>({});

  const [selectedIncidentId, setSelectedIncidentId] = useState<string>('INC-2612-014');
  const [mlModel, setMlModel] = useState<TrainedDispatchMLModel>(() => trainDispatchModelWithKFoldCV(5, 300));
  const [hungarianPlan, setHungarianPlan] = useState<HungarianAssignment[]>([]);
  const [preArrivalOffers, setPreArrivalOffers] = useState<PreArrivalOffer[]>([]);
  const [recentReportsByUser, setRecentReportsByUser] = useState<Record<string, number[]>>({});
  const [toast, setToast] = useState<string | null>(null);
  const [liveFirebaseProject, setLiveFirebaseProject] = useState<string | null>(null);

  // Real road route states (fetched via queued OSRM / ORS / fallback)
  const [unitOrigins, setUnitOrigins] = useState<Record<string, UnitOriginPoint>>(() => {
    const origins: Record<string, UnitOriginPoint> = {};
    for (const u of initialSeed.units) {
      if (u.activeIncidentId) {
        origins[u.unitId] = { lat: u.latitude, lng: u.longitude, label: `${u.label} (${u.homeZone})` };
      }
    }
    return origins;
  });
  const [activeUnitRoutes, setActiveUnitRoutes] = useState<Record<string, ActiveUnitRouteState>>({});
  const activeUnitRoutesRef = useRef<Record<string, ActiveUnitRouteState>>({});
  const inFlightUnitRouteKeysRef = useRef<Set<string>>(new Set());
  const [selectedRecRoutes, setSelectedRecRoutes] = useState<{
    units: Record<string, RouteEstimate>;
    hospital: RouteEstimate | null;
  }>({ units: {}, hospital: null });
  const [trafficCorridors, setTrafficCorridors] = useState<LoadedCorridor[]>([]);
  const [showTrafficLayer, setShowTrafficLayer] = useState(true);

  useEffect(() => {
    activeUnitRoutesRef.current = activeUnitRoutes;
  }, [activeUnitRoutes]);

  // Keep refs fresh so simulation tick always reads current positions/targets without resetting timers
  const incidentsRef = useRef(incidents);
  const dispatchStatesRef = useRef(dispatchStates);
  const hospitalsRef = useRef(hospitals);
  const closuresRef = useRef(closures);
  const unitsRef = useRef(units);
  useEffect(() => { incidentsRef.current = incidents; }, [incidents]);
  useEffect(() => { dispatchStatesRef.current = dispatchStates; }, [dispatchStates]);
  useEffect(() => { hospitalsRef.current = hospitals; }, [hospitals]);
  useEffect(() => { closuresRef.current = closures; }, [closures]);
  useEffect(() => { unitsRef.current = units; }, [units]);

  // 1-second clock tick + automatic 60 s pre-arrival offer timeout evaluation
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  // Live Firestore `incidents` subscription OR zero-account local relay `/api/incidents` polling
  useEffect(() => {
    const clients = getLiveFirebaseClients();
    if (clients) {
      setLiveFirebaseProject(clients.app.options.projectId ?? 'firebase-live');
      return subscribeLiveIncidents(
        (liveList) => {
          if (liveList.length === 0) return;
          setIncidents((prev) => {
            const map = new Map(prev.map((i) => [i.incidentId, i]));
            for (const item of liveList) map.set(item.incidentId, item);
            return Array.from(map.values());
          });
          setDispatchStates((prev) => {
            const next = { ...prev };
            for (const item of liveList) {
              if (!next[item.incidentId]) {
                next[item.incidentId] = {
                  incidentId: item.incidentId,
                  status:
                    item.latitude === null
                      ? 'NO_LOCATION'
                      : item.state === 'PENDING'
                        ? 'PENDING_APP'
                        : 'AWAITING_CONFIRMATION',
                  triageAnswers: { ...EMPTY_TRIAGE_ANSWERS },
                  hazards: { fire: false, entrapment: false, hazard: false },
                  assignedUnitIds: [],
                  recommendedHospitalId: null,
                  notes: ['Synced live from Firestore incidents collection.'],
                  flags: [],
                  version: 1
                };
              }
            }
            return next;
          });
        },
        (errMsg) => setOfflineBanner(errMsg)
      );
    }

    // Zero-account local relay polling (/api/incidents or optional VITE_WORKER_URL)
    const workerBase = (import.meta.env.VITE_WORKER_URL as string | undefined)?.replace(/\/$/, '') ?? '';
    const pollUrl = `${workerBase}/api/incidents`;
    const pollTimer = window.setInterval(() => {
      void fetch(pollUrl)
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { incidents?: RawApkIncidentPayload[] } | null) => {
          if (!data?.incidents?.length) return;
          const normalized = data.incidents.map((raw) => normalizeAppIncident(raw));
          setIncidents((prev) => {
            const map = new Map(prev.map((i) => [i.incidentId, i]));
            let changed = false;
            for (const item of normalized) {
              const existing = map.get(item.incidentId);
              if (
                !existing ||
                existing.userResponse !== item.userResponse ||
                existing.state !== item.state
              ) {
                changed = true;
                map.set(item.incidentId, item);
              }
            }
            return changed ? Array.from(map.values()) : prev;
          });
          setDispatchStates((prev) => {
            let changed = false;
            const next = { ...prev };
            for (const item of normalized) {
              if (!next[item.incidentId]) {
                changed = true;
                next[item.incidentId] = {
                  incidentId: item.incidentId,
                  status:
                    item.latitude === null
                      ? 'NO_LOCATION'
                      : item.state === 'PENDING'
                        ? 'PENDING_APP'
                        : 'AWAITING_CONFIRMATION',
                  triageAnswers: { ...EMPTY_TRIAGE_ANSWERS },
                  hazards: { fire: false, entrapment: false, hazard: false },
                  assignedUnitIds: [],
                  recommendedHospitalId: null,
                  notes: ['Received live via local /notify relay.'],
                  flags: ['LOCAL_NOTIFY_RELAY'],
                  version: 1
                };
              } else if (
                item.userResponse === 'SAFE' &&
                next[item.incidentId].status !== 'CANCELLED' &&
                next[item.incidentId].status !== 'SAFE_PENDING_CONFIRM'
              ) {
                changed = true;
                next[item.incidentId] = {
                  ...next[item.incidentId],
                  status: 'SAFE_PENDING_CONFIRM',
                  flags: Array.from(new Set([...next[item.incidentId].flags, 'USER_MARKED_SAFE'])),
                  version: next[item.incidentId].version + 1
                };
              }
            }
            return changed ? next : prev;
          });
        })
        .catch(() => {
          // Ignore polling failures when offline
        });
    }, 2000);

    return () => window.clearInterval(pollTimer);
  }, []);

  // Multi-tab zero-account BroadcastChannel sync (Dispatcher <-> Responder <-> Hospital tabs on same machine)
  const syncChannelRef = useRef<BroadcastChannel | null>(null);
  const applyingRemoteSyncRef = useRef(false);

  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const ch = new BroadcastChannel('lifeline_dispatch_sync_v1');
    syncChannelRef.current = ch;
    ch.onmessage = (ev: MessageEvent<{
      incidents: AppIncident[];
      dispatchStates: Record<string, IncidentDispatchState>;
      units: DispatchUnit[];
      hospitals: Hospital[];
      auditLog: AuditLogEntry[];
    }>) => {
      if (!ev.data) return;
      applyingRemoteSyncRef.current = true;
      setIncidents(ev.data.incidents);
      setDispatchStates(ev.data.dispatchStates);
      setUnits(ev.data.units);
      setHospitals(ev.data.hospitals);
      setAuditLog(ev.data.auditLog);
      window.setTimeout(() => {
        applyingRemoteSyncRef.current = false;
      }, 50);
    };
    return () => {
      ch.close();
      syncChannelRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (applyingRemoteSyncRef.current || !syncChannelRef.current) return;
    syncChannelRef.current.postMessage({
      incidents,
      dispatchStates,
      units,
      hospitals,
      auditLog: auditLog.slice(0, 40)
    });
  }, [incidents, dispatchStates, units.map((u) => `${u.unitId}:${u.status}:${u.activeIncidentId}`).join(','), hospitals, auditLog.length]);

  // Load real street geometry for the simulated Bengaluru traffic corridors (fetched once, cached)
  // Seed approximate straight corridors immediately so the layer is visibly responsive even before OSRM finishes
  useEffect(() => {
    setTrafficCorridors((prev) =>
      prev.length > 0
        ? prev
        : BENGALURU_TRAFFIC_CORRIDORS.map((def) => ({
            def,
            coordinates: [def.start, def.end],
            source: 'straight-line-fallback' as const
          }))
    );
    let mounted = true;
    for (const def of BENGALURU_TRAFFIC_CORRIDORS) {
      void fetchRoadRouteQueued(def.start[0], def.start[1], def.end[0], def.end[1], {
        closures: [],
        trafficFactor: 1,
        weatherFactor: 1,
        routingServiceDown
      }).then((route) => {
        if (!mounted) return;
        setTrafficCorridors((prev) => {
          const rest = prev.filter((p) => p.def.id !== def.id);
          return [...rest, { def, coordinates: route.coordinates, source: route.source }];
        });
      });
    }
    return () => {
      mounted = false;
    };
  }, [routingServiceDown]);

  // Stable signature that ONLY changes when a unit's ASSIGNMENT/STATUS/CLOSURES change — NOT on every lat/lng tick!
  const activeRouteSignature = useMemo(() => {
    const closureSig = closures.filter((c) => c.active).map((c) => c.id).sort().join(',');
    const unitPart = units
      .filter((u) => (u.status === 'assigned' || u.status === 'en_route' || u.status === 'transporting') && u.activeIncidentId)
      .map((u) => `${u.unitId}:${u.status}:${u.activeIncidentId}`)
      .sort()
      .join(';');
    return `${unitPart}|${routingServiceDown}|${trafficFactor}|${weatherFactor}|${closureSig}`;
  }, [units, closures, routingServiceDown, trafficFactor, weatherFactor]);

  // Fetch REAL road routes (OSRM / ORS) for active moving units — NEVER cancelled by position ticks!
  useEffect(() => {
    const curUnits = unitsRef.current;
    const curIncidents = incidentsRef.current;
    const curStates = dispatchStatesRef.current;
    const curHospitals = hospitalsRef.current;
    const closureSig = closures.filter((c) => c.active).map((c) => c.id).sort().join(',');

    for (const u of curUnits) {
      if (
        (u.status !== 'assigned' && u.status !== 'en_route' && u.status !== 'transporting') ||
        !u.activeIncidentId
      ) {
        continue;
      }
      const inc = curIncidents.find((i) => i.incidentId === u.activeIncidentId);
      const ds = curStates[u.activeIncidentId];
      const hosp = curHospitals.find((h) => h.hospitalId === ds?.recommendedHospitalId) ?? curHospitals[0];
      const destLat = u.status === 'transporting' ? hosp?.latitude : inc?.latitude;
      const destLng = u.status === 'transporting' ? hosp?.longitude : inc?.longitude;
      if (destLat == null || destLng == null) continue;

      const targetKey = `${u.unitId}|${u.status}|${u.activeIncidentId}|${destLat.toFixed(4)},${destLng.toFixed(4)}|${routingServiceDown}|${trafficFactor}|${weatherFactor}|${closureSig}`;
      if (activeUnitRoutesRef.current[u.unitId]?.targetKey === targetKey) continue;
      if (inFlightUnitRouteKeysRef.current.has(targetKey)) continue;
      inFlightUnitRouteKeysRef.current.add(targetKey);

      // Only pass previousRoute for anti-flap when continuing the SAME leg (not switching scene -> hospital!)
      const existingActive = activeUnitRoutesRef.current[u.unitId];
      const sameLeg = existingActive?.targetKey.startsWith(`${u.unitId}|${u.status}|${u.activeIncidentId}|`);
      const prevRoute = sameLeg ? existingActive.route : null;
      const originLabel = unitOrigins[u.unitId]?.label ?? `${u.label} (${u.homeZone})`;
      const toLabel =
        u.status === 'transporting'
          ? hosp?.shortName ?? 'Hospital'
          : `${u.activeIncidentId} scene`;

      void fetchRoadRouteQueued(u.latitude, u.longitude, destLat, destLng, {
        closures,
        trafficFactor,
        weatherFactor,
        routingServiceDown,
        priority: 'high',
        previousRoute: prevRoute,
        fromLabel: u.status === 'transporting' ? `${u.activeIncidentId} scene` : originLabel,
        toLabel
      }).then((route) => {
        inFlightUnitRouteKeysRef.current.delete(targetKey);
        // Compute initial heading along the first segment of the new route so icons never snap north
        const initHeading =
          route.coordinates.length >= 2
            ? Math.atan2(
                route.coordinates[1][1] - route.coordinates[0][1],
                route.coordinates[1][0] - route.coordinates[0][0]
              ) * (180 / Math.PI)
            : 0;
        const normalizedHeading = ((90 - initHeading) + 360) % 360;
        const latestUnit = unitsRef.current.find((x) => x.unitId === u.unitId);
        // Discard stale route response if the unit already changed status or incident
        if (
          !latestUnit ||
          latestUnit.activeIncidentId !== u.activeIncidentId ||
          latestUnit.status !== u.status
        ) {
          return;
        }
        const stateObj: ActiveUnitRouteState = {
          targetKey,
          route,
          progressKm: sameLeg ? Math.min(existingActive.progressKm, route.distanceKm * 0.95) : 0,
          segmentIndex: 0,
          headingDeg: normalizedHeading,
          speedKmh: 8,
          slowedForTurn: false,
          trafficStatus: 'free'
        };
        activeUnitRoutesRef.current = { ...activeUnitRoutesRef.current, [u.unitId]: stateObj };
        setActiveUnitRoutes((prev) => ({ ...prev, [u.unitId]: stateObj }));
      });
    }
  }, [activeRouteSignature, closures, routingServiceDown, trafficFactor, weatherFactor]);

  // Moving-unit simulation tick: real-world Bengaluru emergency kinematics (~38 km/h clear, ~12 km/h jam)
  const stepMovement = () => {
    const tickNow = Date.now();
    const eventsToLog: Array<{ action: string; incidentId: string | null; reason: string; unitId: string }> = [];
    const dtSec = 0.35 * simSpeed;
    const freeEmergencySpeedKmh = 38 / (trafficFactor * weatherFactor);
    const nextRouteUpdates: Record<string, ActiveUnitRouteState> = {};
    const routesToClear: string[] = [];

    setUnits((prevUnits) =>
      prevUnits.map((u) => {
        if (!u.activeIncidentId) return u;
        const targetInc = incidentsRef.current.find((i) => i.incidentId === u.activeIncidentId);
        const ds = dispatchStatesRef.current[u.activeIncidentId];
        const targetHosp =
          hospitalsRef.current.find((h) => h.hospitalId === ds?.recommendedHospitalId) ?? hospitalsRef.current[0];

        if (u.status === 'assigned' || u.status === 'en_route') {
          if (!targetInc || targetInc.latitude === null || targetInc.longitude === null) return u;
          const active = activeUnitRoutesRef.current[u.unitId];
          const routeMatchesLeg =
            active &&
            active.targetKey.startsWith(`${u.unitId}|`) &&
            active.targetKey.includes(`|${u.activeIncidentId}|`) &&
            !active.targetKey.startsWith(`${u.unitId}|transporting|`);
          if (!active || !routeMatchesLeg || active.route.coordinates.length < 2) {
            return u.status === 'assigned' ? { ...u, status: 'en_route' } : u;
          }
          const segT = spatialTrafficAtCoord(u.latitude, u.longitude, trafficFactor, weatherFactor);
          const targetSpeedKmh = Math.max(5, freeEmergencySpeedKmh * segT.speedFactor);
          const moved = moveAlongPolyline(
            active.route.coordinates,
            active.progressKm,
            active.speedKmh,
            targetSpeedKmh,
            dtSec
          );
          if (moved.arrived) {
            onSceneTicksRef.current[u.unitId] = 0;
            routesToClear.push(u.unitId);
            delete activeUnitRoutesRef.current[u.unitId];
            eventsToLog.push({
              action: 'UNIT_ON_SCENE',
              incidentId: u.activeIncidentId,
              unitId: u.unitId,
              reason: `${u.callSign} arrived on scene at ${u.activeIncidentId} via ${active.route.source} road route.`
            });
            return { ...u, latitude: moved.lat, longitude: moved.lng, status: 'on_scene', locationUpdatedAt: tickNow };
          }
          const updatedRoute: ActiveUnitRouteState = {
            ...active,
            progressKm: moved.distanceKm,
            segmentIndex: moved.segmentIndex,
            headingDeg: moved.headingDeg,
            speedKmh: moved.speedKmh,
            slowedForTurn: moved.slowedForTurn,
            trafficStatus: segT.level
          };
          nextRouteUpdates[u.unitId] = updatedRoute;
          activeUnitRoutesRef.current[u.unitId] = updatedRoute;
          return { ...u, latitude: moved.lat, longitude: moved.lng, status: 'en_route', locationUpdatedAt: tickNow };
        }

        if (u.status === 'on_scene') {
          const ticks = (onSceneTicksRef.current[u.unitId] ?? 0) + simSpeed;
          onSceneTicksRef.current[u.unitId] = ticks;
          const isAmb = u.type === 'AMBULANCE_ALS' || u.type === 'AMBULANCE_BLS';
          // ~20 s real-time on-scene patient stabilization before transport
          if (isAmb && ticks >= 55 && targetHosp) {
            // CRITICAL: Clear the old en_route path so transporting never immediately triggers arrived!
            routesToClear.push(u.unitId);
            delete activeUnitRoutesRef.current[u.unitId];
            eventsToLog.push({
              action: 'UNIT_TRANSPORTING',
              incidentId: u.activeIncidentId,
              unitId: u.unitId,
              reason: `${u.callSign} departing scene, transporting patient to ${targetHosp.shortName}.`
            });
            return { ...u, status: 'transporting', locationUpdatedAt: tickNow };
          }
          if (!isAmb && ticks >= 80) {
            routesToClear.push(u.unitId);
            delete activeUnitRoutesRef.current[u.unitId];
            eventsToLog.push({
              action: 'UNIT_CLEARED',
              incidentId: u.activeIncidentId,
              unitId: u.unitId,
              reason: `${u.callSign} cleared scene and returned to available.`
            });
            return { ...u, status: 'available', activeIncidentId: null, locationUpdatedAt: tickNow };
          }
          return { ...u, locationUpdatedAt: tickNow };
        }

        if (u.status === 'transporting' && targetHosp) {
          const active = activeUnitRoutesRef.current[u.unitId];
          // Guard: only advance once the fresh hospital transport route has loaded
          const isTransportRoute =
            active && active.targetKey.startsWith(`${u.unitId}|transporting|${u.activeIncidentId}|`);
          if (!active || !isTransportRoute || active.route.coordinates.length < 2) return u;
          const segT = spatialTrafficAtCoord(u.latitude, u.longitude, trafficFactor, weatherFactor);
          const targetSpeedKmh = Math.max(5, freeEmergencySpeedKmh * segT.speedFactor);
          const moved = moveAlongPolyline(
            active.route.coordinates,
            active.progressKm,
            active.speedKmh,
            targetSpeedKmh,
            dtSec
          );
          if (moved.arrived) {
            delete onSceneTicksRef.current[u.unitId];
            routesToClear.push(u.unitId);
            delete activeUnitRoutesRef.current[u.unitId];
            eventsToLog.push({
              action: 'PATIENT_HANDED_OVER',
              incidentId: u.activeIncidentId,
              unitId: u.unitId,
              reason: `${u.callSign} completed handover at ${targetHosp.shortName} and returned to available.`
            });
            return { ...u, latitude: moved.lat, longitude: moved.lng, status: 'available', activeIncidentId: null, locationUpdatedAt: tickNow };
          }
          const updatedRoute: ActiveUnitRouteState = {
            ...active,
            progressKm: moved.distanceKm,
            segmentIndex: moved.segmentIndex,
            headingDeg: moved.headingDeg,
            speedKmh: moved.speedKmh,
            slowedForTurn: moved.slowedForTurn,
            trafficStatus: segT.level
          };
          nextRouteUpdates[u.unitId] = updatedRoute;
          activeUnitRoutesRef.current[u.unitId] = updatedRoute;
          return { ...u, latitude: moved.lat, longitude: moved.lng, locationUpdatedAt: tickNow };
        }

        return u;
      })
    );

    if (routesToClear.length > 0 || Object.keys(nextRouteUpdates).length > 0) {
      setActiveUnitRoutes((prev) => {
        const next = { ...prev, ...nextRouteUpdates };
        for (const uid of routesToClear) {
          if (!nextRouteUpdates[uid]) delete next[uid];
        }
        return next;
      });
    }

    if (eventsToLog.length > 0) {
      setToast(eventsToLog[0].reason);
      setAuditLog((prev) => [
        ...eventsToLog.map((ev, idx) => ({
          logId: `LOG-${tickNow}-${idx}-${Math.floor(Math.random() * 999)}`,
          timestamp: tickNow,
          actorName: 'Simulation Clock',
          actorRole: 'dispatcher' as const,
          action: ev.action,
          incidentId: ev.incidentId,
          inputs: { unitId: ev.unitId },
          reason: ev.reason
        })),
        ...prev
      ].slice(0, 120));
    }
  };

  useEffect(() => {
    if (!simRunning) return;
    const t = window.setInterval(stepMovement, 350);
    return () => window.clearInterval(t);
  }, [simRunning, trafficFactor, weatherFactor, simSpeed]);

  // Evaluate 60 s pre-arrival timeouts automatically
  useEffect(() => {
    const hasExpired = preArrivalOffers.some((o) => o.status === 'pending' && nowMs >= o.expiresAt);
    if (!hasExpired) return;
    const inc = incidents.find((i) => i.incidentId === selectedIncidentId) ?? incidents[0];
    if (!inc || inc.latitude === null || inc.longitude === null) return;
    const triage = evaluateTriage(
      inc,
      dispatchStates[inc.incidentId]?.triageAnswers ?? EMPTY_TRIAGE_ANSWERS,
      dispatchStates[inc.incidentId]?.hazards ?? { fire: false, entrapment: false, hazard: false }
    );
    const next = advancePreArrivalOffer(
      preArrivalOffers,
      inc.latitude,
      inc.longitude,
      triage.level,
      triage.requiredCapabilities,
      hospitals,
      closures,
      nowMs,
      `${inc.incidentId} (${triage.level})`
    );
    setPreArrivalOffers(next.offers);
    if (next.alert) {
      setToast(next.alert);
      appendAudit('PRE_ARRIVAL_TIMEOUT', inc.incidentId, { activeDestinationId: next.activeDestinationId }, next.alert);
    }
  }, [nowMs]);

  const triageById = useMemo(() => {
    const map: Record<string, ReturnType<typeof evaluateTriage>> = {};
    for (const inc of incidents) {
      const ds = dispatchStates[inc.incidentId];
      map[inc.incidentId] = evaluateTriage(
        inc,
        ds?.triageAnswers ?? EMPTY_TRIAGE_ANSWERS,
        ds?.hazards ?? { fire: false, entrapment: false, hazard: false }
      );
    }
    return map;
  }, [incidents, dispatchStates]);

  const levelsById = useMemo(() => {
    const map: Record<string, DispatchLevel> = {};
    for (const inc of incidents) map[inc.incidentId] = triageById[inc.incidentId].level;
    return map;
  }, [incidents, triageById]);

  // Stable signature for the selected incident's recommendation routes so polling/unrelated edits don't spam OSRM
  const selectedRecKey = useMemo(() => {
    const inc = incidents.find((i) => i.incidentId === selectedIncidentId);
    if (!inc || inc.latitude === null || inc.longitude === null) return '';
    const triage = triageById[inc.incidentId];
    const closureSig = closures.filter((c) => c.active).map((c) => c.id).sort().join(',');
    const hospSig = hospitals.map((h) => `${h.hospitalId}:${h.accepting}:${h.emergencyBeds - h.reservedEmergencyBeds}`).join(',');
    return `${inc.incidentId}|${inc.latitude.toFixed(4)},${inc.longitude.toFixed(4)}|${triage?.level ?? ''}|${trafficFactor}|${weatherFactor}|${routingServiceDown}|${closureSig}|${hospSig}`;
  }, [selectedIncidentId, incidents, triageById, closures, hospitals, trafficFactor, weatherFactor, routingServiceDown]);

  // Fetch REAL road routes for the selected incident's recommended unit(s) and hospital
  useEffect(() => {
    let cancelled = false;
    if (!selectedRecKey) {
      setSelectedRecRoutes({ units: {}, hospital: null });
      return;
    }
    const inc = incidentsRef.current.find((i) => i.incidentId === selectedIncidentId);
    if (!inc || inc.latitude === null || inc.longitude === null) {
      setSelectedRecRoutes({ units: {}, hospital: null });
      return;
    }
    const triage = triageById[inc.incidentId];
    if (!triage) return;
    const rec = buildSingleIncidentRecommendation(
      inc,
      triage,
      unitsRef.current,
      hospitalsRef.current,
      incidentsRef.current,
      closuresRef.current,
      Date.now(),
      trafficFactor,
      weatherFactor
    );

    for (const uRec of rec.units) {
      void fetchRoadRouteQueued(uRec.unit.latitude, uRec.unit.longitude, inc.latitude, inc.longitude, {
        closures: closuresRef.current,
        trafficFactor,
        weatherFactor,
        routingServiceDown,
        priority: 'high'
      }).then((route) => {
        if (cancelled) return;
        setSelectedRecRoutes((prev) => ({ ...prev, units: { ...prev.units, [uRec.unit.unitId]: route } }));
      });
    }

    if (rec.hospital) {
      void fetchRoadRouteQueued(
        inc.latitude,
        inc.longitude,
        rec.hospital.hospital.latitude,
        rec.hospital.hospital.longitude,
        { closures: closuresRef.current, trafficFactor, weatherFactor, routingServiceDown, priority: 'high' }
      ).then((route) => {
        if (cancelled) return;
        setSelectedRecRoutes((prev) => ({ ...prev, hospital: route }));
      });
    } else {
      setSelectedRecRoutes((prev) => ({ ...prev, hospital: null }));
    }

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedRecKey]);

  const appendAudit = (
    action: string,
    incidentId: string | null,
    inputs: Record<string, unknown>,
    reason: string
  ) => {
    const entry: AuditLogEntry = {
      logId: `LOG-${Date.now()}-${Math.floor(Math.random() * 999)}`,
      timestamp: Date.now(),
      actorName: sessionUser?.displayName ?? 'System',
      actorRole: sessionUser?.role ?? 'dispatcher',
      action,
      incidentId,
      inputs,
      reason
    };
    setAuditLog((prev) => [entry, ...prev].slice(0, 120));
  };

  const handleToggleHazard = (incidentId: string, key: keyof HazardFlags) => {
    const current = dispatchStates[incidentId].hazards[key];
    setDispatchStates((prev) => ({
      ...prev,
      [incidentId]: {
        ...prev[incidentId],
        hazards: { ...prev[incidentId].hazards, [key]: !current },
        version: prev[incidentId].version + 1
      }
    }));
    appendAudit(
      'HAZARD_FLAG_CHANGED',
      incidentId,
      { hazard: key, value: !current },
      `Dispatcher ${!current ? 'marked' : 'cleared'} ${key} hazard flag.`
    );
  };

  const handleConfirmDispatch = (incidentId: string) => {
    const inc = incidents.find((i) => i.incidentId === incidentId);
    const ds = dispatchStates[incidentId];
    if (!inc || !ds) return;
    const rec = buildSingleIncidentRecommendation(
      inc,
      triageById[incidentId],
      units,
      hospitals,
      incidents,
      closures,
      Date.now(),
      trafficFactor,
      weatherFactor
    );
    const unitIds = rec.units.map((u) => u.unit.unitId);
    if (unitIds.length === 0) {
      setToast('No suitable fresh units available to assign. Incident remains flagged.');
      return;
    }

    const res = txAssignUnitsAndReserveBeds(
      { units, hospitals, dispatchStates, auditLog, processedKeys },
      {
        idempotencyKey: `confirm-${incidentId}-v${ds.version}`,
        incidentId,
        unitIds,
        expectedVersion: ds.version,
        hospitalReservations: rec.hospital ? [{ hospitalId: rec.hospital.hospital.hospitalId, beds: 1 }] : [],
        actorName: sessionUser?.displayName ?? 'Dispatcher',
        actorRole: sessionUser?.role ?? 'dispatcher',
        reason: `Confirmed recommended ${triageById[incidentId].level} assignment (${unitIds.join(', ')}).`,
        nowMs: Date.now()
      }
    );
    if (!res.ok) {
      setToast(res.reason);
      return;
    }
    setUnits(res.next.units);
    setHospitals(res.next.hospitals);
    setDispatchStates(res.next.dispatchStates);
    setAuditLog(res.next.auditLog);
    setProcessedKeys(res.next.processedKeys);
    captureUnitOrigins(unitIds);
    void commitFirestoreDispatchTransaction({
      incidentId,
      unitIds,
      hospitalId: rec.hospital?.hospital.hospitalId ?? null,
      dispatchState: res.next.dispatchStates[incidentId],
      auditEntry: res.next.auditLog[0]
    }).catch((e) => setOfflineBanner(e instanceof Error ? e.message : 'Firestore write failed'));
    setToast(`Dispatched ${unitIds.join(', ')} to ${incidentId} (atomic transaction logged).`);
  };

  const captureUnitOrigins = (unitIds: string[]) => {
    setUnitOrigins((prev) => {
      const next = { ...prev };
      for (const uid of unitIds) {
        const u = unitsRef.current.find((x) => x.unitId === uid);
        if (u) {
          next[uid] = { lat: u.latitude, lng: u.longitude, label: `${u.label} (${u.homeZone})` };
        }
      }
      return next;
    });
  };

  const handleOverrideDispatch = (incidentId: string, unitId: string, reasonCode: string, note: string) => {
    const ds = dispatchStates[incidentId];
    if (!ds) return;
    const res = txAssignUnitsAndReserveBeds(
      { units, hospitals, dispatchStates, auditLog, processedKeys },
      {
        idempotencyKey: `override-${incidentId}-${unitId}-v${ds.version}`,
        incidentId,
        unitIds: [unitId],
        expectedVersion: ds.version,
        actorName: sessionUser?.displayName ?? 'Dispatcher',
        actorRole: sessionUser?.role ?? 'dispatcher',
        reason: `Override (${reasonCode}): ${note}`,
        overridden: true,
        overrideReason: `${reasonCode}: ${note}`,
        nowMs: Date.now()
      }
    );
    if (!res.ok) {
      setToast(res.reason);
      return;
    }
    setUnits(res.next.units);
    setHospitals(res.next.hospitals);
    setDispatchStates(res.next.dispatchStates);
    setAuditLog(res.next.auditLog);
    setProcessedKeys(res.next.processedKeys);
    captureUnitOrigins([unitId]);
    setToast(`Override logged and ${unitId} assigned to ${incidentId}.`);
  };

  const handleConfirmSafe = (incidentId: string) => {
    const ds = dispatchStates[incidentId];
    if (!ds) return;
    const res = txReleaseIncidentResources(
      { units, hospitals, dispatchStates, auditLog, processedKeys },
      {
        incidentId,
        hospitalIdToRelease: ds.recommendedHospitalId,
        bedsToRelease: 1,
        actorName: sessionUser?.displayName ?? 'Dispatcher',
        actorRole: sessionUser?.role ?? 'dispatcher',
        reason: 'Dispatcher confirmed safe / stand down and released units & bed reservation.',
        nowMs: Date.now()
      }
    );
    if (!res.ok) {
      setToast(res.reason);
      return;
    }
    const releasedIds = ds.assignedUnitIds;
    if (releasedIds.length > 0) {
      for (const uid of releasedIds) {
        delete activeUnitRoutesRef.current[uid];
        delete onSceneTicksRef.current[uid];
      }
      setActiveUnitRoutes((prev) => {
        const next = { ...prev };
        for (const uid of releasedIds) delete next[uid];
        return next;
      });
    }
    setUnits(res.next.units);
    setHospitals(res.next.hospitals);
    setDispatchStates(res.next.dispatchStates);
    setAuditLog(res.next.auditLog);
    setToast(`Marked ${incidentId} safe; released assigned units and reserved bed.`);
  };

  // Executes atomic ML-driven auto-dispatch pass across awaiting incidents
  const runMlAutoDispatchPass = () => {
    const now = Date.now();
    const decisions = planMlAutoDispatch(
      mlModel,
      incidentsRef.current,
      dispatchStatesRef.current,
      unitsRef.current,
      hospitalsRef.current,
      closuresRef.current,
      now,
      trafficFactor,
      weatherFactor
    );

    let snap = {
      units: unitsRef.current,
      hospitals: hospitalsRef.current,
      dispatchStates: dispatchStatesRef.current,
      auditLog,
      processedKeys
    };
    let dispatchedCount = 0;
    const skippedNotes: string[] = [];

    for (const d of decisions) {
      if (d.action === 'SKIP') {
        skippedNotes.push(`${d.incidentId}: ${d.reason}`);
        continue;
      }
      const ds = snap.dispatchStates[d.incidentId];
      if (!ds) continue;
      const res = txAssignUnitsAndReserveBeds(snap, {
        idempotencyKey: `ml-auto-${d.incidentId}-${d.unitIds.join('_')}-v${ds.version}`,
        incidentId: d.incidentId,
        unitIds: d.unitIds,
        expectedVersion: ds.version,
        hospitalReservations: d.hospitalId ? [{ hospitalId: d.hospitalId, beds: 1 }] : [],
        actorName: `ML Auto-Dispatch (${mlModel.cv.k}-fold CV)`,
        actorRole: 'dispatcher',
        reason: d.reason,
        nowMs: now
      });
      if (res.ok && !res.idempotentReplay) {
        snap = res.next;
        dispatchedCount++;
      }
    }

    if (dispatchedCount > 0) {
      setUnits(snap.units);
      setHospitals(snap.hospitals);
      setDispatchStates(snap.dispatchStates);
      setAuditLog(snap.auditLog);
      setProcessedKeys(snap.processedKeys);
      captureUnitOrigins(snap.units.filter((u) => u.activeIncidentId).map((u) => u.unitId));
      setToast(
        `ML Auto-Dispatch assigned ${dispatchedCount} incident(s) using ${mlModel.cv.k}-fold CV model (${(mlModel.cv.meanAccuracy * 100).toFixed(1)}% acc).`
      );
    } else if (skippedNotes.length > 0) {
      setToast(`ML Auto-Dispatch: 0 dispatched (${skippedNotes.length} skipped by safety guards).`);
    }
  };

  // Automatically trigger ML auto-dispatch whenever enabled or when new awaiting incidents / free units appear while ON
  useEffect(() => {
    if (!autoDispatchDemo) return;
    runMlAutoDispatchPass();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoDispatchDemo, incidents.length, units.filter((u) => u.status === 'available').length]);

  const handleToggleAutoDispatch = (enabled: boolean) => {
    setAutoDispatchDemo(enabled);
    appendAudit(
      'AUTO_DISPATCH_TOGGLED',
      null,
      { enabled, modelAccuracy: mlModel.cv.meanAccuracy, kFolds: mlModel.cv.k },
      enabled
        ? `ML Auto-dispatch demo enabled (${mlModel.cv.k}-fold CV model, ${(mlModel.cv.meanAccuracy * 100).toFixed(1)}% acc).`
        : 'ML Auto-dispatch disabled; returned to human confirmation.'
    );
  };

  const handleRetrainMlModel = (k: number) => {
    const trained = trainDispatchModelWithKFoldCV(k, 300);
    setMlModel(trained);
    appendAudit(
      'ML_MODEL_RETRAINED',
      null,
      {
        k,
        meanAccuracy: trained.cv.meanAccuracy,
        meanMacroF1: trained.cv.meanMacroF1,
        meanD1Recall: trained.cv.meanD1Recall,
        meanSuitabilityRmse: trained.cv.meanSuitabilityRmse
      },
      `Trained and cross-validated dispatch ML model with k=${k} folds (${(trained.cv.meanAccuracy * 100).toFixed(1)}% acc).`
    );
    setToast(`Retrained ML model (${k}-fold CV: ${(trained.cv.meanAccuracy * 100).toFixed(1)}% accuracy).`);
  };

  const handleRunHungarian = () => {
    const jobs = incidents
      .filter((inc) => dispatchStates[inc.incidentId]?.status === 'AWAITING_CONFIRMATION')
      .map((inc) => ({
        incident: inc,
        level: levelsById[inc.incidentId],
        waitMinutes: Math.max(0, (Date.now() - inc.eventTimestamp) / 60000)
      }));
    const plan = assignSimultaneousIncidents(jobs, units, closures, Date.now(), trafficFactor, weatherFactor);
    setHungarianPlan(plan);
    appendAudit(
      'HUNGARIAN_PLAN_COMPUTED',
      null,
      { count: plan.length, served: plan.filter((p) => p.unitId).length },
      'Computed optimal joint assignment across awaiting incidents using Hungarian algorithm.'
    );
    setToast(`Computed Hungarian plan for ${plan.length} awaiting incident(s).`);
  };

  const handleApplyHungarian = () => {
    let snap = { units, hospitals, dispatchStates, auditLog, processedKeys };
    let applied = 0;
    for (const p of hungarianPlan) {
      if (!p.unitId) continue;
      const ds = snap.dispatchStates[p.incidentId];
      if (!ds) continue;
      const res = txAssignUnitsAndReserveBeds(snap, {
        idempotencyKey: `hungarian-${p.incidentId}-${p.unitId}-v${ds.version}`,
        incidentId: p.incidentId,
        unitIds: [p.unitId],
        expectedVersion: ds.version,
        actorName: sessionUser?.displayName ?? 'Dispatcher',
        actorRole: sessionUser?.role ?? 'dispatcher',
        reason: `Applied Hungarian optimal assignment (eff. weight ${p.effectiveWeight}, ETA ${p.etaMinutes} min).`,
        nowMs: Date.now()
      });
      if (res.ok) {
        snap = res.next;
        applied++;
      }
    }
    setUnits(snap.units);
    setHospitals(snap.hospitals);
    setDispatchStates(snap.dispatchStates);
    setAuditLog(snap.auditLog);
    setProcessedKeys(snap.processedKeys);
    captureUnitOrigins(hungarianPlan.map((p) => p.unitId).filter((x): x is string => Boolean(x)));
    setHungarianPlan([]);
    setToast(`Applied ${applied} Hungarian assignment(s) atomically.`);
  };

  const handleMergeDuplicate = (duplicateId: string, parentId: string) => {
    setDispatchStates((prev) => ({
      ...prev,
      [duplicateId]: {
        ...prev[duplicateId],
        status: 'CANCELLED',
        duplicateOf: parentId,
        version: prev[duplicateId].version + 1
      }
    }));
    appendAudit('DUPLICATE_MERGED', duplicateId, { parentId }, `Dispatcher confirmed duplicate report and merged into ${parentId}.`);
    setToast(`Merged ${duplicateId} into ${parentId}.`);
  };

  const handleTestMultiPatient = (incidentId: string, count: number) => {
    const inc = incidents.find((i) => i.incidentId === incidentId);
    if (!inc || inc.latitude === null || inc.longitude === null) return;
    const pts = Array.from({ length: count }, (_, idx) => ({
      patientIndex: idx + 1,
      level: (idx < 2 ? 'D1' : 'D2') as DispatchLevel,
      requiredCapabilities: idx === 0 ? (['surgery', 'blood', 'icu'] as const) : idx === 1 ? (['resuscitate'] as const) : (['orthopaedics'] as const)
    })).map((p) => ({ ...p, requiredCapabilities: [...p.requiredCapabilities] }));
    const res = allocateMultiplePatients(pts, inc.latitude, inc.longitude, hospitals, closures, Date.now());
    setHospitals(res.updatedHospitals);
    appendAudit(
      'MULTI_PATIENT_ALLOCATED',
      incidentId,
      { allocations: res.allocations, massCasualtyFlag: res.massCasualtyFlag },
      `Split ${count} patients across hospitals (mass casualty flag: ${res.massCasualtyFlag}).`
    );
    setToast(
      `Allocated ${count} patients (${res.allocations.map((a) => `P${a.patientIndex}:${a.level}→${a.hospitalName}`).join(', ')})${res.massCasualtyFlag ? ' — MASS CASUALTY FLAGGED' : ''}.`
    );
  };

  const handleUpdateHospital = (hospitalId: string, patch: Partial<Hospital>, reason: string) => {
    setHospitals((prev) => prev.map((h) => (h.hospitalId === hospitalId ? { ...h, ...patch } : h)));
    appendAudit('HOSPITAL_READINESS_UPDATED', null, { hospitalId, patch }, reason);
  };

  const handleSendTestPreArrival = () => {
    const inc = incidents.find((i) => i.incidentId === selectedIncidentId) ?? incidents[0];
    if (!inc || inc.latitude === null || inc.longitude === null) return;
    const triage = triageById[inc.incidentId];
    const next = advancePreArrivalOffer(
      [],
      inc.latitude,
      inc.longitude,
      triage.level,
      triage.requiredCapabilities,
      hospitals,
      closures,
      Date.now(),
      `${inc.incidentId} · ${triage.level} · Needs: ${triage.requiredCapabilities.join(', ') || 'General ED'}`
    );
    setPreArrivalOffers(next.offers);
    appendAudit('PRE_ARRIVAL_SENT', inc.incidentId, { offer: next.offers[0] }, 'Sent 60 s pre-arrival alert to hospital.');
    setToast(`Pre-arrival alert sent to ${next.offers[0]?.hospitalName ?? 'hospital'} (60 s timer started).`);
  };

  const handleRespondPreArrival = (hospitalId: string, decision: 'accepted' | 'declined') => {
    const updated = preArrivalOffers.map((o) =>
      o.hospitalId === hospitalId && o.status === 'pending' ? { ...o, status: decision } : o
    );
    if (decision === 'accepted') {
      setPreArrivalOffers(updated);
      appendAudit('PRE_ARRIVAL_ACCEPTED', selectedIncidentId, { hospitalId }, 'Hospital accepted pre-arrival alert.');
      setToast(`${hospitalId} accepted the pre-arrival alert.`);
      return;
    }
    const inc = incidents.find((i) => i.incidentId === selectedIncidentId) ?? incidents[0];
    if (inc && inc.latitude !== null && inc.longitude !== null) {
      const triage = triageById[inc.incidentId];
      const next = advancePreArrivalOffer(
        updated,
        inc.latitude,
        inc.longitude,
        triage.level,
        triage.requiredCapabilities,
        hospitals,
        closures,
        Date.now(),
        `${inc.incidentId} (${triage.level})`
      );
      setPreArrivalOffers(next.offers);
      appendAudit('PRE_ARRIVAL_DECLINED', inc.incidentId, { declinedBy: hospitalId, nextOffer: next.activeDestinationId }, next.alert ?? 'Declined; cascaded to next hospital.');
      setToast(next.alert ?? 'Hospital declined; offered next facility.');
    }
  };

  const handleResponderFailure = (unitId: string, reason: 'declined' | 'timeout_30s' | 'breakdown' | 'offline') => {
    const u = units.find((x) => x.unitId === unitId);
    if (!u || !u.activeIncidentId) return;
    const incId = u.activeIncidentId;
    const res = reassignOnResponderFailure(unitId, incId, units, reason, Date.now());
    setUnits(res.units);
    setDispatchStates((prev) => ({
      ...prev,
      [incId]: {
        ...prev[incId],
        assignedUnitIds: res.replacementUnitId ? [res.replacementUnitId] : [],
        status: res.replacementUnitId ? 'DISPATCHED' : 'QUEUED_NO_UNITS',
        version: prev[incId].version + 1
      }
    }));
    appendAudit('RESPONDER_REASSIGNED', incId, { failedUnitId: unitId, replacementUnitId: res.replacementUnitId, reason }, res.alert);
    setToast(res.alert);
  };

  const handleUpdateTriage = (incidentId: string, patch: Partial<TriageAnswers>) => {
    setDispatchStates((prev) => ({
      ...prev,
      [incidentId]: {
        ...prev[incidentId],
        triageAnswers: {
          ...prev[incidentId].triageAnswers,
          ...patch,
          updatedAt: Date.now(),
          updatedByRole: sessionUser?.role === 'responder' ? 'responder' : 'dispatcher'
        },
        version: prev[incidentId].version + 1
      }
    }));
    appendAudit('TRIAGE_UPDATED', incidentId, patch, 'Updated patient triage; level & hospital requirements recalculated.');
  };

  const handleLoadScenario = (sc: SimulationScenario) => {
    const loaded = sc.build(Date.now());
    setIncidents(loaded.incidents);
    setDispatchStates(loaded.dispatchStates);
    setUnits(loaded.units);
    setHospitals(loaded.hospitals);
    setClosures(loaded.closures);
    setAuditLog(loaded.auditLog);
    setRoutingServiceDown(Boolean(loaded.routingServiceDown));
    setOfflineBanner(loaded.offlineBanner ?? null);
    setHungarianPlan([]);
    setPreArrivalOffers([]);
    setActiveUnitRoutes({});
    inFlightUnitRouteKeysRef.current.clear();
    onSceneTicksRef.current = {};
    const freshOrigins: Record<string, UnitOriginPoint> = {};
    for (const u of loaded.units) {
      if (u.activeIncidentId) freshOrigins[u.unitId] = { lat: u.latitude, lng: u.longitude, label: `${u.label} (${u.homeZone})` };
    }
    setUnitOrigins(freshOrigins);
    setSelectedRecRoutes({ units: {}, hospital: null });
    setSelectedIncidentId(loaded.incidents[0]?.incidentId ?? '');
    setSimRunning(true);
    setToast(`Loaded scenario: ${sc.title}`);
    setActiveNav('Dashboard');
  };

  const handleTriggerFakeIncident = () => {
    const id = `INC-SIM-${Math.floor(100 + Math.random() * 899)}`;
    const now = Date.now();
    const score = Math.floor(45 + Math.random() * 52);
    const inc: AppIncident = {
      incidentId: id,
      userId: 'usr-sim-rand',
      displayName: `Demo Caller ${id.slice(-3)}`,
      eventTimestamp: now - 10_000,
      escalationTimestamp: now - 5_000,
      latitude: Number((12.93 + Math.random() * 0.08).toFixed(5)),
      longitude: Number((77.58 + Math.random() * 0.08).toFixed(5)),
      locationAccuracyMeters: Math.round(12 + Math.random() * 60),
      locationTimestamp: now - 8_000,
      priority: score >= 80 ? 'CRITICAL' : 'HIGH',
      score,
      userResponse: score >= 80 ? 'HELP' : 'NO_RESPONSE',
      deliveryStatus: 'DELIVERED',
      state: 'ESCALATED'
    };
    setIncidents((prev) => [inc, ...prev]);
    setDispatchStates((prev) => ({
      ...prev,
      [id]: {
        incidentId: id,
        status: 'AWAITING_CONFIRMATION',
        triageAnswers: { ...EMPTY_TRIAGE_ANSWERS },
        hazards: { fire: false, entrapment: false, hazard: false },
        assignedUnitIds: [],
        recommendedHospitalId: null,
        notes: ['Injected simulated app incident.'],
        flags: [],
        version: 1
      }
    }));
    appendAudit('INCIDENT_RECEIVED', id, { score, userResponse: inc.userResponse }, 'Simulated app report ingested.');
    setToast(`Injected ${id} (score ${score}).`);
  };

  const handleEmitApkIncident = (payload: RawApkIncidentPayload, analysis: CrashDetectionAnalysis) => {
    const normalized = normalizeAppIncident(payload, Date.now());
    setIncidents((prev) => [normalized, ...prev.filter((i) => i.incidentId !== normalized.incidentId)]);
    setDispatchStates((prev) => ({
      ...prev,
      [normalized.incidentId]: {
        incidentId: normalized.incidentId,
        status: 'AWAITING_CONFIRMATION',
        triageAnswers: { ...EMPTY_TRIAGE_ANSWERS },
        hazards: { fire: false, entrapment: false, hazard: false },
        assignedUnitIds: [],
        recommendedHospitalId: null,
        notes: [analysis.summary, `APK reasons: ${analysis.reasonCodes.join(', ')}`],
        flags: ['APK_SENSOR_REPLAY'],
        version: 1
      }
    }));
    setSelectedIncidentId(normalized.incidentId);
    appendAudit(
      'APK_CRASH_DETECTED',
      normalized.incidentId,
      {
        score: analysis.score,
        accelPeakG: analysis.features.accelPeakG,
        accelMaxJerkGPerSec: analysis.features.accelMaxJerkGPerSec,
        gyroPeakDps: analysis.features.gyroPeakDps,
        speedDropKmh: analysis.features.gpsSpeedDropKmh,
        reasonCodes: analysis.reasonCodes
      },
      `APK sensor detector triggered (${analysis.priority}, score ${analysis.score}/100): ${analysis.reasonCodes.join(', ')}.`
    );
    setToast(`APK crash detected (${normalized.incidentId}, score ${analysis.score}/100) — added to live queue.`);
  };

  const handleTriggerApkCrashDemo = async () => {
    try {
      const resp = await fetch('/assets/synthetic/crash_like.csv');
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const text = await resp.text();
      const analysis = scoreSensorTrace(parseApkSensorCsv(text));
      const payload = buildApkIncidentFromAnalysis(analysis);
      handleEmitApkIncident(payload, analysis);
    } catch (e) {
      setToast(`Failed to load APK crash trace: ${e instanceof Error ? e.message : 'unknown error'}`);
    }
  };

  const handleTriggerRateLimitTest = () => {
    const now = Date.now();
    const uid = 'usr-demo-repeat';
    const check = checkReportRateLimit(uid, recentReportsByUser, now);
    setRecentReportsByUser((prev) => ({
      ...prev,
      [uid]: [...(prev[uid] ?? []).filter((t) => now - t <= 60_000), now]
    }));
    appendAudit(
      check.flagged ? 'RATE_LIMIT_FLAGGED' : 'REPORT_ACCEPTED',
      null,
      { userId: uid, countInWindow: check.countInWindow },
      check.reason ?? `Accepted report ${check.countInWindow}/2 within 60 s window.`
    );
    setToast(check.reason ?? `Report ${check.countInWindow}/2 accepted — click again to trigger rate-limit flag.`);
  };

  const formatClock = (ms: number) =>
    new Date(ms).toLocaleTimeString('en-IN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });

  const availAls = units.filter((u) => u.type === 'AMBULANCE_ALS' && u.status === 'available').length;
  const availBls = units.filter((u) => u.type === 'AMBULANCE_BLS' && u.status === 'available').length;
  const movingUnits = units.filter((u) => u.status === 'en_route' || u.status === 'transporting' || u.status === 'assigned').length;
  const acceptingHosp = hospitals.filter((h) => h.accepting).length;
  const unconfirmedD1 = incidents.filter(
    (i) => levelsById[i.incidentId] === 'D1' && dispatchStates[i.incidentId]?.status === 'AWAITING_CONFIRMATION'
  ).length;

  const navTabs: NavTab[] =
    sessionUser?.role === 'responder'
      ? ['Responder view']
      : sessionUser?.role === 'hospital'
        ? ['Hospital view']
        : ['Dashboard', 'Queue', 'Units', 'Hospitals', 'Timeline', 'Simulator', 'Phone Sim', 'Metrics', 'Responder view', 'Hospital view'];

  const responderUnit = units.find((u) => u.unitId === (sessionUser?.unitId ?? 'AMB-A1')) ?? units[0];
  const responderIncident = responderUnit?.activeIncidentId
    ? incidents.find((i) => i.incidentId === responderUnit.activeIncidentId)
    : incidents[0];

  return (
    <div className="app-shell">
      {/* Permanent SIMULATION banner */}
      <div className="sim-banner" role="banner" aria-label="Simulation safety warning">
        <div>
          <span className="sim-banner-strong">Simulation</span>
          <span>
            POC control room — <strong>do not contact 112</strong> or any real emergency service. All units, hospitals, and incidents are fictional Bengaluru demo data.
          </span>
        </div>
        <span className="sim-banner-meta tabular">
          Demo data · Updated {formatClock(nowMs)} IST
        </span>
      </div>

      {/* Database / Quota Offline Warning Banner */}
      {offlineBanner && (
        <div className="offline-banner" role="alert">
          OFFLINE / STALE DATA WARNING: {offlineBanner}
        </div>
      )}

      {/* Deep Navy Masthead Header */}
      <header className="site-header">
        <div className="brand-group">
          <h1 className="brand-name">LIFELINE Dispatch</h1>
          <span className="brand-sub">Control room POC · Bengaluru</span>
        </div>

        {sessionUser && (
          <nav className="primary-nav" aria-label="Primary navigation">
            {navTabs.map((tab) => (
              <button
                key={tab}
                type="button"
                className={`nav-tab ${activeNav === tab ? 'is-active' : ''}`}
                onClick={() => setActiveNav(tab)}
                aria-current={activeNav === tab ? 'page' : undefined}
              >
                {tab}
              </button>
            ))}
          </nav>
        )}

        <div className="header-controls">
          {sessionUser && (sessionUser.role === 'dispatcher' || sessionUser.role === 'backup_dispatcher') && (
            <label className={`auto-toggle ${autoDispatchDemo ? 'is-on' : ''}`}>
              <input
                type="checkbox"
                checked={autoDispatchDemo}
                onChange={(e) => handleToggleAutoDispatch(e.target.checked)}
              />
              <span>ML Auto: {autoDispatchDemo ? 'ON' : 'OFF'}</span>
            </label>
          )}
          {sessionUser ? (
            <div className="operator-meta" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <div>
                <div className="operator-name">{sessionUser.displayName}</div>
                <div className="operator-role">{sessionUser.role.replace('_', ' ')}</div>
              </div>
              <button type="button" className="nav-logout" onClick={() => setSessionUser(null)}>
                Switch role
              </button>
            </div>
          ) : null}
        </div>
      </header>

      {/* Live status strip */}
      {sessionUser && (
        <div className="status-strip" aria-live="polite">
          <div className="kpi-inline-group">
            <span className={`kpi-inline ${unconfirmedD1 > 0 ? 'is-alert-chip' : ''}`}>
              <span className="kpi-inline-label">D1 awaiting confirmation:</span>
              <span className={`kpi-inline-value tabular ${unconfirmedD1 > 0 ? 'is-alert' : ''}`}>{unconfirmedD1}</span>
            </span>
            <span className="kpi-inline">
              <span className="kpi-inline-label">Available ALS / BLS:</span>
              <span className="kpi-inline-value tabular">{availAls} / {availBls}</span>
            </span>
            <span className="kpi-inline">
              <span className="kpi-inline-label">Moving units:</span>
              <span className="kpi-inline-value tabular">{movingUnits}</span>
            </span>
            <span className="kpi-inline">
              <span className="kpi-inline-label">Accepting hospitals:</span>
              <span className="kpi-inline-value tabular">{acceptingHosp} / {hospitals.length}</span>
            </span>
            {toast && <span className="badge badge-navy">{toast}</span>}
          </div>
          <div className="kpi-inline-group">
            {(() => {
              const allActive = Object.values(activeUnitRoutes);
              const realCount = allActive.filter(
                (r) => r.route.source === 'osrm' || r.route.source === 'ors' || r.route.source === 'cached'
              ).length;
              const badgeCls = routingServiceDown
                ? 'badge-red'
                : realCount > 0
                  ? 'badge-green'
                  : 'badge-amber';
              const label = routingServiceDown
                ? 'Routing down — straight-line fallback'
                : realCount > 0
                  ? `Real road routes active (${realCount} OSRM/cached)`
                  : 'Fetching road routes (fallback shown)';
              return <span className={`badge ${badgeCls}`}>{label}</span>;
            })()}
            <span className={`badge ${offlineBanner ? 'badge-red' : 'badge-green'}`}>
              {offlineBanner
                ? 'Offline (stale cache)'
                : liveFirebaseProject
                  ? `Live Firestore (${liveFirebaseProject})`
                  : simRunning
                    ? 'Sim running (real road tick)'
                    : 'Local seed live'}
            </span>
          </div>
        </div>
      )}

      {/* Main Content Router */}
      {!sessionUser ? (
        <LoginScreen
          onSignIn={(user) => {
            setSessionUser(user);
            if (user.role === 'responder') setActiveNav('Responder view');
            else if (user.role === 'hospital') setActiveNav('Hospital view');
            else setActiveNav('Dashboard');
          }}
        />
      ) : activeNav === 'Dashboard' ? (
        <DashboardScreen
          incidents={incidents}
          dispatchStates={dispatchStates}
          triageById={triageById}
          levelsById={levelsById}
          units={units}
          unitOrigins={unitOrigins}
          activeUnitRoutes={activeUnitRoutes}
          selectedRecRoutes={selectedRecRoutes}
          trafficCorridors={trafficCorridors}
          showTrafficLayer={showTrafficLayer}
          onToggleTrafficLayer={() => setShowTrafficLayer((v) => !v)}
          hospitals={hospitals}
          closures={closures}
          selectedIncidentId={selectedIncidentId}
          onSelectIncident={setSelectedIncidentId}
          trafficFactor={trafficFactor}
          onChangeTraffic={setTrafficFactor}
          weatherFactor={weatherFactor}
          onChangeWeather={setWeatherFactor}
          simSpeed={simSpeed}
          onChangeSimSpeed={setSimSpeed}
          simRunning={simRunning}
          onToggleSim={() => setSimRunning((v) => !v)}
          onStepSim={stepMovement}
          onToggleClosure={(id) => {
            setClosures((prev) => prev.map((c) => (c.id === id ? { ...c, active: !c.active } : c)));
            appendAudit('ROAD_CLOSURE_TOGGLED', null, { closureId: id }, `Toggled simulated road closure ${id}.`);
          }}
          onToggleHazard={handleToggleHazard}
          onConfirmDispatch={handleConfirmDispatch}
          onOverrideDispatch={handleOverrideDispatch}
          onConfirmSafe={handleConfirmSafe}
          mlModel={mlModel}
          autoDispatchDemo={autoDispatchDemo}
          onToggleAutoDispatch={handleToggleAutoDispatch}
          onRunMlAutoDispatchNow={runMlAutoDispatchPass}
          onTriggerApkCrashDemo={() => void handleTriggerApkCrashDemo()}
          nowMs={nowMs}
        />
      ) : activeNav === 'Queue' ? (
        <QueueScreen
          incidents={incidents}
          dispatchStates={dispatchStates}
          triageById={triageById}
          nowMs={nowMs}
          hungarianPlan={hungarianPlan}
          onRunHungarian={handleRunHungarian}
          onApplyHungarian={handleApplyHungarian}
          onMergeDuplicate={handleMergeDuplicate}
          onOpenOnDashboard={(id) => {
            setSelectedIncidentId(id);
            setActiveNav('Dashboard');
          }}
          onTestMultiPatient={handleTestMultiPatient}
        />
      ) : activeNav === 'Units' ? (
        <UnitsScreen
          units={units}
          nowMs={nowMs}
          onUpdateUnitStatus={(uid, st) => {
            setUnits((prev) => prev.map((u) => (u.unitId === uid ? { ...u, status: st, locationUpdatedAt: Date.now() } : u)));
            appendAudit('UNIT_STATUS_CHANGED', null, { unitId: uid, status: st }, `Updated ${uid} status to ${st}.`);
          }}
          onRefreshUnitGps={(uid) => {
            setUnits((prev) => prev.map((u) => (u.unitId === uid ? { ...u, locationUpdatedAt: Date.now() } : u)));
            setToast(`Refreshed GPS timestamp for ${uid}.`);
          }}
          onSimulateFailure={handleResponderFailure}
          onAddUnit={(u) => {
            setUnits((prev) => [...prev, u]);
            appendAudit('UNIT_ADDED', null, { unitId: u.unitId, type: u.type }, `Added fictional unit ${u.callSign}.`);
          }}
        />
      ) : activeNav === 'Hospitals' || activeNav === 'Hospital view' ? (
        <HospitalsScreen
          hospitals={hospitals}
          restrictedHospitalId={activeNav === 'Hospital view' ? (sessionUser.hospitalId ?? 'HOSP-DEMO-01') : undefined}
          preArrivalOffers={preArrivalOffers}
          nowMs={nowMs}
          onUpdateHospital={handleUpdateHospital}
          onRespondPreArrival={handleRespondPreArrival}
          onSendTestPreArrival={handleSendTestPreArrival}
        />
      ) : activeNav === 'Timeline' ? (
        <TimelineScreen auditLog={auditLog} />
      ) : activeNav === 'Simulator' ? (
        <SimulatorScreen
          simRunning={simRunning}
          onToggleSim={() => setSimRunning((v) => !v)}
          onStepSim={stepMovement}
          routingServiceDown={routingServiceDown}
          onToggleRoutingDown={() => setRoutingServiceDown((v) => !v)}
          offlineBanner={offlineBanner}
          onToggleOfflineBanner={() =>
            setOfflineBanner((prev) =>
              prev ? null : 'Firestore connection unavailable / free quota exhausted (simulated). Displaying cached snapshot.'
            )
          }
          onLoadScenario={handleLoadScenario}
          onTriggerRateLimitTest={handleTriggerRateLimitTest}
          onTriggerFakeIncident={handleTriggerFakeIncident}
          onEmitApkIncident={handleEmitApkIncident}
        />
      ) : activeNav === 'Phone Sim' ? (
        <PhoneAppSim onOpenDashboard={() => setActiveNav('Dashboard')} />
      ) : activeNav === 'Metrics' ? (
        <MetricsScreen
          incidents={incidents}
          dispatchStates={dispatchStates}
          units={units}
          hospitals={hospitals}
          auditLog={auditLog}
          mlModel={mlModel}
          onRetrainMlModel={handleRetrainMlModel}
          autoDispatchDemo={autoDispatchDemo}
          onToggleAutoDispatch={handleToggleAutoDispatch}
        />
      ) : (
        <ResponderView
          unit={responderUnit}
          incident={responderIncident}
          dispatchState={responderIncident ? dispatchStates[responderIncident.incidentId] : undefined}
          onAccept={(uid, incId) => {
            setUnits((prev) => prev.map((u) => (u.unitId === uid ? { ...u, status: 'en_route' } : u)));
            appendAudit('RESPONDER_ACCEPTED', incId, { unitId: uid }, `${uid} accepted assignment and is en route.`);
          }}
          onDecline={(uid) => handleResponderFailure(uid, 'declined')}
          onStatusChange={(uid, st) => {
            setUnits((prev) =>
              prev.map((u) =>
                u.unitId === uid
                  ? { ...u, status: st, activeIncidentId: st === 'available' ? null : u.activeIncidentId, locationUpdatedAt: Date.now() }
                  : u
              )
            );
            appendAudit('RESPONDER_STATUS_UPDATED', responderIncident?.incidentId ?? null, { unitId: uid, status: st }, `${uid} updated status to ${st}.`);
          }}
          onUpdateTriage={handleUpdateTriage}
        />
      )}

      {/* Grounded Dark-Slate Bottom Audit Trail Bar */}
      <footer className="audit-bar" aria-label="Recent audit log decisions">
        <span className="audit-bar-label">Audit log ({auditLog.length}):</span>
        {auditLog.slice(0, 3).map((entry) => (
          <span key={entry.logId} className="audit-entry-inline">
            <strong className="tabular">{formatClock(entry.timestamp)}</strong> · {entry.action}
            {entry.incidentId ? ` (${entry.incidentId})` : ''} — {entry.actorName}: {entry.reason}
          </span>
        ))}
      </footer>
    </div>
  );
}