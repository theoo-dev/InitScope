import {
  capSortedStrings,
  directoryOf,
  normalizeJavaMajorVersion,
  sanitizeInlineText,
} from './helpers.js';
import {
  DEFAULT_PARSER_LIMITS,
  type JavaDeclarationKind,
  type JavaGradleProjectMetadata,
  type JavaVersionDeclaration,
  type ParserDiagnostic,
} from './types.js';

export interface GradleBuildParseResult {
  readonly metadata: JavaGradleProjectMetadata;
  readonly diagnostics: readonly ParserDiagnostic[];
  readonly truncated: boolean;
}

const JAVA_LANG_VERSION_ARG =
  'JavaLanguageVersion\\.of\\([^)\\r\\n]*(?:\\([^)\\r\\n]*\\)[^)\\r\\n]*)*\\)';
const LANGUAGE_VERSION_PATTERN = new RegExp(
  `\\blanguageVersion(?:\\.set\\(\\s*(${JAVA_LANG_VERSION_ARG}|[^)\\r\\n]+)\\s*\\)|\\s*=\\s*(${JAVA_LANG_VERSION_ARG}|[^\\r\\n;}]+))`,
  'g',
);

interface StrippedGradleSource {
  readonly code: string;
  readonly stringSpans: ReadonlyArray<readonly [number, number]>;
}

function isInsideStringSpan(
  index: number,
  spans: ReadonlyArray<readonly [number, number]>,
): boolean {
  let lo = 0;
  let hi = spans.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const span = spans[mid];
    if (span === undefined) {
      return false;
    }
    if (index < span[0]) {
      hi = mid - 1;
    } else if (index >= span[1]) {
      lo = mid + 1;
    } else {
      return true;
    }
  }
  return false;
}

function stripCommentsPreserveStrings(source: string): StrippedGradleSource {
  let out = '';
  const stringSpans: Array<readonly [number, number]> = [];
  let spanStart: number | undefined;
  let i = 0;
  let quote: '"' | "'" | undefined;
  let tripleQuote: '"""' | "'''" | undefined;
  let blockCommentDepth = 0;

  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];

    if (blockCommentDepth > 0) {
      if (ch === '/' && next === '*') {
        blockCommentDepth += 1;
        i += 2;
        continue;
      }
      if (ch === '*' && next === '/') {
        blockCommentDepth -= 1;
        i += 2;
        if (blockCommentDepth === 0) {
          out += ' ';
        }
        continue;
      }
      if (ch === '\n') {
        out += '\n';
      }
      i += 1;
      continue;
    }

    if (tripleQuote !== undefined) {
      if (source.startsWith(tripleQuote, i)) {
        out += tripleQuote;
        i += 3;
        if (spanStart !== undefined) {
          stringSpans.push([spanStart, out.length]);
          spanStart = undefined;
        }
        tripleQuote = undefined;
        continue;
      }
      out += ch;
      if (ch === '\\' && next !== undefined && tripleQuote === "'''") {
        out += next;
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }

    if (quote !== undefined) {
      out += ch;
      if (ch === '\\' && next !== undefined) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === quote) {
        if (spanStart !== undefined) {
          stringSpans.push([spanStart, out.length]);
          spanStart = undefined;
        }
        quote = undefined;
      }
      i += 1;
      continue;
    }

    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') {
        i += 1;
      }
      continue;
    }

    if (ch === '/' && next === '*') {
      blockCommentDepth = 1;
      i += 2;
      continue;
    }

    if (source.startsWith('"""', i)) {
      tripleQuote = '"""';
      spanStart = out.length;
      out += '"""';
      i += 3;
      continue;
    }

    if (source.startsWith("'''", i)) {
      tripleQuote = "'''";
      spanStart = out.length;
      out += "'''";
      i += 3;
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      spanStart = out.length;
    }
    out += ch;
    i += 1;
  }

  if (spanStart !== undefined) {
    stringSpans.push([spanStart, out.length]);
  }

  return { code: out, stringSpans };
}

function recordDeclaration(
  declarations: JavaVersionDeclaration[],
  diagnostics: ParserDiagnostic[],
  sourcePath: string,
  kind: JavaDeclarationKind,
  rawExpression: string,
): void {
  const raw = sanitizeInlineText(rawExpression, 128);
  if (raw.length === 0) {
    return;
  }

  const languageVersionOf = /^JavaLanguageVersion\.of\(\s*(.+?)\s*\)$/.exec(raw);
  const inner = languageVersionOf?.[1] ?? raw;
  const normalized = normalizeJavaMajorVersion(inner);
  if (normalized !== undefined) {
    declarations.push({ kind, raw, normalizedVersion: normalized, resolved: true });
    return;
  }

  diagnostics.push({
    code: 'DYNAMIC_DECLARATION',
    message: `Unable to statically resolve Gradle Java declaration "${raw}".`,
    source: sourcePath,
  });
  declarations.push({ kind, raw, resolved: false });
}

export function parseGradleBuild(
  content: string,
  sourcePath: string,
  dsl: 'groovy' | 'kotlin',
  options: { readonly maxEntriesPerDocument?: number } = {},
): GradleBuildParseResult {
  const maxEntries = options.maxEntriesPerDocument ?? DEFAULT_PARSER_LIMITS.maxEntriesPerDocument;
  const directory = directoryOf(sourcePath);
  const id = `gradle:${sourcePath}`;
  const diagnostics: ParserDiagnostic[] = [];
  let truncated = false;

  const { code: stripped, stringSpans } = stripCommentsPreserveStrings(
    content.startsWith('\uFEFF') ? content.slice(1) : content,
  );

  const pluginSet = new Set<string>();
  const pluginsBlockRegex = /\bplugins\s*\{([\s\S]*?)\}/g;
  for (const blockMatch of stripped.matchAll(pluginsBlockRegex)) {
    const blockStart = blockMatch.index ?? 0;
    if (isInsideStringSpan(blockStart, stringSpans)) {
      continue;
    }
    const body = blockMatch[1] ?? '';
    const bodyOffset = blockStart + blockMatch[0].indexOf('{') + 1;
    for (const idMatch of body.matchAll(
      /\bid\s*(?:\(\s*['"]([^'"]+)['"]\s*\)|['"]([^'"]+)['"])/g,
    )) {
      if (isInsideStringSpan(bodyOffset + (idMatch.index ?? 0), stringSpans)) {
        continue;
      }
      const pluginId = idMatch[1] ?? idMatch[2];
      if (pluginId !== undefined && pluginId.length > 0) {
        pluginSet.add(pluginId);
      }
    }
    for (const bareMatch of body.matchAll(
      /^\s*(?:`(java-library|java|application)`|(java-library|java|application))\s*$/gm,
    )) {
      if (isInsideStringSpan(bodyOffset + (bareMatch.index ?? 0), stringSpans)) {
        continue;
      }
      const pluginId = bareMatch[1] ?? bareMatch[2];
      if (pluginId !== undefined) {
        pluginSet.add(pluginId);
      }
    }
  }

  // Also detect Groovy `apply plugin: '...'` and Kotlin `apply(plugin = "...")`
  for (const applyMatch of stripped.matchAll(/\bapply\s+plugin\s*:\s*['"]([^'"]+)['"]/g)) {
    if (isInsideStringSpan(applyMatch.index ?? 0, stringSpans)) {
      continue;
    }
    const pluginId = applyMatch[1];
    if (pluginId !== undefined && pluginId.length > 0) {
      pluginSet.add(pluginId);
    }
  }
  for (const applyMatch of stripped.matchAll(
    /\bapply\s*\(\s*plugin\s*=\s*['"]([^'"]+)['"]\s*\)/g,
  )) {
    if (isInsideStringSpan(applyMatch.index ?? 0, stringSpans)) {
      continue;
    }
    const pluginId = applyMatch[1];
    if (pluginId !== undefined && pluginId.length > 0) {
      pluginSet.add(pluginId);
    }
  }

  const cappedPlugins = capSortedStrings(
    [...pluginSet],
    maxEntries,
    'Gradle plugins',
    sourcePath,
    diagnostics,
  );
  const plugins = cappedPlugins.values;
  truncated = truncated || cappedPlugins.truncated;

  const javaDeclarations: JavaVersionDeclaration[] = [];

  for (const m of stripped.matchAll(/\bsourceCompatibility\s*=\s*([^\r\n;}]+)/g)) {
    if (m[1] !== undefined && !isInsideStringSpan(m.index ?? 0, stringSpans)) {
      recordDeclaration(
        javaDeclarations,
        diagnostics,
        sourcePath,
        'gradle_source_compatibility',
        m[1],
      );
    }
  }

  for (const m of stripped.matchAll(/\btargetCompatibility\s*=\s*([^\r\n;}]+)/g)) {
    if (m[1] !== undefined && !isInsideStringSpan(m.index ?? 0, stringSpans)) {
      recordDeclaration(
        javaDeclarations,
        diagnostics,
        sourcePath,
        'gradle_target_compatibility',
        m[1],
      );
    }
  }

  for (const m of stripped.matchAll(
    /\boptions\.release(?:\.set\(\s*([^)\r\n]+?)\s*\)|\s*=\s*([^\r\n;}]+))/g,
  )) {
    const expr = m[1] ?? m[2];
    if (expr !== undefined && !isInsideStringSpan(m.index ?? 0, stringSpans)) {
      recordDeclaration(javaDeclarations, diagnostics, sourcePath, 'gradle_compiler_release', expr);
    }
  }

  for (const m of stripped.matchAll(LANGUAGE_VERSION_PATTERN)) {
    const expr = m[1] ?? m[2];
    if (expr !== undefined && !isInsideStringSpan(m.index ?? 0, stringSpans)) {
      recordDeclaration(
        javaDeclarations,
        diagnostics,
        sourcePath,
        'gradle_toolchain_language_version',
        expr,
      );
    }
  }

  let cappedDeclarations: readonly JavaVersionDeclaration[] = javaDeclarations;
  if (javaDeclarations.length > maxEntries) {
    diagnostics.push({
      code: 'LIMIT_REACHED',
      message: `Truncated Gradle Java declarations to ${maxEntries} entries (found ${javaDeclarations.length}).`,
      source: sourcePath,
    });
    cappedDeclarations = javaDeclarations.slice(0, maxEntries);
    truncated = true;
  }

  return {
    metadata: {
      id,
      sourcePath,
      directory,
      dsl,
      valid: true,
      plugins,
      javaDeclarations: cappedDeclarations,
    },
    diagnostics,
    truncated,
  };
}
