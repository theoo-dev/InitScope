import { constants } from 'node:fs';
import { open, unlink } from 'node:fs/promises';

import { ScanCancelledError } from '../../core/scanner/types.js';
import { SourceAcquisitionError } from '../errors.js';
import {
  DEFAULT_ARCHIVE_LIMITS,
  DEFAULT_GITHUB_API_TIMEOUT_MS,
  DEFAULT_GITHUB_DOWNLOAD_TIMEOUT_MS,
  type ArchiveSafetyLimits,
  type GitHubAcquisitionOptions,
  type GitHubFetchLike,
  type ParsedGitHubRepository,
  type ResolvedGitHubReference,
} from '../types.js';
import { assertNotAborted, writeAllToHandle } from './abort.js';
import { parseGitHubRef, parseGitHubRepositoryInput } from './input.js';

export const GITHUB_API_HOSTS: ReadonlySet<string> = new Set(['api.github.com']);
export const GITHUB_ARCHIVE_HOSTS: ReadonlySet<string> = new Set([
  'api.github.com',
  'codeload.github.com',
]);

const MAX_REDIRECTS = 3;
const FULL_COMMIT_SHA_PATTERN = /^[0-9a-f]{40}$/i;
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

interface ActiveFetchResult {
  readonly response: Response;
  readonly didTimeout: () => boolean;
  readonly dispose: () => void;
}

function validateAllowedHttpsUrl(rawUrl: string, allowedHosts: ReadonlySet<string>): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch (error) {
    throw new SourceAcquisitionError(
      'UNEXPECTED_REDIRECT',
      'Received a malformed URL during GitHub request.',
      { cause: error },
    );
  }

  if (parsed.protocol !== 'https:') {
    throw new SourceAcquisitionError(
      'UNEXPECTED_REDIRECT',
      `Refused non-HTTPS URL scheme "${parsed.protocol}" during GitHub request.`,
    );
  }

  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new SourceAcquisitionError(
      'UNEXPECTED_REDIRECT',
      'Refused URL containing embedded credentials during GitHub request.',
    );
  }

  if (parsed.port.length > 0) {
    throw new SourceAcquisitionError(
      'UNEXPECTED_REDIRECT',
      'Refused URL with a custom port during GitHub request.',
    );
  }

  const host = parsed.hostname.toLowerCase();
  if (!allowedHosts.has(host)) {
    throw new SourceAcquisitionError(
      'UNEXPECTED_REDIRECT',
      `Refused redirect to unapproved host "${host}".`,
      {
        hint: 'InitScope only downloads from allowlisted public GitHub endpoints.',
      },
    );
  }

  return parsed;
}

function createCombinedSignal(
  callerSignal: AbortSignal | undefined,
  timeoutMs: number,
): {
  readonly signal: AbortSignal;
  readonly didTimeout: () => boolean;
  readonly dispose: () => void;
} {
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error(`Request timed out after ${timeoutMs}ms.`));
  }, timeoutMs);

  const onCallerAbort = (): void => {
    controller.abort(callerSignal?.reason);
  };

  if (callerSignal !== undefined) {
    if (callerSignal.aborted) {
      onCallerAbort();
    } else {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    dispose: () => {
      clearTimeout(timer);
      callerSignal?.removeEventListener('abort', onCallerAbort);
    },
  };
}

function buildHeaders(accept: string, toolVersion: string | undefined): Record<string, string> {
  return {
    Accept: accept,
    'User-Agent': `InitScope/${toolVersion ?? '0.0.0'}`,
    'X-GitHub-Api-Version': '2022-11-28',
  };
}

async function cancelBodySafely(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Best-effort cancellation of unused response body.
  }
}

/**
 * Executes a GET request with manual redirect enforcement and keeps the combined
 * timeout + caller `AbortSignal` active until the caller invokes `dispose()`
 * after finishing body reads/streaming.
 */
async function fetchWithAllowlistedRedirects(
  initialUrl: string,
  allowedHosts: ReadonlySet<string>,
  options: {
    readonly fetchImpl: GitHubFetchLike;
    readonly accept: string;
    readonly toolVersion?: string;
    readonly timeoutMs: number;
    readonly signal?: AbortSignal;
  },
): Promise<ActiveFetchResult> {
  let currentUrl = validateAllowedHttpsUrl(initialUrl, allowedHosts).toString();
  const headers = buildHeaders(options.accept, options.toolVersion);
  const combined = createCombinedSignal(options.signal, options.timeoutMs);

  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      assertNotAborted(options.signal);
      if (combined.didTimeout()) {
        throw new SourceAcquisitionError(
          'NETWORK_TIMEOUT',
          `GitHub request timed out after ${options.timeoutMs}ms.`,
          { hint: 'Check your network connection and try again.' },
        );
      }

      let response: Response;
      try {
        response = await options.fetchImpl(currentUrl, {
          method: 'GET',
          redirect: 'manual',
          headers,
          signal: combined.signal,
        });
      } catch (error) {
        if (options.signal?.aborted) {
          throw new ScanCancelledError('Repository scan was cancelled.', { cause: error });
        }
        if (combined.didTimeout()) {
          throw new SourceAcquisitionError(
            'NETWORK_TIMEOUT',
            `GitHub request timed out after ${options.timeoutMs}ms.`,
            {
              hint: 'Check your network connection and try again.',
              cause: error,
            },
          );
        }
        throw new SourceAcquisitionError('GITHUB_API_ERROR', 'Network request to GitHub failed.', {
          hint: 'Check your internet connection and firewall settings, then try again.',
          cause: error,
        });
      }

      if (!REDIRECT_STATUSES.has(response.status)) {
        return {
          response,
          didTimeout: combined.didTimeout,
          dispose: combined.dispose,
        };
      }

      await cancelBodySafely(response);
      if (hop === MAX_REDIRECTS) {
        throw new SourceAcquisitionError(
          'UNEXPECTED_REDIRECT',
          'GitHub request exceeded the maximum number of allowed redirects.',
        );
      }

      const location = response.headers.get('location');
      if (location === null || location.trim().length === 0) {
        throw new SourceAcquisitionError(
          'UNEXPECTED_REDIRECT',
          `GitHub returned redirect status ${response.status} without a Location header.`,
        );
      }

      let nextUrl: string;
      try {
        nextUrl = new URL(location, currentUrl).toString();
      } catch (error) {
        throw new SourceAcquisitionError(
          'UNEXPECTED_REDIRECT',
          'GitHub returned a malformed redirect Location header.',
          { cause: error },
        );
      }

      currentUrl = validateAllowedHttpsUrl(nextUrl, allowedHosts).toString();
    }

    throw new SourceAcquisitionError(
      'UNEXPECTED_REDIRECT',
      'GitHub request exceeded the maximum number of allowed redirects.',
    );
  } catch (error) {
    combined.dispose();
    throw error;
  }
}

function formatRateLimitHint(response: Response): string {
  const resetHeader = response.headers.get('x-ratelimit-reset');
  if (resetHeader !== null && /^\d+$/.test(resetHeader)) {
    const resetMs = Number(resetHeader) * 1000;
    if (Number.isFinite(resetMs)) {
      return `Unauthenticated GitHub API rate limit reached. Try again after ${new Date(resetMs).toISOString()}.`;
    }
  }
  return 'Unauthenticated GitHub API rate limit reached. Wait a while and try again.';
}

function isRateLimitedResponse(response: Response): boolean {
  if (response.status === 429) {
    return true;
  }
  if (response.status === 403) {
    const remaining = response.headers.get('x-ratelimit-remaining');
    const retryAfter = response.headers.get('retry-after');
    if (remaining === '0' || retryAfter !== null) {
      return true;
    }
  }
  return false;
}

async function assertOkGitHubResponse(
  response: Response,
  params: {
    readonly privateMessage: string;
    readonly rateLimitMessage: string;
    readonly notFoundCode: 'REPOSITORY_NOT_FOUND' | 'REF_NOT_FOUND';
    readonly notFoundMessage: string;
    readonly notFoundHint?: string;
    readonly unexpectedStatusMessage: string;
    readonly treat422AsNotFound?: boolean;
  },
): Promise<void> {
  if (response.status === 401) {
    await cancelBodySafely(response);
    throw new SourceAcquisitionError('PRIVATE_REPOSITORY_UNSUPPORTED', params.privateMessage, {
      hint: 'InitScope supports public GitHub repositories only.',
    });
  }

  if (isRateLimitedResponse(response)) {
    const hint = formatRateLimitHint(response);
    await cancelBodySafely(response);
    throw new SourceAcquisitionError('GITHUB_RATE_LIMITED', params.rateLimitMessage, { hint });
  }

  if (response.status === 404 || (params.treat422AsNotFound === true && response.status === 422)) {
    await cancelBodySafely(response);
    throw new SourceAcquisitionError(params.notFoundCode, params.notFoundMessage, {
      ...(params.notFoundHint !== undefined ? { hint: params.notFoundHint } : {}),
    });
  }

  if (response.status < 200 || response.status >= 300) {
    await cancelBodySafely(response);
    throw new SourceAcquisitionError('GITHUB_API_ERROR', params.unexpectedStatusMessage);
  }
}

async function readJsonResponse(
  active: ActiveFetchResult,
  contextLabel: string,
  timeoutMs: number,
  callerSignal: AbortSignal | undefined,
): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await active.response.json();
  } catch (error) {
    if (callerSignal?.aborted) {
      throw new ScanCancelledError('Repository scan was cancelled.', { cause: error });
    }
    if (active.didTimeout()) {
      throw new SourceAcquisitionError(
        'NETWORK_TIMEOUT',
        `GitHub request timed out after ${timeoutMs}ms while ${contextLabel}.`,
        { hint: 'Check your network connection and try again.', cause: error },
      );
    }
    throw new SourceAcquisitionError(
      'GITHUB_API_ERROR',
      `Received invalid JSON from GitHub while ${contextLabel}.`,
      { cause: error },
    );
  }

  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new SourceAcquisitionError(
      'GITHUB_API_ERROR',
      `Received an unexpected response payload from GitHub while ${contextLabel}.`,
    );
  }

  return body as Record<string, unknown>;
}

/**
 * Resolves a public GitHub repository and optional branch/tag/commit reference
 * to an immutable 40-character lowercase commit SHA using unauthenticated
 * public GitHub REST API requests over HTTPS.
 */
export async function resolveGitHubReference(
  parsedRepo: ParsedGitHubRepository,
  requestedRefInput: string | undefined,
  options: GitHubAcquisitionOptions = {},
): Promise<ResolvedGitHubReference> {
  const fetchImpl = options.fetch ?? fetch;
  const timeoutMs = options.apiTimeoutMs ?? DEFAULT_GITHUB_API_TIMEOUT_MS;
  const repoApiUrl = `https://api.github.com/repos/${encodeURIComponent(parsedRepo.owner)}/${encodeURIComponent(parsedRepo.repo)}`;

  const repoActive = await fetchWithAllowlistedRedirects(repoApiUrl, GITHUB_API_HOSTS, {
    fetchImpl,
    accept: 'application/vnd.github+json',
    toolVersion: options.toolVersion,
    timeoutMs,
    signal: options.signal,
  });

  let repoPayload: Record<string, unknown>;
  try {
    await assertOkGitHubResponse(repoActive.response, {
      privateMessage: `Repository "${parsedRepo.fullName}" requires authentication and cannot be scanned.`,
      rateLimitMessage: `GitHub API rate limit exceeded while resolving "${parsedRepo.fullName}".`,
      notFoundCode: 'REPOSITORY_NOT_FOUND',
      notFoundMessage: `Public GitHub repository "${parsedRepo.fullName}" was not found.`,
      notFoundHint:
        'Verify the repository exists and is public. Private repositories are not supported.',
      unexpectedStatusMessage: `GitHub API returned unexpected status ${repoActive.response.status} while inspecting "${parsedRepo.fullName}".`,
    });
    repoPayload = await readJsonResponse(
      repoActive,
      'fetching repository metadata',
      timeoutMs,
      options.signal,
    );
  } finally {
    repoActive.dispose();
  }

  if (repoPayload['private'] === true) {
    throw new SourceAcquisitionError(
      'PRIVATE_REPOSITORY_UNSUPPORTED',
      `Repository "${parsedRepo.fullName}" is private and cannot be scanned.`,
      { hint: 'InitScope supports public GitHub repositories only.' },
    );
  }

  const rawFullName = repoPayload['full_name'];
  const rawDefaultBranch = repoPayload['default_branch'];
  if (typeof rawFullName !== 'string' || typeof rawDefaultBranch !== 'string') {
    throw new SourceAcquisitionError(
      'GITHUB_API_ERROR',
      'GitHub repository metadata response is missing required fields.',
    );
  }

  const canonicalRepo = parseGitHubRepositoryInput(rawFullName);
  const defaultBranch = parseGitHubRef(rawDefaultBranch);
  const requestedRef =
    requestedRefInput !== undefined ? parseGitHubRef(requestedRefInput) : defaultBranch;

  const commitApiUrl = `https://api.github.com/repos/${encodeURIComponent(canonicalRepo.owner)}/${encodeURIComponent(canonicalRepo.repo)}/commits/${encodeURIComponent(requestedRef)}`;
  const commitActive = await fetchWithAllowlistedRedirects(commitApiUrl, GITHUB_API_HOSTS, {
    fetchImpl,
    accept: 'application/vnd.github+json',
    toolVersion: options.toolVersion,
    timeoutMs,
    signal: options.signal,
  });

  let commitPayload: Record<string, unknown>;
  try {
    await assertOkGitHubResponse(commitActive.response, {
      privateMessage: `Repository "${canonicalRepo.fullName}" requires authentication and cannot be scanned.`,
      rateLimitMessage: `GitHub API rate limit exceeded while resolving reference "${requestedRef}".`,
      notFoundCode: 'REF_NOT_FOUND',
      notFoundMessage: `Reference "${requestedRef}" was not found in "${canonicalRepo.fullName}".`,
      notFoundHint: 'Check that the branch, tag, or commit SHA exists in the public repository.',
      unexpectedStatusMessage: `GitHub API returned unexpected status ${commitActive.response.status} while resolving reference "${requestedRef}".`,
      treat422AsNotFound: true,
    });
    commitPayload = await readJsonResponse(
      commitActive,
      'resolving repository reference',
      timeoutMs,
      options.signal,
    );
  } finally {
    commitActive.dispose();
  }

  const rawSha = commitPayload['sha'];
  if (typeof rawSha !== 'string' || !FULL_COMMIT_SHA_PATTERN.test(rawSha)) {
    throw new SourceAcquisitionError(
      'GITHUB_API_ERROR',
      'GitHub did not return a valid immutable commit SHA for the requested reference.',
    );
  }

  const resolvedCommit = rawSha.toLowerCase();
  // Only populate `branch` when verified as the repository's default branch so
  // tags and abbreviated commit SHAs are never mislabeled as branches.
  const verifiedBranch = requestedRef === defaultBranch ? defaultBranch : undefined;

  return {
    owner: canonicalRepo.owner,
    repo: canonicalRepo.repo,
    repository: canonicalRepo.fullName,
    repositoryUrl: canonicalRepo.repositoryUrl,
    defaultBranch,
    requestedRef,
    resolvedCommit,
    ...(verifiedBranch !== undefined ? { branch: verifiedBranch } : {}),
  };
}

/**
 * Downloads a GitHub `.tar.gz` archive strictly for an immutable resolved commit
 * SHA into `destArchivePath` using exclusive creation (`O_CREAT | O_EXCL`),
 * active download timeout / caller abort signal across streaming, and byte limits.
 */
export async function downloadGitHubArchive(
  resolved: ResolvedGitHubReference,
  destArchivePath: string,
  options: GitHubAcquisitionOptions & { readonly limits?: ArchiveSafetyLimits } = {},
): Promise<{ readonly bytesDownloaded: number }> {
  if (!FULL_COMMIT_SHA_PATTERN.test(resolved.resolvedCommit)) {
    throw new SourceAcquisitionError(
      'INVALID_REF',
      'Archive downloads require an immutable 40-character commit SHA.',
    );
  }

  const limits = options.limits ?? { ...DEFAULT_ARCHIVE_LIMITS, ...options.archiveLimits };
  const fetchImpl = options.fetch ?? fetch;
  const timeoutMs = options.downloadTimeoutMs ?? DEFAULT_GITHUB_DOWNLOAD_TIMEOUT_MS;
  const tarballUrl = `https://api.github.com/repos/${encodeURIComponent(resolved.owner)}/${encodeURIComponent(resolved.repo)}/tarball/${encodeURIComponent(resolved.resolvedCommit)}`;

  const active = await fetchWithAllowlistedRedirects(tarballUrl, GITHUB_ARCHIVE_HOSTS, {
    fetchImpl,
    accept: 'application/vnd.github+json',
    toolVersion: options.toolVersion,
    timeoutMs,
    signal: options.signal,
  });

  const response = active.response;
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let failed = false;

  try {
    await assertOkGitHubResponse(response, {
      privateMessage: `Archive for "${resolved.repository}" requires authentication and cannot be downloaded.`,
      rateLimitMessage: `GitHub rate limit exceeded while downloading "${resolved.repository}".`,
      notFoundCode: 'REF_NOT_FOUND',
      notFoundMessage: `Source archive for commit "${resolved.resolvedCommit.slice(0, 12)}" was not found.`,
      unexpectedStatusMessage: `GitHub returned unexpected status ${response.status} while downloading source archive.`,
    });

    const contentLengthHeader = response.headers.get('content-length');
    if (contentLengthHeader !== null && /^\d+$/.test(contentLengthHeader.trim())) {
      const declaredBytes = Number(contentLengthHeader.trim());
      if (Number.isFinite(declaredBytes) && declaredBytes > limits.maxCompressedBytes) {
        await cancelBodySafely(response);
        throw new SourceAcquisitionError(
          'ARCHIVE_TOO_LARGE',
          `Repository archive exceeds the maximum compressed size limit (${limits.maxCompressedBytes} bytes).`,
        );
      }
    }

    if (response.body === null) {
      throw new SourceAcquisitionError(
        'ARCHIVE_INVALID',
        'GitHub returned an empty response body when downloading the source archive.',
      );
    }

    const exclusiveFlags = constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY;
    try {
      handle = await open(destArchivePath, exclusiveFlags, 0o600);
    } catch (error) {
      await cancelBodySafely(response);
      throw new SourceAcquisitionError(
        'WORKSPACE_ERROR',
        'Unable to create temporary file for downloaded repository archive.',
        { cause: error },
      );
    }

    reader = response.body.getReader();
    let bytesDownloaded = 0;

    while (true) {
      assertNotAborted(options.signal);
      if (active.didTimeout()) {
        throw new SourceAcquisitionError(
          'NETWORK_TIMEOUT',
          `GitHub archive download timed out after ${timeoutMs}ms.`,
          { hint: 'Check your network connection and try again.' },
        );
      }

      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value === undefined || value.byteLength === 0) {
        continue;
      }
      bytesDownloaded += value.byteLength;
      if (bytesDownloaded > limits.maxCompressedBytes) {
        await reader.cancel().catch(() => {});
        throw new SourceAcquisitionError(
          'ARCHIVE_TOO_LARGE',
          `Downloaded repository archive exceeded the maximum compressed size limit (${limits.maxCompressedBytes} bytes).`,
        );
      }
      try {
        await writeAllToHandle(handle, value);
      } catch (writeError) {
        throw new SourceAcquisitionError(
          'WORKSPACE_ERROR',
          'Unable to write downloaded repository archive to temporary storage.',
          { cause: writeError },
        );
      }
    }

    if (bytesDownloaded === 0) {
      throw new SourceAcquisitionError(
        'ARCHIVE_INVALID',
        'Downloaded repository archive is empty.',
      );
    }

    return { bytesDownloaded };
  } catch (error) {
    failed = true;
    await reader?.cancel().catch(() => {});
    if (error instanceof ScanCancelledError || error instanceof SourceAcquisitionError) {
      throw error;
    }
    if (options.signal?.aborted) {
      throw new ScanCancelledError('Repository scan was cancelled.', { cause: error });
    }
    if (active.didTimeout()) {
      throw new SourceAcquisitionError(
        'NETWORK_TIMEOUT',
        `GitHub archive download timed out after ${timeoutMs}ms.`,
        { hint: 'Check your network connection and try again.', cause: error },
      );
    }
    throw new SourceAcquisitionError(
      'ARCHIVE_INVALID',
      'Failed while streaming the downloaded repository archive.',
      { cause: error },
    );
  } finally {
    active.dispose();
    await handle?.close().catch(() => {});
    if (failed && handle !== undefined) {
      await unlink(destArchivePath).catch(() => {});
    }
  }
}
