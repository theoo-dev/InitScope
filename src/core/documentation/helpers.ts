import path from 'node:path';

import { isDefaultExcludedDirectory, isSensitiveFilePath } from '../discovery/exclusions.js';

const REPOSITORY_RELATIVE_POSIX_PATTERN =
  /^(?!\/)(?![A-Za-z]:)(?!.*\\)(?!\.\/)(?!.*(?:\/\.(?:\/|$)|\/\/|\/$))(?!.*(?:^|\/)\.\.(?:\/|$))(?!\.$)(?!\s*$).+$/;

const URI_SCHEME_PATTERN = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const WINDOWS_DRIVE_PATTERN = /^[A-Za-z]:(?:[\\/]|$)/;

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
  if (posixPath === '') {
    return 0;
  }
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

export function hasExcludedDirectorySegment(posixPath: string): boolean {
  const segments = posixPath.split('/');
  for (let i = 0; i < segments.length - 1; i += 1) {
    const segment = segments[i];
    if (segment !== undefined && isDefaultExcludedDirectory(segment)) {
      return true;
    }
  }
  return false;
}

/**
 * Returns true for actual secret-bearing `.env` files (`.env`, `.env.local`, `.env.production`, etc.)
 * while returning false for safe example files (`.env.example`, `.env.sample`, `.env.template`).
 */
export function isActualSensitiveEnvPath(posixPath: string): boolean {
  const baseLower = path.posix.basename(posixPath).toLowerCase();
  if (!baseLower.startsWith('.env')) {
    return false;
  }
  return isSensitiveFilePath(posixPath).sensitive;
}

export type RelativePathResolution =
  | { readonly kind: 'valid'; readonly path: string }
  | { readonly kind: 'ignored' }
  | { readonly kind: 'invalid_traversal' };

function stripMarkdownDestinationWrapper(rawTarget: string): string {
  const trimmed = rawTarget.trim();
  if (trimmed.length === 0) {
    return '';
  }

  if (trimmed.startsWith('<')) {
    const closing = trimmed.indexOf('>');
    if (closing > 1) {
      return trimmed.slice(1, closing).trim();
    }
    return '';
  }

  // Strip optional Markdown link title after whitespace (e.g., `file.md "Title"`).
  const firstSpace = trimmed.search(/\s/);
  return firstSpace >= 0 ? trimmed.slice(0, firstSpace) : trimmed;
}

/**
 * Resolves a Markdown link or inline file reference relative to the document's directory.
 * Rejects path traversal escaping the repository root without throwing.
 */
export function resolveRelativeRepoPath(docDir: string, rawTarget: string): RelativePathResolution {
  const unwrapped = stripMarkdownDestinationWrapper(rawTarget);
  if (unwrapped.length === 0 || unwrapped.includes('\0')) {
    return { kind: 'ignored' };
  }

  if (
    unwrapped.startsWith('#') ||
    unwrapped.startsWith('?') ||
    unwrapped.startsWith('//') ||
    unwrapped.startsWith('/') ||
    unwrapped.startsWith('\\\\') ||
    WINDOWS_DRIVE_PATTERN.test(unwrapped) ||
    URI_SCHEME_PATTERN.test(unwrapped)
  ) {
    return { kind: 'ignored' };
  }

  const hashIdx = unwrapped.indexOf('#');
  const withoutHash = hashIdx >= 0 ? unwrapped.slice(0, hashIdx) : unwrapped;
  const queryIdx = withoutHash.indexOf('?');
  const rawPathPart = queryIdx >= 0 ? withoutHash.slice(0, queryIdx) : withoutHash;

  if (rawPathPart.length === 0) {
    return { kind: 'ignored' };
  }

  let pathPart: string;
  try {
    pathPart = decodeURIComponent(rawPathPart);
  } catch {
    return { kind: 'ignored' };
  }

  if (pathPart.length === 0 || pathPart.includes('\0')) {
    return { kind: 'ignored' };
  }

  if (
    pathPart.startsWith('//') ||
    pathPart.startsWith('/') ||
    pathPart.startsWith('\\\\') ||
    WINDOWS_DRIVE_PATTERN.test(pathPart) ||
    URI_SCHEME_PATTERN.test(pathPart)
  ) {
    return { kind: 'ignored' };
  }

  const posixCandidate = pathPart.replace(/\\/g, '/');
  if (posixCandidate.endsWith('/')) {
    return { kind: 'ignored' };
  }

  const stack = docDir === '' ? [] : docDir.split('/').filter((s) => s.length > 0);
  const rawSegments = posixCandidate.split('/');

  for (const segment of rawSegments) {
    if (segment === '' || segment === '.') {
      continue;
    }
    if (segment === '..') {
      if (stack.length === 0) {
        return { kind: 'invalid_traversal' };
      }
      stack.pop();
      continue;
    }
    stack.push(segment);
  }

  if (stack.length === 0) {
    return { kind: 'ignored' };
  }

  const resolved = stack.join('/');
  if (!isValidRepoRelativePosixPath(resolved)) {
    return { kind: 'ignored' };
  }

  return { kind: 'valid', path: resolved };
}
