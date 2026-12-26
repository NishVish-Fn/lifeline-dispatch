import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { normalizeAppIncident } from '../appContract';
import {
  buildApkIncidentFromAnalysis,
  parseApkSensorCsv,
  scoreSensorTrace
} from '../crashDetector';

const SYNTH_DIR = path.resolve(process.cwd(), 'public/assets/synthetic');

describe('APK Sensor Crash Detection (all 8 real app-standard-debug.apk CSVs)', () => {
  it('triggers CRITICAL alert on crash_like.csv and converts cleanly via APK contract', () => {
    const csv = fs.readFileSync(path.join(SYNTH_DIR, 'crash_like.csv'), 'utf8');
    const samples = parseApkSensorCsv(csv);
    expect(samples).toHaveLength(1250);

    const analysis = scoreSensorTrace(samples);
    expect(analysis.triggered).toBe(true);
    expect(analysis.score).toBeGreaterThanOrEqual(85);
    expect(analysis.priority).toBe('CRITICAL');
    expect(analysis.reasonCodes).toEqual(
      expect.arrayContaining(['HIGH_G_IMPACT', 'SEVERE_JERK', 'HIGH_ROTATION_DPS', 'GPS_SPEED_DROP_TO_STOP'])
    );

    const rawApkPayload = buildApkIncidentFromAnalysis(analysis);
    const normalized = normalizeAppIncident(rawApkPayload);
    expect(normalized.score).toBe(analysis.score);
    expect(normalized.userResponse).toBe('NO_RESPONSE');
    expect(normalized.state).toBe('ESCALATED');
    expect(normalized.latitude).toBeCloseTo(12.9716, 2);
  });

  it.each([
    'phone_drop.csv',
    'pothole.csv',
    'speed_breaker.csv',
    'hard_braking.csv',
    'holder_removal.csv',
    'sharp_turn.csv',
    'smooth_ride.csv'
  ])('suppresses non-crash false alarm for %s', (filename) => {
    const csv = fs.readFileSync(path.join(SYNTH_DIR, filename), 'utf8');
    const samples = parseApkSensorCsv(csv);
    const analysis = scoreSensorTrace(samples);
    expect(analysis.triggered).toBe(false);
    expect(analysis.score).toBeLessThan(70);
  });

  it('normalizes exact Android APK Firestore/Worker payload enums and ISO timestamps', () => {
    const inc = normalizeAppIncident({
      incidentId: 'INC-ANDROID-99',
      userId: 'uid-rider-1',
      eventTimestampIso: '2026-12-26T12:00:00.000Z',
      escalationTimestampIso: '2026-12-26T12:00:15.000Z',
      latitude: 12.9716,
      longitude: 77.5946,
      locationAccuracyMeters: 8.5,
      locationTimestampEpochMs: Date.parse('2026-12-26T12:00:14.000Z'),
      priority: 'P0',
      score: 94,
      userResponse: 'USER_I_NEED_HELP_P0',
      deliveryStatus: 'ALERT_QUEUED',
      state: 'ESCALATING'
    });
    expect(inc.userResponse).toBe('HELP');
    expect(inc.state).toBe('ESCALATED');
    expect(inc.eventTimestamp).toBe(Date.parse('2026-12-26T12:00:00.000Z'));
    expect(inc.locationTimestamp).toBe(Date.parse('2026-12-26T12:00:14.000Z'));
  });
});
