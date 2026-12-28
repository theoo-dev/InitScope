import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_CONFIGURABLE_DISCOVERY_LIMITS,
  DEFAULT_REPOSITORY_CONFIG,
  MAX_CONFIGURABLE_DISCOVERY_LIMITS,
  createStarterConfigTemplate,
  loadConfigSchema,
  validateRepositoryConfig,
} from '../../../src/index.js';

describe('validateRepositoryConfig', () => {
  it('accepts a minimal valid configuration and applies defaults', () => {
    const result = validateRepositoryConfig({ version: 1 });
    expect(result.valid).toBe(true);
    if (!result.valid) {
      return;
    }

    expect(result.config).toEqual(DEFAULT_REPOSITORY_CONFIG);
    expect(Object.isFrozen(result.config)).toBe(true);
    expect(Object.isFrozen(result.config.scan)).toBe(true);
    expect(Object.isFrozen(result.config.scan.exclude)).toBe(true);
    expect(Object.isFrozen(result.config.scan.limits)).toBe(true);
    expect(Object.isFrozen(result.config.checks)).toBe(true);
    expect(Object.isFrozen(result.config.environment)).toBe(true);
    expect(Object.isFrozen(result.config.environment.required)).toBe(true);
    expect(Object.isFrozen(result.config.failurePolicy)).toBe(true);
  });

  it('accepts a fully populated valid configuration and normalizes deterministically', () => {
    const result = validateRepositoryConfig({
      version: 1,
      profile: 'full-stack',
      scan: {
        exclude: ['tmp\\cache\\**', '**/generated/**', 'tmp/cache/**'],
        limits: {
          maxFiles: 5000,
          maxFileSizeBytes: 524_288,
          maxDepth: 12,
          maxDurationMs: 15_000,
        },
      },
      checks: {
        environmentConsistency: true,
        documentationConsistency: false,
        configurationCrossValidation: true,
      },
      environment: {
        required: ['JWT_SECRET', 'DATABASE_URL', 'DATABASE_URL'],
      },
      failurePolicy: {
        failOn: 'warning',
      },
    });

    expect(result.valid).toBe(true);
    if (!result.valid) {
      return;
    }

    expect(result.config).toEqual({
      version: 1,
      profile: 'full-stack',
      scan: {
        exclude: ['**/generated/**', 'tmp/cache/**'],
        limits: {
          maxFiles: 5000,
          maxFileSizeBytes: 524_288,
          maxDepth: 12,
          maxDurationMs: 15_000,
        },
      },
      checks: {
        environmentConsistency: true,
        documentationConsistency: false,
        configurationCrossValidation: true,
      },
      environment: {
        required: ['DATABASE_URL', 'JWT_SECRET'],
      },
      failurePolicy: {
        failOn: 'warning',
      },
    });
  });

  it('validates examples/initscope.config.example.json and createStarterConfigTemplate()', () => {
    const exampleRaw = JSON.parse(
      readFileSync(
        new URL('../../../examples/initscope.config.example.json', import.meta.url),
        'utf8',
      ),
    ) as unknown;

    expect(validateRepositoryConfig(exampleRaw).valid).toBe(true);
    expect(validateRepositoryConfig(createStarterConfigTemplate()).valid).toBe(true);
    expect(loadConfigSchema()['$schema']).toBe('https://json-schema.org/draft/2020-12/schema');
    expect(DEFAULT_CONFIGURABLE_DISCOVERY_LIMITS.maxFiles).toBe(10_000);
    expect(MAX_CONFIGURABLE_DISCOVERY_LIMITS.maxFiles).toBe(100_000);
    expect(MAX_CONFIGURABLE_DISCOVERY_LIMITS.maxFileSizeBytes).toBe(10_485_760);
    expect(MAX_CONFIGURABLE_DISCOVERY_LIMITS.maxDepth).toBe(100);
    expect(MAX_CONFIGURABLE_DISCOVERY_LIMITS.maxDurationMs).toBe(300_000);
  });

  it('rejects non-object values, missing version, and unsupported versions', () => {
    expect(validateRepositoryConfig(null).valid).toBe(false);
    expect(validateRepositoryConfig([]).valid).toBe(false);
    expect(validateRepositoryConfig('invalid').valid).toBe(false);

    const missing = validateRepositoryConfig({});
    expect(missing.valid).toBe(false);
    if (!missing.valid) {
      expect(missing.issues.some((i) => i.path === '/version' && i.keyword === 'required')).toBe(
        true,
      );
    }

    for (const badVersion of [0, 2, 99]) {
      const res = validateRepositoryConfig({ version: badVersion });
      expect(res.valid).toBe(false);
      if (!res.valid) {
        expect(
          res.issues.some((i) => i.path === '/version' && i.keyword === 'unsupportedVersion'),
        ).toBe(true);
      }
    }

    const stringVersion = validateRepositoryConfig({ version: '1' });
    expect(stringVersion.valid).toBe(false);
  });

  it('rejects unknown/unsupported properties, deferred Docker options, and containerized profile', () => {
    const extraTop = validateRepositoryConfig({ version: 1, unknownProp: true });
    expect(extraTop.valid).toBe(false);
    if (!extraTop.valid) {
      expect(extraTop.issues.some((i) => i.path === '/unknownProp')).toBe(true);
    }

    const extraNested = validateRepositoryConfig({
      version: 1,
      checks: { dockerRelationships: true, unknownCheck: false },
    });
    expect(extraNested.valid).toBe(false);
    if (!extraNested.valid) {
      expect(
        extraNested.issues.some(
          (i) => i.path === '/checks/dockerRelationships' && i.message.includes('FR-009'),
        ),
      ).toBe(true);
      expect(extraNested.issues.some((i) => i.path === '/checks/unknownCheck')).toBe(true);
    }

    const containerized = validateRepositoryConfig({ version: 1, profile: 'containerized' });
    expect(containerized.valid).toBe(false);
    if (!containerized.valid) {
      expect(
        containerized.issues.some((i) => i.path === '/profile' && i.message.includes('FR-009')),
      ).toBe(true);
    }
  });

  it('rejects prototype pollution keys and circular references', () => {
    const protoParsed = JSON.parse('{"version":1,"__proto__":{"polluted":true}}') as unknown;
    const protoRes = validateRepositoryConfig(protoParsed);
    expect(protoRes.valid).toBe(false);
    if (!protoRes.valid) {
      expect(protoRes.issues.some((i) => i.keyword === 'forbiddenKey')).toBe(true);
    }

    const ctorParsed = JSON.parse('{"version":1,"checks":{"constructor":{}}}') as unknown;
    const ctorRes = validateRepositoryConfig(ctorParsed);
    expect(ctorRes.valid).toBe(false);
    if (!ctorRes.valid) {
      expect(ctorRes.issues.some((i) => i.keyword === 'forbiddenKey')).toBe(true);
    }

    const circular: Record<string, unknown> = { version: 1 };
    circular['scan'] = circular;
    const circRes = validateRepositoryConfig(circular);
    expect(circRes.valid).toBe(false);
    if (!circRes.valid) {
      expect(circRes.issues.some((i) => i.keyword === 'circularReference')).toBe(true);
    }
  });

  it('rejects invalid enum values, property types, and numeric limits', () => {
    expect(validateRepositoryConfig({ version: 1, profile: 'python' }).valid).toBe(false);
    expect(validateRepositoryConfig({ version: 1, failurePolicy: { failOn: 'info' } }).valid).toBe(
      false,
    );
    expect(
      validateRepositoryConfig({ version: 1, checks: { environmentConsistency: 'yes' } }).valid,
    ).toBe(false);

    const badLimits = [
      { maxFiles: 0 },
      { maxFiles: -1 },
      { maxFiles: 1.5 },
      { maxFiles: 100_001 },
      { maxFileSizeBytes: 0 },
      { maxFileSizeBytes: 10_485_761 },
      { maxDepth: -1 },
      { maxDepth: 101 },
      { maxDurationMs: 0 },
      { maxDurationMs: 300_001 },
    ];
    for (const limits of badLimits) {
      expect(validateRepositoryConfig({ version: 1, scan: { limits } }).valid).toBe(false);
    }
    expect(validateRepositoryConfig({ version: 1, scan: { limits: { maxDepth: 0 } } }).valid).toBe(
      true,
    );
  });

  it('rejects unsafe scan.exclude patterns and secret-like environment.required entries', () => {
    const badExcludes = [
      '   ',
      '#comment',
      '!node_modules/**',
      '../outside/**',
      '/../outside',
      'apps/../../secret',
      'C:\\Windows\\System32',
      '\\\\server\\share\\dir',
      '//server/share/dir',
      '.',
      './',
      '/',
      '\\',
      'foo\nbar',
      'foo\0bar',
    ];
    for (const pattern of badExcludes) {
      const res = validateRepositoryConfig({ version: 1, scan: { exclude: [pattern] } });
      expect(res.valid, `expected exclude pattern ${JSON.stringify(pattern)} to fail`).toBe(false);
    }

    const rootAnchoredExcludes = ['/generated', '/generated/', '/generated/**', '/etc/**'];
    const anchoredRes = validateRepositoryConfig({
      version: 1,
      scan: { exclude: rootAnchoredExcludes },
    });
    expect(anchoredRes.valid).toBe(true);
    if (anchoredRes.valid) {
      expect(anchoredRes.config.scan.exclude).toEqual([
        '/etc/**',
        '/generated',
        '/generated/',
        '/generated/**',
      ]);
    }

    const secretAssign = validateRepositoryConfig({
      version: 1,
      environment: { required: ['API_KEY=super-secret-value'] },
    });
    expect(secretAssign.valid).toBe(false);
    if (!secretAssign.valid) {
      expect(secretAssign.issues.some((i) => i.keyword === 'secretSafety')).toBe(true);
      expect(JSON.stringify(secretAssign.issues)).not.toContain('super-secret-value');
    }

    expect(
      validateRepositoryConfig({ version: 1, environment: { required: ['123INVALID'] } }).valid,
    ).toBe(false);
  });

  it('rejects non-plain objects with inherited prototype properties and deeply nested objects', () => {
    const inherited = Object.create({ profile: 'invalid' }) as Record<string, unknown>;
    inherited['version'] = 1;
    expect(validateRepositoryConfig(inherited).valid).toBe(false);

    const nestedInherited = Object.create({ environmentConsistency: 'invalid' }) as Record<
      string,
      unknown
    >;
    expect(validateRepositoryConfig({ version: 1, checks: nestedInherited }).valid).toBe(false);

    let deep: Record<string, unknown> = { leaf: true };
    for (let i = 0; i < 20; i += 1) {
      deep = { child: deep };
    }
    const deepRes = validateRepositoryConfig({ version: 1, scan: deep });
    expect(deepRes.valid).toBe(false);
    if (!deepRes.valid) {
      expect(deepRes.issues.some((i) => i.keyword === 'maxDepth')).toBe(true);
    }

    const tooManyExcludes = Array.from({ length: 201 }, (_, i) => `dir-${i}`);
    expect(validateRepositoryConfig({ version: 1, scan: { exclude: tooManyExcludes } }).valid).toBe(
      false,
    );

    // Shared DAG reference should not trigger circularReference
    const sharedLimits = { maxFiles: 100 };
    const dagConfig = {
      version: 1,
      scan: { limits: sharedLimits },
    };
    expect(validateRepositoryConfig(dagConfig).valid).toBe(true);
  });

  it('produces identical validation issue ordering across repeated calls', () => {
    const invalid = {
      version: 2,
      zUnknown: true,
      aUnknown: true,
      profile: 'containerized',
    };
    const first = validateRepositoryConfig(invalid);
    const second = validateRepositoryConfig(invalid);
    expect(first).toEqual(second);
  });
});
