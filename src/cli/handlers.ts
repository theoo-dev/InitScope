import { ConfigError, writeStarterConfigFile, type CliConfigOverrides } from '../config/index.js';
import { DiscoveryError, type DiscoveryFsAdapter } from '../core/discovery/index.js';
import type { ScanReport } from '../core/domain/index.js';
import {
  DEFAULT_HISTORY_LIMIT,
  HistoryError,
  listHistoryEntries,
  renderHistoryList,
  saveHistoryRecord,
  type HistoryFsAdapter,
  type ListHistoryResult,
} from '../core/history/index.js';
import {
  ReportOutputError,
  ReportValidationError,
  renderTerminalReport,
  serializeScanReport,
  shouldUseTerminalColor,
  writeJsonReportFile,
  type ReportOutputFsAdapter,
} from '../core/reports/index.js';
import {
  ScanCancelledError,
  runRepositoryScan,
  type RunRepositoryScanResult,
  type ScanProgressCallback,
} from '../core/scanner/index.js';
import {
  SourceAcquisitionError,
  acquireGitHubScanSource,
  type AcquisitionProgressCallback,
  type GitHubAcquisitionOptions,
  type ResolvedScanSource,
} from '../sources/index.js';
import { CliError, EXIT_CODES, type ExitCode } from './errors.js';
import type { InteractiveAppContext } from './interactive/types.js';
import type { ValidatedHistoryOptions, ValidatedScanOptions } from './options.js';
import { readPackageVersion } from './version.js';

export interface GitHubScanTarget {
  readonly repository: string;
  readonly ref?: string;
}

export interface ScanRequest {
  readonly targetPath?: string;
  readonly github?: GitHubScanTarget;
  readonly options: ValidatedScanOptions;
}

export interface ScanApplicationContext {
  readonly cliOverrides?: CliConfigOverrides;
  readonly cwd?: string;
  readonly version?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly now?: () => string;
  readonly fs?: DiscoveryFsAdapter;
  readonly historyDir?: string;
  readonly historyFs?: HistoryFsAdapter;
  readonly historyIdFactory?: () => string;
  readonly githubAcquisition?: GitHubAcquisitionOptions;
  readonly onAcquisitionProgress?: AcquisitionProgressCallback;
  readonly onCleanupWarning?: (warning: string) => void;
  readonly onProgress?: ScanProgressCallback;
  readonly signal?: AbortSignal;
}

export interface ScanApplicationResult {
  readonly scanResult: RunRepositoryScanResult;
  readonly historyWarning?: string;
  readonly cleanupWarning?: string;
}

export interface ScanHandlerContext extends ScanApplicationContext {
  readonly stdout?: (chunk: string) => void;
  readonly stderr?: (chunk: string) => void;
  readonly isTTY?: boolean;
  readonly terminalWidth?: number;
  readonly reportOutputFs?: ReportOutputFsAdapter;
}

export interface ExportReportOptions {
  readonly cwd?: string;
  readonly reportOutputFs?: ReportOutputFsAdapter;
}

export interface HistoryRequest {
  readonly options: ValidatedHistoryOptions;
}

export interface HistoryHandlerContext {
  readonly stdout?: (chunk: string) => void;
  readonly stderr?: (chunk: string) => void;
  readonly isTTY?: boolean;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly terminalWidth?: number;
  readonly historyDir?: string;
  readonly historyFs?: HistoryFsAdapter;
}

export interface InitConfigRequest {
  readonly targetPath: string;
  readonly stdout?: (chunk: string) => void;
}

export type InteractiveHandlerContext = InteractiveAppContext;

export interface CliHandlers {
  readonly scan: (request: ScanRequest, context?: ScanHandlerContext) => Promise<ExitCode>;
  readonly listProfiles: () => Promise<ExitCode>;
  readonly listHistory: (
    request?: HistoryRequest,
    context?: HistoryHandlerContext,
  ) => Promise<ExitCode>;
  readonly initConfig: (request?: InitConfigRequest) => Promise<ExitCode>;
  readonly interactive?: (context?: InteractiveHandlerContext) => Promise<ExitCode>;
}

/**
 * Shared application-layer scan operation used by both Raw CLI and Interactive Mode.
 *
 * Maps configuration, discovery, and report validation failures to `CliError`,
 * propagates `ScanCancelledError` untouched without persisting history, and
 * records completed canonical reports when `noHistory` is false.
 */
export async function executeScanApplication(
  request: ScanRequest,
  context?: ScanApplicationContext,
): Promise<ScanApplicationResult> {
  const version = context?.version ?? readPackageVersion();
  const cwd = context?.cwd ?? process.cwd();

  if (request.github !== undefined && request.targetPath !== undefined) {
    throw new CliError(
      'INVALID_ARGUMENT',
      'A local target path and a GitHub repository cannot be supplied together.',
    );
  }

  let acquiredSource: ResolvedScanSource | undefined;
  let cleanupWarning: string | undefined;

  const effectiveCleanupWarning =
    context?.onCleanupWarning ?? context?.githubAcquisition?.onCleanupWarning;

  if (request.github !== undefined) {
    try {
      acquiredSource = await acquireGitHubScanSource(request.github, {
        ...context?.githubAcquisition,
        toolVersion: version,
        env: context?.env ?? context?.githubAcquisition?.env,
        historyDir: context?.historyDir ?? context?.githubAcquisition?.historyDir,
        onProgress: context?.onAcquisitionProgress ?? context?.githubAcquisition?.onProgress,
        onCleanupWarning: effectiveCleanupWarning,
        signal: context?.signal ?? context?.githubAcquisition?.signal,
      });
    } catch (error) {
      if (error instanceof ScanCancelledError) {
        throw error;
      }
      if (error instanceof SourceAcquisitionError) {
        throw new CliError(error.code, error.message, {
          hint: error.hint,
          cause: error,
        });
      }
      throw error;
    }
  }

  const effectiveTargetPath = acquiredSource?.localScanRoot ?? request.targetPath;
  if (effectiveTargetPath === undefined) {
    throw new CliError('INVALID_ARGUMENT', 'A local target path or GitHub repository is required.');
  }
  const effectiveCwd = acquiredSource !== undefined ? acquiredSource.localScanRoot : cwd;

  let scanResult: RunRepositoryScanResult;
  let historyWarning: string | undefined;
  let completed = false;
  try {
    try {
      scanResult = await runRepositoryScan({
        targetPath: effectiveTargetPath,
        cwd: effectiveCwd,
        configPath: request.options.configPath,
        noConfig: request.options.noConfig,
        cliOverrides: context?.cliOverrides,
        toolVersion: version,
        now: context?.now,
        fs: context?.fs,
        ...(acquiredSource !== undefined
          ? {
              source: acquiredSource.provenance,
              ...(acquiredSource.projectMetadata !== undefined
                ? { projectOverride: acquiredSource.projectMetadata }
                : {}),
            }
          : { source: { kind: 'local' } }),
        onProgress: context?.onProgress,
        signal: context?.signal,
      });
    } catch (error) {
      if (error instanceof ScanCancelledError) {
        throw error;
      }
      if (error instanceof ConfigError) {
        throw new CliError('INVALID_CONFIG', error.message, {
          hint: error.hint,
          cause: error,
        });
      }
      if (error instanceof DiscoveryError) {
        const code = error.code === 'INACCESSIBLE_ROOT' ? 'INACCESSIBLE_PATH' : 'INVALID_PATH';
        throw new CliError(code, error.message, {
          hint: 'Check the target directory path and read permissions.',
          cause: error,
        });
      }
      if (error instanceof ReportValidationError) {
        throw new CliError('REPORT_VALIDATION_ERROR', error.message, {
          cause: error,
        });
      }
      throw error;
    }

    // Record completed canonical reports before optional `--output` export so
    // an export failure does not prevent persisting a completed scan.
    // History write failures never corrupt JSON stdout or alter exit codes 0/1.
    if (!request.options.noHistory) {
      try {
        const saveResult = await saveHistoryRecord(scanResult.report, {
          storageDir: context?.historyDir,
          env: context?.env,
          fs: context?.historyFs,
          idFactory: context?.historyIdFactory,
          targetRepositoryRoot: scanResult.discovery.canonicalRootPath,
        });
        if (!saveResult.saved) {
          historyWarning = saveResult.warning;
        }
      } catch (error) {
        historyWarning =
          error instanceof HistoryError ? error.message : 'Unable to save local scan history.';
      }
    }
    completed = true;
  } finally {
    if (acquiredSource !== undefined) {
      const cleanupResult = await acquiredSource.cleanup();
      if (!cleanupResult.cleaned) {
        cleanupWarning = cleanupResult.warning;
        if (!completed) {
          effectiveCleanupWarning?.(cleanupResult.warning);
        }
      }
    }
  }

  return {
    scanResult,
    ...(historyWarning !== undefined ? { historyWarning } : {}),
    ...(cleanupWarning !== undefined ? { cleanupWarning } : {}),
  };
}

function serializeReportOrThrow(report: ScanReport): string {
  try {
    return serializeScanReport(report);
  } catch (error) {
    if (error instanceof ReportValidationError) {
      throw new CliError('REPORT_VALIDATION_ERROR', error.message, { cause: error });
    }
    throw error;
  }
}

/**
 * Serializes a canonical `ScanReport` to JSON and writes it safely using
 * exclusive creation (`O_CREAT | O_EXCL`) and overwrite protection.
 */
export async function exportJsonReportApplication(
  report: ScanReport,
  outputPath: string,
  options: ExportReportOptions = {},
): Promise<void> {
  const cwd = options.cwd ?? process.cwd();
  const serialized = serializeReportOrThrow(report);

  try {
    await writeJsonReportFile(outputPath, serialized, {
      cwd,
      fs: options.reportOutputFs,
    });
  } catch (error) {
    if (error instanceof ReportOutputError) {
      throw new CliError(error.code, error.message, {
        hint: error.hint,
        cause: error,
      });
    }
    throw error;
  }
}

/**
 * Loads validated local scan history entries using the existing history store.
 */
export async function loadHistoryApplication(
  request?: HistoryRequest,
  context?: HistoryHandlerContext,
): Promise<ListHistoryResult> {
  const limit = request?.options.limit ?? DEFAULT_HISTORY_LIMIT;
  try {
    return await listHistoryEntries({
      limit,
      storageDir: context?.historyDir,
      env: context?.env,
      fs: context?.historyFs,
    });
  } catch (error) {
    if (error instanceof HistoryError) {
      throw new CliError('HISTORY_READ_FAILED', error.message, {
        hint: error.hint,
        cause: error,
      });
    }
    throw error;
  }
}

export const defaultCliHandlers: CliHandlers = {
  async scan(request: ScanRequest, context?: ScanHandlerContext): Promise<ExitCode> {
    const stdout = context?.stdout ?? ((chunk: string) => process.stdout.write(chunk));
    const stderr = context?.stderr ?? ((chunk: string) => process.stderr.write(chunk));
    const cwd = context?.cwd ?? process.cwd();

    const emitCleanupWarning =
      context?.onCleanupWarning ??
      context?.githubAcquisition?.onCleanupWarning ??
      ((warning: string) => {
        stderr(`Warning: ${warning}\n`);
      });

    const { scanResult, historyWarning, cleanupWarning } = await executeScanApplication(request, {
      ...context,
      onCleanupWarning: emitCleanupWarning,
    });
    if (historyWarning !== undefined) {
      stderr(`Warning: ${historyWarning}\n`);
    }
    if (cleanupWarning !== undefined) {
      emitCleanupWarning(cleanupWarning);
    }

    if (request.options.format === 'json') {
      if (request.options.outputPath !== undefined) {
        await exportJsonReportApplication(scanResult.report, request.options.outputPath, {
          cwd,
          reportOutputFs: context?.reportOutputFs,
        });
      } else {
        stdout(serializeReportOrThrow(scanResult.report));
      }
    } else {
      const useColor = shouldUseTerminalColor({
        isTTY: context?.isTTY ?? Boolean(process.stdout.isTTY),
        env: context?.env ?? process.env,
      });
      const width = context?.terminalWidth ?? process.stdout.columns;
      stdout(
        renderTerminalReport(scanResult.report, {
          color: useColor,
          width,
        }),
      );
    }

    return scanResult.threshold.exitCode;
  },

  async listProfiles(): Promise<ExitCode> {
    throw new CliError('NOT_IMPLEMENTED', 'The "profiles list" command is not yet implemented.', {
      hint: 'Profile listing will be implemented in a later phase.',
    });
  },

  async listHistory(request?: HistoryRequest, context?: HistoryHandlerContext): Promise<ExitCode> {
    const stdout = context?.stdout ?? ((chunk: string) => process.stdout.write(chunk));
    const stderr = context?.stderr ?? ((chunk: string) => process.stderr.write(chunk));

    const result = await loadHistoryApplication(request, context);

    const useColor = shouldUseTerminalColor({
      isTTY: context?.isTTY ?? Boolean(process.stdout.isTTY),
      env: context?.env ?? process.env,
    });
    const width = context?.terminalWidth ?? process.stdout.columns;
    stdout(
      renderHistoryList(result, {
        color: useColor,
        width,
      }),
    );

    if (result.skippedCount > 0) {
      const noun = result.skippedCount === 1 ? 'record' : 'records';
      stderr(`Warning: Skipped ${result.skippedCount} corrupted or unreadable history ${noun}.\n`);
    }

    return EXIT_CODES.SUCCESS;
  },

  async initConfig(request?: InitConfigRequest): Promise<ExitCode> {
    const targetPath = request?.targetPath ?? process.cwd();
    const stdout = request?.stdout ?? ((chunk: string) => process.stdout.write(chunk));

    try {
      const created = await writeStarterConfigFile(targetPath);
      stdout(`Created ${created.configFile} in "${created.targetDirectory}".\n`);
      return EXIT_CODES.SUCCESS;
    } catch (error) {
      if (error instanceof ConfigError) {
        const code =
          error.code === 'CONFIG_ALREADY_EXISTS' ? 'CONFIG_ALREADY_EXISTS' : 'INVALID_CONFIG';
        throw new CliError(code, error.message, {
          hint: error.hint,
          cause: error,
        });
      }
      throw error;
    }
  },

  async interactive(context?: InteractiveHandlerContext): Promise<ExitCode> {
    const { runInteractiveApp } = await import('./interactive/app.js');
    return runInteractiveApp(context);
  },
};
