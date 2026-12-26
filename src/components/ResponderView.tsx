import { useEffect, useState } from 'react';
import type { AppIncident, DispatchUnit, IncidentDispatchState, TriageAnswers, TriBoolean, UnitStatus } from '../types/domain';

interface ResponderViewProps {
  unit: DispatchUnit | undefined;
  incident: AppIncident | undefined;
  dispatchState: IncidentDispatchState | undefined;
  onAccept: (unitId: string, incidentId: string) => void;
  onDecline: (unitId: string, incidentId: string) => void;
  onStatusChange: (unitId: string, status: UnitStatus) => void;
  onUpdateTriage: (incidentId: string, patch: Partial<TriageAnswers>) => void;
}

const OFFLINE_QUEUE_KEY = 'lifeline_responder_offline_queue_v1';

interface QueuedUpdate {
  id: string;
  timestamp: number;
  kind: 'status' | 'triage';
  summary: string;
  payload: Record<string, unknown>;
}

const TRIAGE_QUESTIONS: Array<{ key: keyof Omit<TriageAnswers, 'patientCount' | 'updatedAt' | 'updatedByRole'>; label: string }> = [
  { key: 'conscious', label: 'Conscious?' },
  { key: 'breathingNormally', label: 'Breathing normally?' },
  { key: 'heavyBleeding', label: 'Heavy bleeding?' },
  { key: 'headNeckBackInjury', label: 'Head, neck or back injury suspected?' },
  { key: 'chestInjury', label: 'Chest injury?' },
  { key: 'limbFracture', label: 'Limb fracture?' },
  { key: 'trapped', label: 'Trapped?' }
];

export function ResponderView({
  unit,
  incident,
  dispatchState,
  onAccept,
  onDecline,
  onStatusChange,
  onUpdateTriage
}: ResponderViewProps) {
  const [offlineMode, setOfflineMode] = useState(false);
  const [queuedUpdates, setQueuedUpdates] = useState<QueuedUpdate[]>(() => {
    try {
      const raw = window.localStorage.getItem(OFFLINE_QUEUE_KEY);
      return raw ? (JSON.parse(raw) as QueuedUpdate[]) : [];
    } catch {
      return [];
    }
  });
  const [replySecondsLeft, setReplySecondsLeft] = useState(30);

  useEffect(() => {
    try {
      window.localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(queuedUpdates));
    } catch {
      // ignore
    }
  }, [queuedUpdates]);

  useEffect(() => {
    if (!unit || unit.status !== 'assigned') return;
    const t = window.setInterval(() => {
      setReplySecondsLeft((s) => (s > 0 ? s - 1 : 0));
    }, 1000);
    return () => window.clearInterval(t);
  }, [unit]);

  const queueOrApplyStatus = (status: UnitStatus) => {
    if (!unit) return;
    if (offlineMode) {
      setQueuedUpdates((prev) => [
        ...prev,
        { id: `Q-${Date.now()}`, timestamp: Date.now(), kind: 'status', summary: `Set status → ${status}`, payload: { unitId: unit.unitId, status } }
      ]);
      return;
    }
    onStatusChange(unit.unitId, status);
  };

  const queueOrApplyTriage = (patch: Partial<TriageAnswers>, summary: string) => {
    if (!incident) return;
    if (offlineMode) {
      setQueuedUpdates((prev) => [
        ...prev,
        { id: `Q-${Date.now()}`, timestamp: Date.now(), kind: 'triage', summary, payload: { incidentId: incident.incidentId, patch } }
      ]);
      return;
    }
    onUpdateTriage(incident.incidentId, patch);
  };

  const syncQueue = () => {
    if (!unit || !incident) return;
    for (const q of queuedUpdates) {
      if (q.kind === 'status') {
        onStatusChange(unit.unitId, q.payload.status as UnitStatus);
      } else {
        onUpdateTriage(incident.incidentId, q.payload.patch as Partial<TriageAnswers>);
      }
    }
    setQueuedUpdates([]);
    setOfflineMode(false);
  };

  return (
    <div className="page-container">
      <div className="responder-wrap">
        {/* Offline status bar */}
        <section className="panel-card">
          <div className="panel-card-head">
            <h2>Responder mobile view — {unit ? unit.callSign : 'No unit linked'}</h2>
            <label className="checkbox-chip">
              <input type="checkbox" checked={offlineMode} onChange={(e) => setOfflineMode(e.target.checked)} />
              Offline queue mode {offlineMode ? '(ON)' : '(OFF)'}
            </label>
          </div>
          <div className="panel-card-body">
            {offlineMode && (
              <div className="alert-box alert-box-amber">
                <strong>Offline mode active:</strong> Checklist remains cached locally. Updates are queued ({queuedUpdates.length}) until connection returns.
              </div>
            )}
            {queuedUpdates.length > 0 && !offlineMode && (
              <div className="alert-box alert-box-navy" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <span>{queuedUpdates.length} queued update(s) ready to sync.</span>
                <button type="button" className="btn btn-primary btn-sm" onClick={syncQueue}>Sync now</button>
              </div>
            )}
            {!incident || !dispatchState || !unit ? (
              <p style={{ margin: 0, fontSize: 13, color: '#4a535e' }}>
                No active incident assigned to your unit right now. Restricted access shows only assigned cases.
              </p>
            ) : (
              <>
                <div className="kv-grid" style={{ marginBottom: 12 }}>
                  <span className="kv-key">Assigned case</span>
                  <span className="kv-val tabular">{incident.incidentId}</span>
                  <span className="kv-key">Unit status</span>
                  <span className="kv-val">{unit.status}</span>
                  <span className="kv-key">Coordinates</span>
                  <span className="kv-val tabular">
                    {incident.latitude !== null && incident.longitude !== null
                      ? `${incident.latitude.toFixed(5)}, ${incident.longitude.toFixed(5)} (±${incident.locationAccuracyMeters ?? '?'} m)`
                      : 'No GPS coordinates — call dispatcher'}
                  </span>
                </div>

                {unit.status === 'assigned' && (
                  <div className="alert-box alert-box-amber">
                    Respond within <strong>{replySecondsLeft} s</strong> or the assignment will escalate and reassign automatically.
                  </div>
                )}

                <div className="action-row" style={{ marginBottom: 12 }}>
                  {unit.status === 'assigned' && (
                    <>
                      <button
                        type="button"
                        className="touch-btn is-no"
                        style={{ flex: 1 }}
                        onClick={() => onAccept(unit.unitId, incident.incidentId)}
                      >
                        Accept assignment
                      </button>
                      <button
                        type="button"
                        className="touch-btn is-yes"
                        style={{ flex: 1 }}
                        onClick={() => onDecline(unit.unitId, incident.incidentId)}
                      >
                        Decline (reassign)
                      </button>
                    </>
                  )}
                  {incident.latitude !== null && incident.longitude !== null && (
                    <a
                      className="btn btn-outline"
                      style={{ minHeight: 46 }}
                      href={`https://www.openstreetmap.org/?mlat=${incident.latitude}&mlon=${incident.longitude}#map=16/${incident.latitude}/${incident.longitude}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Navigate (OpenStreetMap)
                    </a>
                  )}
                </div>

                <h3 className="detail-section-title">Update unit status</h3>
                <div className="form-grid" style={{ marginBottom: 12 }}>
                  {(['en_route', 'on_scene', 'transporting', 'available'] as UnitStatus[]).map((st) => (
                    <button
                      key={st}
                      type="button"
                      className={`touch-btn ${unit.status === st ? 'is-unknown' : ''}`}
                      onClick={() => queueOrApplyStatus(st)}
                    >
                      {st === 'available' ? 'Handed over / available' : st.replace('_', ' ')}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        </section>

        {/* Quick Triage with large touch buttons + Unknown */}
        {incident && dispatchState && (
          <section className="panel-card">
            <div className="panel-card-head">
              <h2>Quick patient triage (large buttons — &quot;Unknown&quot; never lowers priority)</h2>
            </div>
            <div className="panel-card-body">
              <div className="alert-box alert-box-amber">
                Demo priority rules pending medical review. Updating triage recalculates level and hospital requirement for dispatcher confirmation.
              </div>
              {TRIAGE_QUESTIONS.map((q) => {
                const current = dispatchState.triageAnswers[q.key] as TriBoolean;
                return (
                  <div key={q.key} style={{ marginBottom: 12 }}>
                    <div className="field-label">{q.label}</div>
                    <div className="triage-btn-group">
                      {(['yes', 'no', 'unknown'] as TriBoolean[]).map((opt) => (
                        <button
                          key={opt}
                          type="button"
                          className={`touch-btn ${
                            current === opt
                              ? opt === 'yes'
                                ? 'is-yes'
                                : opt === 'no'
                                  ? 'is-no'
                                  : 'is-unknown'
                              : ''
                          }`}
                          onClick={() => queueOrApplyTriage({ [q.key]: opt }, `${q.label} → ${opt}`)}
                        >
                          {opt.toUpperCase()}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}

              <div>
                <div className="field-label">Number of patients</div>
                <div className="action-row">
                  {(['unknown', 1, 2, 3, 4] as const).map((cnt) => (
                    <button
                      key={String(cnt)}
                      type="button"
                      className={`touch-btn ${dispatchState.triageAnswers.patientCount === cnt ? 'is-unknown' : ''}`}
                      onClick={() => queueOrApplyTriage({ patientCount: cnt }, `Patients → ${cnt}`)}
                    >
                      {cnt === 'unknown' ? 'Unknown' : cnt === 4 ? '4+' : String(cnt)}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </section>
        )}

        {/* Approved-source placeholder for scene safety & first-aid checklists */}
        <section className="panel-card">
          <div className="panel-card-head">
            <h2>Scene safety &amp; first-aid checklist (cached offline)</h2>
            <span className="badge badge-amber">Needs medical review</span>
          </div>
          <div className="panel-card-body">
            <div className="alert-box alert-box-amber" style={{ marginBottom: 0 }}>
              <strong>Pending owner-approved published source.</strong> Per safety rules, no custom or AI-written medical advice is shown here. Once you approve a recognised published source (e.g., WHO Basic Emergency Care, Indian Red Cross, or IFRC First Aid Guidelines), its cited checklist items will be populated in this offline-cached panel and marked <em>needs medical review</em>.
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
