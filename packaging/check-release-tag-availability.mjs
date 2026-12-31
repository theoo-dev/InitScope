import path from 'node:path';
import { URL, fileURLToPath } from 'node:url';

export const DEFAULT_GITHUB_API_BASE_URL = 'https://api.github.com';
export const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const RELEASE_TAG_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const MAX_DIAGNOSTIC_LENGTH = 200;

function sanitizeText(text, token) {
  let sanitized = String(text ?? '');
  if (typeof token === 'string' && token.length > 0) {
    sanitized = sanitized.replaceAll(token, '[REDACTED]');
  }
  sanitized = sanitized.replaceAll(/[\r\n\t]+/g, ' ').trim();
  // Strip ASCII control characters so logs remain clean and single-line.
  sanitized = [...sanitized]
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code >= 0x20 && code !== 0x7f;
    })
    .join('');
  if (sanitized.length > MAX_DIAGNOSTIC_LENGTH) {
    return `${sanitized.slice(0, MAX_DIAGNOSTIC_LENGTH)}...`;
  }
  return sanitized;
}

function validateConfig({ repository, tag, token, apiBaseUrl, timeoutMs }) {
  if (typeof repository !== 'string' || !REPOSITORY_PATTERN.test(repository)) {
    throw new Error(
      `Invalid or missing GITHUB_REPOSITORY (expected 'owner/repo'): ${sanitizeText(repository, token)}`,
    );
  }
  const [owner, repo] = repository.split('/');
  if (
    owner === '.' ||
    owner === '..' ||
    repo === '.' ||
    repo === '..' ||
    owner.length === 0 ||
    repo.length === 0
  ) {
    throw new Error(`Invalid GITHUB_REPOSITORY segments: ${sanitizeText(repository, token)}`);
  }

  if (typeof tag !== 'string' || !RELEASE_TAG_PATTERN.test(tag) || tag.includes('..')) {
    throw new Error(`Invalid or missing RELEASE_TAG: ${sanitizeText(tag, token)}`);
  }

  if (typeof token !== 'string' || token.trim().length === 0) {
    throw new Error('Missing required GH_TOKEN environment variable.');
  }

  let parsedBaseUrl;
  try {
    parsedBaseUrl = new URL(apiBaseUrl);
  } catch {
    throw new Error(`Invalid GitHub API base URL: ${sanitizeText(apiBaseUrl, token)}`);
  }
  if (parsedBaseUrl.protocol !== 'https:' && parsedBaseUrl.protocol !== 'http:') {
    throw new Error(`Unsupported GitHub API URL protocol: ${parsedBaseUrl.protocol}`);
  }

  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error(`Invalid request timeout (expected positive number): ${String(timeoutMs)}`);
  }

  return {
    owner,
    repo,
    normalizedBaseUrl: parsedBaseUrl.toString().replace(/\/+$/, ''),
  };
}

async function readDiagnosticMessage(response, token) {
  try {
    const raw = await response.text();
    if (raw.trim().length === 0) {
      return '';
    }
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && typeof parsed.message === 'string') {
        return sanitizeText(parsed.message, token);
      }
    } catch {
      // Fall back to sanitized raw text excerpt when response body is not JSON.
    }
    return sanitizeText(raw, token);
  } catch {
    return '';
  }
}

function formatDiagnosticSuffix(detail) {
  return detail.length > 0 ? ` Details: ${detail}` : '';
}

/**
 * Checks whether a GitHub Release already exists for the specified tag via the
 * GitHub REST API (`GET /repos/{owner}/{repo}/releases/tags/{tag}`).
 *
 * Strictly fail-closed: only HTTP 404 permits release creation.
 */
export async function checkReleaseTagAvailability({
  repository,
  tag,
  token,
  fetchImpl = globalThis.fetch,
  apiBaseUrl = DEFAULT_GITHUB_API_BASE_URL,
  timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
}) {
  const { owner, repo, normalizedBaseUrl } = validateConfig({
    repository,
    tag,
    token,
    apiBaseUrl,
    timeoutMs,
  });

  if (typeof fetchImpl !== 'function') {
    throw new Error('Global fetch implementation is unavailable.');
  }

  const url = `${normalizedBaseUrl}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases/tags/${encodeURIComponent(tag)}`;

  let response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      redirect: 'error',
      signal: globalThis.AbortSignal.timeout(timeoutMs),
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'InitScope-Release-Check',
      },
    });
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : String(error);
    const detail = sanitizeText(rawMessage, token);
    // eslint-disable-next-line preserve-caught-error -- original error is sanitized so GH_TOKEN can never leak via .cause
    throw new Error(
      `Unable to verify whether a GitHub Release exists for tag '${tag}' due to a network error.${formatDiagnosticSuffix(detail)}`,
    );
  }

  const status = response?.status;
  if (!Number.isInteger(status)) {
    throw new Error(
      `Unable to verify whether a GitHub Release exists for tag '${tag}': invalid HTTP response.`,
    );
  }

  if (status === 404) {
    return {
      available: true,
      status: 404,
      repository,
      tag,
    };
  }

  if (status === 200) {
    throw new Error(
      `A GitHub Release already exists for tag '${tag}' (HTTP 200). Refusing to overwrite.`,
    );
  }

  const detail = await readDiagnosticMessage(response, token);

  if (status === 401 || status === 403) {
    throw new Error(
      `Authentication or permission error while checking GitHub Release for tag '${tag}' (HTTP ${status}).${formatDiagnosticSuffix(detail)}`,
    );
  }

  if (status === 429) {
    const retryAfter = response.headers?.get?.('retry-after');
    const safeRetryAfter =
      typeof retryAfter === 'string' && retryAfter.trim().length > 0
        ? ` Retry-After: ${sanitizeText(retryAfter, token)}.`
        : '';
    throw new Error(
      `GitHub API rate limit exceeded while checking release for tag '${tag}' (HTTP 429).${safeRetryAfter}${formatDiagnosticSuffix(detail)}`,
    );
  }

  if (status >= 500 && status <= 599) {
    throw new Error(
      `GitHub API server failure while checking release for tag '${tag}' (HTTP ${status}).${formatDiagnosticSuffix(detail)}`,
    );
  }

  throw new Error(
    `Unexpected GitHub API response while checking release for tag '${tag}' (HTTP ${status}).${formatDiagnosticSuffix(detail)}`,
  );
}

/**
 * Reads `GITHUB_REPOSITORY`, `RELEASE_TAG`, and `GH_TOKEN` from the environment
 * and checks release-tag availability.
 */
export async function checkReleaseTagAvailabilityFromEnv(env = process.env, options = {}) {
  return checkReleaseTagAvailability({
    repository: env.GITHUB_REPOSITORY,
    tag: env.RELEASE_TAG,
    token: env.GH_TOKEN,
    ...options,
  });
}

const isDirectRun =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  try {
    const result = await checkReleaseTagAvailabilityFromEnv(process.env);
    console.log(
      `No existing GitHub Release found for tag '${result.tag}' in ${result.repository} (HTTP ${result.status}).`,
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
