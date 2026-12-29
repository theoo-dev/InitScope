export type SourceAcquisitionErrorCode =
  | 'INVALID_REPOSITORY'
  | 'INVALID_REF'
  | 'REPOSITORY_NOT_FOUND'
  | 'PRIVATE_REPOSITORY_UNSUPPORTED'
  | 'REF_NOT_FOUND'
  | 'GITHUB_RATE_LIMITED'
  | 'NETWORK_TIMEOUT'
  | 'UNEXPECTED_REDIRECT'
  | 'GITHUB_API_ERROR'
  | 'ARCHIVE_TOO_LARGE'
  | 'ARCHIVE_SECURITY_VIOLATION'
  | 'ARCHIVE_LIMIT_EXCEEDED'
  | 'ARCHIVE_INVALID'
  | 'WORKSPACE_ERROR';

export interface SourceAcquisitionErrorOptions {
  readonly hint?: string;
  readonly cause?: unknown;
}

/**
 * Structured error for remote repository acquisition and temporary workspace
 * operations. Messages and hints must never expose tokens, credentials, or
 * sensitive absolute temporary paths.
 */
export class SourceAcquisitionError extends Error {
  public readonly code: SourceAcquisitionErrorCode;
  public readonly hint?: string;

  constructor(
    code: SourceAcquisitionErrorCode,
    message: string,
    options: SourceAcquisitionErrorOptions = {},
  ) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'SourceAcquisitionError';
    this.code = code;
    if (options.hint !== undefined) {
      this.hint = options.hint;
    }
  }
}
