import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { EXIT_CODES } from '../../src/cli/errors.js';
import { runCli } from '../../src/cli/program.js';
import { discoverRepository, validateScanReport } from '../../src/index.js';
import { assertNoLocalPathLeak } from '../helpers/package-utils.js';

interface CliResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

async function execCli(
  argv: readonly string[],
  options: { cwd: string; historyDir: string },
): Promise<CliResult> {
  let stdout = '';
  let stderr = '';
  const exitCode = await runCli(argv, {
    cwd: options.cwd,
    historyDir: options.historyDir,
    stdout: (chunk) => {
      stdout += chunk;
    },
    stderr: (chunk) => {
      stderr += chunk;
    },
  });
  return { exitCode, stdout, stderr };
}

async function seedFixtureRepo(repoDir: string, projectName: string): Promise<void> {
  await mkdir(path.join(repoDir, 'src'), { recursive: true });
  await mkdir(path.join(repoDir, 'configs'), { recursive: true });
  await writeFile(
    path.join(repoDir, 'package.json'),
    JSON.stringify({ name: projectName, version: '1.0.0', scripts: { test: 'node --test' } }),
    'utf8',
  );
  await writeFile(
    path.join(repoDir, 'src', 'café-設定.js'),
    'export const port = process.env.APP_PORT;\n',
    'utf8',
  );
  await writeFile(path.join(repoDir, '.env.example'), 'APP_PORT=\n', 'utf8');
  await writeFile(path.join(repoDir, 'README.md'), '```bash\nnpm test\n```\n', 'utf8');
  await writeFile(
    path.join(repoDir, 'initscope.config.json'),
    JSON.stringify({
      version: 1,
      profile: 'node',
      environment: { required: ['APP_PORT'] },
    }),
    'utf8',
  );
  await writeFile(
    path.join(repoDir, 'configs', 'custom-設定.json'),
    JSON.stringify({
      version: 1,
      profile: 'node',
      environment: { required: ['MISSING_REQ'] },
    }),
    'utf8',
  );
}

describe('Windows path compatibility integration', () => {
  let tempRoot: string;
  let historyDir: string;
  let unrelatedCwd: string;

  beforeEach(async () => {
    tempRoot = await realpath(await mkdtemp(path.join(tmpdir(), 'initscope-win-paths-')));
    historyDir = path.join(tempRoot, 'local state 日本語', 'history', 'v1');
    unrelatedCwd = path.join(tempRoot, 'unrelated cwd 日本語');
    await mkdir(unrelatedCwd, { recursive: true });
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it.each([
    { folder: 'my workspace repo', projectName: 'spaced-repo' },
    { folder: '日本語-café-проект', projectName: 'non-ascii-repo' },
    { folder: 'café repo 日本語 v1', projectName: 'combined-repo' },
  ])(
    'discovers, scans, configures, exports JSON, and records history for "$folder"',
    async ({ folder, projectName }) => {
      const repoDir = path.join(tempRoot, folder);
      await seedFixtureRepo(repoDir, projectName);

      // 1. Discovery preserves original non-ASCII filenames as POSIX repo-relative paths
      const discovery = await discoverRepository(repoDir);
      expect(discovery.complete).toBe(true);
      expect(discovery.files.map((file) => file.path)).toContain('src/café-設定.js');

      // 2. Drive-letter absolute path from an unrelated working directory
      const absJson = await execCli(['scan', repoDir, '--format', 'json'], {
        cwd: unrelatedCwd,
        historyDir,
      });
      expect(absJson.exitCode).toBe(EXIT_CODES.SUCCESS);
      expect(absJson.stderr).toBe('');
      const absValidation = validateScanReport(JSON.parse(absJson.stdout));
      expect(absValidation.valid).toBe(true);
      assertNoLocalPathLeak(absJson.stdout, [repoDir, tempRoot]);

      // 3. Relative path with Windows backslash separators from parent directory
      const relArg = process.platform === 'win32' ? `.\\${folder}` : `./${folder}`;
      const relTerminal = await execCli(['scan', relArg], {
        cwd: tempRoot,
        historyDir,
      });
      expect(relTerminal.exitCode).toBe(EXIT_CODES.SUCCESS);
      expect(relTerminal.stdout).toContain('Summary');
      assertNoLocalPathLeak(relTerminal.stdout, [repoDir, tempRoot]);

      // 3b. Forward-slash drive-letter path and forward-slash --config separator on Windows
      if (process.platform === 'win32') {
        const forwardSlashJson = await execCli(
          [
            'scan',
            repoDir.replaceAll('\\', '/'),
            '--config',
            'configs/custom-設定.json',
            '--format',
            'json',
            '--fail-on',
            'warning',
          ],
          { cwd: unrelatedCwd, historyDir },
        );
        expect(forwardSlashJson.exitCode).toBe(EXIT_CODES.THRESHOLD_EXCEEDED);
        expect(validateScanReport(JSON.parse(forwardSlashJson.stdout)).valid).toBe(true);
        assertNoLocalPathLeak(forwardSlashJson.stdout, [repoDir, tempRoot]);
      }

      // 4. Explicit --config with non-ASCII filename triggers MISSING_REQ warning (exit 1 with --fail-on warning)
      const explicitCfg = await execCli(
        [
          'scan',
          repoDir,
          '--config',
          process.platform === 'win32' ? 'configs\\custom-設定.json' : 'configs/custom-設定.json',
          '--format',
          'json',
          '--fail-on',
          'warning',
        ],
        { cwd: unrelatedCwd, historyDir },
      );
      expect(explicitCfg.exitCode).toBe(EXIT_CODES.THRESHOLD_EXCEEDED);
      const explicitValidation = validateScanReport(JSON.parse(explicitCfg.stdout));
      expect(explicitValidation.valid).toBe(true);
      if (!explicitValidation.valid) {
        expect.unreachable('Expected valid canonical ScanReport');
      }
      expect(
        explicitValidation.report.findings.some(
          (finding) => finding.ruleId === 'ENV001' && finding.evidence.includes('MISSING_REQ'),
        ),
      ).toBe(true);

      // 5. Explicit --output path containing spaces and non-ASCII characters
      const outputDir = path.join(tempRoot, 'reports 日本語');
      await mkdir(outputDir, { recursive: true });
      const outputFile = path.join(outputDir, `report ${folder}.json`);
      const fileExport = await execCli(
        ['scan', repoDir, '--format', 'json', '--output', outputFile],
        { cwd: unrelatedCwd, historyDir },
      );
      expect(fileExport.exitCode).toBe(EXIT_CODES.SUCCESS);
      expect(fileExport.stdout).toBe('');
      const exported = JSON.parse(await readFile(outputFile, 'utf8')) as unknown;
      expect(validateScanReport(exported).valid).toBe(true);

      // 6. Local scan history displays the non-ASCII/spaced project name without leaking absolute paths
      const historyResult = await execCli(['history'], {
        cwd: unrelatedCwd,
        historyDir,
      });
      expect(historyResult.exitCode).toBe(EXIT_CODES.SUCCESS);
      // Strip whitespace because narrow terminal table wrapping can split long folder names across lines.
      expect(historyResult.stdout.replace(/\s+/g, '')).toContain(folder.replace(/\s+/g, ''));
      assertNoLocalPathLeak(historyResult.stdout, [repoDir, historyDir, tempRoot]);
    },
  );
});
