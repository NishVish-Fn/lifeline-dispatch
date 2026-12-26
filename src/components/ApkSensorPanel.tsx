import { useState, type ChangeEvent } from 'react';
import {
  APK_SYNTHETIC_TRACES,
  buildApkIncidentFromAnalysis,
  parseApkSensorCsv,
  scoreSensorTrace,
  type ApkTraceMeta,
  type CrashDetectionAnalysis,
  type SensorCsvSample
} from '../lib/crashDetector';
import type { RawApkIncidentPayload } from '../lib/appContract';

interface ApkSensorPanelProps {
  onEmitApkIncident: (payload: RawApkIncidentPayload, analysis: CrashDetectionAnalysis) => void;
}

export function ApkSensorPanel({ onEmitApkIncident }: ApkSensorPanelProps) {
  const [selectedId, setSelectedId] = useState<string>('crash_like');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [samples, setSamples] = useState<SensorCsvSample[]>([]);
  const [analysis, setAnalysis] = useState<CrashDetectionAnalysis | null>(null);
  const [autoSendOnTrigger, setAutoSendOnTrigger] = useState(true);

  const selectedMeta: ApkTraceMeta =
    APK_SYNTHETIC_TRACES.find((t) => t.id === selectedId) ?? APK_SYNTHETIC_TRACES[0];

  const runCsvText = (csvText: string, autoEmit: boolean) => {
    const parsed = parseApkSensorCsv(csvText);
    const result = scoreSensorTrace(parsed);
    setSamples(parsed);
    setAnalysis(result);
    if (autoEmit && result.triggered) {
      const payload = buildApkIncidentFromAnalysis(result);
      onEmitApkIncident(payload, result);
    }
  };

  const handleRunBuiltInTrace = async (trace = selectedMeta) => {
    setLoading(true);
    setError(null);
    try {
      const resp = await fetch(`/assets/synthetic/${trace.filename}`);
      if (!resp.ok) throw new Error(`HTTP ${resp.status} loading ${trace.filename}`);
      const text = await resp.text();
      runCsvText(text, autoSendOnTrigger);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load APK sensor trace');
    } finally {
      setLoading(false);
    }
  };

  const handleUploadCustomCsv = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    const text = await file.text();
    runCsvText(text, autoSendOnTrigger);
  };

  // Build compact SVG polyline for G-force waveform (sampled every 10 points = 125 pts)
  const chartPoints = (() => {
    if (samples.length === 0) return '';
    const step = Math.max(1, Math.floor(samples.length / 140));
    const pts: string[] = [];
    for (let i = 0; i < samples.length; i += step) {
      const s = samples[i];
      const g = Math.hypot(s.ax, s.ay, s.az) / 9.80665;
      const x = (i / Math.max(1, samples.length - 1)) * 560;
      const y = 100 - Math.min(95, (g / 6.0) * 90);
      pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
    }
    return pts.join(' ');
  })();

  return (
    <section className="panel-card">
      <div className="panel-card-head">
        <h2>APK Crash Detection Telemetry (`com.lifeline.poc` · 50 Hz sensor replay)</h2>
        <label className="checkbox-chip">
          <input
            type="checkbox"
            checked={autoSendOnTrigger}
            onChange={(e) => setAutoSendOnTrigger(e.target.checked)}
          />
          Auto-push triggered crashes to Dispatch Queue
        </label>
      </div>
      <div className="panel-card-body">
        <p style={{ fontSize: 12.5, color: '#4a535e', marginTop: 0 }}>
          Replays the exact 8 synthetic 50 Hz IMU + GPS traces bundled inside{' '}
          <code>app-standard-debug.apk</code> (or upload a phone-recorded CSV from the Android app).
        </p>

        <div className="action-row" style={{ alignItems: 'center', marginBottom: 10 }}>
          <select
            className="select-inline"
            style={{ minWidth: 280 }}
            value={selectedId}
            onChange={(e) => setSelectedId(e.target.value)}
            aria-label="Select APK synthetic trace"
          >
            {APK_SYNTHETIC_TRACES.map((t) => (
              <option key={t.id} value={t.id}>
                {t.title} — {t.expectedOutcome}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={loading}
            onClick={() => void handleRunBuiltInTrace(selectedMeta)}
          >
            {loading ? 'Analyzing…' : 'Run APK crash detector'}
          </button>
          <label className="btn btn-outline btn-sm" style={{ cursor: 'pointer' }}>
            Upload app CSV
            <input type="file" accept=".csv,text/csv" style={{ display: 'none' }} onChange={(e) => void handleUploadCustomCsv(e)} />
          </label>
        </div>

        <div style={{ fontSize: 12, color: '#4a535e', marginBottom: 10 }}>
          <strong>Trace notes:</strong> {selectedMeta.description}
        </div>

        {error && <div className="alert-box alert-box-red">{error}</div>}

        {analysis && (
          <div style={{ border: '1px solid #bcc5d0', padding: 10, background: '#f8fafc', borderRadius: 2 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
              <div>
                <span className={`badge ${analysis.triggered ? 'badge-red' : 'badge-green'}`}>
                  {analysis.triggered ? `CRASH TRIGGERED (${analysis.priority})` : 'SUPPRESSED / NON-CRASH'}
                </span>{' '}
                <strong className="tabular">Score {analysis.score} / 100</strong> · Label: <code>{analysis.label}</code>
              </div>
              {analysis.triggered && !autoSendOnTrigger && (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => onEmitApkIncident(buildApkIncidentFromAnalysis(analysis), analysis)}
                >
                  Push incident to Dispatch Queue
                </button>
              )}
            </div>

            <div className="kpi-inline-group" style={{ marginBottom: 8 }}>
              <span className="kpi-inline"><span className="kpi-inline-label">Peak G:</span> <span className="kpi-inline-value tabular">{analysis.features.accelPeakG} g</span></span>
              <span className="kpi-inline"><span className="kpi-inline-label">Max Jerk:</span> <span className="kpi-inline-value tabular">{analysis.features.accelMaxJerkGPerSec} g/s</span></span>
              <span className="kpi-inline"><span className="kpi-inline-label">Peak Gyro:</span> <span className="kpi-inline-value tabular">{analysis.features.gyroPeakDps} deg/s</span></span>
              <span className="kpi-inline"><span className="kpi-inline-label">GPS Speed:</span> <span className="kpi-inline-value tabular">{analysis.features.preEventSpeedKmh} → {analysis.features.postEventSpeedKmh} km/h</span></span>
              <span className="kpi-inline"><span className="kpi-inline-label">Stillness σ:</span> <span className="kpi-inline-value tabular">{analysis.features.sustainedStillnessAccelStdG} g</span></span>
            </div>

            {chartPoints && (
              <svg viewBox="0 0 560 105" style={{ width: '100%', maxWidth: 620, height: 105, background: '#ffffff', border: '1px solid #d2d9e1', display: 'block', marginBottom: 8 }}>
                <line x1="0" y1="40" x2="560" y2="40" stroke="#e5a000" strokeDasharray="4,4" strokeWidth="1" />
                <text x="6" y="36" fontSize="9" fill="#5c4809">4.0g impact threshold</text>
                <polyline fill="none" stroke={analysis.triggered ? '#b50909' : '#1a4480'} strokeWidth="1.6" points={chartPoints} />
              </svg>
            )}

            <div style={{ fontSize: 12 }}>
              <strong>Reason codes:</strong> {analysis.reasonCodes.join(', ') || 'NONE'} — {analysis.summary}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
