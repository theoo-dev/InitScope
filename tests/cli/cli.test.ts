import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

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
  } = {},
): Promise<CapturedRun> {
  let stdout = '';
  let stderr = '';

  const exitCode = await runCli(argv, {
    cwd: options.cwd,
    handlers: options.handlers,
    fsAccess: options.fsAccess,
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
    it('defaults scan path to cwd and returns NOT_IMPLEMENTED (exit 2) without faking success', async () => {
      const result = await invokeCli(['scan'], { cwd: tempRoot });

      expect(result.exitCode).toBe(EXIT_CODES.ERROR);
      expect(result.stderr).toContain('Error [NOT_IMPLEMENTED]:');
      expect(result.stderr).toContain(path.resolve(tempRoot));
      expect(result.stdout).toBe('');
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
      expect(bypassed.exitCode).toBe(EXIT_CODES.ERROR);
      expect(bypassed.stderr).toContain('Error [NOT_IMPLEMENTED]:');

      const missingExplicit = await invokeCli(['scan', tempRoot, '--config', 'missing.json']);
      expect(missingExplicit.exitCode).toBe(EXIT_CODES.ERROR);
      expect(missingExplicit.stderr).toContain('Error [INVALID_CONFIG]:');

      const escapedExplicit = await invokeCli(['scan', tempRoot, '--config', '../outside.json']);
      expect(escapedExplicit.exitCode).toBe(EXIT_CODES.ERROR);
      expect(escapedExplicit.stderr).toContain('Error [INVALID_CONFIG]:');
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

      await expect(
        execFileAsync(process.execPath, [binPath, 'scan', tempRoot]),
      ).rejects.toMatchObject({
        code: EXIT_CODES.ERROR,
        stderr: expect.stringContaining('Error [NOT_IMPLEMENTED]:'),
      });

      await expect(execFileAsync(process.execPath, [binPath, 'nope'])).rejects.toMatchObject({
        code: EXIT_CODES.ERROR,
        stderr: expect.stringContaining('Error [UNKNOWN_COMMAND]:'),
      });
    });
  });
});
