import type { DiscoveryDiagnostic, DiscoveryTruncationReason } from '../discovery/index.js';
import type { FindingConfidence, FingerprintSignal, ProfileId } from '../domain/index.js';

export const FINGERPRINT_ECOSYSTEMS = ['node', 'php', 'java', 'docker', 'generic'] as const;

export type FingerprintEcosystem = (typeof FINGERPRINT_ECOSYSTEMS)[number];

export const PRIMARY_ECOSYSTEMS = ['node', 'php', 'java'] as const;

export type PrimaryEcosystem = (typeof PRIMARY_ECOSYSTEMS)[number];

export const EVIDENCE_STRENGTHS = ['strong', 'moderate', 'weak'] as const;

export type EvidenceStrength = (typeof EVIDENCE_STRENGTHS)[number];

export const REPOSITORY_PROJECT_TYPES = [
  'application',
  'library',
  'full-stack',
  'unknown',
] as const;

export type RepositoryProjectType = (typeof REPOSITORY_PROJECT_TYPES)[number];

export interface ProjectClassification {
  readonly projectType: RepositoryProjectType;
  readonly confidence: FindingConfidence;
  readonly ambiguous: boolean;
  readonly reasons: readonly string[];
}

export type ConcreteProfileId = Exclude<ProfileId, 'auto'>;

export interface RepositoryFingerprintSignal extends FingerprintSignal {
  /** Stable deterministic ID: `${ecosystem}:${kind}:${value}:${source}`. */
  readonly id: string;
  readonly ecosystem: FingerprintEcosystem;
  readonly strength: EvidenceStrength;
  readonly explanation: string;
}

export interface EcosystemEvidenceSummary {
  readonly ecosystem: PrimaryEcosystem;
  readonly detected: boolean;
  readonly ambiguous: boolean;
  readonly confidence: FindingConfidence;
  readonly strongSignalCount: number;
  readonly moderateSignalCount: number;
  readonly moderateCategoryCount: number;
  readonly weakSignalCount: number;
  readonly evidencePaths: readonly string[];
}

export interface FingerprintResult {
  readonly signals: readonly RepositoryFingerprintSignal[];
  readonly ecosystems: readonly EcosystemEvidenceSummary[];
  readonly detectedEcosystems: readonly PrimaryEcosystem[];
  readonly projectClassification: ProjectClassification;
  /** Presence-only indicator; Dockerfile/Compose relationship checks are deferred (FR-009). */
  readonly hasContainerSignals: boolean;
  readonly discoveryIncomplete: boolean;
  readonly truncatedReasons: readonly DiscoveryTruncationReason[];
  readonly discoveryDiagnostics: readonly DiscoveryDiagnostic[];
  readonly ambiguities: readonly string[];
  readonly limitations: readonly string[];
}

export type ProfileSelectionMode = 'automatic' | 'explicit';

export interface ProfileSelectionOptions {
  readonly requestedProfile?: ProfileId;
}

export interface ProfileSelectionResult {
  readonly mode: ProfileSelectionMode;
  readonly requestedProfile: ProfileId;
  readonly primaryProfile: ConcreteProfileId;
  readonly selectedProfiles: readonly ConcreteProfileId[];
  readonly detectedEcosystems: readonly PrimaryEcosystem[];
  readonly confidence: FindingConfidence;
  readonly explanation: string;
  readonly reasons: readonly string[];
  readonly ambiguities: readonly string[];
}
