import {
  ConfigError,
  loadRepositoryConfig,
  writeStarterConfigFile,
  type CliConfigOverrides,
} from '../config/index.js';
import { CliError, EXIT_CODES, type ExitCode } from './errors.js';
import type { ValidatedScanOptions } from './options.js';

export interface ScanRequest {
  readonly targetPath: string;
  readonly options: ValidatedScanOptions;
}

export interface ScanHandlerContext {
  readonly cliOverrides?: CliConfigOverrides;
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
    try {
      await loadRepositoryConfig({
        targetPath: request.targetPath,
        configPath: request.options.configPath,
        noConfig: request.options.noConfig,
        cliOverrides: context?.cliOverrides,
      });
    } catch (error) {
      if (error instanceof ConfigError) {
        throw new CliError('INVALID_CONFIG', error.message, {
          hint: error.hint,
          cause: error,
        });
      }
      throw error;
    }

    throw new CliError(
      'NOT_IMPLEMENTED',
      `Target directory validated ("${request.targetPath}"), but repository scanning is not yet implemented.`,
      {
        hint: 'Scanning will be implemented in subsequent phases. No files were modified.',
      },
    );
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
