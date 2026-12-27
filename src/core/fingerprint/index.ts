export {
  EVIDENCE_STRENGTHS,
  FINGERPRINT_ECOSYSTEMS,
  PRIMARY_ECOSYSTEMS,
  type ConcreteProfileId,
  type EcosystemEvidenceSummary,
  type EvidenceStrength,
  type FingerprintEcosystem,
  type FingerprintResult,
  type PrimaryEcosystem,
  type ProfileSelectionMode,
  type ProfileSelectionOptions,
  type ProfileSelectionResult,
  type RepositoryFingerprintSignal,
} from './types.js';

export { getProfileDefinition, isProfileId, listProfiles } from './profiles.js';

export { fingerprintRepository } from './detector.js';

export { selectProfiles } from './selector.js';
