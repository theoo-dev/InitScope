import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  downloadGitHubArchive,
  parseGitHubRepositoryInput,
  resolveGitHubReference,
  type GitHubFetchLike,
} from '../../../src/sources/index.js';
import { ScanCancelledError } from '../../../src/core/scanner/index.js';
import { buildTarGzBuffer } from '../../helpers/tar-utils.js';

const COMMIT_SHA = '0123456789abcdef0123456789abcdef01234567';

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

describe('GitHub reference resolution and archive download', () => {
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), 'initscope-gh-client-'));
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it('resolves default branch, explicit branch, tag, and commit SHA to immutable commit and downloads that SHA', async () => {
    const requestedUrls: string[] = [];
    const archiveBytes = buildTarGzBuffer([{ name: 'octocat-demo-0123456/', typeFlag: '5' }]);

    const fetchImpl: GitHubFetchLike = async (url, init) => {
      requestedUrls.push(url);
      expect(init?.redirect).toBe('manual');
      expect(new Headers(init?.headers).get('authorization')).toBeNull();

      if (url === 'https://api.github.com/repos/octocat/demo') {
        return jsonResponse({ full_name: 'octocat/demo', default_branch: 'main', private: false });
      }
      if (url.startsWith('https://api.github.com/repos/octocat/demo/commits/')) {
        return jsonResponse({ sha: COMMIT_SHA.toUpperCase() });
      }
      if (url === `https://api.github.com/repos/octocat/demo/tarball/${COMMIT_SHA}`) {
        return new Response(null, {
          status: 302,
          headers: {
            location: `https://codeload.github.com/octocat/demo/legacy.tar.gz/${COMMIT_SHA}`,
          },
        });
      }
      if (url === `https://codeload.github.com/octocat/demo/legacy.tar.gz/${COMMIT_SHA}`) {
        return new Response(new Uint8Array(archiveBytes), {
          status: 200,
          headers: { 'content-length': String(archiveBytes.byteLength) },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const parsed = parseGitHubRepositoryInput('octocat/demo');
    const resolvedDefault = await resolveGitHubReference(parsed, undefined, { fetch: fetchImpl });
    expect(resolvedDefault.requestedRef).toBe('main');
    expect(resolvedDefault.resolvedCommit).toBe(COMMIT_SHA);
    expect(resolvedDefault.branch).toBe('main');

    const resolvedTag = await resolveGitHubReference(parsed, 'v1.0.0', { fetch: fetchImpl });
    expect(resolvedTag.requestedRef).toBe('v1.0.0');
    expect(resolvedTag.resolvedCommit).toBe(COMMIT_SHA);
    expect(resolvedTag.branch).toBeUndefined();

    const resolvedShortSha = await resolveGitHubReference(parsed, '0123456', { fetch: fetchImpl });
    expect(resolvedShortSha.requestedRef).toBe('0123456');
    expect(resolvedShortSha.branch).toBeUndefined();

    const resolvedSha = await resolveGitHubReference(parsed, COMMIT_SHA, { fetch: fetchImpl });
    expect(resolvedSha.requestedRef).toBe(COMMIT_SHA);
    expect(resolvedSha.branch).toBeUndefined();

    const dest = path.join(tempRoot, 'archive.tar.gz');
    const downloaded = await downloadGitHubArchive(resolvedDefault, dest, { fetch: fetchImpl });
    expect(downloaded.bytesDownloaded).toBe(archiveBytes.byteLength);
    expect(requestedUrls).toContain(
      `https://api.github.com/repos/octocat/demo/tarball/${COMMIT_SHA}`,
    );
  });

  it('rejects missing repositories, private repositories, missing refs, rate limits, and bad payloads', async () => {
    const parsed = parseGitHubRepositoryInput('octocat/demo');

    // 404 repo
    await expect(
      resolveGitHubReference(parsed, undefined, {
        fetch: async () => new Response('', { status: 404 }),
      }),
    ).rejects.toMatchObject({ code: 'REPOSITORY_NOT_FOUND' });

    // 401 repo
    await expect(
      resolveGitHubReference(parsed, undefined, {
        fetch: async () => new Response('', { status: 401 }),
      }),
    ).rejects.toMatchObject({ code: 'PRIVATE_REPOSITORY_UNSUPPORTED' });

    // private: true in payload
    await expect(
      resolveGitHubReference(parsed, undefined, {
        fetch: async () =>
          jsonResponse({ full_name: 'octocat/demo', default_branch: 'main', private: true }),
      }),
    ).rejects.toMatchObject({ code: 'PRIVATE_REPOSITORY_UNSUPPORTED' });

    // 403 rate limited
    await expect(
      resolveGitHubReference(parsed, undefined, {
        fetch: async () =>
          new Response('', {
            status: 403,
            headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1893456000' },
          }),
      }),
    ).rejects.toMatchObject({ code: 'GITHUB_RATE_LIMITED' });

    // 429 rate limited
    await expect(
      resolveGitHubReference(parsed, undefined, {
        fetch: async () => new Response('', { status: 429 }),
      }),
    ).rejects.toMatchObject({ code: 'GITHUB_RATE_LIMITED' });

    // missing ref
    await expect(
      resolveGitHubReference(parsed, 'missing-branch', {
        fetch: async (url) =>
          url.endsWith('/demo')
            ? jsonResponse({ full_name: 'octocat/demo', default_branch: 'main', private: false })
            : new Response('', { status: 404 }),
      }),
    ).rejects.toMatchObject({ code: 'REF_NOT_FOUND' });

    // invalid commit SHA in response
    await expect(
      resolveGitHubReference(parsed, 'main', {
        fetch: async (url) =>
          url.endsWith('/demo')
            ? jsonResponse({ full_name: 'octocat/demo', default_branch: 'main', private: false })
            : jsonResponse({ sha: 'not-a-sha' }),
      }),
    ).rejects.toMatchObject({ code: 'GITHUB_API_ERROR' });
  });

  it('rejects unapproved redirects, non-HTTPS redirects, redirect loops, timeouts, and caller cancellation', async () => {
    const parsed = parseGitHubRepositoryInput('octocat/demo');

    // Unapproved redirect host
    await expect(
      resolveGitHubReference(parsed, undefined, {
        fetch: async () =>
          new Response(null, {
            status: 302,
            headers: { location: 'https://evil.example.com/repos/octocat/demo' },
          }),
      }),
    ).rejects.toMatchObject({ code: 'UNEXPECTED_REDIRECT' });

    // Non-HTTPS redirect
    await expect(
      resolveGitHubReference(parsed, undefined, {
        fetch: async () =>
          new Response(null, {
            status: 302,
            headers: { location: 'http://api.github.com/repos/octocat/demo' },
          }),
      }),
    ).rejects.toMatchObject({ code: 'UNEXPECTED_REDIRECT' });

    // Redirect loop (> MAX_REDIRECTS)
    await expect(
      resolveGitHubReference(parsed, undefined, {
        fetch: async () =>
          new Response(null, {
            status: 302,
            headers: { location: 'https://api.github.com/repos/octocat/demo' },
          }),
      }),
    ).rejects.toMatchObject({ code: 'UNEXPECTED_REDIRECT' });

    // Timeout
    await expect(
      resolveGitHubReference(parsed, undefined, {
        apiTimeoutMs: 25,
        fetch: async (_url, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
          }),
      }),
    ).rejects.toMatchObject({ code: 'NETWORK_TIMEOUT' });

    // Mid-stream download timeout (headers arrive immediately, body stalls)
    const resolved = {
      owner: 'octocat',
      repo: 'demo',
      repository: 'octocat/demo',
      repositoryUrl: 'https://github.com/octocat/demo',
      defaultBranch: 'main',
      requestedRef: 'main',
      resolvedCommit: COMMIT_SHA,
      branch: 'main',
    };
    await expect(
      downloadGitHubArchive(resolved, path.join(tempRoot, 'stalled.tar.gz'), {
        downloadTimeoutMs: 30,
        fetch: async (_url, init) => {
          const stream = new ReadableStream<Uint8Array>({
            start(streamController) {
              streamController.enqueue(new Uint8Array([1, 2, 3]));
              init?.signal?.addEventListener('abort', () => {
                streamController.error(new Error('aborted'));
              });
            },
          });
          return new Response(stream, { status: 200 });
        },
      }),
    ).rejects.toMatchObject({ code: 'NETWORK_TIMEOUT' });

    // Mid-stream caller cancellation (headers arrive immediately, caller aborts while stalled)
    const midAbortController = new AbortController();
    await expect(
      downloadGitHubArchive(resolved, path.join(tempRoot, 'aborted-mid.tar.gz'), {
        signal: midAbortController.signal,
        fetch: async (_url, init) => {
          const stream = new ReadableStream<Uint8Array>({
            start(streamController) {
              streamController.enqueue(new Uint8Array([1, 2, 3]));
              init?.signal?.addEventListener('abort', () => {
                streamController.error(new Error('caller aborted'));
              });
              setTimeout(() => midAbortController.abort(), 15);
            },
          });
          return new Response(stream, { status: 200 });
        },
      }),
    ).rejects.toBeInstanceOf(ScanCancelledError);

    // Caller cancellation before request
    const controller = new AbortController();
    controller.abort();
    await expect(
      resolveGitHubReference(parsed, undefined, {
        signal: controller.signal,
        fetch: async () => new Response(''),
      }),
    ).rejects.toBeInstanceOf(ScanCancelledError);
  });

  it('enforces compressed size limit via both Content-Length and actual streamed bytes', async () => {
    const resolved = {
      owner: 'octocat',
      repo: 'demo',
      repository: 'octocat/demo',
      repositoryUrl: 'https://github.com/octocat/demo',
      defaultBranch: 'main',
      requestedRef: 'main',
      resolvedCommit: COMMIT_SHA,
      branch: 'main',
    };

    await expect(
      downloadGitHubArchive(resolved, path.join(tempRoot, 'too-big-header.tar.gz'), {
        archiveLimits: { maxCompressedBytes: 10 },
        fetch: async () =>
          new Response(new Uint8Array(5), {
            status: 200,
            headers: { 'content-length': '11' },
          }),
      }),
    ).rejects.toMatchObject({ code: 'ARCHIVE_TOO_LARGE' });

    await expect(
      downloadGitHubArchive(resolved, path.join(tempRoot, 'too-big-stream.tar.gz'), {
        archiveLimits: { maxCompressedBytes: 10 },
        fetch: async () => new Response(new Uint8Array(15), { status: 200 }),
      }),
    ).rejects.toMatchObject({ code: 'ARCHIVE_TOO_LARGE' });
  });
});
