import path from 'node:path';

const REPOSITORY_RELATIVE_POSIX_PATTERN =
  /^(?!\/)(?![A-Za-z]:)(?!.*\\)(?!\.\/)(?!.*(?:\/\.(?:\/|$)|\/\/|\/$))(?!.*(?:^|\/)\.\.(?:\/|$))(?!\.$)(?!\s*$).+$/;

export function compareOrdinal(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
}

export function directoryOf(posixPath: string): string {
  const dir = path.posix.dirname(posixPath);
  return dir === '.' ? '' : dir;
}

export function isAncestorDirectory(ancestorDir: string, targetPath: string): boolean {
  if (ancestorDir === '') {
    return true;
  }
  const normalizedAncestor = ancestorDir.toLowerCase();
  const normalizedTarget = targetPath.toLowerCase();
  return (
    normalizedTarget === normalizedAncestor || normalizedTarget.startsWith(`${normalizedAncestor}/`)
  );
}

export function isValidRepoRelativePosixPath(posixPath: string): boolean {
  return (
    posixPath.length <= 1024 &&
    !posixPath.includes('\0') &&
    REPOSITORY_RELATIVE_POSIX_PATTERN.test(posixPath)
  );
}

export function truncateText(text: string, maxLength: number): string {
  if (maxLength <= 3) {
    return text.slice(0, maxLength);
  }
  return text.length > maxLength ? `${text.slice(0, maxLength - 3)}...` : text;
}

export function createNullProtoRecord<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}

export type ProjectScopeResolution<T> =
  | { readonly status: 'matched'; readonly project: T }
  | { readonly status: 'ambiguous' }
  | { readonly status: 'none' };

/**
 * Conservatively associates a document or declaration directory with its owning project.
 * Exact match -> strict ancestor (stopping at another ecosystem's project root) -> ambiguous/none.
 */
export function resolveProjectScope<T extends { readonly directory: string }>(
  targetDir: string,
  ecosystemProjects: readonly T[],
  allProjectDirsLower: ReadonlySet<string>,
): ProjectScopeResolution<T> {
  const targetDirLower = targetDir.toLowerCase();

  const exact = ecosystemProjects.find((p) => p.directory.toLowerCase() === targetDirLower);
  if (exact !== undefined) {
    return { status: 'matched', project: exact };
  }

  if (targetDir !== '') {
    const segments = targetDir.split('/');
    for (let len = segments.length - 1; len >= 0; len -= 1) {
      const ancestor = segments.slice(0, len).join('/');
      const ancestorLower = ancestor.toLowerCase();
      const ancestorMatch = ecosystemProjects.find(
        (p) => p.directory.toLowerCase() === ancestorLower,
      );
      if (ancestorMatch !== undefined) {
        return { status: 'matched', project: ancestorMatch };
      }
      if (allProjectDirsLower.has(ancestorLower)) {
        break;
      }
    }
  }

  const hasDescendantEcosystemProject = ecosystemProjects.some(
    (p) =>
      p.directory.toLowerCase() !== targetDirLower && isAncestorDirectory(targetDir, p.directory),
  );
  if (hasDescendantEcosystemProject) {
    return { status: 'ambiguous' };
  }

  if (targetDir === '') {
    const hasRootProject = allProjectDirsLower.has('');
    if (!hasRootProject && allProjectDirsLower.size > 0) {
      return { status: 'ambiguous' };
    }
  }

  return { status: 'none' };
}
