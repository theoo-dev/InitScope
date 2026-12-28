import path from 'node:path';

import { isValidEnvironmentVariableName } from './rules.js';
import {
  DEFAULT_ENVIRONMENT_LIMITS,
  type DynamicEnvironmentAccess,
  type DynamicEnvironmentAccessPattern,
  type EnvironmentDiagnostic,
  type EnvironmentSourceLanguage,
  type StaticEnvironmentAccessPattern,
  type StaticEnvironmentReference,
} from './types.js';

const EXTENSION_LANGUAGE_MAP: Readonly<Record<string, EnvironmentSourceLanguage>> = Object.assign(
  Object.create(null) as Record<string, EnvironmentSourceLanguage>,
  {
    '.js': 'javascript',
    '.jsx': 'javascript',
    '.mjs': 'javascript',
    '.cjs': 'javascript',
    '.ts': 'typescript',
    '.tsx': 'typescript',
    '.mts': 'typescript',
    '.cts': 'typescript',
    '.php': 'php',
    '.java': 'java',
  },
);

export function getEnvironmentSourceLanguage(
  posixPath: string,
): EnvironmentSourceLanguage | undefined {
  const ext = path.posix.extname(posixPath).toLowerCase();
  return Object.hasOwn(EXTENSION_LANGUAGE_MAP, ext) ? EXTENSION_LANGUAGE_MAP[ext] : undefined;
}

export interface SourceExtractionResult {
  readonly references: readonly StaticEnvironmentReference[];
  readonly dynamicAccesses: readonly DynamicEnvironmentAccess[];
  readonly diagnostics: readonly EnvironmentDiagnostic[];
  readonly truncated: boolean;
}

interface Collector {
  readonly sourcePath: string;
  readonly language: EnvironmentSourceLanguage;
  readonly maxReferences: number;
  readonly references: StaticEnvironmentReference[];
  readonly dynamicAccesses: DynamicEnvironmentAccess[];
  readonly diagnostics: EnvironmentDiagnostic[];
  truncated: boolean;
  totalCount: number;
}

function tryConsumeReferenceSlot(collector: Collector, line: number): boolean {
  if (collector.totalCount >= collector.maxReferences) {
    if (!collector.truncated) {
      collector.truncated = true;
      collector.diagnostics.push({
        code: 'LIMIT_REACHED',
        message: `Environment reference limit (${collector.maxReferences}) reached.`,
        file: collector.sourcePath,
        line,
      });
    }
    return false;
  }
  collector.totalCount += 1;
  return true;
}

function addStatic(
  collector: Collector,
  name: string,
  line: number,
  pattern: StaticEnvironmentAccessPattern,
): void {
  if (!tryConsumeReferenceSlot(collector, line)) {
    return;
  }
  collector.references.push({
    name,
    file: collector.sourcePath,
    line,
    language: collector.language,
    pattern,
  });
}

function addDynamic(
  collector: Collector,
  line: number,
  pattern: DynamicEnvironmentAccessPattern,
): void {
  if (!tryConsumeReferenceSlot(collector, line)) {
    return;
  }
  collector.dynamicAccesses.push({
    file: collector.sourcePath,
    line,
    language: collector.language,
    pattern,
  });
}

function isIdentStart(ch: string | undefined): boolean {
  if (ch === undefined) {
    return false;
  }
  const c = ch.charCodeAt(0);
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36;
}

function isIdentPart(ch: string | undefined): boolean {
  if (ch === undefined) {
    return false;
  }
  const c = ch.charCodeAt(0);
  return isIdentStart(ch) || (c >= 48 && c <= 57);
}

// ============================================================================
// JavaScript / TypeScript bounded iterative lexer
// ============================================================================

type JsTokenKind =
  'ident' | 'dot' | 'opt_dot' | 'lbracket' | 'rbracket' | 'lparen' | 'string' | 'other';

interface JsToken {
  readonly kind: JsTokenKind;
  readonly line: number;
  /** Populated ONLY for identifiers or static ENV_VAR_NAME_PATTERN-matching string literals. */
  readonly value?: string;
  readonly isStaticEnvName?: boolean;
}

const JS_REGEX_PRECEDING_KEYWORDS = new Set([
  'return',
  'throw',
  'case',
  'typeof',
  'void',
  'delete',
  'in',
  'instanceof',
  'of',
  'await',
  'yield',
  'else',
  'do',
  'new',
]);

function tokenizeJsTs(source: string): readonly JsToken[] {
  const tokens: JsToken[] = [];
  const templateBraceStack: number[] = [];
  let line = 1;
  let i = 0;
  let canStartRegex = true;

  const advanceLine = (ch: string | undefined): void => {
    if (ch === '\n') {
      line += 1;
    }
  };

  const scanTemplateChunk = (): void => {
    // Starts right after opening `` ` `` or closing `}` of `${...}`
    while (i < source.length) {
      const ch = source[i];
      if (ch === '\\' && i + 1 < source.length) {
        advanceLine(source[i + 1]);
        i += 2;
        continue;
      }
      if (ch === '`') {
        i += 1;
        tokens.push({ kind: 'other', line });
        canStartRegex = false;
        return;
      }
      if (ch === '$' && source[i + 1] === '{') {
        i += 2;
        templateBraceStack.push(0);
        tokens.push({ kind: 'other', line });
        canStartRegex = true;
        return;
      }
      advanceLine(ch);
      i += 1;
    }
  };

  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];

    // Whitespace
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\f' || ch === '\v') {
      advanceLine(ch);
      i += 1;
      continue;
    }

    // Line comment
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < source.length && source[i] !== '\n') {
        i += 1;
      }
      continue;
    }

    // Block comment
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        advanceLine(source[i]);
        i += 1;
      }
      if (i < source.length) {
        i += 2;
      }
      continue;
    }

    // Regex literal when expression position allows it
    if (ch === '/' && canStartRegex) {
      i += 1;
      let inClass = false;
      while (i < source.length) {
        const rCh = source[i];
        if (rCh === '\\' && i + 1 < source.length) {
          advanceLine(source[i + 1]);
          i += 2;
          continue;
        }
        if (rCh === '\n') {
          break;
        }
        if (rCh === '[') {
          inClass = true;
        } else if (rCh === ']') {
          inClass = false;
        } else if (rCh === '/' && !inClass) {
          i += 1;
          while (i < source.length && isIdentPart(source[i])) {
            i += 1;
          }
          break;
        }
        i += 1;
      }
      tokens.push({ kind: 'other', line });
      canStartRegex = false;
      continue;
    }

    // Single or double quoted string literal (retains value ONLY if valid env var name)
    if (ch === '"' || ch === "'") {
      const startLine = line;
      const quote = ch;
      i += 1;
      let raw = '';
      let escaped = false;
      let tooLong = false;
      while (i < source.length && source[i] !== quote) {
        const sCh = source[i];
        if (sCh === '\\' && i + 1 < source.length) {
          escaped = true;
          advanceLine(source[i + 1]);
          i += 2;
          continue;
        }
        if (sCh === '\n') {
          break;
        }
        if (!tooLong) {
          if (raw.length < 128) {
            raw += sCh;
          } else {
            tooLong = true;
            raw = '';
          }
        }
        i += 1;
      }
      if (i < source.length && source[i] === quote) {
        i += 1;
      }
      const isStaticEnvName = !escaped && !tooLong && isValidEnvironmentVariableName(raw);
      tokens.push({
        kind: 'string',
        line: startLine,
        ...(isStaticEnvName ? { value: raw, isStaticEnvName: true } : { isStaticEnvName: false }),
      });
      canStartRegex = false;
      continue;
    }

    // Template literal
    if (ch === '`') {
      i += 1;
      scanTemplateChunk();
      continue;
    }

    // Template expression braces
    if (ch === '{' && templateBraceStack.length > 0) {
      const top = templateBraceStack[templateBraceStack.length - 1];
      if (top !== undefined) {
        templateBraceStack[templateBraceStack.length - 1] = top + 1;
      }
      tokens.push({ kind: 'other', line });
      canStartRegex = true;
      i += 1;
      continue;
    }

    if (ch === '}' && templateBraceStack.length > 0) {
      const top = templateBraceStack[templateBraceStack.length - 1];
      if (top !== undefined && top > 0) {
        templateBraceStack[templateBraceStack.length - 1] = top - 1;
        tokens.push({ kind: 'other', line });
        canStartRegex = true;
        i += 1;
        continue;
      }
      templateBraceStack.pop();
      i += 1;
      scanTemplateChunk();
      continue;
    }

    // Identifier
    if (isIdentStart(ch)) {
      const start = i;
      const startLine = line;
      i += 1;
      while (i < source.length && isIdentPart(source[i])) {
        i += 1;
      }
      const value = source.slice(start, i);
      tokens.push({ kind: 'ident', line: startLine, value });
      canStartRegex = JS_REGEX_PRECEDING_KEYWORDS.has(value);
      continue;
    }

    // Numeric literal (skip cleanly so `1/2` isn't a regex)
    if (ch !== undefined && ch >= '0' && ch <= '9') {
      i += 1;
      while (i < source.length && (isIdentPart(source[i]) || source[i] === '.')) {
        i += 1;
      }
      tokens.push({ kind: 'other', line });
      canStartRegex = false;
      continue;
    }

    // Postfix/prefix `++` and `--` keep division out of regex-start position after `a++ / b`
    if ((ch === '+' && next === '+') || (ch === '-' && next === '-')) {
      tokens.push({ kind: 'other', line });
      i += 2;
      canStartRegex = false;
      continue;
    }

    // Optional chaining `?.` (not ternary `x?.1:2`)
    if (ch === '?' && next === '.') {
      const after = source[i + 2];
      if (after === undefined || !(after >= '0' && after <= '9')) {
        tokens.push({ kind: 'opt_dot', line });
        i += 2;
        canStartRegex = true;
        continue;
      }
    }

    if (ch === '.') {
      tokens.push({ kind: 'dot', line });
      i += 1;
      canStartRegex = true;
      continue;
    }

    if (ch === '[') {
      tokens.push({ kind: 'lbracket', line });
      i += 1;
      canStartRegex = true;
      continue;
    }

    if (ch === ']') {
      tokens.push({ kind: 'rbracket', line });
      i += 1;
      canStartRegex = false;
      continue;
    }

    if (ch === '(') {
      tokens.push({ kind: 'lparen', line });
      i += 1;
      canStartRegex = true;
      continue;
    }

    if (ch === ')') {
      tokens.push({ kind: 'other', line });
      i += 1;
      canStartRegex = false;
      continue;
    }

    tokens.push({ kind: 'other', line });
    canStartRegex = true;
    i += 1;
  }

  return tokens;
}

function recordJsBracketAccess(
  collector: Collector,
  bracketLine: number,
  keyTok: JsToken | undefined,
  closeTok: JsToken | undefined,
): void {
  if (keyTok === undefined || keyTok.kind === 'rbracket') {
    return;
  }
  if (
    keyTok.kind === 'string' &&
    keyTok.isStaticEnvName &&
    keyTok.value !== undefined &&
    closeTok?.kind === 'rbracket'
  ) {
    addStatic(collector, keyTok.value, keyTok.line, 'js_process_env_bracket');
  } else {
    addDynamic(collector, bracketLine, 'js_process_env_dynamic');
  }
}

function scanJsTs(source: string, collector: Collector): void {
  const tokens = tokenizeJsTs(source);

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok?.kind !== 'ident' || tok.value !== 'process') {
      continue;
    }

    const prev = tokens[i - 1];
    if (prev?.kind === 'dot' || prev?.kind === 'opt_dot') {
      continue;
    }

    const dot1 = tokens[i + 1];
    const envTok = tokens[i + 2];
    if (
      (dot1?.kind !== 'dot' && dot1?.kind !== 'opt_dot') ||
      envTok?.kind !== 'ident' ||
      envTok.value !== 'env'
    ) {
      continue;
    }

    const afterEnv = tokens[i + 3];
    if (afterEnv === undefined) {
      continue;
    }

    // process.env.NAME or process.env?.NAME
    if (afterEnv.kind === 'dot' || afterEnv.kind === 'opt_dot') {
      const propTok = tokens[i + 4];
      if (propTok?.kind === 'ident' && propTok.value !== undefined) {
        const afterProp = tokens[i + 5];
        if (afterProp?.kind === 'lparen') {
          continue;
        }
        if (isValidEnvironmentVariableName(propTok.value)) {
          addStatic(collector, propTok.value, propTok.line, 'js_process_env_dot');
        }
        continue;
      }
      if (afterEnv.kind === 'opt_dot' && propTok?.kind === 'lbracket') {
        recordJsBracketAccess(collector, propTok.line, tokens[i + 5], tokens[i + 6]);
      }
      continue;
    }

    // process.env["NAME"], process.env['NAME'], or process.env[dynamic]
    if (afterEnv.kind === 'lbracket') {
      recordJsBracketAccess(collector, afterEnv.line, tokens[i + 4], tokens[i + 5]);
    }
  }
}

// ============================================================================
// PHP bounded iterative lexer (scans inside <?php / <?= blocks only)
// ============================================================================

type PhpTokenKind =
  | 'ident'
  | 'var'
  | 'backslash'
  | 'ampersand'
  | 'member_op'
  | 'lparen'
  | 'rparen'
  | 'lbracket'
  | 'rbracket'
  | 'comma'
  | 'string'
  | 'other';

interface PhpToken {
  readonly kind: PhpTokenKind;
  readonly line: number;
  readonly value?: string;
  readonly isStaticEnvName?: boolean;
}

const PHP_DECLARATION_KEYWORDS = new Set([
  'function',
  'class',
  'interface',
  'trait',
  'enum',
  'const',
  'new',
]);

const PHP_EXPRESSION_KEYWORDS = new Set([
  'return',
  'echo',
  'print',
  'yield',
  'case',
  'throw',
  'and',
  'or',
  'xor',
  'else',
  'do',
  'elseif',
  'include',
  'include_once',
  'require',
  'require_once',
]);

function tokenizePhp(source: string): readonly PhpToken[] {
  const tokens: PhpToken[] = [];
  let line = 1;
  let i = 0;
  let inPhp = false;

  const advanceLine = (ch: string | undefined): void => {
    if (ch === '\n') {
      line += 1;
    }
  };

  while (i < source.length) {
    if (!inPhp) {
      const openIdx = source.indexOf('<?', i);
      if (openIdx === -1) {
        break;
      }
      for (let k = i; k < openIdx; k += 1) {
        advanceLine(source[k]);
      }
      const tag = source.slice(openIdx, openIdx + 5).toLowerCase();
      if (tag === '<?php' && (openIdx + 5 >= source.length || !isIdentPart(source[openIdx + 5]))) {
        inPhp = true;
        i = openIdx + 5;
        continue;
      }
      if (source.startsWith('<?=', openIdx)) {
        inPhp = true;
        i = openIdx + 3;
        continue;
      }
      i = openIdx + 2;
      continue;
    }

    const ch = source[i];
    const next = source[i + 1];

    // Closing PHP tag
    if (ch === '?' && next === '>') {
      inPhp = false;
      i += 2;
      tokens.push({ kind: 'other', line });
      continue;
    }

    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      advanceLine(ch);
      i += 1;
      continue;
    }

    // Line comment `//` or `#` (but NOT PHP 8 attribute `#[...]`)
    if ((ch === '/' && next === '/') || (ch === '#' && next !== '[')) {
      i += ch === '/' ? 2 : 1;
      while (i < source.length && source[i] !== '\n') {
        if (source[i] === '?' && source[i + 1] === '>') {
          break;
        }
        i += 1;
      }
      continue;
    }

    // Block comment
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        advanceLine(source[i]);
        i += 1;
      }
      if (i < source.length) {
        i += 2;
      }
      continue;
    }

    // Heredoc / Nowdoc: <<<['"]?LABEL['"]?\r?\n ... LABEL
    if (ch === '<' && source.startsWith('<<<', i)) {
      const lineEnd = source.indexOf('\n', i + 3);
      if (lineEnd !== -1) {
        const header = source.slice(i + 3, lineEnd).trim();
        const labelMatch = /^['"]?([A-Za-z_][A-Za-z0-9_]*)['"]?$/.exec(header);
        if (labelMatch?.[1] !== undefined) {
          const label = labelMatch[1];
          // Flexible PHP heredoc/nowdoc terminator must be followed by delimiter/newline/EOF
          const closePattern = new RegExp(`^[ \\t]*${label}(?=[;,)\\]\\r\\n]|$)`, 'm');
          line += 1;
          const rest = source.slice(lineEnd + 1);
          const closeMatch = closePattern.exec(rest);
          if (closeMatch === null) {
            break;
          }
          const consumed = rest.slice(0, closeMatch.index + label.length);
          for (let k = 0; k < consumed.length; k += 1) {
            advanceLine(consumed[k]);
          }
          i = lineEnd + 1 + closeMatch.index + closeMatch[0].length;
          tokens.push({ kind: 'other', line });
          continue;
        }
      }
    }

    // Single or double quoted string
    if (ch === "'" || ch === '"') {
      const startLine = line;
      const quote = ch;
      i += 1;
      let raw = '';
      let escaped = false;
      let interpolated = false;
      let tooLong = false;
      while (i < source.length && source[i] !== quote) {
        const sCh = source[i];
        if (sCh === '\\' && i + 1 < source.length) {
          escaped = true;
          advanceLine(source[i + 1]);
          i += 2;
          continue;
        }
        if (quote === '"' && sCh === '$') {
          const afterDollar = source[i + 1];
          if (isIdentStart(afterDollar) || afterDollar === '{') {
            interpolated = true;
          }
        }
        advanceLine(sCh);
        if (!tooLong) {
          if (raw.length < 128) {
            raw += sCh;
          } else {
            tooLong = true;
            raw = '';
          }
        }
        i += 1;
      }
      if (i < source.length && source[i] === quote) {
        i += 1;
      }
      const isStaticEnvName =
        !escaped && !interpolated && !tooLong && isValidEnvironmentVariableName(raw);
      tokens.push({
        kind: 'string',
        line: startLine,
        ...(isStaticEnvName ? { value: raw, isStaticEnvName: true } : { isStaticEnvName: false }),
      });
      continue;
    }

    // PHP variable `$name`
    if (ch === '$' && isIdentStart(next)) {
      const start = i;
      const startLine = line;
      i += 1;
      while (i < source.length && isIdentPart(source[i])) {
        i += 1;
      }
      const varName = source.slice(start, i);
      tokens.push({
        kind: 'var',
        line: startLine,
        ...(varName === '$_ENV' || varName === '$_SERVER' ? { value: varName } : {}),
      });
      continue;
    }

    // Identifier
    if (isIdentStart(ch)) {
      const start = i;
      const startLine = line;
      i += 1;
      while (i < source.length && isIdentPart(source[i])) {
        i += 1;
      }
      tokens.push({ kind: 'ident', line: startLine, value: source.slice(start, i) });
      continue;
    }

    if (ch === '\\') {
      tokens.push({ kind: 'backslash', line });
      i += 1;
      continue;
    }

    if (ch === '&') {
      tokens.push({ kind: 'ampersand', line });
      i += 1;
      continue;
    }

    if ((ch === '-' && next === '>') || (ch === ':' && next === ':')) {
      tokens.push({ kind: 'member_op', line });
      i += 2;
      continue;
    }

    if (ch === '?' && next === '-' && source[i + 2] === '>') {
      tokens.push({ kind: 'member_op', line });
      i += 3;
      continue;
    }

    if (ch === '(') {
      tokens.push({ kind: 'lparen', line });
      i += 1;
      continue;
    }
    if (ch === ')') {
      tokens.push({ kind: 'rparen', line });
      i += 1;
      continue;
    }
    if (ch === '[') {
      tokens.push({ kind: 'lbracket', line });
      i += 1;
      continue;
    }
    if (ch === ']') {
      tokens.push({ kind: 'rbracket', line });
      i += 1;
      continue;
    }
    if (ch === ',') {
      tokens.push({ kind: 'comma', line });
      i += 1;
      continue;
    }

    tokens.push({ kind: 'other', line });
    i += 1;
  }

  return tokens;
}

function scanPhp(source: string, collector: Collector): void {
  const tokens = tokenizePhp(source);

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok === undefined) {
      continue;
    }

    // $_ENV[...] and $_SERVER[...]
    if (tok.kind === 'var' && (tok.value === '$_ENV' || tok.value === '$_SERVER')) {
      const bracket = tokens[i + 1];
      if (bracket?.kind !== 'lbracket') {
        continue;
      }
      const keyTok = tokens[i + 2];
      const closeTok = tokens[i + 3];
      if (keyTok === undefined || keyTok.kind === 'rbracket') {
        continue;
      }
      const isEnv = tok.value === '$_ENV';
      if (
        keyTok.kind === 'string' &&
        keyTok.isStaticEnvName &&
        keyTok.value !== undefined &&
        closeTok?.kind === 'rbracket'
      ) {
        addStatic(
          collector,
          keyTok.value,
          keyTok.line,
          isEnv ? 'php_superglobal_env' : 'php_superglobal_server',
        );
      } else {
        addDynamic(
          collector,
          bracket.line,
          isEnv ? 'php_superglobal_env_dynamic' : 'php_superglobal_server_dynamic',
        );
      }
      continue;
    }

    // getenv(...) or \getenv(...)
    if (tok.kind === 'ident' && tok.value?.toLowerCase() === 'getenv') {
      const paren = tokens[i + 1];
      if (paren?.kind !== 'lparen') {
        continue;
      }
      const prev = tokens[i - 1];
      const prevPrev = prev?.kind === 'backslash' ? tokens[i - 2] : prev;
      if (prev?.kind === 'member_op' || prevPrev?.kind === 'member_op') {
        continue;
      }
      // Reject namespace-qualified calls such as `My\Namespace\getenv('FOO')`,
      // while allowing keyword-preceded global calls such as `return \getenv('FOO')`.
      if (
        prev?.kind === 'backslash' &&
        prevPrev?.kind === 'ident' &&
        prevPrev.value !== undefined &&
        !PHP_EXPRESSION_KEYWORDS.has(prevPrev.value.toLowerCase())
      ) {
        continue;
      }
      // Reject reference-returning declarations such as `function &getenv($k)`
      if (
        prev?.kind === 'ampersand' &&
        tokens[i - 2]?.kind === 'ident' &&
        tokens[i - 2]?.value?.toLowerCase() === 'function'
      ) {
        continue;
      }
      if (
        prev?.kind === 'ident' &&
        prev.value !== undefined &&
        PHP_DECLARATION_KEYWORDS.has(prev.value.toLowerCase())
      ) {
        continue;
      }

      const arg1 = tokens[i + 2];
      const afterArg1 = tokens[i + 3];
      if (arg1 === undefined || arg1.kind === 'rparen') {
        addDynamic(collector, paren.line, 'php_getenv_dynamic');
        continue;
      }
      if (
        arg1.kind === 'string' &&
        arg1.isStaticEnvName &&
        arg1.value !== undefined &&
        (afterArg1?.kind === 'rparen' || afterArg1?.kind === 'comma')
      ) {
        addStatic(collector, arg1.value, arg1.line, 'php_getenv');
      } else {
        addDynamic(collector, paren.line, 'php_getenv_dynamic');
      }
    }
  }
}

// ============================================================================
// Java bounded iterative lexer
// ============================================================================

type JavaTokenKind = 'ident' | 'dot' | 'lparen' | 'rparen' | 'string' | 'other';

interface JavaToken {
  readonly kind: JavaTokenKind;
  readonly line: number;
  readonly value?: string;
  readonly isStaticEnvName?: boolean;
}

function tokenizeJava(source: string): readonly JavaToken[] {
  const tokens: JavaToken[] = [];
  let line = 1;
  let i = 0;

  const advanceLine = (ch: string | undefined): void => {
    if (ch === '\n') {
      line += 1;
    }
  };

  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];

    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\f') {
      advanceLine(ch);
      i += 1;
      continue;
    }

    // Line comment
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < source.length && source[i] !== '\n') {
        i += 1;
      }
      continue;
    }

    // Block comment
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        advanceLine(source[i]);
        i += 1;
      }
      if (i < source.length) {
        i += 2;
      }
      continue;
    }

    // Text block """..."""
    if (source.startsWith('"""', i)) {
      i += 3;
      while (i < source.length && !source.startsWith('"""', i)) {
        if (source[i] === '\\' && i + 1 < source.length) {
          advanceLine(source[i + 1]);
          i += 2;
          continue;
        }
        advanceLine(source[i]);
        i += 1;
      }
      if (i < source.length) {
        i += 3;
      }
      tokens.push({ kind: 'other', line });
      continue;
    }

    // String literal
    if (ch === '"') {
      const startLine = line;
      i += 1;
      let raw = '';
      let escaped = false;
      let tooLong = false;
      while (i < source.length && source[i] !== '"') {
        const sCh = source[i];
        if (sCh === '\\' && i + 1 < source.length) {
          escaped = true;
          advanceLine(source[i + 1]);
          i += 2;
          continue;
        }
        if (sCh === '\n') {
          break;
        }
        if (!tooLong) {
          if (raw.length < 128) {
            raw += sCh;
          } else {
            tooLong = true;
            raw = '';
          }
        }
        i += 1;
      }
      if (i < source.length && source[i] === '"') {
        i += 1;
      }
      const isStaticEnvName = !escaped && !tooLong && isValidEnvironmentVariableName(raw);
      tokens.push({
        kind: 'string',
        line: startLine,
        ...(isStaticEnvName ? { value: raw, isStaticEnvName: true } : { isStaticEnvName: false }),
      });
      continue;
    }

    // Char literal
    if (ch === "'") {
      i += 1;
      while (i < source.length && source[i] !== "'") {
        if (source[i] === '\\' && i + 1 < source.length) {
          i += 2;
          continue;
        }
        if (source[i] === '\n') {
          break;
        }
        i += 1;
      }
      if (i < source.length && source[i] === "'") {
        i += 1;
      }
      tokens.push({ kind: 'other', line });
      continue;
    }

    if (isIdentStart(ch)) {
      const start = i;
      const startLine = line;
      i += 1;
      while (i < source.length && isIdentPart(source[i])) {
        i += 1;
      }
      tokens.push({ kind: 'ident', line: startLine, value: source.slice(start, i) });
      continue;
    }

    if (ch === '.') {
      tokens.push({ kind: 'dot', line });
      i += 1;
      continue;
    }
    if (ch === '(') {
      tokens.push({ kind: 'lparen', line });
      i += 1;
      continue;
    }
    if (ch === ')') {
      tokens.push({ kind: 'rparen', line });
      i += 1;
      continue;
    }

    tokens.push({ kind: 'other', line });
    i += 1;
  }

  return tokens;
}

function isQualifiedJavaSystem(tokens: readonly JavaToken[], systemIdx: number): boolean {
  const prev = tokens[systemIdx - 1];
  if (prev?.kind !== 'dot') {
    return prev?.kind !== 'ident' || prev.value !== 'new';
  }
  const langTok = tokens[systemIdx - 2];
  const dot2 = tokens[systemIdx - 3];
  const javaTok = tokens[systemIdx - 4];
  const beforeJava = tokens[systemIdx - 5];
  return (
    langTok?.kind === 'ident' &&
    langTok.value === 'lang' &&
    dot2?.kind === 'dot' &&
    javaTok?.kind === 'ident' &&
    javaTok.value === 'java' &&
    beforeJava?.kind !== 'dot'
  );
}

function scanJava(source: string, collector: Collector): void {
  const tokens = tokenizeJava(source);

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok?.kind !== 'ident' || tok.value !== 'System') {
      continue;
    }
    if (!isQualifiedJavaSystem(tokens, i)) {
      continue;
    }

    const dot = tokens[i + 1];
    const method = tokens[i + 2];
    const lparen = tokens[i + 3];
    if (
      dot?.kind !== 'dot' ||
      method?.kind !== 'ident' ||
      method.value !== 'getenv' ||
      lparen?.kind !== 'lparen'
    ) {
      continue;
    }

    const arg1 = tokens[i + 4];
    const close = tokens[i + 5];
    if (arg1 === undefined || arg1.kind === 'rparen') {
      addDynamic(collector, lparen.line, 'java_system_getenv_map');
      continue;
    }
    if (
      arg1.kind === 'string' &&
      arg1.isStaticEnvName &&
      arg1.value !== undefined &&
      close?.kind === 'rparen'
    ) {
      addStatic(collector, arg1.value, arg1.line, 'java_system_getenv');
    } else {
      addDynamic(collector, lparen.line, 'java_system_getenv_dynamic');
    }
  }
}

/**
 * Extracts statically recognizable and dynamic environment-variable references
 * without retaining source lines, source snippets, or dynamic expression text.
 */
export function extractEnvironmentReferences(
  content: string,
  sourcePath: string,
  language: EnvironmentSourceLanguage,
  options: { readonly maxReferences?: number } = {},
): SourceExtractionResult {
  const collector: Collector = {
    sourcePath,
    language,
    maxReferences: options.maxReferences ?? DEFAULT_ENVIRONMENT_LIMITS.maxReferences,
    references: [],
    dynamicAccesses: [],
    diagnostics: [],
    truncated: false,
    totalCount: 0,
  };

  const normalized = content.startsWith('\uFEFF') ? content.slice(1) : content;
  if (language === 'javascript' || language === 'typescript') {
    scanJsTs(normalized, collector);
  } else if (language === 'php') {
    scanPhp(normalized, collector);
  } else {
    scanJava(normalized, collector);
  }

  return {
    references: collector.references,
    dynamicAccesses: collector.dynamicAccesses,
    diagnostics: collector.diagnostics,
    truncated: collector.truncated,
  };
}
