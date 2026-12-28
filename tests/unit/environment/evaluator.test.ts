import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  defaultDiscoveryFs,
  discoverRepository,
  type DiscoveryFsAdapter,
} from '../../../src/core/discovery/index.js';
import { createScanReport } from '../../../src/core/domain/index.js';
import {
  evaluateEnvironmentConsistency,
  ENVIRONMENT_RULES,
  getEnvironmentRule,
} from '../../../src/core/environment/index.js';
import { validateScanReport } from '../../../src/core/reports/index.js';

describe('ENVIRONMENT_RULES', () => {
  it('defines ENV001, ENV002, and ENV003 with valid environment category metadata', () => {
    expect(ENVIRONMENT_RULES.map((r) => r.id)).toEqual(['ENV001', 'ENV002', 'ENV003']);
    expect(getEnvironmentRule('ENV001').defaultSeverity).toBe('warning');
    expect(getEnvironmentRule('ENV002').defaultSeverity).toBe('info');
    expect(getEnvironmentRule('ENV003').defaultSeverity).toBe('info');
    expect(() => getEnvironmentRule('ENV999' as 'ENV001')).toThrow(RangeError);
  });
});

describe('evaluateEnvironmentConsistency', () => {
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), 'initscope-env-eval-'));
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it('emits schema-valid ENV001, ENV002, and ENV003 findings and supports explicit requiredVariables', async () => {
    await mkdir(path.join(tempRoot, 'src'), { recursive: true });
    await writeFile(
      path.join(tempRoot, 'package.json'),
      JSON.stringify({ name: 'demo-app' }),
      'utf8',
    );
    await writeFile(
      path.join(tempRoot, '.env.example'),
      ['PORT=', 'UNUSED_VAR=', 'REQUIRED_DOC_VAR='].join('\n'),
      'utf8',
    );
    await writeFile(
      path.join(tempRoot, 'src', 'index.ts'),
      [
        'const port = process.env.PORT;',
        'const missing1 = process.env.MISSING_VAR;',
        'const missing2 = process.env["MISSING_VAR"];',
        'const dyn1 = process.env[key1];',
        'const dyn2 = process.env[key2];',
      ].join('\n'),
      'utf8',
    );

    const discovery = await discoverRepository(tempRoot);
    const result = await evaluateEnvironmentConsistency(discovery, {
      requiredVariables: ['REQUIRED_DOC_VAR', 'REQUIRED_MISSING_VAR', 'bad-name!'],
    });

    const env001 = result.findings.filter((f) => f.ruleId === 'ENV001');
    const env002 = result.findings.filter((f) => f.ruleId === 'ENV002');
    const env003 = result.findings.filter((f) => f.ruleId === 'ENV003');

    // MISSING_VAR aggregated once + REQUIRED_MISSING_VAR
    expect(env001).toHaveLength(2);
    expect(env001.every((f) => f.status === 'warning' && f.severity === 'warning')).toBe(true);
    expect(env001.some((f) => f.evidence.includes('MISSING_VAR') && f.line === 2)).toBe(true);
    expect(
      env001.some((f) => f.evidence.includes('REQUIRED_MISSING_VAR') && f.file === undefined),
    ).toBe(true);

    // REQUIRED_DOC_VAR is NOT flagged unused; UNUSED_VAR IS flagged unused
    expect(env002).toHaveLength(1);
    expect(env002[0]?.status).toBe('info');
    expect(env002[0]?.severity).toBe('info');
    expect(env002[0]?.evidence).toContain('UNUSED_VAR');

    // Dynamic accesses aggregated per file + pattern
    expect(env003).toHaveLength(1);
    expect(env003[0]?.status).toBe('not_checked');
    expect(env003[0]?.severity).toBe('info');
    expect(env003[0]?.evidence).toContain('2x');

    // Invalid required variable name diagnosed safely
    expect(result.diagnostics.some((d) => d.code === 'INVALID_REQUIRED_VARIABLE')).toBe(true);

    // Findings validate strictly against Phase 2 canonical report JSON Schema
    const report = createScanReport({
      tool: { name: 'InitScope', version: '0.0.0' },
      ruleSetVersion: '0.1.0',
      project: { name: 'demo-app' },
      profiles: ['node'],
      timestamp: '2026-12-28T00:00:00.000Z',
      findings: result.findings,
    });
    const validation = validateScanReport(report);
    expect(validation.valid, JSON.stringify(validation.issues)).toBe(true);
  });

  it('never opens or lstats actual .env files and never leaks sentinel secrets anywhere', async () => {
    const actualSecret = 'ULTRA_SECRET_SENTINEL_ACTUAL_ENV_991122';
    const localSecret = 'ULTRA_SECRET_SENTINEL_LOCAL_ENV_334455';
    const exampleSecret = 'EXAMPLE_SECRET_LIKE_VALUE_556677';

    await mkdir(path.join(tempRoot, 'src'), { recursive: true });
    await writeFile(path.join(tempRoot, 'package.json'), JSON.stringify({ name: 'sec' }), 'utf8');
    await writeFile(path.join(tempRoot, '.env'), `API_KEY=${actualSecret}\n`, 'utf8');
    await writeFile(path.join(tempRoot, '.env.local'), `DB_PASS=${localSecret}\n`, 'utf8');
    await writeFile(path.join(tempRoot, '.env.production'), `JWT=${localSecret}\n`, 'utf8');
    await writeFile(path.join(tempRoot, '.env.example'), `API_KEY=${exampleSecret}\n`, 'utf8');
    await writeFile(
      path.join(tempRoot, 'src', 'app.js'),
      'export const k = process.env.API_KEY;\nexport const m = process.env.OTHER_VAR;\n',
      'utf8',
    );

    const openedPaths: string[] = [];
    const lstatPaths: string[] = [];
    const spyFs: DiscoveryFsAdapter = {
      ...defaultDiscoveryFs,
      open: async (targetPath, flags) => {
        openedPaths.push(path.relative(tempRoot, targetPath).split(path.sep).join('/'));
        return defaultDiscoveryFs.open(targetPath, flags);
      },
      lstat: async (targetPath) => {
        lstatPaths.push(path.relative(tempRoot, targetPath).split(path.sep).join('/'));
        return defaultDiscoveryFs.lstat(targetPath);
      },
    };

    const discovery = await discoverRepository(tempRoot);
    const result = await evaluateEnvironmentConsistency(discovery, { fs: spyFs });

    for (const forbidden of ['.env', '.env.local', '.env.production']) {
      expect(openedPaths).not.toContain(forbidden);
      expect(lstatPaths).not.toContain(forbidden);
    }

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(actualSecret);
    expect(serialized).not.toContain(localSecret);
    expect(serialized).not.toContain(exampleSecret);
  });

  it('isolates sibling subprojects and handles ambiguous root example files conservatively', async () => {
    await mkdir(path.join(tempRoot, 'apps', 'web', 'src'), { recursive: true });
    await mkdir(path.join(tempRoot, 'services', 'api', 'src'), { recursive: true });
    await writeFile(path.join(tempRoot, 'apps', 'web', 'package.json'), '{}', 'utf8');
    await writeFile(path.join(tempRoot, 'apps', 'web', '.env.example'), 'WEB_KEY=\n', 'utf8');
    await writeFile(
      path.join(tempRoot, 'apps', 'web', 'src', 'main.ts'),
      'process.env.WEB_KEY; process.env.API_KEY;\n',
      'utf8',
    );

    await writeFile(path.join(tempRoot, 'services', 'api', 'composer.json'), '{}', 'utf8');
    await writeFile(path.join(tempRoot, 'services', 'api', '.env.example'), 'API_KEY=\n', 'utf8');
    await writeFile(
      path.join(tempRoot, 'services', 'api', 'src', 'index.php'),
      '<?php getenv("API_KEY"); ?>\n',
      'utf8',
    );

    const discovery = await discoverRepository(tempRoot);
    const isolated = await evaluateEnvironmentConsistency(discovery);

    // apps/web referencing API_KEY must NOT be satisfied by services/api/.env.example
    const webMissing = isolated.findings.find(
      (f) => f.ruleId === 'ENV001' && f.file === 'apps/web/src/main.ts',
    );
    expect(webMissing?.status).toBe('warning');
    expect(webMissing?.evidence).toContain('API_KEY');
    expect(isolated.findings.some((f) => f.file === 'services/api/src/index.php')).toBe(false);

    // Ambiguous root .env.example when only subprojects exist
    await rm(path.join(tempRoot, 'apps', 'web', '.env.example'));
    await writeFile(path.join(tempRoot, '.env.example'), 'WEB_KEY=\n', 'utf8');
    const discovery2 = await discoverRepository(tempRoot);
    const ambiguous = await evaluateEnvironmentConsistency(discovery2);
    expect(ambiguous.diagnostics.some((d) => d.code === 'AMBIGUOUS_PROJECT_ASSOCIATION')).toBe(
      true,
    );
    expect(
      ambiguous.findings.some(
        (f) =>
          f.ruleId === 'ENV001' && f.status === 'not_checked' && f.file === 'apps/web/src/main.ts',
      ),
    ).toBe(true);
  });

  it('produces identical deterministic results regardless of inventory order and enforces limits', async () => {
    await writeFile(path.join(tempRoot, 'package.json'), '{}', 'utf8');
    await writeFile(path.join(tempRoot, '.env.example'), 'A=\nB=\n', 'utf8');
    await writeFile(path.join(tempRoot, 'a.js'), 'process.env.A; process.env.C;\n', 'utf8');
    await writeFile(path.join(tempRoot, 'b.js'), 'process.env.D;\n', 'utf8');

    const discovery = await discoverRepository(tempRoot);
    const reversed = { ...discovery, files: [...discovery.files].reverse() };

    const r1 = await evaluateEnvironmentConsistency(discovery);
    const r2 = await evaluateEnvironmentConsistency(reversed);
    expect(r2).toEqual(r1);

    const limited = await evaluateEnvironmentConsistency(discovery, {
      limits: { maxSourceFiles: 1, maxExampleFiles: 1 },
    });
    expect(limited.truncated).toBe(true);
    expect(limited.truncatedReasons).toContain('max_source_files');
    // ENV002 unused checks suppressed when source scan is truncated
    expect(limited.findings.some((f) => f.ruleId === 'ENV002')).toBe(false);

    const byteLimited = await evaluateEnvironmentConsistency(discovery, {
      limits: { maxAggregateBytes: 5 },
    });
    expect(byteLimited.truncated).toBe(true);
    expect(byteLimited.truncatedReasons).toContain('max_aggregate_bytes');
  });

  it('suppresses ENV002 on SAFE_READ_FAILED and downgrades ENV001 to not_checked when example parsing is incomplete', async () => {
    await mkdir(path.join(tempRoot, 'src'), { recursive: true });
    await writeFile(path.join(tempRoot, 'package.json'), '{}', 'utf8');
    await writeFile(path.join(tempRoot, '.env.example'), 'BIG_VAR=\n', 'utf8');
    await writeFile(
      path.join(tempRoot, 'src', 'big.ts'),
      'export const x = process.env.BIG_VAR;\n',
      'utf8',
    );

    const discovery = await discoverRepository(tempRoot);
    const failSourceFs: DiscoveryFsAdapter = {
      ...defaultDiscoveryFs,
      open: async (targetPath, flags) => {
        if (targetPath.endsWith('big.ts')) {
          throw Object.assign(new Error('Permission denied'), { code: 'EACCES' });
        }
        return defaultDiscoveryFs.open(targetPath, flags);
      },
    };
    const failedSrcRes = await evaluateEnvironmentConsistency(discovery, { fs: failSourceFs });
    expect(failedSrcRes.diagnostics.some((d) => d.code === 'SAFE_READ_FAILED')).toBe(true);
    expect(failedSrcRes.findings.some((f) => f.ruleId === 'ENV002')).toBe(false);

    const failExampleFs: DiscoveryFsAdapter = {
      ...defaultDiscoveryFs,
      open: async (targetPath, flags) => {
        if (targetPath.endsWith('.env.example')) {
          throw Object.assign(new Error('Permission denied'), { code: 'EACCES' });
        }
        return defaultDiscoveryFs.open(targetPath, flags);
      },
    };
    const failedExRes = await evaluateEnvironmentConsistency(discovery, { fs: failExampleFs });
    const env001 = failedExRes.findings.find((f) => f.ruleId === 'ENV001');
    expect(env001?.status).toBe('not_checked');
    expect(env001?.confidence).toBe('low');
  });

  it('checks requiredVariables against union of subprojects without root manifest and caps message/recommendation length', async () => {
    await mkdir(path.join(tempRoot, 'apps', 'web'), { recursive: true });
    await mkdir(path.join(tempRoot, 'services', 'api'), { recursive: true });
    await writeFile(path.join(tempRoot, 'apps', 'web', 'package.json'), '{}', 'utf8');
    await writeFile(path.join(tempRoot, 'apps', 'web', '.env.example'), 'WEB_URL=\n', 'utf8');
    await writeFile(path.join(tempRoot, 'services', 'api', 'composer.json'), '{}', 'utf8');
    await writeFile(
      path.join(tempRoot, 'services', 'api', '.env.example'),
      'DATABASE_URL=\n',
      'utf8',
    );

    const discovery = await discoverRepository(tempRoot);
    const res = await evaluateEnvironmentConsistency(discovery, {
      requiredVariables: ['DATABASE_URL', 'GLOBAL_MISSING_REQ'],
    });
    const env001 = res.findings.filter((f) => f.ruleId === 'ENV001');
    expect(env001).toHaveLength(1);
    expect(env001[0]?.evidence).toContain('GLOBAL_MISSING_REQ');

    // Schema bounds test with 25 long nested .env.example paths
    const longDir = `deep/${'segment-name/'.repeat(6)}`;
    const manyExDir = path.join(tempRoot, 'long-proj');
    await mkdir(manyExDir, { recursive: true });
    await writeFile(path.join(manyExDir, 'package.json'), '{}', 'utf8');
    await writeFile(path.join(manyExDir, 'index.js'), 'process.env.MISSING_LONG;\n', 'utf8');
    for (let i = 0; i < 25; i += 1) {
      const sub = path.join(manyExDir, longDir, `dir-${i}`);
      await mkdir(sub, { recursive: true });
      await writeFile(path.join(sub, '.env.example'), `VAR_${i}=\n`, 'utf8');
    }
    const longDisc = await discoverRepository(manyExDir);
    const longRes = await evaluateEnvironmentConsistency(longDisc);
    const report = createScanReport({
      tool: { name: 'InitScope', version: '0.0.0' },
      ruleSetVersion: '0.1.0',
      project: { name: 'long-proj' },
      profiles: ['node'],
      timestamp: '2026-12-28T00:00:00.000Z',
      findings: longRes.findings,
    });
    const validation = validateScanReport(report);
    expect(validation.valid, JSON.stringify(validation.issues)).toBe(true);
  });
});
