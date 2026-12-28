import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CONFIG_FILENAME,
  RULE_SET_VERSION,
  evaluateConfigurationCrossValidation,
  evaluateDocumentationConsistency,
  evaluateEnvironmentConsistency,
  runRepositoryScan,
  serializeScanReport,
  validateScanReport,
} from '../../../src/index.js';

const FIXED_TIMESTAMP = '2026-12-28T13:00:00.000Z';

describe('runRepositoryScan', () => {
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), 'initscope-scanner-'));
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it('scans valid Node, PHP, Java, generic, multi-ecosystem, and empty repositories cleanly', async () => {
    // Empty repo -> generic, exit 0
    const emptyRes = await runRepositoryScan({
      targetPath: tempRoot,
      toolVersion: '0.0.0',
      now: () => FIXED_TIMESTAMP,
    });
    expect(emptyRes.report.profiles).toEqual(['generic']);
    expect(emptyRes.report.findings).toEqual([]);
    expect(emptyRes.threshold.exitCode).toBe(0);
    expect(validateScanReport(emptyRes.report).valid).toBe(true);

    // Valid Node
    const nodeDir = path.join(tempRoot, 'node-app');
    await mkdir(nodeDir);
    await writeFile(
      path.join(nodeDir, 'package.json'),
      JSON.stringify({ name: 'node-app', engines: { node: '>=24' }, scripts: { test: 'vitest' } }),
      'utf8',
    );
    await writeFile(path.join(nodeDir, 'package-lock.json'), '{}', 'utf8');
    await writeFile(path.join(nodeDir, '.nvmrc'), '24.0.0\n', 'utf8');
    await writeFile(path.join(nodeDir, 'README.md'), '```bash\nnpm test\n```\n', 'utf8');
    const nodeRes = await runRepositoryScan({
      targetPath: nodeDir,
      toolVersion: '0.0.0',
      now: () => FIXED_TIMESTAMP,
    });
    expect(nodeRes.report.profiles).toContain('node');
    expect(nodeRes.threshold.exitCode).toBe(0);
    expect(nodeRes.report.ruleSetVersion).toBe(RULE_SET_VERSION);

    // Valid PHP
    const phpDir = path.join(tempRoot, 'php-app');
    await mkdir(phpDir);
    await writeFile(
      path.join(phpDir, 'composer.json'),
      JSON.stringify({ name: 'acme/php-app', require: { php: '^8.2' } }),
      'utf8',
    );
    await writeFile(path.join(phpDir, 'composer.lock'), '{}', 'utf8');
    await writeFile(path.join(phpDir, '.php-version'), '8.3.0\n', 'utf8');
    const phpRes = await runRepositoryScan({
      targetPath: phpDir,
      toolVersion: '0.0.0',
      now: () => FIXED_TIMESTAMP,
    });
    expect(phpRes.report.profiles).toContain('php');
    expect(phpRes.threshold.exitCode).toBe(0);

    // Valid Java
    const javaDir = path.join(tempRoot, 'java-app');
    await mkdir(javaDir);
    await writeFile(
      path.join(javaDir, 'pom.xml'),
      '<project><properties><maven.compiler.release>21</maven.compiler.release></properties></project>',
      'utf8',
    );
    const javaRes = await runRepositoryScan({
      targetPath: javaDir,
      toolVersion: '0.0.0',
      now: () => FIXED_TIMESTAMP,
    });
    expect(javaRes.report.profiles).toContain('java');
    expect(javaRes.threshold.exitCode).toBe(0);

    // Multi-ecosystem -> full-stack
    const fullDir = path.join(tempRoot, 'full-stack-app');
    await mkdir(fullDir);
    await writeFile(path.join(fullDir, 'package.json'), '{"name":"web"}', 'utf8');
    await writeFile(path.join(fullDir, 'composer.json'), '{"name":"acme/api"}', 'utf8');
    const fullRes = await runRepositoryScan({
      targetPath: fullDir,
      toolVersion: '0.0.0',
      now: () => FIXED_TIMESTAMP,
    });
    expect(fullRes.report.profiles).toContain('full-stack');
    expect(fullRes.report.findings.some((f) => f.ruleId.startsWith('DKR'))).toBe(false);
    expect(fullRes.report.findings.some((f) => f.ruleId.startsWith('FPR'))).toBe(false);
  });

  it('honors config toggles, never invokes disabled evaluators, and reuses precomputed Phase 6/7 results in Phase 8', async () => {
    await writeFile(path.join(tempRoot, 'package.json'), '{"name":"toggles"}', 'utf8');
    await writeFile(
      path.join(tempRoot, CONFIG_FILENAME),
      JSON.stringify({
        version: 1,
        checks: {
          environmentConsistency: false,
          documentationConsistency: false,
          configurationCrossValidation: false,
        },
      }),
      'utf8',
    );

    const envSpy = vi.fn(evaluateEnvironmentConsistency);
    const docSpy = vi.fn(evaluateDocumentationConsistency);
    const cfgSpy = vi.fn(evaluateConfigurationCrossValidation);

    const allOff = await runRepositoryScan({
      targetPath: tempRoot,
      toolVersion: '0.0.0',
      now: () => FIXED_TIMESTAMP,
      evaluators: {
        evaluateEnvironment: envSpy,
        evaluateDocumentation: docSpy,
        evaluateConfiguration: cfgSpy,
      },
    });
    expect(envSpy).not.toHaveBeenCalled();
    expect(docSpy).not.toHaveBeenCalled();
    expect(cfgSpy).not.toHaveBeenCalled();
    expect(allOff.report.findings).toEqual([]);

    // Phase 8 enabled, Phase 6 & 7 enabled -> precomputed results passed into Phase 8
    envSpy.mockClear();
    docSpy.mockClear();
    cfgSpy.mockClear();
    await writeFile(
      path.join(tempRoot, CONFIG_FILENAME),
      JSON.stringify({
        version: 1,
        checks: {
          environmentConsistency: true,
          documentationConsistency: true,
          configurationCrossValidation: true,
        },
      }),
      'utf8',
    );
    await runRepositoryScan({
      targetPath: tempRoot,
      toolVersion: '0.0.0',
      now: () => FIXED_TIMESTAMP,
      evaluators: {
        evaluateEnvironment: envSpy,
        evaluateDocumentation: docSpy,
        evaluateConfiguration: cfgSpy,
      },
    });
    expect(envSpy).toHaveBeenCalledTimes(1);
    expect(docSpy).toHaveBeenCalledTimes(1);
    expect(cfgSpy).toHaveBeenCalledTimes(1);
    const cfgOptions = cfgSpy.mock.calls[0]?.[2];
    expect(cfgOptions?.environmentResult).toBeDefined();
    expect(cfgOptions?.documentationResult).toBeDefined();
    expect(cfgOptions?.includeEnvironment).toBe(true);
    expect(cfgOptions?.includeDocumentation).toBe(true);

    // Phase 8 enabled while Phase 6 disabled and Phase 7 enabled
    envSpy.mockClear();
    docSpy.mockClear();
    cfgSpy.mockClear();
    await writeFile(
      path.join(tempRoot, CONFIG_FILENAME),
      JSON.stringify({
        version: 1,
        checks: {
          environmentConsistency: false,
          documentationConsistency: true,
          configurationCrossValidation: true,
        },
      }),
      'utf8',
    );
    await runRepositoryScan({
      targetPath: tempRoot,
      toolVersion: '0.0.0',
      now: () => FIXED_TIMESTAMP,
      evaluators: {
        evaluateEnvironment: envSpy,
        evaluateDocumentation: docSpy,
        evaluateConfiguration: cfgSpy,
      },
    });
    expect(envSpy).not.toHaveBeenCalled();
    expect(docSpy).toHaveBeenCalledTimes(1);
    expect(cfgSpy).toHaveBeenCalledTimes(1);
    expect(cfgSpy.mock.calls[0]?.[2]?.includeEnvironment).toBe(false);
    expect(cfgSpy.mock.calls[0]?.[2]?.includeDocumentation).toBe(true);
  });

  it('produces deterministic canonical JSON without leaking .env secrets or absolute paths, and leaves repo untouched', async () => {
    const repoDir = path.join(tempRoot, 'privacy-repo');
    await mkdir(repoDir);
    await writeFile(
      path.join(repoDir, 'package.json'),
      JSON.stringify({ name: 'privacy-repo', scripts: { build: 'tsc' } }),
      'utf8',
    );
    await writeFile(path.join(repoDir, '.env'), 'SECRET_TOKEN=NEVER_LEAK_ME_12345\n', 'utf8');
    await writeFile(path.join(repoDir, '.env.example'), 'PORT=\n', 'utf8');
    await writeFile(
      path.join(repoDir, 'index.js'),
      'console.log(process.env.SECRET_TOKEN);\n',
      'utf8',
    );
    await writeFile(path.join(repoDir, 'README.md'), '```bash\nnpm run missing\n```\n', 'utf8');
    const sentinel = path.join(repoDir, 'sentinel.txt');
    await writeFile(sentinel, 'untouched', 'utf8');
    const before = await stat(sentinel);

    let nowCalls = 0;
    const now = () => {
      nowCalls += 1;
      return FIXED_TIMESTAMP;
    };

    const first = await runRepositoryScan({
      targetPath: repoDir,
      toolVersion: '0.0.0',
      now,
    });
    const second = await runRepositoryScan({
      targetPath: repoDir,
      toolVersion: '0.0.0',
      now: () => FIXED_TIMESTAMP,
    });

    expect(nowCalls).toBe(1);
    const firstJson = serializeScanReport(first.report);
    const secondJson = serializeScanReport(second.report);
    expect(firstJson).toBe(secondJson);
    expect(firstJson).not.toContain('NEVER_LEAK_ME_12345');
    const canonicalRepoDir = await realpath(repoDir);
    expect(firstJson).not.toContain(repoDir);
    expect(firstJson).not.toContain(canonicalRepoDir);
    expect(firstJson).not.toContain('\u001b[');
    expect(await readFile(sentinel, 'utf8')).toBe('untouched');
    expect((await stat(sentinel)).mtimeMs).toBe(before.mtimeMs);
  });

  it('supports profile override, explicit --config, and --no-config', async () => {
    await writeFile(path.join(tempRoot, 'package.json'), '{"name":"cfg-repo"}', 'utf8');
    await writeFile(
      path.join(tempRoot, CONFIG_FILENAME),
      JSON.stringify({ version: 1, profile: 'generic', failurePolicy: { failOn: 'warning' } }),
      'utf8',
    );
    await writeFile(
      path.join(tempRoot, 'custom.config.json'),
      JSON.stringify({ version: 1, profile: 'library', failurePolicy: { failOn: 'error' } }),
      'utf8',
    );

    const explicitCfg = await runRepositoryScan({
      targetPath: tempRoot,
      configPath: 'custom.config.json',
      toolVersion: '0.0.0',
      now: () => FIXED_TIMESTAMP,
    });
    expect(explicitCfg.report.profiles).toEqual(['library']);
    expect(explicitCfg.threshold.threshold).toBe('error');

    const cliOverride = await runRepositoryScan({
      targetPath: tempRoot,
      configPath: 'custom.config.json',
      cliOverrides: { profile: 'node', failOn: 'warning' },
      toolVersion: '0.0.0',
      now: () => FIXED_TIMESTAMP,
    });
    expect(cliOverride.report.profiles).toEqual(['node']);
    expect(cliOverride.threshold.threshold).toBe('warning');

    const noCfg = await runRepositoryScan({
      targetPath: tempRoot,
      noConfig: true,
      toolVersion: '0.0.0',
      now: () => FIXED_TIMESTAMP,
    });
    expect(noCfg.resolvedConfig.source).toBe('defaults');
    expect(noCfg.report.profiles).toEqual(['node']);
  });
});
