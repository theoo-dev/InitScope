import type { DiscoveryFsAdapter } from '../discovery/index.js';
import type {
  DocumentationEvaluationOptions,
  DocumentationEvaluationResult,
} from '../documentation/index.js';
import type { Finding, Rule } from '../domain/index.js';
import type {
  EnvironmentEvaluationOptions,
  EnvironmentEvaluationResult,
} from '../environment/index.js';

export interface ConfigurationLimits {
  readonly maxFindings: number;
  readonly maxDiagnostics: number;
  readonly maxDeclarationsPerProject: number;
}

/**
 * Conservative internal resource bounds protecting memory and runtime during cross-validation.
 */
export const DEFAULT_CONFIGURATION_LIMITS: ConfigurationLimits = Object.freeze({
  maxFindings: 500,
  maxDiagnostics: 500,
  maxDeclarationsPerProject: 100,
});

export function validateConfigurationLimits(
  overrides?: Partial<ConfigurationLimits>,
): ConfigurationLimits {
  const merged: ConfigurationLimits = Object.freeze({
    maxFindings: overrides?.maxFindings ?? DEFAULT_CONFIGURATION_LIMITS.maxFindings,
    maxDiagnostics: overrides?.maxDiagnostics ?? DEFAULT_CONFIGURATION_LIMITS.maxDiagnostics,
    maxDeclarationsPerProject:
      overrides?.maxDeclarationsPerProject ??
      DEFAULT_CONFIGURATION_LIMITS.maxDeclarationsPerProject,
  });

  for (const [key, value] of Object.entries(merged) as Array<[keyof ConfigurationLimits, number]>) {
    if (!Number.isInteger(value) || value < 0 || (key !== 'maxDiagnostics' && value === 0)) {
      throw new RangeError(`Invalid configuration limit "${key}": ${value}.`);
    }
  }

  return merged;
}

export type ConfigurationTruncationReason = 'max_findings' | 'max_declarations_per_project';

export type ConfigurationDiagnosticCode =
  | 'DISCOVERY_INCOMPLETE'
  | 'METADATA_INCOMPLETE'
  | 'UNSUPPORTED_VERSION_SYNTAX'
  | 'UNRESOLVED_DECLARATION'
  | 'UNSUPPORTED_PACKAGE_MANAGER'
  | 'AMBIGUOUS_PROJECT_SCOPE'
  | 'LIMIT_REACHED';

export interface ConfigurationDiagnostic {
  readonly code: ConfigurationDiagnosticCode;
  readonly message: string;
  readonly source?: string;
  readonly line?: number;
}

export interface ConfigurationCrossValidationOptions {
  /** Precomputed Phase 7 documentation result to reuse without re-reading Markdown files. */
  readonly documentationResult?: DocumentationEvaluationResult;
  /** Precomputed Phase 6 environment result to reuse without re-scanning source files. */
  readonly environmentResult?: EnvironmentEvaluationResult;
  /** Include Phase 7 documentation consistency evaluation/findings. Default: true. */
  readonly includeDocumentation?: boolean;
  /** Include Phase 6 environment consistency evaluation/findings. Default: true. */
  readonly includeEnvironment?: boolean;
  readonly documentationOptions?: DocumentationEvaluationOptions;
  readonly environmentOptions?: EnvironmentEvaluationOptions;
  readonly limits?: Partial<ConfigurationLimits>;
  /** Forwarded solely to Phase 6/7 safe readers when precomputed results are omitted. */
  readonly fs?: DiscoveryFsAdapter;
}

export interface ConfigurationStats {
  readonly nodeProjectsChecked: number;
  readonly phpProjectsChecked: number;
  readonly javaProjectsChecked: number;
  readonly runtimeFindingsCount: number;
  readonly configurationFindingsCount: number;
  readonly documentationFindingsReused: number;
  readonly environmentFindingsReused: number;
  readonly findingsEmitted: number;
  readonly findingsSuppressed: number;
  readonly diagnosticsRecorded: number;
  readonly diagnosticsSuppressed: number;
}

export interface ConfigurationCrossValidationResult {
  readonly rules: readonly Rule[];
  readonly findings: readonly Finding[];
  readonly documentationResult?: DocumentationEvaluationResult;
  readonly environmentResult?: EnvironmentEvaluationResult;
  readonly limits: ConfigurationLimits;
  readonly stats: ConfigurationStats;
  readonly truncated: boolean;
  readonly truncatedReasons: readonly ConfigurationTruncationReason[];
  readonly diagnostics: readonly ConfigurationDiagnostic[];
  readonly limitations: readonly string[];
}
