import { constants as fsConstants } from 'node:fs';
import path from 'node:path';

import { isSensitiveFilePath } from './exclusions.js';
import { getNodeErrorCode, isPathWithinRoot } from './root.js';
import {
  defaultDiscoveryFs,
  type DiscoveryFileSnapshot,
  type DiscoveryFsAdapter,
  type DiscoveryResult,
  type DiscoveryStatLike,
  type SafeReadFailureReason,
  type SafeReadOptions,
  type SafeReadResult,
} from './types.js';

const READ_CHUNK_BYTES = 16_384;
const MAX_CONTROL_BYTE_RATIO = 0.1;

const REPOSITORY_RELATIVE_POSIX_PATTERN =
  /^(?!\/)(?![A-Za-z]:)(?!.*\\)(?!\.\/)(?!.*(?:\/\.(?:\/|$)|\/\/|\/$))(?!.*(?:^|\/)\.\.(?:\/|$))(?!\.$)(?!\s*$).+$/;

function getSafeOpenFlags(): string | number {
  const noFollow = (fsConstants as { readonly O_NOFOLLOW?: number }).O_NOFOLLOW;
  if (typeof noFollow === 'number' && noFollow !== 0) {
    return fsConstants.O_RDONLY | noFollow;
  }
  return 'r';
}

function toFileSnapshot(stats: DiscoveryStatLike): DiscoveryFileSnapshot {
  return {
    sizeBytes: stats.size,
    ...(stats.dev !== undefined ? { dev: stats.dev } : {}),
    ...(stats.ino !== undefined ? { ino: stats.ino } : {}),
    ...(stats.mtimeMs !== undefined ? { mtimeMs: stats.mtimeMs } : {}),
  };
}

function matchesIdentity(a: DiscoveryFileSnapshot, b: DiscoveryFileSnapshot): boolean {
  if (a.sizeBytes !== b.sizeBytes) {
    return false;
  }
  if (a.dev !== undefined && b.dev !== undefined && a.dev !== b.dev) {
    return false;
  }
  if (a.ino !== undefined && b.ino !== undefined && a.ino !== b.ino) {
    return false;
  }
  if (a.mtimeMs !== undefined && b.mtimeMs !== undefined && a.mtimeMs !== b.mtimeMs) {
    return false;
  }
  return true;
}

function fail(posixPath: string, reason: SafeReadFailureReason, message: string): SafeReadResult {
  return {
    ok: false,
    path: posixPath,
    reason,
    diagnostic: {
      code: reason,
      message,
      ...(reason !== 'PATH_OUTSIDE_ROOT' ? { path: posixPath } : {}),
    },
  };
}

export function isBinaryBuffer(bytes: Uint8Array): boolean {
  if (bytes.byteLength === 0) {
    return false;
  }

  let suspiciousControlCount = 0;
  for (let i = 0; i < bytes.byteLength; i += 1) {
    const byte = bytes[i];
    if (byte === undefined) {
      continue;
    }
    if (byte === 0) {
      return true;
    }
    if (byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d && byte !== 0x0c) {
      suspiciousControlCount += 1;
    }
  }

  return suspiciousControlCount / bytes.byteLength > MAX_CONTROL_BYTE_RATIO;
}

export type BoundedUtf8ReadResult =
  | { readonly ok: true; readonly content: string; readonly sizeBytes: number }
  | {
      readonly ok: false;
      readonly reason:
        | 'SYMLINK_SKIPPED'
        | 'FILE_TOO_LARGE'
        | 'BINARY_FILE'
        | 'UNREADABLE_FILE'
        | 'FILE_CHANGED'
        | 'DURATION_EXCEEDED';
      readonly message: string;
    };

/**
 * Opens and reads a regular UTF-8 file with bounded memory and TOCTOU mitigation.
 *
 * Platform limitation: On POSIX, `open()` uses `O_RDONLY | O_NOFOLLOW` to reject
 * symlinks atomically at open time (`ELOOP` -> `SYMLINK_SKIPPED`). Node.js on Windows
 * does not expose `O_NOFOLLOW`, so Windows relies on pre-open `lstat`/`realpath`,
 * opened-handle `fstat()` identity verification against inventory/pre-open metadata,
 * and post-open `lstat`/`realpath` revalidation. This significantly mitigates, but
 * cannot mathematically eliminate, an arbitrary concurrent kernel-level race on Windows.
 */
export async function readBoundedUtf8File(
  fs: DiscoveryFsAdapter,
  absolutePath: string,
  maxBytes: number,
  options?: {
    readonly verifyWithinRoot?: string;
    readonly expectedSnapshot?: DiscoveryFileSnapshot;
    readonly isExpired?: () => boolean;
  },
): Promise<BoundedUtf8ReadResult> {
  if (options?.isExpired?.()) {
    return {
      ok: false,
      reason: 'DURATION_EXCEEDED',
      message: 'Scan duration budget expired before reading file.',
    };
  }

  let lstats;
  try {
    lstats = await fs.lstat(absolutePath);
  } catch {
    return { ok: false, reason: 'UNREADABLE_FILE', message: 'File metadata could not be read.' };
  }

  if (lstats.isSymbolicLink()) {
    return {
      ok: false,
      reason: 'SYMLINK_SKIPPED',
      message: 'Symbolic link content reads are prohibited.',
    };
  }

  if (!lstats.isFile()) {
    return { ok: false, reason: 'UNREADABLE_FILE', message: 'Target path is not a regular file.' };
  }

  if (lstats.size > maxBytes) {
    return {
      ok: false,
      reason: 'FILE_TOO_LARGE',
      message: `File exceeds maximum readable size (${maxBytes} bytes).`,
    };
  }

  const lstatSnapshot = toFileSnapshot(lstats);
  const expectedSnapshot = options?.expectedSnapshot;
  if (expectedSnapshot !== undefined && !matchesIdentity(lstatSnapshot, expectedSnapshot)) {
    return {
      ok: false,
      reason: 'FILE_CHANGED',
      message: 'File changed since repository inventory was captured.',
    };
  }

  if (options?.verifyWithinRoot !== undefined) {
    let realTarget: string;
    try {
      realTarget = await fs.realpath(absolutePath);
    } catch {
      return {
        ok: false,
        reason: 'UNREADABLE_FILE',
        message: 'Unable to resolve canonical file path.',
      };
    }

    if (!isPathWithinRoot(options.verifyWithinRoot, realTarget)) {
      return {
        ok: false,
        reason: 'UNREADABLE_FILE',
        message: 'Resolved file path escapes the selected repository root.',
      };
    }
  }

  if (options?.isExpired?.()) {
    return {
      ok: false,
      reason: 'DURATION_EXCEEDED',
      message: 'Scan duration budget expired before opening file.',
    };
  }

  let handle;
  try {
    handle = await fs.open(absolutePath, getSafeOpenFlags());
  } catch (error) {
    if (getNodeErrorCode(error) === 'ELOOP') {
      return {
        ok: false,
        reason: 'SYMLINK_SKIPPED',
        message: 'Symbolic link content reads are prohibited.',
      };
    }
    return {
      ok: false,
      reason: 'UNREADABLE_FILE',
      message: 'File could not be opened for reading.',
    };
  }

  try {
    const fstats = typeof handle.stat === 'function' ? await handle.stat() : undefined;
    if (fstats !== undefined) {
      if (!fstats.isFile()) {
        return {
          ok: false,
          reason: 'UNREADABLE_FILE',
          message: 'Opened target is not a regular file.',
        };
      }

      if (fstats.size > maxBytes) {
        return {
          ok: false,
          reason: 'FILE_TOO_LARGE',
          message: `File exceeds maximum readable size (${maxBytes} bytes).`,
        };
      }
    }

    let postLstat;
    try {
      postLstat = await fs.lstat(absolutePath);
    } catch {
      return {
        ok: false,
        reason: 'FILE_CHANGED',
        message: 'File disappeared or changed while opening.',
      };
    }

    if (postLstat.isSymbolicLink()) {
      return {
        ok: false,
        reason: 'SYMLINK_SKIPPED',
        message: 'Symbolic link content reads are prohibited.',
      };
    }

    if (!postLstat.isFile()) {
      return {
        ok: false,
        reason: 'FILE_CHANGED',
        message: 'Target path was replaced with a non-regular entry during open.',
      };
    }

    const postLstatSnapshot = toFileSnapshot(postLstat);
    if (fstats !== undefined) {
      const fstatSnapshot = toFileSnapshot(fstats);
      if (
        !matchesIdentity(fstatSnapshot, lstatSnapshot) ||
        !matchesIdentity(fstatSnapshot, postLstatSnapshot) ||
        (expectedSnapshot !== undefined && !matchesIdentity(fstatSnapshot, expectedSnapshot))
      ) {
        return {
          ok: false,
          reason: 'FILE_CHANGED',
          message: 'Opened file metadata does not match pre-open or inventory metadata.',
        };
      }
    } else if (!matchesIdentity(postLstatSnapshot, lstatSnapshot)) {
      return {
        ok: false,
        reason: 'FILE_CHANGED',
        message: 'File changed between validation and opening.',
      };
    }

    if (options?.verifyWithinRoot !== undefined) {
      let postRealTarget: string;
      try {
        postRealTarget = await fs.realpath(absolutePath);
      } catch {
        return {
          ok: false,
          reason: 'FILE_CHANGED',
          message: 'Unable to re-verify canonical file path after opening.',
        };
      }

      if (!isPathWithinRoot(options.verifyWithinRoot, postRealTarget)) {
        return {
          ok: false,
          reason: 'UNREADABLE_FILE',
          message: 'Resolved file path escapes the selected repository root.',
        };
      }
    }

    const chunks: Uint8Array[] = [];
    let totalRead = 0;
    const chunkSize = Math.min(READ_CHUNK_BYTES, maxBytes + 1);

    while (true) {
      if (options?.isExpired?.()) {
        return {
          ok: false,
          reason: 'DURATION_EXCEEDED',
          message: 'Scan duration budget expired while reading file.',
        };
      }

      const remaining = maxBytes + 1 - totalRead;
      if (remaining <= 0) {
        return {
          ok: false,
          reason: 'FILE_TOO_LARGE',
          message: `File exceeded maximum readable size (${maxBytes} bytes) during read.`,
        };
      }

      const buf = new Uint8Array(Math.min(chunkSize, remaining));
      const { bytesRead } = await handle.read(buf, 0, buf.length, null);
      if (bytesRead === 0) {
        break;
      }

      totalRead += bytesRead;
      if (totalRead > maxBytes) {
        return {
          ok: false,
          reason: 'FILE_TOO_LARGE',
          message: `File exceeded maximum readable size (${maxBytes} bytes) during read.`,
        };
      }

      chunks.push(buf.subarray(0, bytesRead));
    }

    if (
      (expectedSnapshot !== undefined && totalRead !== expectedSnapshot.sizeBytes) ||
      totalRead !== (fstats !== undefined ? fstats.size : lstats.size)
    ) {
      return {
        ok: false,
        reason: 'FILE_CHANGED',
        message: 'File size changed while reading contents.',
      };
    }

    const merged = new Uint8Array(totalRead);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }

    if (isBinaryBuffer(merged)) {
      return { ok: false, reason: 'BINARY_FILE', message: 'Binary file content was skipped.' };
    }

    try {
      const decoder = new TextDecoder('utf-8', { fatal: true });
      return { ok: true, content: decoder.decode(merged), sizeBytes: totalRead };
    } catch {
      return {
        ok: false,
        reason: 'BINARY_FILE',
        message: 'File content is not valid UTF-8 text.',
      };
    }
  } catch {
    return { ok: false, reason: 'UNREADABLE_FILE', message: 'Error occurred while reading file.' };
  } finally {
    try {
      await handle.close();
    } catch {
      // Closing a read-only handle must not mask the structured read outcome.
    }
  }
}

export async function readRepositoryTextFile(
  discovery: DiscoveryResult,
  relativePosixPath: string,
  options: SafeReadOptions = {},
): Promise<SafeReadResult> {
  if (
    relativePosixPath.includes('\0') ||
    !REPOSITORY_RELATIVE_POSIX_PATTERN.test(relativePosixPath)
  ) {
    return fail(
      relativePosixPath,
      'PATH_OUTSIDE_ROOT',
      'Requested path is not a valid repository-relative POSIX path within the root.',
    );
  }

  const inventoryItem = discovery.files.find((item) => item.path === relativePosixPath);
  if (inventoryItem === undefined) {
    return fail(
      relativePosixPath,
      'NOT_IN_INVENTORY',
      'Requested file is not present in the repository inventory.',
    );
  }

  if (inventoryItem.isSymlink) {
    return fail(
      relativePosixPath,
      'SYMLINK_SKIPPED',
      'Symbolic link content reads are prohibited.',
    );
  }

  const sensitivity = isSensitiveFilePath(relativePosixPath);
  if (sensitivity.sensitive) {
    return fail(
      relativePosixPath,
      'SENSITIVE_FILE_BLOCKED',
      sensitivity.reason ?? 'Sensitive file contents must never be read.',
    );
  }

  const segments = relativePosixPath.split('/');
  const targetAbsPath = path.resolve(discovery.canonicalRootPath, ...segments);
  if (!isPathWithinRoot(discovery.canonicalRootPath, targetAbsPath)) {
    return fail(
      relativePosixPath,
      'PATH_OUTSIDE_ROOT',
      'Resolved file path escapes the selected repository root.',
    );
  }

  const maxBytes = options.maxFileSizeBytes ?? discovery.limits.maxFileSizeBytes;
  if (!Number.isInteger(maxBytes) || maxBytes <= 0) {
    throw new RangeError(`Invalid maxFileSizeBytes limit: ${maxBytes}.`);
  }
  const fs = options.fs ?? defaultDiscoveryFs;

  const expectedSnapshot: DiscoveryFileSnapshot =
    discovery.fileSnapshots !== undefined &&
    Object.hasOwn(discovery.fileSnapshots, relativePosixPath)
      ? (discovery.fileSnapshots[relativePosixPath] ?? { sizeBytes: inventoryItem.sizeBytes })
      : { sizeBytes: inventoryItem.sizeBytes };

  const readResult = await readBoundedUtf8File(fs, targetAbsPath, maxBytes, {
    verifyWithinRoot: discovery.canonicalRootPath,
    expectedSnapshot,
  });

  if (!readResult.ok) {
    if (readResult.reason === 'DURATION_EXCEEDED') {
      return fail(relativePosixPath, 'UNREADABLE_FILE', readResult.message);
    }
    return fail(relativePosixPath, readResult.reason, readResult.message);
  }

  return {
    ok: true,
    path: relativePosixPath,
    content: readResult.content,
    sizeBytes: readResult.sizeBytes,
  };
}
