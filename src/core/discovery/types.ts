import { access, lstat, open, readdir, realpath, stat } from 'node:fs/promises';
import type { FileInventoryItem } from '../domain/index.js';

export interface DiscoveryLimits {
  readonly maxFiles: number;
  readonly maxFileSizeBytes: number;
  readonly maxDepth: number;
  /** Cooperative traversal budget in milliseconds (does not preempt in-flight OS syscalls). */
  readonly maxDurationMs: number;
  readonly maxDiagnostics: number;
  readonly maxGitignoreSizeBytes: number;
}

/**
 * Conservative default limits suitable for local Windows repository inspection.
 */
export const DEFAULT_DISCOVERY_LIMITS: DiscoveryLimits = {
  maxFiles: 10_000,
  maxFileSizeBytes: 1_048_576,
  maxDepth: 25,
  maxDurationMs: 30_000,
  maxDiagnostics: 500,
  maxGitignoreSizeBytes: 262_144,
};

export type DiscoveryDiagnosticCode =
  | 'SYMLINK_SKIPPED'
  | 'FILE_TOO_LARGE'
  | 'BINARY_FILE'
  | 'UNREADABLE_FILE'
  | 'UNREADABLE_DIRECTORY'
  | 'SENSITIVE_FILE_BLOCKED'
  | 'EXCLUDED_BY_DEFAULT'
  | 'EXCLUDED_BY_CONFIG'
  | 'EXCLUDED_BY_GITIGNORE'
  | 'MAX_FILES_REACHED'
  | 'MAX_DEPTH_REACHED'
  | 'MAX_DURATION_REACHED'
  | 'GITIGNORE_LIMITATION'
  | 'PATH_OUTSIDE_ROOT'
  | 'NOT_IN_INVENTORY'
  | 'FILE_CHANGED'
  | 'UNSUPPORTED_FILE_TYPE';

export interface DiscoveryDiagnostic {
  readonly code: DiscoveryDiagnosticCode;
  readonly message: string;
  readonly path?: string;
}

export type DiscoveryTruncationReason = 'max_files' | 'max_depth' | 'max_duration';

export interface DiscoveryStats {
  readonly directoriesVisited: number;
  readonly filesDiscovered: number;
  readonly symlinksSkipped: number;
  readonly unsupportedEntriesSkipped: number;
  readonly excludedByDefaultCount: number;
  readonly excludedByConfigCount?: number;
  readonly excludedByGitignoreCount: number;
  readonly diagnosticsRecorded: number;
  readonly diagnosticsSuppressed: number;
  readonly durationMs: number;
}

/** Internal-only file identity snapshot captured during inventory traversal. */
export interface DiscoveryFileSnapshot {
  readonly sizeBytes: number;
  readonly dev?: number;
  readonly ino?: number;
  readonly mtimeMs?: number;
}

export interface DiscoveryResult {
  /** Internal-only canonical absolute path. Never expose in serialized ScanReport output. */
  readonly canonicalRootPath: string;
  readonly files: readonly FileInventoryItem[];
  /** Internal-only snapshot map keyed by POSIX repo-relative path for stale/replacement checks. */
  readonly fileSnapshots?: Readonly<Record<string, DiscoveryFileSnapshot>>;
  /**
   * True when traversal finished without hitting a truncation limit (`truncatedReasons.length === 0`).
   * Skipped symlinks, exclusions, and unsupported special entries are recorded in `stats` and `diagnostics`
   * without marking discovery truncated.
   */
  readonly complete: boolean;
  readonly truncatedReasons: readonly DiscoveryTruncationReason[];
  readonly limits: DiscoveryLimits;
  readonly stats: DiscoveryStats;
  readonly diagnostics: readonly DiscoveryDiagnostic[];
}

export type SafeReadFailureReason =
  | 'NOT_IN_INVENTORY'
  | 'PATH_OUTSIDE_ROOT'
  | 'SENSITIVE_FILE_BLOCKED'
  | 'SYMLINK_SKIPPED'
  | 'FILE_TOO_LARGE'
  | 'BINARY_FILE'
  | 'UNREADABLE_FILE'
  | 'FILE_CHANGED';

export type SafeReadResult =
  | {
      readonly ok: true;
      readonly path: string;
      readonly content: string;
      readonly sizeBytes: number;
    }
  | {
      readonly ok: false;
      readonly path: string;
      readonly reason: SafeReadFailureReason;
      readonly diagnostic: DiscoveryDiagnostic;
    };

export interface DiscoveryStatLike {
  isDirectory(): boolean;
  isFile(): boolean;
  readonly size: number;
  readonly dev?: number;
  readonly ino?: number;
  readonly mtimeMs?: number;
}

export interface DiscoveryLstatLike extends DiscoveryStatLike {
  isSymbolicLink(): boolean;
}

export interface DiscoveryDirentLike {
  readonly name: string;
  isDirectory(): boolean;
  isFile(): boolean;
  isSymbolicLink(): boolean;
  isBlockDevice?: () => boolean;
  isCharacterDevice?: () => boolean;
  isFIFO?: () => boolean;
  isSocket?: () => boolean;
}

export interface DiscoveryFileHandle {
  read(
    buffer: Uint8Array,
    offset: number,
    length: number,
    position: number | null,
  ): Promise<{ readonly bytesRead: number }>;
  stat?: () => Promise<DiscoveryStatLike>;
  close(): Promise<void>;
}

export interface DiscoveryFsAdapter {
  readonly stat: (targetPath: string) => Promise<DiscoveryStatLike>;
  readonly lstat: (targetPath: string) => Promise<DiscoveryLstatLike>;
  readonly realpath: (targetPath: string) => Promise<string>;
  readonly access: (targetPath: string, mode: number) => Promise<void>;
  readonly readdir: (targetPath: string) => Promise<readonly DiscoveryDirentLike[]>;
  readonly open: (targetPath: string, flags: string | number) => Promise<DiscoveryFileHandle>;
}

export type DiscoveryClock = () => number;

export interface DiscoveryOptions {
  readonly cwd?: string;
  readonly limits?: Partial<DiscoveryLimits>;
  readonly excludePatterns?: readonly string[];
  readonly fs?: DiscoveryFsAdapter;
  readonly clock?: DiscoveryClock;
  readonly caseInsensitive?: boolean;
  /** Optional cancellation signal checked cooperatively during traversal. */
  readonly signal?: AbortSignal;
}

export interface SafeReadOptions {
  readonly maxFileSizeBytes?: number;
  readonly fs?: DiscoveryFsAdapter;
}

export const defaultDiscoveryFs: DiscoveryFsAdapter = {
  stat: (targetPath) => stat(targetPath),
  lstat: (targetPath) => lstat(targetPath),
  realpath: (targetPath) => realpath(targetPath),
  access: (targetPath, mode) => access(targetPath, mode),
  readdir: (targetPath) => readdir(targetPath, { withFileTypes: true }),
  open: (targetPath, flags) => open(targetPath, flags),
};

export const defaultDiscoveryClock: DiscoveryClock = () => Date.now();
