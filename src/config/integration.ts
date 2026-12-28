import type { ConfigurationCrossValidationOptions } from '../core/configuration/index.js';
import type { DiscoveryOptions } from '../core/discovery/index.js';
import {
  DEFAULT_DOCUMENTATION_LIMITS,
  type DocumentationEvaluationOptions,
} from '../core/documentation/index.js';
import {
  DEFAULT_ENVIRONMENT_LIMITS,
  type EnvironmentEvaluationOptions,
} from '../core/environment/index.js';
import type { ProfileSelectionOptions } from '../core/fingerprint/index.js';
import type {
  NormalizedChecksConfig,
  NormalizedRepositoryConfig,
  ResolvedRepositoryConfig,
} from './types.js';

function unwrapConfig(
  input: NormalizedRepositoryConfig | ResolvedRepositoryConfig,
): NormalizedRepositoryConfig {
  return 'config' in input ? input.config : input;
}

/**
 * Maps repository configuration exclusions and traversal limits into Phase 3 discovery options.
 */
export function buildDiscoveryOptionsFromConfig(
  configOrResolved: NormalizedRepositoryConfig | ResolvedRepositoryConfig,
  overrides: DiscoveryOptions = {},
): DiscoveryOptions {
  const config = unwrapConfig(configOrResolved);
  return {
    ...overrides,
    excludePatterns: overrides.excludePatterns ?? config.scan.exclude,
    limits: {
      maxFiles: config.scan.limits.maxFiles,
      maxFileSizeBytes: config.scan.limits.maxFileSizeBytes,
      maxDepth: config.scan.limits.maxDepth,
      maxDurationMs: config.scan.limits.maxDurationMs,
      ...overrides.limits,
    },
  };
}

/**
 * Maps repository configuration profile into Phase 4 profile selection options.
 */
export function buildProfileSelectionOptionsFromConfig(
  configOrResolved: NormalizedRepositoryConfig | ResolvedRepositoryConfig,
): ProfileSelectionOptions {
  const config = unwrapConfig(configOrResolved);
  return {
    requestedProfile: config.profile,
  };
}

/**
 * Maps repository configuration required environment variable names and tighter file-size caps
 * into Phase 6 environment consistency options.
 *
 * A larger `scan.limits.maxFileSizeBytes` value cannot weaken Phase 6's built-in 512 KiB
 * (`DEFAULT_ENVIRONMENT_LIMITS.maxFileSizeBytes`) safety ceiling; smaller values tighten it.
 * Explicit `overrides.limits.maxFileSizeBytes` still take precedence.
 */
export function buildEnvironmentOptionsFromConfig(
  configOrResolved: NormalizedRepositoryConfig | ResolvedRepositoryConfig,
  overrides: EnvironmentEvaluationOptions = {},
): EnvironmentEvaluationOptions {
  const config = unwrapConfig(configOrResolved);
  const configuredMaxFileBytes = Math.min(
    DEFAULT_ENVIRONMENT_LIMITS.maxFileSizeBytes,
    config.scan.limits.maxFileSizeBytes,
  );
  return {
    ...overrides,
    requiredVariables: overrides.requiredVariables ?? config.environment.required,
    limits: {
      maxFileSizeBytes: configuredMaxFileBytes,
      ...overrides.limits,
    },
  };
}

/**
 * Maps repository configuration tighter file-size caps into Phase 7 documentation options.
 *
 * A larger `scan.limits.maxFileSizeBytes` value cannot weaken Phase 7's built-in 512 KiB
 * (`DEFAULT_DOCUMENTATION_LIMITS.maxFileSizeBytes`) safety ceiling; smaller values tighten it.
 * Explicit `overrides.limits.maxFileSizeBytes` still take precedence.
 */
export function buildDocumentationOptionsFromConfig(
  configOrResolved: NormalizedRepositoryConfig | ResolvedRepositoryConfig,
  overrides: DocumentationEvaluationOptions = {},
): DocumentationEvaluationOptions {
  const config = unwrapConfig(configOrResolved);
  const configuredDocMaxFileBytes = Math.min(
    DEFAULT_DOCUMENTATION_LIMITS.maxFileSizeBytes,
    config.scan.limits.maxFileSizeBytes,
  );
  return {
    ...overrides,
    limits: {
      maxFileSizeBytes: configuredDocMaxFileBytes,
      ...overrides.limits,
    },
  };
}

/**
 * Maps repository configuration check toggles, required environment variable names, and
 * tighter per-file safety caps into Phase 8 configuration cross-validation options without
 * duplicating evaluators.
 *
 * Both Phase 6 environment (`DEFAULT_ENVIRONMENT_LIMITS.maxFileSizeBytes`) and Phase 7
 * documentation (`DEFAULT_DOCUMENTATION_LIMITS.maxFileSizeBytes`) keep their built-in
 * 512 KiB safety ceiling when `scan.limits.maxFileSizeBytes` is larger; smaller values
 * tighten both limits. Explicit `overrides` still take precedence.
 */
export function buildConfigurationCrossValidationOptionsFromConfig(
  configOrResolved: NormalizedRepositoryConfig | ResolvedRepositoryConfig,
  overrides: ConfigurationCrossValidationOptions = {},
): ConfigurationCrossValidationOptions {
  const config = unwrapConfig(configOrResolved);
  const envOptions = buildEnvironmentOptionsFromConfig(config, overrides.environmentOptions);
  const docOptions = buildDocumentationOptionsFromConfig(config, overrides.documentationOptions);

  return {
    ...overrides,
    includeDocumentation: overrides.includeDocumentation ?? config.checks.documentationConsistency,
    includeEnvironment: overrides.includeEnvironment ?? config.checks.environmentConsistency,
    environmentOptions: envOptions,
    documentationOptions: docOptions,
  };
}

/**
 * Returns the normalized enabled-check flags for orchestrators integrating Phases 6–8.
 */
export function getEnabledAnalysisChecks(
  configOrResolved: NormalizedRepositoryConfig | ResolvedRepositoryConfig,
): NormalizedChecksConfig {
  return unwrapConfig(configOrResolved).checks;
}
