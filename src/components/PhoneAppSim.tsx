import { useEffect, useState } from 'react';
import {
  APK_SYNTHETIC_TRACES,
  buildApkIncidentFromAnalysis,
  parseApkSensorCsv,
  scoreSensorTrace,
  type CrashDetectionAnalysis
} from '../lib/crashDetector';
import type { RawApkIncidentPayload } from '../lib/appContract';

interface PhoneAppSimProps {
  onOpenDashboard: () => void;
}

const BENGALURU_SPOTS = [
  { label: 'MG Road / Cubbon Park (12.9716, 77.5946)', lat: 12.9716, lng: 77.5946 },
  { label: 'Indiranagar 100ft Rd (12.9742, 77.6411)', lat: 12.9742, lng: 77.6411 },
  { label: 'Koramangala Sony Signal (12.9352, 77.6245)', lat: 12.9352, lng: 77.6245 },
  { label: 'Domlur Flyover (12.9609, 77.6387)', lat: 12.9609, lng: 77.6387 },
  { label: 'Jayanagar 4th Block (12.9279, 77.5831)', lat: 12.9279, lng: 77.5831 }
];

export function PhoneAppSim({ onOpenDashboard }: PhoneAppSimProps) {
  const [spotIdx, setSpotIdx] = useState(0);
  const [traceId, setTraceId] = useState('crash_like');
  const [gpsMode, setGpsMode] = useState<'fresh' | 'inaccurate' | 'missing'>('fresh');
  const [countdownSec, setCountdownSec] = useState<number | null>(null);
  const [pendingAnalysis, setPendingAnalysis] = useState<CrashDetectionAnalysis | null>(null);
  const [activeIncidentId, setActiveIncidentId] = useState<string | null>(null);
  const [escalatedSent, setEscalatedSent] = useState(false);
  const [statusLog, setStatusLog] = useState<string[]>([]);

  const pushLog = (msg: string) =>
    setStatusLog((prev) => [`${new Date().toLocaleTimeString('en-IN', { hour12: false })} — ${msg}`, ...prev].slice(0, 12));

  const postToLocalNotify = async (payload: RawApkIncidentPayload) => {
    const resp = await fetch('/notify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...payload,
        recipientUserIds: ['local-dispatcher']
      })
    });
    const data = (await resp.json()) as { ok: boolean; status?: string; messageId?: string; error?: string };
    if (!resp.ok || !data.ok) {
      throw new Error(data.error ?? `HTTP ${resp.status}`);
    }
    pushLog(`POST /notify -> ${data.status} (${payload.incidentId}, ${payload.userResponse})`);
  };

  const buildPayload = (
    userResponse: 'USER_I_NEED_HELP_P0' | 'NO_RESPONSE_AFTER_COUNTDOWN' | 'CANCELLED_SAFE',
    state: 'ESCALATING' | 'RESOLVED',
    incId: string,
    analysis: CrashDetectionAnalysis | null
  ): RawApkIncidentPayload => {
    const spot = BENGALURU_SPOTS[spotIdx];
    const now = Date.now();
    const base = analysis
      ? buildApkIncidentFromAnalysis(analysis, { incidentId: incId, userResponse, nowMs: now })
      : {
          incidentId: incId,
          userId: 'phone-sim-user',
          displayName: 'Phone Sim Rider',
          eventTimestampIso: new Date(now - 10_000).toISOString(),
          escalationTimestampIso: new Date(now).toISOString(),
          latitude: spot.lat,
          longitude: spot.lng,
          locationAccuracyMeters: 12,
          locationTimestampEpochMs: now - 2_000,
          priority: 'CRITICAL',
          score: 94,
          userResponse,
          deliveryStatus: 'ALERT_QUEUED',
          state
        };

    return {
      ...base,
      incidentId: incId,
      displayName: 'Phone Sim Rider (Workaround)',
      latitude: gpsMode === 'missing' ? null : spot.lat,
      longitude: gpsMode === 'missing' ? null : spot.lng,
      locationAccuracyMeters: gpsMode === 'missing' ? null : gpsMode === 'inaccurate' ? 185 : 11,
      locationTimestampEpochMs: gpsMode === 'missing' ? null : now - 2_000,
      userResponse,
      state
    };
  };

  // Countdown ticker mirroring APK VerificationController
  useEffect(() => {
    if (countdownSec === null) return;
    if (countdownSec <= 0) {
      const incId = activeIncidentId ?? `INC-PHN-${String(Date.now()).slice(-5)}`;
      setCountdownSec(null);
      setEscalatedSent(true);
      void postToLocalNotify(
        buildPayload('NO_RESPONSE_AFTER_COUNTDOWN', 'ESCALATING', incId, pendingAnalysis)
      ).catch((e) => pushLog(`Error: ${e instanceof Error ? e.message : 'failed'}`));
      return;
    }
    const t = window.setTimeout(() => setCountdownSec((s) => (s !== null ? s - 1 : null)), 1000);
    return () => window.clearTimeout(t);
  }, [countdownSec]);

  const handleTriggerSensor = async () => {
    const trace = APK_SYNTHETIC_TRACES.find((t) => t.id === traceId) ?? APK_SYNTHETIC_TRACES[0];
    const resp = await fetch(`/assets/synthetic/${trace.filename}`);
    const csv = await resp.text();
    const analysis = scoreSensorTrace(parseApkSensorCsv(csv));
    if (!analysis.triggered) {
      pushLog(`Trace ${trace.filename} scored ${analysis.score}/100 — suppressed locally (no false alert sent).`);
      return;
    }
    const incId = `INC-PHN-${String(Date.now()).slice(-5)}`;
    setPendingAnalysis(analysis);
    setActiveIncidentId(incId);
    setEscalatedSent(false);
    setCountdownSec(10);
    pushLog(`Crash heuristic triggered (${analysis.score}/100) — starting 10 s safety check for ${incId}.`);
  };

  const handleManualSos = () => {
    const incId = `INC-SOS-${String(Date.now()).slice(-5)}`;
    setActiveIncidentId(incId);
    setPendingAnalysis(null);
    setCountdownSec(null);
    setEscalatedSent(true);
    void postToLocalNotify(buildPayload('USER_I_NEED_HELP_P0', 'ESCALATING', incId, null)).catch((e) =>
      pushLog(`Error: ${e instanceof Error ? e.message : 'failed'}`)
    );
  };

  const handleTapHelpNow = () => {
    const incId = activeIncidentId ?? `INC-PHN-${String(Date.now()).slice(-5)}`;
    setCountdownSec(null);
    setEscalatedSent(true);
    void postToLocalNotify(
      buildPayload('USER_I_NEED_HELP_P0', 'ESCALATING', incId, pendingAnalysis)
    ).catch((e) => pushLog(`Error: ${e instanceof Error ? e.message : 'failed'}`));
  };

  const handleTapSafe = () => {
    const incId = activeIncidentId;
    setCountdownSec(null);
    if (!escalatedSent || !incId) {
      pushLog('Cancelled during 10 s countdown — no alert sent to dispatch.');
      setActiveIncidentId(null);
      return;
    }
    void postToLocalNotify(
      buildPayload('CANCELLED_SAFE', 'RESOLVED', incId, pendingAnalysis)
    ).catch((e) => pushLog(`Error: ${e instanceof Error ? e.message : 'failed'}`));
    setEscalatedSent(false);
  };

  return (
    <div className="page-container">
      <div className="responder-wrap">
        <section className="panel-card">
          <div className="panel-card-head">
            <h2>Citizen Phone Simulator (Standalone APK Workaround)</h2>
            <span className="badge badge-green">Zero accounts · Uses local /notify</span>
          </div>
          <div className="panel-card-body">
            <div className="alert-box alert-box-amber">
              <strong>Workaround mode:</strong> Simulates your friend&apos;s Android app (`com.lifeline.poc`) directly in the browser and posts real payloads to <code>POST /notify</code> without needing a phone, USB cable, Firebase, or Cloudflare account.
            </div>

            <div className="form-grid" style={{ marginBottom: 12 }}>
              <div>
                <label className="field-label" htmlFor="ph-spot">Simulated rider location</label>
                <select
                  id="ph-spot"
                  className="select-input"
                  value={spotIdx}
                  onChange={(e) => setSpotIdx(Number(e.target.value))}
                >
                  {BENGALURU_SPOTS.map((s, idx) => (
                    <option key={s.label} value={idx}>{s.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="field-label" htmlFor="ph-trace">APK sensor trace</label>
                <select
                  id="ph-trace"
                  className="select-input"
                  value={traceId}
                  onChange={(e) => setTraceId(e.target.value)}
                >
                  {APK_SYNTHETIC_TRACES.map((t) => (
                    <option key={t.id} value={t.id}>{t.title}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="field-label" htmlFor="ph-gps">GPS condition</label>
                <select
                  id="ph-gps"
                  className="select-input"
                  value={gpsMode}
                  onChange={(e) => setGpsMode(e.target.value as 'fresh' | 'inaccurate' | 'missing')}
                >
                  <option value="fresh">Fresh GPS (±11 m)</option>
                  <option value="inaccurate">Poor GPS (±185 m)</option>
                  <option value="missing">No GPS fix (null)</option>
                </select>
              </div>
            </div>

            <div className="action-row" style={{ marginBottom: 12 }}>
              <button type="button" className="btn btn-primary" onClick={() => void handleTriggerSensor()}>
                Trigger sensor check (10 s countdown)
              </button>
              <button type="button" className="btn btn-danger-outline" onClick={handleManualSos}>
                Instant Manual SOS (HELP)
              </button>
              <button type="button" className="btn btn-outline" onClick={onOpenDashboard}>
                Watch on Dashboard Map
              </button>
            </div>

            {countdownSec !== null && (
              <div style={{ border: '2px solid #b50909', background: '#fcf0ec', padding: 14, borderRadius: 2, marginBottom: 12 }}>
                <div style={{ fontWeight: 700, fontSize: 15, color: '#7d0a04', marginBottom: 4 }}>
                  Are you okay? Escalating in {countdownSec} s
                </div>
                <p style={{ margin: '0 0 10px', fontSize: 12.5 }}>
                  This is a sensor heuristic, NOT a confirmed crash. If you do not respond, LIFELINE posts to <code>/notify</code> (does not call 112).
                </p>
                <div className="action-row">
                  <button type="button" className="touch-btn is-yes" style={{ flex: 1 }} onClick={handleTapHelpNow}>
                    I Need Help Now
                  </button>
                  <button type="button" className="touch-btn is-no" style={{ flex: 1 }} onClick={handleTapSafe}>
                    I&apos;m Safe (Cancel)
                  </button>
                </div>
              </div>
            )}

            {escalatedSent && activeIncidentId && (
              <div className="alert-box alert-box-navy" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                <span>Active escalated incident: <strong className="tabular">{activeIncidentId}</strong></span>
                <button type="button" className="btn btn-outline btn-sm" onClick={handleTapSafe}>
                  Send post-escalation &quot;I&apos;m Safe&quot;
                </button>
              </div>
            )}

            <h3 className="detail-section-title" style={{ marginTop: 12 }}>Phone Simulator Activity</h3>
            {statusLog.length === 0 ? (
              <p style={{ margin: 0, fontSize: 12, color: '#4a535e' }}>No phone events sent yet.</p>
            ) : (
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12 }}>
                {statusLog.map((line, i) => <li key={i} className="tabular">{line}</li>)}
              </ul>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
