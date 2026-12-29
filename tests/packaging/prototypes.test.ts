import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildPortableRuntimePrototype } from '../../packaging/build-portable-runtime.mjs';
import { buildSeaPrototype, supportsNativeBuildSea } from '../../packaging/build-sea.mjs';

interface RunTarget {
  readonly label: string;
  readonly command: string;
  readonly prefixArgs: readonly string[];
}

const packageVersion = (
  JSON.parse(readFileSync(path.resolve('package.json'), 'utf8')) as { version: string }
).version;

function sha256File(filePath: string): string {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function makeEnv(localAppData: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    LOCALAPPDATA: localAppData,
    APPDATA: localAppData,
    XDG_STATE_HOME: localAppData,
    NO_COLOR: '1',
    ...extra,
  };
}

function runCli(
  target: RunTarget,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(target.command, [...target.prefixArgs, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    timeout: 60_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

describe('portable Windows packaging prototypes', () => {
  let workRoot: string;
  let validRepoDir: string;
  let warningRepoDir: string;
  let unicodeRepoDir: string;
  let configInitDir: string;
  const targets: RunTarget[] = [];

  beforeAll(async () => {
    workRoot = await mkdtemp(path.join(tmpdir(), 'initscope-proto-'));
    validRepoDir = path.join(workRoot, 'valid repo');
    warningRepoDir = path.join(workRoot, 'warning repo');
    unicodeRepoDir = path.join(workRoot, 'café repo 日本語');
    configInitDir = path.join(workRoot, 'config init dir');

    for (const dir of [
      path.join(validRepoDir, 'src'),
      path.join(warningRepoDir, 'src'),
      path.join(unicodeRepoDir, 'src'),
      configInitDir,
    ]) {
      await mkdir(dir, { recursive: true });
    }

    await writeFile(
      path.join(validRepoDir, 'package.json'),
      JSON.stringify({
        name: 'valid-proto-app',
        engines: { node: '>=24.0.0 <27.0.0' },
        packageManager: 'npm@11.0.0',
        scripts: { test: 'node --test' },
      }),
      'utf8',
    );
    await writeFile(path.join(validRepoDir, 'package-lock.json'), '{"lockfileVersion":3}', 'utf8');
    await writeFile(path.join(validRepoDir, '.nvmrc'), '24.0.0\n', 'utf8');
    await writeFile(path.join(validRepoDir, '.env.example'), 'PORT=\n', 'utf8');
    await writeFile(
      path.join(validRepoDir, 'src', 'index.js'),
      'export const port = process.env.PORT;\n',
      'utf8',
    );
    await writeFile(path.join(validRepoDir, 'README.md'), '```bash\nnpm test\n```\n', 'utf8');

    await writeFile(
      path.join(warningRepoDir, 'package.json'),
      JSON.stringify({ name: 'warn-proto-app', scripts: { build: 'echo ok' } }),
      'utf8',
    );
    await writeFile(path.join(warningRepoDir, '.env.example'), 'PORT=\n', 'utf8');
    await writeFile(
      path.join(warningRepoDir, 'src', 'app.js'),
      'export const token = process.env.MISSING_VAR;\n',
      'utf8',
    );
    await writeFile(
      path.join(warningRepoDir, 'README.md'),
      '```bash\nnpm run nonexistent\n```\n',
      'utf8',
    );

    await writeFile(
      path.join(unicodeRepoDir, 'package.json'),
      JSON.stringify({ name: 'unicode-proto-app', scripts: { test: 'echo ok' } }),
      'utf8',
    );
    await writeFile(path.join(unicodeRepoDir, 'src', 'café.js'), 'export const ok = true;\n');
    await writeFile(path.join(unicodeRepoDir, 'README.md'), '```bash\nnpm test\n```\n', 'utf8');

    // Option B (selected strategy): builds identically on both Node 24.x and 26.x.
    const prBuild1 = await buildPortableRuntimePrototype({
      outputDir: path.join(workRoot, 'pr-build-1'),
    });
    const prBuild2 = await buildPortableRuntimePrototype({
      outputDir: path.join(workRoot, 'pr-build-2'),
    });
    expect(sha256File(prBuild1.zipPath)).toBe(sha256File(prBuild2.zipPath));

    const prInstallDir = path.join(workRoot, 'portable install 日本語');
    await cp(prBuild1.packageDir, prInstallDir, { recursive: true });
    targets.push({
      label: 'option-b-portable-runtime',
      command: path.join(prInstallDir, 'runtime', 'node.exe'),
      prefixArgs: [path.join(prInstallDir, 'app', 'initscope.cjs')],
    });

    // Option A (Node SEA): only available on Node >= 25.5.0 (primary runtime Node 26).
    if (supportsNativeBuildSea()) {
      const seaBuild = await buildSeaPrototype({
        outputDir: path.join(workRoot, 'sea-build'),
      });
      const seaInstallDir = path.join(workRoot, 'sea install 日本語');
      await mkdir(seaInstallDir, { recursive: true });
      const seaExePath = path.join(seaInstallDir, 'initscope.exe');
      await cp(seaBuild.exePath, seaExePath);
      targets.push({
        label: 'option-a-node-sea',
        command: seaExePath,
        prefixArgs: [],
      });
    }
  });

  afterAll(async () => {
    await rm(workRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  });

  it('runs core CLI commands, local scans, config, JSON export, schema 1.0/1.1 history, and error handling on built prototypes', async () => {
    expect(targets.length).toBeGreaterThanOrEqual(1);

    for (const target of targets) {
      const appData = path.join(workRoot, `appdata-${target.label}`);
      const historyV1Dir = path.join(appData, 'InitScope', 'history', 'v1');
      await mkdir(historyV1Dir, { recursive: true });

      // Seed a legacy schema 1.0 history record to confirm backward compatibility.
      const legacyRecord = {
        schemaVersion: '1.0',
        tool: { name: 'InitScope', version: '0.0.0' },
        project: { name: 'legacy-v1-repo' },
        profiles: ['generic'],
        timestamp: '2026-01-01T00:00:00.000Z',
        ruleSetVersion: '1.0.0',
        summary: {
          total: 0,
          passed: 0,
          warnings: 0,
          errors: 0,
          info: 0,
          notApplicable: 0,
          notChecked: 0,
        },
        findings: [],
      };
      await writeFile(
        path.join(historyV1Dir, '20260101T000000000Z_11111111.json'),
        `${JSON.stringify(legacyRecord, null, 2)}\n`,
        'utf8',
      );

      const env = makeEnv(appData);

      // --version & --help & profiles list
      const ver = runCli(target, ['--version'], workRoot, env);
      expect(ver.status, `${target.label}: ${ver.stderr}`).toBe(0);
      expect(ver.stdout.trim()).toBe(packageVersion);

      const help = runCli(target, ['--help'], workRoot, env);
      expect(help.status).toBe(0);
      expect(help.stdout).toContain('scan');
      expect(help.stdout).toContain('history');
      expect(help.stdout).toContain('config');

      const profiles = runCli(target, ['profiles', 'list'], workRoot, env);
      expect(profiles.status).toBe(2);
      expect(profiles.stderr).toContain('NOT_IMPLEMENTED');

      // Local scan preserving user cwd
      const scanValid = runCli(target, ['scan', '.', '--format', 'json'], validRepoDir, env);
      expect(scanValid.status, `${target.label}: ${scanValid.stderr}`).toBe(0);
      const validReport = JSON.parse(scanValid.stdout) as {
        schemaVersion: string;
        source: { kind: string };
        summary: { errors: number; warnings: number };
      };
      expect(validReport.schemaVersion).toBe('1.1');
      expect(validReport.source.kind).toBe('local');
      expect(validReport.summary.errors).toBe(0);
      expect(validReport.summary.warnings).toBe(0);

      // Warning threshold exit code 1 + --output export
      const outputFile = path.join(workRoot, `export-${target.label}.json`);
      const scanWarn = runCli(
        target,
        [
          'scan',
          warningRepoDir,
          '--format',
          'json',
          '--fail-on',
          'warning',
          '--output',
          outputFile,
        ],
        workRoot,
        env,
      );
      expect(scanWarn.status, `${target.label}: ${scanWarn.stderr}`).toBe(1);
      expect(existsSync(outputFile)).toBe(true);
      const warnReport = JSON.parse(await readFile(outputFile, 'utf8')) as {
        findings: Array<{ ruleId: string }>;
      };
      expect(warnReport.findings.some((f) => f.ruleId === 'ENV001')).toBe(true);
      expect(warnReport.findings.some((f) => f.ruleId === 'DOC001')).toBe(true);

      // Spaces & Unicode target path
      const scanUnicode = runCli(
        target,
        ['scan', unicodeRepoDir, '--format', 'json'],
        workRoot,
        env,
      );
      expect(scanUnicode.status, `${target.label}: ${scanUnicode.stderr}`).toBe(0);
      expect(JSON.parse(scanUnicode.stdout)).toMatchObject({
        schemaVersion: '1.1',
        source: { kind: 'local' },
      });

      // History reads both legacy 1.0 and new 1.1 records
      const history = runCli(target, ['history'], workRoot, env);
      expect(history.status, `${target.label}: ${history.stderr}`).toBe(0);
      const compactHistory = history.stdout.replaceAll(/\s+/g, '');
      expect(compactHistory).toContain('legacy-v1-repo');
      expect(compactHistory).toContain('validrepo');
      expect(compactHistory).toContain('caférepo日本語');

      // config init + --config / --no-config
      const targetConfigDir = path.join(configInitDir, target.label);
      await mkdir(targetConfigDir, { recursive: true });
      const initRes = runCli(target, ['config', 'init', targetConfigDir], workRoot, env);
      expect(initRes.status, `${target.label}: ${initRes.stderr}`).toBe(0);
      const configPath = path.join(targetConfigDir, 'initscope.config.json');
      expect(existsSync(configPath)).toBe(true);
      const scanWithConfig = runCli(
        target,
        ['scan', targetConfigDir, '--config', configPath, '--format', 'json'],
        workRoot,
        env,
      );
      expect(scanWithConfig.status, `${target.label}: ${scanWithConfig.stderr}`).toBe(0);
      const scanNoConfig = runCli(
        target,
        ['scan', validRepoDir, '--no-config', '--format', 'json'],
        workRoot,
        env,
      );
      expect(scanNoConfig.status).toBe(0);

      // Interactive non-TTY safeguard
      const interactive = runCli(target, ['--interactive'], workRoot, env);
      expect(interactive.status).toBe(2);
      expect(interactive.stderr).toContain('INTERACTIVE_NOT_AVAILABLE');

      // Invalid GitHub repo input & offline GitHub failure return exit 2 cleanly
      const badRepo = runCli(target, ['scan', '--repo', 'https://example.com/a/b'], workRoot, env);
      expect(badRepo.status).toBe(2);
      const offlineEnv = makeEnv(appData, {
        NODE_USE_ENV_PROXY: '1',
        HTTP_PROXY: 'http://127.0.0.1:1',
        HTTPS_PROXY: 'http://127.0.0.1:1',
        ALL_PROXY: 'http://127.0.0.1:1',
        NO_PROXY: '',
      });
      const offlineRepo = runCli(
        target,
        ['scan', '--repo', 'octocat/Hello-World', '--format', 'json'],
        workRoot,
        offlineEnv,
      );
      expect(offlineRepo.status).toBe(2);
      expect(offlineRepo.stderr).toMatch(/NETWORK_ERROR|GITHUB_/);
    }
  });
});
