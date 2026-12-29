import {
  DEFAULT_HISTORY_LIMIT,
  MAX_HISTORY_LIMIT,
  MIN_HISTORY_LIMIT,
} from '../core/history/index.js';
import { CliError } from './errors.js';

export const ALLOWED_PROFILES = [
  'auto',
  'node',
  'php',
  'java',
  'full-stack',
  'library',
  'generic',
] as const;

export const ALLOWED_FORMATS = ['terminal', 'json'] as const;

export const ALLOWED_FAIL_ON = ['error', 'warning'] as const;

export type ProfileOption = (typeof ALLOWED_PROFILES)[number];
export type FormatOption = (typeof ALLOWED_FORMATS)[number];
export type FailOnOption = (typeof ALLOWED_FAIL_ON)[number];

export interface RawScanOptions {
  readonly profile?: string;
  readonly format?: string;
  readonly outputPath?: string;
  readonly explicitConfigPath?: string;
  readonly hasNoConfigFlag?: boolean;
  readonly hasNoHistoryFlag?: boolean;
  readonly failOn?: string;
  readonly repo?: string;
  readonly ref?: string;
}

export interface ValidatedScanOptions {
  readonly profile: ProfileOption;
  readonly format: FormatOption;
  readonly outputPath?: string;
  readonly configPath?: string;
  readonly noConfig: boolean;
  readonly noHistory: boolean;
  readonly failOn: FailOnOption;
  readonly repo?: string;
  readonly ref?: string;
}

export interface RawHistoryOptions {
  readonly limit?: string;
}

export interface ValidatedHistoryOptions {
  readonly limit: number;
}

const POSITIVE_INTEGER_PATTERN = /^[1-9]\d*$/;

function isAllowedValue<T extends string>(allowed: readonly T[], value: string): value is T {
  return allowed.some((entry) => entry === value);
}

export function validateScanOptions(raw: RawScanOptions): ValidatedScanOptions {
  const profile = raw.profile ?? 'auto';
  if (profile === 'containerized') {
    throw new CliError(
      'INVALID_ARGUMENT',
      'Profile "containerized" is not available in the initial release (deferred under FR-009).',
      {
        hint: `Supported profiles: ${ALLOWED_PROFILES.join(', ')}.`,
      },
    );
  }
  if (!isAllowedValue(ALLOWED_PROFILES, profile)) {
    throw new CliError('INVALID_ARGUMENT', `Invalid profile "${profile}".`, {
      hint: `Supported profiles: ${ALLOWED_PROFILES.join(', ')}.`,
    });
  }

  const format = raw.format ?? 'terminal';
  if (format === 'html') {
    throw new CliError(
      'INVALID_ARGUMENT',
      'Report format "html" is not available in the initial release (deferred under FR-012).',
      {
        hint: `Supported formats: ${ALLOWED_FORMATS.join(', ')}.`,
      },
    );
  }
  if (!isAllowedValue(ALLOWED_FORMATS, format)) {
    throw new CliError('INVALID_ARGUMENT', `Invalid format "${format}".`, {
      hint: `Supported formats: ${ALLOWED_FORMATS.join(', ')}.`,
    });
  }

  const failOn = raw.failOn ?? 'error';
  if (!isAllowedValue(ALLOWED_FAIL_ON, failOn)) {
    throw new CliError('INVALID_ARGUMENT', `Invalid --fail-on threshold "${failOn}".`, {
      hint: `Supported thresholds: ${ALLOWED_FAIL_ON.join(', ')}.`,
    });
  }

  const configPath = raw.explicitConfigPath;
  const hasNoConfig = raw.hasNoConfigFlag === true;

  if (configPath !== undefined && hasNoConfig) {
    throw new CliError(
      'INVALID_ARGUMENT',
      'Options "--config" and "--no-config" cannot be used together.',
      {
        hint: 'Provide either --config <path> or --no-config, not both.',
      },
    );
  }

  if (configPath !== undefined && (configPath.trim().length === 0 || configPath.includes('\0'))) {
    throw new CliError('INVALID_ARGUMENT', 'Configuration file path cannot be empty or invalid.', {
      hint: 'Provide a valid path to an initscope.config.json file.',
    });
  }

  const outputPath = raw.outputPath;
  if (outputPath !== undefined && (outputPath.trim().length === 0 || outputPath.includes('\0'))) {
    throw new CliError('INVALID_ARGUMENT', 'Report output path cannot be empty or invalid.', {
      hint: 'Provide a valid file path with --output <path>.',
    });
  }

  if (outputPath !== undefined && format !== 'json') {
    throw new CliError('INVALID_ARGUMENT', 'Option "--output" requires "--format json".', {
      hint: 'Run with "--format json --output <path>" to export a canonical JSON report.',
    });
  }

  const repo = raw.repo;
  const ref = raw.ref;
  if (ref !== undefined && repo === undefined) {
    throw new CliError('INVALID_ARGUMENT', 'Option "--ref" requires "--repo <repository>".', {
      hint: 'Run with "--repo owner/repo --ref <branch|tag|commit>".',
    });
  }

  return {
    profile,
    format,
    ...(outputPath !== undefined ? { outputPath } : {}),
    ...(configPath !== undefined ? { configPath } : {}),
    noConfig: hasNoConfig,
    noHistory: raw.hasNoHistoryFlag === true,
    failOn,
    ...(repo !== undefined ? { repo } : {}),
    ...(ref !== undefined ? { ref } : {}),
  };
}

export function validateHistoryOptions(raw: RawHistoryOptions): ValidatedHistoryOptions {
  if (raw.limit === undefined) {
    return { limit: DEFAULT_HISTORY_LIMIT };
  }

  const parsed = POSITIVE_INTEGER_PATTERN.test(raw.limit) ? Number(raw.limit) : Number.NaN;
  if (!Number.isSafeInteger(parsed) || parsed < MIN_HISTORY_LIMIT || parsed > MAX_HISTORY_LIMIT) {
    throw new CliError(
      'INVALID_ARGUMENT',
      `Invalid --limit value "${raw.limit}". Expected an integer between ${MIN_HISTORY_LIMIT} and ${MAX_HISTORY_LIMIT}.`,
      {
        hint: 'Run "initscope history --help" for usage information.',
      },
    );
  }

  return { limit: parsed };
}
