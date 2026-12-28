export {
  CONFIG_FILENAME,
  ConfigError,
  DEFAULT_CONFIGURABLE_DISCOVERY_LIMITS,
  DEFAULT_REPOSITORY_CONFIG,
  FAILURE_THRESHOLDS,
  MAX_CONFIGURABLE_DISCOVERY_LIMITS,
  MAX_CONFIG_FILE_SIZE_BYTES,
  MAX_CONFIG_LIMIT_BYTES,
  SUPPORTED_CONFIG_VERSION,
  type CliConfigOverrides,
  type ConfigErrorCode,
  type ConfigErrorOptions,
  type ConfigPrecedenceTrace,
  type ConfigSourceKind,
  type ConfigValidationIssue,
  type ConfigValidationResult,
  type ConfigurableDiscoveryLimits,
  type FailureThreshold,
  type LoadRepositoryConfigOptions,
  type NormalizedChecksConfig,
  type NormalizedEnvironmentConfig,
  type NormalizedFailurePolicyConfig,
  type NormalizedRepositoryConfig,
  type NormalizedScanConfig,
  type RawChecksConfig,
  type RawEnvironmentConfig,
  type RawFailurePolicyConfig,
  type RawRepositoryConfig,
  type RawScanConfig,
  type ResolvedRepositoryConfig,
  type SettingOrigin,
} from './types.js';

export {
  CONFIG_SCHEMA_URL,
  loadConfigSchema,
  normalizeRepositoryConfig,
  validateRepositoryConfig,
} from './validation.js';

export { loadRepositoryConfig } from './loader.js';

export {
  buildConfigurationCrossValidationOptionsFromConfig,
  buildDiscoveryOptionsFromConfig,
  buildDocumentationOptionsFromConfig,
  buildEnvironmentOptionsFromConfig,
  buildProfileSelectionOptionsFromConfig,
  getEnabledAnalysisChecks,
} from './integration.js';

export {
  createStarterConfigTemplate,
  defaultStarterConfigFs,
  serializeStarterConfigTemplate,
  writeStarterConfigFile,
  type StarterConfigFsAdapter,
  type StarterConfigWriteHandle,
  type WriteStarterConfigOptions,
  type WriteStarterConfigResult,
} from './template.js';
