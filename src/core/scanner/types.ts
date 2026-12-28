import type { CliConfigOverrides, ResolvedRepositoryConfig } from '../../config/index.js';
import type {
  ConfigurationCrossValidationResult,
  ConfigurationCrossValidationOptions,
} from '../configuration/index.js';
import type { DiscoveryFsAdapter, DiscoveryResult } from '../discovery/index.js';
import type {
  DocumentationEvaluationOptions,
  DocumentationEvaluationResult,
} from '../documentation/index.js';
import type { ScanReport } from '../domain/index.js';
import type {
  EnvironmentEvaluationOptions,
  EnvironmentEvaluationResult,
} from '../environment/index.js';
import type { FingerprintResult, ProfileSelectionResult } from '../fingerprint/index.js';
import type { ThresholdEvaluationResult } from '../reports/index.js';
import type { RepositoryMetadataResult } from '../../parsers/index.js';

export interface ScannerEvaluatorOverrides {
  readonly evaluateEnvironment?: (
    discovery: DiscoveryResult,
    options?: EnvironmentEvaluationOptions,
  ) => Promise<EnvironmentEvaluationResult>;
  readonly evaluateDocumentation?: (
    discovery: DiscoveryResult,
    metadata: RepositoryMetadataResult,
    options?: DocumentationEvaluationOptions,
  ) => Promise<DocumentationEvaluationResult>;
  readonly evaluateConfiguration?: (
    discovery: DiscoveryResult,
    metadata: RepositoryMetadataResult,
    options?: ConfigurationCrossValidationOptions,
  ) => Promise<ConfigurationCrossValidationResult>;
}

export interface RunRepositoryScanOptions {
  readonly targetPath: string;
  readonly cwd?: string;
  readonly configPath?: string;
  readonly noConfig?: boolean;
  readonly cliOverrides?: CliConfigOverrides;
  readonly toolVersion: string;
  readonly ruleSetVersion?: string;
  readonly now?: () => string;
  readonly fs?: DiscoveryFsAdapter;
  readonly caseInsensitive?: boolean;
  readonly evaluators?: ScannerEvaluatorOverrides;
}

export interface RunRepositoryScanResult {
  readonly report: ScanReport;
  readonly threshold: ThresholdEvaluationResult;
  readonly resolvedConfig: ResolvedRepositoryConfig;
  readonly discovery: DiscoveryResult;
  readonly fingerprint: FingerprintResult;
  readonly profileSelection: ProfileSelectionResult;
  readonly metadata: RepositoryMetadataResult;
  readonly environmentResult?: EnvironmentEvaluationResult;
  readonly documentationResult?: DocumentationEvaluationResult;
  readonly configurationResult?: ConfigurationCrossValidationResult;
}
