import path from 'node:path';

import {
  directoryOf,
  isActualSensitiveEnvPath,
  resolveRelativeRepoPath,
  truncateText,
} from './helpers.js';
import type {
  DocumentationDiagnostic,
  DocumentedCommandSource,
  DocumentedCommandUncertaintyReason,
  DocumentRuntimeRole,
  ExtractedDocumentCommand,
  ExtractedDocumentRuntimeMention,
  ExtractedFileReference,
  ExtractedInstallCommand,
} from './types.js';

const MAX_COMMAND_LINE_LENGTH = 2048;
const MAX_INLINE_SPAN_LENGTH = 512;
const MAX_LINK_TARGET_LENGTH = 1024;

const SHELL_FENCE_LANGUAGES: ReadonlySet<string> = new Set([
  'sh',
  'bash',
  'shell',
  'zsh',
  'fish',
  'powershell',
  'pwsh',
  'ps1',
  'cmd',
  'bat',
  'dos',
  'console',
  'terminal',
  'shell-session',
  'shellsession',
]);

const PNPM_BUILTIN_COMMANDS: ReadonlySet<string> = new Set([
  'install',
  'i',
  'it',
  'install-test',
  'add',
  'remove',
  'rm',
  'r',
  'uninstall',
  'un',
  'update',
  'up',
  'dlx',
  'exec',
  'create',
  'init',
  'publish',
  'pack',
  'login',
  'logout',
  'config',
  'c',
  'env',
  'store',
  'audit',
  'outdated',
  'list',
  'ls',
  'why',
  'link',
  'ln',
  'unlink',
  'prune',
  'rebuild',
  'rb',
  'fetch',
  'patch',
  'patch-commit',
  'approve-builds',
  'setup',
  'self-update',
  'help',
  'server',
  'import',
  'deploy',
  'licenses',
  'root',
  'bin',
  'doctor',
  'version',
  'restart',
  'stop',
  'tst',
]);

const YARN_BUILTIN_COMMANDS: ReadonlySet<string> = new Set([
  'install',
  'add',
  'remove',
  'up',
  'upgrade',
  'upgrade-interactive',
  'dlx',
  'exec',
  'create',
  'init',
  'publish',
  'pack',
  'login',
  'logout',
  'config',
  'cache',
  'audit',
  'info',
  'list',
  'ls',
  'why',
  'link',
  'unlink',
  'set',
  'version',
  'help',
  'node',
  'bin',
  'npm',
  'plugin',
  'constraints',
  'dedupe',
  'explain',
  'patch',
  'patch-commit',
  'rebuild',
  'stage',
  'unplug',
  'check',
  'global',
  'import',
  'licenses',
  'outdated',
  'owner',
  'policies',
  'tag',
  'team',
  'versions',
  'restart',
  'stop',
  'autoclean',
]);

const NPM_IGNORED_SUBCOMMANDS: ReadonlySet<string> = new Set([
  'install',
  'i',
  'ci',
  'add',
  'uninstall',
  'remove',
  'rm',
  'update',
  'up',
  'audit',
  'outdated',
  'init',
  'publish',
  'pack',
  'version',
  'link',
  'unlink',
  'ls',
  'list',
  'login',
  'logout',
  'config',
  'cache',
  'exec',
  'help',
  'doctor',
  'fund',
  'dedupe',
  'prune',
  'rebuild',
  'view',
  'info',
  'whoami',
  'why',
  'explain',
]);

const COMPOSER_BUILTIN_COMMANDS: ReadonlySet<string> = new Set([
  'about',
  'archive',
  'audit',
  'browse',
  'bump',
  'cc',
  'check-platform-reqs',
  'clear-cache',
  'clearcache',
  'completion',
  'config',
  'create-project',
  'depends',
  'diagnose',
  'dump-autoload',
  'dumpautoload',
  'exec',
  'fund',
  'global',
  'help',
  'home',
  'i',
  'info',
  'init',
  'install',
  'licenses',
  'list',
  'outdated',
  'prohibits',
  'reinstall',
  'remove',
  'require',
  'search',
  'self-update',
  'selfupdate',
  'show',
  'status',
  'suggests',
  'u',
  'update',
  'upgrade',
  'validate',
  'why',
  'why-not',
]);

const MAVEN_LIFECYCLE_OR_COMMON_GOALS: ReadonlySet<string> = new Set([
  'validate',
  'initialize',
  'generate-sources',
  'process-sources',
  'generate-resources',
  'process-resources',
  'compile',
  'process-classes',
  'generate-test-sources',
  'process-test-sources',
  'generate-test-resources',
  'process-test-resources',
  'test-compile',
  'process-test-classes',
  'test',
  'prepare-package',
  'package',
  'pre-integration-test',
  'integration-test',
  'post-integration-test',
  'verify',
  'install',
  'deploy',
  'clean',
  'pre-clean',
  'post-clean',
  'site',
  'pre-site',
  'post-site',
  'site-deploy',
]);

const MAVEN_PLUGIN_GOAL_PATTERN = /^[A-Za-z0-9_.-]+:[A-Za-z0-9_.-]+$/;
const GRADLE_TASK_PATTERN = /^:?[A-Za-z][A-Za-z0-9:_-]*$/;
const SCRIPT_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9:._@/-]*$/;
const INFO_HELP_FLAGS: ReadonlySet<string> = new Set([
  '-v',
  '--version',
  '-version',
  '-h',
  '--help',
]);

const NPM_WORKSPACE_FLAGS: ReadonlySet<string> = new Set([
  '-w',
  '--workspace',
  '--workspaces',
  '--prefix',
  '-C',
]);
const NPM_WORKSPACE_SHORT_PREFIXES: readonly string[] = ['-w', '-C'];

const PNPM_WORKSPACE_FLAGS: ReadonlySet<string> = new Set([
  '--filter',
  '-F',
  '-C',
  '--dir',
  '-r',
  '--recursive',
  '-w',
  '--workspace-root',
]);
const PNPM_WORKSPACE_SHORT_PREFIXES: readonly string[] = ['-F', '-C'];

const YARN_WORKSPACE_FLAGS: ReadonlySet<string> = new Set(['--cwd']);
const YARN_WORKSPACE_SHORT_PREFIXES: readonly string[] = [];

const COMPOSER_PATH_FLAGS: ReadonlySet<string> = new Set(['-d', '--working-dir']);
const COMPOSER_PATH_SHORT_PREFIXES: readonly string[] = ['-d'];

const MAVEN_PATH_FLAGS: ReadonlySet<string> = new Set(['-f', '--file', '-pl', '--projects']);
const MAVEN_PATH_SHORT_PREFIXES: readonly string[] = ['-f', '-pl'];
const MAVEN_FAIL_MODE_FLAGS: ReadonlySet<string> = new Set(['-ff', '-fae', '-fn']);
const MAVEN_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '-P',
  '--activate-profiles',
  '-s',
  '--settings',
  '-gs',
  '--global-settings',
  '-T',
  '--threads',
  '-l',
  '--log-file',
  '-t',
  '--toolchains',
  '-gt',
  '--global-toolchains',
  '-rf',
  '--resume-from',
]);

const GRADLE_PATH_FLAGS: ReadonlySet<string> = new Set([
  '-p',
  '--project-dir',
  '-b',
  '--build-file',
  '-c',
  '--settings-file',
]);
const GRADLE_PATH_SHORT_PREFIXES: readonly string[] = ['-p', '-b', '-c'];
const GRADLE_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '-P',
  '--project-prop',
  '-D',
  '--system-prop',
  '--tests',
  '-I',
  '--init-script',
  '-g',
  '--gradle-user-home',
  '--console',
  '--warning-mode',
  '--max-workers',
  '--priority',
]);

const RECOGNIZED_SETUP_FILENAMES: ReadonlySet<string> = new Set([
  '.env.example',
  '.env.sample',
  '.env.template',
  'package.json',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'composer.json',
  'composer.lock',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'settings.gradle',
  'settings.gradle.kts',
  'tsconfig.json',
  '.nvmrc',
  '.node-version',
  '.php-version',
  'contributing',
  'contributing.md',
  'contributing.markdown',
  'readme',
  'readme.md',
  'readme.markdown',
  'initscope.config.json',
  'mvnw',
  'mvnw.cmd',
  'gradlew',
  'gradlew.bat',
  'maven-wrapper.properties',
  'gradle-wrapper.properties',
  'makefile',
  'dockerfile',
  'docker-compose.yml',
  'docker-compose.yaml',
  'compose.yml',
  'compose.yaml',
]);

const RECOGNIZED_LINK_EXTENSIONS: ReadonlySet<string> = new Set([
  '.md',
  '.markdown',
  '.json',
  '.jsonc',
  '.yaml',
  '.yml',
  '.toml',
  '.ini',
  '.xml',
  '.properties',
  '.gradle',
  '.kts',
  '.example',
  '.sample',
  '.template',
  '.sh',
  '.cmd',
  '.bat',
  '.ps1',
  '.conf',
  '.cfg',
  '.config',
  '.lock',
]);

const INLINE_PATH_CHARS_PATTERN = /^[A-Za-z0-9._\\/@-]+$/;
const SHELL_CHAIN_PATTERN = /&&|\|\||[;|`]|(?:\$\()/;
const VARIABLE_EXPANSION_PATTERN = /\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|%[A-Za-z_][A-Za-z0-9_]*%/;
const PLACEHOLDER_PATTERN = /<[A-Za-z0-9_.-]+>/;
const POWERSHELL_PROMPT_PATTERN = /^PS(?:\s+[A-Za-z]:\\[^>]*)?>\s+/;

export interface ExtractDocumentationOptions {
  readonly maxCommands?: number;
  readonly maxInstallCommands?: number;
  readonly maxRuntimeMentions?: number;
  readonly maxFileReferences?: number;
}

export interface DocumentExtractionResult {
  readonly commands: readonly ExtractedDocumentCommand[];
  readonly installCommands: readonly ExtractedInstallCommand[];
  readonly runtimeMentions: readonly ExtractedDocumentRuntimeMention[];
  readonly fileReferences: readonly ExtractedFileReference[];
  readonly diagnostics: readonly DocumentationDiagnostic[];
  readonly commandsTruncated: boolean;
  readonly installCommandsTruncated: boolean;
  readonly runtimeMentionsTruncated: boolean;
  readonly fileReferencesTruncated: boolean;
  readonly hasUnclosedCodeFence: boolean;
}

interface ParsedFence {
  readonly char: '`' | '~';
  readonly length: number;
  readonly language: string;
}

function parseOpeningFence(line: string): ParsedFence | undefined {
  let indent = 0;
  while (indent < line.length && line[indent] === ' ') {
    indent += 1;
  }
  if (indent > 3 || indent >= line.length) {
    return undefined;
  }
  const ch = line[indent];
  if (ch !== '`' && ch !== '~') {
    return undefined;
  }
  let pos = indent;
  while (pos < line.length && line[pos] === ch) {
    pos += 1;
  }
  const length = pos - indent;
  if (length < 3) {
    return undefined;
  }
  const info = line.slice(pos).trim();
  if (ch === '`' && info.includes('`')) {
    return undefined;
  }
  const firstToken = info.split(/\s+/)[0] ?? '';
  return {
    char: ch,
    length,
    language: firstToken.toLowerCase(),
  };
}

function isClosingFence(line: string, fence: ParsedFence): boolean {
  let indent = 0;
  while (indent < line.length && line[indent] === ' ') {
    indent += 1;
  }
  if (indent > 3 || indent >= line.length || line[indent] !== fence.char) {
    return false;
  }
  let pos = indent;
  while (pos < line.length && line[pos] === fence.char) {
    pos += 1;
  }
  if (pos - indent < fence.length) {
    return false;
  }
  while (pos < line.length) {
    if (line[pos] !== ' ' && line[pos] !== '\t') {
      return false;
    }
    pos += 1;
  }
  return true;
}

function stripSinglePrompt(line: string, allowAnglePrompt: boolean): string {
  const trimmed = line.trim();
  if (trimmed.startsWith('$ ')) {
    return trimmed.slice(2).trim();
  }
  if (trimmed.startsWith('PS>') || trimmed.startsWith('PS ')) {
    const psMatch = POWERSHELL_PROMPT_PATTERN.exec(trimmed);
    if (psMatch !== null) {
      return trimmed.slice(psMatch[0].length).trim();
    }
  }
  if (allowAnglePrompt && trimmed.startsWith('> ')) {
    return trimmed.slice(2).trim();
  }
  return trimmed;
}

function tokenizeSimple(line: string): readonly string[] | undefined {
  const tokens: string[] = [];
  let i = 0;
  while (i < line.length) {
    while (i < line.length && (line[i] === ' ' || line[i] === '\t')) {
      i += 1;
    }
    if (i >= line.length) {
      break;
    }
    const ch = line[i];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      let token = '';
      let closed = false;
      while (i < line.length) {
        if (line[i] === '\\' && quote === '"' && i + 1 < line.length) {
          token += line[i + 1];
          i += 2;
          continue;
        }
        if (line[i] === quote) {
          i += 1;
          closed = true;
          break;
        }
        token += line[i];
        i += 1;
      }
      if (!closed) {
        return undefined;
      }
      tokens.push(token);
      continue;
    }
    let token = '';
    while (i < line.length && line[i] !== ' ' && line[i] !== '\t') {
      token += line[i];
      i += 1;
    }
    tokens.push(token);
  }
  return tokens;
}

function normalizeFlagName(token: string): string {
  const eqIdx = token.indexOf('=');
  const raw = eqIdx >= 0 ? token.slice(0, eqIdx) : token;
  // Preserve case for single-letter short flags (e.g. Gradle -P vs -p, pnpm -F vs -f, -C vs -c).
  if (raw.length === 2 && raw[0] === '-') {
    return raw;
  }
  return raw.toLowerCase();
}

function hasAnyFlag(
  tokens: readonly string[],
  flags: ReadonlySet<string>,
  attachedShortPrefixes: readonly string[] = [],
  excludedTokens?: ReadonlySet<string>,
): boolean {
  for (const token of tokens) {
    if (token === '--') {
      break;
    }
    if (!token.startsWith('-')) {
      continue;
    }
    if (excludedTokens !== undefined && excludedTokens.has(token.toLowerCase())) {
      continue;
    }
    if (flags.has(normalizeFlagName(token))) {
      return true;
    }
    for (const prefix of attachedShortPrefixes) {
      if (token.length > prefix.length && token.startsWith(prefix)) {
        return true;
      }
    }
  }
  return false;
}

function detectLineUncertainty(line: string): DocumentedCommandUncertaintyReason | undefined {
  if (VARIABLE_EXPANSION_PATTERN.test(line)) {
    return 'variable_reference';
  }
  if (SHELL_CHAIN_PATTERN.test(line) || PLACEHOLDER_PATTERN.test(line)) {
    return 'unsupported_syntax';
  }
  return undefined;
}

interface CommandCandidate {
  readonly family: ExtractedDocumentCommand['family'];
  readonly runner: ExtractedDocumentCommand['runner'];
  readonly kind: ExtractedDocumentCommand['kind'];
  readonly target?: string;
  readonly isWrapper?: boolean;
  readonly supported: boolean;
  readonly uncertainReason?: DocumentedCommandUncertaintyReason;
}

interface RunnerPrefix {
  readonly family: ExtractedDocumentCommand['family'];
  readonly runner: ExtractedDocumentCommand['runner'];
  readonly isWrapper?: boolean;
  readonly wrapperTarget?: string;
  readonly argStartIndex: number;
}

function identifyRunnerPrefix(tokens: readonly string[]): RunnerPrefix | undefined {
  const first = tokens[0];
  if (first === undefined) {
    return undefined;
  }
  const firstLower = first.toLowerCase();

  if (firstLower === 'npm' || firstLower === 'pnpm' || firstLower === 'yarn') {
    return { family: 'node', runner: firstLower, argStartIndex: 1 };
  }
  if (firstLower === 'composer' || firstLower === 'composer.phar') {
    return { family: 'composer', runner: 'composer', argStartIndex: 1 };
  }
  if (firstLower === 'php' && tokens[1]?.toLowerCase() === 'composer.phar') {
    return { family: 'composer', runner: 'composer', argStartIndex: 2 };
  }
  if (firstLower === 'mvn') {
    return { family: 'maven', runner: 'mvn', isWrapper: false, argStartIndex: 1 };
  }
  if (
    firstLower === './mvnw' ||
    firstLower === 'mvnw' ||
    firstLower === '.\\mvnw' ||
    firstLower === './mvnw.cmd' ||
    firstLower === '.\\mvnw.cmd' ||
    firstLower === 'mvnw.cmd'
  ) {
    const wrapperTarget = firstLower.endsWith('.cmd') ? 'mvnw.cmd' : 'mvnw';
    return { family: 'maven', runner: 'mvnw', isWrapper: true, wrapperTarget, argStartIndex: 1 };
  }
  if (firstLower === 'gradle') {
    return { family: 'gradle', runner: 'gradle', isWrapper: false, argStartIndex: 1 };
  }
  if (
    firstLower === './gradlew' ||
    firstLower === 'gradlew' ||
    firstLower === '.\\gradlew' ||
    firstLower === './gradlew.bat' ||
    firstLower === '.\\gradlew.bat' ||
    firstLower === 'gradlew.bat'
  ) {
    const wrapperTarget = firstLower.endsWith('.bat') ? 'gradlew.bat' : 'gradlew';
    return {
      family: 'gradle',
      runner: 'gradlew',
      isWrapper: true,
      wrapperTarget,
      argStartIndex: 1,
    };
  }
  return undefined;
}

function makeUncertain(
  prefix: RunnerPrefix,
  reason: DocumentedCommandUncertaintyReason,
): CommandCandidate {
  const kind: ExtractedDocumentCommand['kind'] =
    prefix.family === 'node'
      ? 'package_script'
      : prefix.family === 'composer'
        ? 'composer_script'
        : 'build_entry';
  return {
    family: prefix.family,
    runner: prefix.runner,
    kind,
    ...(prefix.wrapperTarget !== undefined ? { target: prefix.wrapperTarget } : {}),
    ...(prefix.isWrapper !== undefined ? { isWrapper: prefix.isWrapper } : {}),
    supported: false,
    uncertainReason: reason,
  };
}

function isHelpOrVersionOnly(args: readonly string[]): boolean {
  return args.length === 1 && args[0] !== undefined && INFO_HELP_FLAGS.has(args[0].toLowerCase());
}

function parseExplicitScriptArg(
  prefix: RunnerPrefix,
  kind: 'package_script' | 'composer_script',
  script: string | undefined,
): CommandCandidate {
  if (script === undefined || script.startsWith('-') || !SCRIPT_NAME_PATTERN.test(script)) {
    return makeUncertain(prefix, 'unsupported_syntax');
  }
  return {
    family: prefix.family,
    runner: prefix.runner,
    kind,
    target: script,
    supported: true,
  };
}

function parseNodeCommand(
  prefix: RunnerPrefix,
  args: readonly string[],
): CommandCandidate | undefined {
  if (args.length === 0 || isHelpOrVersionOnly(args)) {
    return undefined;
  }

  const firstArg = args[0];
  if (firstArg === undefined) {
    return undefined;
  }
  const firstLower = firstArg.toLowerCase();

  if (prefix.runner === 'npm') {
    if (firstLower === 'start' || NPM_IGNORED_SUBCOMMANDS.has(firstLower)) {
      return undefined;
    }
    if (hasAnyFlag(args, NPM_WORKSPACE_FLAGS, NPM_WORKSPACE_SHORT_PREFIXES)) {
      return makeUncertain(prefix, 'custom_workspace_or_path_flag');
    }
    if (firstLower === 'run' || firstLower === 'run-script') {
      return parseExplicitScriptArg(prefix, 'package_script', args[1]);
    }
    if (firstLower === 'test' || firstLower === 't') {
      return {
        family: 'node',
        runner: 'npm',
        kind: 'package_script',
        target: 'test',
        supported: true,
      };
    }
    return undefined;
  }

  if (prefix.runner === 'pnpm') {
    if (firstLower === 'start' || PNPM_BUILTIN_COMMANDS.has(firstLower)) {
      return undefined;
    }
    if (hasAnyFlag(args, PNPM_WORKSPACE_FLAGS, PNPM_WORKSPACE_SHORT_PREFIXES)) {
      return makeUncertain(prefix, 'custom_workspace_or_path_flag');
    }
    if (firstLower === 'run' || firstLower === 'run-script') {
      return parseExplicitScriptArg(prefix, 'package_script', args[1]);
    }
    if (firstLower === 'test' || firstLower === 't') {
      return {
        family: 'node',
        runner: 'pnpm',
        kind: 'package_script',
        target: 'test',
        supported: true,
      };
    }
    if (firstArg.startsWith('-')) {
      return undefined;
    }
    return parseExplicitScriptArg(prefix, 'package_script', firstArg);
  }

  // yarn
  if (firstLower === 'workspace' || firstLower === 'workspaces') {
    return makeUncertain(prefix, 'custom_workspace_or_path_flag');
  }
  if (firstLower === 'start' || YARN_BUILTIN_COMMANDS.has(firstLower)) {
    return undefined;
  }
  if (hasAnyFlag(args, YARN_WORKSPACE_FLAGS, YARN_WORKSPACE_SHORT_PREFIXES)) {
    return makeUncertain(prefix, 'custom_workspace_or_path_flag');
  }
  if (firstLower === 'run') {
    return parseExplicitScriptArg(prefix, 'package_script', args[1]);
  }
  if (firstArg.startsWith('-')) {
    return undefined;
  }
  return parseExplicitScriptArg(prefix, 'package_script', firstArg);
}

function parseComposerCommand(
  prefix: RunnerPrefix,
  args: readonly string[],
): CommandCandidate | undefined {
  if (args.length === 0 || isHelpOrVersionOnly(args)) {
    return undefined;
  }

  if (hasAnyFlag(args, COMPOSER_PATH_FLAGS, COMPOSER_PATH_SHORT_PREFIXES)) {
    return makeUncertain(prefix, 'custom_workspace_or_path_flag');
  }

  const firstArg = args[0];
  if (firstArg === undefined || firstArg.startsWith('-')) {
    return undefined;
  }
  const firstLower = firstArg.toLowerCase();

  if (firstLower === 'run-script' || firstLower === 'run') {
    return parseExplicitScriptArg(prefix, 'composer_script', args[1]);
  }

  if (COMPOSER_BUILTIN_COMMANDS.has(firstLower)) {
    return undefined;
  }

  return parseExplicitScriptArg(prefix, 'composer_script', firstArg);
}

function parseBuildEntryCommand(
  prefix: RunnerPrefix,
  args: readonly string[],
  pathFlags: ReadonlySet<string>,
  pathShortPrefixes: readonly string[],
  valueFlags: ReadonlySet<string>,
  isValidTarget: (arg: string) => boolean,
  excludedPathTokens?: ReadonlySet<string>,
): CommandCandidate | undefined {
  if (args.length === 0 || isHelpOrVersionOnly(args)) {
    return undefined;
  }

  if (hasAnyFlag(args, pathFlags, pathShortPrefixes, excludedPathTokens)) {
    return makeUncertain(prefix, 'custom_workspace_or_path_flag');
  }

  let hasRecognizedTarget = false;
  let afterDoubleDash = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === undefined) {
      continue;
    }
    if (!afterDoubleDash && arg === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && arg.startsWith('-')) {
      if (!arg.includes('=') && valueFlags.has(normalizeFlagName(arg))) {
        i += 1;
      }
      continue;
    }
    if (isValidTarget(arg)) {
      hasRecognizedTarget = true;
    } else {
      return makeUncertain(prefix, 'unsupported_syntax');
    }
  }

  if (!hasRecognizedTarget) {
    return undefined;
  }

  return {
    family: prefix.family,
    runner: prefix.runner,
    kind: 'build_entry',
    ...(prefix.wrapperTarget !== undefined ? { target: prefix.wrapperTarget } : {}),
    isWrapper: prefix.isWrapper === true,
    supported: true,
  };
}

function parseMavenCommand(
  prefix: RunnerPrefix,
  args: readonly string[],
): CommandCandidate | undefined {
  return parseBuildEntryCommand(
    prefix,
    args,
    MAVEN_PATH_FLAGS,
    MAVEN_PATH_SHORT_PREFIXES,
    MAVEN_VALUE_FLAGS,
    (arg) =>
      MAVEN_LIFECYCLE_OR_COMMON_GOALS.has(arg.toLowerCase()) || MAVEN_PLUGIN_GOAL_PATTERN.test(arg),
    MAVEN_FAIL_MODE_FLAGS,
  );
}

function parseGradleCommand(
  prefix: RunnerPrefix,
  args: readonly string[],
): CommandCandidate | undefined {
  return parseBuildEntryCommand(
    prefix,
    args,
    GRADLE_PATH_FLAGS,
    GRADLE_PATH_SHORT_PREFIXES,
    GRADLE_VALUE_FLAGS,
    (arg) => GRADLE_TASK_PATTERN.test(arg),
  );
}

function parseSupportedCommandLine(
  rawLine: string,
  source: DocumentedCommandSource,
): CommandCandidate | undefined {
  if (rawLine.length > MAX_COMMAND_LINE_LENGTH) {
    return undefined;
  }

  const stripped = stripSinglePrompt(rawLine, source === 'code_fence');
  if (
    stripped.length === 0 ||
    stripped.startsWith('#') ||
    stripped.startsWith('//') ||
    stripped.startsWith('::') ||
    /^rem\s+/i.test(stripped)
  ) {
    return undefined;
  }

  // First check raw line tokens safely before rejecting shell chaining so supported families surface DOC005.
  const firstSegment = stripped.split(/&&|\|\||[;|]/)[0]?.trim() ?? '';
  const initialTokens = firstSegment.split(/\s+/).filter((t) => t.length > 0);
  const preliminaryPrefix = identifyRunnerPrefix(initialTokens);
  if (preliminaryPrefix === undefined) {
    return undefined;
  }

  const uncertainty = detectLineUncertainty(stripped);
  if (uncertainty !== undefined) {
    // Allow explicit help/version queries only when no chaining/variables exist.
    return makeUncertain(preliminaryPrefix, uncertainty);
  }

  const tokens = tokenizeSimple(stripped);
  if (tokens === undefined) {
    return makeUncertain(preliminaryPrefix, 'unsupported_syntax');
  }

  const prefix = identifyRunnerPrefix(tokens);
  if (prefix === undefined) {
    return undefined;
  }

  const args = tokens.slice(prefix.argStartIndex);
  switch (prefix.family) {
    case 'node':
      return parseNodeCommand(prefix, args);
    case 'composer':
      return parseComposerCommand(prefix, args);
    case 'maven':
      return parseMavenCommand(prefix, args);
    case 'gradle':
      return parseGradleCommand(prefix, args);
  }
}

function isRecognizedInlineFileReference(text: string): boolean {
  if (text.length === 0 || text.length > MAX_INLINE_SPAN_LENGTH) {
    return false;
  }
  if (!INLINE_PATH_CHARS_PATTERN.test(text)) {
    return false;
  }
  const normalized = text.replace(/\\/g, '/');
  const baseLower = path.posix.basename(normalized).toLowerCase();
  return RECOGNIZED_SETUP_FILENAMES.has(baseLower);
}

function isRecognizedMarkdownLinkTarget(resolvedPath: string): boolean {
  const baseLower = path.posix.basename(resolvedPath).toLowerCase();
  if (RECOGNIZED_SETUP_FILENAMES.has(baseLower)) {
    return true;
  }
  const ext = path.posix.extname(baseLower);
  return RECOGNIZED_LINK_EXTENSIONS.has(ext);
}

interface InlineScanResult {
  readonly codeSpans: readonly string[];
  readonly linkTargets: readonly string[];
}

/**
 * Linear-time scanner over a single non-fence Markdown line extracting inline backtick spans
 * and non-image Markdown link targets without nested regex backtracking.
 */
function scanInlineElements(line: string): InlineScanResult {
  const codeSpans: string[] = [];
  const linkTargets: string[] = [];

  let i = 0;
  const len = line.length;

  while (i < len) {
    const ch = line[i];

    if (ch === '\\' && i + 1 < len) {
      i += 2;
      continue;
    }

    // Inline code span
    if (ch === '`') {
      let tickLen = 0;
      while (i + tickLen < len && line[i + tickLen] === '`') {
        tickLen += 1;
      }
      const contentStart = i + tickLen;
      let cursor = contentStart;
      let foundClose = false;
      while (cursor < len) {
        if (line[cursor] === '`') {
          let closeLen = 0;
          while (cursor + closeLen < len && line[cursor + closeLen] === '`') {
            closeLen += 1;
          }
          if (closeLen === tickLen) {
            const span = line.slice(contentStart, cursor).trim();
            if (span.length > 0 && span.length <= MAX_INLINE_SPAN_LENGTH) {
              codeSpans.push(span);
            }
            i = cursor + closeLen;
            foundClose = true;
            break;
          }
          cursor += closeLen;
          continue;
        }
        cursor += 1;
      }
      if (!foundClose) {
        i = contentStart;
      }
      continue;
    }

    // Markdown link [label](target), skipping images ![label](target)
    if (ch === '[' && (i === 0 || line[i - 1] !== '!')) {
      let depth = 1;
      let cursor = i + 1;
      while (cursor < len && depth > 0) {
        if (line[cursor] === '\\' && cursor + 1 < len) {
          cursor += 2;
          continue;
        }
        if (line[cursor] === '[') {
          depth += 1;
        } else if (line[cursor] === ']') {
          depth -= 1;
        }
        cursor += 1;
      }
      if (depth === 0 && cursor < len && line[cursor] === '(') {
        const targetStart = cursor + 1;
        let parenDepth = 1;
        let tCursor = targetStart;
        while (tCursor < len && parenDepth > 0) {
          if (line[tCursor] === '\\' && tCursor + 1 < len) {
            tCursor += 2;
            continue;
          }
          if (line[tCursor] === '(') {
            parenDepth += 1;
          } else if (line[tCursor] === ')') {
            parenDepth -= 1;
          }
          tCursor += 1;
        }
        if (parenDepth === 0) {
          const target = line.slice(targetStart, tCursor - 1).trim();
          if (target.length > 0 && target.length <= MAX_LINK_TARGET_LENGTH) {
            linkTargets.push(target);
          }
          i = tCursor;
          continue;
        }
      }
    }

    i += 1;
  }

  return { codeSpans, linkTargets };
}

const INSTALL_EXCLUDED_FLAGS: ReadonlySet<string> = new Set([
  '-w',
  '--workspace',
  '--workspaces',
  '--workspace-root',
  '--prefix',
  '-C',
  '--cwd',
  '--filter',
  '-F',
  '--dir',
  '-r',
  '--recursive',
]);
const INSTALL_EXCLUDED_SHORT_PREFIXES: readonly string[] = ['-C', '-F', '-w'];

function parseInstallCommandLine(
  rawLine: string,
  source: DocumentedCommandSource,
):
  | { readonly manager: ExtractedInstallCommand['manager']; readonly supported: boolean }
  | undefined {
  if (rawLine.length > MAX_COMMAND_LINE_LENGTH) {
    return undefined;
  }
  const stripped = stripSinglePrompt(rawLine, source === 'code_fence');
  if (
    stripped.length === 0 ||
    stripped.startsWith('#') ||
    stripped.startsWith('//') ||
    stripped.startsWith('::') ||
    /^rem\s+/i.test(stripped) ||
    SHELL_CHAIN_PATTERN.test(stripped) ||
    VARIABLE_EXPANSION_PATTERN.test(stripped)
  ) {
    return undefined;
  }
  const tokens = tokenizeSimple(stripped);
  if (tokens === undefined || tokens.length === 0) {
    return undefined;
  }
  const first = tokens[0]?.toLowerCase();
  if (first !== 'npm' && first !== 'pnpm' && first !== 'yarn' && first !== 'bun') {
    return undefined;
  }
  const args = tokens.slice(1);
  if (hasAnyFlag(args, INSTALL_EXCLUDED_FLAGS, INSTALL_EXCLUDED_SHORT_PREFIXES)) {
    return undefined;
  }
  const sub = args[0]?.toLowerCase();
  // Require bare `yarn` only inside shell fences, or explicit install/i/ci subcommand.
  if (first === 'yarn' && sub === undefined) {
    return source === 'code_fence' ? { manager: 'yarn', supported: true } : undefined;
  }
  if (first === 'npm') {
    if (sub !== 'install' && sub !== 'i' && sub !== 'ci') {
      return undefined;
    }
  } else if (sub !== 'install' && sub !== 'i') {
    return undefined;
  }
  // Ignore package-add invocations like `npm install express` (only flags after subcommand allowed).
  for (let i = 1; i < args.length; i += 1) {
    const arg = args[i];
    if (arg !== undefined && !arg.startsWith('-')) {
      return undefined;
    }
  }
  return {
    manager: first,
    supported: first !== 'bun',
  };
}

const NODE_DUAL_VERSION_PATTERN =
  /\bNode(?:\.js|JS)\s+(?:version\s+)?v?(\d+(?:\.\d+(?:\.\d+)?)?(?:\.x|\.\*)?)\s+(?:or|and|\/)\s+v?(\d+(?:\.\d+(?:\.\d+)?)?(?:\.x|\.\*)?)(?![\w-]|\.\d)/gi;
const NODE_SINGLE_VERSION_PATTERN =
  /\b(?:Node\.js|NodeJS)\s+(?:version\s+)?((?:>=|<=|>|<|\^|~)\s*v?\d+(?:\.\d+(?:\.\d+)?)?|v?\d+(?:\.\d+(?:\.\d+)?)?(?:\.x|\.\*|\+)?)(\s+(?:or\s+(?:higher|later|newer|above)|and\s+(?:above|higher|later|newer)))?(?![\w-]|\.\d)/gi;
const NODE_SHORT_VERSION_PATTERN =
  /\bNode\s+(?:version\s+)?((?:>=|<=|>|<|\^|~)\s*v?\d+(?:\.\d+(?:\.\d+)?)?|v\d+(?:\.\d+(?:\.\d+)?)?|\d{2}(?:\.\d+(?:\.\d+)?)?(?:\.x|\.\*|\+)?)(\s+(?:or\s+(?:higher|later|newer|above)|and\s+(?:above|higher|later|newer)))?(?![\w-]|\.\d)/gi;
const PHP_VERSION_MENTION_PATTERN =
  /\bPHP\s+(?:version\s+)?((?:>=|<=|>|<|\^|~)\s*\d+\.\d+(?:\.\d+)?|\d+\.\d+(?:\.\d+)?(?:\.x|\.\*|\+)?)(\s+(?:or\s+(?:higher|later|newer|above)|and\s+(?:above|higher|later|newer)))?(?![\w-]|\.\d)/gi;
const JAVA_VERSION_MENTION_PATTERN =
  /\b(?:Java|JDK|OpenJDK)\s+(?:version\s+)?((?:>=|<=|>|<)\s*(?:1\.\d+|\d{1,2})|(?:1\.\d+|\d{1,2})\+?)(\s+(?:or\s+(?:higher|later|newer|above)|and\s+(?:above|higher|later|newer)))?(?![\w-]|\.\d)/gi;
const JAVA_BUILD_JDK_BEFORE_PATTERN =
  /\b(?:(?:build(?:s|ing)?|built)\s+(?:with|using|on)|build(?:ing)?\s+requires?|compil(?:e[sd]?|ing)\s+(?:with|using|on)|(?:maven|gradle|build|compiler)\s+toolchain|toolchain)(?::\s*|\s+)(?:(?:the|a|an)\s+)?(?:version\s+)?$/i;
const JAVA_BUILD_JDK_NOUN_BEFORE_PATTERN = /\b(?:build|compiler)(?::\s*|\s+)(?:(?:the|a|an)\s+)?$/i;
const JAVA_BUILD_JDK_AFTER_PATTERN =
  /^\s+(?:toolchain|build\s+jdk|compiler(?!\s+(?:target|source|release|level|compatibility)\b))\b/i;
const JAVA_BYTECODE_LEVEL_AFTER_PATTERN =
  /^\s+(?:bytecode|target|source|release|level|compatibility)\b/i;
const JAVA_RUNTIME_BEFORE_PATTERN =
  /\b(?:runtime|jre|run(?:s|ning)?\s+(?:on|with|using))(?::\s*|\s+)(?:(?:the|a|an)\s+)?(?:version\s+)?$/i;
const JAVA_RUNTIME_AFTER_PATTERN = /^\s+(?:runtime|jre|at\s+runtime)\b/i;

function classifyJavaMentionRole(text: string, start: number, end: number): DocumentRuntimeRole {
  const sliceStart = Math.max(0, start - 48);
  let beforeSlice = text.slice(sliceStart, start);
  if (sliceStart > 0 && /\w/.test(text[sliceStart - 1] ?? '')) {
    const firstWs = beforeSlice.search(/\s/);
    beforeSlice = firstWs >= 0 ? beforeSlice.slice(firstWs + 1) : '';
  }

  const boundaryIdx = Math.max(
    beforeSlice.lastIndexOf('.'),
    beforeSlice.lastIndexOf(';'),
    beforeSlice.lastIndexOf('!'),
    beforeSlice.lastIndexOf('?'),
    beforeSlice.lastIndexOf(','),
    beforeSlice.lastIndexOf('('),
    beforeSlice.lastIndexOf(')'),
  );
  const beforeClause = boundaryIdx >= 0 ? beforeSlice.slice(boundaryIdx + 1) : beforeSlice;

  const afterSlice = text.slice(end, Math.min(text.length, end + 32));
  const afterBoundaryMatch = /[.;!?,()]/.exec(afterSlice);
  const afterClause =
    afterBoundaryMatch !== null ? afterSlice.slice(0, afterBoundaryMatch.index) : afterSlice;

  if (JAVA_BYTECODE_LEVEL_AFTER_PATTERN.test(afterClause)) {
    return 'unspecified';
  }

  const isJdkToken = /^(?:JDK|OpenJDK)\b/i.test(text.slice(start, end));
  const isBuildJdk =
    JAVA_BUILD_JDK_BEFORE_PATTERN.test(beforeClause) ||
    (isJdkToken && JAVA_BUILD_JDK_NOUN_BEFORE_PATTERN.test(beforeClause)) ||
    JAVA_BUILD_JDK_AFTER_PATTERN.test(afterClause);
  const isRuntime =
    JAVA_RUNTIME_BEFORE_PATTERN.test(beforeClause) || JAVA_RUNTIME_AFTER_PATTERN.test(afterClause);

  if (isBuildJdk && !isRuntime) {
    return 'build_jdk';
  }
  if (isRuntime && !isBuildJdk) {
    return 'runtime';
  }
  return 'unspecified';
}

function sanitizeLineForRuntimeMentions(line: string): string {
  // Replace inline backtick spans and Markdown link destinations with spaces to avoid false matches in URLs/commands.
  let out = '';
  let i = 0;
  const len = line.length;
  while (i < len) {
    const ch = line[i];
    if (ch === '\\' && i + 1 < len) {
      out += '  ';
      i += 2;
      continue;
    }
    if (ch === '`') {
      let tickLen = 0;
      while (i + tickLen < len && line[i + tickLen] === '`') {
        tickLen += 1;
      }
      let cursor = i + tickLen;
      let closed = false;
      while (cursor < len) {
        if (line[cursor] === '`') {
          let closeLen = 0;
          while (cursor + closeLen < len && line[cursor + closeLen] === '`') {
            closeLen += 1;
          }
          if (closeLen === tickLen) {
            out += ' '.repeat(cursor + closeLen - i);
            i = cursor + closeLen;
            closed = true;
            break;
          }
          cursor += closeLen;
          continue;
        }
        cursor += 1;
      }
      if (!closed) {
        out += ' '.repeat(tickLen);
        i += tickLen;
      }
      continue;
    }
    if (ch === '(' && i > 0 && line[i - 1] === ']') {
      let depth = 1;
      let cursor = i + 1;
      while (cursor < len && depth > 0) {
        if (line[cursor] === '(') {
          depth += 1;
        } else if (line[cursor] === ')') {
          depth -= 1;
        }
        cursor += 1;
      }
      if (depth === 0) {
        out += ' '.repeat(cursor - i);
        i = cursor;
        continue;
      }
    }
    out += ch;
    i += 1;
  }
  return out;
}

function extractRuntimeMentionsFromLine(
  rawLine: string,
  sourcePath: string,
  lineNumber: number,
): readonly ExtractedDocumentRuntimeMention[] {
  if (rawLine.length > MAX_COMMAND_LINE_LENGTH) {
    return [];
  }
  const text = sanitizeLineForRuntimeMentions(rawLine);
  const mentions: ExtractedDocumentRuntimeMention[] = [];
  const consumedNodeSpans: Array<readonly [number, number]> = [];

  const isConsumed = (start: number, end: number): boolean =>
    consumedNodeSpans.some(([s, e]) => start < e && end > s);

  const normalizeMention = (raw: string, qualifier?: string): string => {
    const cleaned = raw.trim().replace(/\s+/g, ' ');
    if (
      qualifier !== undefined &&
      qualifier.trim().length > 0 &&
      !/^(?:>=|<=|>|<|\^|~)/.test(cleaned) &&
      !cleaned.endsWith('+')
    ) {
      return `>=${cleaned}`.slice(0, 48);
    }
    return cleaned.slice(0, 48);
  };

  NODE_DUAL_VERSION_PATTERN.lastIndex = 0;
  for (const m of text.matchAll(NODE_DUAL_VERSION_PATTERN)) {
    const v1 = m[1];
    const v2 = m[2];
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (v1 !== undefined && v2 !== undefined) {
      consumedNodeSpans.push([start, end]);
      mentions.push({
        ecosystem: 'node',
        rawVersion: normalizeMention(`${v1} || ${v2}`),
        file: sourcePath,
        line: lineNumber,
      });
    }
  }

  NODE_SINGLE_VERSION_PATTERN.lastIndex = 0;
  for (const m of text.matchAll(NODE_SINGLE_VERSION_PATTERN)) {
    const v = m[1];
    const qualifier = m[2];
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (v !== undefined && !isConsumed(start, end)) {
      consumedNodeSpans.push([start, end]);
      mentions.push({
        ecosystem: 'node',
        rawVersion: normalizeMention(v, qualifier),
        file: sourcePath,
        line: lineNumber,
      });
    }
  }

  NODE_SHORT_VERSION_PATTERN.lastIndex = 0;
  for (const m of text.matchAll(NODE_SHORT_VERSION_PATTERN)) {
    const v = m[1];
    const qualifier = m[2];
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (v !== undefined && !isConsumed(start, end)) {
      // Avoid plain `"Node 20"` with neither prefix, suffix, nor qualifier.
      const hasMarker =
        /^(?:>=|<=|>|<|\^|~|v)/i.test(v) || /(?:\.x|\.\*|\+)$/i.test(v) || qualifier !== undefined;
      if (hasMarker) {
        mentions.push({
          ecosystem: 'node',
          rawVersion: normalizeMention(v, qualifier),
          file: sourcePath,
          line: lineNumber,
        });
      }
    }
  }

  PHP_VERSION_MENTION_PATTERN.lastIndex = 0;
  for (const m of text.matchAll(PHP_VERSION_MENTION_PATTERN)) {
    const v = m[1];
    const qualifier = m[2];
    if (v !== undefined) {
      mentions.push({
        ecosystem: 'php',
        rawVersion: normalizeMention(v, qualifier),
        file: sourcePath,
        line: lineNumber,
      });
    }
  }

  JAVA_VERSION_MENTION_PATTERN.lastIndex = 0;
  for (const m of text.matchAll(JAVA_VERSION_MENTION_PATTERN)) {
    const v = m[1];
    const qualifier = m[2];
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (v !== undefined) {
      mentions.push({
        ecosystem: 'java',
        rawVersion: normalizeMention(v, qualifier),
        role: classifyJavaMentionRole(text, start, end),
        file: sourcePath,
        line: lineNumber,
      });
    }
  }

  return mentions;
}

/**
 * Extracts recognizable setup/build/test commands and setup/config file references
 * from a single supported Markdown document in bounded linear time.
 */
export function extractDocumentationSignals(
  content: string,
  sourcePath: string,
  options: ExtractDocumentationOptions = {},
): DocumentExtractionResult {
  const maxCommands = options.maxCommands ?? 100;
  const maxInstallCommands = options.maxInstallCommands ?? maxCommands;
  const maxRuntimeMentions = options.maxRuntimeMentions ?? maxCommands;
  const maxFileReferences = options.maxFileReferences ?? 100;
  const docDir = directoryOf(sourcePath);

  const normalized = content.startsWith('\uFEFF') ? content.slice(1) : content;
  const lines = normalized.split(/\r?\n/);

  const commands: ExtractedDocumentCommand[] = [];
  const installCommands: ExtractedInstallCommand[] = [];
  const runtimeMentions: ExtractedDocumentRuntimeMention[] = [];
  const fileReferences: ExtractedFileReference[] = [];
  const diagnostics: DocumentationDiagnostic[] = [];

  let commandsTruncated = false;
  let installCommandsTruncated = false;
  let runtimeMentionsTruncated = false;
  let fileReferencesTruncated = false;
  let activeFence: ParsedFence | undefined;
  let activeFenceStartLine = 0;
  let activeFenceCommandIndices: number[] = [];
  let activeFenceInstallIndices: number[] = [];

  const pushCommand = (cmd: ExtractedDocumentCommand): void => {
    if (commands.length >= maxCommands) {
      commandsTruncated = true;
      return;
    }
    const idx = commands.length;
    commands.push(cmd);
    if (activeFence !== undefined) {
      activeFenceCommandIndices.push(idx);
    }
  };

  const pushInstallCommand = (cmd: ExtractedInstallCommand): void => {
    if (installCommands.length >= maxInstallCommands) {
      installCommandsTruncated = true;
      return;
    }
    const idx = installCommands.length;
    installCommands.push(cmd);
    if (activeFence !== undefined) {
      activeFenceInstallIndices.push(idx);
    }
  };

  const pushRuntimeMention = (mention: ExtractedDocumentRuntimeMention): void => {
    if (runtimeMentions.length >= maxRuntimeMentions) {
      runtimeMentionsTruncated = true;
      return;
    }
    runtimeMentions.push(mention);
  };

  const pushFileRef = (ref: ExtractedFileReference): void => {
    if (fileReferences.length >= maxFileReferences) {
      fileReferencesTruncated = true;
      return;
    }
    fileReferences.push(ref);
  };

  const handleFileTarget = (
    rawTarget: string,
    referenceKind: ExtractedFileReference['referenceKind'],
    lineNumber: number,
  ): void => {
    const resolved = resolveRelativeRepoPath(docDir, rawTarget);
    if (resolved.kind === 'invalid_traversal') {
      diagnostics.push({
        code: 'INVALID_FILE_REFERENCE',
        message: truncateText(
          `Relative file reference in ${sourcePath} escapes repository root and was rejected.`,
          400,
        ),
        source: sourcePath,
        line: lineNumber,
      });
      return;
    }
    if (resolved.kind !== 'valid') {
      return;
    }
    if (isActualSensitiveEnvPath(resolved.path)) {
      return;
    }
    if (referenceKind === 'markdown_link' && !isRecognizedMarkdownLinkTarget(resolved.path)) {
      return;
    }
    pushFileRef({
      referenceKind,
      resolvedPath: resolved.path,
      file: sourcePath,
      line: lineNumber,
    });
  };

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx] ?? '';
    const lineNumber = idx + 1;

    if (activeFence !== undefined) {
      if (isClosingFence(line, activeFence)) {
        activeFence = undefined;
        activeFenceStartLine = 0;
        activeFenceCommandIndices = [];
        activeFenceInstallIndices = [];
        continue;
      }

      const inspectFence =
        activeFence.language === '' || SHELL_FENCE_LANGUAGES.has(activeFence.language);
      if (inspectFence) {
        const candidate = parseSupportedCommandLine(line, 'code_fence');
        if (candidate !== undefined) {
          pushCommand({
            ...candidate,
            file: sourcePath,
            line: lineNumber,
            source: 'code_fence',
          });
        } else {
          const installCandidate = parseInstallCommandLine(line, 'code_fence');
          if (installCandidate !== undefined) {
            pushInstallCommand({
              ...installCandidate,
              file: sourcePath,
              line: lineNumber,
              source: 'code_fence',
            });
          }
        }
      }
      continue;
    }

    const opened = parseOpeningFence(line);
    if (opened !== undefined) {
      activeFence = opened;
      activeFenceStartLine = lineNumber;
      activeFenceCommandIndices = [];
      activeFenceInstallIndices = [];
      continue;
    }

    const inline = scanInlineElements(line);

    for (const span of inline.codeSpans) {
      const candidate = parseSupportedCommandLine(span, 'inline_code');
      if (candidate !== undefined) {
        pushCommand({
          ...candidate,
          file: sourcePath,
          line: lineNumber,
          source: 'inline_code',
        });
        continue;
      }

      const installCandidate = parseInstallCommandLine(span, 'inline_code');
      if (installCandidate !== undefined) {
        pushInstallCommand({
          ...installCandidate,
          file: sourcePath,
          line: lineNumber,
          source: 'inline_code',
        });
        continue;
      }

      if (isRecognizedInlineFileReference(span)) {
        handleFileTarget(span, 'inline_code', lineNumber);
      }
    }

    for (const target of inline.linkTargets) {
      handleFileTarget(target, 'markdown_link', lineNumber);
    }

    for (const mention of extractRuntimeMentionsFromLine(line, sourcePath, lineNumber)) {
      pushRuntimeMention(mention);
    }
  }

  let hasUnclosedCodeFence = false;
  if (activeFence !== undefined) {
    hasUnclosedCodeFence = true;
    diagnostics.push({
      code: 'UNCLOSED_CODE_FENCE',
      message: `Unclosed fenced code block opened at line ${activeFenceStartLine} in ${sourcePath}.`,
      source: sourcePath,
      line: activeFenceStartLine,
    });
    for (const cmdIdx of activeFenceCommandIndices) {
      const existing = commands[cmdIdx];
      if (existing !== undefined) {
        commands[cmdIdx] = {
          ...existing,
          supported: false,
          uncertainReason: 'unclosed_code_fence',
        };
      }
    }
    for (const installIdx of activeFenceInstallIndices) {
      const existing = installCommands[installIdx];
      if (existing !== undefined) {
        installCommands[installIdx] = {
          ...existing,
          supported: false,
        };
      }
    }
  }

  return {
    commands,
    installCommands,
    runtimeMentions,
    fileReferences,
    diagnostics,
    commandsTruncated,
    installCommandsTruncated,
    runtimeMentionsTruncated,
    fileReferencesTruncated,
    hasUnclosedCodeFence,
  };
}
