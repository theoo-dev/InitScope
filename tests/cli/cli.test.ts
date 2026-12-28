import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ReportOutputFsAdapter } from '../../src/core/reports/index.js';
import { EXIT_CODES } from '../../src/cli/errors.js';
import type { CliHandlers, ScanRequest } from '../../src/cli/handlers.js';
import type { PathAccessAdapter } from '../../src/cli/path-validator.js';
import { runCli } from '../../src/cli/program.js';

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
  } = {},
): Promise<CapturedRun> {
  let stdout = '';
  let stderr = '';

  const exitCode = await runCli(argv, {
    cwd: options.cwd,
    handlers: options.handlers,
    fsAccess: options.fsAccess,
    reportOutputFs: options.reportOutputFs,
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

  beforeEach(async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), 'initscope-cli-test-'));
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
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
      const result = await invokeCli(['scan'], { cwd: tempRoot });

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

      await invokeCli(['scan', tempRoot]);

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

      const bypassed = await invokeCli(['scan', tempRoot, '--no-config']);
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
      const jsonWarnOk = await invokeCli(['scan', repoDir, '--format', 'json']);
      expect(jsonWarnOk.exitCode).toBe(EXIT_CODES.SUCCESS);
      expect(jsonWarnOk.stderr).toBe('');
      const parsed = JSON.parse(jsonWarnOk.stdout) as {
        schemaVersion: string;
        ruleSetVersion: string;
        summary: { warnings: number; errors: number };
      };
      expect(parsed.schemaVersion).toBe('1.0');
      expect(parsed.ruleSetVersion).toBe('0.1.0');
      expect(parsed.summary.warnings).toBeGreaterThanOrEqual(1);
      expect(jsonWarnOk.stdout).not.toContain('CLI_SECRET_SENTINEL');
      expect(jsonWarnOk.stdout).not.toContain('\u001b[');
      const canonicalRepoDir = await realpath(repoDir);
      expect(jsonWarnOk.stdout).not.toContain(repoDir);
      expect(jsonWarnOk.stdout).not.toContain(canonicalRepoDir);

      // --fail-on warning -> exits 1
      const warnFail = await invokeCli([
        'scan',
        repoDir,
        '--format',
        'json',
        '--fail-on',
        'warning',
      ]);
      expect(warnFail.exitCode).toBe(EXIT_CODES.THRESHOLD_EXCEEDED);
      expect(warnFail.stderr).toBe('');

      // Config failurePolicy.failOn = warning, overridden by explicit --fail-on error
      await writeFile(
        path.join(repoDir, 'initscope.config.json'),
        JSON.stringify({ version: 1, failurePolicy: { failOn: 'warning' } }),
        'utf8',
      );
      expect((await invokeCli(['scan', repoDir, '--format', 'json'])).exitCode).toBe(
        EXIT_CODES.THRESHOLD_EXCEEDED,
      );
      expect(
        (await invokeCli(['scan', repoDir, '--format', 'json', '--fail-on', 'error'])).exitCode,
      ).toBe(EXIT_CODES.SUCCESS);

      // --output writes canonical JSON file without printing JSON to stdout and refuses overwrite
      const outputFile = path.join(outDir, 'report.json');
      const fileExport = await invokeCli(
        ['scan', repoDir, '--format', 'json', '--output', 'out/report.json', '--fail-on', 'error'],
        { cwd: tempRoot },
      );
      expect(fileExport.exitCode).toBe(EXIT_CODES.SUCCESS);
      expect(fileExport.stdout).toBe('');
      expect(fileExport.stderr).toBe('');
      const exportedText = await readFile(outputFile, 'utf8');
      expect(exportedText).not.toContain('CLI_SECRET_SENTINEL');
      expect(JSON.parse(exportedText)).toMatchObject({ schemaVersion: '1.0' });

      const overwriteAttempt = await invokeCli(
        ['scan', repoDir, '--format', 'json', '--output', 'out/report.json'],
        { cwd: tempRoot },
      );
      expect(overwriteAttempt.exitCode).toBe(EXIT_CODES.ERROR);
      expect(overwriteAttempt.stderr).toContain('Error [OUTPUT_ALREADY_EXISTS]:');

      // --output without --format json rejected
      const badCombo = await invokeCli(['scan', repoDir, '--output', 'out/other.json'], {
        cwd: tempRoot,
      });
      expect(badCombo.exitCode).toBe(EXIT_CODES.ERROR);
      expect(badCombo.stderr).toContain('Error [INVALID_ARGUMENT]:');

      // Invalid output parent directory rejected
      const badDir = await invokeCli(
        ['scan', repoDir, '--format', 'json', '--output', 'nope/report.json'],
        { cwd: tempRoot },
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
        { cwd: tempRoot, reportOutputFs: failingOutputFs },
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

  describe('not-yet-implemented commands and exit code contract', () => {
    it.each([{ argv: ['profiles', 'list'] }, { argv: ['history'] }])(
      'returns NOT_IMPLEMENTED and exit 2 for $argv',
      async ({ argv }) => {
        const result = await invokeCli(argv);

        expect(result.exitCode).toBe(EXIT_CODES.ERROR);
        expect(result.stderr).toContain('Error [NOT_IMPLEMENTED]:');
        expect(result.stdout).toBe('');
      },
    );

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

      const scanRun = await execFileAsync(process.execPath, [binPath, 'scan', tempRoot]);
      expect(scanRun.stdout).toContain('InitScope v');
      expect(scanRun.stdout).toContain('Summary');

      await expect(execFileAsync(process.execPath, [binPath, 'nope'])).rejects.toMatchObject({
        code: EXIT_CODES.ERROR,
        stderr: expect.stringContaining('Error [UNKNOWN_COMMAND]:'),
      });
    });
  });
});
