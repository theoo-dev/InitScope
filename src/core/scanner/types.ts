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
import type { ScanReport, ScanReportProject, ScanReportSource } from '../domain/index.js';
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

export type ScanProgressStageId =
  'discover' | 'fingerprint' | 'parse' | 'environment' | 'cross_validation' | 'report';

export type ScanProgressStatus = 'started' | 'completed' | 'skipped';

export interface ScanProgressEvent {
  readonly stage: ScanProgressStageId;
  readonly step: number;
  readonly totalSteps: number;
  readonly label: string;
  readonly status: ScanProgressStatus;
}

export type ScanProgressCallback = (event: ScanProgressEvent) => void;

/**
 * Raised when a repository scan is cancelled cooperatively via `AbortSignal`.
 */
export class ScanCancelledError extends Error {
  constructor(message = 'Repository scan was cancelled.', options?: { readonly cause?: unknown }) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'ScanCancelledError';
  }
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
  /** Optional source provenance metadata recorded in canonical report schema 1.1. */
  readonly source?: ScanReportSource;
  /** Optional explicit project metadata (prevents exposing temp extraction dir names for remote scans). */
  readonly projectOverride?: ScanReportProject;
  /** Optional observer for real pipeline stage transitions (independent of terminal UI). */
  readonly onProgress?: ScanProgressCallback;
  /** Optional cancellation signal checked cooperatively across scan stages. */
  readonly signal?: AbortSignal;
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
