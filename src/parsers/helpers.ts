import path from 'node:path';

import { DEFAULT_PARSER_LIMITS, type ParserDiagnostic, type ParserLimits } from './types.js';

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

export function validateParserLimits(overrides?: Partial<ParserLimits>): ParserLimits {
  const merged: ParserLimits = Object.freeze({
    maxMetadataFiles: overrides?.maxMetadataFiles ?? DEFAULT_PARSER_LIMITS.maxMetadataFiles,
    maxAggregateBytes: overrides?.maxAggregateBytes ?? DEFAULT_PARSER_LIMITS.maxAggregateBytes,
    maxFileSizeBytes: overrides?.maxFileSizeBytes ?? DEFAULT_PARSER_LIMITS.maxFileSizeBytes,
    maxMarkdownDocuments:
      overrides?.maxMarkdownDocuments ?? DEFAULT_PARSER_LIMITS.maxMarkdownDocuments,
    maxEntriesPerDocument:
      overrides?.maxEntriesPerDocument ?? DEFAULT_PARSER_LIMITS.maxEntriesPerDocument,
    maxDiagnostics: overrides?.maxDiagnostics ?? DEFAULT_PARSER_LIMITS.maxDiagnostics,
  });

  for (const [key, value] of Object.entries(merged) as Array<[keyof ParserLimits, number]>) {
    if (!Number.isInteger(value) || value < 0 || (key !== 'maxDiagnostics' && value === 0)) {
      throw new RangeError(`Invalid parser limit "${key}": ${value}.`);
    }
  }

  return merged;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function sanitizeInlineText(value: string, maxLength = 256): string {
  let cleaned = '';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      cleaned += value[i];
    } else if (code === 0x09 || code === 0x0a || code === 0x0d) {
      cleaned += ' ';
    }
  }
  const trimmed = cleaned.trim().replace(/\s+/g, ' ');
  return trimmed.length > maxLength ? `${trimmed.slice(0, maxLength - 3)}...` : trimmed;
}

const JAVA_VERSION_ENUM_PATTERN = /^(?:JavaVersion\.)?VERSION_(1_[1-9]|\d{1,2})$/;
const JAVA_LEGACY_VERSION_PATTERN = /^1\.([1-9])(?:\.\d+)*$/;
const JAVA_MAJOR_VERSION_PATTERN = /^(\d{1,2})(?:\.\d+(?:\.\d+)?)?$/;

export function normalizeJavaMajorVersion(raw: string): string | undefined {
  const trimmed = raw.trim().replace(/^['"]|['"]$/g, '');
  if (trimmed.length === 0) {
    return undefined;
  }

  const enumMatch = JAVA_VERSION_ENUM_PATTERN.exec(trimmed);
  if (enumMatch?.[1] !== undefined) {
    return enumMatch[1].startsWith('1_') ? enumMatch[1].slice(2) : enumMatch[1];
  }

  const legacyMatch = JAVA_LEGACY_VERSION_PATTERN.exec(trimmed);
  if (legacyMatch?.[1] !== undefined) {
    return legacyMatch[1];
  }

  const majorMatch = JAVA_MAJOR_VERSION_PATTERN.exec(trimmed);
  if (majorMatch?.[1] !== undefined) {
    const major = Number(majorMatch[1]);
    if (major >= 1 && major <= 99) {
      return String(major);
    }
  }

  return undefined;
}

export function createNullProtoRecord<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}

export function lineNumberAtOffset(content: string, offset: number): number {
  let line = 1;
  const limit = Math.min(offset, content.length);
  for (let i = 0; i < limit; i += 1) {
    if (content.charCodeAt(i) === 0x0a) {
      line += 1;
    }
  }
  return line;
}

export function readOptionalString(
  obj: Record<string, unknown>,
  key: string,
  sourcePath: string,
  diagnostics: ParserDiagnostic[],
  fieldLabel = key,
): string | undefined {
  if (!Object.hasOwn(obj, key)) {
    return undefined;
  }
  const value = obj[key];
  if (typeof value !== 'string') {
    diagnostics.push({
      code: 'INVALID_FIELD_TYPE',
      message: `Expected "${fieldLabel}" to be a string.`,
      source: sourcePath,
    });
    return undefined;
  }
  const sanitized = sanitizeInlineText(value);
  return sanitized.length > 0 ? sanitized : undefined;
}

export function capSortedStrings(
  values: readonly string[],
  maxEntries: number,
  label: string,
  sourcePath: string,
  diagnostics: ParserDiagnostic[],
): { readonly values: readonly string[]; readonly truncated: boolean } {
  const sanitized = values
    .map((entry) => sanitizeInlineText(entry))
    .filter((entry) => entry.length > 0);
  const sorted = [...new Set(sanitized)].sort(compareOrdinal);
  if (sorted.length > maxEntries) {
    diagnostics.push({
      code: 'LIMIT_REACHED',
      message: `Truncated ${label} to ${maxEntries} entries (found ${sorted.length}).`,
      source: sourcePath,
    });
    return { values: sorted.slice(0, maxEntries), truncated: true };
  }
  return { values: sorted, truncated: false };
}

export function extractFirstRuntimeLine(content: string): string | undefined {
  const normalized = content.startsWith('\uFEFF') ? content.slice(1) : content;
  return normalized
    .split(/\r?\n/)
    .map((line) => line.replace(/#.*$/, '').trim())
    .find((line) => line.length > 0);
}
