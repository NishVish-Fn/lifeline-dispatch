import { useState } from 'react';
import type { RawApkIncidentPayload } from '../lib/appContract';
import type { CrashDetectionAnalysis } from '../lib/crashDetector';
import { SCENARIOS, type SimulationScenario } from '../lib/scenarios';
import { resolveJunctionConflict } from '../lib/simulation';
import type { DispatchLevel } from '../types/domain';
import { ApkSensorPanel } from './ApkSensorPanel';

interface SimulatorScreenProps {
  simRunning: boolean;
  onToggleSim: () => void;
  onStepSim: () => void;
  routingServiceDown: boolean;
  onToggleRoutingDown: () => void;
  offlineBanner: string | null;
  onToggleOfflineBanner: () => void;
  onLoadScenario: (scenario: SimulationScenario) => void;
  onTriggerRateLimitTest: () => void;
  onTriggerFakeIncident: () => void;
  onEmitApkIncident: (payload: RawApkIncidentPayload, analysis: CrashDetectionAnalysis) => void;
}

export function SimulatorScreen({
  simRunning,
  onToggleSim,
  onStepSim,
  routingServiceDown,
  onToggleRoutingDown,
  offlineBanner,
  onToggleOfflineBanner,
  onLoadScenario,
  onTriggerRateLimitTest,
  onTriggerFakeIncident,
  onEmitApkIncident
}: SimulatorScreenProps) {
  const [levelA, setLevelA] = useState<DispatchLevel>('D2');
  const [levelB, setLevelB] = useState<DispatchLevel>('D1');
  const [arrA, setArrA] = useState(4);
  const [arrB, setArrB] = useState(9);

  const junction = resolveJunctionConflict('AMB-B1', levelA, arrA, 'AMB-A1', levelB, arrB);

  return (
    <div className="page-container">
      {/* Live Simulation Controls */}
      <section className="panel-card">
        <div className="panel-card-head">
          <h2>Moving-unit simulation &amp; resilience controls</h2>
          <div className="action-row">
            <button type="button" className="btn btn-primary btn-sm" onClick={onToggleSim}>
              {simRunning ? 'Pause movement simulation' : 'Start movement simulation'}
            </button>
            <button type="button" className="btn btn-outline btn-sm" onClick={onStepSim}>
              Step 1 tick
            </button>
            <button type="button" className="btn btn-outline btn-sm" onClick={onTriggerFakeIncident}>
              Inject random app incident
            </button>
            <button type="button" className="btn btn-danger-outline btn-sm" onClick={onTriggerRateLimitTest}>
              Test repeated-report rate limit
            </button>
          </div>
        </div>
        <div className="panel-card-body">
          <div className="action-row">
            <label className="checkbox-chip">
              <input type="checkbox" checked={routingServiceDown} onChange={onToggleRoutingDown} />
              Simulate routing service down (force labelled straight-line fallback)
            </label>
            <label className="checkbox-chip">
              <input type="checkbox" checked={Boolean(offlineBanner)} onChange={onToggleOfflineBanner} />
              Simulate DB / free-quota offline warning
            </label>
          </div>
        </div>
      </section>

      {/* APK Sensor Telemetry Crash Replay */}
      <ApkSensorPanel onEmitApkIncident={onEmitApkIncident} />

      {/* Zero-Account Direct Phone/Emulator Connection */}
      <section className="panel-card">
        <div className="panel-card-head">
          <h2>Connect Android APK without any Firebase or Cloudflare account</h2>
          <span className="badge badge-green">Zero accounts required</span>
        </div>
        <div className="panel-card-body">
          <p style={{ marginTop: 0, fontSize: 12.5, color: '#1b1b1b' }}>
            This dev server already exposes <code>POST /notify</code> and <code>GET /api/incidents</code> locally, and syncs Dispatcher / Responder / Hospital browser tabs in real time via <code>BroadcastChannel</code>.
          </p>
          <ol style={{ margin: '6px 0 0 18px', fontSize: 12.5, color: '#4a535e' }}>
            <li>Plug in Android phone via USB (or start emulator) and run: <code>adb reverse tcp:5173 tcp:5173</code></li>
            <li>In <strong>LIFELINE Android App → Settings → Cloudflare Worker base URL</strong>, enter: <code>http://127.0.0.1:5173</code></li>
            <li>Trigger SOS or a crash in the app — it posts to <code>/notify</code> and appears live on this dashboard within 2 seconds (no Firebase/Cloudflare login needed).</li>
            <li>Want HTTPS over the internet with zero accounts? Run <code>cloudflared tunnel --url http://127.0.0.1:5173</code> and paste that temporary URL into the app.</li>
          </ol>
        </div>
      </section>

      {/* Scenario Presets */}
      <section className="panel-card">
        <div className="panel-card-head">
          <h2>Built-in test scenarios ({SCENARIOS.length})</h2>
        </div>
        <div className="panel-card-body">
          <div className="scenario-grid">
            {SCENARIOS.map((sc) => (
              <div key={sc.id} className="scenario-card">
                <div>
                  <span className="badge badge-navy" style={{ marginBottom: 4 }}>{sc.category}</span>
                  <h3>{sc.title}</h3>
                  <p>{sc.description}</p>
                </div>
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  onClick={() => onLoadScenario(sc)}
                >
                  Load scenario
                </button>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Junction Conflict Simulator */}
      <section className="panel-card">
        <div className="panel-card-head">
          <h2>Junction conflict priority simulator (level, then arrival time)</h2>
        </div>
        <div className="panel-card-body">
          <div className="form-grid" style={{ marginBottom: 10 }}>
            <div>
              <label className="field-label" htmlFor="jc-a">AMB-B1 level</label>
              <select id="jc-a" className="select-input" value={levelA} onChange={(e) => setLevelA(e.target.value as DispatchLevel)}>
                <option value="D1">D1</option>
                <option value="D2">D2</option>
                <option value="D3">D3</option>
              </select>
            </div>
            <div>
              <label className="field-label" htmlFor="jc-aa">AMB-B1 arrival (s)</label>
              <input id="jc-aa" type="number" className="text-input" value={arrA} onChange={(e) => setArrA(Number(e.target.value))} />
            </div>
            <div>
              <label className="field-label" htmlFor="jc-b">AMB-A1 level</label>
              <select id="jc-b" className="select-input" value={levelB} onChange={(e) => setLevelB(e.target.value as DispatchLevel)}>
                <option value="D1">D1</option>
                <option value="D2">D2</option>
                <option value="D3">D3</option>
              </select>
            </div>
            <div>
              <label className="field-label" htmlFor="jc-ab">AMB-A1 arrival (s)</label>
              <input id="jc-ab" type="number" className="text-input" value={arrB} onChange={(e) => setArrB(Number(e.target.value))} />
            </div>
          </div>
          <div className="alert-box alert-box-navy" style={{ marginBottom: 0 }}>
            <strong>Proceed first: {junction.proceedFirst}.</strong> {junction.reason}
          </div>
        </div>
      </section>
    </div>
  );
}
