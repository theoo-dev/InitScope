import type { ConfigurationCrossValidationOptions } from '../core/configuration/index.js';
import type { DiscoveryOptions } from '../core/discovery/index.js';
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
 * Maps repository configuration check toggles and required environment variable names into
 * Phase 8 configuration cross-validation options without duplicating evaluators.
 */
export function buildConfigurationCrossValidationOptionsFromConfig(
  configOrResolved: NormalizedRepositoryConfig | ResolvedRepositoryConfig,
  overrides: ConfigurationCrossValidationOptions = {},
): ConfigurationCrossValidationOptions {
  const config = unwrapConfig(configOrResolved);
  const envOptions = buildEnvironmentOptionsFromConfig(config, overrides.environmentOptions);

  return {
    ...overrides,
    includeDocumentation: overrides.includeDocumentation ?? config.checks.documentationConsistency,
    includeEnvironment: overrides.includeEnvironment ?? config.checks.environmentConsistency,
    environmentOptions: envOptions,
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
