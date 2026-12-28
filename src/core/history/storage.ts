import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

import { compareOrdinal } from '../../parsers/helpers.js';
import { getNodeErrorCode, isPathWithinRoot, readBoundedUtf8File } from '../discovery/index.js';
import type { ScanReport } from '../domain/index.js';
import { writeHandleWithCleanup } from '../reports/file-writer.js';
import { serializeScanReport, validateScanReport } from '../reports/index.js';
import {
  DEFAULT_HISTORY_LIMIT,
  DEFAULT_MAX_HISTORY_RECORD_BYTES,
  HISTORY_STORAGE_VERSION,
  HistoryError,
  MAX_HISTORY_DIAGNOSTICS,
  MAX_HISTORY_ID_COLLISION_RETRIES,
  MAX_HISTORY_LIMIT,
  MIN_HISTORY_LIMIT,
  defaultHistoryFs,
  type HistoryDiagnostic,
  type HistoryDiagnosticCode,
  type HistoryEntry,
  type HistoryFsAdapter,
  type HistoryWriteHandle,
  type ListHistoryOptions,
  type ListHistoryResult,
  type ResolveHistoryDirectoryOptions,
  type SaveHistoryOptions,
  type SaveHistoryResult,
} from './types.js';

const ID_TOKEN_SOURCE = '[A-Za-z0-9][A-Za-z0-9-]{0,63}';
const HISTORY_FILENAME_PATTERN = new RegExp(`^\\d{8}T\\d{9}Z_${ID_TOKEN_SOURCE}\\.json$`);
const SAFE_ID_TOKEN_PATTERN = new RegExp(`^${ID_TOKEN_SOURCE}$`);
const STORAGE_DIR_MODE = 0o700;
const RECORD_FILE_MODE = 0o600;

function getValidAbsoluteEnvPath(
  value: string | undefined,
  isAbsolute: (candidate: string) => boolean,
): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.includes('\0') || !isAbsolute(trimmed)) {
    return undefined;
  }
  return trimmed;
}

/**
 * Resolves InitScope's application-owned local scan history directory.
 *
 * - Windows: `%LOCALAPPDATA%\InitScope\history\v1`, falling back to
 *   `%APPDATA%\InitScope\history\v1`, then `<homeDir>\AppData\Local\InitScope\history\v1`.
 * - Non-Windows: absolute `$XDG_STATE_HOME/initscope/history/v1`, falling back to
 *   `<homeDir>/.local/state/initscope/history/v1`.
 */
export function resolveHistoryDirectory(options: ResolveHistoryDirectoryOptions = {}): string {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? homedir();

  if (platform === 'win32') {
    const localAppData = getValidAbsoluteEnvPath(env['LOCALAPPDATA'], path.win32.isAbsolute);
    if (localAppData !== undefined) {
      return path.win32.join(localAppData, 'InitScope', 'history', HISTORY_STORAGE_VERSION);
    }

    const appData = getValidAbsoluteEnvPath(env['APPDATA'], path.win32.isAbsolute);
    if (appData !== undefined) {
      return path.win32.join(appData, 'InitScope', 'history', HISTORY_STORAGE_VERSION);
    }

    const validHome = getValidAbsoluteEnvPath(homeDir, path.win32.isAbsolute);
    if (validHome !== undefined) {
      return path.win32.join(
        validHome,
        'AppData',
        'Local',
        'InitScope',
        'history',
        HISTORY_STORAGE_VERSION,
      );
    }
  } else {
    const xdgStateHome = getValidAbsoluteEnvPath(env['XDG_STATE_HOME'], path.posix.isAbsolute);
    if (xdgStateHome !== undefined) {
      return path.posix.join(xdgStateHome, 'initscope', 'history', HISTORY_STORAGE_VERSION);
    }

    const validHome = getValidAbsoluteEnvPath(homeDir, path.posix.isAbsolute);
    if (validHome !== undefined) {
      return path.posix.join(
        validHome,
        '.local',
        'state',
        'initscope',
        'history',
        HISTORY_STORAGE_VERSION,
      );
    }
  }

  throw new HistoryError(
    'HISTORY_WRITE_FAILED',
    'Unable to determine a valid local scan history directory.',
    {
      hint: 'Ensure your OS user-data environment variables or home directory are configured.',
    },
  );
}

/**
 * Formats an ISO 8601 report timestamp into a compact, filesystem-safe UTC string
 * (`YYYYMMDDTHHMMSSmmmZ`).
 */
export function formatUtcTimestampForFilename(isoTimestamp: string): string {
  const parsed = new Date(isoTimestamp);
  if (Number.isNaN(parsed.getTime())) {
    throw new HistoryError('HISTORY_WRITE_FAILED', 'Report timestamp is not a valid ISO date.');
  }
  return parsed.toISOString().replace(/[-:.]/g, '');
}

/**
 * Returns a compact display identifier derived from a history record ID.
 */
export function formatShortHistoryId(id: string): string {
  const underscoreIndex = id.indexOf('_');
  if (underscoreIndex !== -1 && underscoreIndex + 1 < id.length) {
    return id.slice(underscoreIndex + 1, underscoreIndex + 9);
  }
  return id.slice(0, 12);
}

function isMissingPathError(error: unknown): boolean {
  const code = getNodeErrorCode(error);
  return code === 'ENOENT' || code === 'ENOTDIR';
}

function skippedInsideTargetRepoResult(): SaveHistoryResult {
  return {
    saved: false,
    reason: 'STORAGE_INSIDE_TARGET_REPO',
    warning:
      'Skipped saving local scan history because the resolved history directory is inside the scanned repository.',
  };
}

async function resolveCanonicalTargetRoot(
  targetRepositoryRoot: string,
  fs: HistoryFsAdapter,
): Promise<string> {
  try {
    return await fs.realpath(targetRepositoryRoot);
  } catch (error) {
    throw new HistoryError(
      'HISTORY_WRITE_FAILED',
      'Unable to verify the canonical target repository path for local scan history.',
      {
        hint: 'Check filesystem permissions for the target repository directory.',
        cause: error,
      },
    );
  }
}

async function resolveCanonicalAncestorPath(
  targetPath: string,
  fs: HistoryFsAdapter,
): Promise<string> {
  const resolved = path.resolve(targetPath);
  let current = resolved;

  while (true) {
    try {
      const realCurrent = await fs.realpath(current);
      const relative = path.relative(current, resolved);
      return relative.length === 0 ? realCurrent : path.join(realCurrent, relative);
    } catch (error) {
      if (!isMissingPathError(error)) {
        throw new HistoryError(
          'HISTORY_WRITE_FAILED',
          'Unable to verify the canonical local scan history directory path.',
          {
            hint: 'Check filesystem permissions for the local InitScope history directory.',
            cause: error,
          },
        );
      }

      const parent = path.dirname(current);
      if (parent === current) {
        throw new HistoryError(
          'HISTORY_WRITE_FAILED',
          'Unable to verify the canonical local scan history directory path.',
          {
            hint: 'Ensure the local InitScope history directory resides on an accessible filesystem root.',
            cause: error,
          },
        );
      }
      current = parent;
    }
  }
}

async function isStorageInsideTargetRepository(
  storageDir: string,
  targetRepositoryRoot: string,
  fs: HistoryFsAdapter,
): Promise<boolean> {
  const canonicalRepoRoot = await resolveCanonicalTargetRoot(targetRepositoryRoot, fs);
  const resolvedStorageDir = path.resolve(storageDir);
  if (isPathWithinRoot(canonicalRepoRoot, resolvedStorageDir)) {
    return true;
  }

  const canonicalCandidate = await resolveCanonicalAncestorPath(resolvedStorageDir, fs);
  return isPathWithinRoot(canonicalRepoRoot, canonicalCandidate);
}

function emptyHistoryResult(): ListHistoryResult {
  return {
    entries: [],
    totalValidCount: 0,
    skippedCount: 0,
    diagnostics: [],
    diagnosticsSuppressed: 0,
  };
}

function resolveOptionStorageDir(
  options: ResolveHistoryDirectoryOptions & { readonly storageDir?: string },
  errorCode: 'HISTORY_READ_FAILED' | 'HISTORY_WRITE_FAILED',
): string {
  if (options.storageDir !== undefined) {
    const trimmed = options.storageDir.trim();
    if (trimmed.length === 0 || trimmed.includes('\0')) {
      throw new HistoryError(errorCode, 'Local scan history directory path is invalid.');
    }
    return path.resolve(trimmed);
  }

  try {
    return resolveHistoryDirectory(options);
  } catch (error) {
    if (error instanceof HistoryError && error.code === errorCode) {
      throw error;
    }
    throw new HistoryError(errorCode, 'Unable to determine a valid local scan history directory.', {
      hint: 'Ensure your OS user-data environment variables or home directory are configured.',
      cause: error,
    });
  }
}

/**
 * Persists a validated canonical `ScanReport` as an immutable, exclusively created
 * plaintext JSON file in InitScope's local history directory (`0o700` dir, `0o600` file
 * where supported). Never writes inside the scanned repository.
 *
 * Throws `ReportValidationError` when `report` fails canonical schema validation,
 * and `HistoryError('HISTORY_WRITE_FAILED')` on storage write failures.
 */
export async function saveHistoryRecord(
  report: ScanReport,
  options: SaveHistoryOptions = {},
): Promise<SaveHistoryResult> {
  // `serializeScanReport` validates with Ajv, normalizes ordering, and derives summary.
  const serialized = serializeScanReport(report);
  const canonicalReport = JSON.parse(serialized) as ScanReport;

  const fs = options.fs ?? defaultHistoryFs;
  const storageDir = resolveOptionStorageDir(options, 'HISTORY_WRITE_FAILED');

  if (
    options.targetRepositoryRoot !== undefined &&
    (await isStorageInsideTargetRepository(storageDir, options.targetRepositoryRoot, fs))
  ) {
    return skippedInsideTargetRepoResult();
  }

  try {
    await fs.mkdir(storageDir, { recursive: true, mode: STORAGE_DIR_MODE });
  } catch (error) {
    throw new HistoryError(
      'HISTORY_WRITE_FAILED',
      'Unable to prepare the local scan history directory.',
      {
        hint: 'Check filesystem permissions for the local InitScope history directory.',
        cause: error,
      },
    );
  }

  let dirStats;
  try {
    dirStats = await fs.lstat(storageDir);
  } catch (error) {
    throw new HistoryError(
      'HISTORY_WRITE_FAILED',
      'Unable to inspect the local scan history directory.',
      { cause: error },
    );
  }

  if (dirStats.isSymbolicLink() || !dirStats.isDirectory()) {
    throw new HistoryError(
      'HISTORY_WRITE_FAILED',
      'Local scan history storage path is not a valid directory.',
    );
  }

  let canonicalStorageDir: string;
  try {
    canonicalStorageDir = await fs.realpath(storageDir);
  } catch (error) {
    throw new HistoryError(
      'HISTORY_WRITE_FAILED',
      'Unable to resolve the local scan history directory.',
      { cause: error },
    );
  }

  if (
    options.targetRepositoryRoot !== undefined &&
    (await isStorageInsideTargetRepository(canonicalStorageDir, options.targetRepositoryRoot, fs))
  ) {
    return skippedInsideTargetRepoResult();
  }

  const utcStamp = formatUtcTimestampForFilename(canonicalReport.timestamp);
  const idFactory = options.idFactory ?? randomUUID;
  const exclusiveFlags = constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY;

  let handle: HistoryWriteHandle | undefined;
  let entryId = '';
  let filePath = '';
  let lastCollisionError: unknown;

  for (let attempt = 0; attempt < MAX_HISTORY_ID_COLLISION_RETRIES; attempt += 1) {
    const rawId = idFactory();
    if (!SAFE_ID_TOKEN_PATTERN.test(rawId)) {
      throw new HistoryError(
        'HISTORY_WRITE_FAILED',
        'Generated history record identifier is invalid.',
      );
    }

    const candidateId = `${utcStamp}_${rawId}`;
    const candidatePath = path.join(canonicalStorageDir, `${candidateId}.json`);
    if (!isPathWithinRoot(canonicalStorageDir, candidatePath)) {
      throw new HistoryError(
        'HISTORY_WRITE_FAILED',
        'Resolved history record path escapes the storage directory.',
      );
    }

    try {
      handle = await fs.openExclusive(candidatePath, exclusiveFlags, RECORD_FILE_MODE);
      entryId = candidateId;
      filePath = candidatePath;
      break;
    } catch (error) {
      if (getNodeErrorCode(error) === 'EEXIST') {
        lastCollisionError = error;
        continue;
      }
      throw new HistoryError(
        'HISTORY_WRITE_FAILED',
        'Unable to create a local scan history record.',
        {
          hint: 'Check write permissions and available disk space for the local InitScope history directory.',
          cause: error,
        },
      );
    }
  }

  if (handle === undefined) {
    throw new HistoryError(
      'HISTORY_WRITE_FAILED',
      'Unable to save local scan history because a unique record filename could not be allocated.',
      { cause: lastCollisionError },
    );
  }

  const writeResult = await writeHandleWithCleanup(handle, serialized, filePath, fs.unlink);
  if (!writeResult.ok) {
    throw new HistoryError(
      'HISTORY_WRITE_FAILED',
      writeResult.cleanupFailed
        ? 'Failed while writing local scan history. Cleanup of the partial record also failed, so a partial file may remain.'
        : 'Failed while writing local scan history.',
      {
        hint: writeResult.cleanupFailed
          ? 'Check available disk space and write permissions, and inspect the local history directory for partial files.'
          : 'Check available disk space and write permissions for the local InitScope history directory.',
        cause: writeResult.writeError,
        ...(writeResult.cleanupFailed
          ? { cleanupCause: writeResult.cleanupError, partialFileMayRemain: true }
          : {}),
      },
    );
  }

  return {
    saved: true,
    entry: {
      id: entryId,
      report: canonicalReport,
    },
  };
}

/**
 * Lists recent valid scan reports stored in InitScope's local history directory,
 * ordered newest-first by report timestamp with ordinal ID tie-breaking.
 *
 * A missing history directory is treated as empty; unreadable directories raise
 * `HistoryError('HISTORY_READ_FAILED')`; individual corrupted, symlinked, or
 * oversized records are skipped safely with bounded, path-free diagnostics.
 */
export async function listHistoryEntries(
  options: ListHistoryOptions = {},
): Promise<ListHistoryResult> {
  const limit = options.limit ?? DEFAULT_HISTORY_LIMIT;
  if (!Number.isInteger(limit) || limit < MIN_HISTORY_LIMIT || limit > MAX_HISTORY_LIMIT) {
    throw new HistoryError(
      'HISTORY_READ_FAILED',
      `History limit must be an integer between ${MIN_HISTORY_LIMIT} and ${MAX_HISTORY_LIMIT}.`,
    );
  }

  const maxRecordBytes = options.maxRecordBytes ?? DEFAULT_MAX_HISTORY_RECORD_BYTES;
  if (!Number.isInteger(maxRecordBytes) || maxRecordBytes < 1) {
    throw new HistoryError(
      'HISTORY_READ_FAILED',
      'History record size limit must be a positive integer.',
    );
  }

  const fs = options.fs ?? defaultHistoryFs;
  const storageDir = resolveOptionStorageDir(options, 'HISTORY_READ_FAILED');

  let dirStats;
  try {
    dirStats = await fs.lstat(storageDir);
  } catch (error) {
    if (getNodeErrorCode(error) === 'ENOENT') {
      return emptyHistoryResult();
    }
    throw new HistoryError(
      'HISTORY_READ_FAILED',
      'Local scan history directory is not accessible.',
      {
        hint: 'Check filesystem permissions for the local InitScope history directory.',
        cause: error,
      },
    );
  }

  if (dirStats.isSymbolicLink() || !dirStats.isDirectory()) {
    throw new HistoryError(
      'HISTORY_READ_FAILED',
      'Local scan history storage path is not a valid directory.',
    );
  }

  let canonicalStorageDir: string;
  try {
    canonicalStorageDir = await fs.realpath(storageDir);
  } catch (error) {
    throw new HistoryError(
      'HISTORY_READ_FAILED',
      'Unable to resolve the local scan history directory.',
      {
        hint: 'Check filesystem permissions for the local InitScope history directory.',
        cause: error,
      },
    );
  }

  let dirents;
  try {
    dirents = await fs.readdir(canonicalStorageDir);
  } catch (error) {
    if (getNodeErrorCode(error) === 'ENOENT') {
      return emptyHistoryResult();
    }
    throw new HistoryError('HISTORY_READ_FAILED', 'Unable to read local scan history directory.', {
      hint: 'Check filesystem permissions for the local InitScope history directory.',
      cause: error,
    });
  }

  const sortedDirents = [...dirents].sort((a, b) => compareOrdinal(a.name, b.name));
  const validEntries: HistoryEntry[] = [];
  const diagnostics: HistoryDiagnostic[] = [];
  let skippedCount = 0;
  let diagnosticsSuppressed = 0;

  const recordSkip = (code: HistoryDiagnosticCode, id: string, message: string): void => {
    skippedCount += 1;
    if (diagnostics.length < MAX_HISTORY_DIAGNOSTICS) {
      diagnostics.push({ code, id, message });
    } else {
      diagnosticsSuppressed += 1;
    }
  };

  for (const dirent of sortedDirents) {
    if (!HISTORY_FILENAME_PATTERN.test(dirent.name) || dirent.isDirectory()) {
      continue;
    }

    const id = dirent.name.slice(0, -'.json'.length);
    if (dirent.isSymbolicLink()) {
      recordSkip('SYMLINK_SKIPPED', id, 'Skipped symlinked history record.');
      continue;
    }

    const candidatePath = path.join(canonicalStorageDir, dirent.name);
    if (!isPathWithinRoot(canonicalStorageDir, candidatePath)) {
      recordSkip('UNREADABLE_RECORD', id, 'Skipped history record outside storage directory.');
      continue;
    }

    const readResult = await readBoundedUtf8File(fs, candidatePath, maxRecordBytes, {
      verifyWithinRoot: canonicalStorageDir,
    });
    if (!readResult.ok) {
      if (readResult.reason === 'SYMLINK_SKIPPED') {
        recordSkip('SYMLINK_SKIPPED', id, 'Skipped symlinked history record.');
      } else if (readResult.reason === 'FILE_TOO_LARGE') {
        recordSkip('RECORD_TOO_LARGE', id, 'Skipped history record exceeding size limit.');
      } else {
        recordSkip('UNREADABLE_RECORD', id, 'Skipped unreadable history record.');
      }
      continue;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(readResult.content) as unknown;
    } catch {
      recordSkip('MALFORMED_JSON', id, 'Skipped history record containing malformed JSON.');
      continue;
    }

    const validation = validateScanReport(parsed);
    if (!validation.valid) {
      recordSkip(
        'INVALID_REPORT_SCHEMA',
        id,
        'Skipped history record that does not match the canonical report schema.',
      );
      continue;
    }

    validEntries.push({ id, report: validation.report });
  }

  validEntries.sort((a, b) => {
    const timeDiff = Date.parse(b.report.timestamp) - Date.parse(a.report.timestamp);
    if (Number.isFinite(timeDiff) && timeDiff !== 0) {
      return timeDiff;
    }
    if (!Number.isFinite(timeDiff)) {
      const isoDiff = compareOrdinal(b.report.timestamp, a.report.timestamp);
      if (isoDiff !== 0) {
        return isoDiff;
      }
    }
    return compareOrdinal(a.id, b.id);
  });

  return {
    entries: validEntries.slice(0, limit),
    totalValidCount: validEntries.length,
    skippedCount,
    diagnostics,
    diagnosticsSuppressed,
  };
}
