import type { FindingCategory } from './rules.js';
import type { FindingConfidence } from './findings.js';

export const PROFILE_IDS = [
  'auto',
  'node',
  'php',
  'java',
  'full-stack',
  'library',
  'generic',
] as const;

export type ProfileId = (typeof PROFILE_IDS)[number];

export interface Profile {
  readonly id: ProfileId;
  readonly name: string;
  readonly description: string;
  readonly categories: readonly FindingCategory[];
}

export interface RepositoryIdentity {
  readonly name: string;
  /** Internal-only absolute local path. Never serialize into ScanReportProject. */
  readonly rootPath?: string;
  readonly remoteUrl?: string;
  readonly branch?: string;
  readonly commit?: string;
}

export interface FileInventoryItem {
  readonly path: string;
  readonly extension: string;
  readonly sizeBytes: number;
  readonly isSymlink: boolean;
}

export type FingerprintSignalKind =
  | 'manifest'
  | 'lockfile'
  | 'runtime_declaration'
  | 'framework_marker'
  | 'build_file'
  | 'wrapper'
  | 'documentation'
  | 'container_file'
  | 'source_file'
  | 'directory_structure'
  | 'config_file';

export interface FingerprintSignal {
  readonly kind: FingerprintSignalKind;
  readonly value: string;
  readonly source: string;
  readonly confidence: FindingConfidence;
  readonly notes?: string;
}

export interface ScanContext {
  readonly repository: RepositoryIdentity;
  readonly files: readonly FileInventoryItem[];
  readonly signals: readonly FingerprintSignal[];
  readonly selectedProfiles: readonly ProfileId[];
  readonly timestamp: string;
  readonly toolVersion: string;
  readonly ruleSetVersion: string;
}

export function normalizeProfiles(profiles: readonly ProfileId[]): ProfileId[] {
  const unique = new Set<ProfileId>(profiles);
  return PROFILE_IDS.filter((id) => unique.has(id));
}
