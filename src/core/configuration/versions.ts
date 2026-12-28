export type SemverTuple = readonly [number, number, number];

export interface VersionInterval {
  readonly min: SemverTuple | null;
  readonly minInclusive: boolean;
  readonly max: SemverTuple | null;
  readonly maxInclusive: boolean;
}

export type VersionRangeSet = readonly VersionInterval[];

export type ParsedVersionConstraint =
  | {
      readonly supported: true;
      readonly normalized: string;
      readonly intervals: VersionRangeSet;
      readonly isExactSingleVersion: boolean;
    }
  | {
      readonly supported: false;
      readonly reason: string;
      readonly raw: string;
    };

const UNBOUNDED_INTERVAL: VersionInterval = Object.freeze({
  min: null,
  minInclusive: true,
  max: null,
  maxInclusive: true,
});

const EMPTY_INTERVAL: VersionInterval = Object.freeze({
  min: [1, 0, 0] as const,
  minInclusive: true,
  max: [0, 0, 0] as const,
  maxInclusive: true,
});

const NODE_PARTIAL_VERSION_PATTERN = /^[vV]?(\d+)(?:\.(\d+|\*|x|X))?(?:\.(\d+|\*|x|X))?$/i;
const PHP_PARTIAL_VERSION_PATTERN = /^(?:[vV]|php-)?(\d+)(?:\.(\d+|\*|x|X))?(?:\.(\d+|\*|x|X))?$/i;
const COMPARATOR_TOKEN_PATTERN = /^(>=|<=|>|<|==|=|\^|~)?(.+)$/;
const JAVA_ENUM_PATTERN = /^(?:JavaVersion\.)?VERSION_(1_[1-9]|\d{1,2})$/;
const JAVA_LEGACY_PATTERN = /^1\.([1-9])(?:\.\d+)*$/;
const JAVA_PLAIN_MAJOR_PATTERN = /^\d{1,2}$/;
const JAVA_CONSTRAINT_PATTERN = /^(>=|<=|>|<|=)?\s*(1\.\d+|\d{1,2})(\+)?$/;

export function compareTuple(a: SemverTuple, b: SemverTuple): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

function isEmptyInterval(interval: VersionInterval): boolean {
  if (interval.min === null || interval.max === null) {
    return false;
  }
  const cmp = compareTuple(interval.min, interval.max);
  if (cmp > 0) {
    return true;
  }
  if (cmp === 0) {
    return !(interval.minInclusive && interval.maxInclusive);
  }
  return false;
}

function intersectIntervals(a: VersionInterval, b: VersionInterval): VersionInterval {
  let min: SemverTuple | null = a.min;
  let minInclusive = a.minInclusive;
  if (b.min !== null) {
    if (min === null) {
      min = b.min;
      minInclusive = b.minInclusive;
    } else {
      const cmp = compareTuple(b.min, min);
      if (cmp > 0) {
        min = b.min;
        minInclusive = b.minInclusive;
      } else if (cmp === 0) {
        minInclusive = minInclusive && b.minInclusive;
      }
    }
  }

  let max: SemverTuple | null = a.max;
  let maxInclusive = a.maxInclusive;
  if (b.max !== null) {
    if (max === null) {
      max = b.max;
      maxInclusive = b.maxInclusive;
    } else {
      const cmp = compareTuple(b.max, max);
      if (cmp < 0) {
        max = b.max;
        maxInclusive = b.maxInclusive;
      } else if (cmp === 0) {
        maxInclusive = maxInclusive && b.maxInclusive;
      }
    }
  }

  const candidate: VersionInterval = { min, minInclusive, max, maxInclusive };
  return isEmptyInterval(candidate) ? EMPTY_INTERVAL : candidate;
}

export function rangesIntersect(a: VersionRangeSet, b: VersionRangeSet): boolean {
  for (const ia of a) {
    for (const ib of b) {
      if (!isEmptyInterval(intersectIntervals(ia, ib))) {
        return true;
      }
    }
  }
  return false;
}

interface ParsedPartial {
  readonly major: number;
  readonly minor?: number;
  readonly patch?: number;
  readonly wildcard: boolean;
}

function parsePartialVersion(raw: string, ecosystem: 'node' | 'php'): ParsedPartial | undefined {
  const trimmed = raw.trim();
  if (trimmed === '*' || trimmed.toLowerCase() === 'x') {
    return { major: 0, wildcard: true };
  }
  const pattern = ecosystem === 'php' ? PHP_PARTIAL_VERSION_PATTERN : NODE_PARTIAL_VERSION_PATTERN;
  const match = pattern.exec(trimmed);
  if (match?.[1] === undefined) {
    return undefined;
  }
  const major = Number(match[1]);
  if (!Number.isSafeInteger(major) || major < 0 || major > 9999) {
    return undefined;
  }
  const rawMinor = match[2];
  const rawPatch = match[3];
  const minorIsWild = rawMinor === undefined || rawMinor === '*' || rawMinor.toLowerCase() === 'x';
  const patchIsWild = rawPatch === undefined || rawPatch === '*' || rawPatch.toLowerCase() === 'x';

  if (minorIsWild && rawPatch !== undefined && rawPatch !== '*' && rawPatch.toLowerCase() !== 'x') {
    return undefined;
  }

  const minor = minorIsWild ? undefined : Number(rawMinor);
  const patch = patchIsWild ? undefined : Number(rawPatch);

  if (
    (minor !== undefined && (!Number.isSafeInteger(minor) || minor < 0 || minor > 9999)) ||
    (patch !== undefined && (!Number.isSafeInteger(patch) || patch < 0 || patch > 9999))
  ) {
    return undefined;
  }

  return {
    major,
    ...(minor !== undefined ? { minor } : {}),
    ...(patch !== undefined ? { patch } : {}),
    wildcard: false,
  };
}

function intervalForExactOrPartial(v: ParsedPartial): VersionInterval {
  if (v.wildcard) {
    return UNBOUNDED_INTERVAL;
  }
  if (v.minor === undefined) {
    return {
      min: [v.major, 0, 0],
      minInclusive: true,
      max: [v.major + 1, 0, 0],
      maxInclusive: false,
    };
  }
  if (v.patch === undefined) {
    return {
      min: [v.major, v.minor, 0],
      minInclusive: true,
      max: [v.major, v.minor + 1, 0],
      maxInclusive: false,
    };
  }
  return {
    min: [v.major, v.minor, v.patch],
    minInclusive: true,
    max: [v.major, v.minor, v.patch],
    maxInclusive: true,
  };
}

function intervalForCaret(v: ParsedPartial): VersionInterval {
  if (v.wildcard) {
    return UNBOUNDED_INTERVAL;
  }
  const min: SemverTuple = [v.major, v.minor ?? 0, v.patch ?? 0];
  let max: SemverTuple;
  if (v.major > 0) {
    max = [v.major + 1, 0, 0];
  } else if (v.minor !== undefined && v.minor > 0) {
    max = [0, v.minor + 1, 0];
  } else if (v.patch !== undefined) {
    max = [0, 0, v.patch + 1];
  } else if (v.minor === 0) {
    max = [0, 1, 0];
  } else {
    max = [1, 0, 0];
  }
  return { min, minInclusive: true, max, maxInclusive: false };
}

function intervalForTilde(v: ParsedPartial, ecosystem: 'node' | 'php'): VersionInterval {
  if (v.wildcard) {
    return UNBOUNDED_INTERVAL;
  }
  const min: SemverTuple = [v.major, v.minor ?? 0, v.patch ?? 0];
  let max: SemverTuple;
  if (ecosystem === 'php') {
    // Composer semantics: ~8 and ~8.1 bump major; ~8.1.2 bumps minor.
    max = v.patch !== undefined ? [v.major, (v.minor ?? 0) + 1, 0] : [v.major + 1, 0, 0];
  } else {
    // npm semantics: ~20 bumps major; ~20.11 and ~20.11.2 bump minor.
    max = v.minor !== undefined ? [v.major, v.minor + 1, 0] : [v.major + 1, 0, 0];
  }
  return { min, minInclusive: true, max, maxInclusive: false };
}

function parseSingleComparator(
  token: string,
  ecosystem: 'node' | 'php',
): VersionInterval | undefined {
  const cleaned = token.trim();
  if (cleaned.length === 0) {
    return undefined;
  }
  if (cleaned.endsWith('+') && !cleaned.startsWith('>') && !cleaned.startsWith('<')) {
    const inner = parsePartialVersion(cleaned.slice(0, -1), ecosystem);
    if (inner === undefined) {
      return undefined;
    }
    if (inner.wildcard) {
      return UNBOUNDED_INTERVAL;
    }
    return {
      min: [inner.major, inner.minor ?? 0, inner.patch ?? 0],
      minInclusive: true,
      max: null,
      maxInclusive: true,
    };
  }

  const match = COMPARATOR_TOKEN_PATTERN.exec(cleaned);
  if (match?.[2] === undefined) {
    return undefined;
  }
  const op = match[1] ?? '';
  const parsed = parsePartialVersion(match[2], ecosystem);
  if (parsed === undefined) {
    return undefined;
  }

  switch (op) {
    case '':
    case '=':
    case '==':
      return intervalForExactOrPartial(parsed);
    case '^':
      return intervalForCaret(parsed);
    case '~':
      return intervalForTilde(parsed, ecosystem);
    case '>=':
      return parsed.wildcard
        ? UNBOUNDED_INTERVAL
        : {
            min: [parsed.major, parsed.minor ?? 0, parsed.patch ?? 0],
            minInclusive: true,
            max: null,
            maxInclusive: true,
          };
    case '>':
      if (parsed.wildcard) {
        return EMPTY_INTERVAL;
      }
      if (parsed.minor === undefined) {
        return { min: [parsed.major + 1, 0, 0], minInclusive: true, max: null, maxInclusive: true };
      }
      if (parsed.patch === undefined) {
        return {
          min: [parsed.major, parsed.minor + 1, 0],
          minInclusive: true,
          max: null,
          maxInclusive: true,
        };
      }
      return {
        min: [parsed.major, parsed.minor, parsed.patch + 1],
        minInclusive: true,
        max: null,
        maxInclusive: true,
      };
    case '<=':
      if (parsed.wildcard) {
        return UNBOUNDED_INTERVAL;
      }
      if (parsed.minor === undefined) {
        return {
          min: null,
          minInclusive: true,
          max: [parsed.major + 1, 0, 0],
          maxInclusive: false,
        };
      }
      if (parsed.patch === undefined) {
        return {
          min: null,
          minInclusive: true,
          max: [parsed.major, parsed.minor + 1, 0],
          maxInclusive: false,
        };
      }
      return {
        min: null,
        minInclusive: true,
        max: [parsed.major, parsed.minor, parsed.patch],
        maxInclusive: true,
      };
    case '<':
      return parsed.wildcard
        ? EMPTY_INTERVAL
        : {
            min: null,
            minInclusive: true,
            max: [parsed.major, parsed.minor ?? 0, parsed.patch ?? 0],
            maxInclusive: false,
          };
    default:
      return undefined;
  }
}

function tokenizeAndClause(clause: string): readonly string[] {
  const normalized = clause
    .replace(/\s*,\s*/g, ' ')
    .replace(/(>=|<=|>|<|==|=|\^|~)\s+/g, '$1')
    .trim();
  if (normalized.length === 0) {
    return [];
  }
  return normalized.split(/\s+/);
}

function parseSemverConstraint(raw: string, ecosystem: 'node' | 'php'): ParsedVersionConstraint {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 128) {
    return { supported: false, reason: 'empty_or_oversized', raw };
  }

  if (
    trimmed.includes('!=') ||
    trimmed.includes('@') ||
    /\bdev-/i.test(trimmed) ||
    /-dev\b/i.test(trimmed) ||
    /-(?:alpha|beta|rc|pre)\b/i.test(trimmed)
  ) {
    return { supported: false, reason: 'unsupported_constraint_modifier', raw: trimmed };
  }

  const branchSeparator = ecosystem === 'php' ? /\|\||\s*\|\s*/ : /\|\|/;
  const rawBranches = trimmed.split(branchSeparator);
  const intervals: VersionInterval[] = [];

  for (const rawBranch of rawBranches) {
    const branch = rawBranch.trim();
    if (branch.length === 0) {
      return { supported: false, reason: 'empty_union_branch', raw: trimmed };
    }

    // Check hyphen range: e.g. "18 - 20" or "8.1.0 - 8.3.0"
    const hyphenParts = branch.split(/\s+-\s+/);
    if (hyphenParts.length === 2 && hyphenParts[0] !== undefined && hyphenParts[1] !== undefined) {
      const left = parsePartialVersion(hyphenParts[0], ecosystem);
      const right = parsePartialVersion(hyphenParts[1], ecosystem);
      if (left === undefined || right === undefined) {
        return { supported: false, reason: 'invalid_hyphen_range', raw: trimmed };
      }
      const lower = left.wildcard
        ? UNBOUNDED_INTERVAL
        : {
            min: [left.major, left.minor ?? 0, left.patch ?? 0] as SemverTuple,
            minInclusive: true,
            max: null,
            maxInclusive: true,
          };
      const upper = right.wildcard
        ? UNBOUNDED_INTERVAL
        : right.minor === undefined
          ? {
              min: null,
              minInclusive: true,
              max: [right.major + 1, 0, 0] as SemverTuple,
              maxInclusive: false,
            }
          : right.patch === undefined
            ? {
                min: null,
                minInclusive: true,
                max: [right.major, right.minor + 1, 0] as SemverTuple,
                maxInclusive: false,
              }
            : {
                min: null,
                minInclusive: true,
                max: [right.major, right.minor, right.patch] as SemverTuple,
                maxInclusive: true,
              };
      const combined = intersectIntervals(lower, upper);
      if (!isEmptyInterval(combined)) {
        intervals.push(combined);
      }
      continue;
    }

    const tokens = tokenizeAndClause(branch);
    if (tokens.length === 0) {
      return { supported: false, reason: 'empty_clause', raw: trimmed };
    }

    let current: VersionInterval = UNBOUNDED_INTERVAL;
    for (const token of tokens) {
      const parsed = parseSingleComparator(token, ecosystem);
      if (parsed === undefined) {
        return { supported: false, reason: 'unrecognized_version_syntax', raw: trimmed };
      }
      current = intersectIntervals(current, parsed);
    }

    if (!isEmptyInterval(current)) {
      intervals.push(current);
    }
  }

  if (intervals.length === 0) {
    return { supported: false, reason: 'empty_version_range', raw: trimmed };
  }

  const single = intervals[0];
  const isExactSingleVersion =
    intervals.length === 1 &&
    single !== undefined &&
    single.min !== null &&
    single.max !== null &&
    single.minInclusive &&
    single.maxInclusive &&
    compareTuple(single.min, single.max) === 0;

  return {
    supported: true,
    normalized: trimmed.replace(/\s+/g, ' '),
    intervals,
    isExactSingleVersion,
  };
}

export function parseNodeConstraint(raw: string): ParsedVersionConstraint {
  return parseSemverConstraint(raw, 'node');
}

export function parsePhpConstraint(raw: string): ParsedVersionConstraint {
  return parseSemverConstraint(raw, 'php');
}

function normalizeJavaMajor(raw: string): number | undefined {
  const cleaned = raw.trim().replace(/^['"]|['"]$/g, '');
  const enumMatch = JAVA_ENUM_PATTERN.exec(cleaned);
  if (enumMatch?.[1] !== undefined) {
    const val = enumMatch[1].startsWith('1_') ? enumMatch[1].slice(2) : enumMatch[1];
    return Number(val);
  }
  const legacyMatch = JAVA_LEGACY_PATTERN.exec(cleaned);
  if (legacyMatch?.[1] !== undefined) {
    return Number(legacyMatch[1]);
  }
  if (JAVA_PLAIN_MAJOR_PATTERN.test(cleaned)) {
    const num = Number(cleaned);
    if (num >= 1 && num <= 99) {
      return num;
    }
  }
  return undefined;
}

export function parseJavaConstraint(raw: string): ParsedVersionConstraint {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 64) {
    return { supported: false, reason: 'empty_or_oversized', raw };
  }

  const enumMajor = normalizeJavaMajor(trimmed);
  if (enumMajor !== undefined) {
    return {
      supported: true,
      normalized: String(enumMajor),
      intervals: [
        {
          min: [enumMajor, 0, 0],
          minInclusive: true,
          max: [enumMajor + 1, 0, 0],
          maxInclusive: false,
        },
      ],
      isExactSingleVersion: false,
    };
  }

  const match = JAVA_CONSTRAINT_PATTERN.exec(trimmed);
  if (match?.[2] === undefined) {
    return { supported: false, reason: 'unrecognized_java_version', raw: trimmed };
  }

  const op = match[1] ?? '';
  const major = normalizeJavaMajor(match[2]);
  const plus = match[3] === '+';
  if (major === undefined) {
    return { supported: false, reason: 'invalid_java_major', raw: trimmed };
  }

  if (plus || op === '>=') {
    return {
      supported: true,
      normalized: `>=${major}`,
      intervals: [{ min: [major, 0, 0], minInclusive: true, max: null, maxInclusive: true }],
      isExactSingleVersion: false,
    };
  }
  if (op === '>') {
    return {
      supported: true,
      normalized: `>=${major + 1}`,
      intervals: [{ min: [major + 1, 0, 0], minInclusive: true, max: null, maxInclusive: true }],
      isExactSingleVersion: false,
    };
  }
  if (op === '<=') {
    return {
      supported: true,
      normalized: `<=${major}`,
      intervals: [{ min: null, minInclusive: true, max: [major + 1, 0, 0], maxInclusive: false }],
      isExactSingleVersion: false,
    };
  }
  if (op === '<') {
    return {
      supported: true,
      normalized: `<${major}`,
      intervals: [{ min: null, minInclusive: true, max: [major, 0, 0], maxInclusive: false }],
      isExactSingleVersion: false,
    };
  }

  return {
    supported: true,
    normalized: String(major),
    intervals: [
      { min: [major, 0, 0], minInclusive: true, max: [major + 1, 0, 0], maxInclusive: false },
    ],
    isExactSingleVersion: false,
  };
}
