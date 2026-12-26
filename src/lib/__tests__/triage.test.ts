import { describe, expect, it } from 'vitest';
import { EMPTY_TRIAGE_ANSWERS, evaluateTriage } from '../triage';
import { evaluateLocationTrust, haversineKm } from '../geo';
import { findPotentialDuplicates } from '../recommend';
import type { AppIncident } from '../../types/domain';

const baseIncident: AppIncident = {
  incidentId: 'INC-TEST-1',
  userId: 'u1',
  displayName: 'Test User',
  eventTimestamp: 1_700_000_000_000,
  escalationTimestamp: 1_700_000_010_000,
  latitude: 12.9718,
  longitude: 77.6412,
  locationAccuracyMeters: 15,
  locationTimestamp: 1_700_000_010_000,
  priority: 'MEDIUM',
  score: 65,
  userResponse: 'NO_RESPONSE',
  deliveryStatus: 'DELIVERED',
  state: 'ESCALATED'
};

describe('evaluateTriage', () => {
  it('classifies HELP as D1 critical', () => {
    const res = evaluateTriage(
      { ...baseIncident, userResponse: 'HELP', score: 40 },
      EMPTY_TRIAGE_ANSWERS,
      { fire: false, entrapment: false, hazard: false }
    );
    expect(res.level).toBe('D1');
    expect(res.needsAdvancedAmbulance).toBe(true);
    expect(res.needsPolice).toBe(true);
    expect(res.needsVolunteer).toBe(true);
    expect(res.needsFireRescue).toBe(false);
  });

  it('classifies NO_RESPONSE with score 80+ as D1', () => {
    const res = evaluateTriage(
      { ...baseIncident, userResponse: 'NO_RESPONSE', score: 82 },
      EMPTY_TRIAGE_ANSWERS,
      { fire: false, entrapment: false, hazard: false }
    );
    expect(res.level).toBe('D1');
  });

  it('never lowers priority on unknown triage answers', () => {
    const res = evaluateTriage(
      { ...baseIncident, userResponse: 'HELP', score: 90 },
      { ...EMPTY_TRIAGE_ANSWERS, limbFracture: 'no' },
      { fire: false, entrapment: false, hazard: false }
    );
    expect(res.level).toBe('D1');
  });

  it('combines requirements when multiple patient-case rules apply', () => {
    const res = evaluateTriage(
      { ...baseIncident, score: 55 },
      {
        ...EMPTY_TRIAGE_ANSWERS,
        heavyBleeding: 'yes',
        headNeckBackInjury: 'yes'
      },
      { fire: false, entrapment: true, hazard: false }
    );
    expect(res.level).toBe('D1');
    expect(res.requiredCapabilities).toEqual(
      expect.arrayContaining(['surgery', 'blood', 'icu', 'ct', 'neurosurgery'])
    );
    expect(res.needsFireRescue).toBe(true);
  });

  it('allows downgrade to D3 only when all critical answers are explicitly negative', () => {
    const res = evaluateTriage(
      { ...baseIncident, userResponse: 'HELP', score: 75 },
      {
        conscious: 'yes',
        breathingNormally: 'yes',
        heavyBleeding: 'no',
        headNeckBackInjury: 'no',
        chestInjury: 'no',
        limbFracture: 'no',
        trapped: 'no',
        patientCount: 1
      },
      { fire: false, entrapment: false, hazard: false }
    );
    expect(res.level).toBe('D3');
    expect(res.levelSource).toBe('TRIAGE_ANSWERS');
  });
});

describe('evaluateLocationTrust', () => {
  const now = 1_700_000_060_000;

  it('flags missing coordinates without inventing them', () => {
    const trust = evaluateLocationTrust(null, null, null, null, now);
    expect(trust.status).toBe('missing');
    expect(trust.warning).toMatch(/Do not invent/i);
  });

  it('flags stale location older than 120 s', () => {
    const trust = evaluateLocationTrust(12.97, 77.64, 10, now - 180_000, now);
    expect(trust.status).toBe('stale');
  });

  it('flags inaccurate fix > 50 m', () => {
    const trust = evaluateLocationTrust(12.97, 77.64, 140, now - 10_000, now);
    expect(trust.status).toBe('inaccurate');
  });
});

describe('findPotentialDuplicates', () => {
  it('detects incidents within 100 m and 2 minutes', () => {
    const nearby: AppIncident = {
      ...baseIncident,
      incidentId: 'INC-TEST-2',
      eventTimestamp: baseIncident.eventTimestamp + 45_000,
      latitude: 12.9721,
      longitude: 77.6414
    };
    expect(haversineKm(baseIncident.latitude!, baseIncident.longitude!, nearby.latitude!, nearby.longitude!) * 1000).toBeLessThan(100);
    expect(findPotentialDuplicates(baseIncident, [baseIncident, nearby])).toEqual(['INC-TEST-2']);
  });
});
