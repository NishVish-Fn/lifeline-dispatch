import { useState } from 'react';
import { runComparisonBenchmark, type BenchmarkSummary } from '../lib/benchmark';
import type { AppIncident, AuditLogEntry, DispatchUnit, Hospital, IncidentDispatchState } from '../types/domain';

interface MetricsScreenProps {
  incidents: AppIncident[];
  dispatchStates: Record<string, IncidentDispatchState>;
  units: DispatchUnit[];
  hospitals: Hospital[];
  auditLog: AuditLogEntry[];
}

export function MetricsScreen({
  incidents,
  dispatchStates,
  units,
  hospitals,
  auditLog
}: MetricsScreenProps) {
  const [trials, setTrials] = useState(25);
  const [seed, setSeed] = useState(2026);
  const [summary, setSummary] = useState<BenchmarkSummary>(() => runComparisonBenchmark(25, 2026));

  const confirmedDispatches = Object.values(dispatchStates).filter((d) => d.confirmedAt);
  const meanTimeToDispatchSec = confirmedDispatches.length
    ? Math.round(
        confirmedDispatches.reduce((sum, d) => {
          const inc = incidents.find((i) => i.incidentId === d.incidentId);
          return sum + (inc ? Math.max(0, (d.confirmedAt! - inc.eventTimestamp) / 1000) : 0);
        }, 0) / confirmedDispatches.length
      )
    : null;

  const availableUnits = units.filter((u) => u.status === 'available').length;
  const freeBeds = hospitals
    .filter((h) => h.accepting)
    .reduce((sum, h) => sum + Math.max(0, h.emergencyBeds - h.reservedEmergencyBeds), 0);

  return (
    <div className="page-container">
      <div className="kpi-grid">
        <div className="kpi-box">
          <div className="kpi-box-label">Active incidents</div>
          <div className="kpi-box-val tabular">{incidents.length}</div>
          <div className="kpi-box-sub">{Object.values(dispatchStates).filter((d) => d.status === 'DISPATCHED' || d.status === 'EN_ROUTE').length} dispatched / en route</div>
        </div>
        <div className="kpi-box">
          <div className="kpi-box-label">Mean time to dispatch</div>
          <div className="kpi-box-val tabular">{meanTimeToDispatchSec !== null ? `${meanTimeToDispatchSec} s` : '—'}</div>
          <div className="kpi-box-sub">From sensor event to confirmation</div>
        </div>
        <div className="kpi-box">
          <div className="kpi-box-label">Available units</div>
          <div className="kpi-box-val tabular">{availableUnits} / {units.length}</div>
          <div className="kpi-box-sub">Simulated Bengaluru fleet</div>
        </div>
        <div className="kpi-box">
          <div className="kpi-box-label">Accepting ED beds</div>
          <div className="kpi-box-val tabular">{freeBeds}</div>
          <div className="kpi-box-sub">Across accepting facilities</div>
        </div>
        <div className="kpi-box">
          <div className="kpi-box-label">Audit log entries</div>
          <div className="kpi-box-val tabular">{auditLog.length}</div>
          <div className="kpi-box-sub">Append-only decision record</div>
        </div>
      </div>

      {/* Honest Benchmark Comparison */}
      <section className="panel-card">
        <div className="panel-card-head">
          <h2>Honest benchmark: Hungarian optimization vs. Nearest-Unit FCFS</h2>
          <div className="action-row">
            <label style={{ fontSize: 12 }}>
              Trials:{' '}
              <input
                type="number"
                className="select-inline"
                style={{ width: 64 }}
                min={5}
                max={100}
                value={trials}
                onChange={(e) => setTrials(Math.max(5, Math.min(100, Number(e.target.value))))}
              />
            </label>
            <label style={{ fontSize: 12 }}>
              Seed:{' '}
              <input
                type="number"
                className="select-inline"
                style={{ width: 76 }}
                value={seed}
                onChange={(e) => setSeed(Number(e.target.value))}
              />
            </label>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => setSummary(runComparisonBenchmark(trials, seed))}
            >
              Re-run benchmark
            </button>
          </div>
        </div>
        <div className="panel-card-body">
          <div className="alert-box alert-box-navy">
            <strong>Simulated Bengaluru 5-crash / 3-ambulance bursts ({summary.trials} identical random scenarios):</strong>{' '}
            Hungarian wins <strong>{summary.hungarianWins}</strong> · FCFS wins <strong>{summary.fcfsWins}</strong> · Ties{' '}
            <strong>{summary.ties}</strong>. Straight-line urban-factor ETAs used for reproducible offline comparison.
          </div>

          <div className="data-table-wrap" style={{ marginBottom: 12 }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Metric</th>
                  <th>LIFELINE Hungarian</th>
                  <th>Nearest-Unit FCFS</th>
                  <th>Note</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td><strong>Mean D1 response ETA</strong></td>
                  <td className="tabular">{summary.hungarianMeanD1Eta} min</td>
                  <td className="tabular">{summary.fcfsMeanD1Eta} min</td>
                  <td>Lower is better; FCFS can win on individual trials when D1 arrives first near a unit.</td>
                </tr>
                <tr>
                  <td><strong>Avg longest wait (incl. unserved proxy)</strong></td>
                  <td className="tabular">{summary.hungarianLongestWait} min</td>
                  <td className="tabular">{summary.fcfsLongestWait} min</td>
                  <td>25 min proxy penalty applied to unserved incidents.</td>
                </tr>
                <tr>
                  <td><strong>Total unserved incidents</strong></td>
                  <td className="tabular">{summary.hungarianUnservedTotal}</td>
                  <td className="tabular">{summary.fcfsUnservedTotal}</td>
                  <td>Equal when supply (3) &lt; demand (5); Hungarian prioritises D1 over D2.</td>
                </tr>
              </tbody>
            </table>
          </div>

          <div className="data-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Seed</th>
                  <th>Hungarian D1 ETA</th>
                  <th>FCFS D1 ETA</th>
                  <th>H Longest Wait</th>
                  <th>FCFS Longest Wait</th>
                  <th>Winner</th>
                </tr>
              </thead>
              <tbody>
                {summary.samples.slice(0, 12).map((s) => (
                  <tr key={s.seed}>
                    <td className="tabular">{s.seed}</td>
                    <td className="tabular">{s.hungarianMeanD1Eta} min</td>
                    <td className="tabular">{s.fcfsMeanD1Eta} min</td>
                    <td className="tabular">{s.hungarianLongestWait} min</td>
                    <td className="tabular">{s.fcfsLongestWait} min</td>
                    <td>
                      <span
                        className={`badge ${
                          s.winner === 'Hungarian'
                            ? 'badge-green'
                            : s.winner === 'FCFS'
                              ? 'badge-amber'
                              : 'badge-neutral'
                        }`}
                      >
                        {s.winner}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>
    </div>
  );
}
