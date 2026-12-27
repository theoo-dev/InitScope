import {
  capSortedStrings,
  directoryOf,
  extractFirstRuntimeLine,
  isPlainObject,
  readOptionalString,
  sanitizeInlineText,
} from './helpers.js';
import type { RuntimeFileParseResult } from './node.js';
import { DEFAULT_PARSER_LIMITS, type ParserDiagnostic, type PhpProjectMetadata } from './types.js';

export interface PhpManifestParseResult {
  readonly metadata: PhpProjectMetadata;
  readonly diagnostics: readonly ParserDiagnostic[];
  readonly truncated: boolean;
}

const PHP_LITERAL_VERSION_PATTERN = /^(?:php-)?(\d+\.\d+(?:\.\d+)?)$/i;

export function parseComposerJson(
  content: string,
  sourcePath: string,
  options: { readonly maxEntriesPerDocument?: number } = {},
): PhpManifestParseResult {
  const maxEntries = options.maxEntriesPerDocument ?? DEFAULT_PARSER_LIMITS.maxEntriesPerDocument;
  const directory = directoryOf(sourcePath);
  const id = `php:${sourcePath}`;
  const diagnostics: ParserDiagnostic[] = [];
  let truncated = false;

  const baseInvalid: PhpProjectMetadata = {
    id,
    sourcePath,
    directory,
    valid: false,
    scriptNames: [],
    autoloadNamespaces: [],
    hasBin: false,
    runtimeFiles: [],
  };

  let parsed: unknown;
  try {
    parsed = JSON.parse(content.startsWith('\uFEFF') ? content.slice(1) : content);
  } catch {
    diagnostics.push({
      code: 'MALFORMED_JSON',
      message: 'Unable to parse composer.json as valid JSON.',
      source: sourcePath,
    });
    return { metadata: baseInvalid, diagnostics, truncated: false };
  }

  if (!isPlainObject(parsed)) {
    diagnostics.push({
      code: 'INVALID_FIELD_TYPE',
      message: 'Expected composer.json root value to be a JSON object.',
      source: sourcePath,
    });
    return { metadata: baseInvalid, diagnostics, truncated: false };
  }

  const name = readOptionalString(parsed, 'name', sourcePath, diagnostics);
  const packageType = readOptionalString(parsed, 'type', sourcePath, diagnostics);
  const description = readOptionalString(parsed, 'description', sourcePath, diagnostics);

  let requirePhp: string | undefined;
  if (Object.hasOwn(parsed, 'require')) {
    if (isPlainObject(parsed.require)) {
      requirePhp = readOptionalString(
        parsed.require,
        'php',
        sourcePath,
        diagnostics,
        'require.php',
      );
    } else {
      diagnostics.push({
        code: 'INVALID_FIELD_TYPE',
        message: 'Expected "require" to be an object.',
        source: sourcePath,
      });
    }
  }

  let platformPhp: string | undefined;
  if (Object.hasOwn(parsed, 'config')) {
    if (isPlainObject(parsed.config)) {
      if (Object.hasOwn(parsed.config, 'platform')) {
        if (isPlainObject(parsed.config.platform)) {
          platformPhp = readOptionalString(
            parsed.config.platform,
            'php',
            sourcePath,
            diagnostics,
            'config.platform.php',
          );
        } else {
          diagnostics.push({
            code: 'INVALID_FIELD_TYPE',
            message: 'Expected "config.platform" to be an object.',
            source: sourcePath,
          });
        }
      }
    } else {
      diagnostics.push({
        code: 'INVALID_FIELD_TYPE',
        message: 'Expected "config" to be an object.',
        source: sourcePath,
      });
    }
  }

  let scriptNames: readonly string[] = [];
  if (Object.hasOwn(parsed, 'scripts')) {
    if (isPlainObject(parsed.scripts)) {
      const capped = capSortedStrings(
        Object.keys(parsed.scripts),
        maxEntries,
        'composer.json script names',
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

  const rawNamespaces: string[] = [];
  if (Object.hasOwn(parsed, 'autoload')) {
    if (isPlainObject(parsed.autoload)) {
      for (const section of ['psr-4', 'psr-0']) {
        if (Object.hasOwn(parsed.autoload, section)) {
          if (isPlainObject(parsed.autoload[section])) {
            rawNamespaces.push(...Object.keys(parsed.autoload[section]));
          } else {
            diagnostics.push({
              code: 'INVALID_FIELD_TYPE',
              message: `Expected "autoload.${section}" to be an object.`,
              source: sourcePath,
            });
          }
        }
      }
    } else {
      diagnostics.push({
        code: 'INVALID_FIELD_TYPE',
        message: 'Expected "autoload" to be an object.',
        source: sourcePath,
      });
    }
  }
  const cappedNamespaces = capSortedStrings(
    rawNamespaces,
    maxEntries,
    'composer.json autoload namespaces',
    sourcePath,
    diagnostics,
  );
  const autoloadNamespaces = cappedNamespaces.values;
  truncated = truncated || cappedNamespaces.truncated;

  let hasBin = false;
  if (Object.hasOwn(parsed, 'bin')) {
    if (Array.isArray(parsed.bin)) {
      hasBin = parsed.bin.length > 0;
    } else {
      diagnostics.push({
        code: 'INVALID_FIELD_TYPE',
        message: 'Expected "bin" to be an array.',
        source: sourcePath,
      });
    }
  }

  return {
    metadata: {
      id,
      sourcePath,
      directory,
      valid: true,
      ...(name !== undefined ? { name } : {}),
      ...(packageType !== undefined ? { packageType } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(requirePhp !== undefined ? { requirePhp } : {}),
      ...(platformPhp !== undefined ? { platformPhp } : {}),
      scriptNames,
      autoloadNamespaces,
      hasBin,
      runtimeFiles: [],
    },
    diagnostics,
    truncated,
  };
}

export function parsePhpRuntimeFile(content: string, sourcePath: string): RuntimeFileParseResult {
  const directory = directoryOf(sourcePath);
  const diagnostics: ParserDiagnostic[] = [];
  const candidateLine = extractFirstRuntimeLine(content);

  if (candidateLine === undefined) {
    diagnostics.push({
      code: 'INVALID_RUNTIME_DECLARATION',
      message: '.php-version file does not contain a version declaration.',
      source: sourcePath,
    });
    return {
      record: {
        ecosystem: 'php',
        kind: 'php-version',
        sourcePath,
        directory,
        raw: '',
        resolved: false,
      },
      diagnostics,
    };
  }

  const raw = sanitizeInlineText(candidateLine, 64);
  const match = PHP_LITERAL_VERSION_PATTERN.exec(raw);
  if (match?.[1] !== undefined) {
    return {
      record: {
        ecosystem: 'php',
        kind: 'php-version',
        sourcePath,
        directory,
        raw,
        normalizedVersion: match[1],
        resolved: true,
      },
      diagnostics,
    };
  }

  diagnostics.push({
    code: 'INVALID_RUNTIME_DECLARATION',
    message: `Unrecognized PHP runtime declaration "${raw}".`,
    source: sourcePath,
  });
  return {
    record: {
      ecosystem: 'php',
      kind: 'php-version',
      sourcePath,
      directory,
      raw,
      resolved: false,
    },
    diagnostics,
  };
}
