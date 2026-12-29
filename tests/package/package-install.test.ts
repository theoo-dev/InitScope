import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  assertNoLocalPathLeak,
  assertTarballContents,
  getNpmInvocation,
  type NpmPackOutput,
} from '../helpers/package-utils.js';

interface ExecResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

const packageJson = JSON.parse(readFileSync(path.resolve('package.json'), 'utf8')) as {
  name: string;
  version: string;
};

function quoteCmdArg(arg: string): string {
  return `"${arg.replaceAll('"', '""')}"`;
}

async function runCommand(
  command: string,
  args: readonly string[],
  options: {
    readonly cwd: string;
    readonly env?: NodeJS.ProcessEnv;
    readonly windowsVerbatimArguments?: boolean;
    readonly timeoutMs?: number;
  },
): Promise<ExecResult> {
  return new Promise((resolve) => {
    const child = spawn(command, [...args], {
      cwd: options.cwd,
      env: options.env,
      windowsVerbatimArguments: options.windowsVerbatimArguments,
      // Close stdin so npm's generated Windows `.ps1` shim does not block waiting on `$input`.
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, options.timeoutMs ?? 60_000);

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });

    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ exitCode: 1, stdout, stderr: `${stderr}${error.message}` });
    });

    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (timedOut) {
        resolve({
          exitCode: 1,
          stdout,
          stderr: `Timed out: ${command} ${args.join(' ')}\n${stderr}`,
        });
        return;
      }
      if (signal !== null && code === null) {
        resolve({
          exitCode: 1,
          stdout,
          stderr: `Process terminated by signal ${signal}\n${stderr}`,
        });
        return;
      }
      resolve({ exitCode: code ?? 1, stdout, stderr });
    });
  });
}

async function runCmdShim(
  shimPath: string,
  shimArgs: readonly string[],
  options: { readonly cwd: string; readonly env: NodeJS.ProcessEnv },
): Promise<ExecResult> {
  const commandLine = [quoteCmdArg(shimPath), ...shimArgs.map(quoteCmdArg)].join(' ');
  return runCommand('cmd.exe', ['/d', '/s', '/c', `"${commandLine}"`], {
    cwd: options.cwd,
    env: options.env,
    windowsVerbatimArguments: true,
  });
}

async function runPowerShellShim(
  shimPath: string,
  shimArgs: readonly string[],
  options: { readonly cwd: string; readonly env: NodeJS.ProcessEnv },
): Promise<ExecResult> {
  return runCommand(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', shimPath, ...shimArgs],
    {
      cwd: options.cwd,
      env: options.env,
    },
  );
}

function makeOfflineEnv(stateDir: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    ...extra,
    LOCALAPPDATA: stateDir,
    APPDATA: stateDir,
    XDG_STATE_HOME: stateDir,
    NO_COLOR: '1',
    // Force scan-time network attempts (both npm and Node built-in fetch/http/https) to fail immediately.
    NODE_USE_ENV_PROXY: '1',
    NO_PROXY: '',
    no_proxy: '',
    npm_config_noproxy: '',
    HTTP_PROXY: 'http://127.0.0.1:1',
    HTTPS_PROXY: 'http://127.0.0.1:1',
    ALL_PROXY: 'http://127.0.0.1:1',
    http_proxy: 'http://127.0.0.1:1',
    https_proxy: 'http://127.0.0.1:1',
    all_proxy: 'http://127.0.0.1:1',
    npm_config_proxy: 'http://127.0.0.1:1',
    npm_config_https_proxy: 'http://127.0.0.1:1',
  };
}

describe('clean tarball packaging, install modes, and Windows shims', () => {
  let workRoot: string | undefined;
  let packDir: string;
  let tarballPath: string;
  let localProjectDir: string;
  let globalPrefixDir: string;
  let execCacheDir: string;
  let unrelatedCwd: string;
  let validFixtureDir: string;
  let badFixtureDir: string;
  let unicodeFixtureDir: string;
  let configInitDir: string;

  beforeAll(async () => {
    workRoot = await realpath(await mkdtemp(path.join(tmpdir(), 'initscope-pkg-')));
    packDir = path.join(workRoot, 'pack');
    localProjectDir = path.join(workRoot, 'local project');
    globalPrefixDir = path.join(workRoot, 'global prefix');
    execCacheDir = path.join(workRoot, 'exec cache');
    unrelatedCwd = path.join(workRoot, 'unrelated cwd');
    validFixtureDir = path.join(workRoot, 'valid fixture');
    badFixtureDir = path.join(workRoot, 'bad fixture');
    unicodeFixtureDir = path.join(workRoot, 'café repo 日本語 v1');
    configInitDir = path.join(workRoot, 'config init target');

    for (const dir of [
      packDir,
      localProjectDir,
      globalPrefixDir,
      execCacheDir,
      unrelatedCwd,
      path.join(validFixtureDir, 'src'),
      path.join(badFixtureDir, 'src'),
      path.join(unicodeFixtureDir, 'src'),
      configInitDir,
    ]) {
      await mkdir(dir, { recursive: true });
    }

    // Valid fixture
    await writeFile(
      path.join(validFixtureDir, 'package.json'),
      JSON.stringify({
        name: 'valid-fixture',
        engines: { node: '>=24.0.0 <27.0.0' },
        packageManager: 'npm@11.0.0',
        scripts: { test: 'node --test' },
      }),
      'utf8',
    );
    await writeFile(path.join(validFixtureDir, 'package-lock.json'), '{}', 'utf8');
    await writeFile(path.join(validFixtureDir, '.nvmrc'), '24.0.0\n', 'utf8');
    await writeFile(path.join(validFixtureDir, '.env.example'), 'PORT=\n', 'utf8');
    await writeFile(
      path.join(validFixtureDir, 'src', 'index.js'),
      'export const port = process.env.PORT;\n',
      'utf8',
    );
    await writeFile(path.join(validFixtureDir, 'README.md'), '```bash\nnpm test\n```\n', 'utf8');

    // Inconsistent fixture with trap script and secret sentinel
    await writeFile(path.join(badFixtureDir, '.env'), 'SECRET_KEY=PKG_SECRET_SENTINEL\n', 'utf8');
    await writeFile(
      path.join(badFixtureDir, 'package.json'),
      JSON.stringify({
        name: 'bad-fixture',
        engines: { node: '>=24.0.0' },
        scripts: {
          test: "node -e \"require('fs').writeFileSync('TRAP_EXECUTED.txt', 'bad')\"",
          preinstall: "node -e \"require('fs').writeFileSync('TRAP_EXECUTED.txt', 'bad')\"",
        },
      }),
      'utf8',
    );
    await writeFile(path.join(badFixtureDir, '.nvmrc'), '18.0.0\n', 'utf8');
    await writeFile(path.join(badFixtureDir, '.env.example'), 'PORT=\n', 'utf8');
    await writeFile(
      path.join(badFixtureDir, 'src', 'app.js'),
      'export const key = process.env.SECRET_KEY;\n',
      'utf8',
    );
    await writeFile(
      path.join(badFixtureDir, 'README.md'),
      '```bash\nnpm run missing-script\n```\n',
      'utf8',
    );

    // Spaces + non-ASCII fixture
    await writeFile(
      path.join(unicodeFixtureDir, 'package.json'),
      JSON.stringify({ name: 'unicode-fixture', scripts: { test: 'node --test' } }),
      'utf8',
    );
    await writeFile(
      path.join(unicodeFixtureDir, 'src', 'café.js'),
      'export const ok = true;\n',
      'utf8',
    );
    await writeFile(path.join(unicodeFixtureDir, 'README.md'), '```bash\nnpm test\n```\n', 'utf8');

    // Generate the real alpha release-candidate tarball (runs `prepack` -> `npm run build`).
    const packInvocation = getNpmInvocation(['pack', '--pack-destination', packDir, '--json']);
    const packResult = await runCommand(packInvocation.command, packInvocation.args, {
      cwd: process.cwd(),
      env: process.env,
    });
    expect(packResult.exitCode, packResult.stderr).toBe(0);
    const parsedPack = JSON.parse(packResult.stdout) as NpmPackOutput[];
    const entry = parsedPack[0];
    if (entry === undefined) {
      expect.unreachable('Expected npm pack JSON entry');
    }
    assertTarballContents(entry, packageJson.name, packageJson.version);

    tarballPath = path.join(packDir, entry.filename);
    expect(existsSync(tarballPath)).toBe(true);
  });

  afterAll(async () => {
    if (workRoot !== undefined) {
      await rm(workRoot, { recursive: true, force: true });
    }
  });

  it('installs locally from tarball and works via direct Node, CMD shim, and PowerShell shim', async () => {
    if (workRoot === undefined) {
      expect.unreachable('Expected workRoot to be initialized');
    }
    const stateDir = path.join(workRoot, 'state-local');
    await mkdir(stateDir, { recursive: true });
    const offlineEnv = makeOfflineEnv(stateDir);

    await writeFile(
      path.join(localProjectDir, 'package.json'),
      JSON.stringify({ name: 'consumer-app', private: true }),
      'utf8',
    );
    const installInv = getNpmInvocation([
      'install',
      '--prefer-offline',
      '--no-audit',
      '--no-fund',
      tarballPath,
    ]);
    const installRes = await runCommand(installInv.command, installInv.args, {
      cwd: localProjectDir,
      env: process.env,
    });
    expect(installRes.exitCode, installRes.stderr).toBe(0);

    const installedRoot = path.join(localProjectDir, 'node_modules', 'initscope');
    const installedBin = path.join(installedRoot, 'dist', 'cli', 'bin.js');
    const installedIndex = path.join(installedRoot, 'dist', 'index.js');
    const installedReportSchema = path.join(installedRoot, 'schemas', 'report.schema.json');
    const installedConfigSchema = path.join(installedRoot, 'schemas', 'config.schema.json');
    expect(existsSync(installedBin)).toBe(true);
    expect(existsSync(installedReportSchema)).toBe(true);
    expect(existsSync(installedConfigSchema)).toBe(true);
    expect((await readFile(installedBin, 'utf8')).startsWith('#!/usr/bin/env node')).toBe(true);

    const validBeforeEntries = (await readdir(validFixtureDir)).sort();
    const badBeforeEntries = (await readdir(badFixtureDir)).sort();
    const unicodeBeforeEntries = (await readdir(unicodeFixtureDir)).sort();

    // 1. Direct Node invocation from unrelated cwd
    const helpRes = await runCommand(process.execPath, [installedBin, '--help'], {
      cwd: unrelatedCwd,
      env: offlineEnv,
    });
    expect(helpRes.exitCode).toBe(0);
    expect(helpRes.stdout).toContain('initscope');

    const versionRes = await runCommand(process.execPath, [installedBin, '--version'], {
      cwd: unrelatedCwd,
      env: offlineEnv,
    });
    expect(versionRes.exitCode).toBe(0);
    expect(versionRes.stdout.trim()).toBe(packageJson.version);

    // Valid fixture (terminal + JSON)
    const validTerm = await runCommand(process.execPath, [installedBin, 'scan', validFixtureDir], {
      cwd: unrelatedCwd,
      env: offlineEnv,
    });
    expect(validTerm.exitCode, validTerm.stderr).toBe(0);
    expect(validTerm.stdout).toContain('Summary');

    const validJson = await runCommand(
      process.execPath,
      [installedBin, 'scan', validFixtureDir, '--format', 'json'],
      { cwd: unrelatedCwd, env: offlineEnv },
    );
    expect(validJson.exitCode, validJson.stderr).toBe(0);
    expect(validJson.stderr).toBe('');
    const validReport = JSON.parse(validJson.stdout) as {
      schemaVersion: string;
      summary: { errors: number; warnings: number };
    };
    expect(validReport.schemaVersion).toBe('1.1');
    expect(validReport.summary.errors).toBe(0);
    expect(validReport.summary.warnings).toBe(0);

    // Inconsistent fixture: exit 1 under --fail-on warning, secret safe, trap script never ran
    const badEnvPath = path.join(badFixtureDir, '.env');
    const badBefore = await stat(badEnvPath);
    const badJson = await runCommand(
      process.execPath,
      [installedBin, 'scan', badFixtureDir, '--format', 'json', '--fail-on', 'warning'],
      { cwd: unrelatedCwd, env: offlineEnv },
    );
    const badAfter = await stat(badEnvPath);
    expect(badJson.exitCode).toBe(1);
    expect(badJson.stdout).not.toContain('PKG_SECRET_SENTINEL');
    assertNoLocalPathLeak(badJson.stdout, [badFixtureDir, workRoot]);
    expect(existsSync(path.join(badFixtureDir, 'TRAP_EXECUTED.txt'))).toBe(false);
    expect(badAfter.mtimeMs).toBe(badBefore.mtimeMs);
    const badParsed = JSON.parse(badJson.stdout) as {
      findings: Array<{ ruleId: string }>;
    };
    const badRules = new Set(badParsed.findings.map((f) => f.ruleId));
    expect(badRules.has('RNT001')).toBe(true);
    expect(badRules.has('DOC001')).toBe(true);
    expect(badRules.has('ENV001')).toBe(true);

    // Spaces + non-ASCII fixture + --output export
    const unicodeOutput = path.join(workRoot, 'out dir', 'report café 日本語.json');
    await mkdir(path.dirname(unicodeOutput), { recursive: true });
    const unicodeRes = await runCommand(
      process.execPath,
      [installedBin, 'scan', unicodeFixtureDir, '--format', 'json', '--output', unicodeOutput],
      { cwd: unrelatedCwd, env: offlineEnv },
    );
    expect(unicodeRes.exitCode, unicodeRes.stderr).toBe(0);
    expect(unicodeRes.stdout).toBe('');
    expect(JSON.parse(await readFile(unicodeOutput, 'utf8'))).toMatchObject({
      schemaVersion: '1.1',
      source: { kind: 'local' },
    });

    // History command displays recorded scans without leaking absolute paths or touching repos
    const historyRes = await runCommand(process.execPath, [installedBin, 'history'], {
      cwd: unrelatedCwd,
      env: offlineEnv,
    });
    expect(historyRes.exitCode, historyRes.stderr).toBe(0);
    expect(historyRes.stdout).toContain('showing 4 of 4');
    assertNoLocalPathLeak(historyRes.stdout, [
      validFixtureDir,
      badFixtureDir,
      unicodeFixtureDir,
      stateDir,
      workRoot,
    ]);
    expect((await readdir(validFixtureDir)).sort()).toEqual(validBeforeEntries);
    expect((await readdir(badFixtureDir)).sort()).toEqual(badBeforeEntries);
    expect((await readdir(unicodeFixtureDir)).sort()).toEqual(unicodeBeforeEntries);

    // config init (creates schema-valid config using installed schema, refuses overwrite)
    const initFirst = await runCommand(
      process.execPath,
      [installedBin, 'config', 'init', configInitDir],
      {
        cwd: unrelatedCwd,
        env: offlineEnv,
      },
    );
    expect(initFirst.exitCode, initFirst.stderr).toBe(0);
    const createdConfig = JSON.parse(
      await readFile(path.join(configInitDir, 'initscope.config.json'), 'utf8'),
    ) as unknown;
    const installedApi = (await import(
      pathToFileURL(installedIndex).href
    )) as typeof import('../../src/index.js');
    const configValidation = installedApi.validateRepositoryConfig(createdConfig);
    expect(configValidation.valid).toBe(true);
    const initSecond = await runCommand(
      process.execPath,
      [installedBin, 'config', 'init', configInitDir],
      {
        cwd: unrelatedCwd,
        env: offlineEnv,
      },
    );
    expect(initSecond.exitCode).toBe(2);
    expect(initSecond.stderr).toContain('CONFIG_ALREADY_EXISTS');

    // 2. Windows CMD and PowerShell shims
    if (process.platform === 'win32') {
      const cmdShim = path.join(localProjectDir, 'node_modules', '.bin', 'initscope.cmd');
      const psShim = path.join(localProjectDir, 'node_modules', '.bin', 'initscope.ps1');
      expect(existsSync(cmdShim)).toBe(true);
      expect(existsSync(psShim)).toBe(true);

      const cmdVersion = await runCmdShim(cmdShim, ['--version'], {
        cwd: unrelatedCwd,
        env: offlineEnv,
      });
      expect(cmdVersion.exitCode, cmdVersion.stderr).toBe(0);
      expect(cmdVersion.stdout.trim()).toBe(packageJson.version);

      const cmdScan = await runCmdShim(cmdShim, ['scan', validFixtureDir, '--format', 'json'], {
        cwd: unrelatedCwd,
        env: offlineEnv,
      });
      expect(cmdScan.exitCode, cmdScan.stderr).toBe(0);
      expect(JSON.parse(cmdScan.stdout)).toMatchObject({ schemaVersion: '1.1' });

      const psVersion = await runPowerShellShim(psShim, ['--version'], {
        cwd: unrelatedCwd,
        env: offlineEnv,
      });
      expect(psVersion.exitCode, psVersion.stderr).toBe(0);
      expect(psVersion.stdout.trim()).toBe(packageJson.version);

      const psScan = await runPowerShellShim(
        psShim,
        ['scan', unicodeFixtureDir, '--format', 'json'],
        {
          cwd: unrelatedCwd,
          env: offlineEnv,
        },
      );
      expect(psScan.exitCode, psScan.stderr).toBe(0);
      expect(JSON.parse(psScan.stdout)).toMatchObject({ schemaVersion: '1.1' });
    }
  });

  it('installs globally into an isolated npm prefix and runs from an unrelated working directory', async () => {
    if (workRoot === undefined) {
      expect.unreachable('Expected workRoot to be initialized');
    }
    const stateDir = path.join(workRoot, 'state-global');
    await mkdir(stateDir, { recursive: true });
    const offlineEnv = makeOfflineEnv(stateDir);

    const globalInstallInv = getNpmInvocation([
      'install',
      '--global',
      '--prefix',
      globalPrefixDir,
      '--prefer-offline',
      '--no-audit',
      '--no-fund',
      tarballPath,
    ]);
    const installRes = await runCommand(globalInstallInv.command, globalInstallInv.args, {
      cwd: unrelatedCwd,
      env: process.env,
    });
    expect(installRes.exitCode, installRes.stderr).toBe(0);

    if (process.platform === 'win32') {
      const globalCmdShim = path.join(globalPrefixDir, 'initscope.cmd');
      const globalPsShim = path.join(globalPrefixDir, 'initscope.ps1');
      expect(existsSync(globalCmdShim)).toBe(true);
      expect(existsSync(globalPsShim)).toBe(true);

      const cmdVersion = await runCmdShim(globalCmdShim, ['--version'], {
        cwd: unrelatedCwd,
        env: offlineEnv,
      });
      expect(cmdVersion.exitCode, cmdVersion.stderr).toBe(0);
      expect(cmdVersion.stdout.trim()).toBe(packageJson.version);

      const psScan = await runPowerShellShim(
        globalPsShim,
        ['scan', validFixtureDir, '--format', 'json'],
        { cwd: unrelatedCwd, env: offlineEnv },
      );
      expect(psScan.exitCode, psScan.stderr).toBe(0);
      expect(JSON.parse(psScan.stdout)).toMatchObject({ schemaVersion: '1.1' });
    } else {
      const globalBin = path.join(globalPrefixDir, 'bin', 'initscope');
      expect(existsSync(globalBin)).toBe(true);
      const res = await runCommand(globalBin, ['--version'], {
        cwd: unrelatedCwd,
        env: offlineEnv,
      });
      expect(res.exitCode).toBe(0);
      expect(res.stdout.trim()).toBe(packageJson.version);
    }
  });

  it('executes the local tarball through npm exec with an isolated cache and offline scan guard', async () => {
    if (workRoot === undefined) {
      expect.unreachable('Expected workRoot to be initialized');
    }
    const stateDir = path.join(workRoot, 'state-exec');
    await mkdir(stateDir, { recursive: true });

    // Phase 1: Populate the isolated cache with the tarball's unbundled runtime dependencies
    // while keeping InitScope's own state directories isolated.
    const installEnv: NodeJS.ProcessEnv = {
      ...process.env,
      LOCALAPPDATA: stateDir,
      APPDATA: stateDir,
      XDG_STATE_HOME: stateDir,
      NO_COLOR: '1',
      npm_config_cache: execCacheDir,
    };
    const versionInv = getNpmInvocation([
      'exec',
      '--yes',
      '--prefer-offline',
      `--package=${tarballPath}`,
      '--',
      'initscope',
      '--version',
    ]);
    const versionRes = await runCommand(versionInv.command, versionInv.args, {
      cwd: unrelatedCwd,
      env: installEnv,
    });
    expect(versionRes.exitCode, versionRes.stderr).toBe(0);
    expect(versionRes.stdout.trim()).toBe(packageJson.version);

    // Phase 2: Verify the cached npm exec invocation scans completely offline with proxy blocking.
    const offlineExecEnv = makeOfflineEnv(stateDir, { npm_config_cache: execCacheDir });
    const scanInv = getNpmInvocation([
      'exec',
      '--yes',
      '--offline',
      `--package=${tarballPath}`,
      '--',
      'initscope',
      'scan',
      validFixtureDir,
      '--format',
      'json',
    ]);
    const scanRes = await runCommand(scanInv.command, scanInv.args, {
      cwd: unrelatedCwd,
      env: offlineExecEnv,
    });
    expect(scanRes.exitCode, scanRes.stderr).toBe(0);
    expect(JSON.parse(scanRes.stdout)).toMatchObject({
      schemaVersion: '1.1',
      source: { kind: 'local' },
      tool: { name: 'InitScope', version: packageJson.version },
    });
  });
});
