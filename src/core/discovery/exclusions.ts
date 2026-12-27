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
  const baseName = path.posix.basename(posixRelativePath);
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
}

export function createGitignoreLayer(
  baseDir: string,
  content: string,
  options: { readonly caseInsensitive?: boolean } = {},
): GitignoreLayer {
  const normalizedContent = content.startsWith('\uFEFF') ? content.slice(1) : content;
  const matcher = createIgnore({
    ignorecase: options.caseInsensitive ?? process.platform === 'win32',
  });
  matcher.add(normalizedContent);

  return {
    baseDir,
    matcher,
  };
}

export function isIgnoredByGitignoreLayers(
  layers: readonly GitignoreLayer[],
  posixRelativePath: string,
  isDirectory: boolean,
): boolean {
  let ignored = false;

  for (const layer of layers) {
    let localPath: string;
    if (layer.baseDir === '') {
      localPath = posixRelativePath;
    } else {
      const prefix = `${layer.baseDir}/`;
      if (!posixRelativePath.startsWith(prefix)) {
        continue;
      }
      localPath = posixRelativePath.slice(prefix.length);
    }

    if (localPath.length === 0) {
      continue;
    }

    const candidate = isDirectory && !localPath.endsWith('/') ? `${localPath}/` : localPath;
    const result = layer.matcher.test(candidate);
    if (result.ignored) {
      ignored = true;
    } else if (result.unignored) {
      ignored = false;
    }
  }

  return ignored;
}
