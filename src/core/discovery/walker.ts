import path from 'node:path';

import type { FileInventoryItem } from '../domain/index.js';
import {
  createGitignoreLayer,
  isDefaultExcludedDirectory,
  isIgnoredByGitignoreLayers,
  type GitignoreLayer,
} from './exclusions.js';
import {
  isPathWithinRoot,
  normalizeExtension,
  resolveRepositoryRoot,
  toRepositoryRelativePosixPath,
} from './root.js';
import { readBoundedUtf8File } from './safe-reader.js';
import {
  DEFAULT_DISCOVERY_LIMITS,
  defaultDiscoveryClock,
  defaultDiscoveryFs,
  type DiscoveryDiagnostic,
  type DiscoveryDirentLike,
  type DiscoveryFsAdapter,
  type DiscoveryLimits,
  type DiscoveryOptions,
  type DiscoveryResult,
  type DiscoveryTruncationReason,
} from './types.js';

function compareOrdinal(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
}

function validateLimits(overrides?: Partial<DiscoveryLimits>): DiscoveryLimits {
  const merged: DiscoveryLimits = {
    maxFiles: overrides?.maxFiles ?? DEFAULT_DISCOVERY_LIMITS.maxFiles,
    maxFileSizeBytes: overrides?.maxFileSizeBytes ?? DEFAULT_DISCOVERY_LIMITS.maxFileSizeBytes,
    maxDepth: overrides?.maxDepth ?? DEFAULT_DISCOVERY_LIMITS.maxDepth,
    maxDurationMs: overrides?.maxDurationMs ?? DEFAULT_DISCOVERY_LIMITS.maxDurationMs,
    maxDiagnostics: overrides?.maxDiagnostics ?? DEFAULT_DISCOVERY_LIMITS.maxDiagnostics,
    maxGitignoreSizeBytes:
      overrides?.maxGitignoreSizeBytes ?? DEFAULT_DISCOVERY_LIMITS.maxGitignoreSizeBytes,
  };

  for (const [key, value] of Object.entries(merged) as Array<[keyof DiscoveryLimits, number]>) {
    if (
      !Number.isInteger(value) ||
      value < 0 ||
      (key !== 'maxDepth' && key !== 'maxDiagnostics' && value === 0)
    ) {
      throw new RangeError(`Invalid discovery limit "${key}": ${value}.`);
    }
  }

  return merged;
}

async function readBoundedGitignore(
  fs: DiscoveryFsAdapter,
  gitignoreAbsPath: string,
  maxBytes: number,
  canonicalRootPath: string,
): Promise<
  { readonly ok: true; readonly content: string } | { readonly ok: false; readonly reason: string }
> {
  const result = await readBoundedUtf8File(fs, gitignoreAbsPath, maxBytes, {
    verifyWithinRoot: canonicalRootPath,
  });
  if (!result.ok) {
    return { ok: false, reason: result.message };
  }
  return { ok: true, content: result.content };
}

export async function discoverRepository(
  targetPath: string,
  options: DiscoveryOptions = {},
): Promise<DiscoveryResult> {
  const fs = options.fs ?? defaultDiscoveryFs;
  const clock = options.clock ?? defaultDiscoveryClock;
  const limits = validateLimits(options.limits);
  const caseInsensitive = options.caseInsensitive ?? process.platform === 'win32';

  const startTime = clock();
  const canonicalRootPath = await resolveRepositoryRoot(targetPath, {
    cwd: options.cwd,
    fs,
  });

  const files: FileInventoryItem[] = [];
  const diagnostics: DiscoveryDiagnostic[] = [];
  const truncatedReasonSet = new Set<DiscoveryTruncationReason>();
  const normalizeVisitedKey = (absPath: string): string =>
    caseInsensitive ? absPath.toLowerCase() : absPath;

  const visitedRealDirs = new Set<string>([normalizeVisitedKey(canonicalRootPath)]);

  let directoriesVisited = 0;
  let symlinksSkipped = 0;
  let excludedByDefaultCount = 0;
  let excludedByGitignoreCount = 0;
  let diagnosticsSuppressed = 0;
  let stopTraversal = false;

  const recordDiagnostic = (diagnostic: DiscoveryDiagnostic): void => {
    if (diagnostics.length >= limits.maxDiagnostics) {
      diagnosticsSuppressed += 1;
      return;
    }
    diagnostics.push(diagnostic);
  };

  const addTruncation = (
    reason: DiscoveryTruncationReason,
    message: string,
    relPath?: string,
  ): void => {
    if (!truncatedReasonSet.has(reason)) {
      truncatedReasonSet.add(reason);
      recordDiagnostic({
        code:
          reason === 'max_files'
            ? 'MAX_FILES_REACHED'
            : reason === 'max_depth'
              ? 'MAX_DEPTH_REACHED'
              : 'MAX_DURATION_REACHED',
        message,
        ...(relPath !== undefined ? { path: relPath } : {}),
      });
    }
  };

  const isDurationExceeded = (): boolean => {
    return clock() - startTime >= limits.maxDurationMs;
  };

  const handleSymlink = (entryRelPosix: string, message: string): boolean => {
    symlinksSkipped += 1;
    recordDiagnostic({
      code: 'SYMLINK_SKIPPED',
      message,
      path: entryRelPosix,
    });
    if (files.length < limits.maxFiles) {
      files.push({
        path: entryRelPosix,
        extension: normalizeExtension(entryRelPosix),
        sizeBytes: 0,
        isSymlink: true,
      });
      return true;
    }
    addTruncation(
      'max_files',
      `Maximum discovered file count (${limits.maxFiles}) reached.`,
      entryRelPosix,
    );
    stopTraversal = true;
    return false;
  };

  const walkDirectory = async (
    dirAbsPath: string,
    dirRelPosix: string,
    depth: number,
    parentLayers: readonly GitignoreLayer[],
  ): Promise<void> => {
    if (stopTraversal) {
      return;
    }

    if (isDurationExceeded()) {
      addTruncation(
        'max_duration',
        `Scan duration limit (${limits.maxDurationMs} ms) reached.`,
        dirRelPosix.length > 0 ? dirRelPosix : undefined,
      );
      stopTraversal = true;
      return;
    }

    directoriesVisited += 1;

    let rawEntries: readonly DiscoveryDirentLike[];
    try {
      rawEntries = await fs.readdir(dirAbsPath);
    } catch {
      recordDiagnostic({
        code: 'UNREADABLE_DIRECTORY',
        message: 'Directory could not be read.',
        ...(dirRelPosix.length > 0 ? { path: dirRelPosix } : {}),
      });
      return;
    }

    const entries = [...rawEntries].sort((a, b) => compareOrdinal(a.name, b.name));

    let activeLayers: readonly GitignoreLayer[] = parentLayers;
    const gitignoreEntry = entries.find((entry) =>
      caseInsensitive ? entry.name.toLowerCase() === '.gitignore' : entry.name === '.gitignore',
    );
    if (gitignoreEntry !== undefined) {
      const gitignoreAbsPath = path.join(dirAbsPath, gitignoreEntry.name);
      const gitignoreRelPosix = toRepositoryRelativePosixPath(canonicalRootPath, gitignoreAbsPath);
      const readResult = await readBoundedGitignore(
        fs,
        gitignoreAbsPath,
        limits.maxGitignoreSizeBytes,
        canonicalRootPath,
      );
      if (readResult.ok) {
        try {
          const layer = createGitignoreLayer(dirRelPosix, readResult.content, { caseInsensitive });
          activeLayers = [...parentLayers, layer];
        } catch {
          recordDiagnostic({
            code: 'GITIGNORE_LIMITATION',
            message: 'Unable to parse .gitignore patterns.',
            path: gitignoreRelPosix,
          });
        }
      } else {
        recordDiagnostic({
          code: 'GITIGNORE_LIMITATION',
          message: readResult.reason,
          path: gitignoreRelPosix,
        });
      }
    }

    for (const entry of entries) {
      if (stopTraversal) {
        return;
      }

      if (isDurationExceeded()) {
        addTruncation(
          'max_duration',
          `Scan duration limit (${limits.maxDurationMs} ms) reached.`,
          dirRelPosix.length > 0 ? dirRelPosix : undefined,
        );
        stopTraversal = true;
        return;
      }

      const entryAbsPath = path.join(dirAbsPath, entry.name);
      if (!isPathWithinRoot(canonicalRootPath, entryAbsPath)) {
        recordDiagnostic({
          code: 'PATH_OUTSIDE_ROOT',
          message: 'Skipped entry resolving outside the selected repository root.',
        });
        continue;
      }

      const entryRelPosix = toRepositoryRelativePosixPath(canonicalRootPath, entryAbsPath);

      if (entry.isSymbolicLink()) {
        if (
          !handleSymlink(
            entryRelPosix,
            'Symbolic link skipped without traversing or reading target.',
          )
        ) {
          return;
        }
        continue;
      }

      if (entry.isDirectory()) {
        if (isDefaultExcludedDirectory(entry.name)) {
          excludedByDefaultCount += 1;
          recordDiagnostic({
            code: 'EXCLUDED_BY_DEFAULT',
            message: `Directory "${entry.name}" excluded by built-in safety policy.`,
            path: entryRelPosix,
          });
          continue;
        }

        if (isIgnoredByGitignoreLayers(activeLayers, entryRelPosix, true)) {
          excludedByGitignoreCount += 1;
          recordDiagnostic({
            code: 'EXCLUDED_BY_GITIGNORE',
            message: 'Directory excluded by .gitignore rules.',
            path: entryRelPosix,
          });
          continue;
        }

        let dirLstat;
        try {
          dirLstat = await fs.lstat(entryAbsPath);
        } catch {
          recordDiagnostic({
            code: 'UNREADABLE_DIRECTORY',
            message: 'Directory metadata could not be read.',
            path: entryRelPosix,
          });
          continue;
        }

        if (dirLstat.isSymbolicLink()) {
          if (!handleSymlink(entryRelPosix, 'Symbolic link or reparse point directory skipped.')) {
            return;
          }
          continue;
        }

        let realDir;
        try {
          realDir = await fs.realpath(entryAbsPath);
        } catch {
          recordDiagnostic({
            code: 'UNREADABLE_DIRECTORY',
            message: 'Directory canonical path could not be resolved.',
            path: entryRelPosix,
          });
          continue;
        }

        if (!isPathWithinRoot(canonicalRootPath, realDir)) {
          recordDiagnostic({
            code: 'PATH_OUTSIDE_ROOT',
            message: 'Skipped directory whose canonical path escapes the repository root.',
            path: entryRelPosix,
          });
          continue;
        }

        const visitedKey = normalizeVisitedKey(realDir);
        if (visitedRealDirs.has(visitedKey)) {
          continue;
        }

        if (depth >= limits.maxDepth) {
          addTruncation(
            'max_depth',
            `Maximum recursion depth (${limits.maxDepth}) reached.`,
            entryRelPosix,
          );
          continue;
        }

        visitedRealDirs.add(visitedKey);
        await walkDirectory(entryAbsPath, entryRelPosix, depth + 1, activeLayers);
        continue;
      }

      if (entry.isFile()) {
        if (isIgnoredByGitignoreLayers(activeLayers, entryRelPosix, false)) {
          excludedByGitignoreCount += 1;
          recordDiagnostic({
            code: 'EXCLUDED_BY_GITIGNORE',
            message: 'File excluded by .gitignore rules.',
            path: entryRelPosix,
          });
          continue;
        }

        let fileLstat;
        try {
          fileLstat = await fs.lstat(entryAbsPath);
        } catch {
          recordDiagnostic({
            code: 'UNREADABLE_FILE',
            message: 'File metadata could not be read.',
            path: entryRelPosix,
          });
          continue;
        }

        if (fileLstat.isSymbolicLink()) {
          if (!handleSymlink(entryRelPosix, 'Symbolic link file skipped.')) {
            return;
          }
          continue;
        }

        if (files.length >= limits.maxFiles) {
          addTruncation(
            'max_files',
            `Maximum discovered file count (${limits.maxFiles}) reached.`,
            entryRelPosix,
          );
          stopTraversal = true;
          return;
        }

        files.push({
          path: entryRelPosix,
          extension: normalizeExtension(entryRelPosix),
          sizeBytes: fileLstat.size,
          isSymlink: false,
        });
      }
    }
  };

  await walkDirectory(canonicalRootPath, '', 0, []);

  files.sort((a, b) => compareOrdinal(a.path, b.path));
  const truncatedReasons = [...truncatedReasonSet].sort(compareOrdinal);
  const durationMs = Math.max(0, clock() - startTime);

  return {
    canonicalRootPath,
    files,
    complete: truncatedReasons.length === 0,
    truncatedReasons,
    limits,
    stats: {
      directoriesVisited,
      filesDiscovered: files.length,
      symlinksSkipped,
      excludedByDefaultCount,
      excludedByGitignoreCount,
      diagnosticsRecorded: diagnostics.length,
      diagnosticsSuppressed,
      durationMs,
    },
    diagnostics,
  };
}
