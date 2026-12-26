import type { RawApkIncidentPayload } from './appContract';

export interface SensorCsvSample {
  timestampNs: number;
  ax: number;
  ay: number;
  az: number;
  gx: number;
  gy: number;
  gz: number;
  lat: number;
  lon: number;
  speedMs: number;
  accuracyMeters: number;
  label: string;
}

export interface WindowFeatures {
  sampleCount: number;
  durationSec: number;
  accelPeakG: number;
  accelMaxJerkGPerSec: number;
  gyroPeakDps: number;
  preEventSpeedKmh: number;
  postEventSpeedKmh: number;
  gpsSpeedDropKmh: number;
  gpsCredible: boolean;
  sustainedStillnessAccelStdG: number;
  peakIndex: number;
  peakLat: number;
  peakLon: number;
  peakAccuracyMeters: number;
}

export interface CrashDetectionAnalysis {
  label: string;
  features: WindowFeatures;
  score: number;
  priority: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
  triggered: boolean;
  reasonCodes: string[];
  summary: string;
}

export interface ApkTraceMeta {
  id: string;
  filename: string;
  title: string;
  expectedOutcome: 'Triggers crash alert' | 'Suppressed false alarm' | 'Normal riding';
  description: string;
}

export const APK_SYNTHETIC_TRACES: ApkTraceMeta[] = [
  {
    id: 'crash_like',
    filename: 'crash_like.csv',
    title: 'Crash-like impact (50 Hz Bengaluru)',
    expectedOutcome: 'Triggers crash alert',
    description: 'High-G impact (~5.2 g), severe jerk, high rotation, abrupt 36->0 km/h stop, and 8 s stillness.'
  },
  {
    id: 'phone_drop',
    filename: 'phone_drop.csv',
    title: 'Phone drop while stationary',
    expectedOutcome: 'Suppressed false alarm',
    description: 'Sharp 4.4 g drop impact without prior riding speed (< 4 m/s) — filtered by GPS gate.'
  },
  {
    id: 'pothole',
    filename: 'pothole.csv',
    title: 'Deep pothole hit at 36 km/h',
    expectedOutcome: 'Suppressed false alarm',
    description: '3.8 g vertical spike but minimal gyro rotation and speed continues at 36 km/h.'
  },
  {
    id: 'speed_breaker',
    filename: 'speed_breaker.csv',
    title: 'Speed breaker bump',
    expectedOutcome: 'Suppressed false alarm',
    description: '3.6 g bump followed by continued riding (no stillness or rollover).'
  },
  {
    id: 'hard_braking',
    filename: 'hard_braking.csv',
    title: 'Emergency hard braking',
    expectedOutcome: 'Suppressed false alarm',
    description: 'Speed drops 40->12 km/h without crash-level impact G-force or rotation.'
  },
  {
    id: 'holder_removal',
    filename: 'holder_removal.csv',
    title: 'Phone removed from handlebar mount',
    expectedOutcome: 'Suppressed false alarm',
    description: 'Moderate handling spikes while stationary with continuous hand motion afterward.'
  },
  {
    id: 'sharp_turn',
    filename: 'sharp_turn.csv',
    title: 'Sharp cornering turn',
    expectedOutcome: 'Normal riding',
    description: 'Sustained gyro rotation (183 deg/s) during normal riding without impact.'
  },
  {
    id: 'smooth_ride',
    filename: 'smooth_ride.csv',
    title: 'Smooth Bengaluru ride (36 km/h)',
    expectedOutcome: 'Normal riding',
    description: 'Baseline riding telemetry at 10 m/s with normal road vibration.'
  }
];

export function parseApkSensorCsv(csvText: string): SensorCsvSample[] {
  const samples: SensorCsvSample[] = [];
  const lines = csvText.split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('timestamp')) continue;
    const cols = line.split(',');
    if (cols.length < 11) continue;
    samples.push({
      timestampNs: Number(cols[0]),
      ax: Number(cols[1]),
      ay: Number(cols[2]),
      az: Number(cols[3]),
      gx: Number(cols[4]),
      gy: Number(cols[5]),
      gz: Number(cols[6]),
      lat: Number(cols[7]),
      lon: Number(cols[8]),
      speedMs: Number(cols[9]),
      accuracyMeters: Number(cols[10]),
      label: cols[11] ?? 'unknown'
    });
  }
  return samples;
}

/**
 * Extracts Stage-A & Stage-B physics features mirroring `SignalProcessor` & `WindowFeatures`
 * in `com.lifeline.poc` (`app-standard-debug.apk`).
 */
export function extractWindowFeatures(samples: SensorCsvSample[]): WindowFeatures {
  if (samples.length === 0) {
    return {
      sampleCount: 0,
      durationSec: 0,
      accelPeakG: 0,
      accelMaxJerkGPerSec: 0,
      gyroPeakDps: 0,
      preEventSpeedKmh: 0,
      postEventSpeedKmh: 0,
      gpsSpeedDropKmh: 0,
      gpsCredible: false,
      sustainedStillnessAccelStdG: 0,
      peakIndex: 0,
      peakLat: 12.9716,
      peakLon: 77.5946,
      peakAccuracyMeters: 25
    };
  }

  let accelPeakG = 0;
  let accelMaxJerkGPerSec = 0;
  let gyroPeakRad = 0;
  let peakIndex = 0;
  const gSeries: number[] = [];

  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const g = Math.hypot(s.ax, s.ay, s.az) / 9.80665;
    const gyro = Math.hypot(s.gx, s.gy, s.gz);
    gSeries.push(g);
    if (g > accelPeakG) {
      accelPeakG = g;
      peakIndex = i;
    }
    if (gyro > gyroPeakRad) gyroPeakRad = gyro;
    if (i > 0) {
      const dtSec = (s.timestampNs - samples[i - 1].timestampNs) / 1e9;
      if (dtSec > 0) {
        const jerk = Math.abs(g - gSeries[i - 1]) / dtSec;
        if (jerk > accelMaxJerkGPerSec) accelMaxJerkGPerSec = jerk;
      }
    }
  }

  const preStart = Math.max(0, peakIndex - 100);
  const preSlice = samples.slice(preStart, Math.max(preStart + 1, peakIndex));
  const postStart = Math.min(samples.length - 1, peakIndex + 50);
  const postSlice = samples.slice(postStart);

  const avg = (arr: number[]) =>
    arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;

  const preSpeedMs = avg(preSlice.map((s) => s.speedMs));
  const postSpeedMs = avg(postSlice.slice(-150).map((s) => s.speedMs));
  const preEventSpeedKmh = Number((preSpeedMs * 3.6).toFixed(1));
  const postEventSpeedKmh = Number((postSpeedMs * 3.6).toFixed(1));
  const gpsSpeedDropKmh = Number(Math.max(0, preEventSpeedKmh - postEventSpeedKmh).toFixed(1));
  const peakSample = samples[peakIndex];
  const gpsCredible = peakSample.accuracyMeters > 0 && peakSample.accuracyMeters <= 35;

  // Sustained stillness window (~1.5 s after peak through end)
  const stillSeries = gSeries.slice(Math.min(gSeries.length - 1, peakIndex + 75));
  const meanStill = avg(stillSeries);
  const stdStill = Math.sqrt(
    avg(stillSeries.map((v) => (v - meanStill) ** 2))
  );

  const durationSec = Number(
    ((samples[samples.length - 1].timestampNs - samples[0].timestampNs) / 1e9).toFixed(1)
  );

  return {
    sampleCount: samples.length,
    durationSec,
    accelPeakG: Number(accelPeakG.toFixed(2)),
    accelMaxJerkGPerSec: Number(accelMaxJerkGPerSec.toFixed(1)),
    gyroPeakDps: Number(((gyroPeakRad * 180) / Math.PI).toFixed(1)),
    preEventSpeedKmh,
    postEventSpeedKmh,
    gpsSpeedDropKmh,
    gpsCredible,
    sustainedStillnessAccelStdG: Number(stdStill.toFixed(3)),
    peakIndex,
    peakLat: peakSample.lat,
    peakLon: peakSample.lon,
    peakAccuracyMeters: peakSample.accuracyMeters
  };
}

/**
 * Stage-A + Stage-B heuristic risk scorer matching `RuleBasedDetector` in `com.lifeline.poc`.
 * Requires BOTH impact/rotation physics AND credible riding speed drop + post-impact stillness
 * so potholes, speed breakers, hard braking, holder removal, and phone drops are filtered cleanly.
 */
export function scoreSensorTrace(samples: SensorCsvSample[]): CrashDetectionAnalysis {
  const f = extractWindowFeatures(samples);
  const label = samples[0]?.label ?? 'unknown';
  const reasonCodes: string[] = [];
  let score = 0;

  if (f.accelPeakG >= 4.0) {
    score += 32;
    reasonCodes.push('HIGH_G_IMPACT');
  } else if (f.accelPeakG >= 3.0) {
    score += 20;
    reasonCodes.push('MODERATE_G_SPIKE');
  }

  if (f.accelMaxJerkGPerSec >= 120) {
    score += 18;
    reasonCodes.push('SEVERE_JERK');
  }

  if (f.gyroPeakDps >= 180) {
    score += 18;
    reasonCodes.push('HIGH_ROTATION_DPS');
  } else if (f.gyroPeakDps >= 90) {
    score += 6;
  }

  const wasRiding = f.preEventSpeedKmh >= 15;
  const cameToStop = f.postEventSpeedKmh <= 3.0;
  if (f.gpsCredible && wasRiding && f.gpsSpeedDropKmh >= 20 && cameToStop) {
    score += 22;
    reasonCodes.push('GPS_SPEED_DROP_TO_STOP');
  } else if (wasRiding && !cameToStop) {
    score -= 22;
    reasonCodes.push('RIDING_CONTINUED_NO_STOP');
  }

  if (!wasRiding && f.accelPeakG >= 2.0) {
    score -= 35;
    reasonCodes.push('STATIONARY_DROP_OR_HANDLING');
  }

  if (f.sustainedStillnessAccelStdG <= 0.025 && cameToStop && wasRiding) {
    score += 10;
    reasonCodes.push('SUSTAINED_STILLNESS_8S');
  } else if (f.sustainedStillnessAccelStdG > 0.05) {
    score -= 15;
    reasonCodes.push('POST_EVENT_HAND_MOTION');
  }

  const clampedScore = Math.max(0, Math.min(100, Math.round(score)));
  const triggered = clampedScore >= 70;
  const priority: CrashDetectionAnalysis['priority'] =
    clampedScore >= 80
      ? 'CRITICAL'
      : clampedScore >= 60
        ? 'HIGH'
        : clampedScore >= 35
          ? 'MEDIUM'
          : 'LOW';

  const summary = triggered
    ? `Suspected accident alert (score ${clampedScore}/100): ${f.accelPeakG}g peak, ${f.gyroPeakDps} deg/s, speed ${f.preEventSpeedKmh}→${f.postEventSpeedKmh} km/h, stillness σ=${f.sustainedStillnessAccelStdG}g.`
    : `Suppressed / non-crash (score ${clampedScore}/100): ${reasonCodes.join(', ') || 'Normal riding telemetry'}.`;

  return {
    label,
    features: f,
    score: clampedScore,
    priority,
    triggered,
    reasonCodes,
    summary
  };
}

export function buildApkIncidentFromAnalysis(
  analysis: CrashDetectionAnalysis,
  options?: {
    incidentId?: string;
    userId?: string;
    displayName?: string;
    userResponse?: 'NO_RESPONSE_AFTER_COUNTDOWN' | 'USER_I_NEED_HELP_P0' | 'CANCELLED_SAFE';
    nowMs?: number;
  }
): RawApkIncidentPayload {
  const now = options?.nowMs ?? Date.now();
  const id = options?.incidentId ?? `INC-APK-${String(now).slice(-5)}`;
  return {
    incidentId: id,
    userId: options?.userId ?? 'apk-sensor-rider',
    displayName: options?.displayName ?? 'LIFELINE App Rider (APK Trace)',
    eventTimestampIso: new Date(now - 15_000).toISOString(),
    escalationTimestampIso: new Date(now).toISOString(),
    latitude: analysis.features.peakLat,
    longitude: analysis.features.peakLon,
    locationAccuracyMeters: analysis.features.peakAccuracyMeters,
    locationTimestampEpochMs: now - 3_000,
    priority: analysis.priority,
    score: analysis.score,
    userResponse: options?.userResponse ?? 'NO_RESPONSE_AFTER_COUNTDOWN',
    deliveryStatus: 'ALERT_QUEUED',
    state: 'ESCALATING',
    reasonCodes: analysis.reasonCodes,
    reasonCodesCsv: analysis.reasonCodes.join(','),
    configVersion: 'apk-1.0-standard'
  };
}
