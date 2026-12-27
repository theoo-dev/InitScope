import path from 'node:path';

import { isSensitiveFilePath } from './exclusions.js';
import { isPathWithinRoot } from './root.js';
import {
  defaultDiscoveryFs,
  type DiscoveryFsAdapter,
  type DiscoveryResult,
  type SafeReadFailureReason,
  type SafeReadOptions,
  type SafeReadResult,
} from './types.js';

const READ_CHUNK_BYTES = 16_384;
const MAX_CONTROL_BYTE_RATIO = 0.1;

const REPOSITORY_RELATIVE_POSIX_PATTERN =
  /^(?!\/)(?![A-Za-z]:)(?!.*\\)(?!\.\/)(?!.*(?:\/\.(?:\/|$)|\/\/|\/$))(?!.*(?:^|\/)\.\.(?:\/|$))(?!\.$)(?!\s*$).+$/;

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
      readonly reason: 'SYMLINK_SKIPPED' | 'FILE_TOO_LARGE' | 'BINARY_FILE' | 'UNREADABLE_FILE';
      readonly message: string;
    };

export async function readBoundedUtf8File(
  fs: DiscoveryFsAdapter,
  absolutePath: string,
  maxBytes: number,
  options?: { readonly verifyWithinRoot?: string },
): Promise<BoundedUtf8ReadResult> {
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

  let handle;
  try {
    handle = await fs.open(absolutePath, 'r');
  } catch {
    return {
      ok: false,
      reason: 'UNREADABLE_FILE',
      message: 'File could not be opened for reading.',
    };
  }

  try {
    const chunks: Uint8Array[] = [];
    let totalRead = 0;
    const chunkSize = Math.min(READ_CHUNK_BYTES, maxBytes + 1);

    while (true) {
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

  const readResult = await readBoundedUtf8File(fs, targetAbsPath, maxBytes, {
    verifyWithinRoot: discovery.canonicalRootPath,
  });

  if (!readResult.ok) {
    return fail(relativePosixPath, readResult.reason, readResult.message);
  }

  return {
    ok: true,
    path: relativePosixPath,
    content: readResult.content,
    sizeBytes: readResult.sizeBytes,
  };
}
