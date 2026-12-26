import { useEffect, useRef, useState } from 'react';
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

  // Real hardware phone sensors (DeviceMotion + Geolocation when opened on a phone)
  const [liveSensorsOn, setLiveSensorsOn] = useState(false);
  const [liveGForce, setLiveGForce] = useState(1.0);
  const [livePeakG, setLivePeakG] = useState(1.0);
  const [liveGyroDps, setLiveGyroDps] = useState(0);
  const [liveCoords, setLiveCoords] = useState<{ lat: number; lng: number; acc: number } | null>(null);
  const [shakeThresholdG, setShakeThresholdG] = useState(2.6);
  const lastLiveTriggerRef = useRef(0);

  const pushLog = (msg: string) =>
    setStatusLog((prev) => [`${new Date().toLocaleTimeString('en-IN', { hour12: false })} — ${msg}`, ...prev].slice(0, 14));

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
    const chosenLat = liveCoords ? liveCoords.lat : spot.lat;
    const chosenLng = liveCoords ? liveCoords.lng : spot.lng;
    const chosenAcc = liveCoords ? liveCoords.acc : gpsMode === 'inaccurate' ? 185 : 11;

    const base = analysis
      ? buildApkIncidentFromAnalysis(analysis, { incidentId: incId, userResponse, nowMs: now })
      : {
          incidentId: incId,
          userId: 'phone-live-reporter',
          displayName: liveCoords ? 'Real Phone Sensor User' : 'Phone Sim Rider',
          eventTimestampIso: new Date(now - 10_000).toISOString(),
          escalationTimestampIso: new Date(now).toISOString(),
          latitude: chosenLat,
          longitude: chosenLng,
          locationAccuracyMeters: chosenAcc,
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
      displayName: liveCoords ? 'Real Phone Sensor User' : 'Phone Sim Rider',
      latitude: gpsMode === 'missing' && !liveCoords ? null : chosenLat,
      longitude: gpsMode === 'missing' && !liveCoords ? null : chosenLng,
      locationAccuracyMeters: gpsMode === 'missing' && !liveCoords ? null : chosenAcc,
      locationTimestampEpochMs: gpsMode === 'missing' && !liveCoords ? null : now - 2_000,
      userResponse,
      state
    };
  };

  // Real smartphone hardware IMU & GPS listener
  useEffect(() => {
    if (!liveSensorsOn) return;

    let geoWatchId: number | null = null;
    if ('geolocation' in navigator) {
      geoWatchId = navigator.geolocation.watchPosition(
        (pos) => {
          setLiveCoords({
            lat: Number(pos.coords.latitude.toFixed(6)),
            lng: Number(pos.coords.longitude.toFixed(6)),
            acc: Math.round(pos.coords.accuracy)
          });
        },
        (err) => pushLog(`GPS permission/signal note: ${err.message} (using selected Bengaluru fallback)`),
        { enableHighAccuracy: true, maximumAge: 5000 }
      );
    }

    const onMotion = (e: DeviceMotionEvent) => {
      const a = e.accelerationIncludingGravity ?? e.acceleration;
      if (!a) return;
      const g = Math.hypot(a.x ?? 0, a.y ?? 0, a.z ?? 0) / 9.80665;
      const rot = e.rotationRate;
      const gyro = rot ? Math.hypot(rot.alpha ?? 0, rot.beta ?? 0, rot.gamma ?? 0) : 0;
      setLiveGForce(Number(g.toFixed(2)));
      setLivePeakG((prev) => Math.max(prev, Number(g.toFixed(2))));
      setLiveGyroDps(Number(gyro.toFixed(0)));

      if (g >= shakeThresholdG && Date.now() - lastLiveTriggerRef.current > 15_000) {
        lastLiveTriggerRef.current = Date.now();
        const incId = `INC-PHONE-${String(Date.now()).slice(-5)}`;
        setActiveIncidentId(incId);
        setEscalatedSent(false);
        setCountdownSec(10);
        pushLog(`REAL PHONE IMPACT (${g.toFixed(2)} g >= ${shakeThresholdG} g) — 10 s safety check started!`);
      }
    };

    window.addEventListener('devicemotion', onMotion);
    return () => {
      window.removeEventListener('devicemotion', onMotion);
      if (geoWatchId !== null && 'geolocation' in navigator) {
        navigator.geolocation.clearWatch(geoWatchId);
      }
    };
  }, [liveSensorsOn, shakeThresholdG]);

  const handleToggleRealSensors = async () => {
    if (liveSensorsOn) {
      setLiveSensorsOn(false);
      pushLog('Stopped real phone hardware sensors.');
      return;
    }
    // iOS Safari permission prompt if applicable
    const dm = DeviceMotionEvent as unknown as { requestPermission?: () => Promise<string> };
    if (typeof dm?.requestPermission === 'function') {
      try {
        const perm = await dm.requestPermission();
        if (perm !== 'granted') {
          pushLog('Motion sensor permission denied by browser.');
          return;
        }
      } catch {
        // ignore
      }
    }
    setLivePeakG(1.0);
    setLiveSensorsOn(true);
    pushLog('Listening to real phone accelerometer + gyroscope + GPS! Shake/drop-test firmly to trigger.');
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
        {/* Live Hardware Sensors Card (works when opened directly on a physical smartphone!) */}
        <section className="panel-card">
          <div className="panel-card-head">
            <h2>Live Phone Hardware Reporter (Real Phone → Website)</h2>
            <span className={`badge ${liveSensorsOn ? 'badge-green' : 'badge-neutral'}`}>
              {liveSensorsOn ? 'IMU + GPS Active' : 'Standby'}
            </span>
          </div>
          <div className="panel-card-body">
            <p style={{ marginTop: 0, fontSize: 12.5, color: '#4a535e' }}>
              Open this page directly on your phone browser (with <code>/?mode=phone</code>) to stream your physical phone&apos;s real accelerometer, gyroscope, and GPS directly to the control room via <code>POST /notify</code>.
            </p>
            <div className="alert-box alert-box-amber" style={{ marginBottom: 10 }}>
              <strong>Browser sensor policy:</strong> Android Chrome / iOS Safari require <code>https://</code> or <code>http://127.0.0.1:5173/?mode=phone</code> (via USB <code>adb reverse tcp:5173 tcp:5173</code>) to unlock live hardware GPS &amp; IMU. Over plain Wi-Fi <code>http://192.168.29.4:5173/?mode=phone</code>, <strong>Instant Manual SOS</strong> and <strong>APK sensor trace checks</strong> transmit live immediately.
            </div>
            <div className="action-row" style={{ alignItems: 'center', marginBottom: 10 }}>
              <button
                type="button"
                className={`touch-btn ${liveSensorsOn ? 'is-yes' : 'is-no'}`}
                onClick={() => void handleToggleRealSensors()}
              >
                {liveSensorsOn ? 'Stop Live Phone Sensors' : 'Start Live Phone IMU + GPS'}
              </button>
              <label style={{ fontSize: 12 }}>
                Impact trigger (g):{' '}
                <input
                  type="number"
                  step="0.2"
                  min="1.4"
                  max="6.0"
                  className="select-inline"
                  style={{ width: 64 }}
                  value={shakeThresholdG}
                  onChange={(e) => setShakeThresholdG(Number(e.target.value))}
                />
              </label>
            </div>
            <div className="kpi-inline-group">
              <span className="kpi-inline"><span className="kpi-inline-label">Live G:</span> <span className="kpi-inline-value tabular">{liveGForce} g</span></span>
              <span className="kpi-inline"><span className="kpi-inline-label">Peak G:</span> <span className="kpi-inline-value tabular">{livePeakG} g</span></span>
              <span className="kpi-inline"><span className="kpi-inline-label">Gyro:</span> <span className="kpi-inline-value tabular">{liveGyroDps} deg/s</span></span>
              <span className="kpi-inline">
                <span className="kpi-inline-label">Phone GPS:</span>{' '}
                <span className="kpi-inline-value tabular">
                  {liveCoords ? `${liveCoords.lat}, ${liveCoords.lng} (±${liveCoords.acc} m)` : 'Not locked'}
                </span>
              </span>
            </div>
          </div>
        </section>

        <section className="panel-card">
          <div className="panel-card-head">
            <h2>APK Sensor Trace &amp; SOS Sender (`POST /notify`)</h2>
            <span className="badge badge-green">Zero accounts · Direct transmit</span>
          </div>
          <div className="panel-card-body">
            <div className="form-grid" style={{ marginBottom: 12 }}>
              <div>
                <label className="field-label" htmlFor="ph-spot">Fallback rider location</label>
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
              <button type="button" className="touch-btn" onClick={() => void handleTriggerSensor()}>
                Trigger sensor check (10 s)
              </button>
              <button type="button" className="touch-btn is-yes" onClick={handleManualSos}>
                Instant Manual SOS (HELP)
              </button>
              <button type="button" className="touch-btn" onClick={onOpenDashboard}>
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

            <h3 className="detail-section-title" style={{ marginTop: 12 }}>Phone Transmission Log</h3>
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
