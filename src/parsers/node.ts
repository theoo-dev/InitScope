import {
  capSortedStrings,
  directoryOf,
  extractFirstRuntimeLine,
  isPlainObject,
  readOptionalString,
  sanitizeInlineText,
} from './helpers.js';
import {
  DEFAULT_PARSER_LIMITS,
  type NodeEntryPointsMetadata,
  type NodePackageManagerDeclaration,
  type NodeProjectMetadata,
  type ParserDiagnostic,
  type RuntimeDeclarationRecord,
} from './types.js';

export interface NodeManifestParseResult {
  readonly metadata: NodeProjectMetadata;
  readonly diagnostics: readonly ParserDiagnostic[];
  readonly truncated: boolean;
}

export interface RuntimeFileParseResult {
  readonly record: RuntimeDeclarationRecord;
  readonly diagnostics: readonly ParserDiagnostic[];
}

const PACKAGE_MANAGER_PATTERN = /^(npm|pnpm|yarn|bun)@(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)$/;
const NODE_LITERAL_VERSION_PATTERN = /^v?(\d+(?:\.\d+(?:\.\d+)?)?)$/;
const NODE_ALIAS_PATTERN = /^(?:lts\/(?:\*|[a-z0-9_-]+)|node|stable|current|system)$/i;

function emptyEntryPoints(): NodeEntryPointsMetadata {
  return {
    hasExports: false,
    exportKeys: [],
    binNames: [],
    hasFilesField: false,
    hasPublishConfig: false,
  };
}

function parsePackageManager(
  raw: string,
  sourcePath: string,
  diagnostics: ParserDiagnostic[],
): NodePackageManagerDeclaration {
  const match = PACKAGE_MANAGER_PATTERN.exec(raw);
  if (match?.[1] !== undefined && match[2] !== undefined) {
    const versionWithoutBuild = match[2].split('+')[0] ?? match[2];
    return {
      raw,
      name: match[1],
      version: versionWithoutBuild,
      resolved: true,
    };
  }
  diagnostics.push({
    code: 'UNSUPPORTED_SYNTAX',
    message: `Unsupported packageManager declaration "${sanitizeInlineText(raw, 64)}".`,
    source: sourcePath,
  });
  return { raw, resolved: false };
}

export function parsePackageJson(
  content: string,
  sourcePath: string,
  options: { readonly maxEntriesPerDocument?: number } = {},
): NodeManifestParseResult {
  const maxEntries = options.maxEntriesPerDocument ?? DEFAULT_PARSER_LIMITS.maxEntriesPerDocument;
  const directory = directoryOf(sourcePath);
  const id = `node:${sourcePath}`;
  const diagnostics: ParserDiagnostic[] = [];
  let truncated = false;

  const baseInvalid: NodeProjectMetadata = {
    id,
    sourcePath,
    directory,
    valid: false,
    scriptNames: [],
    entryPoints: emptyEntryPoints(),
    lockfiles: [],
    runtimeFiles: [],
  };

  let parsed: unknown;
  try {
    parsed = JSON.parse(content.startsWith('\uFEFF') ? content.slice(1) : content);
  } catch {
    diagnostics.push({
      code: 'MALFORMED_JSON',
      message: 'Unable to parse package.json as valid JSON.',
      source: sourcePath,
    });
    return { metadata: baseInvalid, diagnostics, truncated: false };
  }

  if (!isPlainObject(parsed)) {
    diagnostics.push({
      code: 'INVALID_FIELD_TYPE',
      message: 'Expected package.json root value to be a JSON object.',
      source: sourcePath,
    });
    return { metadata: baseInvalid, diagnostics, truncated: false };
  }

  const name = readOptionalString(parsed, 'name', sourcePath, diagnostics);
  const version = readOptionalString(parsed, 'version', sourcePath, diagnostics);
  const description = readOptionalString(parsed, 'description', sourcePath, diagnostics);

  let packageType: 'module' | 'commonjs' | undefined;
  if (Object.hasOwn(parsed, 'type')) {
    const rawType = parsed.type;
    if (rawType === 'module' || rawType === 'commonjs') {
      packageType = rawType;
    } else {
      diagnostics.push({
        code: 'INVALID_FIELD_TYPE',
        message: 'Expected "type" to be "module" or "commonjs".',
        source: sourcePath,
      });
    }
  }

  let isPrivate: boolean | undefined;
  if (Object.hasOwn(parsed, 'private')) {
    if (typeof parsed.private === 'boolean') {
      isPrivate = parsed.private;
    } else {
      diagnostics.push({
        code: 'INVALID_FIELD_TYPE',
        message: 'Expected "private" to be a boolean.',
        source: sourcePath,
      });
    }
  }

  let enginesNode: string | undefined;
  if (Object.hasOwn(parsed, 'engines')) {
    if (isPlainObject(parsed.engines)) {
      enginesNode = readOptionalString(
        parsed.engines,
        'node',
        sourcePath,
        diagnostics,
        'engines.node',
      );
    } else {
      diagnostics.push({
        code: 'INVALID_FIELD_TYPE',
        message: 'Expected "engines" to be an object.',
        source: sourcePath,
      });
    }
  }

  const rawPm = readOptionalString(parsed, 'packageManager', sourcePath, diagnostics);
  const packageManager =
    rawPm !== undefined ? parsePackageManager(rawPm, sourcePath, diagnostics) : undefined;

  let scriptNames: readonly string[] = [];
  if (Object.hasOwn(parsed, 'scripts')) {
    if (isPlainObject(parsed.scripts)) {
      const capped = capSortedStrings(
        Object.keys(parsed.scripts),
        maxEntries,
        'package.json script names',
        sourcePath,
        diagnostics,
      );
      scriptNames = capped.values;
      truncated = truncated || capped.truncated;
    } else {
      diagnostics.push({
        code: 'INVALID_FIELD_TYPE',
        message: 'Expected "scripts" to be an object.',
        source: sourcePath,
      });
    }
  }

  const main = readOptionalString(parsed, 'main', sourcePath, diagnostics);
  const moduleEntry = readOptionalString(parsed, 'module', sourcePath, diagnostics);
  const types =
    readOptionalString(parsed, 'types', sourcePath, diagnostics) ??
    readOptionalString(parsed, 'typings', sourcePath, diagnostics);

  let hasExports = false;
  let exportKeys: readonly string[] = [];
  if (Object.hasOwn(parsed, 'exports')) {
    const rawExports = parsed.exports;
    if (typeof rawExports === 'string') {
      hasExports = rawExports.trim().length > 0;
      exportKeys = hasExports ? ['.'] : [];
    } else if (isPlainObject(rawExports)) {
      hasExports = Object.keys(rawExports).length > 0;
      const capped = capSortedStrings(
        Object.keys(rawExports),
        maxEntries,
        'package.json exports keys',
        sourcePath,
        diagnostics,
      );
      exportKeys = capped.values;
      truncated = truncated || capped.truncated;
    } else if (Array.isArray(rawExports)) {
      hasExports = rawExports.length > 0;
    } else {
      diagnostics.push({
        code: 'INVALID_FIELD_TYPE',
        message: 'Expected "exports" to be a string, object, or array.',
        source: sourcePath,
      });
    }
  }

  let binNames: readonly string[] = [];
  if (Object.hasOwn(parsed, 'bin')) {
    const rawBin = parsed.bin;
    if (typeof rawBin === 'string' && rawBin.trim().length > 0) {
      binNames = name !== undefined ? [name] : ['default'];
    } else if (isPlainObject(rawBin)) {
      const capped = capSortedStrings(
        Object.keys(rawBin),
        maxEntries,
        'package.json bin entries',
        sourcePath,
        diagnostics,
      );
      binNames = capped.values;
      truncated = truncated || capped.truncated;
    } else if (typeof rawBin !== 'string') {
      diagnostics.push({
        code: 'INVALID_FIELD_TYPE',
        message: 'Expected "bin" to be a string or object.',
        source: sourcePath,
      });
    }
  }

  const hasFilesField =
    Object.hasOwn(parsed, 'files') && Array.isArray(parsed.files) && parsed.files.length > 0;
  const hasPublishConfig =
    Object.hasOwn(parsed, 'publishConfig') && isPlainObject(parsed.publishConfig);

  const metadata: NodeProjectMetadata = {
    id,
    sourcePath,
    directory,
    valid: true,
    ...(name !== undefined ? { name } : {}),
    ...(version !== undefined ? { version } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(packageType !== undefined ? { packageType } : {}),
    ...(isPrivate !== undefined ? { private: isPrivate } : {}),
    ...(enginesNode !== undefined ? { enginesNode } : {}),
    ...(packageManager !== undefined ? { packageManager } : {}),
    scriptNames,
    entryPoints: {
      ...(main !== undefined ? { main } : {}),
      ...(moduleEntry !== undefined ? { module: moduleEntry } : {}),
      ...(types !== undefined ? { types } : {}),
      hasExports,
      exportKeys,
      binNames,
      hasFilesField,
      hasPublishConfig,
    },
    lockfiles: [],
    runtimeFiles: [],
  };

  return { metadata, diagnostics, truncated };
}

export function parseNodeRuntimeFile(
  content: string,
  sourcePath: string,
  kind: 'nvmrc' | 'node-version',
): RuntimeFileParseResult {
  const directory = directoryOf(sourcePath);
  const diagnostics: ParserDiagnostic[] = [];
  const candidateLine = extractFirstRuntimeLine(content);

  if (candidateLine === undefined) {
    diagnostics.push({
      code: 'INVALID_RUNTIME_DECLARATION',
      message: `${kind} file does not contain a version declaration.`,
      source: sourcePath,
    });
    return {
      record: { ecosystem: 'node', kind, sourcePath, directory, raw: '', resolved: false },
      diagnostics,
    };
  }

  const raw = sanitizeInlineText(candidateLine, 64);
  const versionMatch = NODE_LITERAL_VERSION_PATTERN.exec(raw);
  if (versionMatch?.[1] !== undefined) {
    return {
      record: {
        ecosystem: 'node',
        kind,
        sourcePath,
        directory,
        raw,
        normalizedVersion: versionMatch[1],
        resolved: true,
      },
      diagnostics,
    };
  }

  if (NODE_ALIAS_PATTERN.test(raw)) {
    diagnostics.push({
      code: 'DYNAMIC_DECLARATION',
      message: `Node.js runtime alias "${raw}" cannot be resolved statically.`,
      source: sourcePath,
    });
    return {
      record: {
        ecosystem: 'node',
        kind,
        sourcePath,
        directory,
        raw,
        alias: raw,
        resolved: false,
      },
      diagnostics,
    };
  }

  diagnostics.push({
    code: 'INVALID_RUNTIME_DECLARATION',
    message: `Unrecognized Node.js runtime declaration "${raw}".`,
    source: sourcePath,
  });
  return {
    record: { ecosystem: 'node', kind, sourcePath, directory, raw, resolved: false },
    diagnostics,
  };
}
