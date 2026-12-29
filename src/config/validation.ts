import { Ajv2020, type ErrorObject, type ValidateFunction } from 'ajv/dist/2020.js';

import { normalizeExcludePattern } from '../core/discovery/index.js';
import { readRuntimeTextAsset } from '../runtime/assets.js';
import {
  DEFAULT_CONFIGURABLE_DISCOVERY_LIMITS,
  DEFAULT_REPOSITORY_CONFIG,
  SUPPORTED_CONFIG_VERSION,
  type ConfigValidationIssue,
  type ConfigValidationResult,
  type NormalizedRepositoryConfig,
  type RawRepositoryConfig,
} from './types.js';

export const CONFIG_SCHEMA_URL = new URL('../../schemas/config.schema.json', import.meta.url);

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);
const DEFERRED_DOCKER_CHECK_KEYS: ReadonlySet<string> = new Set([
  'docker',
  'dockerRelationships',
  'container',
  'containerRelationships',
  'containerized',
  'dockerfile',
  'dockerCompose',
  'compose',
]);
const MAX_INSPECTION_DEPTH = 16;
const WINDOWS_DRIVE_PREFIX_PATTERN = /^[A-Za-z]:/;

let cachedSchema: Record<string, unknown> | undefined;
let cachedValidator: ValidateFunction<RawRepositoryConfig> | undefined;

function compareOrdinal(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function loadConfigSchema(): Record<string, unknown> {
  if (cachedSchema === undefined) {
    const raw = readRuntimeTextAsset('schemas/config.schema.json', CONFIG_SCHEMA_URL);
    cachedSchema = JSON.parse(raw) as Record<string, unknown>;
  }
  return structuredClone(cachedSchema);
}

function getValidator(): ValidateFunction<RawRepositoryConfig> {
  if (cachedValidator === undefined) {
    const ajv = new Ajv2020({ allErrors: true, strict: true });
    cachedValidator = ajv.compile<RawRepositoryConfig>(loadConfigSchema());
  }
  return cachedValidator;
}

function sortIssues(issues: readonly ConfigValidationIssue[]): ConfigValidationIssue[] {
  return [...issues].sort(
    (a, b) =>
      compareOrdinal(a.path, b.path) ||
      compareOrdinal(a.keyword, b.keyword) ||
      compareOrdinal(a.message, b.message),
  );
}

function collectForbiddenKeyIssues(
  value: unknown,
  currentPath: string,
  depth: number,
  seen: WeakSet<object>,
  issues: ConfigValidationIssue[],
): void {
  if (typeof value !== 'object' || value === null) {
    return;
  }
  if (seen.has(value)) {
    issues.push({
      path: currentPath,
      message: 'configuration must not contain circular references',
      keyword: 'circularReference',
    });
    return;
  }
  if (depth > MAX_INSPECTION_DEPTH) {
    issues.push({
      path: currentPath,
      message: `configuration exceeds maximum nesting depth (${MAX_INSPECTION_DEPTH})`,
      keyword: 'maxDepth',
    });
    return;
  }

  seen.add(value);

  try {
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i += 1) {
        collectForbiddenKeyIssues(value[i], `${currentPath}/${i}`, depth + 1, seen, issues);
      }
      return;
    }

    if (!isPlainRecord(value)) {
      issues.push({
        path: currentPath,
        message: 'configuration values must be plain JSON objects, arrays, or primitives',
        keyword: 'type',
      });
      return;
    }

    for (const key of Object.getOwnPropertyNames(value)) {
      const childPath = currentPath === '/' ? `/${key}` : `${currentPath}/${key}`;
      if (FORBIDDEN_KEYS.has(key)) {
        issues.push({
          path: childPath,
          message: `property "${key}" is not allowed`,
          keyword: 'forbiddenKey',
        });
        continue;
      }
      collectForbiddenKeyIssues(value[key], childPath, depth + 1, seen, issues);
    }
  } finally {
    seen.delete(value);
  }
}

function collectTargetedDiagnosticIssues(input: Record<string, unknown>): ConfigValidationIssue[] {
  const issues: ConfigValidationIssue[] = [];

  if (
    Object.hasOwn(input, 'version') &&
    typeof input['version'] === 'number' &&
    Number.isInteger(input['version']) &&
    input['version'] !== SUPPORTED_CONFIG_VERSION
  ) {
    issues.push({
      path: '/version',
      message: `unsupported configuration version ${input['version']}; supported version is ${SUPPORTED_CONFIG_VERSION}`,
      keyword: 'unsupportedVersion',
    });
  }

  if (Object.hasOwn(input, 'profile') && input['profile'] === 'containerized') {
    issues.push({
      path: '/profile',
      message:
        'profile "containerized" is not available in the initial release (deferred under FR-009)',
      keyword: 'deferredOption',
    });
  }

  if (Object.hasOwn(input, 'checks') && isPlainRecord(input['checks'])) {
    const checks = input['checks'];
    for (const key of Object.getOwnPropertyNames(checks)) {
      if (DEFERRED_DOCKER_CHECK_KEYS.has(key)) {
        issues.push({
          path: `/checks/${key}`,
          message: `check toggle "${key}" is not available in the initial release (Docker relationship checks are deferred under FR-009)`,
          keyword: 'deferredOption',
        });
      }
    }
  }

  if (Object.hasOwn(input, 'environment') && isPlainRecord(input['environment'])) {
    const required = input['environment']['required'];
    if (Array.isArray(required)) {
      for (let i = 0; i < required.length; i += 1) {
        const entry: unknown = required[i];
        if (typeof entry === 'string' && entry.includes('=')) {
          issues.push({
            path: `/environment/required/${i}`,
            message:
              'must specify environment variable names only, never assignments or secret values',
            keyword: 'secretSafety',
          });
        }
      }
    }
  }

  return issues;
}

function validateExcludePattern(pattern: string, index: number): ConfigValidationIssue | undefined {
  const issuePath = `/scan/exclude/${index}`;
  if (pattern.trim().length === 0) {
    return {
      path: issuePath,
      message: 'exclusion pattern must not be empty or whitespace-only',
      keyword: 'invalidExcludePattern',
    };
  }
  if (pattern.includes('\0') || pattern.includes('\r') || pattern.includes('\n')) {
    return {
      path: issuePath,
      message: 'exclusion pattern must not contain NUL or newline characters',
      keyword: 'invalidExcludePattern',
    };
  }

  const normalized = normalizeExcludePattern(pattern);
  if (normalized.startsWith('#')) {
    return {
      path: issuePath,
      message: 'comment lines ("#") are not valid exclusion patterns in JSON configuration',
      keyword: 'invalidExcludePattern',
    };
  }
  if (normalized.startsWith('!')) {
    return {
      path: issuePath,
      message:
        'negation patterns ("!") are not allowed; config exclusions are strictly additive and cannot weaken safety exclusions',
      keyword: 'invalidExcludePattern',
    };
  }
  if (WINDOWS_DRIVE_PREFIX_PATTERN.test(normalized) || normalized.startsWith('//')) {
    return {
      path: issuePath,
      message: 'exclusion pattern must be repository-relative (no drive or UNC prefixes)',
      keyword: 'invalidExcludePattern',
    };
  }
  if (normalized === '.' || normalized === './' || normalized === '/') {
    return {
      path: issuePath,
      message: 'exclusion pattern must not be empty or target the entire repository root',
      keyword: 'invalidExcludePattern',
    };
  }

  const segments = normalized.split('/');
  if (segments.some((segment) => segment === '..')) {
    return {
      path: issuePath,
      message: 'exclusion pattern must not contain parent-directory traversal ("..")',
      keyword: 'invalidExcludePattern',
    };
  }

  return undefined;
}

function mapAjvError(error: ErrorObject): ConfigValidationIssue {
  let issuePath = error.instancePath.length > 0 ? error.instancePath : '/';
  let message = error.message ?? 'failed schema validation';

  if (error.keyword === 'additionalProperties') {
    const extraProp = (error.params as { additionalProperty?: unknown }).additionalProperty;
    if (typeof extraProp === 'string') {
      issuePath = issuePath === '/' ? `/${extraProp}` : `${issuePath}/${extraProp}`;
      message = `unsupported property "${extraProp}"`;
    }
  } else if (error.keyword === 'required') {
    const missingProp = (error.params as { missingProperty?: unknown }).missingProperty;
    if (typeof missingProp === 'string') {
      issuePath = issuePath === '/' ? `/${missingProp}` : `${issuePath}/${missingProp}`;
      message = `missing required property "${missingProp}"`;
    }
  }

  return {
    path: issuePath,
    message,
    keyword: error.keyword,
  };
}

function shouldSuppressAjvDuplicate(
  error: ErrorObject,
  targeted: readonly ConfigValidationIssue[],
): boolean {
  const issuePath = error.instancePath.length > 0 ? error.instancePath : '/';
  if (error.keyword === 'const' && issuePath === '/version') {
    return targeted.some((t) => t.path === '/version' && t.keyword === 'unsupportedVersion');
  }
  if (error.keyword === 'enum' && issuePath === '/profile') {
    return targeted.some((t) => t.path === '/profile' && t.keyword === 'deferredOption');
  }
  if (error.keyword === 'additionalProperties') {
    const extraProp = (error.params as { additionalProperty?: unknown }).additionalProperty;
    if (typeof extraProp === 'string') {
      const fullPath = issuePath === '/' ? `/${extraProp}` : `${issuePath}/${extraProp}`;
      return targeted.some((t) => t.path === fullPath && t.keyword === 'deferredOption');
    }
  }
  if (error.keyword === 'pattern' && issuePath.startsWith('/environment/required/')) {
    return targeted.some((t) => t.path === issuePath && t.keyword === 'secretSafety');
  }
  return false;
}

/**
 * Normalizes a schema-valid repository configuration into a deep-frozen, deterministic structure.
 */
export function normalizeRepositoryConfig(raw: RawRepositoryConfig): NormalizedRepositoryConfig {
  const excludeSet = new Set<string>();
  if (raw.scan?.exclude !== undefined) {
    for (const pattern of raw.scan.exclude) {
      excludeSet.add(normalizeExcludePattern(pattern));
    }
  }

  const requiredSet = new Set<string>();
  if (raw.environment?.required !== undefined) {
    for (const name of raw.environment.required) {
      requiredSet.add(name);
    }
  }

  return Object.freeze({
    version: SUPPORTED_CONFIG_VERSION,
    profile: raw.profile ?? DEFAULT_REPOSITORY_CONFIG.profile,
    scan: Object.freeze({
      exclude: Object.freeze([...excludeSet].sort(compareOrdinal)),
      limits: Object.freeze({
        maxFiles: raw.scan?.limits?.maxFiles ?? DEFAULT_CONFIGURABLE_DISCOVERY_LIMITS.maxFiles,
        maxFileSizeBytes:
          raw.scan?.limits?.maxFileSizeBytes ??
          DEFAULT_CONFIGURABLE_DISCOVERY_LIMITS.maxFileSizeBytes,
        maxDepth: raw.scan?.limits?.maxDepth ?? DEFAULT_CONFIGURABLE_DISCOVERY_LIMITS.maxDepth,
        maxDurationMs:
          raw.scan?.limits?.maxDurationMs ?? DEFAULT_CONFIGURABLE_DISCOVERY_LIMITS.maxDurationMs,
      }),
    }),
    checks: Object.freeze({
      environmentConsistency:
        raw.checks?.environmentConsistency ??
        DEFAULT_REPOSITORY_CONFIG.checks.environmentConsistency,
      documentationConsistency:
        raw.checks?.documentationConsistency ??
        DEFAULT_REPOSITORY_CONFIG.checks.documentationConsistency,
      configurationCrossValidation:
        raw.checks?.configurationCrossValidation ??
        DEFAULT_REPOSITORY_CONFIG.checks.configurationCrossValidation,
    }),
    environment: Object.freeze({
      required: Object.freeze([...requiredSet].sort(compareOrdinal)),
    }),
    failurePolicy: Object.freeze({
      failOn: raw.failurePolicy?.failOn ?? DEFAULT_REPOSITORY_CONFIG.failurePolicy.failOn,
    }),
  });
}

/**
 * Validates an untrusted parsed configuration value against `schemas/config.schema.json`
 * and InitScope's security/semantic rules.
 */
export function validateRepositoryConfig(input: unknown): ConfigValidationResult {
  if (!isPlainRecord(input)) {
    return {
      valid: false,
      issues: [
        {
          path: '/',
          message: 'configuration must be a JSON object',
          keyword: 'type',
        },
      ],
    };
  }

  const forbiddenIssues: ConfigValidationIssue[] = [];
  collectForbiddenKeyIssues(input, '/', 0, new WeakSet<object>(), forbiddenIssues);
  if (forbiddenIssues.length > 0) {
    return {
      valid: false,
      issues: sortIssues(forbiddenIssues),
    };
  }

  const targetedIssues = collectTargetedDiagnosticIssues(input);
  const validate = getValidator();
  const ajvValid = validate(input);
  const ajvIssues = ajvValid
    ? []
    : (validate.errors ?? [])
        .filter((err) => !shouldSuppressAjvDuplicate(err, targetedIssues))
        .map(mapAjvError);

  const excludeIssues: ConfigValidationIssue[] = [];
  if (Object.hasOwn(input, 'scan') && isPlainRecord(input['scan'])) {
    const exclude = input['scan']['exclude'];
    if (Array.isArray(exclude)) {
      for (let i = 0; i < exclude.length; i += 1) {
        const entry: unknown = exclude[i];
        if (typeof entry === 'string') {
          const issue = validateExcludePattern(entry, i);
          if (issue !== undefined) {
            excludeIssues.push(issue);
          }
        }
      }
    }
  }

  const allIssues = sortIssues([...targetedIssues, ...ajvIssues, ...excludeIssues]);
  if (allIssues.length > 0) {
    return {
      valid: false,
      issues: allIssues,
    };
  }

  const raw = input as unknown as RawRepositoryConfig;
  return {
    valid: true,
    raw,
    config: normalizeRepositoryConfig(raw),
    issues: [],
  };
}
