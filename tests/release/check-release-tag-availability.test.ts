import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import {
  checkReleaseTagAvailability,
  checkReleaseTagAvailabilityFromEnv,
} from '../../packaging/check-release-tag-availability.mjs';

const VALID_TOKEN = 'ghs_super_secret_token_value_123456';
const VALID_REPO = 'theoo-dev/InitScope';
const VALID_TAG = 'v0.1.0-alpha.2';

function mockResponse(
  status: number,
  body: string | Record<string, unknown> | null = null,
  headers: Record<string, string> = {},
): Response {
  const nullBodyStatus = status === 204 || status === 205 || status === 304;
  const serialized =
    nullBodyStatus || body === null ? null : typeof body === 'string' ? body : JSON.stringify(body);
  return new Response(serialized, {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

describe('checkReleaseTagAvailability', () => {
  it('permits creation when GitHub REST API returns HTTP 404 and sends expected request metadata', async () => {
    const fetchMock = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      mockResponse(404, {
        message: 'Not Found',
      }),
    );

    const result = await checkReleaseTagAvailability({
      repository: VALID_REPO,
      tag: VALID_TAG,
      token: VALID_TOKEN,
      fetchImpl: fetchMock,
    });

    expect(result).toEqual({
      available: true,
      status: 404,
      repository: VALID_REPO,
      tag: VALID_TAG,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [calledUrl, calledInit] = fetchMock.mock.calls[0]!;
    expect(calledUrl).toBe(
      `https://api.github.com/repos/theoo-dev/InitScope/releases/tags/${VALID_TAG}`,
    );
    expect(calledInit?.method).toBe('GET');
    expect(calledInit?.redirect).toBe('error');
    const headers = calledInit?.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Bearer ${VALID_TOKEN}`);
    expect(headers.Accept).toBe('application/vnd.github+json');
    expect(headers['X-GitHub-Api-Version']).toBe('2022-11-28');
  });

  it('blocks creation when GitHub REST API returns HTTP 200', async () => {
    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(mockResponse(200, { id: 42 }));

    await expect(
      checkReleaseTagAvailability({
        repository: VALID_REPO,
        tag: VALID_TAG,
        token: VALID_TOKEN,
        fetchImpl: fetchMock,
      }),
    ).rejects.toThrow(/already exists.*HTTP 200/i);
  });

  it.each([401, 403])(
    'fails closed on authentication/permission error HTTP %i and redacts token',
    async (status) => {
      const fetchMock = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
        mockResponse(status, {
          message: `Access denied for bearer ${VALID_TOKEN}`,
        }),
      );

      let message = '';
      try {
        await checkReleaseTagAvailability({
          repository: VALID_REPO,
          tag: VALID_TAG,
          token: VALID_TOKEN,
          fetchImpl: fetchMock,
        });
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }

      expect(message).toMatch(new RegExp(`authentication or permission.*HTTP ${status}`, 'i'));
      expect(message).not.toContain(VALID_TOKEN);
      expect(message).toContain('[REDACTED]');
    },
  );

  it('fails closed on HTTP 429 rate limiting and surfaces Retry-After', async () => {
    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(
        mockResponse(429, { message: 'API rate limit exceeded' }, { 'retry-after': '60' }),
      );

    await expect(
      checkReleaseTagAvailability({
        repository: VALID_REPO,
        tag: VALID_TAG,
        token: VALID_TOKEN,
        fetchImpl: fetchMock,
      }),
    ).rejects.toThrow(/rate limit.*HTTP 429.*Retry-After: 60/i);
  });

  it.each([500, 503])('fails closed on GitHub API server failure HTTP %i', async (status) => {
    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(mockResponse(status, { message: 'Internal Server Error' }));

    await expect(
      checkReleaseTagAvailability({
        repository: VALID_REPO,
        tag: VALID_TAG,
        token: VALID_TOKEN,
        fetchImpl: fetchMock,
      }),
    ).rejects.toThrow(new RegExp(`server failure.*HTTP ${status}`, 'i'));
  });

  it.each([204, 302, 400, 422])('fails closed on unexpected HTTP status %i', async (status) => {
    const fetchMock = vi.fn<typeof globalThis.fetch>().mockResolvedValue(mockResponse(status, ''));

    await expect(
      checkReleaseTagAvailability({
        repository: VALID_REPO,
        tag: VALID_TAG,
        token: VALID_TOKEN,
        fetchImpl: fetchMock,
      }),
    ).rejects.toThrow(new RegExp(`unexpected.*HTTP ${status}`, 'i'));
  });

  it('fails closed on network errors and redacts token from thrown error text', async () => {
    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockRejectedValue(new Error(`connect ECONNRESET using ${VALID_TOKEN}`));

    let message = '';
    try {
      await checkReleaseTagAvailability({
        repository: VALID_REPO,
        tag: VALID_TAG,
        token: VALID_TOKEN,
        fetchImpl: fetchMock,
      });
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }

    expect(message).toMatch(/unable to verify.*network error/i);
    expect(message).not.toContain(VALID_TOKEN);
    expect(message).toContain('[REDACTED]');
  });

  it('rejects missing or invalid environment configuration before calling fetch', async () => {
    const fetchMock = vi.fn<typeof globalThis.fetch>();

    const invalidEnvs: Array<{
      readonly label: string;
      readonly env: Readonly<Record<string, string | undefined>>;
      readonly pattern: RegExp;
    }> = [
      {
        label: 'missing GITHUB_REPOSITORY',
        env: { RELEASE_TAG: VALID_TAG, GH_TOKEN: VALID_TOKEN },
        pattern: /GITHUB_REPOSITORY/i,
      },
      {
        label: 'malformed GITHUB_REPOSITORY',
        env: { GITHUB_REPOSITORY: 'no-slash', RELEASE_TAG: VALID_TAG, GH_TOKEN: VALID_TOKEN },
        pattern: /GITHUB_REPOSITORY/i,
      },
      {
        label: 'traversal GITHUB_REPOSITORY',
        env: { GITHUB_REPOSITORY: '../repo', RELEASE_TAG: VALID_TAG, GH_TOKEN: VALID_TOKEN },
        pattern: /GITHUB_REPOSITORY/i,
      },
      {
        label: 'missing RELEASE_TAG',
        env: { GITHUB_REPOSITORY: VALID_REPO, GH_TOKEN: VALID_TOKEN },
        pattern: /RELEASE_TAG/i,
      },
      {
        label: 'slash in RELEASE_TAG',
        env: {
          GITHUB_REPOSITORY: VALID_REPO,
          RELEASE_TAG: 'v0.1.0/../../x',
          GH_TOKEN: VALID_TOKEN,
        },
        pattern: /RELEASE_TAG/i,
      },
      {
        label: 'missing GH_TOKEN',
        env: { GITHUB_REPOSITORY: VALID_REPO, RELEASE_TAG: VALID_TAG },
        pattern: /GH_TOKEN/i,
      },
      {
        label: 'whitespace GH_TOKEN',
        env: { GITHUB_REPOSITORY: VALID_REPO, RELEASE_TAG: VALID_TAG, GH_TOKEN: '   ' },
        pattern: /GH_TOKEN/i,
      },
    ];

    for (const testCase of invalidEnvs) {
      await expect(
        checkReleaseTagAvailabilityFromEnv(testCase.env, { fetchImpl: fetchMock }),
        testCase.label,
      ).rejects.toThrow(testCase.pattern);
    }

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('exits non-zero via CLI invocation when required environment variables are missing and never echoes secrets', () => {
    const scriptPath = path.resolve('packaging/check-release-tag-availability.mjs');
    const cleanEnv: Record<string, string | undefined> = { ...process.env };
    delete cleanEnv.GITHUB_REPOSITORY;
    delete cleanEnv.RELEASE_TAG;
    cleanEnv.GH_TOKEN = VALID_TOKEN;

    const run = spawnSync(process.execPath, [scriptPath], {
      env: cleanEnv,
      encoding: 'utf8',
    });

    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(/GITHUB_REPOSITORY/i);
    expect(run.stdout).not.toContain(VALID_TOKEN);
    expect(run.stderr).not.toContain(VALID_TOKEN);
  });
});
