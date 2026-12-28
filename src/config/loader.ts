import path from 'node:path';

import {
  DiscoveryError,
  defaultDiscoveryFs,
  getNodeErrorCode,
  isPathWithinRoot,
  isSensitiveFilePath,
  readBoundedUtf8File,
  resolveRepositoryRoot,
  toRepositoryRelativePosixPath,
  type DiscoveryFsAdapter,
} from '../core/discovery/index.js';
import { PROFILE_IDS, type ProfileId } from '../core/domain/index.js';
import {
  CONFIG_FILENAME,
  ConfigError,
  DEFAULT_REPOSITORY_CONFIG,
  FAILURE_THRESHOLDS,
  MAX_CONFIG_FILE_SIZE_BYTES,
  MAX_CONFIG_LIMIT_BYTES,
  type CliConfigOverrides,
  type ConfigPrecedenceTrace,
  type ConfigSourceKind,
  type FailureThreshold,
  type LoadRepositoryConfigOptions,
  type NormalizedRepositoryConfig,
  type RawRepositoryConfig,
  type ResolvedRepositoryConfig,
  type SettingOrigin,
} from './types.js';
import { validateRepositoryConfig } from './validation.js';

function isValidProfileId(value: string): value is ProfileId {
  return PROFILE_IDS.some((id) => id === value);
}

function isValidFailureThreshold(value: string): value is FailureThreshold {
  return FAILURE_THRESHOLDS.some((threshold) => threshold === value);
}

function validateCliOverrides(overrides: CliConfigOverrides | undefined): void {
  if (overrides === undefined) {
    return;
  }

  if (overrides.profile !== undefined) {
    if ((overrides.profile as string) === 'containerized') {
      throw new ConfigError(
        'INVALID_CONFIG_SCHEMA',
        'Profile "containerized" is not available in the initial release (deferred under FR-009).',
        {
          hint: `Supported profiles: ${PROFILE_IDS.join(', ')}.`,
        },
      );
    }
    if (!isValidProfileId(overrides.profile)) {
      throw new ConfigError(
        'INVALID_CONFIG_SCHEMA',
        `Invalid CLI profile override "${String(overrides.profile)}".`,
        {
          hint: `Supported profiles: ${PROFILE_IDS.join(', ')}.`,
        },
      );
    }
  }

  if (overrides.failOn !== undefined && !isValidFailureThreshold(overrides.failOn)) {
    throw new ConfigError(
      'INVALID_CONFIG_SCHEMA',
      `Invalid CLI fail-on override "${String(overrides.failOn)}".`,
      {
        hint: `Supported thresholds: ${FAILURE_THRESHOLDS.join(', ')}.`,
      },
    );
  }
}

function resolveEffectiveMaxBytes(override: number | undefined): number {
  const value = override ?? MAX_CONFIG_FILE_SIZE_BYTES;
  if (!Number.isInteger(value) || value <= 0 || value > MAX_CONFIG_LIMIT_BYTES) {
    throw new RangeError(
      `Invalid config maxFileSizeBytes limit: ${value}. Must be an integer between 1 and ${MAX_CONFIG_LIMIT_BYTES}.`,
    );
  }
  return value;
}

function mapReadFailureToConfigError(
  relPosix: string,
  reason:
    | 'SYMLINK_SKIPPED'
    | 'FILE_TOO_LARGE'
    | 'BINARY_FILE'
    | 'UNREADABLE_FILE'
    | 'FILE_CHANGED'
    | 'DURATION_EXCEEDED',
  message: string,
): ConfigError {
  if (reason === 'SYMLINK_SKIPPED') {
    return new ConfigError(
      'SYMLINK_NOT_ALLOWED',
      `Configuration file "${relPosix}" cannot be read through a symbolic link.`,
      {
        hint: 'Replace the symbolic link with a regular initscope.config.json file inside the repository.',
      },
    );
  }
  if (reason === 'FILE_TOO_LARGE') {
    return new ConfigError(
      'CONFIG_TOO_LARGE',
      `Configuration file "${relPosix}" exceeds the maximum allowed size. ${message}`,
      {
        hint: 'Reduce the configuration file size and keep only supported InitScope settings.',
      },
    );
  }
  return new ConfigError(
    'CONFIG_UNREADABLE',
    `Configuration file "${relPosix}" could not be read safely: ${message}`,
    {
      hint: 'Ensure the file is readable UTF-8 JSON inside the target repository.',
    },
  );
}

function buildPrecedenceResult(params: {
  readonly source: ConfigSourceKind;
  readonly configFile?: string;
  readonly noConfig: boolean;
  readonly rawConfig?: RawRepositoryConfig;
  readonly normalizedConfig: NormalizedRepositoryConfig;
  readonly cliOverrides?: CliConfigOverrides;
}): ResolvedRepositoryConfig {
  const fileOrigin: SettingOrigin =
    params.source === 'explicit'
      ? 'explicit_config'
      : params.source === 'auto_discovered'
        ? 'auto_config'
        : 'default';

  const raw = params.rawConfig;
  const cli = params.cliOverrides;

  const hasProfileInFile = raw?.profile !== undefined;
  const hasExcludeInFile = raw?.scan?.exclude !== undefined;
  const hasMaxFilesInFile = raw?.scan?.limits?.maxFiles !== undefined;
  const hasMaxFileSizeInFile = raw?.scan?.limits?.maxFileSizeBytes !== undefined;
  const hasMaxDepthInFile = raw?.scan?.limits?.maxDepth !== undefined;
  const hasMaxDurationInFile = raw?.scan?.limits?.maxDurationMs !== undefined;
  const hasEnvCheckInFile = raw?.checks?.environmentConsistency !== undefined;
  const hasDocCheckInFile = raw?.checks?.documentationConsistency !== undefined;
  const hasCfgCheckInFile = raw?.checks?.configurationCrossValidation !== undefined;
  const hasEnvRequiredInFile = raw?.environment?.required !== undefined;
  const hasFailOnInFile = raw?.failurePolicy?.failOn !== undefined;

  const finalConfig: NormalizedRepositoryConfig = Object.freeze({
    ...params.normalizedConfig,
    profile: cli?.profile ?? params.normalizedConfig.profile,
    failurePolicy: Object.freeze({
      failOn: cli?.failOn ?? params.normalizedConfig.failurePolicy.failOn,
    }),
  });

  const origin: ConfigPrecedenceTrace = Object.freeze({
    profile: cli?.profile !== undefined ? 'cli' : hasProfileInFile ? fileOrigin : 'default',
    scanExclude: hasExcludeInFile ? fileOrigin : 'default',
    scanLimits: Object.freeze({
      maxFiles: hasMaxFilesInFile ? fileOrigin : 'default',
      maxFileSizeBytes: hasMaxFileSizeInFile ? fileOrigin : 'default',
      maxDepth: hasMaxDepthInFile ? fileOrigin : 'default',
      maxDurationMs: hasMaxDurationInFile ? fileOrigin : 'default',
    }),
    checks: Object.freeze({
      environmentConsistency: hasEnvCheckInFile ? fileOrigin : 'default',
      documentationConsistency: hasDocCheckInFile ? fileOrigin : 'default',
      configurationCrossValidation: hasCfgCheckInFile ? fileOrigin : 'default',
    }),
    environmentRequired: hasEnvRequiredInFile ? fileOrigin : 'default',
    failOn: cli?.failOn !== undefined ? 'cli' : hasFailOnInFile ? fileOrigin : 'default',
  });

  return Object.freeze({
    config: finalConfig,
    source: params.source,
    ...(params.configFile !== undefined ? { configFile: params.configFile } : {}),
    noConfig: params.noConfig,
    origin,
  });
}

async function readVerifiedConfigFile(
  fs: DiscoveryFsAdapter,
  canonicalRootPath: string,
  resolvedAbs: string,
  relPosix: string,
  maxFileSizeBytes: number,
): Promise<string> {
  const sensitivity = isSensitiveFilePath(relPosix);
  if (sensitivity.sensitive) {
    throw new ConfigError(
      'SENSITIVE_CONFIG_PATH',
      `Configuration path "${relPosix}" is blocked by sensitive-file safety policy.`,
      {
        hint: 'Use a dedicated initscope.config.json file; never pass .env or credential files to --config.',
      },
    );
  }

  let lstats;
  try {
    lstats = await fs.lstat(resolvedAbs);
  } catch (error) {
    const code = getNodeErrorCode(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      throw new ConfigError('CONFIG_NOT_FOUND', `Configuration file not found: "${relPosix}".`, {
        hint: 'Check the path supplied to --config or remove the flag to use automatic discovery.',
        cause: error,
      });
    }
    if (code === 'EACCES' || code === 'EPERM') {
      throw new ConfigError(
        'CONFIG_UNREADABLE',
        `Configuration file is not accessible: "${relPosix}".`,
        {
          hint: 'Check read permissions for the configuration file.',
          cause: error,
        },
      );
    }
    throw new ConfigError(
      'INVALID_CONFIG_PATH',
      `Configuration path could not be inspected: "${relPosix}".`,
      {
        hint: 'Provide a valid path to a regular initscope.config.json file inside the repository.',
        cause: error,
      },
    );
  }

  if (lstats.isSymbolicLink()) {
    throw new ConfigError(
      'SYMLINK_NOT_ALLOWED',
      `Configuration file "${relPosix}" cannot be read through a symbolic link.`,
      {
        hint: 'Replace the symbolic link with a regular initscope.config.json file inside the repository.',
      },
    );
  }

  if (!lstats.isFile()) {
    throw new ConfigError(
      'INVALID_CONFIG_PATH',
      `Configuration path "${relPosix}" is not a regular file.`,
      {
        hint: 'Provide the path to a JSON configuration file, not a directory or special file.',
      },
    );
  }

  let realTarget: string;
  try {
    realTarget = await fs.realpath(resolvedAbs);
  } catch (error) {
    throw new ConfigError(
      'CONFIG_UNREADABLE',
      `Unable to resolve canonical path for configuration file "${relPosix}".`,
      {
        hint: 'Ensure the configuration file and its parent directories are accessible.',
        cause: error,
      },
    );
  }

  if (!isPathWithinRoot(canonicalRootPath, realTarget)) {
    throw new ConfigError(
      'CONFIG_PATH_OUTSIDE_ROOT',
      `Configuration file "${relPosix}" resolves outside the target repository root.`,
      {
        hint: 'Keep initscope.config.json inside the target repository directory.',
      },
    );
  }

  const expectedSnapshot = {
    sizeBytes: lstats.size,
    ...(lstats.dev !== undefined ? { dev: lstats.dev } : {}),
    ...(lstats.ino !== undefined ? { ino: lstats.ino } : {}),
    ...(lstats.mtimeMs !== undefined ? { mtimeMs: lstats.mtimeMs } : {}),
  };

  const readResult = await readBoundedUtf8File(fs, resolvedAbs, maxFileSizeBytes, {
    verifyWithinRoot: canonicalRootPath,
    expectedSnapshot,
  });

  if (!readResult.ok) {
    throw mapReadFailureToConfigError(relPosix, readResult.reason, readResult.message);
  }

  return readResult.content;
}

function parseAndValidateConfigText(
  content: string,
  relPosix: string,
): { readonly raw: RawRepositoryConfig; readonly normalized: NormalizedRepositoryConfig } {
  const withoutBom = content.startsWith('\uFEFF') ? content.slice(1) : content;

  let parsed: unknown;
  try {
    parsed = JSON.parse(withoutBom) as unknown;
  } catch {
    // Do not include raw configuration file content or SyntaxError token snippets in errors.
    throw new ConfigError(
      'INVALID_CONFIG_JSON',
      `Configuration file "${relPosix}" contains malformed JSON.`,
      {
        hint: 'Fix the JSON syntax in the configuration file (comments and trailing commas are not allowed).',
      },
    );
  }

  const validation = validateRepositoryConfig(parsed);
  if (!validation.valid) {
    const hasUnsupportedVersion = validation.issues.some(
      (issue) => issue.keyword === 'unsupportedVersion',
    );
    const summary = validation.issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ');
    throw new ConfigError(
      hasUnsupportedVersion ? 'UNSUPPORTED_CONFIG_VERSION' : 'INVALID_CONFIG_SCHEMA',
      `Invalid configuration in "${relPosix}": ${summary}`,
      {
        issues: validation.issues,
        hint: hasUnsupportedVersion
          ? 'Set "version": 1 to match the supported InitScope configuration schema.'
          : 'Check schemas/config.schema.json for supported properties, types, and limits.',
      },
    );
  }

  return {
    raw: validation.raw,
    normalized: validation.config,
  };
}

async function resolveExplicitConfigAbsPath(
  fs: DiscoveryFsAdapter,
  canonicalRootPath: string,
  rawConfigPath: string,
): Promise<string> {
  const resolvedAbs = path.resolve(canonicalRootPath, rawConfigPath);
  if (isPathWithinRoot(canonicalRootPath, resolvedAbs) || !path.isAbsolute(rawConfigPath)) {
    return resolvedAbs;
  }

  // Windows 8.3 short paths (e.g. `RUNNER~1` vs `runneradmin`) can make an absolute path
  // inside the repo differ lexically from `canonicalRootPath` prior to realpath expansion.
  try {
    const parentReal = await fs.realpath(path.dirname(resolvedAbs));
    const withRealParent = path.join(parentReal, path.basename(resolvedAbs));
    if (isPathWithinRoot(canonicalRootPath, withRealParent)) {
      return withRealParent;
    }
  } catch {
    // Fall through to non-symlink self-realpath check / outside-root rejection.
  }

  try {
    const lstats = await fs.lstat(resolvedAbs);
    if (!lstats.isSymbolicLink()) {
      const selfReal = await fs.realpath(resolvedAbs);
      if (isPathWithinRoot(canonicalRootPath, selfReal)) {
        return selfReal;
      }
    }
  } catch {
    // Fall through to outside-root rejection.
  }

  return resolvedAbs;
}

/**
 * Discovers, safely reads, validates, and merges optional `initscope.config.json`
 * using the strict precedence:
 *   CLI overrides > explicit config > auto-discovered root config > built-in defaults.
 *
 * Strictly read-only, bounded, and independent of Commander.js.
 */
export async function loadRepositoryConfig(
  options: LoadRepositoryConfigOptions,
): Promise<ResolvedRepositoryConfig> {
  const noConfig = options.noConfig === true;
  if (options.configPath !== undefined && noConfig) {
    throw new ConfigError(
      'CONFLICTING_CONFIG_OPTIONS',
      'Options "--config" and "--no-config" cannot be used together.',
      {
        hint: 'Provide either an explicit configuration path or --no-config, not both.',
      },
    );
  }

  validateCliOverrides(options.cliOverrides);
  const maxFileSizeBytes = resolveEffectiveMaxBytes(options.maxFileSizeBytes);
  const fs = options.fs ?? defaultDiscoveryFs;
  const caseInsensitive = options.caseInsensitive ?? process.platform === 'win32';

  let canonicalRootPath: string;
  try {
    canonicalRootPath = await resolveRepositoryRoot(options.targetPath, {
      cwd: options.cwd,
      fs,
    });
  } catch (error) {
    if (error instanceof DiscoveryError) {
      throw new ConfigError('INVALID_CONFIG_PATH', error.message, {
        hint: 'Provide a valid, readable target repository directory.',
        cause: error,
      });
    }
    throw error;
  }

  if (noConfig) {
    return buildPrecedenceResult({
      source: 'defaults',
      noConfig: true,
      normalizedConfig: DEFAULT_REPOSITORY_CONFIG,
      cliOverrides: options.cliOverrides,
    });
  }

  if (options.configPath !== undefined) {
    const rawConfigPath = options.configPath;
    if (rawConfigPath.trim().length === 0 || rawConfigPath.includes('\0')) {
      throw new ConfigError(
        'INVALID_CONFIG_PATH',
        'Configuration file path cannot be empty or contain NUL characters.',
        {
          hint: 'Provide a valid path to an initscope.config.json file inside the repository.',
        },
      );
    }

    const resolvedAbs = await resolveExplicitConfigAbsPath(fs, canonicalRootPath, rawConfigPath);
    if (!isPathWithinRoot(canonicalRootPath, resolvedAbs)) {
      throw new ConfigError(
        'CONFIG_PATH_OUTSIDE_ROOT',
        'Explicit configuration file path must remain inside the target repository root.',
        {
          hint: 'Place the configuration file inside the target repository or adjust --config.',
        },
      );
    }

    const normalizedResolved = path.resolve(resolvedAbs);
    const normalizedRoot = path.resolve(canonicalRootPath);
    const isRootDirectory = caseInsensitive
      ? normalizedResolved.toLowerCase() === normalizedRoot.toLowerCase()
      : normalizedResolved === normalizedRoot;
    if (isRootDirectory) {
      throw new ConfigError(
        'INVALID_CONFIG_PATH',
        'Configuration path must point to a file, not the repository root directory.',
        {
          hint: 'Provide the path to a JSON configuration file such as initscope.config.json.',
        },
      );
    }

    let relPosix: string;
    try {
      relPosix = toRepositoryRelativePosixPath(canonicalRootPath, resolvedAbs);
    } catch (error) {
      throw new ConfigError(
        'CONFIG_PATH_OUTSIDE_ROOT',
        'Explicit configuration file path escapes the target repository root.',
        {
          cause: error,
        },
      );
    }

    const content = await readVerifiedConfigFile(
      fs,
      canonicalRootPath,
      resolvedAbs,
      relPosix,
      maxFileSizeBytes,
    );
    const { raw, normalized } = parseAndValidateConfigText(content, relPosix);

    return buildPrecedenceResult({
      source: 'explicit',
      configFile: relPosix,
      noConfig: false,
      rawConfig: raw,
      normalizedConfig: normalized,
      cliOverrides: options.cliOverrides,
    });
  }

  // Automatic root-level discovery
  let entries;
  try {
    entries = await fs.readdir(canonicalRootPath);
  } catch (error) {
    throw new ConfigError(
      'CONFIG_UNREADABLE',
      'Unable to inspect the target repository root for initscope.config.json.',
      {
        hint: 'Check read permissions for the target repository directory.',
        cause: error,
      },
    );
  }

  const matches = entries.filter((entry) =>
    caseInsensitive
      ? entry.name.toLowerCase() === CONFIG_FILENAME.toLowerCase()
      : entry.name === CONFIG_FILENAME,
  );

  if (matches.length === 0) {
    return buildPrecedenceResult({
      source: 'defaults',
      noConfig: false,
      normalizedConfig: DEFAULT_REPOSITORY_CONFIG,
      cliOverrides: options.cliOverrides,
    });
  }

  if (matches.length > 1) {
    throw new ConfigError(
      'AMBIGUOUS_CONFIG',
      `Multiple configuration files matching "${CONFIG_FILENAME}" were found in the repository root.`,
      {
        hint: 'Keep only one initscope.config.json file in the repository root or pass --config explicitly.',
      },
    );
  }

  const match = matches[0];
  if (match === undefined) {
    return buildPrecedenceResult({
      source: 'defaults',
      noConfig: false,
      normalizedConfig: DEFAULT_REPOSITORY_CONFIG,
      cliOverrides: options.cliOverrides,
    });
  }

  const resolvedAbs = path.join(canonicalRootPath, match.name);
  const relPosix = toRepositoryRelativePosixPath(canonicalRootPath, resolvedAbs);

  if (match.isSymbolicLink()) {
    throw new ConfigError(
      'SYMLINK_NOT_ALLOWED',
      `Configuration file "${relPosix}" cannot be read through a symbolic link.`,
      {
        hint: 'Replace the symbolic link with a regular initscope.config.json file inside the repository.',
      },
    );
  }

  if (!match.isFile()) {
    throw new ConfigError(
      'INVALID_CONFIG_PATH',
      `Configuration entry "${relPosix}" is not a regular file.`,
      {
        hint: 'Replace it with a regular UTF-8 JSON initscope.config.json file.',
      },
    );
  }

  const content = await readVerifiedConfigFile(
    fs,
    canonicalRootPath,
    resolvedAbs,
    relPosix,
    maxFileSizeBytes,
  );
  const { raw, normalized } = parseAndValidateConfigText(content, relPosix);

  return buildPrecedenceResult({
    source: 'auto_discovered',
    configFile: relPosix,
    noConfig: false,
    rawConfig: raw,
    normalizedConfig: normalized,
    cliOverrides: options.cliOverrides,
  });
}
