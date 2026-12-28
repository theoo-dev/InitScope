import { DEFAULT_DISCOVERY_LIMITS, type DiscoveryFsAdapter } from '../core/discovery/index.js';
import type { ProfileId } from '../core/domain/index.js';

export const CONFIG_FILENAME = 'initscope.config.json';
export const SUPPORTED_CONFIG_VERSION = 1 as const;
export const MAX_CONFIG_FILE_SIZE_BYTES = 65_536;
export const MAX_CONFIG_LIMIT_BYTES = 1_048_576;

export const FAILURE_THRESHOLDS = ['error', 'warning'] as const;
export type FailureThreshold = (typeof FAILURE_THRESHOLDS)[number];

export interface ConfigurableDiscoveryLimits {
  readonly maxFiles: number;
  /**
   * Maximum file size for Phase 3 repository discovery (1 B–10 MiB, default 1 MiB).
   * Downstream analyzers (Phase 5 parsers, Phase 6 environment, Phase 7 documentation)
   * keep their own stricter 512 KiB safety ceiling when configured limits are larger.
   */
  readonly maxFileSizeBytes: number;
  readonly maxDepth: number;
  readonly maxDurationMs: number;
}

export const DEFAULT_CONFIGURABLE_DISCOVERY_LIMITS: ConfigurableDiscoveryLimits = Object.freeze({
  maxFiles: DEFAULT_DISCOVERY_LIMITS.maxFiles,
  maxFileSizeBytes: DEFAULT_DISCOVERY_LIMITS.maxFileSizeBytes,
  maxDepth: DEFAULT_DISCOVERY_LIMITS.maxDepth,
  maxDurationMs: DEFAULT_DISCOVERY_LIMITS.maxDurationMs,
});

export const MAX_CONFIGURABLE_DISCOVERY_LIMITS: ConfigurableDiscoveryLimits = Object.freeze({
  maxFiles: 100_000,
  maxFileSizeBytes: 10_485_760,
  maxDepth: 100,
  maxDurationMs: 300_000,
});

export interface RawScanConfig {
  readonly exclude?: readonly string[];
  readonly limits?: Partial<ConfigurableDiscoveryLimits>;
}

export interface RawChecksConfig {
  readonly environmentConsistency?: boolean;
  readonly documentationConsistency?: boolean;
  readonly configurationCrossValidation?: boolean;
}

export interface RawEnvironmentConfig {
  readonly required?: readonly string[];
}

export interface RawFailurePolicyConfig {
  readonly failOn?: FailureThreshold;
}

/**
 * Validated user-authored configuration payload matching `schemas/config.schema.json`.
 */
export interface RawRepositoryConfig {
  readonly version: typeof SUPPORTED_CONFIG_VERSION;
  readonly profile?: ProfileId;
  readonly scan?: RawScanConfig;
  readonly checks?: RawChecksConfig;
  readonly environment?: RawEnvironmentConfig;
  readonly failurePolicy?: RawFailurePolicyConfig;
}

export interface NormalizedScanConfig {
  readonly exclude: readonly string[];
  readonly limits: ConfigurableDiscoveryLimits;
}

export interface NormalizedChecksConfig {
  readonly environmentConsistency: boolean;
  readonly documentationConsistency: boolean;
  readonly configurationCrossValidation: boolean;
}

export interface NormalizedEnvironmentConfig {
  readonly required: readonly string[];
}

export interface NormalizedFailurePolicyConfig {
  readonly failOn: FailureThreshold;
}

export interface NormalizedRepositoryConfig {
  readonly version: typeof SUPPORTED_CONFIG_VERSION;
  readonly profile: ProfileId;
  readonly scan: NormalizedScanConfig;
  readonly checks: NormalizedChecksConfig;
  readonly environment: NormalizedEnvironmentConfig;
  readonly failurePolicy: NormalizedFailurePolicyConfig;
}

export const DEFAULT_REPOSITORY_CONFIG: NormalizedRepositoryConfig = Object.freeze({
  version: SUPPORTED_CONFIG_VERSION,
  profile: 'auto',
  scan: Object.freeze({
    exclude: Object.freeze([]),
    limits: DEFAULT_CONFIGURABLE_DISCOVERY_LIMITS,
  }),
  checks: Object.freeze({
    environmentConsistency: true,
    documentationConsistency: true,
    configurationCrossValidation: true,
  }),
  environment: Object.freeze({
    required: Object.freeze([]),
  }),
  failurePolicy: Object.freeze({
    failOn: 'error',
  }),
});

export type ConfigSourceKind = 'defaults' | 'auto_discovered' | 'explicit';
export type SettingOrigin = 'default' | 'auto_config' | 'explicit_config' | 'cli';

export interface ConfigPrecedenceTrace {
  readonly profile: SettingOrigin;
  readonly scanExclude: SettingOrigin;
  readonly scanLimits: Readonly<{
    readonly maxFiles: SettingOrigin;
    readonly maxFileSizeBytes: SettingOrigin;
    readonly maxDepth: SettingOrigin;
    readonly maxDurationMs: SettingOrigin;
  }>;
  readonly checks: Readonly<{
    readonly environmentConsistency: SettingOrigin;
    readonly documentationConsistency: SettingOrigin;
    readonly configurationCrossValidation: SettingOrigin;
  }>;
  readonly environmentRequired: SettingOrigin;
  readonly failOn: SettingOrigin;
}

export interface ResolvedRepositoryConfig {
  readonly config: NormalizedRepositoryConfig;
  readonly source: ConfigSourceKind;
  /** Repository-relative POSIX path to the loaded config file (never an absolute local path). */
  readonly configFile?: string;
  readonly noConfig: boolean;
  readonly origin: ConfigPrecedenceTrace;
}

export interface CliConfigOverrides {
  readonly profile?: ProfileId;
  readonly failOn?: FailureThreshold;
}

export interface LoadRepositoryConfigOptions {
  readonly targetPath: string;
  readonly cwd?: string;
  readonly configPath?: string;
  readonly noConfig?: boolean;
  readonly cliOverrides?: CliConfigOverrides;
  readonly maxFileSizeBytes?: number;
  readonly fs?: DiscoveryFsAdapter;
  readonly caseInsensitive?: boolean;
}

export type ConfigErrorCode =
  | 'CONFLICTING_CONFIG_OPTIONS'
  | 'INVALID_CONFIG_PATH'
  | 'CONFIG_PATH_OUTSIDE_ROOT'
  | 'SENSITIVE_CONFIG_PATH'
  | 'SYMLINK_NOT_ALLOWED'
  | 'CONFIG_NOT_FOUND'
  | 'CONFIG_UNREADABLE'
  | 'CONFIG_TOO_LARGE'
  | 'AMBIGUOUS_CONFIG'
  | 'INVALID_CONFIG_JSON'
  | 'UNSUPPORTED_CONFIG_VERSION'
  | 'INVALID_CONFIG_SCHEMA'
  | 'CONFIG_ALREADY_EXISTS';

export interface ConfigValidationIssue {
  readonly path: string;
  readonly message: string;
  readonly keyword: string;
}

export type ConfigValidationResult =
  | {
      readonly valid: true;
      readonly config: NormalizedRepositoryConfig;
      readonly raw: RawRepositoryConfig;
      readonly issues: readonly [];
    }
  | {
      readonly valid: false;
      readonly issues: readonly ConfigValidationIssue[];
    };

export interface ConfigErrorOptions {
  readonly hint?: string;
  readonly issues?: readonly ConfigValidationIssue[];
  readonly cause?: unknown;
}

export class ConfigError extends Error {
  public readonly code: ConfigErrorCode;
  public readonly hint?: string;
  public readonly issues?: readonly ConfigValidationIssue[];

  constructor(code: ConfigErrorCode, message: string, options: ConfigErrorOptions = {}) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'ConfigError';
    this.code = code;
    if (options.hint !== undefined) {
      this.hint = options.hint;
    }
    if (options.issues !== undefined) {
      this.issues = Object.freeze([...options.issues]);
    }
  }
}
