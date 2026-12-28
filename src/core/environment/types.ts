import type { DiscoveryFsAdapter } from '../discovery/index.js';
import type { Finding, Rule } from '../domain/index.js';
import type { RepositoryMetadataResult } from '../../parsers/index.js';

export const ENVIRONMENT_SOURCE_LANGUAGES = ['javascript', 'typescript', 'php', 'java'] as const;

export type EnvironmentSourceLanguage = (typeof ENVIRONMENT_SOURCE_LANGUAGES)[number];

export const STATIC_ENVIRONMENT_ACCESS_PATTERNS = [
  'js_process_env_dot',
  'js_process_env_bracket',
  'php_getenv',
  'php_superglobal_env',
  'php_superglobal_server',
  'java_system_getenv',
] as const;

export type StaticEnvironmentAccessPattern = (typeof STATIC_ENVIRONMENT_ACCESS_PATTERNS)[number];

export const DYNAMIC_ENVIRONMENT_ACCESS_PATTERNS = [
  'js_process_env_dynamic',
  'php_getenv_dynamic',
  'php_superglobal_env_dynamic',
  'php_superglobal_server_dynamic',
  'java_system_getenv_dynamic',
  'java_system_getenv_map',
] as const;

export type DynamicEnvironmentAccessPattern = (typeof DYNAMIC_ENVIRONMENT_ACCESS_PATTERNS)[number];

export type EnvironmentAccessPattern =
  StaticEnvironmentAccessPattern | DynamicEnvironmentAccessPattern;

/** Static environment-variable reference extracted from source (no source snippet or value). */
export interface StaticEnvironmentReference {
  readonly name: string;
  readonly file: string;
  readonly line: number;
  readonly language: EnvironmentSourceLanguage;
  readonly pattern: StaticEnvironmentAccessPattern;
}

/** Dynamic or whole-map environment access observation (no expression text or guessed name). */
export interface DynamicEnvironmentAccess {
  readonly file: string;
  readonly line: number;
  readonly language: EnvironmentSourceLanguage;
  readonly pattern: DynamicEnvironmentAccessPattern;
}

export type ExampleEnvFileKind = 'example' | 'sample' | 'template';

/** Example env variable declaration (name and location only — values are never retained). */
export interface ExampleEnvDeclaration {
  readonly name: string;
  readonly file: string;
  readonly line: number;
}

export interface ExampleEnvFileRecord {
  readonly file: string;
  readonly directory: string;
  readonly kind: ExampleEnvFileKind;
  readonly variableNames: readonly string[];
  readonly declarations: readonly ExampleEnvDeclaration[];
  readonly duplicateNames: readonly string[];
  readonly malformedLineCount: number;
}

export interface EnvironmentLimits {
  readonly maxSourceFiles: number;
  readonly maxExampleFiles: number;
  readonly maxFileSizeBytes: number;
  readonly maxAggregateBytes: number;
  readonly maxReferences: number;
  readonly maxDistinctVariables: number;
  readonly maxFindings: number;
  readonly maxDiagnostics: number;
}

/**
 * Conservative resource limits protecting memory and scan duration on large repositories.
 */
export const DEFAULT_ENVIRONMENT_LIMITS: EnvironmentLimits = Object.freeze({
  maxSourceFiles: 500,
  maxExampleFiles: 25,
  maxFileSizeBytes: 524_288,
  maxAggregateBytes: 8_388_608,
  maxReferences: 5_000,
  maxDistinctVariables: 1_000,
  maxFindings: 500,
  maxDiagnostics: 500,
});

export function validateEnvironmentLimits(
  overrides?: Partial<EnvironmentLimits>,
): EnvironmentLimits {
  const merged: EnvironmentLimits = Object.freeze({
    maxSourceFiles: overrides?.maxSourceFiles ?? DEFAULT_ENVIRONMENT_LIMITS.maxSourceFiles,
    maxExampleFiles: overrides?.maxExampleFiles ?? DEFAULT_ENVIRONMENT_LIMITS.maxExampleFiles,
    maxFileSizeBytes: overrides?.maxFileSizeBytes ?? DEFAULT_ENVIRONMENT_LIMITS.maxFileSizeBytes,
    maxAggregateBytes: overrides?.maxAggregateBytes ?? DEFAULT_ENVIRONMENT_LIMITS.maxAggregateBytes,
    maxReferences: overrides?.maxReferences ?? DEFAULT_ENVIRONMENT_LIMITS.maxReferences,
    maxDistinctVariables:
      overrides?.maxDistinctVariables ?? DEFAULT_ENVIRONMENT_LIMITS.maxDistinctVariables,
    maxFindings: overrides?.maxFindings ?? DEFAULT_ENVIRONMENT_LIMITS.maxFindings,
    maxDiagnostics: overrides?.maxDiagnostics ?? DEFAULT_ENVIRONMENT_LIMITS.maxDiagnostics,
  });

  for (const [key, value] of Object.entries(merged) as Array<[keyof EnvironmentLimits, number]>) {
    if (!Number.isInteger(value) || value < 0 || (key !== 'maxDiagnostics' && value === 0)) {
      throw new RangeError(`Invalid environment limit "${key}": ${value}.`);
    }
  }

  return merged;
}

export type EnvironmentTruncationReason =
  | 'max_source_files'
  | 'max_example_files'
  | 'max_aggregate_bytes'
  | 'max_references'
  | 'max_distinct_variables'
  | 'max_findings';

export type EnvironmentDiagnosticCode =
  | 'SAFE_READ_FAILED'
  | 'MALFORMED_EXAMPLE_LINE'
  | 'DUPLICATE_EXAMPLE_VARIABLE'
  | 'INVALID_REQUIRED_VARIABLE'
  | 'LIMIT_REACHED'
  | 'AMBIGUOUS_PROJECT_ASSOCIATION';

export interface EnvironmentDiagnostic {
  readonly code: EnvironmentDiagnosticCode;
  readonly message: string;
  readonly file?: string;
  readonly line?: number;
}

export interface EnvironmentProjectScope {
  readonly id: string;
  readonly directory: string;
  readonly exampleFiles: readonly string[];
  readonly sourceFiles: readonly string[];
  readonly declaredVariables: readonly string[];
  readonly referencedVariables: readonly string[];
  readonly dynamicAccessCount: number;
  readonly explicitRequiredVariables: readonly string[];
}

export interface EnvironmentEvaluationOptions {
  /** Optional Phase 5 parsed repository metadata used to derive project/subproject scopes. */
  readonly metadata?: RepositoryMetadataResult;
  /**
   * Explicitly required environment variable names supplied by callers (future Phase 9 config seam).
   * Phase 6 does not discover or parse `initscope.config.json`.
   */
  readonly requiredVariables?: readonly string[];
  /** Enable ENV002 (documented variables appearing unused across static patterns). Default: true. */
  readonly checkUnusedExampleVariables?: boolean;
  /** Enable ENV003 (dynamic / whole-map access observations). Default: true. */
  readonly checkDynamicAccess?: boolean;
  readonly limits?: Partial<EnvironmentLimits>;
  /** Forwarded solely to Phase 3 `readRepositoryTextFile`. */
  readonly fs?: DiscoveryFsAdapter;
}

export interface EnvironmentEvaluationStats {
  readonly exampleFilesConsidered: number;
  readonly exampleFilesParsed: number;
  readonly sourceFilesConsidered: number;
  readonly sourceFilesScanned: number;
  readonly aggregateBytesRead: number;
  readonly staticReferencesFound: number;
  readonly dynamicAccessesFound: number;
  readonly distinctDeclaredVariables: number;
  readonly distinctReferencedVariables: number;
  readonly findingsEmitted: number;
  readonly findingsSuppressed: number;
  readonly diagnosticsRecorded: number;
  readonly diagnosticsSuppressed: number;
}

export interface EnvironmentEvaluationResult {
  readonly rules: readonly Rule[];
  readonly findings: readonly Finding[];
  readonly exampleFiles: readonly ExampleEnvFileRecord[];
  readonly references: readonly StaticEnvironmentReference[];
  readonly dynamicAccesses: readonly DynamicEnvironmentAccess[];
  readonly scopes: readonly EnvironmentProjectScope[];
  readonly limits: EnvironmentLimits;
  readonly stats: EnvironmentEvaluationStats;
  readonly truncated: boolean;
  readonly truncatedReasons: readonly EnvironmentTruncationReason[];
  readonly diagnostics: readonly EnvironmentDiagnostic[];
  readonly limitations: readonly string[];
}
