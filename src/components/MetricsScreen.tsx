import { useState } from 'react';
import { runComparisonBenchmark, type BenchmarkSummary } from '../lib/benchmark';
import type { TrainedDispatchMLModel } from '../lib/mlDispatchModel';
import type { AppIncident, AuditLogEntry, DispatchUnit, Hospital, IncidentDispatchState } from '../types/domain';

interface MetricsScreenProps {
  incidents: AppIncident[];
  dispatchStates: Record<string, IncidentDispatchState>;
  units: DispatchUnit[];
  hospitals: Hospital[];
  auditLog: AuditLogEntry[];
  mlModel: TrainedDispatchMLModel;
  onRetrainMlModel: (k: number) => void;
  autoDispatchDemo: boolean;
  onToggleAutoDispatch: (enabled: boolean) => void;
}

export function MetricsScreen({
  incidents,
  dispatchStates,
  units,
  hospitals,
  auditLog,
  mlModel,
  onRetrainMlModel,
  autoDispatchDemo,
  onToggleAutoDispatch
}: MetricsScreenProps) {
  const [trials, setTrials] = useState(25);
  const [seed, setSeed] = useState(2026);
  const [kFolds, setKFolds] = useState(mlModel.cv.k);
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

      {/* K-Fold Cross-Validation ML Model Evaluation */}
      <section className="panel-card">
        <div className="panel-card-head">
          <h2>ML dispatch &amp; triage model — Stratified {mlModel.cv.k}-Fold Cross-Validation</h2>
          <div className="action-row">
            <label style={{ fontSize: 12 }}>
              Folds (k):{' '}
              <select
                className="select-inline"
                value={kFolds}
                onChange={(e) => setKFolds(Number(e.target.value))}
              >
                <option value={3}>3 folds</option>
                <option value={5}>5 folds</option>
                <option value={10}>10 folds</option>
              </select>
            </label>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => onRetrainMlModel(kFolds)}
            >
              Train &amp; cross-validate
            </button>
            <button
              type="button"
              className={`btn btn-sm ${autoDispatchDemo ? 'btn-primary' : 'btn-outline'}`}
              onClick={() => onToggleAutoDispatch(!autoDispatchDemo)}
            >
              {autoDispatchDemo ? 'ML Auto-dispatch: ON' : 'Apply via Auto-dispatch (Demo)'}
            </button>
          </div>
        </div>
        <div className="panel-card-body">
          <div className="alert-box alert-box-navy">
            <strong>Model architecture:</strong> L2-regularized Softmax Logistic Regression (triage D1/D2/D3) + Ridge Regression unit suitability scorer (`0–100`), fitted strictly inside each training fold with zero validation leakage across <strong>{mlModel.cv.totalSamples}</strong> simulated Bengaluru dispatch samples. Safety floor: clinical &amp; HELP triggers are never downgraded.
          </div>

          <div className="kpi-grid" style={{ marginBottom: 12 }}>
            <div className="kpi-box">
              <div className="kpi-box-label">CV Mean Accuracy</div>
              <div className="kpi-box-val tabular">{(mlModel.cv.meanAccuracy * 100).toFixed(1)}%</div>
              <div className="kpi-box-sub">±{(mlModel.cv.stdAccuracy * 100).toFixed(1)}% std across {mlModel.cv.k} folds</div>
            </div>
            <div className="kpi-box">
              <div className="kpi-box-label">CV Macro-F1</div>
              <div className="kpi-box-val tabular">{mlModel.cv.meanMacroF1.toFixed(3)}</div>
              <div className="kpi-box-sub">Balanced across D1 / D2 / D3</div>
            </div>
            <div className="kpi-box">
              <div className="kpi-box-label">D1 Safety Recall</div>
              <div className="kpi-box-val tabular">{(mlModel.cv.meanD1Recall * 100).toFixed(1)}%</div>
              <div className="kpi-box-sub">Held-out critical crash sensitivity</div>
            </div>
            <div className="kpi-box">
              <div className="kpi-box-label">Mean Log-Loss</div>
              <div className="kpi-box-val tabular">{mlModel.cv.meanLogLoss.toFixed(3)}</div>
              <div className="kpi-box-sub">Probability calibration</div>
            </div>
            <div className="kpi-box">
              <div className="kpi-box-label">Unit Scorer RMSE</div>
              <div className="kpi-box-val tabular">±{mlModel.cv.meanSuitabilityRmse}</div>
              <div className="kpi-box-sub">0–100 suitability points</div>
            </div>
          </div>

          <div className="form-grid" style={{ gridTemplateColumns: '2fr 1fr', gap: 12 }}>
            <div className="data-table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Fold</th>
                    <th>Train / Val</th>
                    <th>Accuracy</th>
                    <th>Macro-F1</th>
                    <th>D1 Recall</th>
                    <th>Log-Loss</th>
                    <th>Unit RMSE</th>
                  </tr>
                </thead>
                <tbody>
                  {mlModel.cv.folds.map((f) => (
                    <tr key={f.fold}>
                      <td className="tabular"><strong>Fold {f.fold}</strong></td>
                      <td className="tabular">{f.trainSize} / {f.valSize}</td>
                      <td className="tabular">{(f.accuracy * 100).toFixed(1)}%</td>
                      <td className="tabular">{f.macroF1.toFixed(3)}</td>
                      <td className="tabular">{(f.d1Recall * 100).toFixed(1)}%</td>
                      <td className="tabular">{f.logLoss.toFixed(3)}</td>
                      <td className="tabular">±{f.suitabilityRmse}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="data-table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Actual \ Pred</th>
                    <th>D1</th>
                    <th>D2</th>
                    <th>D3</th>
                  </tr>
                </thead>
                <tbody>
                  {(['D1', 'D2', 'D3'] as const).map((cls, r) => (
                    <tr key={cls}>
                      <td><strong>{cls}</strong></td>
                      {mlModel.cv.confusionMatrix[r].map((val, c) => (
                        <td
                          key={c}
                          className="tabular"
                          style={{
                            fontWeight: r === c ? 700 : 400,
                            background: r === c ? '#e1f0e3' : val > 0 ? '#fcf0ec' : undefined
                          }}
                        >
                          {val}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </section>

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
