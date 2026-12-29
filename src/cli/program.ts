import { Command, CommanderError } from 'commander';

import type { DiscoveryFsAdapter } from '../core/discovery/index.js';
import {
  MAX_HISTORY_LIMIT,
  MIN_HISTORY_LIMIT,
  type HistoryFsAdapter,
} from '../core/history/index.js';
import type { ReportOutputFsAdapter } from '../core/reports/index.js';
import {
  SourceAcquisitionError,
  parseGitHubRef,
  parseGitHubRepositoryInput,
  type GitHubAcquisitionOptions,
} from '../sources/index.js';
import {
  CliError,
  EXIT_CODES,
  formatCliError,
  mapErrorToExitCode,
  type ExitCode,
} from './errors.js';
import {
  defaultCliHandlers,
  type CliHandlers,
  type InteractiveHandlerContext,
} from './handlers.js';
import type { InteractiveTerminal } from './interactive/types.js';
import {
  ALLOWED_FAIL_ON,
  ALLOWED_FORMATS,
  ALLOWED_PROFILES,
  validateHistoryOptions,
  validateScanOptions,
} from './options.js';
import { validateTargetDirectory, type PathAccessAdapter } from './path-validator.js';
import { readPackageVersion } from './version.js';

export interface CliRuntimeDeps {
  readonly cwd?: string;
  readonly handlers?: CliHandlers;
  readonly fsAccess?: PathAccessAdapter;
  readonly fs?: DiscoveryFsAdapter;
  readonly reportOutputFs?: ReportOutputFsAdapter;
  readonly historyDir?: string;
  readonly historyFs?: HistoryFsAdapter;
  readonly historyIdFactory?: () => string;
  readonly githubAcquisition?: GitHubAcquisitionOptions;
  readonly version?: string;
  readonly isTTY?: boolean;
  readonly isInputTTY?: boolean;
  readonly interactiveTerminal?: InteractiveTerminal;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly terminalWidth?: number;
  readonly now?: () => string;
  readonly stdout?: (chunk: string) => void;
  readonly stderr?: (chunk: string) => void;
}

interface RawCommanderScanValues {
  readonly profile?: string;
  readonly format?: string;
  readonly output?: string;
  readonly failOn?: string;
}

const SCAN_VALUE_OPTIONS: ReadonlyMap<string, string> = new Map([
  ['--profile', 'a profile name'],
  ['--format', 'a report format'],
  ['--output', 'an output file path'],
  ['--config', 'a configuration file path'],
  ['--fail-on', 'a failure threshold'],
  ['--repo', 'a public GitHub repository URL or owner/name'],
  ['--ref', 'a Git branch, tag, or commit reference'],
]);

const RECOGNIZED_SCAN_OPTIONS: ReadonlySet<string> = new Set([
  ...SCAN_VALUE_OPTIONS.keys(),
  '--no-config',
  '--no-history',
  '-h',
  '--help',
  '-V',
  '--version',
]);

const HISTORY_VALUE_OPTIONS: ReadonlyMap<string, string> = new Map([
  ['--limit', `an integer between ${MIN_HISTORY_LIMIT} and ${MAX_HISTORY_LIMIT}`],
]);

const RECOGNIZED_HISTORY_OPTIONS: ReadonlySet<string> = new Set([
  ...HISTORY_VALUE_OPTIONS.keys(),
  '-h',
  '--help',
  '-V',
  '--version',
]);

const SHORT_OPTION_LIKE_PATTERN = /^-[A-Za-z][A-Za-z0-9-]*(?:=.*)?$/;

function isOptionLikeToken(token: string): boolean {
  return token.startsWith('--') || SHORT_OPTION_LIKE_PATTERN.test(token);
}

function validateOptionValueTokens(
  argv: readonly string[],
  commandName: string,
  valueOptions: ReadonlyMap<string, string>,
  recognizedOptions: ReadonlySet<string>,
): void {
  if (argv[0] !== commandName) {
    return;
  }

  for (let i = 1; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === undefined || token === '--') {
      break;
    }

    const expectedValue = valueOptions.get(token);
    if (expectedValue === undefined) {
      continue;
    }

    const next = argv[i + 1];
    if (next !== undefined) {
      const equalsIndex = next.indexOf('=');
      const nextOptionName = equalsIndex === -1 ? next : next.slice(0, equalsIndex);
      if (recognizedOptions.has(nextOptionName) || isOptionLikeToken(next)) {
        const label = recognizedOptions.has(nextOptionName) ? 'option' : 'option-like token';
        throw new CliError(
          'INVALID_ARGUMENT',
          `Option "${token}" requires ${expectedValue}, but received ${label} "${next}" instead.`,
          {
            hint: `Run "initscope ${commandName} --help" for usage information.`,
          },
        );
      }
      i += 1;
    }
  }
}

function cleanCommanderMessage(message: string): string {
  return message.replace(/^error:\s*/i, '').trim();
}

function mapCommanderError(error: CommanderError, argv: readonly string[]): CliError {
  if (error.code === 'commander.help') {
    const commandTokens = argv.filter((arg) => !arg.startsWith('-'));
    const helpIndex = commandTokens.indexOf('help');
    if (helpIndex !== -1) {
      const unknownTarget = commandTokens[helpIndex + 1];
      if (unknownTarget !== undefined) {
        const parentCommand =
          helpIndex > 0 ? commandTokens.slice(0, helpIndex).join(' ') : undefined;
        return new CliError(
          'UNKNOWN_COMMAND',
          parentCommand !== undefined
            ? `Unknown command "${unknownTarget}" for "${parentCommand}".`
            : `Unknown command "${unknownTarget}".`,
          {
            hint:
              parentCommand !== undefined
                ? `Run "initscope ${parentCommand} --help" to see available subcommands.`
                : 'Run "initscope --help" to see available commands.',
            cause: error,
          },
        );
      }
    }

    const parentCommand = commandTokens[0];
    if (parentCommand === 'profiles') {
      return new CliError('INVALID_ARGUMENT', 'Missing subcommand for "profiles".', {
        hint: 'Run "initscope profiles list" or "initscope profiles --help".',
        cause: error,
      });
    }
    if (parentCommand === 'config') {
      return new CliError('INVALID_ARGUMENT', 'Missing subcommand for "config".', {
        hint: 'Run "initscope config init" or "initscope config --help".',
        cause: error,
      });
    }
    return new CliError('INVALID_ARGUMENT', 'Missing required subcommand.', {
      hint: 'Run "initscope --help" to see available commands.',
      cause: error,
    });
  }

  const message = cleanCommanderMessage(error.message);

  if (error.code === 'commander.unknownCommand') {
    return new CliError('UNKNOWN_COMMAND', message, {
      hint: 'Run "initscope --help" to see available commands.',
      cause: error,
    });
  }

  if (error.code === 'commander.unknownOption') {
    return new CliError('UNKNOWN_OPTION', message, {
      hint: 'Run "initscope --help" or "<command> --help" to see valid options.',
      cause: error,
    });
  }

  return new CliError('INVALID_ARGUMENT', message, {
    hint: 'Run "initscope --help" or "<command> --help" for usage information.',
    cause: error,
  });
}

function configureCommandIO(command: Command, stdout: (chunk: string) => void): void {
  command.exitOverride().configureOutput({
    writeOut: stdout,
    writeErr: () => {
      // Errors and missing-subcommand messages are formatted centrally via formatCliError.
    },
    outputError: () => {
      // Errors are formatted centrally through formatCliError.
    },
  });
}

export interface CliProgramContext {
  readonly program: Command;
  readonly getExitCode: () => ExitCode;
}

export function createCliProgram(deps: CliRuntimeDeps = {}): CliProgramContext {
  const stdout = deps.stdout ?? ((chunk: string) => process.stdout.write(chunk));
  const stderr = deps.stderr ?? ((chunk: string) => process.stderr.write(chunk));
  const handlers = deps.handlers ?? defaultCliHandlers;
  const version = deps.version ?? readPackageVersion();

  let commandExitCode: ExitCode = EXIT_CODES.SUCCESS;

  const program = new Command();
  program
    .name('initscope')
    .description(
      'InitScope — open-source, CLI-first static repository readiness validator (read-only).',
    )
    .version(version, '-V, --version', 'output the current InitScope version')
    .option('--interactive', 'launch guided Interactive Mode (requires a TTY)');

  configureCommandIO(program, stdout);

  // Scan command
  const scanCommand = program
    .command('scan')
    .description(
      'Scan a local repository directory or public GitHub repository for readiness and configuration consistency',
    )
    .argument(
      '[path]',
      'target local repository directory path (defaults to current working directory; cannot be combined with --repo)',
    )
    .option('--repo <repository>', 'public GitHub repository URL or owner/name')
    .option('--ref <reference>', 'branch, tag, or commit reference (requires --repo)')
    .option('--profile <name>', `repository profile (${ALLOWED_PROFILES.join(', ')})`, 'auto')
    .option('--format <format>', `report format (${ALLOWED_FORMATS.join(', ')})`, 'terminal')
    .option('--output <path>', 'write canonical JSON report to a file (requires --format json)')
    .option('--config <path>', 'path to an explicit initscope.config.json file')
    .option(
      '--no-config',
      'disable automatic initscope.config.json discovery (cannot be combined with --config)',
    )
    .option('--no-history', 'disable automatic local scan history recording for this scan')
    .option('--fail-on <threshold>', `failure threshold (${ALLOWED_FAIL_ON.join(', ')})`, 'error');

  let explicitConfigPath: string | undefined;
  let explicitOutputPath: string | undefined;
  let explicitRepo: string | undefined;
  let explicitRef: string | undefined;
  let hasNoConfigFlag = false;
  let hasNoHistoryFlag = false;
  let hasExplicitProfile = false;
  let hasExplicitFailOn = false;

  scanCommand.on('option:config', (value: string) => {
    explicitConfigPath = value;
  });
  scanCommand.on('option:output', (value: string) => {
    explicitOutputPath = value;
  });
  scanCommand.on('option:repo', (value: string) => {
    explicitRepo = value;
  });
  scanCommand.on('option:ref', (value: string) => {
    explicitRef = value;
  });
  scanCommand.on('option:no-config', () => {
    hasNoConfigFlag = true;
  });
  scanCommand.on('option:no-history', () => {
    hasNoHistoryFlag = true;
  });
  scanCommand.on('option:profile', () => {
    hasExplicitProfile = true;
  });
  scanCommand.on('option:fail-on', () => {
    hasExplicitFailOn = true;
  });

  scanCommand.action(async (targetArg: string | undefined, rawOpts: RawCommanderScanValues) => {
    const options = validateScanOptions({
      profile: rawOpts.profile,
      format: rawOpts.format,
      outputPath: explicitOutputPath,
      explicitConfigPath,
      hasNoConfigFlag,
      hasNoHistoryFlag,
      failOn: rawOpts.failOn,
      repo: explicitRepo,
      ref: explicitRef,
    });

    if (explicitRepo !== undefined && targetArg !== undefined) {
      throw new CliError(
        'INVALID_ARGUMENT',
        'A local path argument cannot be combined with "--repo".',
        {
          hint: 'Pass either a local directory path or "--repo <owner/repo>", not both.',
        },
      );
    }

    const cliOverrides = {
      ...(hasExplicitProfile ? { profile: options.profile } : {}),
      ...(hasExplicitFailOn ? { failOn: options.failOn } : {}),
    };

    const handlerContext = {
      cliOverrides,
      cwd: deps.cwd,
      version,
      stdout,
      stderr,
      isTTY: deps.isTTY,
      env: deps.env,
      terminalWidth: deps.terminalWidth,
      now: deps.now,
      fs: deps.fs,
      reportOutputFs: deps.reportOutputFs,
      historyDir: deps.historyDir,
      historyFs: deps.historyFs,
      historyIdFactory: deps.historyIdFactory,
      githubAcquisition: deps.githubAcquisition,
    };

    if (explicitRepo !== undefined) {
      let normalizedRepo: string;
      let normalizedRef: string | undefined;
      try {
        normalizedRepo = parseGitHubRepositoryInput(explicitRepo).fullName;
        normalizedRef = explicitRef !== undefined ? parseGitHubRef(explicitRef) : undefined;
      } catch (error) {
        if (error instanceof SourceAcquisitionError) {
          throw new CliError(error.code, error.message, {
            hint: error.hint,
            cause: error,
          });
        }
        throw error;
      }

      const controller = new AbortController();
      const onSigint = (): void => {
        controller.abort(new Error('SIGINT'));
      };
      const callerSignal = deps.githubAcquisition?.signal;
      const onCallerAbort = (): void => {
        controller.abort(callerSignal?.reason);
      };
      if (callerSignal !== undefined) {
        if (callerSignal.aborted) {
          onCallerAbort();
        } else {
          callerSignal.addEventListener('abort', onCallerAbort, { once: true });
        }
      }
      process.once('SIGINT', onSigint);
      try {
        commandExitCode = await handlers.scan(
          {
            github: {
              repository: normalizedRepo,
              ...(normalizedRef !== undefined ? { ref: normalizedRef } : {}),
            },
            options,
          },
          {
            ...handlerContext,
            signal: controller.signal,
          },
        );
      } finally {
        process.removeListener('SIGINT', onSigint);
        callerSignal?.removeEventListener('abort', onCallerAbort);
      }
      return;
    }

    const targetPath = await validateTargetDirectory(targetArg, {
      cwd: deps.cwd,
      fsAccess: deps.fsAccess,
    });

    commandExitCode = await handlers.scan({ targetPath, options }, handlerContext);
  });

  configureCommandIO(scanCommand, stdout);

  // Profiles command group
  const profilesCommand = program
    .command('profiles')
    .description('Inspect available repository validation profiles');

  configureCommandIO(profilesCommand, stdout);

  const profilesListCommand = profilesCommand
    .command('list')
    .description('List built-in repository validation profiles (not yet implemented)')
    .action(async () => {
      commandExitCode = await handlers.listProfiles();
    });

  configureCommandIO(profilesListCommand, stdout);

  // History command
  const historyCommand = program
    .command('history')
    .description('List recent local repository scans')
    .option(
      '--limit <count>',
      `maximum number of scans to display (${MIN_HISTORY_LIMIT}-${MAX_HISTORY_LIMIT})`,
    );

  let explicitHistoryLimit: string | undefined;
  historyCommand.on('option:limit', (value: string) => {
    explicitHistoryLimit = value;
  });

  historyCommand.action(async () => {
    const options = validateHistoryOptions({ limit: explicitHistoryLimit });
    commandExitCode = await handlers.listHistory(
      { options },
      {
        stdout,
        stderr,
        isTTY: deps.isTTY,
        env: deps.env,
        terminalWidth: deps.terminalWidth,
        historyDir: deps.historyDir,
        historyFs: deps.historyFs,
      },
    );
  });

  configureCommandIO(historyCommand, stdout);

  // Config command group
  const configCommand = program
    .command('config')
    .description('Manage optional repository initscope.config.json files');

  configureCommandIO(configCommand, stdout);

  const configInitCommand = configCommand
    .command('init')
    .description('Create a starter initscope.config.json file')
    .argument('[path]', 'target repository directory path (defaults to current working directory)')
    .action(async (targetArg: string | undefined) => {
      const targetPath = await validateTargetDirectory(targetArg, {
        cwd: deps.cwd,
        fsAccess: deps.fsAccess,
      });

      commandExitCode = await handlers.initConfig({ targetPath, stdout });
    });

  configureCommandIO(configInitCommand, stdout);

  return {
    program,
    getExitCode: () => commandExitCode,
  };
}

function hasInteractiveTerminal(deps: CliRuntimeDeps): boolean {
  if (deps.interactiveTerminal !== undefined) {
    return true;
  }
  const hasInputTTY = deps.isInputTTY ?? Boolean(process.stdin.isTTY);
  const hasOutputTTY = deps.isTTY ?? Boolean(process.stdout.isTTY);
  return hasInputTTY && hasOutputTTY;
}

function isTopLevelInteractiveHelpOrVersion(argv: readonly string[]): boolean {
  let sawHelpOrVersion = false;
  for (const token of argv) {
    if (token === '--') {
      break;
    }
    if (token === '--help' || token === '-h' || token === '--version' || token === '-V') {
      sawHelpOrVersion = true;
      continue;
    }
    if (token !== '--interactive') {
      return false;
    }
  }
  return sawHelpOrVersion;
}

function containsInteractiveFlagBeforeTerminator(argv: readonly string[]): boolean {
  for (const token of argv) {
    if (token === '--') {
      break;
    }
    if (token === '--interactive') {
      return true;
    }
  }
  return false;
}

export async function runCli(
  argv: readonly string[],
  deps: CliRuntimeDeps = {},
): Promise<ExitCode> {
  const stdout = deps.stdout ?? ((chunk: string) => process.stdout.write(chunk));
  const stderr = deps.stderr ?? ((chunk: string) => process.stderr.write(chunk));

  try {
    const { program, getExitCode } = createCliProgram({
      cwd: deps.cwd,
      handlers: deps.handlers,
      fsAccess: deps.fsAccess,
      fs: deps.fs,
      reportOutputFs: deps.reportOutputFs,
      historyDir: deps.historyDir,
      historyFs: deps.historyFs,
      historyIdFactory: deps.historyIdFactory,
      githubAcquisition: deps.githubAcquisition,
      version: deps.version,
      isTTY: deps.isTTY,
      isInputTTY: deps.isInputTTY,
      interactiveTerminal: deps.interactiveTerminal,
      env: deps.env,
      terminalWidth: deps.terminalWidth,
      now: deps.now,
      stdout,
      stderr,
    });

    const interactiveContext: InteractiveHandlerContext = {
      cwd: deps.cwd,
      version: deps.version,
      env: deps.env,
      isTTY: deps.isTTY,
      terminalWidth: deps.terminalWidth,
      now: deps.now,
      fsAccess: deps.fsAccess,
      fs: deps.fs,
      reportOutputFs: deps.reportOutputFs,
      historyDir: deps.historyDir,
      historyFs: deps.historyFs,
      historyIdFactory: deps.historyIdFactory,
      githubAcquisition: deps.githubAcquisition,
      terminal: deps.interactiveTerminal,
      stdout,
      stderr,
    };

    const launchInteractive = async (): Promise<ExitCode> => {
      const handler = deps.handlers?.interactive ?? defaultCliHandlers.interactive;
      if (handler === undefined) {
        throw new CliError('INTERACTIVE_NOT_AVAILABLE', 'Interactive Mode is not available.');
      }
      return handler(interactiveContext);
    };

    if (argv.length === 0) {
      if (hasInteractiveTerminal(deps)) {
        return await launchInteractive();
      }
      program.outputHelp();
      stdout(
        '\nInteractive Mode requires an interactive terminal (TTY). Run an explicit command such as "initscope scan ." or "initscope --help".\n',
      );
      return EXIT_CODES.SUCCESS;
    }

    if (argv.length === 1 && argv[0] === '--interactive') {
      if (!hasInteractiveTerminal(deps)) {
        throw new CliError(
          'INTERACTIVE_NOT_AVAILABLE',
          'Interactive Mode requires an interactive terminal (TTY).',
          {
            hint: 'Run InitScope in an interactive terminal or invoke an explicit command such as "initscope scan .".',
          },
        );
      }
      return await launchInteractive();
    }

    if (
      containsInteractiveFlagBeforeTerminator(argv) &&
      !isTopLevelInteractiveHelpOrVersion(argv)
    ) {
      throw new CliError(
        'INVALID_ARGUMENT',
        'Option "--interactive" cannot be combined with commands or other options.',
        {
          hint: 'Run "initscope --interactive" alone or run an explicit command such as "initscope scan .".',
        },
      );
    }

    validateOptionValueTokens(argv, 'scan', SCAN_VALUE_OPTIONS, RECOGNIZED_SCAN_OPTIONS);
    validateOptionValueTokens(argv, 'history', HISTORY_VALUE_OPTIONS, RECOGNIZED_HISTORY_OPTIONS);
    await program.parseAsync([...argv], { from: 'user' });
    return getExitCode();
  } catch (error) {
    if (error instanceof CommanderError) {
      if (
        error.code === 'commander.helpDisplayed' ||
        error.code === 'commander.version' ||
        error.exitCode === 0
      ) {
        return EXIT_CODES.SUCCESS;
      }

      const mapped = mapCommanderError(error, argv);
      stderr(`${formatCliError(mapped)}\n`);
      return mapped.exitCode;
    }

    stderr(`${formatCliError(error)}\n`);
    return mapErrorToExitCode(error);
  }
}
