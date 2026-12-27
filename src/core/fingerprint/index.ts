export {
  EVIDENCE_STRENGTHS,
  FINGERPRINT_ECOSYSTEMS,
  PRIMARY_ECOSYSTEMS,
  REPOSITORY_PROJECT_TYPES,
  type ConcreteProfileId,
  type EcosystemEvidenceSummary,
  type EvidenceStrength,
  type FingerprintEcosystem,
  type FingerprintResult,
  type PrimaryEcosystem,
  type ProfileSelectionMode,
  type ProfileSelectionOptions,
  type ProfileSelectionResult,
  type ProjectClassification,
  type RepositoryFingerprintSignal,
  type RepositoryProjectType,
} from './types.js';

export { getProfileDefinition, isProfileId, listProfiles } from './profiles.js';

export { fingerprintRepository } from './detector.js';

export { selectProfiles } from './selector.js';
