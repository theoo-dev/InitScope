import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { defaultHistoryFs, type HistoryFsAdapter } from '../../src/core/history/index.js';
import type { ReportOutputFsAdapter } from '../../src/core/reports/index.js';
import { EXIT_CODES } from '../../src/cli/errors.js';
import type { CliHandlers, ScanRequest } from '../../src/cli/handlers.js';
import type { PathAccessAdapter } from '../../src/cli/path-validator.js';
import { runCli } from '../../src/cli/program.js';
import type { GitHubFetchLike } from '../../src/sources/index.js';
import { buildTarGzBuffer } from '../helpers/tar-utils.js';

const execFileAsync = promisify(execFile);

const packageJson = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
) as { version: string };

interface CapturedRun {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

async function invokeCli(
  argv: readonly string[],
  options: {
    cwd?: string;
    handlers?: CliHandlers;
    fsAccess?: PathAccessAdapter;
    reportOutputFs?: ReportOutputFsAdapter;
    historyDir?: string;
    historyFs?: HistoryFsAdapter;
    historyIdFactory?: () => string;
    now?: () => string;
    isTTY?: boolean;
    env?: Readonly<Record<string, string | undefined>>;
    githubAcquisition?: import('../../src/sources/index.js').GitHubAcquisitionOptions;
  } = {},
): Promise<CapturedRun> {
  let stdout = '';
  let stderr = '';

  const exitCode = await runCli(argv, {
    cwd: options.cwd,
    handlers: options.handlers,
    fsAccess: options.fsAccess,
    reportOutputFs: options.reportOutputFs,
    historyDir: options.historyDir,
    historyFs: options.historyFs,
    historyIdFactory: options.historyIdFactory,
    now: options.now,
    isTTY: options.isTTY,
    env: options.env,
    githubAcquisition: options.githubAcquisition,
    stdout: (chunk) => {
      stdout += chunk;
    },
    stderr: (chunk) => {
      stderr += chunk;
    },
  });

  return { exitCode, stdout, stderr };
}

describe('InitScope CLI shell', () => {
  let tempRoot: string;
  let historyRoot: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), 'initscope-cli-test-'));
    historyRoot = await mkdtemp(path.join(tmpdir(), 'initscope-cli-history-'));
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
    await rm(historyRoot, { recursive: true, force: true });
  });

  describe('help and version', () => {
    it.each([[['--help']], [['-h']], [[]]])(
      'displays top-level help and exits 0 for argv %j',
      async (argv) => {
        const result = await invokeCli(argv);

        expect(result.exitCode).toBe(EXIT_CODES.SUCCESS);
        expect(result.stdout).toContain('initscope');
        expect(result.stdout).toContain('scan');
        expect(result.stdout).toContain('profiles');
        expect(result.stdout).toContain('history');
        expect(result.stdout).toContain('config');
        expect(result.stderr).toBe('');
      },
    );

    it.each([
      { argv: ['scan', '--help'] },
      { argv: ['help', 'scan'] },
      { argv: ['profiles', '--help'] },
      { argv: ['profiles', 'list', '--help'] },
      { argv: ['profiles', 'help', 'list'] },
      { argv: ['history', '--help'] },
      { argv: ['config', '--help'] },
      { argv: ['config', 'init', '--help'] },
      { argv: ['config', 'help', 'init'] },
    ])('displays subcommand help and exits 0 for $argv', async ({ argv }) => {
      const result = await invokeCli(argv);

      expect(result.exitCode).toBe(EXIT_CODES.SUCCESS);
      expect(result.stdout).toContain('Usage:');
      expect(result.stderr).toBe('');
    });

    it.each(['--version', '-V'])('prints package.json version and exits 0 for %s', async (flag) => {
      const result = await invokeCli([flag]);

      expect(result.exitCode).toBe(EXIT_CODES.SUCCESS);
      expect(result.stdout.trim()).toBe(packageJson.version);
      expect(result.stderr).toBe('');
    });
  });

  describe('unknown commands, unknown options, and missing arguments', () => {
    it('rejects unknown top-level command with UNKNOWN_COMMAND and exit 2', async () => {
      const result = await invokeCli(['bogus']);

      expect(result.exitCode).toBe(EXIT_CODES.ERROR);
      expect(result.stderr).toContain('Error [UNKNOWN_COMMAND]:');
    });

    it.each([
      { argv: ['profiles', 'unknown'] },
      { argv: ['config', 'unknown'] },
      { argv: ['help', 'bogus'] },
    ])('rejects unknown subcommand $argv with UNKNOWN_COMMAND and exit 2', async ({ argv }) => {
      const result = await invokeCli(argv);

      expect(result.exitCode).toBe(EXIT_CODES.ERROR);
      expect(result.stderr).toContain('Error [UNKNOWN_COMMAND]:');
    });

    it.each([
      { argv: ['profiles', 'help', 'bogus'], parent: 'profiles' },
      { argv: ['config', 'help', 'bogus'], parent: 'config' },
    ])(
      'rejects nested unknown help target $argv with UNKNOWN_COMMAND and exit 2',
      async ({ argv, parent }) => {
        const result = await invokeCli(argv);

        expect(result.exitCode).toBe(EXIT_CODES.ERROR);
        expect(result.stderr).toContain('Error [UNKNOWN_COMMAND]:');
        expect(result.stderr).toContain('bogus');
        expect(result.stderr).toContain(parent);
        expect(result.stderr).not.toContain('Missing subcommand');
      },
    );

    it.each([{ argv: ['--unknown'] }, { argv: ['scan', '--unknown'] }])(
      'rejects unknown option $argv with UNKNOWN_OPTION and exit 2',
      async ({ argv }) => {
        const result = await invokeCli(argv);

        expect(result.exitCode).toBe(EXIT_CODES.ERROR);
        expect(result.stderr).toContain('Error [UNKNOWN_OPTION]:');
      },
    );

    it.each([
      { argv: ['scan', '--profile'] },
      { argv: ['scan', '--format'] },
      { argv: ['scan', '--output'] },
      { argv: ['scan', '--config'] },
      { argv: ['scan', '--fail-on'] },
    ])(
      'rejects missing option argument for $argv with INVALID_ARGUMENT and exit 2',
      async ({ argv }) => {
        const result = await invokeCli(argv);

        expect(result.exitCode).toBe(EXIT_CODES.ERROR);
        expect(result.stderr).toContain('Error [INVALID_ARGUMENT]:');
      },
    );

    it.each([
      { argv: ['scan', '.', '--config', '--no-config'], option: '--config', valueHint: 'path' },
      { argv: ['scan', '--config', '--no-config'], option: '--config', valueHint: 'path' },
      { argv: ['scan', '--config', '--profile', 'node'], option: '--config', valueHint: 'path' },
      { argv: ['scan', '--config', '--format=json'], option: '--config', valueHint: 'path' },
      { argv: ['scan', '--config', '--help'], option: '--config', valueHint: 'path' },
      { argv: ['scan', '--config', '--version'], option: '--config', valueHint: 'path' },
      { argv: ['scan', '--config', '-V'], option: '--config', valueHint: 'path' },
      {
        argv: ['scan', '--profile', '--format', 'json'],
        option: '--profile',
        valueHint: 'profile',
      },
      {
        argv: ['scan', '--format', '--fail-on', 'warning'],
        option: '--format',
        valueHint: 'format',
      },
      { argv: ['scan', '--fail-on', '--no-config'], option: '--fail-on', valueHint: 'threshold' },
      {
        argv: ['scan', '--output', '--format', 'json'],
        option: '--output',
        valueHint: 'path',
      },
    ])(
      'rejects recognized option consumed as value for $option ($argv)',
      async ({ argv, option, valueHint }) => {
        const result = await invokeCli(argv, { cwd: tempRoot });

        expect(result.exitCode).toBe(EXIT_CODES.ERROR);
        expect(result.stderr).toContain('Error [INVALID_ARGUMENT]:');
        expect(result.stderr).toContain(option);
        expect(result.stderr.toLowerCase()).toContain(valueHint);
      },
    );

    it.each([
      { argv: ['scan', '--output', '--bogus'], option: '--output', valueHint: 'path' },
      { argv: ['scan', '--profile', '--bogus'], option: '--profile', valueHint: 'profile' },
      { argv: ['scan', '--format', '--bogus'], option: '--format', valueHint: 'format' },
      { argv: ['scan', '--config', '--bogus'], option: '--config', valueHint: 'path' },
      { argv: ['scan', '--fail-on', '--bogus'], option: '--fail-on', valueHint: 'threshold' },
      { argv: ['scan', '--output', '--unknown=1'], option: '--output', valueHint: 'path' },
      { argv: ['scan', '--config', '--unknown=1'], option: '--config', valueHint: 'path' },
      { argv: ['scan', '--output', '-x'], option: '--output', valueHint: 'path' },
      { argv: ['scan', '--profile', '-x'], option: '--profile', valueHint: 'profile' },
      { argv: ['scan', '--format', '-q=1'], option: '--format', valueHint: 'format' },
      { argv: ['scan', '--config', '-z'], option: '--config', valueHint: 'path' },
      { argv: ['scan', '--fail-on', '-w'], option: '--fail-on', valueHint: 'threshold' },
      { argv: ['scan', '--output', '--'], option: '--output', valueHint: 'path' },
      {
        argv: ['scan', '--format=json', '--output', '--bogus'],
        option: '--output',
        valueHint: 'path',
      },
    ])(
      'rejects unrecognized option-like token consumed as value for $option ($argv)',
      async ({ argv, option, valueHint }) => {
        const result = await invokeCli(argv, { cwd: tempRoot });

        expect(result.exitCode).toBe(EXIT_CODES.ERROR);
        expect(result.stderr).toContain('Error [INVALID_ARGUMENT]:');
        expect(result.stderr).toContain(option);
        expect(result.stderr.toLowerCase()).toContain(valueHint);
      },
    );

    it('preserves --option=value syntax, explicit relative hyphen paths, and positional paths after --', async () => {
      const captured: ScanRequest[] = [];
      const handlers: CliHandlers = {
        scan: async (request) => {
          captured.push(request);
          return EXIT_CODES.SUCCESS;
        },
        listProfiles: async () => EXIT_CODES.SUCCESS,
        listHistory: async () => EXIT_CODES.SUCCESS,
        initConfig: async () => EXIT_CODES.SUCCESS,
      };

      const equalsResult = await invokeCli(
        [
          'scan',
          tempRoot,
          '--profile=node',
          '--format=json',
          '--output=-report.json',
          '--config=./-initscope.config.json',
          '--fail-on=warning',
        ],
        { handlers },
      );
      expect(equalsResult.exitCode).toBe(EXIT_CODES.SUCCESS);
      expect(captured[0]).toEqual({
        targetPath: path.resolve(tempRoot),
        options: {
          profile: 'node',
          format: 'json',
          outputPath: '-report.json',
          configPath: './-initscope.config.json',
          noConfig: false,
          noHistory: false,
          failOn: 'warning',
        },
      });

      const relHyphenResult = await invokeCli(
        [
          'scan',
          tempRoot,
          '--format',
          'json',
          '--output',
          './-report.json',
          '--config',
          './-initscope.config.json',
        ],
        { handlers },
      );
      expect(relHyphenResult.exitCode).toBe(EXIT_CODES.SUCCESS);
      expect(captured[1]?.options.outputPath).toBe('./-report.json');
      expect(captured[1]?.options.configPath).toBe('./-initscope.config.json');

      const dashDashDir = path.join(tempRoot, '-repo');
      await mkdir(dashDashDir);
      const afterTerminator = await invokeCli(['scan', '--', '-repo'], {
        cwd: tempRoot,
        handlers,
      });
      expect(afterTerminator.exitCode).toBe(EXIT_CODES.SUCCESS);
      expect(captured[2]?.targetPath).toBe(path.resolve(dashDashDir));
    });

    it.each([['profiles'], ['config']])(
      'rejects parent command %s without subcommand with INVALID_ARGUMENT and exit 2',
      async (cmd) => {
        const result = await invokeCli([cmd]);

        expect(result.exitCode).toBe(EXIT_CODES.ERROR);
        expect(result.stderr).toContain('Error [INVALID_ARGUMENT]:');
      },
    );
  });

  describe('scan path and option validation', () => {
    it('defaults scan path to cwd and emits a terminal readiness report (exit 0) for an empty repo', async () => {
      const result = await invokeCli(['scan'], { cwd: tempRoot, historyDir: historyRoot });

      expect(result.exitCode).toBe(EXIT_CODES.SUCCESS);
      expect(result.stdout).toContain('InitScope v');
      expect(result.stdout).toContain('Summary');
      expect(result.stdout).toContain('generic');
      expect(result.stderr).toBe('');
    });

    it('resolves relative paths, absolute paths, and paths with spaces before calling handler', async () => {
      const relativeDir = path.join(tempRoot, 'my repo with spaces');
      await mkdir(relativeDir);

      const captured: ScanRequest[] = [];
      const handlers: CliHandlers = {
        scan: async (request) => {
          captured.push(request);
          return EXIT_CODES.SUCCESS;
        },
        listProfiles: async () => EXIT_CODES.SUCCESS,
        listHistory: async () => EXIT_CODES.SUCCESS,
        initConfig: async () => EXIT_CODES.SUCCESS,
      };

      const relResult = await invokeCli(['scan', './my repo with spaces'], {
        cwd: tempRoot,
        handlers,
      });
      const absResult = await invokeCli(['scan', relativeDir], { handlers });

      expect(relResult.exitCode).toBe(EXIT_CODES.SUCCESS);
      expect(absResult.exitCode).toBe(EXIT_CODES.SUCCESS);
      expect(captured).toHaveLength(2);
      expect(captured[0]?.targetPath).toBe(path.resolve(relativeDir));
      expect(captured[1]?.targetPath).toBe(path.resolve(relativeDir));
    });

    it('passes validated scan options through to the scan handler', async () => {
      let received: ScanRequest | undefined;
      const handlers: CliHandlers = {
        scan: async (request) => {
          received = request;
          return EXIT_CODES.SUCCESS;
        },
        listProfiles: async () => EXIT_CODES.SUCCESS,
        listHistory: async () => EXIT_CODES.SUCCESS,
        initConfig: async () => EXIT_CODES.SUCCESS,
      };

      const result = await invokeCli(
        [
          'scan',
          tempRoot,
          '--profile',
          'node',
          '--format',
          'json',
          '--config',
          'custom/initscope.config.json',
          '--fail-on',
          'warning',
        ],
        { handlers },
      );

      expect(result.exitCode).toBe(EXIT_CODES.SUCCESS);
      expect(received).toEqual({
        targetPath: path.resolve(tempRoot),
        options: {
          profile: 'node',
          format: 'json',
          configPath: 'custom/initscope.config.json',
          noConfig: false,
          noHistory: false,
          failOn: 'warning',
        },
      });
    });

    it('passes --no-config through to the scan handler when used alone', async () => {
      let received: ScanRequest | undefined;
      const handlers: CliHandlers = {
        scan: async (request) => {
          received = request;
          return EXIT_CODES.SUCCESS;
        },
        listProfiles: async () => EXIT_CODES.SUCCESS,
        listHistory: async () => EXIT_CODES.SUCCESS,
        initConfig: async () => EXIT_CODES.SUCCESS,
      };

      const result = await invokeCli(['scan', tempRoot, '--no-config'], { handlers });

      expect(result.exitCode).toBe(EXIT_CODES.SUCCESS);
      expect(received?.options.noConfig).toBe(true);
      expect(received?.options.configPath).toBeUndefined();
    });

    it('formats INACCESSIBLE_PATH errors with exit 2 through the CLI', async () => {
      const denied = Object.assign(new Error('Permission denied'), { code: 'EACCES' });
      const result = await invokeCli(['scan', tempRoot], {
        fsAccess: {
          stat: async () => {
            throw denied;
          },
          access: async () => undefined,
        },
      });

      expect(result.exitCode).toBe(EXIT_CODES.ERROR);
      expect(result.stderr).toContain('Error [INACCESSIBLE_PATH]:');
    });

    it('rejects --config combined with --no-config regardless of argument order', async () => {
      const first = await invokeCli(['scan', tempRoot, '--config', 'a.json', '--no-config']);
      const second = await invokeCli(['scan', tempRoot, '--no-config', '--config', 'a.json']);

      expect(first.exitCode).toBe(EXIT_CODES.ERROR);
      expect(first.stderr).toContain('Error [INVALID_ARGUMENT]:');
      expect(second.exitCode).toBe(EXIT_CODES.ERROR);
      expect(second.stderr).toContain('Error [INVALID_ARGUMENT]:');
    });

    it('rejects invalid profile, deferred html format, invalid fail-on, and blank config path', async () => {
      const invalidCases = [
        ['scan', tempRoot, '--profile', 'containerized'],
        ['scan', tempRoot, '--profile', 'ruby'],
        ['scan', tempRoot, '--format', 'html'],
        ['scan', tempRoot, '--format', 'yaml'],
        ['scan', tempRoot, '--fail-on', 'info'],
        ['scan', tempRoot, '--config', '   '],
      ];

      for (const argv of invalidCases) {
        const result = await invokeCli(argv);
        expect(result.exitCode).toBe(EXIT_CODES.ERROR);
        expect(result.stderr).toContain('Error [INVALID_ARGUMENT]:');
      }
    });

    it('rejects non-existent path and file path with INVALID_PATH (exit 2)', async () => {
      const missing = path.join(tempRoot, 'missing');
      const filePath = path.join(tempRoot, 'README.md');
      await writeFile(filePath, '# demo\n', 'utf8');

      const missingResult = await invokeCli(['scan', missing]);
      const fileResult = await invokeCli(['scan', filePath]);

      expect(missingResult.exitCode).toBe(EXIT_CODES.ERROR);
      expect(missingResult.stderr).toContain('Error [INVALID_PATH]:');
      expect(fileResult.exitCode).toBe(EXIT_CODES.ERROR);
      expect(fileResult.stderr).toContain('Error [INVALID_PATH]:');
    });

    it('never modifies files inside the target directory', async () => {
      const sentinel = path.join(tempRoot, 'sentinel.txt');
      await writeFile(sentinel, 'untouched', 'utf8');
      const before = await stat(sentinel);

      await invokeCli(['scan', tempRoot], { historyDir: historyRoot });

      expect(await readFile(sentinel, 'utf8')).toBe('untouched');
      expect((await stat(sentinel)).mtimeMs).toBe(before.mtimeMs);
    });
  });

  describe('config init and scan configuration loading', () => {
    it('creates a valid starter initscope.config.json in cwd or explicit path and refuses to overwrite', async () => {
      const result = await invokeCli(['config', 'init'], { cwd: tempRoot });
      expect(result.exitCode).toBe(EXIT_CODES.SUCCESS);
      expect(result.stdout).toContain('Created initscope.config.json');
      expect(result.stderr).toBe('');

      const created = JSON.parse(
        await readFile(path.join(tempRoot, 'initscope.config.json'), 'utf8'),
      ) as { version: number; profile: string };
      expect(created.version).toBe(1);
      expect(created.profile).toBe('auto');

      const duplicate = await invokeCli(['config', 'init', tempRoot]);
      expect(duplicate.exitCode).toBe(EXIT_CODES.ERROR);
      expect(duplicate.stderr).toContain('Error [CONFIG_ALREADY_EXISTS]:');
    });

    it('rejects malformed or out-of-root config during scan and bypasses auto config with --no-config', async () => {
      await writeFile(path.join(tempRoot, 'initscope.config.json'), '{ invalid json', 'utf8');

      const badAuto = await invokeCli(['scan', tempRoot]);
      expect(badAuto.exitCode).toBe(EXIT_CODES.ERROR);
      expect(badAuto.stderr).toContain('Error [INVALID_CONFIG]:');

      const bypassed = await invokeCli(['scan', tempRoot, '--no-config'], {
        historyDir: historyRoot,
      });
      expect(bypassed.exitCode).toBe(EXIT_CODES.SUCCESS);
      expect(bypassed.stdout).toContain('InitScope v');
      expect(bypassed.stderr).toBe('');

      const missingExplicit = await invokeCli(['scan', tempRoot, '--config', 'missing.json']);
      expect(missingExplicit.exitCode).toBe(EXIT_CODES.ERROR);
      expect(missingExplicit.stderr).toContain('Error [INVALID_CONFIG]:');

      const escapedExplicit = await invokeCli(['scan', tempRoot, '--config', '../outside.json']);
      expect(escapedExplicit.exitCode).toBe(EXIT_CODES.ERROR);
      expect(escapedExplicit.stderr).toContain('Error [INVALID_CONFIG]:');
    });

    it('supports --format json stdout, --output file export (no overwrite), exit codes, and secret safety', async () => {
      const repoDir = path.join(tempRoot, 'scan-repo');
      const outDir = path.join(tempRoot, 'out');
      await mkdir(repoDir);
      await mkdir(outDir);
      await writeFile(
        path.join(repoDir, 'package.json'),
        JSON.stringify({ name: 'scan-repo', scripts: { test: 'vitest' } }),
        'utf8',
      );
      await writeFile(path.join(repoDir, '.env'), 'API_KEY=CLI_SECRET_SENTINEL\n', 'utf8');
      await writeFile(path.join(repoDir, '.env.example'), 'PORT=\n', 'utf8');
      await writeFile(path.join(repoDir, 'app.js'), 'console.log(process.env.API_KEY);\n', 'utf8');
      await writeFile(path.join(repoDir, 'README.md'), '```bash\nnpm run missing\n```\n', 'utf8');

      // Default error threshold -> warning findings exit 0
      const jsonWarnOk = await invokeCli(['scan', repoDir, '--format', 'json'], {
        historyDir: historyRoot,
      });
      expect(jsonWarnOk.exitCode).toBe(EXIT_CODES.SUCCESS);
      expect(jsonWarnOk.stderr).toBe('');
      const parsed = JSON.parse(jsonWarnOk.stdout) as {
        schemaVersion: string;
        ruleSetVersion: string;
        summary: { warnings: number; errors: number };
      };
      expect(parsed.schemaVersion).toBe('1.1');
      expect(parsed.ruleSetVersion).toBe('0.1.0');
      expect(parsed.summary.warnings).toBeGreaterThanOrEqual(1);
      expect(jsonWarnOk.stdout).not.toContain('CLI_SECRET_SENTINEL');
      expect(jsonWarnOk.stdout).not.toContain('\u001b[');
      const canonicalRepoDir = await realpath(repoDir);
      expect(jsonWarnOk.stdout).not.toContain(repoDir);
      expect(jsonWarnOk.stdout).not.toContain(canonicalRepoDir);

      // --fail-on warning -> exits 1
      const warnFail = await invokeCli(
        ['scan', repoDir, '--format', 'json', '--fail-on', 'warning'],
        { historyDir: historyRoot },
      );
      expect(warnFail.exitCode).toBe(EXIT_CODES.THRESHOLD_EXCEEDED);
      expect(warnFail.stderr).toBe('');

      // Config failurePolicy.failOn = warning, overridden by explicit --fail-on error
      await writeFile(
        path.join(repoDir, 'initscope.config.json'),
        JSON.stringify({ version: 1, failurePolicy: { failOn: 'warning' } }),
        'utf8',
      );
      expect(
        (await invokeCli(['scan', repoDir, '--format', 'json'], { historyDir: historyRoot }))
          .exitCode,
      ).toBe(EXIT_CODES.THRESHOLD_EXCEEDED);
      expect(
        (
          await invokeCli(['scan', repoDir, '--format', 'json', '--fail-on', 'error'], {
            historyDir: historyRoot,
          })
        ).exitCode,
      ).toBe(EXIT_CODES.SUCCESS);

      // --output writes canonical JSON file without printing JSON to stdout and refuses overwrite
      const outputFile = path.join(outDir, 'report.json');
      const fileExport = await invokeCli(
        ['scan', repoDir, '--format', 'json', '--output', 'out/report.json', '--fail-on', 'error'],
        { cwd: tempRoot, historyDir: historyRoot },
      );
      expect(fileExport.exitCode).toBe(EXIT_CODES.SUCCESS);
      expect(fileExport.stdout).toBe('');
      expect(fileExport.stderr).toBe('');
      const exportedText = await readFile(outputFile, 'utf8');
      expect(exportedText).not.toContain('CLI_SECRET_SENTINEL');
      expect(JSON.parse(exportedText)).toMatchObject({
        schemaVersion: '1.1',
        source: { kind: 'local' },
      });

      const overwriteAttempt = await invokeCli(
        ['scan', repoDir, '--format', 'json', '--output', 'out/report.json'],
        { cwd: tempRoot, historyDir: historyRoot },
      );
      expect(overwriteAttempt.exitCode).toBe(EXIT_CODES.ERROR);
      expect(overwriteAttempt.stderr).toContain('Error [OUTPUT_ALREADY_EXISTS]:');

      // --output without --format json rejected
      const badCombo = await invokeCli(['scan', repoDir, '--output', 'out/other.json'], {
        cwd: tempRoot,
        historyDir: historyRoot,
      });
      expect(badCombo.exitCode).toBe(EXIT_CODES.ERROR);
      expect(badCombo.stderr).toContain('Error [INVALID_ARGUMENT]:');

      // Invalid output parent directory rejected
      const badDir = await invokeCli(
        ['scan', repoDir, '--format', 'json', '--output', 'nope/report.json'],
        { cwd: tempRoot, historyDir: historyRoot },
      );
      expect(badDir.exitCode).toBe(EXIT_CODES.ERROR);
      expect(badDir.stderr).toContain('Error [INVALID_OUTPUT_PATH]:');

      // Write failure paired with cleanup failure still exits 2 and warns partial file may remain
      const failingOutputFs: ReportOutputFsAdapter = {
        stat: async (targetPath) => {
          if (path.resolve(targetPath) === path.resolve(tempRoot)) {
            return { isDirectory: () => true };
          }
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        },
        openExclusive: async () => ({
          writeFile: async () => {
            throw Object.assign(new Error('Disk full'), { code: 'ENOSPC' });
          },
          close: async () => undefined,
        }),
        unlink: async () => {
          throw Object.assign(new Error('Permission denied'), { code: 'EACCES' });
        },
      };
      const partialFail = await invokeCli(
        ['scan', repoDir, '--format', 'json', '--output', 'partial.json'],
        { cwd: tempRoot, reportOutputFs: failingOutputFs, historyDir: historyRoot },
      );
      expect(partialFail.exitCode).toBe(EXIT_CODES.ERROR);
      expect(partialFail.stderr).toContain('Error [OUTPUT_WRITE_FAILED]:');
      expect(partialFail.stderr.toLowerCase()).toContain('partial');
    });

    it('passes explicit CLI overrides separately from defaults to the scan handler', async () => {
      const contexts: Array<{ profile?: string; failOn?: string } | undefined> = [];
      const handlers: CliHandlers = {
        scan: async (_request, context) => {
          contexts.push(context?.cliOverrides);
          return EXIT_CODES.SUCCESS;
        },
        listProfiles: async () => EXIT_CODES.SUCCESS,
        listHistory: async () => EXIT_CODES.SUCCESS,
        initConfig: async () => EXIT_CODES.SUCCESS,
      };

      await invokeCli(['scan', tempRoot], { handlers });
      await invokeCli(['scan', tempRoot, '--profile', 'auto', '--fail-on', 'error'], { handlers });

      expect(contexts).toEqual([{}, { profile: 'auto', failOn: 'error' }]);
    });
  });

  describe('local scan history (Phase 11)', () => {
    it('shows a friendly empty-history message (exit 0) and never scans a repository', async () => {
      let scanCalled = false;
      const missingHistory = path.join(historyRoot, 'missing-v1');
      const result = await invokeCli(['history'], {
        historyDir: missingHistory,
        fsAccess: {
          stat: async () => {
            scanCalled = true;
            throw new Error('history must never inspect repository paths');
          },
          access: async () => {
            scanCalled = true;
          },
        },
      });

      expect(result.exitCode).toBe(EXIT_CODES.SUCCESS);
      expect(result.stdout).toContain('No local scan history found.');
      expect(result.stdout).not.toContain(missingHistory);
      expect(result.stderr).toBe('');
      expect(scanCalled).toBe(false);
    });

    it('records completed scans (exit 0, exit 1, and even when --output fails), skips pre-report failures, and supports --no-history', async () => {
      const repoDir = path.join(tempRoot, 'hist-repo');
      const isolatedHistory = path.join(historyRoot, 'v1');
      await mkdir(repoDir);
      await writeFile(
        path.join(repoDir, 'package.json'),
        JSON.stringify({ name: 'hist-repo', scripts: { test: 'vitest' } }),
        'utf8',
      );
      await writeFile(path.join(repoDir, 'README.md'), '```bash\nnpm run missing\n```\n', 'utf8');

      // --no-history must not create the history directory
      const skippedScan = await invokeCli(['scan', repoDir, '--no-history'], {
        historyDir: isolatedHistory,
      });
      expect(skippedScan.exitCode).toBe(EXIT_CODES.SUCCESS);
      await expect(stat(isolatedHistory)).rejects.toMatchObject({ code: 'ENOENT' });

      // Pre-report failure (missing path) must not record history
      const failedScan = await invokeCli(['scan', path.join(tempRoot, 'nope')], {
        historyDir: isolatedHistory,
      });
      expect(failedScan.exitCode).toBe(EXIT_CODES.ERROR);
      await expect(stat(isolatedHistory)).rejects.toMatchObject({ code: 'ENOENT' });

      // Completed scan exit 0 is saved
      const scanOk = await invokeCli(['scan', repoDir], {
        historyDir: isolatedHistory,
        now: () => '2026-12-28T10:00:00.000Z',
        historyIdFactory: () => 'scan-ok-01',
      });
      expect(scanOk.exitCode).toBe(EXIT_CODES.SUCCESS);
      expect(scanOk.stderr).toBe('');

      // Completed scan exit 1 (--fail-on warning) is also saved
      const scanWarn = await invokeCli(['scan', repoDir, '--fail-on', 'warning'], {
        historyDir: isolatedHistory,
        now: () => '2026-12-28T11:00:00.000Z',
        historyIdFactory: () => 'scan-warn-02',
      });
      expect(scanWarn.exitCode).toBe(EXIT_CODES.THRESHOLD_EXCEEDED);
      expect(scanWarn.stderr).toBe('');

      // Completed scan whose --output fails still records history
      const badExport = await invokeCli(
        ['scan', repoDir, '--format', 'json', '--output', 'missing-parent/out.json'],
        {
          cwd: tempRoot,
          historyDir: isolatedHistory,
          now: () => '2026-12-28T12:00:00.000Z',
          historyIdFactory: () => 'scan-outfail-03',
        },
      );
      expect(badExport.exitCode).toBe(EXIT_CODES.ERROR);
      expect(badExport.stderr).toContain('Error [INVALID_OUTPUT_PATH]:');

      const files = await readdir(isolatedHistory);
      expect(files).toHaveLength(3);

      // Listing orders newest-first and honors --limit
      const listedAll = await invokeCli(['history'], { historyDir: isolatedHistory });
      expect(listedAll.exitCode).toBe(EXIT_CODES.SUCCESS);
      expect(listedAll.stdout).toContain('showing 3 of 3');
      expect(listedAll.stdout).not.toContain(isolatedHistory);
      expect(listedAll.stdout).not.toContain(repoDir);
      expect(listedAll.stdout.indexOf('2026-12-28T12:00:00.000Z')).toBeLessThan(
        listedAll.stdout.indexOf('2026-12-28T11:00:00.000Z'),
      );

      const listedLimited = await invokeCli(['history', '--limit', '1'], {
        historyDir: isolatedHistory,
      });
      expect(listedLimited.exitCode).toBe(EXIT_CODES.SUCCESS);
      expect(listedLimited.stdout).toContain('showing 1 of 3');

      // Ensure history files were never written inside the target repository
      expect((await readdir(repoDir)).sort()).toEqual(['README.md', 'package.json']);
    });

    it('rejects invalid --limit values and option-like tokens with exit 2', async () => {
      for (const argv of [
        ['history', '--limit', '0'],
        ['history', '--limit', '-5'],
        ['history', '--limit', '1.5'],
        ['history', '--limit', 'abc'],
        ['history', '--limit', '101'],
        ['history', '--limit', '--bogus'],
        ['history', '--limit', '--help'],
        ['history', '--limit', '-x'],
        ['history', '--limit', '--'],
      ]) {
        const result = await invokeCli(argv, { historyDir: historyRoot });
        expect(result.exitCode).toBe(EXIT_CODES.ERROR);
        expect(result.stderr).toContain('Error [INVALID_ARGUMENT]:');
      }
    });

    it('warns on corrupt records while showing valid ones, and exits 2 on inaccessible storage', async () => {
      const isolatedHistory = path.join(historyRoot, 'mixed-v1');
      await mkdir(isolatedHistory, { recursive: true });
      await invokeCli(['scan', tempRoot], {
        historyDir: isolatedHistory,
        historyIdFactory: () => 'valid-001',
      });
      await writeFile(
        path.join(isolatedHistory, '20261228T130000000Z_corrupt-001.json'),
        '{ not valid json',
        'utf8',
      );

      const listed = await invokeCli(['history'], { historyDir: isolatedHistory });
      expect(listed.exitCode).toBe(EXIT_CODES.SUCCESS);
      expect(listed.stdout).toContain('valid-00');
      expect(listed.stderr).toContain('Warning: Skipped 1 corrupted or unreadable history record.');
      expect(listed.stderr).not.toContain(isolatedHistory);

      const deniedFs: HistoryFsAdapter = {
        ...defaultHistoryFs,
        lstat: async () => {
          throw Object.assign(new Error(`EACCES ${isolatedHistory}`), { code: 'EACCES' });
        },
      };
      const inaccessible = await invokeCli(['history'], {
        historyDir: isolatedHistory,
        historyFs: deniedFs,
      });
      expect(inaccessible.exitCode).toBe(EXIT_CODES.ERROR);
      expect(inaccessible.stderr).toContain('Error [HISTORY_READ_FAILED]:');
      expect(inaccessible.stderr).not.toContain(isolatedHistory);
    });

    it('preserves scan exit code and valid JSON stdout when history persistence fails or targets inside the repo', async () => {
      const failWriteFs: HistoryFsAdapter = {
        ...defaultHistoryFs,
        mkdir: async () => {
          throw Object.assign(new Error(`EACCES ${historyRoot}`), { code: 'EACCES' });
        },
      };

      const scanWithHistoryFail = await invokeCli(['scan', tempRoot, '--format', 'json'], {
        historyDir: historyRoot,
        historyFs: failWriteFs,
      });
      expect(scanWithHistoryFail.exitCode).toBe(EXIT_CODES.SUCCESS);
      expect(scanWithHistoryFail.stderr).toContain('Warning:');
      expect(scanWithHistoryFail.stderr).not.toContain(historyRoot);
      expect(() => JSON.parse(scanWithHistoryFail.stdout)).not.toThrow();

      // Forced inside-repo history directory warns on stderr and writes nothing inside repo
      const insideRepoHistory = path.join(tempRoot, '.inside-history');
      const scanInside = await invokeCli(['scan', tempRoot, '--format', 'json'], {
        historyDir: insideRepoHistory,
      });
      expect(scanInside.exitCode).toBe(EXIT_CODES.SUCCESS);
      expect(scanInside.stderr.toLowerCase()).toContain('inside the scanned repository');
      expect(() => JSON.parse(scanInside.stdout)).not.toThrow();
      await expect(stat(insideRepoHistory)).rejects.toMatchObject({ code: 'ENOENT' });

      // Canonical ancestor verification failure warns cleanly without breaking JSON stdout or exit 0
      const inaccessibleAncestor = path.join(historyRoot, 'denied-parent');
      const nestedUnderDenied = path.join(inaccessibleAncestor, 'missing', 'v1');
      const ancestorFailFs: HistoryFsAdapter = {
        ...defaultHistoryFs,
        realpath: async (targetPath) => {
          if (path.resolve(targetPath) === path.resolve(inaccessibleAncestor)) {
            throw Object.assign(new Error(`EACCES ${inaccessibleAncestor}`), { code: 'EACCES' });
          }
          return defaultHistoryFs.realpath(targetPath);
        },
      };
      const scanAncestorFail = await invokeCli(['scan', tempRoot, '--format', 'json'], {
        historyDir: nestedUnderDenied,
        historyFs: ancestorFailFs,
      });
      expect(scanAncestorFail.exitCode).toBe(EXIT_CODES.SUCCESS);
      expect(scanAncestorFail.stderr).toContain('Warning:');
      expect(scanAncestorFail.stderr).not.toContain(inaccessibleAncestor);
      expect(scanAncestorFail.stderr).not.toContain(historyRoot);
      expect(() => JSON.parse(scanAncestorFail.stdout)).not.toThrow();
    });

    it('respects NO_COLOR and TERM=dumb for history command output', async () => {
      const isolatedHistory = path.join(historyRoot, 'color-v1');
      await invokeCli(['scan', tempRoot], { historyDir: isolatedHistory });

      const ttyColored = await invokeCli(['history'], {
        historyDir: isolatedHistory,
        isTTY: true,
        env: {},
      });
      expect(ttyColored.stdout).toContain('\u001b[');

      const noColor = await invokeCli(['history'], {
        historyDir: isolatedHistory,
        isTTY: true,
        env: { NO_COLOR: '1' },
      });
      expect(noColor.stdout).not.toContain('\u001b[');

      const dumbTerm = await invokeCli(['history'], {
        historyDir: isolatedHistory,
        isTTY: true,
        env: { TERM: 'dumb' },
      });
      expect(dumbTerm.stdout).not.toContain('\u001b[');
    });
  });

  describe('not-yet-implemented commands and exit code contract', () => {
    it('returns NOT_IMPLEMENTED and exit 2 for profiles list', async () => {
      const result = await invokeCli(['profiles', 'list']);

      expect(result.exitCode).toBe(EXIT_CODES.ERROR);
      expect(result.stderr).toContain('Error [NOT_IMPLEMENTED]:');
      expect(result.stdout).toBe('');
    });

    it.each([EXIT_CODES.SUCCESS, EXIT_CODES.THRESHOLD_EXCEEDED, EXIT_CODES.ERROR])(
      'preserves handler exit code %d',
      async (expectedCode) => {
        const handlers: CliHandlers = {
          scan: async () => expectedCode,
          listProfiles: async () => expectedCode,
          listHistory: async () => expectedCode,
          initConfig: async () => expectedCode,
        };

        const result = await invokeCli(['scan', tempRoot], { handlers });
        expect(result.exitCode).toBe(expectedCode);
      },
    );

    it('formats unexpected internal handler errors safely without stack traces and exits 2', async () => {
      const handlers: CliHandlers = {
        scan: async () => {
          throw new Error('SECRET_INTERNAL_STACK_DETAIL');
        },
        listProfiles: async () => EXIT_CODES.SUCCESS,
        listHistory: async () => EXIT_CODES.SUCCESS,
        initConfig: async () => EXIT_CODES.SUCCESS,
      };

      const result = await invokeCli(['scan', tempRoot], { handlers });

      expect(result.exitCode).toBe(EXIT_CODES.ERROR);
      expect(result.stderr).toContain(
        'Error [INTERNAL_ERROR]: An unexpected internal error occurred.',
      );
      expect(result.stderr).not.toContain('SECRET_INTERNAL_STACK_DETAIL');
    });

    it('maps ScanCancelledError to exit code 130 with a clean message', async () => {
      const { ScanCancelledError } = await import('../../src/core/scanner/types.js');
      const handlers: CliHandlers = {
        scan: async () => {
          throw new ScanCancelledError('cancelled');
        },
        listProfiles: async () => EXIT_CODES.SUCCESS,
        listHistory: async () => EXIT_CODES.SUCCESS,
        initConfig: async () => EXIT_CODES.SUCCESS,
      };

      const result = await invokeCli(['scan', '--repo', 'octocat/demo'], { handlers });
      expect(result.exitCode).toBe(EXIT_CODES.INTERRUPTED);
      expect(result.stderr.trim()).toBe('Operation interrupted.');
    });

    it('supports --repo and --ref for public GitHub scans, rejects ambiguous combinations, preserves JSON stdout, and cleans up temp files', async () => {
      const sha = '22334455667788990011aabbccddeeff22334455';
      const workspaceBase = path.join(tempRoot, 'gh-cli-ws');
      await mkdir(workspaceBase, { recursive: true });

      const tar = buildTarGzBuffer([
        { name: 'octocat-cli-demo-2233445/', typeFlag: '5' },
        {
          name: 'octocat-cli-demo-2233445/package.json',
          typeFlag: '0',
          content: JSON.stringify({ name: 'cli-demo', engines: { node: '^24.0.0' } }),
        },
        {
          name: 'octocat-cli-demo-2233445/README.md',
          typeFlag: '0',
          content: '```bash\nnpm run nonexistent\n```\n',
        },
      ]);

      const fetchImpl: GitHubFetchLike = async (url) => {
        if (url === 'https://api.github.com/repos/octocat/cli-demo') {
          return new Response(
            JSON.stringify({
              full_name: 'octocat/cli-demo',
              default_branch: 'main',
              private: false,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (url === 'https://api.github.com/repos/octocat/cli-demo/commits/main') {
          return new Response(JSON.stringify({ sha }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (url === `https://api.github.com/repos/octocat/cli-demo/tarball/${sha}`) {
          return new Response(new Uint8Array(tar), { status: 200 });
        }
        throw new Error(`Unexpected URL: ${url}`);
      };

      // Rejects combining [path] and --repo
      const both = await invokeCli(['scan', tempRoot, '--repo', 'octocat/cli-demo']);
      expect(both.exitCode).toBe(EXIT_CODES.ERROR);
      expect(both.stderr).toContain('INVALID_ARGUMENT');

      // Rejects --ref without --repo
      const refOnly = await invokeCli(['scan', tempRoot, '--ref', 'main']);
      expect(refOnly.exitCode).toBe(EXIT_CODES.ERROR);
      expect(refOnly.stderr).toContain('INVALID_ARGUMENT');

      // Rejects unsupported host
      const badHost = await invokeCli(['scan', '--repo', 'https://gitlab.com/octocat/cli-demo']);
      expect(badHost.exitCode).toBe(EXIT_CODES.ERROR);
      expect(badHost.stderr).toContain('INVALID_REPOSITORY');

      // Valid --repo JSON scan (exit 0 under default threshold, exit 1 under --fail-on warning)
      const jsonRun = await invokeCli(
        ['scan', '--repo', 'https://github.com/octocat/cli-demo.git', '--format', 'json'],
        {
          historyDir: historyRoot,
          githubAcquisition: { fetch: fetchImpl, tempBaseDir: workspaceBase },
        },
      );
      expect(jsonRun.exitCode).toBe(EXIT_CODES.SUCCESS);
      expect(jsonRun.stderr).toBe('');
      expect(jsonRun.stdout).not.toContain(workspaceBase);
      const parsed = JSON.parse(jsonRun.stdout) as {
        schemaVersion: string;
        source: { kind: string; repository: string; requestedRef: string; resolvedCommit: string };
      };
      expect(parsed.schemaVersion).toBe('1.1');
      expect(parsed.source).toEqual({
        kind: 'github',
        repository: 'octocat/cli-demo',
        repositoryUrl: 'https://github.com/octocat/cli-demo',
        requestedRef: 'main',
        resolvedCommit: sha,
      });
      expect(await readdir(workspaceBase)).toEqual([]);

      const warnRun = await invokeCli(
        [
          'scan',
          '--repo',
          'octocat/cli-demo',
          '--ref',
          'main',
          '--fail-on',
          'warning',
          '--no-history',
        ],
        {
          historyDir: historyRoot,
          githubAcquisition: { fetch: fetchImpl, tempBaseDir: workspaceBase },
        },
      );
      expect(warnRun.exitCode).toBe(EXIT_CODES.THRESHOLD_EXCEEDED);
      expect(warnRun.stdout).toContain('Source:');
      expect(warnRun.stdout).toContain('octocat/cli-demo');
      expect(await readdir(workspaceBase)).toEqual([]);
    });
  });

  describe('compiled CLI entry point', () => {
    const binPath = path.resolve('dist/cli/bin.js');

    it('includes a Node.js shebang and runs --version, --help, scan, and unknown commands with expected exit codes', async () => {
      const binSource = readFileSync(binPath, 'utf8');
      expect(binSource.startsWith('#!/usr/bin/env node')).toBe(true);

      const versionRun = await execFileAsync(process.execPath, [binPath, '--version']);
      expect(versionRun.stdout.trim()).toBe(packageJson.version);

      const helpRun = await execFileAsync(process.execPath, [binPath, '--help']);
      expect(helpRun.stdout).toContain('initscope');
      expect(helpRun.stdout).toContain('--interactive');

      const scanRun = await execFileAsync(process.execPath, [binPath, 'scan', tempRoot], {
        env: {
          ...process.env,
          LOCALAPPDATA: historyRoot,
          APPDATA: historyRoot,
          XDG_STATE_HOME: historyRoot,
        },
      });
      expect(scanRun.stdout).toContain('InitScope v');
      expect(scanRun.stdout).toContain('Summary');

      await expect(execFileAsync(process.execPath, [binPath, 'nope'])).rejects.toMatchObject({
        code: EXIT_CODES.ERROR,
        stderr: expect.stringContaining('Error [UNKNOWN_COMMAND]:'),
      });
    }, 15_000);

    it('exits cleanly without hanging for no-arg and --interactive invocations without a TTY', async () => {
      const noArgRun = await execFileAsync(process.execPath, [binPath], { timeout: 10_000 });
      expect(noArgRun.stdout).toContain('Usage: initscope');
      expect(noArgRun.stdout).toContain('Interactive Mode requires an interactive terminal');

      await expect(
        execFileAsync(process.execPath, [binPath, '--interactive'], { timeout: 10_000 }),
      ).rejects.toMatchObject({
        code: EXIT_CODES.ERROR,
        stderr: expect.stringContaining('INTERACTIVE_NOT_AVAILABLE'),
      });
    }, 15_000);
  });
});
