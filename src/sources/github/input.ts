import { SourceAcquisitionError } from '../errors.js';
import type { ParsedGitHubRepository } from '../types.js';

const GITHUB_OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const GITHUB_REPO_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/; // eslint-disable-line no-control-regex
const WHITESPACE_PATTERN = /\s/;
const INVALID_REF_CHARS_PATTERN = /[\\?*[~^:]/;
const ENCODED_TRAVERSAL_PATTERN = /%2f|%5c|%2e/i;

function validateOwnerAndRepo(
  owner: string,
  rawRepo: string,
  options: { readonly allowGitSuffix: boolean },
): ParsedGitHubRepository {
  if (!GITHUB_OWNER_PATTERN.test(owner)) {
    throw new SourceAcquisitionError(
      'INVALID_REPOSITORY',
      `Invalid GitHub owner name "${owner}".`,
      {
        hint: 'Use a public GitHub URL (https://github.com/owner/repo) or shorthand (owner/repo).',
      },
    );
  }

  let repo = rawRepo;
  if (options.allowGitSuffix && repo.toLowerCase().endsWith('.git')) {
    repo = repo.slice(0, -4);
  } else if (!options.allowGitSuffix && repo.toLowerCase().endsWith('.git')) {
    throw new SourceAcquisitionError(
      'INVALID_REPOSITORY',
      'Repository shorthand must not include a ".git" suffix.',
      {
        hint: 'Use "owner/repo" or "https://github.com/owner/repo.git".',
      },
    );
  }

  if (
    repo.length === 0 ||
    repo === '.' ||
    repo === '..' ||
    repo.toLowerCase().endsWith('.git') ||
    !GITHUB_REPO_PATTERN.test(repo)
  ) {
    throw new SourceAcquisitionError(
      'INVALID_REPOSITORY',
      `Invalid GitHub repository name "${rawRepo}".`,
      {
        hint: 'Use a public GitHub URL (https://github.com/owner/repo) or shorthand (owner/repo).',
      },
    );
  }

  const fullName = `${owner}/${repo}`;
  return {
    owner,
    repo,
    fullName,
    repositoryUrl: `https://github.com/${fullName}`,
  };
}

/**
 * Strictly validates and normalizes a public GitHub repository input.
 *
 * Supported formats:
 * - `https://github.com/owner/repository`
 * - `https://github.com/owner/repository.git`
 * - `owner/repository`
 *
 * Rejects non-HTTPS schemes, credentials, custom ports, query/fragment strings,
 * unsupported hosts, PR/issue/release/subpath URLs, and invalid names.
 */
export function parseGitHubRepositoryInput(raw: string): ParsedGitHubRepository {
  if (typeof raw !== 'string') {
    throw new SourceAcquisitionError('INVALID_REPOSITORY', 'Repository input must be a string.');
  }

  if (CONTROL_CHAR_PATTERN.test(raw)) {
    throw new SourceAcquisitionError(
      'INVALID_REPOSITORY',
      'Repository input must not contain control characters or multiple lines.',
      {
        hint: 'Provide a single public GitHub URL or "owner/repo".',
      },
    );
  }

  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new SourceAcquisitionError('INVALID_REPOSITORY', 'Repository input cannot be empty.', {
      hint: 'Provide a public GitHub URL (https://github.com/owner/repo) or shorthand (owner/repo).',
    });
  }

  if (WHITESPACE_PATTERN.test(trimmed)) {
    throw new SourceAcquisitionError(
      'INVALID_REPOSITORY',
      'Repository input must not contain whitespace.',
      {
        hint: 'Provide a single public GitHub URL or "owner/repo".',
      },
    );
  }

  // Handle URLs (including rejected non-HTTPS schemes like http://, ssh://, git://, file://).
  if (trimmed.includes('://') || /^git@/i.test(trimmed)) {
    if (/^git@/i.test(trimmed)) {
      throw new SourceAcquisitionError(
        'INVALID_REPOSITORY',
        'SSH Git URLs are not supported. Use an HTTPS GitHub URL or "owner/repo".',
        {
          hint: 'Example: https://github.com/owner/repo',
        },
      );
    }

    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new SourceAcquisitionError('INVALID_REPOSITORY', 'Repository URL is malformed.', {
        hint: 'Example: https://github.com/owner/repo',
      });
    }

    if (parsed.protocol !== 'https:') {
      throw new SourceAcquisitionError(
        'INVALID_REPOSITORY',
        `Unsupported URL scheme "${parsed.protocol}". Only HTTPS GitHub repository URLs are allowed.`,
        {
          hint: 'Example: https://github.com/owner/repo',
        },
      );
    }

    if (parsed.username.length > 0 || parsed.password.length > 0) {
      throw new SourceAcquisitionError(
        'INVALID_REPOSITORY',
        'Repository URLs must not contain embedded credentials.',
        {
          hint: 'Only public GitHub repositories are supported.',
        },
      );
    }

    if (parsed.port.length > 0) {
      throw new SourceAcquisitionError(
        'INVALID_REPOSITORY',
        'Repository URLs with custom ports are not supported.',
        {
          hint: 'Use https://github.com/owner/repo.',
        },
      );
    }

    if (parsed.hostname.toLowerCase() !== 'github.com') {
      throw new SourceAcquisitionError(
        'INVALID_REPOSITORY',
        `Unsupported host "${parsed.hostname}". Only public github.com repositories are supported.`,
        {
          hint: 'GitLab, Bitbucket, GitHub Enterprise, and arbitrary archive URLs are not supported.',
        },
      );
    }

    if (parsed.search.length > 0 || parsed.hash.length > 0) {
      throw new SourceAcquisitionError(
        'INVALID_REPOSITORY',
        'Repository URLs must not include query parameters or fragments.',
        {
          hint: 'Use https://github.com/owner/repo (and pass a branch/tag/commit with --ref).',
        },
      );
    }

    if (
      trimmed.includes('\\') ||
      ENCODED_TRAVERSAL_PATTERN.test(trimmed) ||
      parsed.pathname.includes('//')
    ) {
      throw new SourceAcquisitionError(
        'INVALID_REPOSITORY',
        'Repository URL contains disallowed path characters or encoding.',
        {
          hint: 'Use https://github.com/owner/repo.',
        },
      );
    }

    // Reject literal dot segments (/./, /../) before WHATWG URL normalization hides them.
    const rawPathPart = trimmed.slice('https://'.length);
    const firstSlash = rawPathPart.indexOf('/');
    if (firstSlash !== -1) {
      const rawPathSegments = rawPathPart.slice(firstSlash + 1).split('/');
      if (rawPathSegments.some((seg) => seg === '.' || seg === '..')) {
        throw new SourceAcquisitionError(
          'INVALID_REPOSITORY',
          'Repository URL must not contain relative dot path segments.',
          {
            hint: 'Use https://github.com/owner/repo.',
          },
        );
      }
    }

    const strippedPath = parsed.pathname.replace(/^\/+/, '').replace(/\/$/, '');
    const segments = strippedPath.split('/');
    if (segments.length !== 2 || !segments[0] || !segments[1]) {
      throw new SourceAcquisitionError(
        'INVALID_REPOSITORY',
        'Repository URL must point directly to a GitHub repository root (not a pull request, issue, release, or subpath).',
        {
          hint: 'Use https://github.com/owner/repo (and pass a branch/tag/commit with --ref).',
        },
      );
    }

    return validateOwnerAndRepo(segments[0], segments[1], { allowGitSuffix: true });
  }

  // Handle owner/repository shorthand.
  if (trimmed.includes('\\') || trimmed.includes('?') || trimmed.includes('#')) {
    throw new SourceAcquisitionError(
      'INVALID_REPOSITORY',
      'Repository shorthand contains unsupported characters.',
      {
        hint: 'Use "owner/repo" or "https://github.com/owner/repo".',
      },
    );
  }

  const segments = trimmed.split('/');
  if (segments.length !== 2 || !segments[0] || !segments[1]) {
    throw new SourceAcquisitionError(
      'INVALID_REPOSITORY',
      `Invalid GitHub repository input "${trimmed}".`,
      {
        hint: 'Use "owner/repo" or "https://github.com/owner/repo".',
      },
    );
  }

  return validateOwnerAndRepo(segments[0], segments[1], { allowGitSuffix: false });
}

/**
 * Validates a Git branch, tag, or commit reference for safe GitHub API lookup.
 */
export function parseGitHubRef(raw: string): string {
  if (typeof raw !== 'string') {
    throw new SourceAcquisitionError('INVALID_REF', 'Reference must be a string.');
  }

  if (CONTROL_CHAR_PATTERN.test(raw)) {
    throw new SourceAcquisitionError(
      'INVALID_REF',
      'Reference must not contain control characters or multiple lines.',
    );
  }

  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new SourceAcquisitionError('INVALID_REF', 'Reference cannot be empty.', {
      hint: 'Omit --ref to scan the repository default branch.',
    });
  }

  if (trimmed.length > 255) {
    throw new SourceAcquisitionError(
      'INVALID_REF',
      'Reference exceeds the maximum supported length of 255 characters.',
    );
  }

  if (
    WHITESPACE_PATTERN.test(trimmed) ||
    INVALID_REF_CHARS_PATTERN.test(trimmed) ||
    trimmed.includes('@{') ||
    trimmed.includes('..') ||
    trimmed.includes('//') ||
    trimmed.startsWith('/') ||
    trimmed.endsWith('/') ||
    trimmed.startsWith('.') ||
    trimmed.startsWith('-') ||
    trimmed.endsWith('.') ||
    trimmed.endsWith('.lock') ||
    trimmed.split('/').some((seg) => seg.length === 0 || seg.startsWith('.') || seg.endsWith('.'))
  ) {
    throw new SourceAcquisitionError('INVALID_REF', `Invalid Git reference "${trimmed}".`, {
      hint: 'Provide a valid branch name, tag name, or commit SHA (e.g., main, v1.0.0, or a 40-char SHA).',
    });
  }

  return trimmed;
}
