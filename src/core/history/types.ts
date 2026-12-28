import { mkdir, open, unlink } from 'node:fs/promises';

import { defaultDiscoveryFs, type DiscoveryFsAdapter } from '../discovery/index.js';
import type { ScanReport } from '../domain/index.js';

export const HISTORY_STORAGE_VERSION = 'v1';
export const DEFAULT_HISTORY_LIMIT = 20;
export const MIN_HISTORY_LIMIT = 1;
export const MAX_HISTORY_LIMIT = 100;
export const DEFAULT_MAX_HISTORY_RECORD_BYTES = 5 * 1024 * 1024;
export const MAX_HISTORY_DIAGNOSTICS = 500;
export const MAX_HISTORY_ID_COLLISION_RETRIES = 3;

export type HistoryErrorCode = 'HISTORY_READ_FAILED' | 'HISTORY_WRITE_FAILED';

export interface HistoryErrorOptions {
  readonly hint?: string;
  readonly cause?: unknown;
  readonly cleanupCause?: unknown;
  readonly partialFileMayRemain?: boolean;
}

/**
 * Operational error raised by local scan history storage operations.
 * Error messages must never expose absolute local paths or raw stored JSON.
 */
export class HistoryError extends Error {
  public readonly code: HistoryErrorCode;
  public readonly hint?: string;
  public readonly cleanupCause?: unknown;
  public readonly partialFileMayRemain: boolean;

  constructor(code: HistoryErrorCode, message: string, options: HistoryErrorOptions = {}) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'HistoryError';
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

export interface HistoryEntry {
  readonly id: string;
  readonly report: ScanReport;
}

export type HistoryDiagnosticCode =
  | 'SYMLINK_SKIPPED'
  | 'RECORD_TOO_LARGE'
  | 'UNREADABLE_RECORD'
  | 'MALFORMED_JSON'
  | 'INVALID_REPORT_SCHEMA';

export interface HistoryDiagnostic {
  readonly code: HistoryDiagnosticCode;
  readonly id: string;
  readonly message: string;
}

export interface HistoryWriteHandle {
  writeFile(content: string, encoding: 'utf8'): Promise<void>;
  close(): Promise<void>;
}

/**
 * Narrowly scoped injectable filesystem adapter for local scan history storage.
 */
export interface HistoryFsAdapter extends DiscoveryFsAdapter {
  readonly mkdir: (
    targetPath: string,
    options: { readonly recursive: true; readonly mode: number },
  ) => Promise<void>;
  readonly openExclusive: (
    targetPath: string,
    flags: number,
    mode: number,
  ) => Promise<HistoryWriteHandle>;
  readonly unlink: (targetPath: string) => Promise<void>;
}

export const defaultHistoryFs: HistoryFsAdapter = {
  ...defaultDiscoveryFs,
  mkdir: async (targetPath, options) => {
    await mkdir(targetPath, options);
  },
  openExclusive: async (targetPath, flags, mode) => {
    const handle = await open(targetPath, flags, mode);
    return {
      writeFile: (content, encoding) => handle.writeFile(content, encoding),
      close: () => handle.close(),
    };
  },
  unlink: (targetPath) => unlink(targetPath),
};

export interface ResolveHistoryDirectoryOptions {
  readonly platform?: NodeJS.Platform;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly homeDir?: string;
}

export interface SaveHistoryOptions extends ResolveHistoryDirectoryOptions {
  readonly storageDir?: string;
  readonly targetRepositoryRoot?: string;
  readonly fs?: HistoryFsAdapter;
  readonly idFactory?: () => string;
}

export type SaveHistoryResult =
  | {
      readonly saved: true;
      readonly entry: HistoryEntry;
    }
  | {
      readonly saved: false;
      readonly reason: 'STORAGE_INSIDE_TARGET_REPO';
      readonly warning: string;
    };

export interface ListHistoryOptions extends ResolveHistoryDirectoryOptions {
  readonly storageDir?: string;
  readonly limit?: number;
  readonly maxRecordBytes?: number;
  readonly fs?: HistoryFsAdapter;
}

export interface ListHistoryResult {
  readonly entries: readonly HistoryEntry[];
  readonly totalValidCount: number;
  readonly skippedCount: number;
  readonly diagnostics: readonly HistoryDiagnostic[];
  readonly diagnosticsSuppressed: number;
}

export interface RenderHistoryListOptions {
  readonly color?: boolean;
  readonly width?: number;
}
