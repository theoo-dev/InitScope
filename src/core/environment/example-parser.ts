import path from 'node:path';

import { compareOrdinal, directoryOf } from './helpers.js';
import { isValidEnvironmentVariableName } from './rules.js';
import {
  DEFAULT_ENVIRONMENT_LIMITS,
  type EnvironmentDiagnostic,
  type ExampleEnvDeclaration,
  type ExampleEnvFileKind,
  type ExampleEnvFileRecord,
} from './types.js';

const EXAMPLE_ENV_KINDS: Readonly<Record<string, ExampleEnvFileKind>> = Object.assign(
  Object.create(null) as Record<string, ExampleEnvFileKind>,
  {
    '.env.example': 'example',
    '.env.sample': 'sample',
    '.env.template': 'template',
  },
);

const EXPORT_PREFIX_PATTERN = /^export[ \t]+/;

/**
 * Matches ONLY `.env.example`, `.env.sample`, and `.env.template` (case-insensitive for Windows).
 * Actual `.env`, `.env.local`, `.env.production`, etc. always return `undefined`.
 */
export function getExampleEnvFileKind(posixPath: string): ExampleEnvFileKind | undefined {
  const baseLower = path.posix.basename(posixPath).toLowerCase();
  return Object.hasOwn(EXAMPLE_ENV_KINDS, baseLower) ? EXAMPLE_ENV_KINDS[baseLower] : undefined;
}

export function isSafeExampleEnvFilename(posixPath: string): boolean {
  return getExampleEnvFileKind(posixPath) !== undefined;
}

/**
 * Scans a quoted assignment RHS solely to determine whether a multiline quote remains open.
 * Never returns or stores any value characters.
 */
function advanceQuoteState(rhs: string, activeQuote: '"' | "'" | undefined): '"' | "'" | undefined {
  let quote = activeQuote;
  let i = 0;

  if (quote === undefined) {
    const trimmedStart = rhs.trimStart();
    if (trimmedStart.startsWith('"')) {
      quote = '"';
      i = rhs.length - trimmedStart.length + 1;
    } else if (trimmedStart.startsWith("'")) {
      quote = "'";
      i = rhs.length - trimmedStart.length + 1;
    } else {
      return undefined;
    }
  }

  while (i < rhs.length) {
    const ch = rhs[i];
    if (quote === '"' && ch === '\\' && i + 1 < rhs.length) {
      i += 2;
      continue;
    }
    if (ch === quote) {
      return undefined;
    }
    i += 1;
  }

  return quote;
}

export interface ExampleEnvParseResult {
  readonly record: ExampleEnvFileRecord;
  readonly diagnostics: readonly EnvironmentDiagnostic[];
  readonly truncated: boolean;
}

/**
 * Parses variable NAMES ONLY from `.env.example`, `.env.sample`, or `.env.template`.
 * Assignment values are discarded immediately and never stored in metadata or diagnostics.
 */
export function parseExampleEnvFile(
  content: string,
  sourcePath: string,
  options: { readonly maxDistinctVariables?: number } = {},
): ExampleEnvParseResult {
  const maxDistinctVariables =
    options.maxDistinctVariables ?? DEFAULT_ENVIRONMENT_LIMITS.maxDistinctVariables;
  const kind = getExampleEnvFileKind(sourcePath);
  if (kind === undefined) {
    throw new RangeError(
      `Refusing to parse non-example environment file: ${JSON.stringify(sourcePath)}.`,
    );
  }

  const normalized = content.startsWith('\uFEFF') ? content.slice(1) : content;
  const lines = normalized.length === 0 ? [] : normalized.split(/\r?\n/);

  const seenNames = new Set<string>();
  const duplicateNameSet = new Set<string>();
  const declarations: ExampleEnvDeclaration[] = [];
  const diagnostics: EnvironmentDiagnostic[] = [];
  let malformedLineCount = 0;
  let truncated = false;
  let limitReported = false;
  let activeQuote: '"' | "'" | undefined;
  let pendingQuoteDecl: ExampleEnvDeclaration | undefined;

  const commitDeclaration = (name: string, line: number): void => {
    if (seenNames.has(name)) {
      duplicateNameSet.add(name);
      diagnostics.push({
        code: 'DUPLICATE_EXAMPLE_VARIABLE',
        message: `Duplicate example environment declaration for "${name}".`,
        file: sourcePath,
        line,
      });
      return;
    }

    if (seenNames.size >= maxDistinctVariables) {
      truncated = true;
      if (!limitReported) {
        limitReported = true;
        diagnostics.push({
          code: 'LIMIT_REACHED',
          message: `Distinct example variable limit (${maxDistinctVariables}) reached.`,
          file: sourcePath,
          line,
        });
      }
      return;
    }

    seenNames.add(name);
    declarations.push({
      name,
      file: sourcePath,
      line,
    });
  };

  for (let idx = 0; idx < lines.length; idx += 1) {
    const lineNum = idx + 1;
    const rawLine = lines[idx] ?? '';

    if (activeQuote !== undefined) {
      activeQuote = advanceQuoteState(rawLine, activeQuote);
      if (activeQuote === undefined && pendingQuoteDecl !== undefined) {
        commitDeclaration(pendingQuoteDecl.name, pendingQuoteDecl.line);
        pendingQuoteDecl = undefined;
      }
      continue;
    }

    const trimmed = rawLine.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) {
      continue;
    }

    const withoutExport = EXPORT_PREFIX_PATTERN.test(trimmed)
      ? trimmed.replace(EXPORT_PREFIX_PATTERN, '')
      : trimmed;

    const eqIndex = withoutExport.indexOf('=');
    if (eqIndex <= 0) {
      malformedLineCount += 1;
      diagnostics.push({
        code: 'MALFORMED_EXAMPLE_LINE',
        message: 'Malformed example environment declaration (expected KEY=value syntax).',
        file: sourcePath,
        line: lineNum,
      });
      continue;
    }

    const candidateName = withoutExport.slice(0, eqIndex).trim();
    if (!isValidEnvironmentVariableName(candidateName)) {
      malformedLineCount += 1;
      diagnostics.push({
        code: 'MALFORMED_EXAMPLE_LINE',
        message: 'Invalid environment variable name in example file declaration.',
        file: sourcePath,
        line: lineNum,
      });
      continue;
    }

    const rhs = withoutExport.slice(eqIndex + 1);
    const nextQuote = advanceQuoteState(rhs, undefined);
    if (nextQuote !== undefined) {
      activeQuote = nextQuote;
      pendingQuoteDecl = { name: candidateName, file: sourcePath, line: lineNum };
      continue;
    }

    commitDeclaration(candidateName, lineNum);
  }

  if (activeQuote !== undefined) {
    malformedLineCount += 1;
    diagnostics.push({
      code: 'MALFORMED_EXAMPLE_LINE',
      message: 'Unclosed quoted value in example environment file.',
      file: sourcePath,
      line: pendingQuoteDecl?.line ?? lines.length,
    });
  }

  return {
    record: {
      file: sourcePath,
      directory: directoryOf(sourcePath),
      kind,
      variableNames: [...seenNames].sort(compareOrdinal),
      declarations,
      duplicateNames: [...duplicateNameSet].sort(compareOrdinal),
      malformedLineCount,
    },
    diagnostics,
    truncated,
  };
}
