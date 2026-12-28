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

  it('distinguishes incomplete vs complete discovery for ENV001 and isolates per-scope example read failures', async () => {
    await mkdir(path.join(tempRoot, 'src'), { recursive: true });
    await writeFile(path.join(tempRoot, 'package.json'), '{}', 'utf8');
    await writeFile(path.join(tempRoot, 'src', 'app.js'), 'process.env.MISSING_VAR;\n', 'utf8');

    const completeNoEx = await discoverRepository(tempRoot);
    const completeRes = await evaluateEnvironmentConsistency(completeNoEx);
    const completeEnv001 = completeRes.findings.find((f) => f.ruleId === 'ENV001');
    expect(completeEnv001?.status).toBe('warning');
    expect(completeEnv001?.severity).toBe('warning');
    expect(completeEnv001?.confidence).toBe('high');

    // Incomplete discovery with NO example env file in inventory -> not_checked, low confidence
    const incompleteNoEx = {
      ...completeNoEx,
      complete: false,
      truncatedReasons: ['max_files' as const],
    };
    const incompleteNoExRes = await evaluateEnvironmentConsistency(incompleteNoEx);
    const incEnv001 = incompleteNoExRes.findings.find((f) => f.ruleId === 'ENV001');
    expect(incEnv001?.status).toBe('not_checked');
    expect(incEnv001?.severity).toBe('warning');
    expect(incEnv001?.confidence).toBe('low');
    expect(incEnv001?.message.toLowerCase()).toContain('incomplete');

    // Incomplete discovery with a valid, completely parsed .env.example -> warning, medium confidence (ENV002 suppressed)
    await writeFile(path.join(tempRoot, '.env.example'), 'UNUSED_VAR=\n', 'utf8');
    const withEx = await discoverRepository(tempRoot);
    const incompleteWithEx = {
      ...withEx,
      complete: false,
      truncatedReasons: ['max_depth' as const],
    };
    const incWithExRes = await evaluateEnvironmentConsistency(incompleteWithEx);
    const incWithExEnv001 = incWithExRes.findings.find((f) => f.ruleId === 'ENV001');
    expect(incWithExEnv001?.status).toBe('warning');
    expect(incWithExEnv001?.severity).toBe('warning');
    expect(incWithExEnv001?.confidence).toBe('medium');
    expect(incWithExRes.findings.some((f) => f.ruleId === 'ENV002')).toBe(false);

    // Incomplete discovery with ambiguous root-level example file and subproject without local example file
    const multiRoot = path.join(tempRoot, 'multi-inc');
    await mkdir(path.join(multiRoot, 'apps', 'web'), { recursive: true });
    await mkdir(path.join(multiRoot, 'services', 'api'), { recursive: true });
    await writeFile(path.join(multiRoot, '.env.example'), 'WEB_VAR=\n', 'utf8');
    await writeFile(path.join(multiRoot, 'apps', 'web', 'package.json'), '{}', 'utf8');
    await writeFile(
      path.join(multiRoot, 'apps', 'web', 'index.js'),
      'process.env.WEB_VAR;\n',
      'utf8',
    );
    await writeFile(path.join(multiRoot, 'services', 'api', 'composer.json'), '{}', 'utf8');
    await writeFile(
      path.join(multiRoot, 'services', 'api', 'index.php'),
      '<?php getenv("API_VAR");\n',
      'utf8',
    );
    const multiDisc = {
      ...(await discoverRepository(multiRoot)),
      complete: false,
      truncatedReasons: ['max_files' as const],
    };
    const multiRes = await evaluateEnvironmentConsistency(multiDisc);
    const webAmbig = multiRes.findings.find(
      (f) => f.ruleId === 'ENV001' && f.file === 'apps/web/index.js',
    );
    expect(webAmbig?.status).toBe('not_checked');
    expect(webAmbig?.confidence).toBe('low');

    // Per-scope example read failure: services/api fails, apps/web parses cleanly
    await rm(path.join(multiRoot, '.env.example'));
    await writeFile(path.join(multiRoot, 'apps', 'web', '.env.example'), 'OTHER_WEB=\n', 'utf8');
    await writeFile(path.join(multiRoot, 'services', 'api', '.env.example'), 'API_VAR=\n', 'utf8');
    const perScopeDisc = await discoverRepository(multiRoot);
    const failApiExFs: DiscoveryFsAdapter = {
      ...defaultDiscoveryFs,
      open: async (targetPath, flags) => {
        if (targetPath.replaceAll('\\', '/').endsWith('services/api/.env.example')) {
          throw Object.assign(new Error('Permission denied'), { code: 'EACCES' });
        }
        return defaultDiscoveryFs.open(targetPath, flags);
      },
    };
    const perScopeRes = await evaluateEnvironmentConsistency(perScopeDisc, { fs: failApiExFs });
    const webFinding = perScopeRes.findings.find(
      (f) => f.ruleId === 'ENV001' && f.file === 'apps/web/index.js',
    );
    const apiFinding = perScopeRes.findings.find(
      (f) => f.ruleId === 'ENV001' && f.file === 'services/api/index.php',
    );
    expect(webFinding?.status).toBe('warning');
    expect(webFinding?.confidence).toBe('high');
    expect(apiFinding?.status).toBe('not_checked');
    expect(apiFinding?.confidence).toBe('low');
  });

  it('surfaces ENV003 for dynamic access in unscoped shared root files without associating them to sibling subprojects', async () => {
    await mkdir(path.join(tempRoot, 'apps', 'web'), { recursive: true });
    await mkdir(path.join(tempRoot, 'services', 'api'), { recursive: true });
    await writeFile(path.join(tempRoot, 'apps', 'web', 'package.json'), '{}', 'utf8');
    await writeFile(path.join(tempRoot, 'apps', 'web', '.env.example'), 'WEB_KEY=\n', 'utf8');
    await writeFile(path.join(tempRoot, 'services', 'api', 'pom.xml'), '<project/>', 'utf8');
    await writeFile(path.join(tempRoot, 'services', 'api', '.env.example'), 'API_KEY=\n', 'utf8');

    await writeFile(
      path.join(tempRoot, 'SharedEnv.java'),
      [
        'class SharedEnv {',
        '  String get(String variable) {',
        '    String a = System.getenv("API_KEY");',
        '    return System.getenv(variable);',
        '  }',
        '}',
      ].join('\n'),
      'utf8',
    );
    await writeFile(
      path.join(tempRoot, 'shared.js'),
      [
        'export const a = process.env.WEB_KEY;',
        'export const b = process.env[dynamicKey];',
        'export const c = process.env[otherKey];',
      ].join('\n'),
      'utf8',
    );

    const disc = await discoverRepository(tempRoot);
    const reversed = { ...disc, files: [...disc.files].reverse() };

    const r1 = await evaluateEnvironmentConsistency(disc);
    const r2 = await evaluateEnvironmentConsistency(reversed);
    expect(r2).toEqual(r1);

    // Unscoped files must NOT appear in any subproject scope or be checked against sibling example files
    for (const scope of r1.scopes) {
      expect(scope.sourceFiles).not.toContain('SharedEnv.java');
      expect(scope.sourceFiles).not.toContain('shared.js');
    }
    expect(
      r1.findings.some(
        (f) => f.ruleId === 'ENV001' && (f.file === 'SharedEnv.java' || f.file === 'shared.js'),
      ),
    ).toBe(false);

    // Dynamic accesses from both unscoped root files MUST still emit ENV003 (not_checked, info, no duplicates)
    const env003 = r1.findings.filter((f) => f.ruleId === 'ENV003');
    expect(env003).toHaveLength(2);
    const javaDyn = env003.find((f) => f.file === 'SharedEnv.java');
    const jsDyn = env003.find((f) => f.file === 'shared.js');
    expect(javaDyn).toMatchObject({
      ruleId: 'ENV003',
      status: 'not_checked',
      severity: 'info',
      file: 'SharedEnv.java',
      line: 4,
      confidence: 'low',
    });
    expect(jsDyn).toMatchObject({
      ruleId: 'ENV003',
      status: 'not_checked',
      severity: 'info',
      file: 'shared.js',
      line: 2,
      confidence: 'low',
    });
    expect(jsDyn?.evidence).toContain('2x');
  });

  it('handles UNREADABLE_DIRECTORY, unassociated root .env.example read failure, and globalMissingRequired under incomplete discovery', async () => {
    // 1. UNREADABLE_DIRECTORY inside scope: no example file -> not_checked/low; with example file -> warning/medium
    await mkdir(path.join(tempRoot, 'single', 'src'), { recursive: true });
    await writeFile(path.join(tempRoot, 'single', 'package.json'), '{}', 'utf8');
    await writeFile(
      path.join(tempRoot, 'single', 'src', 'app.js'),
      'process.env.MISSING;\n',
      'utf8',
    );

    const singleNoEx = await discoverRepository(path.join(tempRoot, 'single'));
    const unreadableNoExRes = await evaluateEnvironmentConsistency({
      ...singleNoEx,
      diagnostics: [
        ...singleNoEx.diagnostics,
        { code: 'UNREADABLE_DIRECTORY', message: 'Permission denied', path: 'src/hidden' },
      ],
    });
    expect(unreadableNoExRes.findings.find((f) => f.ruleId === 'ENV001')).toMatchObject({
      status: 'not_checked',
      confidence: 'low',
    });

    await writeFile(path.join(tempRoot, 'single', '.env.example'), 'PRESENT=\n', 'utf8');
    const singleWithEx = await discoverRepository(path.join(tempRoot, 'single'));
    const unreadableWithExRes = await evaluateEnvironmentConsistency({
      ...singleWithEx,
      diagnostics: [
        ...singleWithEx.diagnostics,
        { code: 'UNREADABLE_DIRECTORY', message: 'Permission denied', path: 'src/hidden' },
      ],
    });
    expect(unreadableWithExRes.findings.find((f) => f.ruleId === 'ENV001')).toMatchObject({
      status: 'warning',
      confidence: 'medium',
    });

    // 2. Unassociated root .env.example SAFE_READ_FAILED: subproject without local example -> not_checked/low; sibling with local example -> warning/high
    const multiRoot = path.join(tempRoot, 'multi-root-fail');
    await mkdir(path.join(multiRoot, 'apps', 'web'), { recursive: true });
    await mkdir(path.join(multiRoot, 'services', 'api'), { recursive: true });
    await writeFile(path.join(multiRoot, '.env.example'), 'ROOT_VAR=\n', 'utf8');
    await writeFile(path.join(multiRoot, 'apps', 'web', 'package.json'), '{}', 'utf8');
    await writeFile(
      path.join(multiRoot, 'apps', 'web', 'index.js'),
      'process.env.WEB_MISSING;\n',
      'utf8',
    );
    await writeFile(path.join(multiRoot, 'services', 'api', 'composer.json'), '{}', 'utf8');
    await writeFile(path.join(multiRoot, 'services', 'api', '.env.example'), 'OTHER=\n', 'utf8');
    await writeFile(
      path.join(multiRoot, 'services', 'api', 'index.php'),
      '<?php getenv("API_MISSING");\n',
      'utf8',
    );

    const multiDisc = await discoverRepository(multiRoot);
    const failRootExFs: DiscoveryFsAdapter = {
      ...defaultDiscoveryFs,
      open: async (targetPath, flags) => {
        if (targetPath === path.join(multiRoot, '.env.example')) {
          throw Object.assign(new Error('Permission denied'), { code: 'EACCES' });
        }
        return defaultDiscoveryFs.open(targetPath, flags);
      },
    };
    const rootFailRes = await evaluateEnvironmentConsistency(multiDisc, { fs: failRootExFs });
    expect(
      rootFailRes.findings.find((f) => f.ruleId === 'ENV001' && f.file === 'apps/web/index.js'),
    ).toMatchObject({ status: 'not_checked', confidence: 'low' });
    expect(
      rootFailRes.findings.find(
        (f) => f.ruleId === 'ENV001' && f.file === 'services/api/index.php',
      ),
    ).toMatchObject({ status: 'warning', confidence: 'high' });

    // 3. globalMissingRequired under incomplete discovery / UNREADABLE_DIRECTORY
    const noExMulti = path.join(tempRoot, 'multi-no-ex');
    await mkdir(path.join(noExMulti, 'apps', 'web'), { recursive: true });
    await mkdir(path.join(noExMulti, 'services', 'api'), { recursive: true });
    await writeFile(path.join(noExMulti, 'apps', 'web', 'package.json'), '{}', 'utf8');
    await writeFile(path.join(noExMulti, 'services', 'api', 'composer.json'), '{}', 'utf8');
    const noExMultiDisc = await discoverRepository(noExMulti);

    const globalIncNoEx = await evaluateEnvironmentConsistency(
      {
        ...noExMultiDisc,
        diagnostics: [
          ...noExMultiDisc.diagnostics,
          { code: 'UNREADABLE_DIRECTORY', message: 'Permission denied', path: 'apps/hidden' },
        ],
      },
      { requiredVariables: ['GLOBAL_REQ'] },
    );
    expect(globalIncNoEx.findings.find((f) => f.ruleId === 'ENV001')).toMatchObject({
      status: 'not_checked',
      confidence: 'low',
    });

    await writeFile(path.join(noExMulti, 'apps', 'web', '.env.example'), 'WEB_ONLY=\n', 'utf8');
    const withExMultiDisc = await discoverRepository(noExMulti);
    const globalIncWithEx = await evaluateEnvironmentConsistency(
      {
        ...withExMultiDisc,
        complete: false,
        truncatedReasons: ['max_files' as const],
      },
      { requiredVariables: ['GLOBAL_REQ'] },
    );
    expect(globalIncWithEx.findings.find((f) => f.ruleId === 'ENV001')).toMatchObject({
      status: 'warning',
      confidence: 'medium',
    });
  });
});
