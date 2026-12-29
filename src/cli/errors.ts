import { ScanCancelledError } from '../core/scanner/types.js';
import type { SourceAcquisitionErrorCode } from '../sources/errors.js';

export const EXIT_CODES = {
  SUCCESS: 0,
  THRESHOLD_EXCEEDED: 1,
  ERROR: 2,
  INTERRUPTED: 130,
} as const;

export type ExitCode = (typeof EXIT_CODES)[keyof typeof EXIT_CODES];

export type CliErrorCode =
  | 'INVALID_ARGUMENT'
  | 'UNKNOWN_COMMAND'
  | 'UNKNOWN_OPTION'
  | 'INVALID_PATH'
  | 'INACCESSIBLE_PATH'
  | 'INVALID_CONFIG'
  | 'CONFIG_ALREADY_EXISTS'
  | 'INVALID_OUTPUT_PATH'
  | 'OUTPUT_ALREADY_EXISTS'
  | 'OUTPUT_WRITE_FAILED'
  | 'REPORT_VALIDATION_ERROR'
  | 'HISTORY_READ_FAILED'
  | 'INTERACTIVE_NOT_AVAILABLE'
  | SourceAcquisitionErrorCode
  | 'NOT_IMPLEMENTED'
  | 'INTERNAL_ERROR';

export interface CliErrorOptions {
  readonly exitCode?: ExitCode;
  readonly hint?: string;
  readonly cause?: unknown;
}

export class CliError extends Error {
  public readonly code: CliErrorCode;
  public readonly exitCode: ExitCode;
  public readonly hint?: string;

  constructor(code: CliErrorCode, message: string, options: CliErrorOptions = {}) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'CliError';
    this.code = code;
    this.exitCode = options.exitCode ?? EXIT_CODES.ERROR;
    if (options.hint !== undefined) {
      this.hint = options.hint;
    }
  }
}

export function formatCliError(error: unknown): string {
  if (error instanceof ScanCancelledError) {
    return 'Operation interrupted.';
  }
  if (error instanceof CliError) {
    const headline = `Error [${error.code}]: ${error.message}`;
    return error.hint !== undefined ? `${headline}\nHint: ${error.hint}` : headline;
  }

  return 'Error [INTERNAL_ERROR]: An unexpected internal error occurred.';
}

export function mapErrorToExitCode(error: unknown): ExitCode {
  if (error instanceof ScanCancelledError) {
    return EXIT_CODES.INTERRUPTED;
  }
  if (error instanceof CliError) {
    return error.exitCode;
  }

  return EXIT_CODES.ERROR;
}
