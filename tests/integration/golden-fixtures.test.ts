import { mkdir, mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { EXIT_CODES } from '../../src/cli/errors.js';
import { runCli } from '../../src/cli/program.js';
import { validateScanReport, type ScanReport } from '../../src/index.js';
import { assertNoLocalPathLeak } from '../helpers/package-utils.js';

interface CliScanResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly report: ScanReport;
}

async function scanJson(
  repoDir: string,
  historyDir: string,
  extraArgs: readonly string[] = [],
  now = '2026-12-28T16:00:00.000Z',
): Promise<CliScanResult> {
  let stdout = '';
  let stderr = '';
  const exitCode = await runCli(['scan', repoDir, '--format', 'json', ...extraArgs], {
    historyDir,
    now: () => now,
    stdout: (chunk) => {
      stdout += chunk;
    },
    stderr: (chunk) => {
      stderr += chunk;
    },
  });
  const parsed = JSON.parse(stdout) as unknown;
  const validation = validateScanReport(parsed);
  expect(validation.valid).toBe(true);
  if (!validation.valid) {
    expect.unreachable('Expected valid canonical ScanReport');
  }
  return { exitCode, stdout, stderr, report: validation.report };
}

describe('golden fixture suite verification', () => {
  let tempRoot: string;
  let historyDir: string;

  beforeEach(async () => {
    tempRoot = await realpath(await mkdtemp(path.join(tmpdir(), 'initscope-golden-')));
    historyDir = path.join(tempRoot, 'history', 'v1');
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it('valid Node.js fixture exits 0 with deterministic canonical JSON and zero warnings/errors', async () => {
    const repo = path.join(tempRoot, 'valid-node');
    await mkdir(path.join(repo, 'src'), { recursive: true });
    await writeFile(
      path.join(repo, 'package.json'),
      JSON.stringify({
        name: 'valid-node',
        engines: { node: '>=24.0.0 <27.0.0' },
        packageManager: 'npm@11.0.0',
        scripts: { build: 'tsc', test: 'vitest run' },
      }),
      'utf8',
    );
    await writeFile(path.join(repo, 'package-lock.json'), '{}', 'utf8');
    await writeFile(path.join(repo, '.nvmrc'), '24.0.0\n', 'utf8');
    await writeFile(path.join(repo, '.env.example'), 'PORT=\n', 'utf8');
    await writeFile(
      path.join(repo, 'src', 'app.ts'),
      'export const p = process.env.PORT;\n',
      'utf8',
    );
    await writeFile(
      path.join(repo, 'README.md'),
      '# valid-node\n\n```bash\nnpm run build\nnpm test\n```\n',
      'utf8',
    );

    const first = await scanJson(repo, historyDir);
    const second = await scanJson(repo, historyDir);

    expect(first.exitCode).toBe(EXIT_CODES.SUCCESS);
    expect(first.report.profiles).toContain('node');
    expect(first.report.summary.errors).toBe(0);
    expect(first.report.summary.warnings).toBe(0);
    expect(second.stdout).toBe(first.stdout);
  });

  it('inconsistent Node.js fixture detects RNT001, DOC001, ENV001, preserves exit codes, leaks no secrets, and leaves files untouched', async () => {
    const repo = path.join(tempRoot, 'bad-node');
    await mkdir(path.join(repo, 'src'), { recursive: true });
    const envPath = path.join(repo, '.env');
    await writeFile(envPath, 'API_SECRET=GOLDEN_SENTINEL_9911\n', 'utf8');
    await writeFile(
      path.join(repo, 'package.json'),
      JSON.stringify({
        name: 'bad-node',
        engines: { node: '>=24.0.0' },
        scripts: { test: 'vitest' },
      }),
      'utf8',
    );
    await writeFile(path.join(repo, '.nvmrc'), '18.0.0\n', 'utf8');
    await writeFile(path.join(repo, '.env.example'), 'PORT=\n', 'utf8');
    await writeFile(
      path.join(repo, 'src', 'server.ts'),
      'export const s = process.env.API_SECRET;\n',
      'utf8',
    );
    await writeFile(path.join(repo, 'README.md'), '```bash\nnpm run deploy\n```\n', 'utf8');

    const beforeStat = await stat(envPath);
    const defaultRun = await scanJson(repo, historyDir);
    const strictRun = await scanJson(repo, historyDir, ['--fail-on', 'warning']);
    const afterStat = await stat(envPath);

    expect(defaultRun.exitCode).toBe(EXIT_CODES.SUCCESS);
    expect(strictRun.exitCode).toBe(EXIT_CODES.THRESHOLD_EXCEEDED);
    expect(defaultRun.stderr).toBe('');
    expect(strictRun.stderr).toBe('');
    expect(defaultRun.stdout).not.toContain('GOLDEN_SENTINEL_9911');
    assertNoLocalPathLeak(defaultRun.stdout, [repo, tempRoot]);
    expect(afterStat.mtimeMs).toBe(beforeStat.mtimeMs);

    const ruleIds = new Set(defaultRun.report.findings.map((f) => f.ruleId));
    expect(ruleIds.has('RNT001')).toBe(true);
    expect(ruleIds.has('DOC001')).toBe(true);
    expect(ruleIds.has('ENV001')).toBe(true);
  });

  it('PHP Composer fixture detects php profile, RNT002, DOC002, and ENV001', async () => {
    const repo = path.join(tempRoot, 'php-app');
    await mkdir(path.join(repo, 'src'), { recursive: true });
    await writeFile(
      path.join(repo, 'composer.json'),
      JSON.stringify({
        name: 'acme/php-app',
        require: { php: '>=8.2' },
        scripts: { test: 'phpunit' },
      }),
      'utf8',
    );
    await writeFile(path.join(repo, 'composer.lock'), '{}', 'utf8');
    await writeFile(path.join(repo, '.php-version'), '7.4\n', 'utf8');
    await writeFile(path.join(repo, '.env.example'), 'APP_ENV=\n', 'utf8');
    await writeFile(path.join(repo, 'src', 'index.php'), "<?php echo getenv('DB_PASS');\n", 'utf8');
    await writeFile(path.join(repo, 'README.md'), '```bash\ncomposer run deploy\n```\n', 'utf8');

    const result = await scanJson(repo, historyDir);
    expect(result.exitCode).toBe(EXIT_CODES.SUCCESS);
    expect(result.report.profiles).toContain('php');
    const warnings = new Set(
      result.report.findings.filter((f) => f.status === 'warning').map((f) => f.ruleId),
    );
    expect(warnings.has('RNT002')).toBe(true);
    expect(warnings.has('DOC002')).toBe(true);
    expect(warnings.has('ENV001')).toBe(true);
  });

  it('Java Maven fixture detects java profile, RNT003, and DOC003 for missing wrapper', async () => {
    const repo = path.join(tempRoot, 'maven-app');
    await mkdir(path.join(repo, 'src'), { recursive: true });
    await writeFile(
      path.join(repo, 'pom.xml'),
      `<project>
  <modelVersion>4.0.0</modelVersion>
  <groupId>com.example</groupId>
  <artifactId>demo</artifactId>
  <version>1.0.0</version>
  <properties>
    <maven.compiler.release>21</maven.compiler.release>
  </properties>
</project>\n`,
      'utf8',
    );
    await writeFile(
      path.join(repo, 'README.md'),
      'Requires Java 17.\n\n```bash\n./mvnw test\n```\n',
      'utf8',
    );

    const result = await scanJson(repo, historyDir);
    expect(result.exitCode).toBe(EXIT_CODES.SUCCESS);
    expect(result.report.profiles).toContain('java');
    const warnings = new Set(
      result.report.findings.filter((f) => f.status === 'warning').map((f) => f.ruleId),
    );
    expect(warnings.has('RNT003')).toBe(true);
    expect(warnings.has('DOC003')).toBe(true);
  });

  it('Java Gradle fixture with wrapper and toolchain passes cleanly without false warnings', async () => {
    const repo = path.join(tempRoot, 'gradle-app');
    await mkdir(path.join(repo, 'gradle', 'wrapper'), { recursive: true });
    await writeFile(
      path.join(repo, 'build.gradle'),
      `java {\n  toolchain {\n    languageVersion = JavaLanguageVersion.of(17)\n  }\n}\n`,
      'utf8',
    );
    await writeFile(path.join(repo, 'gradlew'), '#!/bin/sh\n', 'utf8');
    await writeFile(
      path.join(repo, 'gradle', 'wrapper', 'gradle-wrapper.properties'),
      'distributionUrl=https\\://services.gradle.org/distributions/gradle-8.10-bin.zip\n',
      'utf8',
    );
    await writeFile(path.join(repo, 'README.md'), '```bash\n./gradlew test\n```\n', 'utf8');

    const result = await scanJson(repo, historyDir);
    expect(result.exitCode).toBe(EXIT_CODES.SUCCESS);
    expect(result.report.profiles).toContain('java');
    expect(result.report.summary.errors).toBe(0);
    expect(result.report.summary.warnings).toBe(0);
  });

  it('full-stack Node + PHP fixture selects node, php, and full-stack profiles', async () => {
    const repo = path.join(tempRoot, 'fullstack-app');
    await mkdir(path.join(repo, 'web'), { recursive: true });
    await mkdir(path.join(repo, 'api'), { recursive: true });
    await writeFile(
      path.join(repo, 'web', 'package.json'),
      JSON.stringify({ name: 'web' }),
      'utf8',
    );
    await writeFile(
      path.join(repo, 'api', 'composer.json'),
      JSON.stringify({ name: 'api' }),
      'utf8',
    );

    const result = await scanJson(repo, historyDir);
    expect(result.exitCode).toBe(EXIT_CODES.SUCCESS);
    expect(result.report.profiles).toEqual(['node', 'php', 'full-stack']);
  });

  it('reports dynamic env access as ENV003 not_checked and excludes generated directories', async () => {
    const repo = path.join(tempRoot, 'dynamic-and-excluded');
    await mkdir(path.join(repo, 'src'), { recursive: true });
    for (const excluded of ['node_modules', 'vendor', 'dist', 'build', 'coverage']) {
      await mkdir(path.join(repo, excluded), { recursive: true });
      await writeFile(
        path.join(repo, excluded, 'leak.js'),
        'process.env.EXCLUDED_SENTINEL_VAR;\n',
        'utf8',
      );
    }
    await writeFile(
      path.join(repo, 'package.json'),
      JSON.stringify({ name: 'dynamic-and-excluded' }),
      'utf8',
    );
    await writeFile(
      path.join(repo, 'src', 'dyn.js'),
      'export const read = (k) => process.env[k];\n',
      'utf8',
    );

    const result = await scanJson(repo, historyDir);
    expect(result.exitCode).toBe(EXIT_CODES.SUCCESS);
    expect(result.stdout).not.toContain('EXCLUDED_SENTINEL_VAR');
    expect(
      result.report.findings.some(
        (finding) => finding.ruleId === 'ENV003' && finding.status === 'not_checked',
      ),
    ).toBe(true);
  });
});
