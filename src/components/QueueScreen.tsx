import { useState } from 'react';
import { evaluateLocationTrust, formatAge, formatTimerMMSS, isWithinServiceArea } from '../lib/geo';
import { effectivePriorityWeight, type HungarianAssignment } from '../lib/hungarian';
import type { TriageResult } from '../lib/triage';
import type { AppIncident, IncidentDispatchState } from '../types/domain';

interface QueueScreenProps {
  incidents: AppIncident[];
  dispatchStates: Record<string, IncidentDispatchState>;
  triageById: Record<string, TriageResult>;
  nowMs: number;
  hungarianPlan: HungarianAssignment[];
  onRunHungarian: () => void;
  onApplyHungarian: () => void;
  onMergeDuplicate: (duplicateId: string, parentId: string) => void;
  onOpenOnDashboard: (incidentId: string) => void;
  onTestMultiPatient: (incidentId: string, count: number) => void;
}

export function QueueScreen({
  incidents,
  dispatchStates,
  triageById,
  nowMs,
  hungarianPlan,
  onRunHungarian,
  onApplyHungarian,
  onMergeDuplicate,
  onOpenOnDashboard,
  onTestMultiPatient
}: QueueScreenProps) {
  const [filter, setFilter] = useState<'ALL' | 'D1' | 'D2' | 'D3' | 'FLAGS'>('ALL');

  const rows = incidents
    .filter((inc) => {
      const level = triageById[inc.incidentId].level;
      const ds = dispatchStates[inc.incidentId];
      if (filter === 'ALL') return true;
      if (filter === 'FLAGS') {
        return (
          ds.flags.length > 0 ||
          (ds.potentialDuplicateIds?.length ?? 0) > 0 ||
          inc.latitude === null ||
          (inc.latitude !== null && inc.longitude !== null && !isWithinServiceArea(inc.latitude, inc.longitude))
        );
      }
      return level === filter;
    })
    .sort((a, b) => {
      const wA = effectivePriorityWeight(triageById[a.incidentId].level, (nowMs - a.eventTimestamp) / 60000);
      const wB = effectivePriorityWeight(triageById[b.incidentId].level, (nowMs - b.eventTimestamp) / 60000);
      return wB - wA;
    });

  return (
    <div className="page-container">
      <section className="panel-card">
        <div className="panel-card-head">
          <h2>Multi-incident priority queue &amp; Hungarian optimizer</h2>
          <div className="action-row">
            {(['ALL', 'D1', 'D2', 'D3', 'FLAGS'] as const).map((f) => (
              <button
                key={f}
                type="button"
                className={`btn btn-sm ${filter === f ? 'btn-primary' : 'btn-outline'}`}
                onClick={() => setFilter(f)}
              >
                {f === 'ALL' ? 'All' : f === 'FLAGS' ? 'Flagged' : f}
              </button>
            ))}
            <button type="button" className="btn btn-primary btn-sm" onClick={onRunHungarian}>
              Compute Hungarian plan
            </button>
            {hungarianPlan.length > 0 && (
              <button type="button" className="btn btn-outline btn-sm" onClick={onApplyHungarian}>
                Apply plan (atomic tx)
              </button>
            )}
          </div>
        </div>

        <div className="data-table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Incident</th>
                <th>Level / Source</th>
                <th>Eff. Weight</th>
                <th>Wait</th>
                <th>App State / Score</th>
                <th>Location Trust</th>
                <th>Assigned</th>
                <th>Flags &amp; Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((inc) => {
                const ds = dispatchStates[inc.incidentId];
                const triage = triageById[inc.incidentId];
                const waitSec = Math.max(0, Math.round((nowMs - inc.eventTimestamp) / 1000));
                const weight = effectivePriorityWeight(triage.level, waitSec / 60);
                const trust = evaluateLocationTrust(
                  inc.latitude,
                  inc.longitude,
                  inc.locationAccuracyMeters,
                  inc.locationTimestamp,
                  nowMs
                );
                const outside =
                  inc.latitude !== null && inc.longitude !== null && !isWithinServiceArea(inc.latitude, inc.longitude);
                const dupParent = ds.potentialDuplicateIds?.[0];

                return (
                  <tr key={inc.incidentId}>
                    <td>
                      <strong className="tabular">{inc.incidentId}</strong>
                      <div style={{ fontSize: 11.5, color: '#4a535e' }}>{inc.displayName}</div>
                    </td>
                    <td>
                      <span
                        className={`badge ${
                          triage.level === 'D1'
                            ? 'badge-red'
                            : triage.level === 'D2'
                              ? 'badge-amber'
                              : 'badge-neutral'
                        }`}
                      >
                        {triage.level}
                      </span>
                      <div style={{ fontSize: 11, color: '#4a535e', marginTop: 2 }}>{triage.levelSource}</div>
                    </td>
                    <td className="tabular">
                      <strong>{weight.toFixed(1)}</strong>
                      <div style={{ fontSize: 11, color: '#4a535e' }}>Base {triage.level === 'D1' ? 10 : triage.level === 'D2' ? 4 : 1}</div>
                    </td>
                    <td className="tabular">
                      {formatTimerMMSS(waitSec)}
                      {triage.level === 'D1' && ds.status === 'AWAITING_CONFIRMATION' && waitSec >= 30 && (
                        <div><span className="badge badge-red">30 s SLA</span></div>
                      )}
                    </td>
                    <td>
                      {inc.state} · {inc.userResponse}
                      <div style={{ fontSize: 11.5, color: '#4a535e' }}>Score {inc.score}/100</div>
                    </td>
                    <td>
                      <span
                        className={`badge ${
                          trust.status === 'fresh'
                            ? 'badge-green'
                            : trust.status === 'missing'
                              ? 'badge-red'
                              : 'badge-amber'
                        }`}
                      >
                        {trust.label}
                      </span>
                      {trust.ageSeconds !== null && (
                        <div style={{ fontSize: 11, color: '#4a535e', marginTop: 2 }}>
                          Age {formatAge(trust.ageSeconds)}
                        </div>
                      )}
                    </td>
                    <td>{ds.assignedUnitIds.length ? ds.assignedUnitIds.join(', ') : '—'}</td>
                    <td>
                      <div className="queue-flags" style={{ marginBottom: 4 }}>
                        {outside && <span className="badge badge-red">Outside area</span>}
                        {ds.duplicateOf && <span className="badge badge-neutral">Merged into {ds.duplicateOf}</span>}
                        {dupParent && !ds.duplicateOf && (
                          <span className="badge badge-amber">Duplicate of {dupParent}?</span>
                        )}
                        {ds.flags.map((fl) => (
                          <span key={fl} className="badge badge-amber">{fl}</span>
                        ))}
                      </div>
                      <div className="action-row">
                        <button
                          type="button"
                          className="btn btn-outline btn-sm"
                          onClick={() => onOpenOnDashboard(inc.incidentId)}
                        >
                          Open on map
                        </button>
                        {dupParent && !ds.duplicateOf && (
                          <button
                            type="button"
                            className="btn btn-danger-outline btn-sm"
                            onClick={() => onMergeDuplicate(inc.incidentId, dupParent)}
                          >
                            Confirm merge
                          </button>
                        )}
                        {inc.latitude !== null && ds.status !== 'CANCELLED' && (
                          <button
                            type="button"
                            className="btn btn-outline btn-sm"
                            onClick={() => onTestMultiPatient(inc.incidentId, 3)}
                          >
                            Split 3 patients
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {hungarianPlan.length > 0 && (
        <section className="panel-card">
          <div className="panel-card-head">
            <h2>Hungarian assignment preview (minimum weighted ETA + coverage + over-qual penalty)</h2>
          </div>
          <div className="data-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Incident</th>
                  <th>Level</th>
                  <th>Eff. Weight</th>
                  <th>Recommended Unit</th>
                  <th>ETA</th>
                  <th>Cost / Reason</th>
                </tr>
              </thead>
              <tbody>
                {hungarianPlan.map((p) => (
                  <tr key={p.incidentId}>
                    <td className="tabular"><strong>{p.incidentId}</strong></td>
                    <td><span className={`badge ${p.level === 'D1' ? 'badge-red' : 'badge-amber'}`}>{p.level}</span></td>
                    <td className="tabular">{p.effectiveWeight}</td>
                    <td>{p.unitId ?? <span className="badge badge-red">Queued (no unit)</span>}</td>
                    <td className="tabular">{p.etaMinutes !== null ? `${p.etaMinutes} min` : '—'}</td>
                    <td>{p.unservedReason ?? `Weighted cost: ${p.cost}`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
