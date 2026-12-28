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

export function pathDepth(posixPath: string): number {
  let depth = 0;
  for (let i = 0; i < posixPath.length; i += 1) {
    if (posixPath[i] === '/') {
      depth += 1;
    }
  }
  return depth;
}

export function compareByDepthThenOrdinal(a: string, b: string): number {
  return pathDepth(a) - pathDepth(b) || compareOrdinal(a, b);
}

export function isValidRepoRelativePosixPath(posixPath: string): boolean {
  return !posixPath.includes('\0') && REPOSITORY_RELATIVE_POSIX_PATTERN.test(posixPath);
}

export function truncateText(text: string, maxLength: number): string {
  return text.length > maxLength ? `${text.slice(0, maxLength - 3)}...` : text;
}
