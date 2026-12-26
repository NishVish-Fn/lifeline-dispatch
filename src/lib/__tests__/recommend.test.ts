import { describe, expect, it } from 'vitest';
import { createBengaluruSeed } from '../../data/bengaluruSeed';
import { buildSingleIncidentRecommendation, chooseHospital } from '../recommend';
import { evaluateTriage } from '../triage';

describe('buildSingleIncidentRecommendation & chooseHospital', () => {
  const now = 1_700_000_000_000;

  it('excludes stale units from auto-recommendation and reports unmet needs when no fresh unit fits', () => {
    const seed = createBengaluruSeed(now);
    const staleUnits = seed.units.map((u) => ({ ...u, locationUpdatedAt: now - 10 * 60_000 }));
    const inc = seed.incidents[0];
    const triage = evaluateTriage(inc, seed.dispatchStates[inc.incidentId].triageAnswers, {
      fire: false,
      entrapment: false,
      hazard: false
    });
    const rec = buildSingleIncidentRecommendation(
      inc,
      triage,
      staleUnits,
      seed.hospitals,
      seed.incidents,
      seed.closures,
      now
    );
    expect(rec.units).toHaveLength(0);
    expect(rec.unmetNeeds.length).toBeGreaterThan(0);
  });

  it('returns no units or hospital when incident has no location', () => {
    const seed = createBengaluruSeed(now);
    const noLoc = seed.incidents.find((i) => i.latitude === null)!;
    const triage = evaluateTriage(noLoc, seed.dispatchStates[noLoc.incidentId].triageAnswers, {
      fire: false,
      entrapment: false,
      hazard: false
    });
    const rec = buildSingleIncidentRecommendation(
      noLoc,
      triage,
      seed.units,
      seed.hospitals,
      seed.incidents,
      seed.closures,
      now
    );
    expect(rec.units).toHaveLength(0);
    expect(rec.hospital).toBeNull();
    expect(rec.unmetNeeds[0]).toMatch(/No GPS coordinates/i);
  });

  it('flags unconfirmed readiness (>30 min) and falls back with stabilisation warning when no hospital qualifies', () => {
    const seed = createBengaluruSeed(now);
    const noneAccepting = seed.hospitals.map((h) => ({ ...h, accepting: false }));
    const rec = chooseHospital(
      12.9718,
      77.6412,
      'D1',
      ['neurosurgery', 'ct'],
      noneAccepting,
      seed.closures,
      now
    );
    expect(rec).not.toBeNull();
    expect(rec!.warnings.some((w) => /stabilisation/i.test(w))).toBe(true);
    expect(rec!.stabiliseThenTransferOption).toBeDefined();
  });

  it('marks D1 hospital recommendation as unconfirmed when chosen hospital readiness is stale', () => {
    const seed = createBengaluruSeed(now);
    const onlyHebbal = [seed.hospitals.find((h) => h.hospitalId === 'HOSP-DEMO-03')!];
    const rec = chooseHospital(13.03, 77.59, 'D1', ['neurosurgery', 'ct'], onlyHebbal, [], now);
    expect(rec).not.toBeNull();
    expect(rec!.readinessUnconfirmed).toBe(true);
    expect(rec!.warnings.some((w) => /no backup/i.test(w))).toBe(true);
    expect(rec!.warnings.some((w) => /unconfirmed/i.test(w))).toBe(true);
  });
});
