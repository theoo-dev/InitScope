import { CliError, type ExitCode } from './errors.js';
import type { ValidatedScanOptions } from './options.js';

export interface ScanRequest {
  readonly targetPath: string;
  readonly options: ValidatedScanOptions;
}

export interface CliHandlers {
  readonly scan: (request: ScanRequest) => Promise<ExitCode>;
  readonly listProfiles: () => Promise<ExitCode>;
  readonly listHistory: () => Promise<ExitCode>;
  readonly initConfig: () => Promise<ExitCode>;
}

export const defaultCliHandlers: CliHandlers = {
  async scan(request: ScanRequest): Promise<ExitCode> {
    throw new CliError(
      'NOT_IMPLEMENTED',
      `Target directory validated ("${request.targetPath}"), but repository scanning is not yet implemented.`,
      {
        hint: 'Scanning will be implemented in subsequent phases. No files were read or modified.',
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

  async initConfig(): Promise<ExitCode> {
    throw new CliError('NOT_IMPLEMENTED', 'The "config init" command is not yet implemented.', {
      hint: 'Configuration template generation will be implemented in a later phase.',
    });
  },
};
