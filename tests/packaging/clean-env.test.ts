import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildPortableArtifact } from '../../packaging/build-portable.mjs';

const packageVersion = (
  JSON.parse(readFileSync(path.resolve('package.json'), 'utf8')) as { version: string }
).version;

function createIsolatedWindowsEnv(localAppData: string): NodeJS.ProcessEnv {
  const sysRoot = process.env.SystemRoot ?? 'C:\\Windows';
  const tempDir = process.env.TEMP ?? tmpdir();
  return {
    SystemRoot: sysRoot,
    ComSpec: path.join(sysRoot, 'System32', 'cmd.exe'),
    PATHEXT: '.COM;.EXE;.BAT;.CMD',
    // Strip Node.js, npm, Git, and repository directories from PATH completely.
    PATH: `${path.join(sysRoot, 'System32')};${sysRoot}`,
    TEMP: tempDir,
    TMP: tempDir,
    LOCALAPPDATA: localAppData,
    APPDATA: localAppData,
    NO_COLOR: '1',
  };
}

describe('isolated-PATH clean-environment execution (Option B portable artifact)', () => {
  let workRoot: string;
  let installDir: string;
  let fixtureDir: string;
  let appDataDir: string;
  let isolatedEnv: NodeJS.ProcessEnv;

  beforeAll(async () => {
    workRoot = await mkdtemp(path.join(tmpdir(), 'initscope-clean-env-'));
    const build = await buildPortableArtifact({
      outputDir: path.join(workRoot, 'portable-dist'),
    });
    installDir = path.join(workRoot, 'InitScope Portable 日本語');
    fixtureDir = path.join(workRoot, 'sample app 日本語');
    appDataDir = path.join(workRoot, 'appdata');

    await cp(build.packageDir, installDir, { recursive: true });
    await mkdir(path.join(fixtureDir, 'src'), { recursive: true });
    await mkdir(appDataDir, { recursive: true });

    await writeFile(
      path.join(fixtureDir, 'package.json'),
      JSON.stringify({ name: 'clean-env-fixture', scripts: { test: 'echo ok' } }),
      'utf8',
    );
    await writeFile(path.join(fixtureDir, 'package-lock.json'), '{"lockfileVersion":3}', 'utf8');
    await writeFile(path.join(fixtureDir, '.env.example'), 'APP_PORT=\n', 'utf8');
    await writeFile(
      path.join(fixtureDir, 'src', 'main.js'),
      'export const port = process.env.APP_PORT;\n',
      'utf8',
    );
    await writeFile(path.join(fixtureDir, 'README.md'), '```bash\nnpm test\n```\n', 'utf8');

    isolatedEnv = createIsolatedWindowsEnv(appDataDir);
  });

  afterAll(async () => {
    await rm(workRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  });

  it('cannot find system node or npm on PATH, yet executes the portable InitScope bundle end-to-end', () => {
    // Limitation: this verifies PATH isolation on the host runner rather than a virgin OS VM
    // with no Node.js binary anywhere on disk. Full clean-VM acceptance occurs in Phase 16.
    const whereNode = spawnSync('where.exe', ['node'], {
      env: isolatedEnv,
      encoding: 'utf8',
    });
    const whereNpm = spawnSync('where.exe', ['npm'], {
      env: isolatedEnv,
      encoding: 'utf8',
    });
    expect(whereNode.status).not.toBe(0);
    expect(whereNpm.status).not.toBe(0);

    const portableNode = path.join(installDir, 'runtime', 'node.exe');
    const portableEntry = path.join(installDir, 'app', 'initscope.cjs');
    const cmdShim = path.join(installDir, 'initscope.cmd');
    expect(existsSync(portableNode)).toBe(true);
    expect(existsSync(portableEntry)).toBe(true);
    expect(existsSync(cmdShim)).toBe(true);

    const ver = spawnSync(portableNode, [portableEntry, '--version'], {
      cwd: fixtureDir,
      env: isolatedEnv,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    expect(ver.status, ver.stderr).toBe(0);
    expect(ver.stdout.trim()).toBe(packageVersion);

    const reportPath = path.join(workRoot, 'clean report 日本語.json');
    const scan = spawnSync(
      portableNode,
      [portableEntry, 'scan', '.', '--format', 'json', '--output', reportPath],
      {
        cwd: fixtureDir,
        env: isolatedEnv,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    expect(scan.status, scan.stderr).toBe(0);
    expect(existsSync(reportPath)).toBe(true);

    const history = spawnSync(portableNode, [portableEntry, 'history'], {
      cwd: workRoot,
      env: isolatedEnv,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    expect(history.status, history.stderr).toBe(0);
    expect(history.stdout.replaceAll(/\s+/g, '')).toContain('sampleapp日本語');

    // Also verify initscope.cmd wrapper under cmd.exe with spaces and Unicode install path.
    const cmdRun = spawnSync('cmd.exe', ['/d', '/s', '/c', `""${cmdShim}" --version"`], {
      cwd: fixtureDir,
      env: isolatedEnv,
      encoding: 'utf8',
      windowsVerbatimArguments: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    expect(cmdRun.status, cmdRun.stderr).toBe(0);
    expect(cmdRun.stdout.trim()).toBe(packageVersion);
  });
});
