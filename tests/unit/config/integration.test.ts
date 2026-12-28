import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  CONFIG_FILENAME,
  DEFAULT_DISCOVERY_LIMITS,
  DEFAULT_DOCUMENTATION_LIMITS,
  DEFAULT_ENVIRONMENT_LIMITS,
  buildConfigurationCrossValidationOptionsFromConfig,
  buildDiscoveryOptionsFromConfig,
  buildEnvironmentOptionsFromConfig,
  buildProfileSelectionOptionsFromConfig,
  createConfigExclusionMatcher,
  discoverRepository,
  evaluateConfigurationCrossValidation,
  evaluateEnvironmentConsistency,
  fingerprintRepository,
  getEnabledAnalysisChecks,
  isExcludedByConfig,
  loadRepositoryConfig,
  parseRepositoryMetadata,
  selectProfiles,
  validateRepositoryConfig,
} from '../../../src/index.js';

describe('repository configuration integration with Phases 3–8', () => {
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), 'initscope-config-int-'));
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it('applies scan.exclude and scan.limits through discoverRepository while preserving built-in exclusions', async () => {
    await mkdir(path.join(tempRoot, 'node_modules', 'pkg'), { recursive: true });
    await writeFile(path.join(tempRoot, 'node_modules', 'pkg', 'index.js'), 'x', 'utf8');
    await mkdir(path.join(tempRoot, 'generated'), { recursive: true });
    await writeFile(path.join(tempRoot, 'generated', 'out.ts'), 'export {};\n', 'utf8');
    await mkdir(path.join(tempRoot, 'src'), { recursive: true });
    await writeFile(path.join(tempRoot, 'src', 'index.ts'), 'export const ok = true;\n', 'utf8');
    await writeFile(
      path.join(tempRoot, CONFIG_FILENAME),
      JSON.stringify({
        version: 1,
        scan: {
          exclude: ['generated/**'],
          limits: { maxFiles: 10 },
        },
      }),
      'utf8',
    );

    const resolved = await loadRepositoryConfig({ targetPath: tempRoot });
    const discovery = await discoverRepository(tempRoot, buildDiscoveryOptionsFromConfig(resolved));

    expect(discovery.files.map((f) => f.path)).toEqual([CONFIG_FILENAME, 'src/index.ts']);
    expect(discovery.stats.excludedByDefaultCount).toBe(1);
    expect(discovery.stats.excludedByConfigCount).toBe(1);
    expect(discovery.diagnostics.some((d) => d.code === 'EXCLUDED_BY_CONFIG')).toBe(true);
    expect(discovery.limits.maxFiles).toBe(10);
  });

  it('integrates profile, environment.required, and check toggles with Phases 4, 6, 7, and 8 without reading .env', async () => {
    await writeFile(
      path.join(tempRoot, 'package.json'),
      JSON.stringify({ name: 'cfg-int', scripts: { build: 'tsc' } }),
      'utf8',
    );
    await writeFile(path.join(tempRoot, '.env'), 'DATABASE_URL=SECRET_SENTINEL_VALUE\n', 'utf8');
    await writeFile(path.join(tempRoot, '.env.example'), 'PORT=\n', 'utf8');
    await writeFile(
      path.join(tempRoot, 'README.md'),
      '```bash\nnpm run nonexistent\n```\n',
      'utf8',
    );
    await writeFile(
      path.join(tempRoot, CONFIG_FILENAME),
      JSON.stringify({
        version: 1,
        profile: 'library',
        checks: {
          environmentConsistency: true,
          documentationConsistency: false,
          configurationCrossValidation: true,
        },
        environment: {
          required: ['DATABASE_URL'],
        },
      }),
      'utf8',
    );

    const resolved = await loadRepositoryConfig({ targetPath: tempRoot });
    const discovery = await discoverRepository(tempRoot, buildDiscoveryOptionsFromConfig(resolved));
    const fingerprint = fingerprintRepository(discovery);
    const profiles = selectProfiles(fingerprint, buildProfileSelectionOptionsFromConfig(resolved));

    expect(profiles.mode).toBe('explicit');
    expect(profiles.requestedProfile).toBe('library');
    expect(profiles.selectedProfiles).toEqual(['library']);

    const metadata = await parseRepositoryMetadata(discovery);
    const envResult = await evaluateEnvironmentConsistency(
      discovery,
      buildEnvironmentOptionsFromConfig(resolved, { metadata }),
    );
    expect(
      envResult.findings.some(
        (f) =>
          f.ruleId === 'ENV001' && f.status === 'warning' && f.message.includes('DATABASE_URL'),
      ),
    ).toBe(true);
    expect(JSON.stringify(envResult)).not.toContain('SECRET_SENTINEL_VALUE');

    const cfgResult = await evaluateConfigurationCrossValidation(
      discovery,
      metadata,
      buildConfigurationCrossValidationOptionsFromConfig(resolved),
    );
    expect(
      cfgResult.findings.some(
        (f) =>
          f.ruleId === 'ENV001' && f.status === 'warning' && f.message.includes('DATABASE_URL'),
      ),
    ).toBe(true);
    // documentationConsistency: false suppresses Phase 7 DOC001 findings
    expect(cfgResult.findings.some((f) => f.ruleId === 'DOC001')).toBe(false);
    expect(JSON.stringify(cfgResult)).not.toContain('SECRET_SENTINEL_VALUE');
    expect(getEnabledAnalysisChecks(resolved)).toEqual({
      environmentConsistency: true,
      documentationConsistency: false,
      configurationCrossValidation: true,
    });
  });

  it('caps environment maxFileSizeBytes, honors environmentConsistency: false, and strips negation patterns', () => {
    const largeLimit = validateRepositoryConfig({
      version: 1,
      scan: { limits: { maxFileSizeBytes: 5_000_000 } },
      checks: { environmentConsistency: false },
    });
    expect(largeLimit.valid).toBe(true);
    if (!largeLimit.valid) {
      return;
    }

    expect(buildEnvironmentOptionsFromConfig(largeLimit.config).limits?.maxFileSizeBytes).toBe(
      DEFAULT_ENVIRONMENT_LIMITS.maxFileSizeBytes,
    );
    expect(
      buildConfigurationCrossValidationOptionsFromConfig(largeLimit.config).includeEnvironment,
    ).toBe(false);

    const smallLimit = validateRepositoryConfig({
      version: 1,
      scan: { limits: { maxFileSizeBytes: 4_096 } },
    });
    expect(smallLimit.valid).toBe(true);
    if (!smallLimit.valid) {
      return;
    }
    expect(buildEnvironmentOptionsFromConfig(smallLimit.config).limits?.maxFileSizeBytes).toBe(
      4_096,
    );

    const matcher = createConfigExclusionMatcher(['!node_modules/**', '#ignored', 'tmp/']);
    expect(isExcludedByConfig(matcher, 'node_modules/a.js', false)).toBe(false);
    expect(isExcludedByConfig(matcher, 'tmp', true)).toBe(true);
    expect(matcher.patternCount).toBe(1);
  });

  it('anchors single leading-slash scan.exclude patterns to the repository root (never OS paths)', async () => {
    await mkdir(path.join(tempRoot, 'generated'), { recursive: true });
    await writeFile(path.join(tempRoot, 'generated', 'root-out.ts'), 'export {};\n', 'utf8');
    await mkdir(path.join(tempRoot, 'packages', 'app', 'generated'), { recursive: true });
    await writeFile(
      path.join(tempRoot, 'packages', 'app', 'generated', 'keep.ts'),
      'export const keep = true;\n',
      'utf8',
    );
    await mkdir(path.join(tempRoot, 'etc'), { recursive: true });
    await writeFile(path.join(tempRoot, 'etc', 'sample.txt'), 'repo-local\n', 'utf8');
    await mkdir(path.join(tempRoot, 'node_modules', 'pkg'), { recursive: true });
    await writeFile(path.join(tempRoot, 'node_modules', 'pkg', 'index.js'), 'x', 'utf8');
    await writeFile(path.join(tempRoot, '.gitignore'), '*.ignored\n', 'utf8');
    await writeFile(path.join(tempRoot, 'temp.ignored'), 'ignored\n', 'utf8');
    await writeFile(
      path.join(tempRoot, CONFIG_FILENAME),
      JSON.stringify({
        version: 1,
        scan: {
          exclude: ['/generated', '/etc/**'],
        },
      }),
      'utf8',
    );

    const resolved = await loadRepositoryConfig({ targetPath: tempRoot });
    const discovery = await discoverRepository(tempRoot, buildDiscoveryOptionsFromConfig(resolved));

    expect(discovery.files.map((f) => f.path)).toEqual([
      '.gitignore',
      CONFIG_FILENAME,
      'packages/app/generated/keep.ts',
    ]);
    expect(discovery.stats.excludedByDefaultCount).toBe(1);
    expect(discovery.stats.excludedByConfigCount).toBe(2);
    expect(discovery.stats.excludedByGitignoreCount).toBe(1);
  });

  it('distinguishes discovery file-size limits from 512 KiB analyzer caps and honors explicit overrides', () => {
    const defaultCfg = validateRepositoryConfig({ version: 1 });
    expect(defaultCfg.valid).toBe(true);
    if (!defaultCfg.valid) {
      return;
    }

    expect(buildDiscoveryOptionsFromConfig(defaultCfg.config).limits?.maxFileSizeBytes).toBe(
      DEFAULT_DISCOVERY_LIMITS.maxFileSizeBytes,
    );
    expect(buildEnvironmentOptionsFromConfig(defaultCfg.config).limits?.maxFileSizeBytes).toBe(
      DEFAULT_ENVIRONMENT_LIMITS.maxFileSizeBytes,
    );
    expect(
      buildConfigurationCrossValidationOptionsFromConfig(defaultCfg.config).environmentOptions
        ?.limits?.maxFileSizeBytes,
    ).toBe(DEFAULT_ENVIRONMENT_LIMITS.maxFileSizeBytes);
    expect(
      buildConfigurationCrossValidationOptionsFromConfig(defaultCfg.config).documentationOptions
        ?.limits?.maxFileSizeBytes,
    ).toBe(DEFAULT_DOCUMENTATION_LIMITS.maxFileSizeBytes);

    const smallCfg = validateRepositoryConfig({
      version: 1,
      scan: { limits: { maxFileSizeBytes: 4_096 } },
    });
    expect(smallCfg.valid).toBe(true);
    if (!smallCfg.valid) {
      return;
    }

    expect(buildDiscoveryOptionsFromConfig(smallCfg.config).limits?.maxFileSizeBytes).toBe(4_096);
    expect(buildEnvironmentOptionsFromConfig(smallCfg.config).limits?.maxFileSizeBytes).toBe(4_096);
    expect(
      buildConfigurationCrossValidationOptionsFromConfig(smallCfg.config).environmentOptions?.limits
        ?.maxFileSizeBytes,
    ).toBe(4_096);
    expect(
      buildConfigurationCrossValidationOptionsFromConfig(smallCfg.config).documentationOptions
        ?.limits?.maxFileSizeBytes,
    ).toBe(4_096);

    const maxCfg = validateRepositoryConfig({
      version: 1,
      scan: {
        exclude: ['tmp/'],
        limits: { maxFileSizeBytes: 10_485_760 },
      },
      checks: {
        environmentConsistency: false,
        documentationConsistency: false,
      },
      environment: { required: ['FROM_CONFIG'] },
    });
    expect(maxCfg.valid).toBe(true);
    if (!maxCfg.valid) {
      return;
    }

    expect(buildDiscoveryOptionsFromConfig(maxCfg.config).limits?.maxFileSizeBytes).toBe(
      10_485_760,
    );
    expect(buildEnvironmentOptionsFromConfig(maxCfg.config).limits?.maxFileSizeBytes).toBe(
      DEFAULT_ENVIRONMENT_LIMITS.maxFileSizeBytes,
    );
    expect(
      buildConfigurationCrossValidationOptionsFromConfig(maxCfg.config).documentationOptions?.limits
        ?.maxFileSizeBytes,
    ).toBe(DEFAULT_DOCUMENTATION_LIMITS.maxFileSizeBytes);

    // Explicit programmatic overrides take precedence over config-derived values
    const discoveryOverride = buildDiscoveryOptionsFromConfig(maxCfg.config, {
      excludePatterns: ['override/'],
      limits: { maxFileSizeBytes: 2_048 },
    });
    expect(discoveryOverride.excludePatterns).toEqual(['override/']);
    expect(discoveryOverride.limits?.maxFileSizeBytes).toBe(2_048);

    const envOverride = buildEnvironmentOptionsFromConfig(maxCfg.config, {
      requiredVariables: ['FROM_OVERRIDE'],
      limits: { maxFileSizeBytes: 8_192 },
    });
    expect(envOverride.requiredVariables).toEqual(['FROM_OVERRIDE']);
    expect(envOverride.limits?.maxFileSizeBytes).toBe(8_192);

    const cfgOverride = buildConfigurationCrossValidationOptionsFromConfig(maxCfg.config, {
      includeEnvironment: true,
      includeDocumentation: true,
      environmentOptions: { limits: { maxFileSizeBytes: 16_384 } },
      documentationOptions: { limits: { maxFileSizeBytes: 32_768 } },
    });
    expect(cfgOverride.includeEnvironment).toBe(true);
    expect(cfgOverride.includeDocumentation).toBe(true);
    expect(cfgOverride.environmentOptions?.limits?.maxFileSizeBytes).toBe(16_384);
    expect(cfgOverride.documentationOptions?.limits?.maxFileSizeBytes).toBe(32_768);
  });
});
