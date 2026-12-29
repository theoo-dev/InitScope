import { constants, createReadStream } from 'node:fs';
import { lstat, mkdir, open, realpath, unlink } from 'node:fs/promises';
import path from 'node:path';
import { createGunzip } from 'node:zlib';

import { getNodeErrorCode, isPathWithinRoot } from '../../core/discovery/index.js';
import { ScanCancelledError } from '../../core/scanner/types.js';
import { SourceAcquisitionError } from '../errors.js';
import { DEFAULT_ARCHIVE_LIMITS, type ArchiveSafetyLimits } from '../types.js';
import { assertNotAborted, writeAllToHandle } from './abort.js';

const TAR_BLOCK_SIZE = 512;
const MAX_GLOBAL_PAX_HEADER_BYTES = 1024;
const MAX_PAX_HEADER_BYTES = 64 * 1024;
const MAX_GNU_LONGNAME_BYTES = 4 * 1024;
const MAX_EXTENDED_HEADER_COUNT = 50_000;
const WINDOWS_MAX_PATH = 260;
const WINDOWS_INVALID_CHARS_PATTERN = /[<>:"|?*]/;
const WINDOWS_DRIVE_PREFIX_PATTERN = /^[A-Za-z]:/;
const WINDOWS_RESERVED_NAME_PATTERN =
  /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[0-9]|LPT[0-9])(?:\..*)?$/i;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/; // eslint-disable-line no-control-regex

export interface ArchiveInspectionSummary {
  readonly rootDirectory: string;
  readonly entryCount: number;
  readonly fileCount: number;
  readonly directoryCount: number;
  readonly expandedBytes: number;
  readonly decompressedBytes: number;
}

export interface ArchiveExtractionResult extends ArchiveInspectionSummary {
  readonly extractedRootPath: string;
}

class ChunkedAsyncByteReader {
  private readonly iterator: AsyncIterator<Buffer>;
  private readonly chunks: Buffer[] = [];
  private headOffset = 0;
  private bufferedBytes = 0;
  private totalBytesRead = 0;
  private streamDone = false;
  private readonly maxBytes: number;
  private readonly signal: AbortSignal | undefined;

  constructor(stream: AsyncIterable<Buffer>, maxBytes: number, signal: AbortSignal | undefined) {
    this.iterator = stream[Symbol.asyncIterator]();
    this.maxBytes = maxBytes;
    this.signal = signal;
  }

  get bytesRead(): number {
    return this.totalBytesRead;
  }

  private async pull(): Promise<boolean> {
    if (this.streamDone) {
      return false;
    }
    assertNotAborted(this.signal);
    const result = await this.iterator.next();
    if (result.done) {
      this.streamDone = true;
      return false;
    }
    const chunk = Buffer.isBuffer(result.value) ? result.value : Buffer.from(result.value);
    if (chunk.byteLength === 0) {
      return this.pull();
    }
    this.totalBytesRead += chunk.byteLength;
    if (this.totalBytesRead > this.maxBytes) {
      throw new SourceAcquisitionError(
        'ARCHIVE_LIMIT_EXCEEDED',
        `Decompressed archive stream exceeded the maximum allowed size (${this.maxBytes} bytes).`,
      );
    }
    this.chunks.push(chunk);
    this.bufferedBytes += chunk.byteLength;
    return true;
  }

  /**
   * Reads up to `length` bytes (returns `null` only when EOF is reached with 0 bytes).
   */
  async readUpTo(length: number): Promise<Buffer | null> {
    while (this.bufferedBytes < length) {
      const pulled = await this.pull();
      if (!pulled) {
        break;
      }
    }
    if (this.bufferedBytes === 0) {
      return null;
    }
    const toRead = Math.min(length, this.bufferedBytes);
    const out = Buffer.allocUnsafe(toRead);
    let copied = 0;
    while (copied < toRead) {
      const head = this.chunks[0];
      if (head === undefined) {
        break;
      }
      const available = head.byteLength - this.headOffset;
      const take = Math.min(available, toRead - copied);
      head.copy(out, copied, this.headOffset, this.headOffset + take);
      copied += take;
      this.headOffset += take;
      this.bufferedBytes -= take;
      if (this.headOffset === head.byteLength) {
        this.chunks.shift();
        this.headOffset = 0;
      }
    }
    return out;
  }

  /**
   * Reads exactly `length` bytes, throwing `ARCHIVE_INVALID` on unexpected EOF.
   */
  async readExact(length: number, context: string): Promise<Buffer> {
    const buf = await this.readUpTo(length);
    if (buf === null || buf.byteLength < length) {
      throw new SourceAcquisitionError(
        'ARCHIVE_INVALID',
        `Archive is truncated while reading ${context}.`,
      );
    }
    return buf;
  }

  /**
   * Streams exactly `length` bytes through `onChunk` without buffering the whole file.
   */
  async streamExact(
    length: number,
    onChunk: (chunk: Buffer) => Promise<void>,
    context: string,
  ): Promise<void> {
    let remaining = length;
    while (remaining > 0) {
      assertNotAborted(this.signal);
      if (this.bufferedBytes === 0) {
        const pulled = await this.pull();
        if (!pulled) {
          throw new SourceAcquisitionError(
            'ARCHIVE_INVALID',
            `Archive is truncated while reading ${context}.`,
          );
        }
      }
      const head = this.chunks[0];
      if (head === undefined) {
        throw new SourceAcquisitionError(
          'ARCHIVE_INVALID',
          `Archive is truncated while reading ${context}.`,
        );
      }
      const available = head.byteLength - this.headOffset;
      const take = Math.min(available, remaining);
      const slice = head.subarray(this.headOffset, this.headOffset + take);
      await onChunk(slice);
      this.headOffset += take;
      this.bufferedBytes -= take;
      remaining -= take;
      if (this.headOffset === head.byteLength) {
        this.chunks.shift();
        this.headOffset = 0;
      }
    }
  }

  /**
   * Drains remaining bytes to verify clean EOF and no trailing non-zero garbage.
   */
  async assertTrailingZeroBlocksOnly(): Promise<void> {
    while (true) {
      const chunk = await this.readUpTo(TAR_BLOCK_SIZE);
      if (chunk === null) {
        return;
      }
      if (!isAllZero(chunk)) {
        throw new SourceAcquisitionError(
          'ARCHIVE_INVALID',
          'Archive contains unexpected non-zero data after the end-of-archive marker.',
        );
      }
    }
  }

  async close(): Promise<void> {
    if (typeof this.iterator.return === 'function') {
      await this.iterator.return(undefined).catch(() => {});
    }
  }
}

function isAllZero(buf: Buffer): boolean {
  for (let i = 0; i < buf.byteLength; i += 1) {
    if (buf[i] !== 0) {
      return false;
    }
  }
  return true;
}

function decodeCString(buf: Buffer): string {
  const nulIndex = buf.indexOf(0);
  const slice = nulIndex === -1 ? buf : buf.subarray(0, nulIndex);
  return slice.toString('utf8');
}

function verifyHeaderChecksum(header: Buffer): void {
  const checksumField = decodeCString(header.subarray(148, 156)).trim();
  if (!/^[0-7]+$/.test(checksumField)) {
    throw new SourceAcquisitionError(
      'ARCHIVE_INVALID',
      'Archive entry has an invalid tar header checksum.',
    );
  }
  const expected = Number.parseInt(checksumField, 8);
  let actual = 0;
  for (let i = 0; i < TAR_BLOCK_SIZE; i += 1) {
    if (i >= 148 && i < 156) {
      actual += 0x20;
    } else {
      actual += header[i] ?? 0;
    }
  }
  if (actual !== expected) {
    throw new SourceAcquisitionError(
      'ARCHIVE_INVALID',
      'Archive entry failed tar header checksum verification.',
    );
  }
}

function parseTarSize(field: Buffer): number {
  const firstByte = field[0] ?? 0;
  // POSIX/GNU base-256 positive integer encoding.
  if ((firstByte & 0x80) !== 0) {
    if ((firstByte & 0x40) !== 0) {
      throw new SourceAcquisitionError(
        'ARCHIVE_INVALID',
        'Archive entry has a negative size value.',
      );
    }
    let value = BigInt(firstByte & 0x7f);
    for (let i = 1; i < field.byteLength; i += 1) {
      value = (value << 8n) | BigInt(field[i] ?? 0);
    }
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new SourceAcquisitionError(
        'ARCHIVE_LIMIT_EXCEEDED',
        'Archive entry size exceeds supported bounds.',
      );
    }
    return Number(value);
  }

  const raw = decodeCString(field).trim();
  if (raw.length === 0) {
    return 0;
  }
  if (!/^[0-7]+$/.test(raw)) {
    throw new SourceAcquisitionError(
      'ARCHIVE_INVALID',
      'Archive entry has a malformed size field.',
    );
  }
  const parsed = Number.parseInt(raw, 8);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new SourceAcquisitionError('ARCHIVE_INVALID', 'Archive entry has an invalid size value.');
  }
  return parsed;
}

interface ParsedPaxRecord {
  readonly key: string;
  readonly value: string;
}

interface ParsedPaxHeaders {
  readonly path?: string;
  readonly size?: number;
}

function parsePaxRecords(payload: Buffer): ParsedPaxRecord[] {
  const records: ParsedPaxRecord[] = [];
  let offset = 0;

  while (offset < payload.byteLength) {
    const spaceIndex = payload.indexOf(0x20, offset);
    if (spaceIndex === -1) {
      throw new SourceAcquisitionError(
        'ARCHIVE_INVALID',
        'Malformed PAX extended header in archive.',
      );
    }
    const lenText = payload.subarray(offset, spaceIndex).toString('ascii');
    if (!/^[1-9]\d*$/.test(lenText)) {
      throw new SourceAcquisitionError(
        'ARCHIVE_INVALID',
        'Malformed PAX record length in archive.',
      );
    }
    const recordLength = Number.parseInt(lenText, 10);
    const recordEnd = offset + recordLength;
    if (
      !Number.isSafeInteger(recordLength) ||
      recordEnd <= spaceIndex + 1 ||
      recordEnd > payload.byteLength ||
      payload[recordEnd - 1] !== 0x0a
    ) {
      throw new SourceAcquisitionError(
        'ARCHIVE_INVALID',
        'Malformed PAX record boundary in archive.',
      );
    }

    const body = payload.subarray(spaceIndex + 1, recordEnd - 1).toString('utf8');
    const equalsIndex = body.indexOf('=');
    if (equalsIndex <= 0) {
      throw new SourceAcquisitionError(
        'ARCHIVE_INVALID',
        'Malformed PAX key-value record in archive.',
      );
    }

    records.push({
      key: body.slice(0, equalsIndex),
      value: body.slice(equalsIndex + 1),
    });
    offset = recordEnd;
  }

  return records;
}

function parsePaxHeader(payload: Buffer): ParsedPaxHeaders {
  let paxPath: string | undefined;
  let paxSize: number | undefined;

  for (const { key, value } of parsePaxRecords(payload)) {
    if (key === 'path') {
      paxPath = value;
    } else if (key === 'size') {
      if (!/^\d+$/.test(value)) {
        throw new SourceAcquisitionError(
          'ARCHIVE_INVALID',
          'Malformed PAX size attribute in archive.',
        );
      }
      const parsedSize = Number(value);
      if (!Number.isSafeInteger(parsedSize) || parsedSize < 0) {
        throw new SourceAcquisitionError(
          'ARCHIVE_LIMIT_EXCEEDED',
          'PAX entry size exceeds supported bounds.',
        );
      }
      paxSize = parsedSize;
    }
  }

  return {
    ...(paxPath !== undefined ? { path: paxPath } : {}),
    ...(paxSize !== undefined ? { size: paxSize } : {}),
  };
}

/**
 * Validates global PAX headers (`typeFlag === 'g'`). Real GitHub/`git archive`
 * tarballs emit a single leading `pax_global_header` containing only a
 * `comment=<commit-sha>` record. Any override or unknown key (such as `path`,
 * `size`, `linkpath`, or `mtime`) is rejected so global metadata can never
 * silently affect subsequent archive entries.
 */
function parseGlobalPaxHeader(payload: Buffer): void {
  const records = parsePaxRecords(payload);
  if (records.length === 0) {
    throw new SourceAcquisitionError('ARCHIVE_INVALID', 'Archive global PAX header is empty.');
  }
  if (records.length > 1) {
    throw new SourceAcquisitionError(
      'ARCHIVE_INVALID',
      'Archive global PAX header contains multiple records.',
    );
  }

  const record = records[0];
  if (record === undefined || record.key !== 'comment') {
    throw new SourceAcquisitionError(
      'ARCHIVE_SECURITY_VIOLATION',
      'Archive global PAX header contains a disallowed metadata key. Only a single "comment" metadata record is permitted.',
    );
  }
  if (CONTROL_CHAR_PATTERN.test(record.value)) {
    throw new SourceAcquisitionError(
      'ARCHIVE_SECURITY_VIOLATION',
      'Archive global PAX comment header contains disallowed control characters.',
    );
  }
}

function validatePathSegments(segments: readonly string[], rawPath: string): void {
  for (const segment of segments) {
    if (segment.length === 0 || segment === '.' || segment === '..') {
      throw new SourceAcquisitionError(
        'ARCHIVE_SECURITY_VIOLATION',
        `Archive contains unsafe path segment in "${rawPath}".`,
      );
    }
    if (WINDOWS_DRIVE_PREFIX_PATTERN.test(segment)) {
      throw new SourceAcquisitionError(
        'ARCHIVE_SECURITY_VIOLATION',
        `Archive contains Windows drive-letter path "${rawPath}".`,
      );
    }
    if (WINDOWS_INVALID_CHARS_PATTERN.test(segment)) {
      throw new SourceAcquisitionError(
        'ARCHIVE_SECURITY_VIOLATION',
        `Archive contains Windows-invalid path characters in "${rawPath}".`,
      );
    }
    if (segment.endsWith('.') || segment.endsWith(' ')) {
      throw new SourceAcquisitionError(
        'ARCHIVE_SECURITY_VIOLATION',
        `Archive contains ambiguous trailing dot or space in path "${rawPath}".`,
      );
    }
    if (WINDOWS_RESERVED_NAME_PATTERN.test(segment)) {
      throw new SourceAcquisitionError(
        'ARCHIVE_SECURITY_VIOLATION',
        `Archive contains Windows reserved device name in path "${rawPath}".`,
      );
    }
  }
}

function normalizeAndValidateRawEntryPath(
  rawName: string,
  entryKind: 'file' | 'dir',
): { readonly segments: string[]; readonly normalized: string } {
  if (rawName.length === 0) {
    throw new SourceAcquisitionError(
      'ARCHIVE_INVALID',
      'Archive contains an entry with an empty path.',
    );
  }
  if (CONTROL_CHAR_PATTERN.test(rawName)) {
    throw new SourceAcquisitionError(
      'ARCHIVE_SECURITY_VIOLATION',
      'Archive contains an entry path with control characters.',
    );
  }
  if (rawName.includes('\\')) {
    if (rawName.startsWith('\\\\')) {
      throw new SourceAcquisitionError(
        'ARCHIVE_SECURITY_VIOLATION',
        'Archive contains a UNC path entry.',
      );
    }
    throw new SourceAcquisitionError(
      'ARCHIVE_SECURITY_VIOLATION',
      'Archive contains a backslash path entry.',
    );
  }
  if (rawName.startsWith('/')) {
    throw new SourceAcquisitionError(
      'ARCHIVE_SECURITY_VIOLATION',
      'Archive contains an absolute path entry.',
    );
  }
  if (WINDOWS_DRIVE_PREFIX_PATTERN.test(rawName)) {
    throw new SourceAcquisitionError(
      'ARCHIVE_SECURITY_VIOLATION',
      'Archive contains a Windows drive-letter path entry.',
    );
  }

  let cleaned = rawName;
  if (cleaned.startsWith('./')) {
    cleaned = cleaned.slice(2);
    if (cleaned.length === 0) {
      throw new SourceAcquisitionError(
        'ARCHIVE_INVALID',
        'Archive contains an ambiguous "." root entry.',
      );
    }
  }
  if (entryKind === 'dir' && cleaned.endsWith('/')) {
    cleaned = cleaned.slice(0, -1);
  } else if (cleaned.endsWith('/')) {
    throw new SourceAcquisitionError(
      'ARCHIVE_INVALID',
      'Archive file entry ends with a trailing slash.',
    );
  }

  if (cleaned.length === 0 || cleaned.includes('//')) {
    throw new SourceAcquisitionError(
      'ARCHIVE_SECURITY_VIOLATION',
      'Archive contains an invalid or ambiguous path entry.',
    );
  }

  const segments = cleaned.split('/');
  validatePathSegments(segments, rawName);

  return {
    segments,
    normalized: segments.join('/'),
  };
}

class ArchivePathTracker {
  private rootPrefix: string | undefined;
  private sawRootDirEntry = false;
  private readonly exactPaths = new Set<string>();
  private readonly lowerKind = new Map<string, 'file' | 'dir'>();
  private readonly lowerToExactDir = new Map<string, string>();
  private readonly explicitDirs = new Set<string>();

  get rootDirectory(): string | undefined {
    return this.rootPrefix;
  }

  register(
    rawName: string,
    entryKind: 'file' | 'dir',
    limits: ArchiveSafetyLimits,
  ): { readonly relativePath: string | null; readonly segments: readonly string[] } {
    const { segments } = normalizeAndValidateRawEntryPath(rawName, entryKind);
    const first = segments[0];
    if (first === undefined) {
      throw new SourceAcquisitionError('ARCHIVE_INVALID', 'Archive entry path is empty.');
    }

    if (this.rootPrefix === undefined) {
      if (segments.length === 1 && entryKind === 'file') {
        throw new SourceAcquisitionError(
          'ARCHIVE_INVALID',
          'Archive must contain a single top-level repository directory.',
        );
      }
      this.rootPrefix = first;
    } else if (first !== this.rootPrefix) {
      throw new SourceAcquisitionError(
        'ARCHIVE_INVALID',
        'Archive contains multiple top-level directories instead of a single repository root.',
      );
    }

    const relSegments = segments.slice(1);
    if (relSegments.length === 0) {
      if (entryKind === 'file') {
        throw new SourceAcquisitionError(
          'ARCHIVE_INVALID',
          'Archive root entry cannot be a regular file.',
        );
      }
      if (this.sawRootDirEntry) {
        throw new SourceAcquisitionError(
          'ARCHIVE_SECURITY_VIOLATION',
          'Archive contains duplicate top-level directory entries.',
        );
      }
      this.sawRootDirEntry = true;
      return { relativePath: null, segments: [] };
    }

    const relPath = relSegments.join('/');
    if (relPath.length > limits.maxPathLength) {
      throw new SourceAcquisitionError(
        'ARCHIVE_LIMIT_EXCEEDED',
        `Archive entry path exceeds maximum length (${limits.maxPathLength} characters).`,
      );
    }
    if (relSegments.length > limits.maxPathDepth) {
      throw new SourceAcquisitionError(
        'ARCHIVE_LIMIT_EXCEEDED',
        `Archive entry path exceeds maximum depth (${limits.maxPathDepth} levels).`,
      );
    }

    // Verify all ancestor directory prefixes for file-vs-dir and Windows case collisions.
    for (let i = 1; i < relSegments.length; i += 1) {
      const ancestorExact = relSegments.slice(0, i).join('/');
      const ancestorLower = ancestorExact.toLowerCase();
      const existingKind = this.lowerKind.get(ancestorLower);
      if (existingKind === 'file') {
        throw new SourceAcquisitionError(
          'ARCHIVE_SECURITY_VIOLATION',
          'Archive contains conflicting file and directory paths.',
        );
      }
      const prevExact = this.lowerToExactDir.get(ancestorLower);
      if (prevExact !== undefined && prevExact !== ancestorExact) {
        throw new SourceAcquisitionError(
          'ARCHIVE_SECURITY_VIOLATION',
          'Archive contains case-colliding directory paths.',
        );
      }
      this.lowerKind.set(ancestorLower, 'dir');
      this.lowerToExactDir.set(ancestorLower, ancestorExact);
    }

    const relLower = relPath.toLowerCase();
    const existing = this.lowerKind.get(relLower);

    if (entryKind === 'file') {
      if (this.exactPaths.has(relPath)) {
        throw new SourceAcquisitionError(
          'ARCHIVE_SECURITY_VIOLATION',
          'Archive contains duplicate file entries.',
        );
      }
      if (existing !== undefined) {
        throw new SourceAcquisitionError(
          'ARCHIVE_SECURITY_VIOLATION',
          existing === 'dir'
            ? 'Archive contains conflicting file and directory paths.'
            : 'Archive contains case-colliding file paths.',
        );
      }
      this.exactPaths.add(relPath);
      this.lowerKind.set(relLower, 'file');
    } else {
      if (existing === 'file') {
        throw new SourceAcquisitionError(
          'ARCHIVE_SECURITY_VIOLATION',
          'Archive contains conflicting file and directory paths.',
        );
      }
      const prevExactDir = this.lowerToExactDir.get(relLower);
      if (prevExactDir !== undefined && prevExactDir !== relPath) {
        throw new SourceAcquisitionError(
          'ARCHIVE_SECURITY_VIOLATION',
          'Archive contains case-colliding directory paths.',
        );
      }
      if (this.explicitDirs.has(relLower)) {
        throw new SourceAcquisitionError(
          'ARCHIVE_SECURITY_VIOLATION',
          'Archive contains duplicate directory entries.',
        );
      }
      this.explicitDirs.add(relLower);
      this.lowerKind.set(relLower, 'dir');
      this.lowerToExactDir.set(relLower, relPath);
    }

    return { relativePath: relPath, segments: relSegments };
  }
}

function assertWindowsPathLength(fullPath: string): void {
  if (process.platform === 'win32' && fullPath.length >= WINDOWS_MAX_PATH) {
    throw new SourceAcquisitionError(
      'WORKSPACE_ERROR',
      'Extracted file path exceeds the Windows MAX_PATH (260 character) limit.',
      {
        hint: 'Use a shorter TEMP directory path or enable Windows long paths (LongPathsEnabled).',
      },
    );
  }
}

async function ensureSafeDirectory(
  canonicalExtractRoot: string,
  relSegments: readonly string[],
): Promise<string> {
  let current = canonicalExtractRoot;
  for (const segment of relSegments) {
    current = path.join(current, segment);
    if (!isPathWithinRoot(canonicalExtractRoot, current)) {
      throw new SourceAcquisitionError(
        'ARCHIVE_SECURITY_VIOLATION',
        'Resolved archive directory escapes the temporary extraction workspace.',
      );
    }
    assertWindowsPathLength(current);
    try {
      const stats = await lstat(current);
      if (stats.isSymbolicLink() || !stats.isDirectory()) {
        throw new SourceAcquisitionError(
          'ARCHIVE_SECURITY_VIOLATION',
          'Extraction target directory is not a safe regular directory.',
        );
      }
    } catch (error) {
      if (error instanceof SourceAcquisitionError) {
        throw error;
      }
      if (getNodeErrorCode(error) === 'ENOENT') {
        try {
          await mkdir(current, { mode: 0o700 });
        } catch (mkdirError) {
          throw new SourceAcquisitionError(
            'WORKSPACE_ERROR',
            'Unable to create directory inside temporary extraction workspace.',
            { cause: mkdirError },
          );
        }
      } else {
        throw new SourceAcquisitionError(
          'WORKSPACE_ERROR',
          'Unable to inspect directory inside temporary extraction workspace.',
          { cause: error },
        );
      }
    }
  }
  return current;
}

async function processTarGzArchive(
  archivePath: string,
  limits: ArchiveSafetyLimits,
  signal: AbortSignal | undefined,
  canonicalExtractRoot: string | undefined,
): Promise<ArchiveInspectionSummary> {
  assertNotAborted(signal);

  const readStream = createReadStream(archivePath);
  const gunzip = createGunzip();
  readStream.on('error', (error) => {
    gunzip.destroy(error);
  });
  readStream.pipe(gunzip);

  const reader = new ChunkedAsyncByteReader(gunzip, limits.maxDecompressedStreamBytes, signal);
  const tracker = new ArchivePathTracker();

  let entryCount = 0;
  let extendedHeaderCount = 0;
  let fileCount = 0;
  let directoryCount = 0;
  let expandedBytes = 0;
  let sawGlobalPaxHeader = false;
  let pendingPax: ParsedPaxHeaders | undefined;
  let pendingLongName: string | undefined;

  const consumePadding = async (size: number, context: string): Promise<void> => {
    const remainder = size % TAR_BLOCK_SIZE;
    if (remainder > 0) {
      await reader.readExact(TAR_BLOCK_SIZE - remainder, `${context} padding`);
    }
  };

  try {
    while (true) {
      assertNotAborted(signal);
      const header = await reader.readUpTo(TAR_BLOCK_SIZE);
      if (header === null) {
        throw new SourceAcquisitionError(
          'ARCHIVE_INVALID',
          'Archive ended unexpectedly without an end-of-archive marker.',
        );
      }
      if (header.byteLength < TAR_BLOCK_SIZE) {
        throw new SourceAcquisitionError(
          'ARCHIVE_INVALID',
          'Archive contains a truncated tar header.',
        );
      }

      if (isAllZero(header)) {
        if (pendingPax !== undefined || pendingLongName !== undefined) {
          throw new SourceAcquisitionError(
            'ARCHIVE_INVALID',
            'Archive contains an orphaned extended header before EOF.',
          );
        }
        await reader.assertTrailingZeroBlocksOnly();
        break;
      }

      verifyHeaderChecksum(header);

      const typeFlag = header[156] ?? 0;
      const headerSize = parseTarSize(header.subarray(124, 136));
      const magic = header.subarray(257, 263).toString('ascii');
      const isUstar = magic === 'ustar\0' || magic === 'ustar ';
      const headerName = decodeCString(header.subarray(0, 100));
      const headerPrefix = isUstar ? decodeCString(header.subarray(345, 500)) : '';
      const rawHeaderPath = headerPrefix.length > 0 ? `${headerPrefix}/${headerName}` : headerName;

      // Extended headers ('g', 'x', 'L') must never nest or override each other's size.
      if (typeFlag === 0x67 || typeFlag === 0x78 || typeFlag === 0x4c) {
        if (pendingPax !== undefined || pendingLongName !== undefined) {
          throw new SourceAcquisitionError(
            'ARCHIVE_INVALID',
            'Archive contains unexpected nested or mixed extended headers.',
          );
        }
        extendedHeaderCount += 1;
        if (extendedHeaderCount > MAX_EXTENDED_HEADER_COUNT) {
          throw new SourceAcquisitionError(
            'ARCHIVE_LIMIT_EXCEEDED',
            `Archive exceeds maximum extended header count (${MAX_EXTENDED_HEADER_COUNT}).`,
          );
        }

        if (typeFlag === 0x67) {
          if (sawGlobalPaxHeader) {
            throw new SourceAcquisitionError(
              'ARCHIVE_INVALID',
              'Archive contains duplicate global PAX headers.',
            );
          }
          if (tracker.rootDirectory !== undefined) {
            throw new SourceAcquisitionError(
              'ARCHIVE_INVALID',
              'Archive global PAX header must appear before repository entries.',
            );
          }
          if (headerSize === 0) {
            throw new SourceAcquisitionError(
              'ARCHIVE_INVALID',
              'Archive global PAX header cannot be empty.',
            );
          }
          if (headerSize > MAX_GLOBAL_PAX_HEADER_BYTES) {
            throw new SourceAcquisitionError(
              'ARCHIVE_LIMIT_EXCEEDED',
              `Archive global PAX header exceeds allowed size (${MAX_GLOBAL_PAX_HEADER_BYTES} bytes).`,
            );
          }
          const payload = await reader.readExact(headerSize, 'PAX global header');
          await consumePadding(headerSize, 'PAX global header');
          parseGlobalPaxHeader(payload);
          sawGlobalPaxHeader = true;
          continue;
        }

        if (typeFlag === 0x78) {
          if (headerSize > MAX_PAX_HEADER_BYTES) {
            throw new SourceAcquisitionError(
              'ARCHIVE_LIMIT_EXCEEDED',
              'Archive PAX extended header exceeds allowed size.',
            );
          }
          const payload =
            headerSize > 0
              ? await reader.readExact(headerSize, 'PAX extended header')
              : Buffer.alloc(0);
          if (headerSize > 0) {
            await consumePadding(headerSize, 'PAX extended header');
          }
          pendingPax = parsePaxHeader(payload);
          continue;
        }

        // GNU LongName ('L').
        if (headerSize === 0) {
          throw new SourceAcquisitionError(
            'ARCHIVE_INVALID',
            'Archive GNU LongName header cannot be empty.',
          );
        }
        if (headerSize > MAX_GNU_LONGNAME_BYTES) {
          throw new SourceAcquisitionError(
            'ARCHIVE_LIMIT_EXCEEDED',
            'Archive GNU LongName header exceeds allowed size.',
          );
        }
        const payload = await reader.readExact(headerSize, 'GNU LongName header');
        await consumePadding(headerSize, 'GNU LongName header');
        pendingLongName = decodeCString(payload);
        continue;
      }

      const declaredSize = pendingPax?.size ?? headerSize;
      const effectivePath = pendingPax?.path ?? pendingLongName ?? rawHeaderPath;
      pendingPax = undefined;
      pendingLongName = undefined;

      // Reject symlinks ('2'), hardlinks ('1'), devices ('3','4'), FIFO ('6'), contiguous ('7'), GNU LongLink ('K'), and unknown types.
      let entryKind: 'file' | 'dir';
      if (typeFlag === 0x30 || typeFlag === 0x00) {
        entryKind = 'file';
      } else if (typeFlag === 0x35) {
        entryKind = 'dir';
      } else if (typeFlag === 0x32) {
        throw new SourceAcquisitionError(
          'ARCHIVE_SECURITY_VIOLATION',
          'Archive contains a symbolic link entry, which is not allowed.',
        );
      } else if (typeFlag === 0x31) {
        throw new SourceAcquisitionError(
          'ARCHIVE_SECURITY_VIOLATION',
          'Archive contains a hard link entry, which is not allowed.',
        );
      } else {
        throw new SourceAcquisitionError(
          'ARCHIVE_SECURITY_VIOLATION',
          `Archive contains unsupported entry type flag "0x${typeFlag.toString(16)}".`,
        );
      }

      const registered = tracker.register(effectivePath, entryKind, limits);

      if (entryKind === 'dir') {
        if (declaredSize !== 0) {
          throw new SourceAcquisitionError(
            'ARCHIVE_INVALID',
            'Archive directory entry must have zero size.',
          );
        }
        if (registered.relativePath !== null) {
          entryCount += 1;
          directoryCount += 1;
          if (entryCount > limits.maxEntryCount) {
            throw new SourceAcquisitionError(
              'ARCHIVE_LIMIT_EXCEEDED',
              `Archive exceeds maximum entry count (${limits.maxEntryCount}).`,
            );
          }
          if (canonicalExtractRoot !== undefined) {
            await ensureSafeDirectory(canonicalExtractRoot, registered.segments);
          }
        }
        continue;
      }

      // Regular file validation and streaming read/extract.
      if (declaredSize > limits.maxFileBytes) {
        throw new SourceAcquisitionError(
          'ARCHIVE_LIMIT_EXCEEDED',
          `Archive contains a file exceeding the maximum individual file size (${limits.maxFileBytes} bytes).`,
        );
      }
      entryCount += 1;
      fileCount += 1;
      if (entryCount > limits.maxEntryCount) {
        throw new SourceAcquisitionError(
          'ARCHIVE_LIMIT_EXCEEDED',
          `Archive exceeds maximum entry count (${limits.maxEntryCount}).`,
        );
      }
      expandedBytes += declaredSize;
      if (expandedBytes > limits.maxExpandedBytes) {
        throw new SourceAcquisitionError(
          'ARCHIVE_LIMIT_EXCEEDED',
          `Archive expanded size exceeds the maximum allowed limit (${limits.maxExpandedBytes} bytes).`,
        );
      }

      if (canonicalExtractRoot === undefined) {
        let streamedBytes = 0;
        await reader.streamExact(
          declaredSize,
          async (chunk) => {
            streamedBytes += chunk.byteLength;
            if (streamedBytes > limits.maxFileBytes) {
              throw new SourceAcquisitionError(
                'ARCHIVE_LIMIT_EXCEEDED',
                `Archive file exceeded the maximum individual file size (${limits.maxFileBytes} bytes).`,
              );
            }
          },
          'regular file data',
        );
      } else {
        const parentSegments = registered.segments.slice(0, -1);
        const fileName = registered.segments[registered.segments.length - 1];
        if (fileName === undefined) {
          throw new SourceAcquisitionError(
            'ARCHIVE_INVALID',
            'Archive file entry is missing a filename.',
          );
        }
        const parentDir = await ensureSafeDirectory(canonicalExtractRoot, parentSegments);
        const destPath = path.join(parentDir, fileName);
        if (!isPathWithinRoot(canonicalExtractRoot, destPath)) {
          throw new SourceAcquisitionError(
            'ARCHIVE_SECURITY_VIOLATION',
            'Resolved archive file path escapes the temporary extraction workspace.',
          );
        }
        assertWindowsPathLength(destPath);

        const exclusiveFlags = constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY;
        let handle;
        try {
          handle = await open(destPath, exclusiveFlags, 0o600);
        } catch (error) {
          throw new SourceAcquisitionError(
            'WORKSPACE_ERROR',
            'Unable to create extracted file inside temporary workspace.',
            { cause: error },
          );
        }
        let writtenBytes = 0;
        let fileFailed = false;
        try {
          await reader.streamExact(
            declaredSize,
            async (chunk) => {
              writtenBytes += chunk.byteLength;
              if (writtenBytes > limits.maxFileBytes) {
                throw new SourceAcquisitionError(
                  'ARCHIVE_LIMIT_EXCEEDED',
                  `Archive file exceeded the maximum individual file size (${limits.maxFileBytes} bytes).`,
                );
              }
              try {
                await writeAllToHandle(handle, chunk);
              } catch (writeError) {
                throw new SourceAcquisitionError(
                  'WORKSPACE_ERROR',
                  'Unable to write extracted file inside temporary workspace.',
                  { cause: writeError },
                );
              }
            },
            'regular file data',
          );
        } catch (error) {
          fileFailed = true;
          throw error;
        } finally {
          await handle.close().catch(() => {});
          if (fileFailed) {
            await unlink(destPath).catch(() => {});
          }
        }
      }

      await consumePadding(declaredSize, 'regular file data');
    }

    if (tracker.rootDirectory === undefined) {
      throw new SourceAcquisitionError(
        'ARCHIVE_INVALID',
        'Archive is empty or missing a top-level repository directory.',
      );
    }

    return {
      rootDirectory: tracker.rootDirectory,
      entryCount,
      fileCount,
      directoryCount,
      expandedBytes,
      decompressedBytes: reader.bytesRead,
    };
  } catch (error) {
    if (error instanceof ScanCancelledError || error instanceof SourceAcquisitionError) {
      throw error;
    }
    if (signal?.aborted) {
      throw new ScanCancelledError('Repository scan was cancelled.', { cause: error });
    }
    throw new SourceAcquisitionError(
      'ARCHIVE_INVALID',
      'Downloaded repository archive is corrupted or not a valid gzip-compressed tar archive.',
      { cause: error },
    );
  } finally {
    await reader.close();
    gunzip.destroy();
    readStream.destroy();
  }
}

/**
 * Inspects a `.tar.gz` repository archive end-to-end without writing any files
 * to disk. Validates gzip integrity, tar checksums, entry types, path safety,
 * uniqueness, Windows case collisions, and configured resource limits.
 */
export async function inspectTarGzArchive(
  archivePath: string,
  limits: ArchiveSafetyLimits = DEFAULT_ARCHIVE_LIMITS,
  signal?: AbortSignal,
): Promise<ArchiveInspectionSummary> {
  return processTarGzArchive(archivePath, limits, signal, undefined);
}

/**
 * Internal extraction entry point for callers within `src/sources/github/` that
 * have already run `inspectTarGzArchive` on the same archive file.
 * Not re-exported from the public package barrel.
 */
export async function extractInspectedTarGzArchive(
  archivePath: string,
  extractRootDir: string,
  limits: ArchiveSafetyLimits = DEFAULT_ARCHIVE_LIMITS,
  signal?: AbortSignal,
): Promise<ArchiveExtractionResult> {
  let canonicalExtractRoot: string;
  try {
    await mkdir(extractRootDir, { recursive: true, mode: 0o700 });
    canonicalExtractRoot = await realpath(extractRootDir);
  } catch (error) {
    throw new SourceAcquisitionError(
      'WORKSPACE_ERROR',
      'Unable to prepare the temporary extraction workspace directory.',
      { cause: error },
    );
  }
  assertWindowsPathLength(canonicalExtractRoot);
  const summary = await processTarGzArchive(archivePath, limits, signal, canonicalExtractRoot);
  return {
    ...summary,
    extractedRootPath: canonicalExtractRoot,
  };
}

/**
 * Safely extracts a `.tar.gz` repository archive into an isolated directory
 * using end-to-end pre-inspection, defense-in-depth validation, no-symlink
 * ancestor verification, and exclusive file creation (`O_CREAT | O_EXCL`).
 */
export async function extractTarGzArchive(
  archivePath: string,
  extractRootDir: string,
  limits: ArchiveSafetyLimits = DEFAULT_ARCHIVE_LIMITS,
  signal?: AbortSignal,
): Promise<ArchiveExtractionResult> {
  // Pre-inspect end-to-end so invalid archives never leave partial extracted files.
  await inspectTarGzArchive(archivePath, limits, signal);
  return extractInspectedTarGzArchive(archivePath, extractRootDir, limits, signal);
}
