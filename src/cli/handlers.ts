import { ConfigError, writeStarterConfigFile, type CliConfigOverrides } from '../config/index.js';
import { DiscoveryError, type DiscoveryFsAdapter } from '../core/discovery/index.js';
import {
  ReportOutputError,
  ReportValidationError,
  renderTerminalReport,
  serializeScanReport,
  shouldUseTerminalColor,
  writeJsonReportFile,
  type ReportOutputFsAdapter,
} from '../core/reports/index.js';
import { runRepositoryScan } from '../core/scanner/index.js';
import { CliError, EXIT_CODES, type ExitCode } from './errors.js';
import type { ValidatedScanOptions } from './options.js';
import { readPackageVersion } from './version.js';

export interface ScanRequest {
  readonly targetPath: string;
  readonly options: ValidatedScanOptions;
}

export interface ScanHandlerContext {
  readonly cliOverrides?: CliConfigOverrides;
  readonly cwd?: string;
  readonly version?: string;
  readonly stdout?: (chunk: string) => void;
  readonly isTTY?: boolean;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly terminalWidth?: number;
  readonly now?: () => string;
  readonly fs?: DiscoveryFsAdapter;
  readonly reportOutputFs?: ReportOutputFsAdapter;
}

export interface InitConfigRequest {
  readonly targetPath: string;
  readonly stdout?: (chunk: string) => void;
}

export interface CliHandlers {
  readonly scan: (request: ScanRequest, context?: ScanHandlerContext) => Promise<ExitCode>;
  readonly listProfiles: () => Promise<ExitCode>;
  readonly listHistory: () => Promise<ExitCode>;
  readonly initConfig: (request?: InitConfigRequest) => Promise<ExitCode>;
}

export const defaultCliHandlers: CliHandlers = {
  async scan(request: ScanRequest, context?: ScanHandlerContext): Promise<ExitCode> {
    const stdout = context?.stdout ?? ((chunk: string) => process.stdout.write(chunk));
    const version = context?.version ?? readPackageVersion();
    const cwd = context?.cwd ?? process.cwd();

    let scanResult;
    try {
      scanResult = await runRepositoryScan({
        targetPath: request.targetPath,
        cwd,
        configPath: request.options.configPath,
        noConfig: request.options.noConfig,
        cliOverrides: context?.cliOverrides,
        toolVersion: version,
        now: context?.now,
        fs: context?.fs,
      });
    } catch (error) {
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

    if (request.options.format === 'json') {
      let serialized: string;
      try {
        serialized = serializeScanReport(scanResult.report);
      } catch (error) {
        if (error instanceof ReportValidationError) {
          throw new CliError('REPORT_VALIDATION_ERROR', error.message, { cause: error });
        }
        throw error;
      }

      if (request.options.outputPath !== undefined) {
        try {
          await writeJsonReportFile(request.options.outputPath, serialized, {
            cwd,
            fs: context?.reportOutputFs,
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
      } else {
        stdout(serialized);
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

  async listHistory(): Promise<ExitCode> {
    throw new CliError('NOT_IMPLEMENTED', 'The "history" command is not yet implemented.', {
      hint: 'Local scan history will be implemented in a later phase.',
    });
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
};
