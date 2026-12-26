import type {
  AppIncident,
  DispatchLevel,
  DispatchUnit,
  HazardFlags,
  Hospital,
  IncidentDispatchState,
  RoadClosure,
  RouteEstimate,
  TriageAnswers
} from '../types/domain';
import { FRESH_LOCATION_MAX_SECONDS, isWithinServiceArea } from './geo';
import { buildSingleIncidentRecommendation } from './recommend';
import { evaluateTriage } from './triage';

export interface LabeledTriageSample {
  id: string;
  features: number[];
  label: DispatchLevel;
  suitabilityTarget: number; // 0..100 ground truth unit suitability score
}

export interface StandardizationStats {
  means: number[];
  stds: number[];
}

export interface SoftmaxModelWeights {
  /** 3 classes [D1, D2, D3] x (numFeatures + 1 bias) */
  weights: number[][];
  stats: StandardizationStats;
}

export interface RidgeScorerWeights {
  /** (numFeatures + 1 bias) */
  weights: number[];
  stats: StandardizationStats;
}

export interface FoldMetrics {
  fold: number;
  trainSize: number;
  valSize: number;
  accuracy: number;
  macroF1: number;
  d1Recall: number;
  logLoss: number;
  suitabilityRmse: number;
}

export interface CrossValidationSummary {
  k: number;
  totalSamples: number;
  meanAccuracy: number;
  stdAccuracy: number;
  meanMacroF1: number;
  meanD1Recall: number;
  meanLogLoss: number;
  meanSuitabilityRmse: number;
  confusionMatrix: number[][]; // [actual 0..2][pred 0..2] for [D1, D2, D3]
  folds: FoldMetrics[];
}

export interface TrainedDispatchMLModel {
  trainedAt: number;
  cv: CrossValidationSummary;
  triageClassifier: SoftmaxModelWeights;
  unitScorer: RidgeScorerWeights;
  featureNames: string[];
  unitFeatureNames: string[];
}

export interface MLIncidentPrediction {
  predictedLevel: DispatchLevel;
  probabilities: Record<DispatchLevel, number>;
  confidence: number;
  topDrivers: string[];
}

export interface MLUnitScore {
  suitabilityScore: number;
  drivers: string[];
}

export const TRIAGE_FEATURE_NAMES = [
  'sensor_score_norm',
  'user_help',
  'user_no_response',
  'state_escalated',
  'loc_accuracy_norm',
  'wait_minutes_norm',
  'heavy_bleeding',
  'head_spine_injury',
  'unresponsive_or_breathing'
];

export const UNIT_FEATURE_NAMES = [
  'eta_minutes',
  'distance_km',
  'gps_age_norm',
  'zone_backup_count',
  'als_match_d1',
  'overqualified_als_d2',
  'closure_detour'
];

const CLASSES: DispatchLevel[] = ['D1', 'D2', 'D3'];

function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (1664525 * s + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

/**
 * Deterministic synthetic Bengaluru dispatch & triage dataset (grounded in domain rules with realistic boundary variance)
 * for K-fold cross-validation without leaking held-out samples.
 */
export function buildTrainingCorpus(count = 300, seed = 202612): LabeledTriageSample[] {
  const rng = makeRng(seed);
  const samples: LabeledTriageSample[] = [];

  for (let i = 0; i < count; i++) {
    const bucket = i % 3; // Balanced across D1, D2, D3 strata
    const noise = rng();

    let score: number;
    let userHelp = 0;
    let userNoResp = 0;
    let escalated = 1;
    let accNorm = Number((0.1 + rng() * 0.5).toFixed(3));
    let waitNorm = Number((rng() * 0.8).toFixed(3));
    let bleeding = 0;
    let headSpine = 0;
    let unresp = 0;

    if (bucket === 0) {
      // D1 critical cases
      score = 0.72 + rng() * 0.28;
      if (rng() < 0.55) userHelp = 1;
      else userNoResp = 1;
      if (rng() < 0.4) bleeding = 1;
      if (rng() < 0.35) headSpine = 1;
      if (rng() < 0.3) unresp = 1;
      // Subtle boundary case
      if (noise < 0.04) {
        score = 0.65;
        userHelp = 0;
        userNoResp = 1;
      }
    } else if (bucket === 1) {
      // D2 urgent cases
      score = 0.48 + rng() * 0.3;
      userNoResp = rng() < 0.8 ? 1 : 0;
      escalated = 1;
      if (noise < 0.05) score = 0.78;
    } else {
      // D3 monitor cases
      score = 0.15 + rng() * 0.42;
      userNoResp = rng() < 0.5 ? 1 : 0;
      escalated = rng() < 0.25 ? 1 : 0;
      accNorm = Number((0.3 + rng() * 0.7).toFixed(3));
    }

    const trueLabel: DispatchLevel =
      userHelp === 1 ||
      bleeding === 1 ||
      headSpine === 1 ||
      unresp === 1 ||
      (userNoResp === 1 && score >= 0.8)
        ? 'D1'
        : escalated === 1 || score >= 0.5
          ? 'D2'
          : 'D3';

    // Unit suitability regression sample (encoded using same record index for CV RMSE evaluation)
    const eta = 2 + rng() * 16;
    const dist = eta * (0.35 + rng() * 0.25);
    const gpsAge = rng() * 1.0;
    const backup = Math.floor(rng() * 3);
    const alsForD1 = trueLabel === 'D1' && rng() < 0.6 ? 1 : 0;
    const overQual = trueLabel === 'D2' && rng() < 0.35 ? 1 : 0;
    const closure = rng() < 0.2 ? 1 : 0;

    const rawSuitability =
      95 -
      eta * 3.8 -
      gpsAge * 14 +
      backup * 3.5 +
      alsForD1 * 12 -
      overQual * 10 -
      closure * 7 +
      (rng() - 0.5) * 4;
    const suitabilityTarget = Math.max(0, Math.min(100, Number(rawSuitability.toFixed(2))));

    // Pack unit features after triage features? Better keep separate helper below; here store triage features + unit target
    samples.push({
      id: `TRN-${String(i + 1).padStart(3, '0')}`,
      features: [
        Number(score.toFixed(3)),
        userHelp,
        userNoResp,
        escalated,
        accNorm,
        waitNorm,
        bleeding,
        headSpine,
        unresp,
        // Append unit-scorer synthetic features [9..15] cleanly for joint CV
        Number(eta.toFixed(3)),
        Number(dist.toFixed(3)),
        Number(gpsAge.toFixed(3)),
        backup,
        alsForD1,
        overQual,
        closure
      ],
      label: trueLabel,
      suitabilityTarget
    });
  }

  return samples;
}

function fitStandardizer(rows: number[][]): StandardizationStats {
  const cols = rows[0]?.length ?? 0;
  const means = new Array<number>(cols).fill(0);
  const stds = new Array<number>(cols).fill(1);
  if (rows.length === 0) return { means, stds };

  for (const r of rows) {
    for (let c = 0; c < cols; c++) means[c] += r[c];
  }
  for (let c = 0; c < cols; c++) means[c] /= rows.length;

  for (const r of rows) {
    for (let c = 0; c < cols; c++) {
      const d = r[c] - means[c];
      stds[c] += d * d;
    }
  }
  for (let c = 0; c < cols; c++) {
    stds[c] = Math.sqrt(stds[c] / Math.max(1, rows.length));
    if (stds[c] < 1e-6) stds[c] = 1;
  }
  return { means, stds };
}

function transformRow(row: number[], stats: StandardizationStats): number[] {
  return row.map((v, idx) => (v - stats.means[idx]) / stats.stds[idx]);
}

function softmax(logits: number[]): number[] {
  const m = Math.max(...logits);
  const exps = logits.map((x) => Math.exp(x - m));
  const sum = exps.reduce((a, b) => a + b, 0);
  return exps.map((e) => e / sum);
}

/**
 * Trains an L2-regularized Softmax Logistic Regression classifier using batch gradient descent.
 */
function trainSoftmax(
  trainX: number[][],
  trainY: DispatchLevel[],
  epochs = 360,
  lr = 0.4,
  l2 = 0.015
): SoftmaxModelWeights {
  const stats = fitStandardizer(trainX);
  const xStd = trainX.map((r) => transformRow(r, stats));
  const dim = (trainX[0]?.length ?? 0) + 1;
  const weights = Array.from({ length: 3 }, () => new Array<number>(dim).fill(0));
  const n = xStd.length;

  for (let ep = 0; ep < epochs; ep++) {
    const grads = Array.from({ length: 3 }, () => new Array<number>(dim).fill(0));

    for (let i = 0; i < n; i++) {
      const xi = xStd[i];
      const logits = weights.map((w) => {
        let sum = w[0];
        for (let f = 0; f < xi.length; f++) sum += w[f + 1] * xi[f];
        return sum;
      });
      const probs = softmax(logits);
      const yIdx = CLASSES.indexOf(trainY[i]);

      for (let c = 0; c < 3; c++) {
        const err = probs[c] - (c === yIdx ? 1 : 0);
        grads[c][0] += err;
        for (let f = 0; f < xi.length; f++) {
          grads[c][f + 1] += err * xi[f];
        }
      }
    }

    for (let c = 0; c < 3; c++) {
      weights[c][0] -= lr * (grads[c][0] / n);
      for (let f = 1; f < dim; f++) {
        weights[c][f] -= lr * (grads[c][f] / n + l2 * weights[c][f]);
      }
    }
  }

  return { weights, stats };
}

function predictSoftmaxProbs(model: SoftmaxModelWeights, rawFeatures: number[]): number[] {
  const x = transformRow(rawFeatures, model.stats);
  const logits = model.weights.map((w) => {
    let sum = w[0];
    for (let f = 0; f < x.length; f++) sum += w[f + 1] * x[f];
    return sum;
  });
  return softmax(logits);
}

/**
 * Solves Ridge Regression (X^T X + lambda*I)w = X^T y via Gaussian elimination with partial pivoting.
 */
function trainRidgeRegressor(
  trainX: number[][],
  trainY: number[],
  l2 = 1.0
): RidgeScorerWeights {
  const stats = fitStandardizer(trainX);
  const xStd = trainX.map((r) => [1, ...transformRow(r, stats)]);
  const d = xStd[0]?.length ?? 1;
  const n = xStd.length;

  const A = Array.from({ length: d }, () => new Array<number>(d).fill(0));
  const b = new Array<number>(d).fill(0);

  for (let i = 0; i < n; i++) {
    const xi = xStd[i];
    const yi = trainY[i];
    for (let r = 0; r < d; r++) {
      b[r] += xi[r] * yi;
      for (let c = 0; c < d; c++) {
        A[r][c] += xi[r] * xi[c];
      }
    }
  }

  for (let j = 1; j < d; j++) A[j][j] += l2;

  // Solve A w = b
  const aug = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < d; col++) {
    let pivot = col;
    for (let r = col + 1; r < d; r++) {
      if (Math.abs(aug[r][col]) > Math.abs(aug[pivot][col])) pivot = r;
    }
    [aug[col], aug[pivot]] = [aug[pivot], aug[col]];
    const div = Math.abs(aug[col][col]) < 1e-9 ? 1e-9 : aug[col][col];
    for (let c = col; c <= d; c++) aug[col][c] /= div;
    for (let r = 0; r < d; r++) {
      if (r === col) continue;
      const factor = aug[r][col];
      for (let c = col; c <= d; c++) aug[r][c] -= factor * aug[col][c];
    }
  }

  return { weights: aug.map((row) => row[d]), stats };
}

function predictRidge(model: RidgeScorerWeights, rawFeatures: number[]): number {
  const x = transformRow(rawFeatures, model.stats);
  let y = model.weights[0];
  for (let i = 0; i < x.length; i++) y += model.weights[i + 1] * x[i];
  return Math.max(0, Math.min(100, Number(y.toFixed(1))));
}

/**
 * Runs stratified K-fold Cross-Validation and fits the final production-POC ML model.
 */
export function trainDispatchModelWithKFoldCV(k = 5, corpusSize = 300): TrainedDispatchMLModel {
  const corpus = buildTrainingCorpus(corpusSize, 202612);
  // Stratified fold assignment
  const byClass: Record<DispatchLevel, LabeledTriageSample[]> = { D1: [], D2: [], D3: [] };
  for (const s of corpus) byClass[s.label].push(s);

  const foldsData: LabeledTriageSample[][] = Array.from({ length: k }, () => []);
  for (const cls of CLASSES) {
    byClass[cls].forEach((sample, idx) => {
      foldsData[idx % k].push(sample);
    });
  }

  const confusionMatrix = Array.from({ length: 3 }, () => [0, 0, 0]);
  const folds: FoldMetrics[] = [];

  for (let f = 0; f < k; f++) {
    const val = foldsData[f];
    const train = foldsData.flatMap((arr, idx) => (idx === f ? [] : arr));

    const triageClassifier = trainSoftmax(
      train.map((s) => s.features.slice(0, TRIAGE_FEATURE_NAMES.length)),
      train.map((s) => s.label)
    );
    const unitScorer = trainRidgeRegressor(
      train.map((s) => s.features.slice(TRIAGE_FEATURE_NAMES.length)),
      train.map((s) => s.suitabilityTarget)
    );

    let correct = 0;
    let logLossSum = 0;
    let sqErrSum = 0;
    const foldCm = Array.from({ length: 3 }, () => [0, 0, 0]);

    for (const item of val) {
      const probs = predictSoftmaxProbs(
        triageClassifier,
        item.features.slice(0, TRIAGE_FEATURE_NAMES.length)
      );
      const predIdx = probs.indexOf(Math.max(...probs));
      const trueIdx = CLASSES.indexOf(item.label);
      if (predIdx === trueIdx) correct++;
      foldCm[trueIdx][predIdx]++;
      confusionMatrix[trueIdx][predIdx]++;
      logLossSum += -Math.log(Math.max(1e-7, probs[trueIdx]));

      const predSuit = predictRidge(unitScorer, item.features.slice(TRIAGE_FEATURE_NAMES.length));
      const err = predSuit - item.suitabilityTarget;
      sqErrSum += err * err;
    }

    const f1s = CLASSES.map((_, c) => {
      const tp = foldCm[c][c];
      const fp = foldCm.reduce((s, r, rIdx) => s + (rIdx !== c ? r[c] : 0), 0);
      const fn = foldCm[c].reduce((s, v, cIdx) => s + (cIdx !== c ? v : 0), 0);
      const denom = 2 * tp + fp + fn;
      return denom === 0 ? 1 : (2 * tp) / denom;
    });
    const d1Total = foldCm[0].reduce((a, b) => a + b, 0);
    const d1Recall = d1Total === 0 ? 1 : foldCm[0][0] / d1Total;

    folds.push({
      fold: f + 1,
      trainSize: train.length,
      valSize: val.length,
      accuracy: Number((correct / val.length).toFixed(4)),
      macroF1: Number((f1s.reduce((a, b) => a + b, 0) / 3).toFixed(4)),
      d1Recall: Number(d1Recall.toFixed(4)),
      logLoss: Number((logLossSum / val.length).toFixed(4)),
      suitabilityRmse: Number(Math.sqrt(sqErrSum / val.length).toFixed(2))
    });
  }

  const avg = (arr: number[]) =>
    Number((arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(4));
  const meanAcc = avg(folds.map((x) => x.accuracy));
  const stdAcc = Number(
    Math.sqrt(
      folds.reduce((s, x) => s + (x.accuracy - meanAcc) ** 2, 0) / folds.length
    ).toFixed(4)
  );

  // Fit final model on full CV-validated corpus
  const finalTriage = trainSoftmax(
    corpus.map((s) => s.features.slice(0, TRIAGE_FEATURE_NAMES.length)),
    corpus.map((s) => s.label)
  );
  const finalUnitScorer = trainRidgeRegressor(
    corpus.map((s) => s.features.slice(TRIAGE_FEATURE_NAMES.length)),
    corpus.map((s) => s.suitabilityTarget)
  );

  return {
    trainedAt: Date.now(),
    cv: {
      k,
      totalSamples: corpus.length,
      meanAccuracy: meanAcc,
      stdAccuracy: stdAcc,
      meanMacroF1: avg(folds.map((x) => x.macroF1)),
      meanD1Recall: avg(folds.map((x) => x.d1Recall)),
      meanLogLoss: avg(folds.map((x) => x.logLoss)),
      meanSuitabilityRmse: Number(
        (folds.reduce((s, x) => s + x.suitabilityRmse, 0) / folds.length).toFixed(2)
      ),
      confusionMatrix,
      folds
    },
    triageClassifier: finalTriage,
    unitScorer: finalUnitScorer,
    featureNames: TRIAGE_FEATURE_NAMES,
    unitFeatureNames: UNIT_FEATURE_NAMES
  };
}

export function extractIncidentFeatures(
  incident: AppIncident,
  answers: TriageAnswers,
  hazards: HazardFlags,
  waitMinutes: number
): number[] {
  return [
    Math.max(0, Math.min(1, incident.score / 100)),
    incident.userResponse === 'HELP' ? 1 : 0,
    incident.userResponse === 'NO_RESPONSE' ? 1 : 0,
    incident.state === 'ESCALATED' ? 1 : 0,
    incident.locationAccuracyMeters !== null
      ? Math.min(1, incident.locationAccuracyMeters / 200)
      : 1,
    Math.min(1, Math.max(0, waitMinutes) / 10),
    answers.heavyBleeding === 'yes' || answers.chestInjury === 'yes' ? 1 : 0,
    answers.headNeckBackInjury === 'yes' || hazards.entrapment ? 1 : 0,
    answers.conscious === 'no' || answers.breathingNormally === 'no' ? 1 : 0
  ];
}

export function predictIncidentWithML(
  model: TrainedDispatchMLModel,
  incident: AppIncident,
  answers: TriageAnswers,
  hazards: HazardFlags,
  waitMinutes: number
): MLIncidentPrediction {
  const feats = extractIncidentFeatures(incident, answers, hazards, waitMinutes);
  const probs = predictSoftmaxProbs(model.triageClassifier, feats);
  const bestIdx = probs.indexOf(Math.max(...probs));
  const predictedLevel = CLASSES[bestIdx];

  // Extract top feature contributions for explainability
  const weightsForPred = model.triageClassifier.weights[bestIdx];
  const stdFeats = transformRow(feats, model.triageClassifier.stats);
  const contribs = TRIAGE_FEATURE_NAMES.map((name, idx) => ({
    name,
    contrib: weightsForPred[idx + 1] * stdFeats[idx],
    raw: feats[idx]
  }))
    .filter((c) => c.contrib > 0.05)
    .sort((a, b) => b.contrib - a.contrib)
    .slice(0, 3)
    .map((c) => `${c.name}=${c.raw.toFixed(2)} (+${c.contrib.toFixed(2)})`);

  return {
    predictedLevel,
    probabilities: {
      D1: Number(probs[0].toFixed(3)),
      D2: Number(probs[1].toFixed(3)),
      D3: Number(probs[2].toFixed(3))
    },
    confidence: Number(probs[bestIdx].toFixed(3)),
    topDrivers: contribs.length ? contribs : ['Baseline prior weights']
  };
}

export function scoreUnitWithML(
  model: TrainedDispatchMLModel,
  unit: DispatchUnit,
  level: DispatchLevel,
  route: RouteEstimate,
  sameZoneAvailableCount: number,
  closureHit: boolean,
  nowMs: number
): MLUnitScore {
  const gpsAgeNorm = Math.min(
    2,
    Math.max(0, Math.round((nowMs - unit.locationUpdatedAt) / 1000)) / FRESH_LOCATION_MAX_SECONDS
  );
  const alsForD1 = level === 'D1' && unit.type === 'AMBULANCE_ALS' ? 1 : 0;
  const overQual = level === 'D2' && unit.type === 'AMBULANCE_ALS' ? 1 : 0;
  const feats = [
    route.etaMinutes,
    route.distanceKm,
    gpsAgeNorm,
    sameZoneAvailableCount,
    alsForD1,
    overQual,
    closureHit ? 1 : 0
  ];
  const suitabilityScore = predictRidge(model.unitScorer, feats);
  const drivers: string[] = [
    `ML suitability ${suitabilityScore.toFixed(1)}/100 (5-fold CV RMSE ±${model.cv.meanSuitabilityRmse})`,
    `ETA ${route.etaMinutes.toFixed(1)} min, ${sameZoneAvailableCount} backup unit(s) in zone`
  ];
  if (alsForD1) drivers.push('ALS capability matches D1 critical feature weight.');
  if (overQual) drivers.push('ALS reserved-for-D1 over-qualification penalty applied.');
  return { suitabilityScore, drivers };
}

export interface MLAutoDispatchPlanItem {
  incidentId: string;
  action: 'DISPATCH' | 'SKIP';
  effectiveLevel: DispatchLevel;
  mlPrediction: MLIncidentPrediction;
  unitIds: string[];
  hospitalId: string | null;
  topUnitSuitability: number | null;
  reason: string;
}

/**
 * Evaluates awaiting incidents with the K-fold CV ML model + hard safety guardrails
 * and produces atomic dispatch decisions (only for confirmed non-duplicate, in-area,
 * fresh-GPS D1/D2 incidents with available fresh units).
 */
export function planMlAutoDispatch(
  model: TrainedDispatchMLModel,
  incidents: AppIncident[],
  dispatchStates: Record<string, IncidentDispatchState>,
  units: DispatchUnit[],
  hospitals: Hospital[],
  closures: RoadClosure[],
  nowMs: number,
  trafficFactor = 1.0,
  weatherFactor = 1.0
): MLAutoDispatchPlanItem[] {
  const claimedUnits = new Set<string>();
  const plans: MLAutoDispatchPlanItem[] = [];

  // Order by ML P(D1) + wait time descending
  const candidates = incidents
    .filter((inc) => dispatchStates[inc.incidentId]?.status === 'AWAITING_CONFIRMATION')
    .map((inc) => {
      const ds = dispatchStates[inc.incidentId];
      const waitMin = Math.max(0, (nowMs - inc.eventTimestamp) / 60_000);
      const mlPred = predictIncidentWithML(model, inc, ds.triageAnswers, ds.hazards, waitMin);
      const ruleTriage = evaluateTriage(inc, ds.triageAnswers, ds.hazards);
      // Safety floor: ML never downgrades a rule-based D1 or clinical override
      const rank: Record<DispatchLevel, number> = { D1: 3, D2: 2, D3: 1 };
      const effectiveLevel =
        rank[ruleTriage.level] >= rank[mlPred.predictedLevel]
          ? ruleTriage.level
          : mlPred.predictedLevel;
      return { inc, ds, mlPred, ruleTriage, effectiveLevel, waitMin };
    })
    .sort((a, b) => {
      const r: Record<DispatchLevel, number> = { D1: 3, D2: 2, D3: 1 };
      if (r[b.effectiveLevel] !== r[a.effectiveLevel]) {
        return r[b.effectiveLevel] - r[a.effectiveLevel];
      }
      return b.mlPred.probabilities.D1 - a.mlPred.probabilities.D1;
    });

  for (const item of candidates) {
    const { inc, ds, mlPred, ruleTriage, effectiveLevel } = item;

    if (inc.latitude === null || inc.longitude === null) {
      plans.push({
        incidentId: inc.incidentId,
        action: 'SKIP',
        effectiveLevel,
        mlPrediction: mlPred,
        unitIds: [],
        hospitalId: null,
        topUnitSuitability: null,
        reason: 'Skipped auto-dispatch: missing GPS coordinates (requires manual call).'
      });
      continue;
    }

    if (!isWithinServiceArea(inc.latitude, inc.longitude)) {
      plans.push({
        incidentId: inc.incidentId,
        action: 'SKIP',
        effectiveLevel,
        mlPrediction: mlPred,
        unitIds: [],
        hospitalId: null,
        topUnitSuitability: null,
        reason: 'Skipped auto-dispatch: outside Bengaluru service area.'
      });
      continue;
    }

    if ((ds.potentialDuplicateIds?.length ?? 0) > 0 && !ds.duplicateOf) {
      plans.push({
        incidentId: inc.incidentId,
        action: 'SKIP',
        effectiveLevel,
        mlPrediction: mlPred,
        unitIds: [],
        hospitalId: null,
        topUnitSuitability: null,
        reason: `Skipped auto-dispatch: potential duplicate of ${ds.potentialDuplicateIds!.join(', ')} (needs human merge confirmation).`
      });
      continue;
    }

    if (effectiveLevel === 'D3' && !ruleTriage.needsFireRescue) {
      plans.push({
        incidentId: inc.incidentId,
        action: 'SKIP',
        effectiveLevel,
        mlPrediction: mlPred,
        unitIds: [],
        hospitalId: null,
        topUnitSuitability: null,
        reason: `D3 Monitor (ML P(D3)=${(mlPred.probabilities.D3 * 100).toFixed(0)}%) — watch only.`
      });
      continue;
    }

    const availablePool = units.filter((u) => !claimedUnits.has(u.unitId));
    const rec = buildSingleIncidentRecommendation(
      inc,
      { ...ruleTriage, level: effectiveLevel },
      availablePool,
      hospitals,
      incidents,
      closures,
      nowMs,
      trafficFactor,
      weatherFactor
    );

    if (rec.units.length === 0) {
      plans.push({
        incidentId: inc.incidentId,
        action: 'SKIP',
        effectiveLevel,
        mlPrediction: mlPred,
        unitIds: [],
        hospitalId: null,
        topUnitSuitability: null,
        reason: 'Skipped auto-dispatch: no available fresh units left in fleet.'
      });
      continue;
    }

    const scored = rec.units.map((uRec) => {
      const sameZoneCount = availablePool.filter(
        (o) =>
          o.status === 'available' &&
          o.homeZone === uRec.unit.homeZone &&
          o.type === uRec.unit.type &&
          o.unitId !== uRec.unit.unitId
      ).length;
      const closureHit = Boolean(uRec.route.note?.includes('Detour'));
      const mlScore = scoreUnitWithML(
        model,
        uRec.unit,
        effectiveLevel,
        uRec.route,
        sameZoneCount,
        closureHit,
        nowMs
      );
      return { uRec, mlScore };
    });

    const chosenIds = scored.map((s) => s.uRec.unit.unitId);
    chosenIds.forEach((id) => claimedUnits.add(id));
    const topSuitability = scored[0]?.mlScore.suitabilityScore ?? null;

    plans.push({
      incidentId: inc.incidentId,
      action: 'DISPATCH',
      effectiveLevel,
      mlPrediction: mlPred,
      unitIds: chosenIds,
      hospitalId: rec.hospital?.hospital.hospitalId ?? null,
      topUnitSuitability: topSuitability,
      reason: `ML Auto-Dispatch (${model.cv.k}-fold CV): predicted ${mlPred.predictedLevel} (conf ${(mlPred.confidence * 100).toFixed(0)}%, P(D1)=${(mlPred.probabilities.D1 * 100).toFixed(0)}%), unit score ${topSuitability ?? '—'}/100.`
    });
  }

  return plans;
}
