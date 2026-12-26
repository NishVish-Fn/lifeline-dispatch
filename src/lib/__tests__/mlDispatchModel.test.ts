import { describe, expect, it } from 'vitest';
import { createBengaluruSeed } from '../../data/bengaluruSeed';
import {
  planMlAutoDispatch,
  predictIncidentWithML,
  scoreUnitWithML,
  trainDispatchModelWithKFoldCV
} from '../mlDispatchModel';

describe('K-Fold Cross-Validated ML Dispatch Model', () => {
  const model = trainDispatchModelWithKFoldCV(5, 300);

  it('completes 5-fold stratified CV with high held-out accuracy and D1 recall', () => {
    expect(model.cv.k).toBe(5);
    expect(model.cv.folds).toHaveLength(5);
    expect(model.cv.totalSamples).toBe(300);
    expect(model.cv.meanAccuracy).toBeGreaterThanOrEqual(0.88);
    expect(model.cv.meanD1Recall).toBeGreaterThanOrEqual(0.9);
    expect(model.cv.meanMacroF1).toBeGreaterThanOrEqual(0.86);
    expect(model.cv.meanSuitabilityRmse).toBeLessThan(8);
  });

  it('predicts D1 with high probability for HELP and heavy bleeding incidents', () => {
    const now = 1_700_000_000_000;
    const seed = createBengaluruSeed(now);
    const d1Inc = seed.incidents[0];
    const pred = predictIncidentWithML(
      model,
      d1Inc,
      seed.dispatchStates[d1Inc.incidentId].triageAnswers,
      { fire: false, entrapment: false, hazard: false },
      0.5
    );
    expect(pred.predictedLevel).toBe('D1');
    expect(pred.probabilities.D1).toBeGreaterThan(0.75);
  });

  it('scores faster ALS unit higher than slower or overqualified units for D1', () => {
    const now = 1_700_000_000_000;
    const seed = createBengaluruSeed(now);
    const als = seed.units[0];
    const bls = seed.units[3];
    const fastAlsScore = scoreUnitWithML(
      model,
      als,
      'D1',
      { distanceKm: 1.8, etaMinutes: 4.1, source: 'osrm', coordinates: [] },
      1,
      false,
      now
    );
    const slowBlsScore = scoreUnitWithML(
      model,
      bls,
      'D1',
      { distanceKm: 6.2, etaMinutes: 14.5, source: 'osrm', coordinates: [] },
      0,
      true,
      now
    );
    expect(fastAlsScore.suitabilityScore).toBeGreaterThan(slowBlsScore.suitabilityScore);
  });

  it('auto-dispatches eligible D1/D2 incidents while skipping duplicates and missing-GPS cases', () => {
    const now = 1_700_000_000_000;
    const seed = createBengaluruSeed(now);
    const plan = planMlAutoDispatch(
      model,
      seed.incidents,
      seed.dispatchStates,
      seed.units,
      seed.hospitals,
      seed.closures,
      now
    );
    const inc014 = plan.find((p) => p.incidentId === 'INC-2612-014');
    const inc017 = plan.find((p) => p.incidentId === 'INC-2612-017');
    expect(inc014?.action).toBe('DISPATCH');
    expect(inc014?.unitIds.length).toBeGreaterThan(0);
    // Potential duplicate MUST still require human confirmation
    expect(inc017?.action).toBe('SKIP');
    expect(inc017?.reason).toMatch(/duplicate/i);
  });
});
