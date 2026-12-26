import { useMemo, useState, type KeyboardEvent } from 'react';
import { evaluateLocationTrust, formatAge, formatTimerMMSS, isWithinServiceArea } from '../lib/geo';
import { buildSingleIncidentRecommendation } from '../lib/recommend';
import type { TrainedDispatchMLModel } from '../lib/mlDispatchModel';
import type { TriageResult } from '../lib/triage';
import type {
  AppIncident,
  DispatchLevel,
  DispatchUnit,
  HazardFlags,
  Hospital,
  IncidentDispatchState,
  RoadClosure,
  RouteEstimate
} from '../types/domain';
import { LiveMap, type ActiveUnitRouteState, type LoadedCorridor, type UnitOriginPoint } from './LiveMap';

type QueueFilter = 'ALL' | 'D1' | 'D2' | 'D3' | 'PENDING';
const LEVEL_WEIGHT: Record<DispatchLevel, number> = { D1: 3, D2: 2, D3: 1 };

interface DashboardScreenProps {
  incidents: AppIncident[];
  dispatchStates: Record<string, IncidentDispatchState>;
  triageById: Record<string, TriageResult>;
  levelsById: Record<string, DispatchLevel>;
  units: DispatchUnit[];
  unitOrigins: Record<string, UnitOriginPoint>;
  activeUnitRoutes: Record<string, ActiveUnitRouteState>;
  selectedRecRoutes: {
    units: Record<string, RouteEstimate>;
    hospital: RouteEstimate | null;
  };
  trafficCorridors: LoadedCorridor[];
  showTrafficLayer: boolean;
  onToggleTrafficLayer: () => void;
  hospitals: Hospital[];
  closures: RoadClosure[];
  selectedIncidentId: string;
  onSelectIncident: (id: string) => void;
  trafficFactor: number;
  onChangeTraffic: (val: number) => void;
  weatherFactor: number;
  onChangeWeather: (val: number) => void;
  simSpeed: number;
  onChangeSimSpeed: (val: number) => void;
  simRunning: boolean;
  onToggleSim: () => void;
  onStepSim: () => void;
  onToggleClosure: (id: string) => void;
  onToggleHazard: (incidentId: string, key: keyof HazardFlags) => void;
  onConfirmDispatch: (incidentId: string) => void;
  onOverrideDispatch: (incidentId: string, unitId: string, reasonCode: string, note: string) => void;
  onConfirmSafe: (incidentId: string) => void;
  mlModel?: TrainedDispatchMLModel;
  autoDispatchDemo: boolean;
  onToggleAutoDispatch: (enabled: boolean) => void;
  onRunMlAutoDispatchNow: () => void;
  onTriggerApkCrashDemo: () => void;
  nowMs: number;
}

export function DashboardScreen({
  incidents,
  dispatchStates,
  triageById,
  levelsById,
  units,
  unitOrigins,
  activeUnitRoutes,
  selectedRecRoutes,
  trafficCorridors,
  showTrafficLayer,
  onToggleTrafficLayer,
  hospitals,
  closures,
  selectedIncidentId,
  onSelectIncident,
  trafficFactor,
  onChangeTraffic,
  weatherFactor,
  onChangeWeather,
  simSpeed,
  onChangeSimSpeed,
  simRunning,
  onToggleSim,
  onStepSim,
  onToggleClosure,
  onToggleHazard,
  onConfirmDispatch,
  onOverrideDispatch,
  onConfirmSafe,
  mlModel: _mlModel,
  autoDispatchDemo,
  onToggleAutoDispatch,
  onRunMlAutoDispatchNow,
  onTriggerApkCrashDemo,
  nowMs
}: DashboardScreenProps) {
  const [queueFilter, setQueueFilter] = useState<QueueFilter>('ALL');
  const [showRoutesDrawer, setShowRoutesDrawer] = useState(false);
  const [showOverrideForm, setShowOverrideForm] = useState(false);
  const [overrideReasonCode, setOverrideReasonCode] = useState('Local road knowledge');
  const [overrideNote, setOverrideNote] = useState('');
  const [overrideUnitId, setOverrideUnitId] = useState('');
  const [overrideError, setOverrideError] = useState<string | null>(null);

  const sortedIncidents = useMemo(() => {
    return [...incidents].sort((a, b) => {
      const dsA = dispatchStates[a.incidentId];
      const dsB = dispatchStates[b.incidentId];
      const aActive = dsA?.status === 'AWAITING_CONFIRMATION' || dsA?.status === 'NO_LOCATION';
      const bActive = dsB?.status === 'AWAITING_CONFIRMATION' || dsB?.status === 'NO_LOCATION';
      if (aActive !== bActive) return aActive ? -1 : 1;
      const lvlDiff = LEVEL_WEIGHT[levelsById[b.incidentId]] - LEVEL_WEIGHT[levelsById[a.incidentId]];
      if (lvlDiff !== 0) return lvlDiff;
      return a.eventTimestamp - b.eventTimestamp;
    });
  }, [incidents, dispatchStates, levelsById]);

  const filteredIncidents = useMemo(() => {
    return sortedIncidents.filter((inc) => {
      if (queueFilter === 'ALL') return true;
      if (queueFilter === 'PENDING') return inc.state === 'PENDING';
      return levelsById[inc.incidentId] === queueFilter && inc.state !== 'PENDING';
    });
  }, [sortedIncidents, queueFilter, levelsById]);

  const selectedIncident =
    incidents.find((i) => i.incidentId === selectedIncidentId) ?? sortedIncidents[0];

  if (!selectedIncident) {
    return (
      <div className="page-container">
        <div className="alert-box alert-box-navy">No incidents loaded. Use the Simulator tab to inject or load a scenario.</div>
      </div>
    );
  }

  const selectedState = dispatchStates[selectedIncident.incidentId];
  const selectedTriage = triageById[selectedIncident.incidentId];

  const selectedRecommendation = buildSingleIncidentRecommendation(
    selectedIncident,
    selectedTriage,
    units,
    hospitals,
    incidents,
    closures,
    nowMs,
    trafficFactor,
    weatherFactor
  );

  const selectedLocationTrust = evaluateLocationTrust(
    selectedIncident.latitude,
    selectedIncident.longitude,
    selectedIncident.locationAccuracyMeters,
    selectedIncident.locationTimestamp,
    nowMs
  );

  const outsideArea =
    selectedIncident.latitude !== null &&
    selectedIncident.longitude !== null &&
    !isWithinServiceArea(selectedIncident.latitude, selectedIncident.longitude);

  const waitSecondsSelected = Math.max(0, Math.round((nowMs - selectedIncident.eventTimestamp) / 1000));
  const activeTrips = units.filter(
    (u) =>
      u.activeIncidentId &&
      (u.status === 'assigned' || u.status === 'en_route' || u.status === 'on_scene' || u.status === 'transporting')
  );

  const levelBadgeClass = (level: DispatchLevel, isPending: boolean) => {
    if (isPending) return 'badge badge-amber';
    if (level === 'D1') return 'badge badge-red';
    if (level === 'D2') return 'badge badge-amber';
    return 'badge badge-neutral';
  };

  const statusLabel = (status: IncidentDispatchState['status']) => {
    switch (status) {
      case 'AWAITING_CONFIRMATION':
        return 'Awaiting confirm';
      case 'PENDING_APP':
        return 'App pending';
      case 'NO_LOCATION':
        return 'No location';
      case 'DISPATCHED':
        return 'Dispatched';
      case 'EN_ROUTE':
        return 'En route';
      case 'CANCELLED':
        return 'Stood down';
      default:
        return status.replaceAll('_', ' ');
    }
  };

  const countFor = (filter: QueueFilter) => {
    if (filter === 'ALL') return incidents.length;
    if (filter === 'PENDING') return incidents.filter((i) => i.state === 'PENDING').length;
    return incidents.filter((i) => levelsById[i.incidentId] === filter && i.state !== 'PENDING').length;
  };

  const handleQueueKeyDown = (e: KeyboardEvent<HTMLUListElement>) => {
    const idx = filteredIncidents.findIndex((i) => i.incidentId === selectedIncident.incidentId);
    if (e.key === 'ArrowDown' && idx < filteredIncidents.length - 1) {
      e.preventDefault();
      onSelectIncident(filteredIncidents[idx + 1].incidentId);
    } else if (e.key === 'ArrowUp' && idx > 0) {
      e.preventDefault();
      onSelectIncident(filteredIncidents[idx - 1].incidentId);
    }
  };

  return (
    <main className="control-room">
      {/* LEFT PANE: Priority Queue */}
      <section className="pane pane-left" aria-label="Priority incident queue">
        <div className="pane-header">
          <h2 className="pane-title">Priority queue</h2>
          <span className="badge badge-neutral tabular">{filteredIncidents.length} shown</span>
        </div>

        <div className="filter-tabs" role="tablist" aria-label="Filter queue by level">
          {(['ALL', 'D1', 'D2', 'D3', 'PENDING'] as QueueFilter[]).map((f) => (
            <button
              key={f}
              type="button"
              role="tab"
              aria-selected={queueFilter === f}
              className={`filter-tab tabular ${queueFilter === f ? 'is-active' : ''}`}
              onClick={() => setQueueFilter(f)}
            >
              {f === 'ALL' ? 'All' : f === 'PENDING' ? 'Pending' : f} ({countFor(f)})
            </button>
          ))}
        </div>

        <div className="pane-scroll">
          <ul
            className="queue-list"
            role="listbox"
            aria-label="Incidents ordered by priority and wait time"
            onKeyDown={handleQueueKeyDown}
          >
            {filteredIncidents.map((inc) => {
              const ds = dispatchStates[inc.incidentId];
              const level = levelsById[inc.incidentId];
              const isSelected = inc.incidentId === selectedIncident.incidentId;
              const trust = evaluateLocationTrust(
                inc.latitude,
                inc.longitude,
                inc.locationAccuracyMeters,
                inc.locationTimestamp,
                nowMs
              );
              const waitSec = Math.max(0, Math.round((nowMs - inc.eventTimestamp) / 1000));
              const isD1Unconfirmed = level === 'D1' && ds.status === 'AWAITING_CONFIRMATION';
              const isOver30s = isD1Unconfirmed && waitSec >= 30;

              return (
                <li key={inc.incidentId} className="queue-item" role="option" aria-selected={isSelected}>
                  <button
                    type="button"
                    className={`queue-row-btn ${isSelected ? 'is-selected' : ''} ${
                      isD1Unconfirmed && !isSelected ? 'is-escalated-d1' : ''
                    }`}
                    onClick={() => {
                      onSelectIncident(inc.incidentId);
                      setShowOverrideForm(false);
                      setOverrideError(null);
                    }}
                  >
                    <div className="queue-row-top">
                      <span className="incident-id tabular">{inc.incidentId}</span>
                      <span className={levelBadgeClass(level, inc.state === 'PENDING')}>
                        {inc.state === 'PENDING'
                          ? 'Pending (unconfirmed)'
                          : level === 'D1'
                            ? 'D1 Critical'
                            : level === 'D2'
                              ? 'D2 Urgent'
                              : 'D3 Monitor'}
                      </span>
                    </div>

                    <div className="queue-row-mid">
                      <span className="queue-row-name">{inc.displayName}</span>
                      <span className="tabular">
                        Wait <strong>{formatTimerMMSS(waitSec)}</strong>
                      </span>
                    </div>

                    <div className="queue-row-meta">
                      <span>Score {inc.score} · {inc.userResponse}</span>
                      <span>{statusLabel(ds.status)}</span>
                    </div>

                    <div className="queue-flags">
                      {trust.status === 'fresh' && (
                        <span className="badge badge-green">
                          GPS ±{Math.round(trust.accuracyMeters ?? 0)} m · {formatAge(trust.ageSeconds ?? 0)} ago
                        </span>
                      )}
                      {trust.status === 'stale' && (
                        <span className="badge badge-amber">Stale GPS · {formatAge(trust.ageSeconds ?? 0)}</span>
                      )}
                      {trust.status === 'inaccurate' && (
                        <span className="badge badge-amber">Low accuracy ±{Math.round(trust.accuracyMeters ?? 0)} m</span>
                      )}
                      {trust.status === 'missing' && (
                        <span className="badge badge-red">No location</span>
                      )}
                      {isOver30s && <span className="badge badge-red">30 s SLA alert</span>}
                      {(ds.potentialDuplicateIds?.length ?? 0) > 0 && (
                        <span className="badge badge-amber">Possible duplicate</span>
                      )}
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      </section>

      {/* CENTER PANE: Live Operational Map */}
      <section className="map-pane" aria-label="Operational map">
        <div className="map-toolbar">
          <div className="map-toolbar-group">
            <label className="toolbar-field">
              <span>Traffic</span>
              <select
                className="select-inline"
                value={trafficFactor}
                onChange={(e) => onChangeTraffic(Number(e.target.value))}
              >
                <option value={1.0}>Normal</option>
                <option value={1.35}>Heavy</option>
                <option value={1.7}>Severe</option>
              </select>
            </label>
            <label className="toolbar-field">
              <span>Weather</span>
              <select
                className="select-inline"
                value={weatherFactor}
                onChange={(e) => onChangeWeather(Number(e.target.value))}
              >
                <option value={1.0}>Clear</option>
                <option value={1.25}>Rain</option>
              </select>
            </label>
            <label className="toolbar-field">
              <span>Pace</span>
              <select
                className="select-inline"
                value={simSpeed}
                onChange={(e) => onChangeSimSpeed(Number(e.target.value))}
                aria-label="Simulation time speed"
              >
                <option value={1}>1x Live</option>
                <option value={2}>2x</option>
                <option value={5}>5x</option>
              </select>
            </label>
          </div>
          <div className="map-toolbar-group">
            <button
              type="button"
              className={`btn btn-sm ${simRunning ? 'btn-primary' : 'btn-outline'}`}
              onClick={onToggleSim}
            >
              {simRunning ? 'Pause' : 'Play'}
            </button>
            <button type="button" className="btn btn-outline btn-sm" onClick={onStepSim}>
              Step
            </button>
            <button
              type="button"
              className={`btn btn-sm ${showTrafficLayer ? 'btn-primary' : 'btn-outline'}`}
              onClick={onToggleTrafficLayer}
            >
              Traffic: {showTrafficLayer ? 'ON' : 'OFF'}
            </button>
            <button
              type="button"
              className="btn btn-danger-outline btn-sm"
              onClick={onTriggerApkCrashDemo}
              title="Runs crash_like.csv (50 Hz) from app-standard-debug.apk through detector into live queue"
            >
              + APK Crash
            </button>
            {closures.map((c) => (
              <button
                key={c.id}
                type="button"
                className={`btn btn-sm ${c.active ? 'btn-danger-outline' : 'btn-outline'}`}
                onClick={() => onToggleClosure(c.id)}
              >
                {c.active ? `Clear ${c.id}` : c.id}
              </button>
            ))}
          </div>
        </div>

        <LiveMap
          incidents={incidents}
          dispatchStates={dispatchStates}
          levelsById={levelsById}
          selectedIncidentId={selectedIncident.incidentId}
          onSelectIncident={onSelectIncident}
          units={units}
          unitOrigins={unitOrigins}
          activeUnitRoutes={activeUnitRoutes}
          selectedRecRoutes={selectedRecRoutes}
          trafficCorridors={trafficCorridors}
          showTrafficLayer={showTrafficLayer}
          trafficFactor={trafficFactor}
          weatherFactor={weatherFactor}
          simSpeed={simSpeed}
          hospitals={hospitals}
          closures={closures}
          selectedRecommendation={selectedRecommendation}
          nowMs={nowMs}
        />

        <div className="map-footer-bar">
          <div className="legend-row" aria-label="Map legend">
            <span className="legend-item">
              <span className="legend-swatch" style={{ background: '#188038' }} /> Free
            </span>
            <span className="legend-item">
              <span className="legend-swatch" style={{ background: '#f29900' }} /> Slow
            </span>
            <span className="legend-item">
              <span className="legend-swatch" style={{ background: '#d93025' }} /> Heavy
            </span>
            <span className="legend-item">
              <span className="legend-swatch" style={{ background: '#8c1d18' }} /> Jam
            </span>
            <span className="legend-item">
              <span className="legend-swatch" style={{ background: '#f7dfd7', borderColor: '#b50909', borderStyle: 'dashed' }} /> Closure
            </span>
          </div>
          <div className="action-row" style={{ gap: 8, alignItems: 'center' }}>
            {activeTrips.length > 0 && (
              <button
                type="button"
                className={`btn btn-sm ${showRoutesDrawer ? 'btn-primary' : 'btn-outline'}`}
                onClick={() => setShowRoutesDrawer((v) => !v)}
              >
                {showRoutesDrawer ? `Hide active routes (${activeTrips.length})` : `Active routes (${activeTrips.length})`}
              </button>
            )}
            <span className="tabular" style={{ color: '#64748b', fontSize: 11 }}>
              {trafficCorridors.some((c) => c.source !== 'straight-line-fallback')
                ? 'OSRM road geometry active (simulated)'
                : 'Loading road geometry (approximate shown)'}
            </span>
          </div>
        </div>

        {showRoutesDrawer && activeTrips.length > 0 && (
          <div className="routes-drawer" aria-label="Active vehicle origin and hospital destinations">
            {activeTrips.map((u) => {
              const origin = unitOrigins[u.unitId];
              const ds = dispatchStates[u.activeIncidentId!];
              const destHosp = hospitals.find((h) => h.hospitalId === ds?.recommendedHospitalId);
              const activeR = activeUnitRoutes[u.unitId];
              return (
                <div key={u.unitId} className="routes-drawer-row">
                  <strong>{u.callSign}</strong>
                  <span className="badge badge-navy">{u.status.replace('_', ' ')}</span>
                  <span className="tabular" style={{ color: '#4a535e' }}>
                    {activeR ? `${activeR.speedKmh.toFixed(0)} km/h · ${activeR.route.etaMinutes.toFixed(1)}m` : 'Routing'}
                  </span>
                  <span>
                    {origin?.label ?? u.label} → <strong>{u.activeIncidentId}</strong> → {destHosp?.shortName ?? 'TBD'}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* RIGHT PANE: Incident Detail & Recommendation */}
      <section className="pane pane-right" aria-label="Selected incident details and dispatch actions">
        <div className="pane-header">
          <h2 className="pane-title tabular">{selectedIncident.incidentId}</h2>
          <span className={levelBadgeClass(selectedTriage.level, selectedIncident.state === 'PENDING')}>
            {selectedTriage.level} · {selectedTriage.levelSource === 'TRIAGE_ANSWERS' ? 'Triage override' : 'Sensor rule'}
          </span>
        </div>

        <div className="pane-scroll">
          <div className="detail-section">
            {outsideArea && (
              <div className="alert-box alert-box-red" role="alert">
                <strong>Outside service area:</strong> Handle manually.
              </div>
            )}

            {selectedTriage.level === 'D1' &&
              selectedState.status === 'AWAITING_CONFIRMATION' &&
              waitSecondsSelected >= 30 && (
                <div className="alert-box alert-box-red" role="alert">
                  <strong>30 s D1 escalation:</strong> Unconfirmed for {formatTimerMMSS(waitSecondsSelected)}.
                </div>
              )}

            {(selectedState.potentialDuplicateIds?.length ?? 0) > 0 && !selectedState.duplicateOf && (
              <div className="alert-box alert-box-amber">
                <strong>Possible duplicate:</strong> Near {selectedState.potentialDuplicateIds!.join(', ')}. Review in Queue.
              </div>
            )}

            {selectedLocationTrust.status === 'missing' && (
              <div className="alert-box alert-box-red">
                <strong>No location available.</strong> {selectedLocationTrust.warning}
              </div>
            )}

            <div className="kv-grid">
              <span className="kv-key">Caller</span>
              <span className="kv-val">{selectedIncident.displayName}</span>
              <span className="kv-key">Status</span>
              <span className="kv-val">
                {statusLabel(selectedState.status)} · Wait {formatTimerMMSS(waitSecondsSelected)}
              </span>
              {selectedLocationTrust.status !== 'missing' && (
                <>
                  <span className="kv-key">Location</span>
                  <span className="kv-val tabular">
                    {selectedIncident.latitude!.toFixed(4)}, {selectedIncident.longitude!.toFixed(4)}
                  </span>
                  <span className="kv-key">GPS trust</span>
                  <span className="kv-val tabular">
                    <span className={`badge ${selectedLocationTrust.status === 'fresh' ? 'badge-green' : 'badge-amber'}`}>
                      ±{Math.round(selectedLocationTrust.accuracyMeters ?? 0)} m · {formatAge(selectedLocationTrust.ageSeconds ?? 0)} ago
                    </span>
                  </span>
                </>
              )}
              {selectedState.assignedUnitIds.length > 0 && (
                <>
                  <span className="kv-key">Assigned</span>
                  <span className="kv-val">{selectedState.assignedUnitIds.join(', ')}</span>
                </>
              )}
            </div>
          </div>

          <div className="detail-section">
            <h3 className="detail-section-title">Hazards</h3>
            <div className="hazard-row">
              {(['fire', 'entrapment', 'hazard'] as Array<keyof HazardFlags>).map((key) => (
                <label key={key} className={`checkbox-chip ${selectedState.hazards[key] ? 'is-checked' : ''}`}>
                  <input
                    type="checkbox"
                    checked={selectedState.hazards[key]}
                    onChange={() => onToggleHazard(selectedIncident.incidentId, key)}
                  />
                  <span>{key === 'fire' ? 'Fire' : key === 'entrapment' ? 'Entrapment' : 'Road hazard'}</span>
                </label>
              ))}
            </div>
          </div>

          <div className="detail-section">
            <h3 className="detail-section-title">Assigned / Recommended Dispatch</h3>
            {selectedRecommendation.unmetNeeds.map((need, idx) => (
              <div key={idx} className="alert-box alert-box-red">{need}</div>
            ))}
            {selectedRecommendation.units.length === 0 ? (
              <p style={{ margin: 0, fontSize: 12, color: '#4a535e' }}>
                {selectedTriage.level === 'D3'
                  ? 'D3 Monitor: watch without dispatch.'
                  : 'No available fresh units.'}
              </p>
            ) : (
              selectedRecommendation.units.map((uRec) => {
                const fetched = selectedRecRoutes.units[uRec.unit.unitId];
                const rawActive = activeUnitRoutes[uRec.unit.unitId];
                const activeMatches =
                  rawActive &&
                  uRec.unit.activeIncidentId === selectedIncident.incidentId &&
                  rawActive.targetKey.includes(`|${selectedIncident.incidentId}|`)
                    ? rawActive.route
                    : undefined;
                const displayRoute = activeMatches ?? fetched ?? uRec.route;
                const originLabel = unitOrigins[uRec.unit.unitId]?.label ?? uRec.unit.homeZone;
                const srcTag =
                  displayRoute.source === 'osrm' || displayRoute.source === 'ors'
                    ? 'OSRM'
                    : displayRoute.source === 'cached'
                      ? 'Cached'
                      : 'Est.';
                return (
                  <div key={uRec.unit.unitId} className="rec-item">
                    <div className="rec-item-head">
                      <span className="rec-unit-name">{uRec.unit.callSign}</span>
                      <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                        <span className={`badge ${srcTag === 'Est.' ? 'badge-amber' : 'badge-neutral'}`}>{srcTag}</span>
                        <span className="badge badge-navy tabular">ETA {displayRoute.etaMinutes.toFixed(1)} min</span>
                      </div>
                    </div>
                    <div className="rec-role">
                      {originLabel} ({displayRoute.distanceKm.toFixed(1)} km) ·{' '}
                      {srcTag === 'Est.'
                        ? (uRec.reasons[0] ?? 'Best match')
                        : `Road route via ${srcTag} · traffic-weighted`}
                    </div>
                  </div>
                );
              })
            )}

            {selectedRecommendation.hospital && (
              (() => {
                const hospRoute = selectedRecRoutes.hospital ?? selectedRecommendation.hospital.route;
                const freeBeds = Math.max(
                  0,
                  selectedRecommendation.hospital.hospital.emergencyBeds -
                    selectedRecommendation.hospital.hospital.reservedEmergencyBeds
                );
                return (
                  <div className="rec-item" style={{ marginBottom: 0, borderLeftColor: '#059669' }}>
                    <div className="rec-item-head">
                      <span className="rec-unit-name">{selectedRecommendation.hospital.hospital.shortName}</span>
                      <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                        <span className={`badge ${hospRoute.source === 'straight-line-fallback' ? 'badge-amber' : 'badge-neutral'}`}>
                          {hospRoute.source === 'straight-line-fallback' ? 'Est.' : hospRoute.source === 'cached' ? 'Cached' : 'OSRM'}
                        </span>
                        <span className="badge badge-green tabular">ETA {hospRoute.etaMinutes.toFixed(1)} min</span>
                      </div>
                    </div>
                    <div className="rec-role">
                      Level {selectedRecommendation.hospital.hospital.traumaLevel} · {freeBeds} ED beds free
                      {selectedRecommendation.hospital.readinessUnconfirmed ? ' · Readiness >30m' : ''}
                    </div>
                  </div>
                );
              })()
            )}
          </div>

        {showOverrideForm && (
          <div className="detail-section" style={{ background: '#e8edf3' }}>
            {overrideError && <div className="alert-box alert-box-red">{overrideError}</div>}
            <label className="field-label" htmlFor="override-unit">Assign alternative unit</label>
            <select
              id="override-unit"
              className="select-input"
              value={overrideUnitId}
              onChange={(e) => setOverrideUnitId(e.target.value)}
              style={{ marginBottom: 8 }}
            >
              <option value="">Select available unit…</option>
              {units
                .filter((u) => u.status === 'available')
                .map((u) => (
                  <option key={u.unitId} value={u.unitId}>{u.callSign} — {u.label}</option>
                ))}
            </select>
            <label className="field-label" htmlFor="override-reason">Reason category</label>
            <select
              id="override-reason"
              className="select-input"
              value={overrideReasonCode}
              onChange={(e) => setOverrideReasonCode(e.target.value)}
              style={{ marginBottom: 8 }}
            >
              <option>Local road knowledge</option>
              <option>Caller requested specific unit/facility</option>
              <option>Verified phone triage change</option>
              <option>Coverage balancing</option>
            </select>
            <label className="field-label" htmlFor="override-note">Written justification</label>
            <textarea
              id="override-note"
              className="text-input"
              rows={2}
              value={overrideNote}
              onChange={(e) => setOverrideNote(e.target.value)}
              placeholder="State why the recommended option was overridden"
              style={{ marginBottom: 8 }}
            />
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => {
                if (!overrideUnitId || !overrideNote.trim()) {
                  setOverrideError('Select a unit and enter a written reason.');
                  return;
                }
                setOverrideError(null);
                onOverrideDispatch(selectedIncident.incidentId, overrideUnitId, overrideReasonCode, overrideNote.trim());
                setShowOverrideForm(false);
                setOverrideNote('');
              }}
            >
              Log override and assign
            </button>
          </div>
        )}
        </div>

        {/* Sticky Dispatcher Action Dock */}
        <div className="pane-action-dock">
          <button
            type="button"
            className="btn btn-primary"
            style={{ width: '100%' }}
            onClick={() => onConfirmDispatch(selectedIncident.incidentId)}
            disabled={
              selectedRecommendation.units.length === 0 ||
              selectedState.status === 'DISPATCHED' ||
              selectedState.status === 'EN_ROUTE' ||
              selectedState.status === 'CANCELLED'
            }
          >
            Confirm &amp; dispatch recommended
          </button>

          <div className="action-row" style={{ marginTop: 6 }}>
            <button
              type="button"
              className={`btn btn-sm ${autoDispatchDemo ? 'btn-primary' : 'btn-outline'}`}
              style={{ flex: 1 }}
              onClick={() => onToggleAutoDispatch(!autoDispatchDemo)}
            >
              {autoDispatchDemo ? 'Auto ML: ON' : 'Auto ML'}
            </button>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={onRunMlAutoDispatchNow}
            >
              Run ML once
            </button>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={() => setShowOverrideForm((prev) => !prev)}
            >
              Override
            </button>
            <button
              type="button"
              className="btn btn-danger-outline btn-sm"
              onClick={() => onConfirmSafe(selectedIncident.incidentId)}
              disabled={selectedState.status === 'CANCELLED'}
            >
              Mark Safe
            </button>
          </div>
        </div>
      </section>
    </main>
  );
}