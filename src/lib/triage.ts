import type {
  AppIncident,
  DispatchLevel,
  HazardFlags,
  HospitalCapability,
  TriageAnswers
} from '../types/domain';

export interface TriageResult {
  level: DispatchLevel;
  levelSource: 'SENSOR' | 'TRIAGE_ANSWERS';
  requiredCapabilities: HospitalCapability[];
  needsAdvancedAmbulance: boolean;
  needsPolice: boolean;
  needsFireRescue: boolean;
  needsVolunteer: boolean;
  needsVerificationCall: boolean;
  reasons: string[];
  demoRuleNotice: string;
}

export const EMPTY_TRIAGE_ANSWERS: TriageAnswers = {
  conscious: 'unknown',
  breathingNormally: 'unknown',
  heavyBleeding: 'unknown',
  headNeckBackInjury: 'unknown',
  chestInjury: 'unknown',
  limbFracture: 'unknown',
  trapped: 'unknown',
  patientCount: 'unknown'
};

function levelRank(level: DispatchLevel): number {
  if (level === 'D1') return 3;
  if (level === 'D2') return 2;
  return 1;
}

function moreUrgent(a: DispatchLevel, b: DispatchLevel): DispatchLevel {
  return levelRank(a) >= levelRank(b) ? a : b;
}

/**
 * Pure triage evaluator combining the sensor Triage table and
 * patient-case priority routing overrides (demo rules pending medical review).
 * Unknown answers never lower priority.
 */
export function evaluateTriage(
  incident: AppIncident,
  answers: TriageAnswers,
  hazards: HazardFlags
): TriageResult {
  const reasons: string[] = [];
  const capabilities = new Set<HospitalCapability>();

  // Base sensor triage table
  let sensorLevel: DispatchLevel;
  if (
    incident.userResponse === 'HELP' ||
    (incident.userResponse === 'NO_RESPONSE' && incident.score >= 80)
  ) {
    sensorLevel = 'D1';
    reasons.push(
      incident.userResponse === 'HELP'
        ? `User requested HELP (sensor score ${incident.score}/100).`
        : `No user response with high sensor score (${incident.score}/100 ≥ 80).`
    );
  } else if (incident.state === 'ESCALATED' || incident.score >= 50) {
    sensorLevel = 'D2';
    reasons.push(
      `Escalated or moderate-confidence sensor report (score ${incident.score}/100, response: ${incident.userResponse}).`
    );
  } else {
    sensorLevel = 'D3';
    reasons.push(
      `Limited sensor evidence without escalation (score ${incident.score}/100, response: ${incident.userResponse}).`
    );
  }

  let hasSpecificClinicalFinding = false;
  let clinicalLevel: DispatchLevel | null = null;

  const isUnresponsiveOrBadBreathing =
    answers.conscious === 'no' || answers.breathingNormally === 'no';
  const hasBleedingOrChest =
    answers.heavyBleeding === 'yes' || answers.chestInjury === 'yes';
  const hasHeadOrSpine = answers.headNeckBackInjury === 'yes';
  const hasFracture = answers.limbFracture === 'yes';

  if (isUnresponsiveOrBadBreathing) {
    hasSpecificClinicalFinding = true;
    clinicalLevel = moreUrgent(clinicalLevel ?? 'D1', 'D1');
    capabilities.add('resuscitate');
    reasons.push('Patient not breathing normally or unresponsive → D1, resuscitation capability.');
  }
  if (hasBleedingOrChest) {
    hasSpecificClinicalFinding = true;
    clinicalLevel = moreUrgent(clinicalLevel ?? 'D1', 'D1');
    capabilities.add('surgery');
    capabilities.add('blood');
    capabilities.add('icu');
    reasons.push('Heavy bleeding or chest injury reported → D1, surgery, blood, and ICU.');
  }
  if (hasHeadOrSpine) {
    hasSpecificClinicalFinding = true;
    clinicalLevel = moreUrgent(clinicalLevel ?? 'D1', 'D1');
    capabilities.add('ct');
    capabilities.add('neurosurgery');
    reasons.push('Head, neck, or spine injury suspected → D1, CT and neurosurgery.');
  }
  if (hasFracture) {
    hasSpecificClinicalFinding = true;
    clinicalLevel = moreUrgent(clinicalLevel ?? 'D2', 'D2');
    capabilities.add('orthopaedics');
    reasons.push('Limb fracture reported → minimum D2, orthopaedics.');
  }

  const allExplicitlyNo =
    answers.conscious === 'yes' &&
    answers.breathingNormally === 'yes' &&
    answers.heavyBleeding === 'no' &&
    answers.headNeckBackInjury === 'no' &&
    answers.chestInjury === 'no' &&
    answers.limbFracture === 'no' &&
    answers.trapped === 'no';

  let finalLevel: DispatchLevel = sensorLevel;
  let levelSource: 'SENSOR' | 'TRIAGE_ANSWERS' = 'SENSOR';

  if (hasSpecificClinicalFinding && clinicalLevel) {
    // Unknown answers never lower priority; clinical findings can escalate above sensor level.
    finalLevel = moreUrgent(sensorLevel, clinicalLevel);
    levelSource = 'TRIAGE_ANSWERS';
  } else if (allExplicitlyNo) {
    // Only downgrade to D3 after complete assessment with no unknown critical fields.
    finalLevel = 'D3';
    levelSource = 'TRIAGE_ANSWERS';
    capabilities.add('generalEmergency');
    reasons.push('All critical triage checks assessed negative → D3 minor injuries after assessment.');
  } else {
    // Unknown (sensor alert only or partial answers): keep sensor level & require trauma-capable hospital.
    capabilities.add('generalEmergency');
    if (sensorLevel === 'D1') {
      capabilities.add('resuscitate');
      capabilities.add('surgery');
      capabilities.add('icu');
    }
    reasons.push('Unknown triage fields do not lower priority; keeping sensor-based dispatch level.');
  }

  const needsFireRescue = hazards.fire || hazards.entrapment || hazards.hazard || answers.trapped === 'yes';
  if (needsFireRescue) {
    reasons.push('Fire, entrapment, or hazard flagged → add fire/rescue unit.');
  }

  return {
    level: finalLevel,
    levelSource,
    requiredCapabilities: Array.from(capabilities),
    needsAdvancedAmbulance: finalLevel === 'D1',
    needsPolice: finalLevel === 'D1',
    needsFireRescue,
    needsVolunteer: finalLevel === 'D1',
    needsVerificationCall: finalLevel === 'D2',
    reasons,
    demoRuleNotice: 'Demo triage rules — pending medical review.'
  };
}
