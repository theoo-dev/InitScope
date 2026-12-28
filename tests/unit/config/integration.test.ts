import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  CONFIG_FILENAME,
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
});
