import { randomUUID } from 'node:crypto';
import { lstat, mkdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isPathWithinRoot } from '../../core/discovery/index.js';
import { resolveHistoryDirectory } from '../../core/history/index.js';
import { resolveRuntimeInstallRoots } from '../../runtime/assets.js';
import { SourceAcquisitionError } from '../errors.js';
import type { WorkspaceCleanupResult } from '../types.js';

export interface TemporaryWorkspace {
  readonly workspaceDir: string;
  readonly archivePath: string;
  readonly extractRootDir: string;
  readonly cleanup: () => Promise<WorkspaceCleanupResult>;
}

export interface CreateTemporaryWorkspaceOptions {
  readonly tempBaseDir?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly historyDir?: string;
  readonly excludeRoots?: readonly string[];
}

const PACKAGE_INSTALL_ROOT =
  typeof import.meta.url === 'string' && import.meta.url.startsWith('file:')
    ? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
    : path.resolve(path.dirname(process.execPath));

async function resolveCanonicalIfExists(targetPath: string): Promise<string> {
  const resolved = path.resolve(targetPath);
  let current = resolved;
  while (true) {
    try {
      const realCurrent = await realpath(current);
      const relative = path.relative(current, resolved);
      return relative.length === 0 ? realCurrent : path.join(realCurrent, relative);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) {
        return resolved;
      }
      current = parent;
    }
  }
}

function resolveForbiddenRoots(options: CreateTemporaryWorkspaceOptions): string[] {
  const roots: string[] = resolveRuntimeInstallRoots(PACKAGE_INSTALL_ROOT);

  if (options.historyDir !== undefined && options.historyDir.trim().length > 0) {
    roots.push(path.resolve(options.historyDir));
  } else {
    try {
      roots.push(resolveHistoryDirectory({ env: options.env }));
    } catch {
      // Ignore missing user-data env vars when determining history dir boundary.
    }
  }

  if (options.excludeRoots !== undefined) {
    for (const root of options.excludeRoots) {
      if (root.trim().length > 0) {
        roots.push(path.resolve(root));
      }
    }
  }

  return roots;
}

/**
 * Creates a fresh, isolated temporary workspace for a single public GitHub
 * repository acquisition. Refuses base directories overlapping the persistent
 * history directory, InitScope installation directory, or caller-excluded roots.
 *
 * Cleanup is idempotent and never exposes absolute temporary paths in warnings.
 */
export async function createTemporaryWorkspace(
  options: CreateTemporaryWorkspaceOptions = {},
): Promise<TemporaryWorkspace> {
  const rawBase = options.tempBaseDir ?? tmpdir();
  if (rawBase.trim().length === 0 || rawBase.includes('\0')) {
    throw new SourceAcquisitionError(
      'WORKSPACE_ERROR',
      'Unable to determine a valid temporary workspace base directory.',
    );
  }

  const resolvedBase = path.resolve(rawBase);
  const lexicalBase = await resolveCanonicalIfExists(resolvedBase);
  const forbiddenRoots = resolveForbiddenRoots(options);
  for (const forbidden of forbiddenRoots) {
    const canonicalForbidden = await resolveCanonicalIfExists(forbidden);
    if (isPathWithinRoot(canonicalForbidden, lexicalBase)) {
      throw new SourceAcquisitionError(
        'WORKSPACE_ERROR',
        'Temporary workspace location must be outside the history directory, installation directory, and target repositories.',
      );
    }
  }

  let canonicalBase: string;
  try {
    await mkdir(resolvedBase, { recursive: true, mode: 0o700 });
    const baseStats = await lstat(resolvedBase);
    if (baseStats.isSymbolicLink() || !baseStats.isDirectory()) {
      throw new SourceAcquisitionError(
        'WORKSPACE_ERROR',
        'Temporary workspace base path is not a valid directory.',
      );
    }
    canonicalBase = await realpath(resolvedBase);
  } catch (error) {
    if (error instanceof SourceAcquisitionError) {
      throw error;
    }
    throw new SourceAcquisitionError(
      'WORKSPACE_ERROR',
      'Unable to prepare temporary workspace base directory.',
      { cause: error },
    );
  }

  const candidateDir = path.join(canonicalBase, `initscope-gh-${randomUUID()}`);
  for (const forbidden of forbiddenRoots) {
    const canonicalForbidden = await resolveCanonicalIfExists(forbidden);
    if (
      isPathWithinRoot(canonicalForbidden, candidateDir) ||
      isPathWithinRoot(candidateDir, canonicalForbidden)
    ) {
      throw new SourceAcquisitionError(
        'WORKSPACE_ERROR',
        'Temporary workspace location must be outside the history directory, installation directory, and target repositories.',
      );
    }
  }

  let canonicalWorkspaceDir: string;
  try {
    await mkdir(candidateDir, { recursive: false, mode: 0o700 });
    canonicalWorkspaceDir = await realpath(candidateDir);
  } catch (error) {
    throw new SourceAcquisitionError(
      'WORKSPACE_ERROR',
      'Unable to create an isolated temporary workspace.',
      { cause: error },
    );
  }
  const archivePath = path.join(canonicalWorkspaceDir, 'archive.tar.gz');
  const extractRootDir = path.join(canonicalWorkspaceDir, 'repo');

  let cleaned = false;
  let cleanupPromise: Promise<WorkspaceCleanupResult> | undefined;

  const cleanup = async (): Promise<WorkspaceCleanupResult> => {
    if (cleaned) {
      return { cleaned: true };
    }
    if (cleanupPromise !== undefined) {
      return cleanupPromise;
    }
    cleanupPromise = (async (): Promise<WorkspaceCleanupResult> => {
      try {
        await rm(canonicalWorkspaceDir, {
          recursive: true,
          force: true,
          maxRetries: 3,
          retryDelay: 100,
        });
        cleaned = true;
        return { cleaned: true };
      } catch (error) {
        return {
          cleaned: false,
          warning:
            'Unable to remove temporary GitHub workspace completely. Some temporary files may remain in your OS temp directory.',
          cause: error,
        };
      } finally {
        cleanupPromise = undefined;
      }
    })();
    return cleanupPromise;
  };

  return {
    workspaceDir: canonicalWorkspaceDir,
    archivePath,
    extractRootDir,
    cleanup,
  };
}
