import { constants } from 'node:fs';
import path from 'node:path';

import { defaultDiscoveryFs, type DiscoveryFsAdapter } from './types.js';

export type DiscoveryErrorCode = 'INVALID_ROOT' | 'INACCESSIBLE_ROOT' | 'PATH_ESCAPE';

export class DiscoveryError extends Error {
  public readonly code: DiscoveryErrorCode;

  constructor(code: DiscoveryErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'DiscoveryError';
    this.code = code;
  }
}

export interface ResolveRepositoryRootOptions {
  readonly cwd?: string;
  readonly fs?: DiscoveryFsAdapter;
}

export function getNodeErrorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }

  return undefined;
}

export async function resolveRepositoryRoot(
  inputPath: string,
  options: ResolveRepositoryRootOptions = {},
): Promise<string> {
  if (inputPath.trim().length === 0 || inputPath.includes('\0')) {
    throw new DiscoveryError(
      'INVALID_ROOT',
      `Invalid repository root path: ${JSON.stringify(inputPath)}.`,
    );
  }

  const cwd = options.cwd ?? process.cwd();
  const fs = options.fs ?? defaultDiscoveryFs;
  const resolved = path.resolve(cwd, inputPath);

  let stats;
  try {
    stats = await fs.stat(resolved);
  } catch (error) {
    const code = getNodeErrorCode(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      throw new DiscoveryError('INVALID_ROOT', `Repository root does not exist: "${resolved}".`, {
        cause: error,
      });
    }
    if (code === 'EACCES' || code === 'EPERM') {
      throw new DiscoveryError(
        'INACCESSIBLE_ROOT',
        `Repository root is not accessible: "${resolved}".`,
        { cause: error },
      );
    }
    throw new DiscoveryError('INVALID_ROOT', `Repository root is invalid: "${resolved}".`, {
      cause: error,
    });
  }

  if (!stats.isDirectory()) {
    throw new DiscoveryError('INVALID_ROOT', `Repository root is not a directory: "${resolved}".`);
  }

  try {
    await fs.access(resolved, constants.R_OK);
  } catch (error) {
    throw new DiscoveryError(
      'INACCESSIBLE_ROOT',
      `Repository root is not readable: "${resolved}".`,
      { cause: error },
    );
  }

  let canonical: string;
  try {
    canonical = await fs.realpath(resolved);
  } catch (error) {
    const code = getNodeErrorCode(error);
    if (code === 'EACCES' || code === 'EPERM') {
      throw new DiscoveryError(
        'INACCESSIBLE_ROOT',
        `Unable to canonicalize repository root: "${resolved}".`,
        { cause: error },
      );
    }
    throw new DiscoveryError('INVALID_ROOT', `Unable to resolve repository root: "${resolved}".`, {
      cause: error,
    });
  }

  let canonicalStats;
  try {
    canonicalStats = await fs.stat(canonical);
  } catch (error) {
    const code = getNodeErrorCode(error);
    if (code === 'EACCES' || code === 'EPERM') {
      throw new DiscoveryError(
        'INACCESSIBLE_ROOT',
        `Canonical repository root is not accessible: "${canonical}".`,
        { cause: error },
      );
    }
    throw new DiscoveryError(
      'INVALID_ROOT',
      `Canonical repository root could not be inspected: "${canonical}".`,
      { cause: error },
    );
  }
  if (!canonicalStats.isDirectory()) {
    throw new DiscoveryError(
      'INVALID_ROOT',
      `Canonical repository root is not a directory: "${canonical}".`,
    );
  }

  return canonical;
}

export function isPathWithinRoot(canonicalRoot: string, candidatePath: string): boolean {
  if (candidatePath.includes('\0')) {
    return false;
  }

  const normalizedRoot = path.resolve(canonicalRoot);
  const normalizedCandidate = path.resolve(candidatePath);
  const relative = path.relative(normalizedRoot, normalizedCandidate);

  if (relative === '') {
    return true;
  }

  return (
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !relative.startsWith('../') &&
    !path.isAbsolute(relative)
  );
}

export function assertPathWithinRoot(canonicalRoot: string, candidatePath: string): void {
  if (!isPathWithinRoot(canonicalRoot, candidatePath)) {
    throw new DiscoveryError('PATH_ESCAPE', 'Resolved path escapes the selected repository root.');
  }
}

export function toRepositoryRelativePosixPath(canonicalRoot: string, targetPath: string): string {
  assertPathWithinRoot(canonicalRoot, targetPath);

  const normalizedRoot = path.resolve(canonicalRoot);
  const normalizedTarget = path.resolve(targetPath);
  const relative = path.relative(normalizedRoot, normalizedTarget);
  const posix = relative.split(path.sep).join('/');

  if (posix.length === 0 || posix.startsWith('/') || posix === '..' || posix.startsWith('../')) {
    throw new DiscoveryError(
      'PATH_ESCAPE',
      'Unable to produce a valid repository-relative path within the root.',
    );
  }

  return posix;
}

export function normalizeExtension(posixRelativePath: string): string {
  return path.posix.extname(posixRelativePath).toLowerCase();
}
