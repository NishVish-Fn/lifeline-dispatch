import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import { createBengaluruSeed } from '../data/bengaluruSeed';
import { evaluateLocationTrust, formatAge, formatTimerMMSS } from '../lib/geo';
import { buildSingleIncidentRecommendation } from '../lib/recommend';
import { evaluateTriage } from '../lib/triage';
import type {
  AuditLogEntry,
  DispatchLevel,
  DispatchUnit,
  HazardFlags,
  IncidentDispatchState,
  RoadClosure
} from '../types/domain';
import { LiveMap } from './LiveMap';

type NavTab =
  | 'Dashboard'
  | 'Queue'
  | 'Units'
  | 'Hospitals'
  | 'Timeline'
  | 'Simulator'
  | 'Metrics'
  | 'Responder view'
  | 'Hospital view';

type QueueFilter = 'ALL' | 'D1' | 'D2' | 'D3' | 'PENDING';

const LEVEL_WEIGHT: Record<DispatchLevel, number> = { D1: 3, D2: 2, D3: 1 };

export function DashboardScreen() {
  const [initialSeed] = useState(() => createBengaluruSeed(Date.now()));
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [activeNav, setActiveNav] = useState<NavTab>('Dashboard');
  const [queueFilter, setQueueFilter] = useState<QueueFilter>('ALL');
  const [autoDispatchDemo, setAutoDispatchDemo] = useState(false);

  const [incidents] = useState(initialSeed.incidents);
  const [dispatchStates, setDispatchStates] = useState<Record<string, IncidentDispatchState>>(
    initialSeed.dispatchStates
  );
  const [units, setUnits] = useState<DispatchUnit[]>(initialSeed.units);
  const [hospitals] = useState(initialSeed.hospitals);
  const [closures, setClosures] = useState<RoadClosure[]>(initialSeed.closures);
  const [auditLog, setAuditLog] = useState<AuditLogEntry[]>(initialSeed.auditLog);

  const [trafficFactor, setTrafficFactor] = useState(1.0);
  const [weatherFactor, setWeatherFactor] = useState(1.0);
  const [selectedIncidentId, setSelectedIncidentId] = useState<string>('INC-2612-014');

  // Override inline form state
  const [showOverrideForm, setShowOverrideForm] = useState(false);
  const [overrideReasonCode, setOverrideReasonCode] = useState('Local road knowledge');
  const [overrideNote, setOverrideNote] = useState('');
  const [overrideUnitId, setOverrideUnitId] = useState('');
  const [lastFeedback, setLastFeedback] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const triageById = useMemo(() => {
    const map: Record<string, ReturnType<typeof evaluateTriage>> = {};
    for (const inc of incidents) {
      const ds = dispatchStates[inc.incidentId];
      map[inc.incidentId] = evaluateTriage(inc, ds.triageAnswers, ds.hazards);
    }
    return map;
  }, [incidents, dispatchStates]);

  const levelsById = useMemo(() => {
    const map: Record<string, DispatchLevel> = {};
    for (const inc of incidents) {
      map[inc.incidentId] = triageById[inc.incidentId].level;
    }
    return map;
  }, [incidents, triageById]);

  const sortedIncidents = useMemo(() => {
    return [...incidents].sort((a, b) => {
      const dsA = dispatchStates[a.incidentId];
      const dsB = dispatchStates[b.incidentId];
      const aActive = dsA.status === 'AWAITING_CONFIRMATION' || dsA.status === 'NO_LOCATION';
      const bActive = dsB.status === 'AWAITING_CONFIRMATION' || dsB.status === 'NO_LOCATION';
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
  const selectedState = dispatchStates[selectedIncident.incidentId];
  const selectedTriage = triageById[selectedIncident.incidentId];

  const selectedRecommendation = useMemo(() => {
    return buildSingleIncidentRecommendation(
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
  }, [selectedIncident, selectedTriage, units, hospitals, incidents, closures, nowMs, trafficFactor, weatherFactor]);

  const selectedLocationTrust = evaluateLocationTrust(
    selectedIncident.latitude,
    selectedIncident.longitude,
    selectedIncident.locationAccuracyMeters,
    selectedIncident.locationTimestamp,
    nowMs
  );

  // KPI counts for compact status bar
  const kpis = useMemo(() => {
    const unconfirmedD1 = incidents.filter((inc) => {
      const ds = dispatchStates[inc.incidentId];
      return levelsById[inc.incidentId] === 'D1' && ds.status === 'AWAITING_CONFIRMATION';
    }).length;
    const availAls = units.filter((u) => u.type === 'AMBULANCE_ALS' && u.status === 'available').length;
    const availBls = units.filter((u) => u.type === 'AMBULANCE_BLS' && u.status === 'available').length;
    const acceptingHosp = hospitals.filter((h) => h.accepting).length;
    const activeClosures = closures.filter((c) => c.active).length;
    return { unconfirmedD1, availAls, availBls, acceptingHosp, activeClosures };
  }, [incidents, dispatchStates, levelsById, units, hospitals, closures]);

  const appendAudit = (
    action: string,
    incidentId: string | null,
    inputs: Record<string, unknown>,
    reason: string
  ) => {
    const entry: AuditLogEntry = {
      logId: `LOG-${Math.floor(1000 + Math.random() * 9000)}`,
      timestamp: Date.now(),
      actorName: 'Meera Nair',
      actorRole: 'dispatcher',
      action,
      incidentId,
      inputs,
      reason
    };
    setAuditLog((prev) => [entry, ...prev].slice(0, 25));
  };

  const handleToggleHazard = (key: keyof HazardFlags) => {
    const current = selectedState.hazards[key];
    setDispatchStates((prev) => ({
      ...prev,
      [selectedIncident.incidentId]: {
        ...prev[selectedIncident.incidentId],
        hazards: { ...prev[selectedIncident.incidentId].hazards, [key]: !current },
        version: prev[selectedIncident.incidentId].version + 1
      }
    }));
    appendAudit(
      'HAZARD_FLAG_CHANGED',
      selectedIncident.incidentId,
      { hazard: key, value: !current },
      `Dispatcher ${!current ? 'marked' : 'cleared'} ${key} hazard flag.`
    );
  };

  const handleConfirmDispatch = () => {
    const assignedIds = selectedRecommendation.units.map((u) => u.unit.unitId);
    if (assignedIds.length === 0) {
      setLastFeedback('No suitable fresh units available to assign. Incident remains flagged.');
      return;
    }

    setUnits((prev) =>
      prev.map((u) =>
        assignedIds.includes(u.unitId)
          ? { ...u, status: 'assigned', activeIncidentId: selectedIncident.incidentId }
          : u
      )
    );
    setDispatchStates((prev) => ({
      ...prev,
      [selectedIncident.incidentId]: {
        ...prev[selectedIncident.incidentId],
        status: 'DISPATCHED',
        assignedUnitIds: assignedIds,
        recommendedHospitalId: selectedRecommendation.hospital?.hospital.hospitalId ?? null,
        confirmedBy: 'Meera Nair (Dispatcher)',
        confirmedAt: Date.now(),
        overridden: false,
        version: prev[selectedIncident.incidentId].version + 1
      }
    }));
    appendAudit(
      'DISPATCH_CONFIRMED',
      selectedIncident.incidentId,
      {
        level: selectedTriage.level,
        assignedUnits: assignedIds,
        hospital: selectedRecommendation.hospital?.hospital.hospitalId ?? null,
        etaSource: selectedRecommendation.units[0]?.route.source
      },
      `Confirmed recommended ${selectedTriage.level} assignment (${assignedIds.join(', ')}).`
    );
    setLastFeedback(`Dispatched ${assignedIds.join(', ')} to ${selectedIncident.incidentId} (simulated).`);
    setShowOverrideForm(false);
  };

  const handleSubmitOverride = () => {
    const trimmed = overrideNote.trim();
    if (!overrideUnitId || !trimmed) {
      setLastFeedback('Override requires selecting a unit and entering a written reason.');
      return;
    }
    setUnits((prev) =>
      prev.map((u) =>
        u.unitId === overrideUnitId
          ? { ...u, status: 'assigned', activeIncidentId: selectedIncident.incidentId }
          : u
      )
    );
    setDispatchStates((prev) => ({
      ...prev,
      [selectedIncident.incidentId]: {
        ...prev[selectedIncident.incidentId],
        status: 'DISPATCHED',
        assignedUnitIds: [overrideUnitId],
        confirmedBy: 'Meera Nair (Dispatcher)',
        confirmedAt: Date.now(),
        overridden: true,
        overrideReason: `${overrideReasonCode}: ${trimmed}`,
        version: prev[selectedIncident.incidentId].version + 1
      }
    }));
    appendAudit(
      'DISPATCH_OVERRIDDEN',
      selectedIncident.incidentId,
      { selectedUnitId: overrideUnitId, recommendedUnits: selectedRecommendation.units.map((u) => u.unit.unitId) },
      `Override (${overrideReasonCode}): ${trimmed}`
    );
    setLastFeedback(`Override logged and ${overrideUnitId} assigned to ${selectedIncident.incidentId}.`);
    setShowOverrideForm(false);
    setOverrideNote('');
  };

  const handleConfirmSafe = () => {
    const toRelease = selectedState.assignedUnitIds;
    if (toRelease.length > 0) {
      setUnits((prev) =>
        prev.map((u) =>
          toRelease.includes(u.unitId) ? { ...u, status: 'available', activeIncidentId: null } : u
        )
      );
    }
    setDispatchStates((prev) => ({
      ...prev,
      [selectedIncident.incidentId]: {
        ...prev[selectedIncident.incidentId],
        status: 'CANCELLED',
        assignedUnitIds: [],
        version: prev[selectedIncident.incidentId].version + 1
      }
    }));
    appendAudit(
      'INCIDENT_MARKED_SAFE',
      selectedIncident.incidentId,
      { releasedUnits: toRelease },
      'Dispatcher confirmed safe / stand down and released assigned units.'
    );
    setLastFeedback(`Marked ${selectedIncident.incidentId} safe; released ${toRelease.length} unit(s).`);
  };

  const handleQueueKeyDown = (e: KeyboardEvent<HTMLUListElement>) => {
    const idx = filteredIncidents.findIndex((i) => i.incidentId === selectedIncident.incidentId);
    if (e.key === 'ArrowDown' && idx < filteredIncidents.length - 1) {
      e.preventDefault();
      setSelectedIncidentId(filteredIncidents[idx + 1].incidentId);
    } else if (e.key === 'ArrowUp' && idx > 0) {
      e.preventDefault();
      setSelectedIncidentId(filteredIncidents[idx - 1].incidentId);
    }
  };

  const formatClock = (ms: number) =>
    new Date(ms).toLocaleTimeString('en-IN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });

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

  const waitSecondsSelected = Math.max(0, Math.round((nowMs - selectedIncident.eventTimestamp) / 1000));
  const navTabs: NavTab[] = [
    'Dashboard',
    'Queue',
    'Units',
    'Hospitals',
    'Timeline',
    'Simulator',
    'Metrics',
    'Responder view',
    'Hospital view'
  ];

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

      {/* Plain USWDS-style header */}
      <header className="site-header">
        <div className="brand-group">
          <h1 className="brand-name">LIFELINE Dispatch</h1>
          <span className="brand-sub">Control room POC · Bengaluru</span>
        </div>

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

        <div className="header-controls">
          <label className={`auto-toggle ${autoDispatchDemo ? 'is-on' : ''}`}>
            <input
              type="checkbox"
              checked={autoDispatchDemo}
              onChange={(e) => {
                setAutoDispatchDemo(e.target.checked);
                appendAudit(
                  'AUTO_DISPATCH_TOGGLED',
                  null,
                  { enabled: e.target.checked },
                  e.target.checked
                    ? 'Demo auto-dispatch enabled (normally human-confirmed only).'
                    : 'Demo auto-dispatch disabled; returned to human-in-the-loop.'
                );
              }}
            />
            <span>Auto-dispatch demo: {autoDispatchDemo ? 'ON' : 'OFF'}</span>
          </label>
          <div className="operator-meta">
            <div className="operator-name">Meera Nair</div>
            <div className="operator-role">Dispatcher (Demo login)</div>
          </div>
        </div>
      </header>

      {/* Compact operational status strip */}
      <div className="status-strip" aria-live="polite">
        <div className="kpi-inline-group">
          <span className={`kpi-inline ${kpis.unconfirmedD1 > 0 ? 'is-alert-chip' : ''}`}>
            <span className="kpi-inline-label">D1 awaiting confirmation:</span>
            <span className={`kpi-inline-value tabular ${kpis.unconfirmedD1 > 0 ? 'is-alert' : ''}`}>
              {kpis.unconfirmedD1}
            </span>
          </span>
          <span className="kpi-inline">
            <span className="kpi-inline-label">Available ALS / BLS:</span>
            <span className="kpi-inline-value tabular">
              {kpis.availAls} / {kpis.availBls}
            </span>
          </span>
          <span className="kpi-inline">
            <span className="kpi-inline-label">Accepting hospitals:</span>
            <span className="kpi-inline-value tabular">
              {kpis.acceptingHosp} / {hospitals.length}
            </span>
          </span>
          <span className="kpi-inline">
            <span className="kpi-inline-label">Road closures:</span>
            <span className="kpi-inline-value tabular">{kpis.activeClosures}</span>
          </span>
        </div>
        <div className="kpi-inline-group">
          <span className="badge badge-amber">Routing: Straight-line fallback (offline demo)</span>
          <span className="badge badge-green">Connection: Local seed live</span>
        </div>
      </div>

      {activeNav !== 'Dashboard' ? (
        <main className="pane-scroll">
          <section className="approval-gate-box">
            <h2>{activeNav} — awaiting dashboard approval</h2>
            <p>
              Per project plan, the <strong>Dashboard</strong> control room screen is presented first for layout and visual approval before building the remaining role views and management screens.
            </p>
            <p>
              Shared contract (`DATA_CONTRACT.md`), Firestore role security rules (`firestore.rules`), and pure TypeScript triage/recommendation logic are already in place and tested.
            </p>
            <button type="button" className="btn btn-primary" onClick={() => setActiveNav('Dashboard')}>
              Return to Dashboard
            </button>
          </section>
        </main>
      ) : (
        <>
          {/* 3-pane control room workspace */}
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
                            setSelectedIncidentId(inc.incidentId);
                            setShowOverrideForm(false);
                            setLastFeedback(null);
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
                            <span>
                              Score {inc.score} · {inc.userResponse}
                            </span>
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
                  <strong>Map controls (simulated):</strong>
                  <label>
                    Traffic:{' '}
                    <select
                      className="select-inline"
                      value={trafficFactor}
                      onChange={(e) => setTrafficFactor(Number(e.target.value))}
                      aria-label="Simulated traffic delay factor"
                    >
                      <option value={1.0}>Normal (1.0x)</option>
                      <option value={1.35}>Heavy (1.35x)</option>
                      <option value={1.7}>Severe (1.7x)</option>
                    </select>
                  </label>
                  <label>
                    Weather:{' '}
                    <select
                      className="select-inline"
                      value={weatherFactor}
                      onChange={(e) => setWeatherFactor(Number(e.target.value))}
                      aria-label="Simulated weather delay factor"
                    >
                      <option value={1.0}>Clear (1.0x)</option>
                      <option value={1.25}>Heavy rain (1.25x)</option>
                    </select>
                  </label>
                </div>
                <div className="map-toolbar-group">
                  {closures.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      className="btn btn-outline btn-sm"
                      onClick={() => {
                        setClosures((prev) =>
                          prev.map((item) => (item.id === c.id ? { ...item, active: !item.active } : item))
                        );
                        appendAudit(
                          'ROAD_CLOSURE_TOGGLED',
                          null,
                          { closureId: c.id, active: !c.active },
                          `Simulated closure "${c.label}" set to ${!c.active ? 'active' : 'cleared'}.`
                        );
                      }}
                    >
                      {c.active ? 'Clear Old Airport Rd closure' : 'Simulate road closure'}
                    </button>
                  ))}
                </div>
              </div>

              <LiveMap
                incidents={incidents}
                levelsById={levelsById}
                selectedIncidentId={selectedIncident.incidentId}
                onSelectIncident={setSelectedIncidentId}
                units={units}
                hospitals={hospitals}
                closures={closures}
                selectedRecommendation={selectedRecommendation}
                nowMs={nowMs}
              />

              <div className="map-footer-bar">
                <div className="legend-row" aria-label="Map legend">
                  <span className="legend-item">
                    <span className="legend-swatch" style={{ background: '#b50909' }} /> D1 critical
                  </span>
                  <span className="legend-item">
                    <span className="legend-swatch" style={{ background: '#b58900' }} /> D2 urgent
                  </span>
                  <span className="legend-item">
                    <span className="legend-swatch" style={{ background: '#1a4480' }} /> Available unit
                  </span>
                  <span className="legend-item">
                    <span className="legend-swatch" style={{ background: '#ffffff', borderColor: '#2e8540', borderWidth: 2 }} /> Hospital (ED beds)
                  </span>
                  <span className="legend-item">
                    <span className="legend-swatch" style={{ background: '#f4e3db', borderColor: '#b50909', borderStyle: 'dashed' }} /> Road closure
                  </span>
                </div>
                <span className="tabular" style={{ color: '#565c65' }}>
                  Dashed routes = straight-line fallback (1.32x urban factor)
                </span>
              </div>
            </section>

            {/* RIGHT PANE: Incident Detail & Recommendation */}
            <section className="pane pane-right" aria-label="Selected incident details and dispatch actions">
              <div className="pane-header">
                <div>
                  <h2 className="pane-title tabular">{selectedIncident.incidentId}</h2>
                </div>
                <span className={levelBadgeClass(selectedTriage.level, selectedIncident.state === 'PENDING')}>
                  {selectedTriage.level} · {selectedTriage.levelSource === 'TRIAGE_ANSWERS' ? 'Triage override' : 'Sensor rule'}
                </span>
              </div>

              <div className="pane-scroll">
                {lastFeedback && (
                  <div className="detail-section">
                    <div className="alert-box alert-box-navy" role="status">
                      {lastFeedback}
                    </div>
                  </div>
                )}

                {/* Safety & SLA notices */}
                <div className="detail-section">
                  <div className="alert-box alert-box-amber">
                    <strong>Sensor alert notice:</strong> Automated detection indicates a suspected accident, not proof of injury. Human dispatcher confirms all dispatches.
                  </div>

                  {selectedTriage.level === 'D1' &&
                    selectedState.status === 'AWAITING_CONFIRMATION' &&
                    waitSecondsSelected >= 30 && (
                      <div className="alert-box alert-box-red" role="alert">
                        <strong>30 s D1 escalation:</strong> No dispatcher confirmation in 30 s ({formatTimerMMSS(waitSecondsSelected)} elapsed). Backup dispatcher notification triggered (simulated).
                      </div>
                    )}

                  {(selectedState.potentialDuplicateIds?.length ?? 0) > 0 && (
                    <div className="alert-box alert-box-amber">
                      <strong>Possible duplicate report:</strong> Within 100 m and 2 min of{' '}
                      {selectedState.potentialDuplicateIds!.join(', ')}. Merge only after dispatcher confirmation.
                    </div>
                  )}

                  <div className="kv-grid">
                    <span className="kv-key">Reporter</span>
                    <span className="kv-val">{selectedIncident.displayName}</span>
                    <span className="kv-key">App state</span>
                    <span className="kv-val">{selectedIncident.state} · {selectedIncident.userResponse}</span>
                    <span className="kv-key">Sensor score</span>
                    <span className="kv-val tabular">{selectedIncident.score} / 100 ({selectedIncident.priority})</span>
                    <span className="kv-key">Wait elapsed</span>
                    <span className="kv-val tabular">{formatTimerMMSS(waitSecondsSelected)}</span>
                    <span className="kv-key">Dispatch status</span>
                    <span className="kv-val">{statusLabel(selectedState.status)}</span>
                    <span className="kv-key">Delivery status</span>
                    <span className="kv-val">{selectedIncident.deliveryStatus}</span>
                  </div>
                </div>

                {/* Location Trust */}
                <div className="detail-section">
                  <h3 className="detail-section-title">Location accuracy and age</h3>
                  {selectedLocationTrust.status === 'missing' ? (
                    <div className="alert-box alert-box-red">
                      <strong>No location available.</strong> {selectedLocationTrust.warning}
                    </div>
                  ) : (
                    <>
                      <div className="kv-grid">
                        <span className="kv-key">Coordinates</span>
                        <span className="kv-val tabular">
                          {selectedIncident.latitude!.toFixed(5)}, {selectedIncident.longitude!.toFixed(5)}
                        </span>
                        <span className="kv-key">Accuracy radius</span>
                        <span className="kv-val tabular">±{Math.round(selectedLocationTrust.accuracyMeters ?? 0)} m</span>
                        <span className="kv-key">Fix age</span>
                        <span className="kv-val tabular">{formatAge(selectedLocationTrust.ageSeconds ?? 0)} old</span>
                        <span className="kv-key">Trust status</span>
                        <span className="kv-val">
                          <span
                            className={`badge ${
                              selectedLocationTrust.status === 'fresh' ? 'badge-green' : 'badge-amber'
                            }`}
                          >
                            {selectedLocationTrust.label}
                          </span>
                        </span>
                      </div>
                      {selectedLocationTrust.warning && (
                        <div className="alert-box alert-box-amber" style={{ marginTop: 8, marginBottom: 0 }}>
                          {selectedLocationTrust.warning}
                        </div>
                      )}
                    </>
                  )}
                </div>

                {/* Hazards & Triage Summary */}
                <div className="detail-section">
                  <h3 className="detail-section-title">Scene hazards (adds fire / rescue)</h3>
                  <div className="hazard-row">
                    {(['fire', 'entrapment', 'hazard'] as Array<keyof HazardFlags>).map((key) => (
                      <label
                        key={key}
                        className={`checkbox-chip ${selectedState.hazards[key] ? 'is-checked' : ''}`}
                      >
                        <input
                          type="checkbox"
                          checked={selectedState.hazards[key]}
                          onChange={() => handleToggleHazard(key)}
                        />
                        <span>{key === 'fire' ? 'Fire' : key === 'entrapment' ? 'Entrapment' : 'Road hazard'}</span>
                      </label>
                    ))}
                  </div>
                  <p style={{ fontSize: 11, color: '#565c65', margin: '8px 0 0' }}>
                    {selectedTriage.demoRuleNotice} Required hospital capabilities:{' '}
                    <strong>{selectedTriage.requiredCapabilities.join(', ') || 'General emergency'}</strong>.
                    Unknown triage answers never lower priority.
                  </p>
                </div>

                {/* Unit Recommendations ("Why this unit") */}
                <div className="detail-section">
                  <h3 className="detail-section-title">Recommended units ("why this unit")</h3>

                  {selectedRecommendation.unmetNeeds.map((need, idx) => (
                    <div key={idx} className="alert-box alert-box-red">
                      {need}
                    </div>
                  ))}

                  {selectedState.assignedUnitIds.length > 0 && (
                    <div className="alert-box alert-box-navy">
                      <strong>Currently assigned:</strong> {selectedState.assignedUnitIds.join(', ')}
                      {selectedState.confirmedBy ? ` — confirmed by ${selectedState.confirmedBy}` : ''}
                      {selectedState.overridden && selectedState.overrideReason
                        ? ` (Override: ${selectedState.overrideReason})`
                        : ''}
                    </div>
                  )}

                  {selectedRecommendation.units.length === 0 ? (
                    <p style={{ margin: 0, fontSize: 12, color: '#565c65' }}>
                      {selectedTriage.level === 'D3'
                        ? 'D3 Monitor: no dispatch recommended. Continue watching.'
                        : selectedLocationTrust.status === 'missing'
                          ? 'Cannot compute unit ETAs without coordinates.'
                          : 'No available fresh units left for auto-recommendation.'}
                    </p>
                  ) : (
                    selectedRecommendation.units.map((uRec) => (
                      <div key={uRec.unit.unitId} className="rec-item">
                        <div className="rec-item-head">
                          <span className="rec-unit-name">{uRec.unit.callSign}</span>
                          <span className="badge badge-navy tabular">
                            ETA {uRec.route.etaMinutes.toFixed(1)} min
                          </span>
                        </div>
                        <div className="rec-role">{uRec.roleLabel} · {uRec.unit.homeZone}</div>
                        <ul className="rec-reasons">
                          {uRec.reasons.map((r, i) => (
                            <li key={i}>{r}</li>
                          ))}
                        </ul>
                      </div>
                    ))
                  )}
                </div>

                {/* Hospital Recommendation */}
                <div className="detail-section">
                  <h3 className="detail-section-title">Recommended hospital (simulated)</h3>
                  {!selectedRecommendation.hospital ? (
                    <p style={{ margin: 0, fontSize: 12, color: '#565c65' }}>
                      No destination recommended until location and dispatch level require transport.
                    </p>
                  ) : (
                    <div className="rec-item" style={{ marginBottom: 0 }}>
                      <div className="rec-item-head">
                        <span className="rec-unit-name">{selectedRecommendation.hospital.hospital.name}</span>
                        <span className="badge badge-green tabular">
                          ETA {selectedRecommendation.hospital.route.etaMinutes.toFixed(1)} min
                        </span>
                      </div>
                      <div className="rec-role">
                        Level {selectedRecommendation.hospital.hospital.traumaLevel} · ED beds free:{' '}
                        {Math.max(
                          0,
                          selectedRecommendation.hospital.hospital.emergencyBeds -
                            selectedRecommendation.hospital.hospital.reservedEmergencyBeds
                        )}{' '}
                        · Readiness updated {selectedRecommendation.hospital.readinessAgeMinutes} min ago
                      </div>
                      <div className="queue-flags" style={{ marginTop: 6 }}>
                        {selectedRecommendation.hospital.matchedCapabilities.map((c) => (
                          <span key={c} className="badge badge-green">{c}</span>
                        ))}
                        {selectedRecommendation.hospital.missingCapabilities.map((c) => (
                          <span key={c} className="badge badge-red">Missing: {c}</span>
                        ))}
                        {selectedRecommendation.hospital.readinessUnconfirmed && (
                          <span className="badge badge-amber">Unconfirmed (&gt;30 min)</span>
                        )}
                      </div>
                      {selectedRecommendation.hospital.warnings.map((w, idx) => (
                        <div key={idx} className="alert-box alert-box-amber" style={{ marginTop: 8, marginBottom: 0 }}>
                          {w}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Human Confirmation Actions */}
                <div className="detail-section">
                  <h3 className="detail-section-title">Dispatcher actions</h3>
                  <div className="action-stack">
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={handleConfirmDispatch}
                      disabled={
                        selectedRecommendation.units.length === 0 ||
                        selectedState.status === 'DISPATCHED' ||
                        selectedState.status === 'EN_ROUTE' ||
                        selectedState.status === 'CANCELLED'
                      }
                    >
                      Confirm and dispatch recommended
                    </button>

                    <div className="action-row">
                      <button
                        type="button"
                        className="btn btn-outline"
                        style={{ flex: 1 }}
                        onClick={() => setShowOverrideForm((prev) => !prev)}
                      >
                        Override with reason
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger-outline"
                        style={{ flex: 1 }}
                        onClick={handleConfirmSafe}
                        disabled={selectedState.status === 'CANCELLED'}
                      >
                        Confirm safe / stand down
                      </button>
                    </div>

                    {showOverrideForm && (
                      <div className="rec-item" style={{ background: '#f7f9fa' }}>
                        <label className="field-label" htmlFor="override-unit">
                          Assign alternative unit
                        </label>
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
                              <option key={u.unitId} value={u.unitId}>
                                {u.callSign} — {u.label}
                              </option>
                            ))}
                        </select>

                        <label className="field-label" htmlFor="override-reason">
                          Reason category
                        </label>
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

                        <label className="field-label" htmlFor="override-note">
                          Written justification (logged in audit trail)
                        </label>
                        <textarea
                          id="override-note"
                          className="text-input"
                          rows={2}
                          value={overrideNote}
                          onChange={(e) => setOverrideNote(e.target.value)}
                          placeholder="State why the recommended option was overridden"
                          style={{ marginBottom: 8 }}
                        />

                        <button type="button" className="btn btn-primary btn-sm" onClick={handleSubmitOverride}>
                          Log override and assign
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </section>
          </main>

          {/* Bottom live audit trail strip */}
          <footer className="audit-bar" aria-label="Recent audit log decisions">
            <span className="audit-bar-label">Audit log ({auditLog.length}):</span>
            {auditLog.slice(0, 3).map((entry) => (
              <span key={entry.logId} className="audit-entry-inline">
                <strong className="tabular">{formatClock(entry.timestamp)}</strong> · {entry.action}
                {entry.incidentId ? ` (${entry.incidentId})` : ''} — {entry.actorName}: {entry.reason}
              </span>
            ))}
          </footer>
        </>
      )}
    </div>
  );
}
