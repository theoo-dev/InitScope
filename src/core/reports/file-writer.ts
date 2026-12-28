import { constants } from 'node:fs';
import { open, stat, unlink } from 'node:fs/promises';
import path from 'node:path';

import { getNodeErrorCode } from '../discovery/index.js';

export type ReportOutputErrorCode =
  'INVALID_OUTPUT_PATH' | 'OUTPUT_ALREADY_EXISTS' | 'OUTPUT_WRITE_FAILED';

export interface ReportOutputErrorOptions {
  readonly hint?: string;
  readonly cause?: unknown;
  readonly cleanupCause?: unknown;
  readonly partialFileMayRemain?: boolean;
}

export class ReportOutputError extends Error {
  public readonly code: ReportOutputErrorCode;
  public readonly hint?: string;
  public readonly cleanupCause?: unknown;
  public readonly partialFileMayRemain: boolean;

  constructor(
    code: ReportOutputErrorCode,
    message: string,
    options: ReportOutputErrorOptions = {},
  ) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'ReportOutputError';
    this.code = code;
    this.partialFileMayRemain = options.partialFileMayRemain ?? false;
    if (options.hint !== undefined) {
      this.hint = options.hint;
    }
    if (options.cleanupCause !== undefined) {
      this.cleanupCause = options.cleanupCause;
    }
  }
}

export interface ReportWriteHandle {
  writeFile(content: string, encoding: 'utf8'): Promise<void>;
  close(): Promise<void>;
}

/**
 * Narrowly scoped injectable filesystem adapter for explicit JSON report exports.
 */
export interface ReportOutputFsAdapter {
  readonly stat: (targetPath: string) => Promise<{ isDirectory(): boolean }>;
  readonly openExclusive: (
    targetPath: string,
    flags: number,
    mode: number,
  ) => Promise<ReportWriteHandle>;
  readonly unlink: (targetPath: string) => Promise<void>;
}

export const defaultReportOutputFs: ReportOutputFsAdapter = {
  stat: (targetPath) => stat(targetPath),
  openExclusive: async (targetPath, flags, mode) => {
    const handle = await open(targetPath, flags, mode);
    return {
      writeFile: (content, encoding) => handle.writeFile(content, encoding),
      close: () => handle.close(),
    };
  },
  unlink: (targetPath) => unlink(targetPath),
};

export interface WriteJsonReportOptions {
  readonly cwd?: string;
  readonly fs?: ReportOutputFsAdapter;
}

export interface WriteJsonReportResult {
  readonly outputPath: string;
}

export type WriteWithCleanupResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly writeError: unknown;
      readonly cleanupFailed: boolean;
      readonly cleanupError?: unknown;
    };

/**
 * Shared internal helper that writes UTF-8 content to an already-opened exclusive
 * handle, always attempts `close()`, and makes a best-effort `unlink()` on write
 * failure without masking the original write error.
 */
export async function writeHandleWithCleanup(
  handle: ReportWriteHandle,
  content: string,
  filePath: string,
  unlinkFn: (targetPath: string) => Promise<void>,
): Promise<WriteWithCleanupResult> {
  let writeFailed = false;
  let writeError: unknown;
  let cleanupFailed = false;
  let cleanupError: unknown;

  try {
    await handle.writeFile(content, 'utf8');
  } catch (error) {
    writeFailed = true;
    writeError = error;
  } finally {
    try {
      await handle.close();
    } catch {
      // Closing must not mask the original write error or success result.
    }
    if (writeFailed) {
      try {
        await unlinkFn(filePath);
      } catch (error) {
        cleanupFailed = true;
        cleanupError = error;
      }
    }
  }

  if (writeFailed) {
    return {
      ok: false,
      writeError,
      cleanupFailed,
      ...(cleanupFailed ? { cleanupError } : {}),
    };
  }

  return { ok: true };
}

/**
 * Writes a serialized canonical JSON report exclusively to an explicit user-supplied
 * path without overwriting existing files. Makes a best-effort attempt to remove a
 * partially written file on write failure without masking the original write error;
 * if cleanup fails, the thrown `ReportOutputError` reports `partialFileMayRemain: true`.
 */
export async function writeJsonReportFile(
  outputPath: string,
  serializedJson: string,
  options: WriteJsonReportOptions = {},
): Promise<WriteJsonReportResult> {
  if (outputPath.trim().length === 0 || outputPath.includes('\0')) {
    throw new ReportOutputError(
      'INVALID_OUTPUT_PATH',
      'Report output path cannot be empty or contain NUL characters.',
      {
        hint: 'Provide a valid file path with --output <path>.',
      },
    );
  }

  const cwd = options.cwd ?? process.cwd();
  const fsAdapter = options.fs ?? defaultReportOutputFs;
  const resolvedPath = path.resolve(cwd, outputPath);
  const parentDir = path.dirname(resolvedPath);

  let parentStats: { isDirectory(): boolean };
  try {
    parentStats = await fsAdapter.stat(parentDir);
  } catch (error) {
    const code = getNodeErrorCode(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      throw new ReportOutputError(
        'INVALID_OUTPUT_PATH',
        `Output parent directory does not exist: "${parentDir}".`,
        {
          hint: 'Create the parent directory first or choose an existing directory.',
          cause: error,
        },
      );
    }
    throw new ReportOutputError(
      'OUTPUT_WRITE_FAILED',
      `Output parent directory is not accessible: "${parentDir}".`,
      {
        hint: 'Check filesystem permissions for the output directory.',
        cause: error,
      },
    );
  }

  if (!parentStats.isDirectory()) {
    throw new ReportOutputError(
      'INVALID_OUTPUT_PATH',
      `Output parent path is not a directory: "${parentDir}".`,
      {
        hint: 'Provide a valid file path inside an existing directory.',
      },
    );
  }

  try {
    const existingStats = await fsAdapter.stat(resolvedPath);
    if (existingStats.isDirectory()) {
      throw new ReportOutputError(
        'INVALID_OUTPUT_PATH',
        `Output path points to a directory, not a file: "${resolvedPath}".`,
        {
          hint: 'Provide a file path such as report.json.',
        },
      );
    }
    throw new ReportOutputError(
      'OUTPUT_ALREADY_EXISTS',
      `Output file already exists: "${resolvedPath}".`,
      {
        hint: 'InitScope refuses to overwrite existing report files. Choose a different --output path.',
      },
    );
  } catch (error) {
    if (error instanceof ReportOutputError) {
      throw error;
    }
    const code = getNodeErrorCode(error);
    if (code !== 'ENOENT') {
      throw new ReportOutputError(
        'OUTPUT_WRITE_FAILED',
        `Unable to inspect output path: "${resolvedPath}".`,
        {
          hint: 'Check filesystem permissions for the output path.',
          cause: error,
        },
      );
    }
  }

  let handle: ReportWriteHandle;
  try {
    handle = await fsAdapter.openExclusive(
      resolvedPath,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
      0o600,
    );
  } catch (error) {
    const code = getNodeErrorCode(error);
    if (code === 'EEXIST') {
      throw new ReportOutputError(
        'OUTPUT_ALREADY_EXISTS',
        `Output file already exists: "${resolvedPath}".`,
        {
          hint: 'InitScope refuses to overwrite existing report files. Choose a different --output path.',
          cause: error,
        },
      );
    }
    if (code === 'EISDIR') {
      throw new ReportOutputError(
        'INVALID_OUTPUT_PATH',
        `Output path points to a directory, not a file: "${resolvedPath}".`,
        {
          hint: 'Provide a file path such as report.json.',
          cause: error,
        },
      );
    }
    throw new ReportOutputError(
      'OUTPUT_WRITE_FAILED',
      `Unable to create report output file: "${resolvedPath}".`,
      {
        hint: 'Check write permissions and available disk space for the output directory.',
        cause: error,
      },
    );
  }

  const writeResult = await writeHandleWithCleanup(
    handle,
    serializedJson,
    resolvedPath,
    fsAdapter.unlink,
  );
  if (!writeResult.ok) {
    if (writeResult.cleanupFailed) {
      throw new ReportOutputError(
        'OUTPUT_WRITE_FAILED',
        `Failed while writing report output file: "${resolvedPath}". Cleanup of the partial file also failed, so a partial output file may remain.`,
        {
          hint: 'Check available disk space and write permissions, and inspect or remove any partial output file manually.',
          cause: writeResult.writeError,
          cleanupCause: writeResult.cleanupError,
          partialFileMayRemain: true,
        },
      );
    }

    throw new ReportOutputError(
      'OUTPUT_WRITE_FAILED',
      `Failed while writing report output file: "${resolvedPath}".`,
      {
        hint: 'Check available disk space and write permissions.',
        cause: writeResult.writeError,
      },
    );
  }

  return {
    outputPath: resolvedPath,
  };
}
