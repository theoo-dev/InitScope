import path from 'node:path';
import ignoreModule, { type Ignore, type Options as IgnoreOptions } from 'ignore';

/**
 * Built-in directories excluded before descending, regardless of .gitignore negations.
 * Matched case-insensitively to honor Windows filesystem semantics.
 */
export const DEFAULT_EXCLUDED_DIRECTORIES = [
  '.git',
  'node_modules',
  'vendor',
  'dist',
  'build',
  'coverage',
] as const;

const DEFAULT_EXCLUDED_SET: ReadonlySet<string> = new Set(
  DEFAULT_EXCLUDED_DIRECTORIES.map((name) => name.toLowerCase()),
);

export function isDefaultExcludedDirectory(segmentName: string): boolean {
  return DEFAULT_EXCLUDED_SET.has(segmentName.toLowerCase());
}

const SAFE_ENV_EXAMPLE_PATTERN = /^\.env(?:\.[a-z0-9_-]+)?\.(?:example|sample|template)$/i;
const ENV_SECRET_FILE_PATTERN = /^\.env(?:\..+)?$/i;

const SENSITIVE_EXTENSIONS: ReadonlySet<string> = new Set([
  '.pem',
  '.key',
  '.p12',
  '.pfx',
  '.jks',
  '.keystore',
  '.kdbx',
  '.ppk',
  '.gpg',
  '.asc',
  '.age',
]);

const SENSITIVE_FILENAMES: ReadonlySet<string> = new Set([
  '.envrc',
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  'id_ed25519_sk',
  '.npmrc',
  '.pypirc',
  '.netrc',
  '_netrc',
  '.htpasswd',
  'credentials.json',
  'service-account.json',
  'secrets.json',
  'secrets.yaml',
  'secrets.yml',
  'master.key',
  'credentials.yml.enc',
]);

export interface SensitiveFileCheck {
  readonly sensitive: boolean;
  readonly reason?: string;
}

export function isSensitiveFilePath(posixRelativePath: string): SensitiveFileCheck {
  const rawBaseName = path.posix.basename(posixRelativePath);
  // Normalize Windows NTFS alternate data stream suffixes (e.g. `secrets.json::$DATA`)
  // and trailing dots/spaces (e.g. `.env.`, `secrets.json `) before matching.
  const adsIndex = rawBaseName.indexOf(':');
  const withoutAds = adsIndex === -1 ? rawBaseName : rawBaseName.slice(0, adsIndex);
  const baseName = withoutAds.replace(/[. ]+$/, '');
  const lowerBase = baseName.toLowerCase();

  if (SAFE_ENV_EXAMPLE_PATTERN.test(baseName)) {
    return { sensitive: false };
  }

  if (ENV_SECRET_FILE_PATTERN.test(baseName)) {
    return { sensitive: true, reason: 'Actual .env file contents must never be read.' };
  }

  if (SENSITIVE_FILENAMES.has(lowerBase)) {
    return { sensitive: true, reason: `Sensitive credential filename "${baseName}" is blocked.` };
  }

  const ext = path.posix.extname(lowerBase);
  if (SENSITIVE_EXTENSIONS.has(ext)) {
    return { sensitive: true, reason: `Sensitive key/certificate extension "${ext}" is blocked.` };
  }

  return { sensitive: false };
}

type IgnoreFactory = (options?: IgnoreOptions) => Ignore;

function resolveIgnoreFactory(mod: unknown): IgnoreFactory {
  if (typeof mod === 'function') {
    return mod as IgnoreFactory;
  }
  if (typeof mod === 'object' && mod !== null && 'default' in mod) {
    const candidate = (mod as { default?: unknown }).default;
    if (typeof candidate === 'function') {
      return candidate as IgnoreFactory;
    }
  }
  throw new Error('Unable to resolve ignore factory function.');
}

const createIgnore = resolveIgnoreFactory(ignoreModule);

export interface GitignoreLayer {
  /** Repository-relative POSIX directory prefix ('' for root). */
  readonly baseDir: string;
  readonly matcher: Ignore;
  readonly scopedPatterns: readonly string[];
  readonly caseInsensitive: boolean;
}

const combinedMatcherCache = new WeakMap<readonly GitignoreLayer[], Ignore>();

function escapeGlobSegmentPath(posixDir: string): string {
  return posixDir.replace(/[\\*?[\]]/g, '\\$&');
}

function getBaseDirDepth(baseDir: string): number {
  if (baseDir === '') {
    return 0;
  }
  return baseDir.split('/').length;
}

function scopeGitignoreContent(baseDir: string, normalizedContent: string): readonly string[] {
  const rawLines = normalizedContent.split('\n').map((line) => line.replace(/\r$/, ''));

  if (baseDir === '') {
    return rawLines;
  }

  const escapedBase = escapeGlobSegmentPath(baseDir);
  const scoped: string[] = [];

  for (const line of rawLines) {
    if (line.length === 0 || (line.trim().length === 0 && !line.includes('\\ '))) {
      continue;
    }
    if (line.startsWith('#')) {
      continue;
    }

    const negative = line.startsWith('!');
    const body = negative ? line.slice(1) : line;
    if (body.length === 0) {
      continue;
    }

    const withoutTrailing = body.endsWith('/') ? body.slice(0, -1) : body;
    if (withoutTrailing.length === 0) {
      continue;
    }
    const prefix = negative ? '!' : '';

    if (withoutTrailing.includes('/')) {
      const anchoredBody = body.startsWith('/') ? body.slice(1) : body;
      scoped.push(`${prefix}/${escapedBase}/${anchoredBody}`);
    } else {
      scoped.push(`${prefix}/${escapedBase}/**/${body}`);
    }
  }

  return scoped;
}

export function createGitignoreLayer(
  baseDir: string,
  content: string,
  options: { readonly caseInsensitive?: boolean } = {},
): GitignoreLayer {
  const normalizedContent = content.startsWith('\uFEFF') ? content.slice(1) : content;
  const caseInsensitive = options.caseInsensitive ?? process.platform === 'win32';
  const matcher = createIgnore({
    ignorecase: caseInsensitive,
  });
  matcher.add(normalizedContent);

  return {
    baseDir,
    matcher,
    scopedPatterns: scopeGitignoreContent(baseDir, normalizedContent),
    caseInsensitive,
  };
}

function getCombinedMatcher(layers: readonly GitignoreLayer[]): Ignore {
  const cached = combinedMatcherCache.get(layers);
  if (cached !== undefined) {
    return cached;
  }

  const sorted = [...layers].sort(
    (a, b) => getBaseDirDepth(a.baseDir) - getBaseDirDepth(b.baseDir),
  );
  const combined = createIgnore({
    ignorecase: sorted[0]?.caseInsensitive ?? process.platform === 'win32',
  });

  for (const layer of sorted) {
    if (layer.scopedPatterns.length > 0) {
      combined.add(layer.scopedPatterns);
    }
  }

  combinedMatcherCache.set(layers, combined);
  return combined;
}

export function isIgnoredByGitignoreLayers(
  layers: readonly GitignoreLayer[],
  posixRelativePath: string,
  isDirectory: boolean,
): boolean {
  if (layers.length === 0) {
    return false;
  }

  const candidate =
    isDirectory && !posixRelativePath.endsWith('/') ? `${posixRelativePath}/` : posixRelativePath;

  const first = layers[0];
  if (layers.length === 1 && first !== undefined && first.baseDir === '') {
    return first.matcher.test(candidate).ignored;
  }

  return getCombinedMatcher(layers).test(candidate).ignored;
}

export function normalizeExcludePattern(rawPattern: string): string {
  return rawPattern.replace(/\\/g, '/').trim();
}

export interface ConfigExclusionMatcher {
  readonly matcher: Ignore;
  readonly patternCount: number;
  readonly caseInsensitive: boolean;
}

/**
 * Builds an additive matcher for repository-configured exclusion patterns.
 * Negation patterns (`!`), blank lines, and comment lines are ignored so
 * user config can never weaken built-in or `.gitignore` safety exclusions.
 */
export function createConfigExclusionMatcher(
  patterns: readonly string[],
  options: { readonly caseInsensitive?: boolean } = {},
): ConfigExclusionMatcher {
  const caseInsensitive = options.caseInsensitive ?? process.platform === 'win32';
  const matcher = createIgnore({
    ignorecase: caseInsensitive,
  });

  const normalized: string[] = [];
  for (const rawPattern of patterns) {
    const pattern = normalizeExcludePattern(rawPattern);
    if (pattern.length === 0 || pattern.startsWith('#') || pattern.startsWith('!')) {
      continue;
    }
    normalized.push(pattern);
  }

  if (normalized.length > 0) {
    matcher.add(normalized);
  }

  return {
    matcher,
    patternCount: normalized.length,
    caseInsensitive,
  };
}

export function isExcludedByConfig(
  matcher: ConfigExclusionMatcher | undefined,
  posixRelativePath: string,
  isDirectory: boolean,
): boolean {
  if (matcher === undefined || matcher.patternCount === 0) {
    return false;
  }

  const candidate =
    isDirectory && !posixRelativePath.endsWith('/') ? `${posixRelativePath}/` : posixRelativePath;

  return matcher.matcher.test(candidate).ignored;
}
