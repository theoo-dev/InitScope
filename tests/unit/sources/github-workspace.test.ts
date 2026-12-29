import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ScanCancelledError } from '../../../src/core/scanner/index.js';
import {
  acquireGitHubScanSource,
  createTemporaryWorkspace,
  type GitHubFetchLike,
} from '../../../src/sources/index.js';
import { buildPaxRecord, buildTarGzBuffer } from '../../helpers/tar-utils.js';

const COMMIT_SHA = 'abcdef0123456789abcdef0123456789abcdef01';

describe('temporary GitHub workspace isolation and cleanup', () => {
  let tempRoot: string;
  let workspaceBase: string;
  let historyDir: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), 'initscope-ws-test-'));
    workspaceBase = path.join(tempRoot, 'workspaces');
    historyDir = path.join(tempRoot, 'history');
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it('rejects a workspace base directory inside the history directory without creating stray folders, while allowing an ancestor base', async () => {
    const insideHistory = path.join(historyDir, 'nested-temp');
    await expect(
      createTemporaryWorkspace({
        tempBaseDir: insideHistory,
        historyDir,
      }),
    ).rejects.toMatchObject({ code: 'WORKSPACE_ERROR' });
    expect(existsSync(insideHistory)).toBe(false);

    // Ancestor base directory containing historyDir as a child is allowed
    const ancestorWs = await createTemporaryWorkspace({
      tempBaseDir: tempRoot,
      historyDir: path.join(tempRoot, 'child-history'),
    });
    expect(existsSync(ancestorWs.workspaceDir)).toBe(true);
    expect(await ancestorWs.cleanup()).toEqual({ cleaned: true });
  });

  it('cleans up idempotently and removes workspace after successful acquisition, bad archive, download error, and cancellation', async () => {
    const ws = await createTemporaryWorkspace({ tempBaseDir: workspaceBase, historyDir });
    expect(existsSync(ws.workspaceDir)).toBe(true);
    expect(await ws.cleanup()).toEqual({ cleaned: true });
    expect(existsSync(ws.workspaceDir)).toBe(false);
    // idempotent
    expect(await ws.cleanup()).toEqual({ cleaned: true });

    // Malicious archive cleans up automatically
    const badFetch: GitHubFetchLike = async (url) => {
      if (url.endsWith('/demo')) {
        return new Response(
          JSON.stringify({ full_name: 'octocat/demo', default_branch: 'main', private: false }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes('/commits/')) {
        return new Response(JSON.stringify({ sha: COMMIT_SHA }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      const badTar = buildTarGzBuffer([
        { name: 'repo/', typeFlag: '5' },
        { name: 'repo/../escape.txt', typeFlag: '0', content: 'bad' },
      ]);
      return new Response(new Uint8Array(badTar), { status: 200 });
    };

    await expect(
      acquireGitHubScanSource(
        { repository: 'octocat/demo' },
        { fetch: badFetch, tempBaseDir: workspaceBase, historyDir },
      ),
    ).rejects.toMatchObject({ code: 'ARCHIVE_SECURITY_VIOLATION' });
    expect(await readdir(workspaceBase)).toEqual([]);

    // Download error cleans up automatically
    const failDownloadFetch: GitHubFetchLike = async (url) => {
      if (url.endsWith('/demo')) {
        return new Response(
          JSON.stringify({ full_name: 'octocat/demo', default_branch: 'main', private: false }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes('/commits/')) {
        return new Response(JSON.stringify({ sha: COMMIT_SHA }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('', { status: 500 });
    };

    await expect(
      acquireGitHubScanSource(
        { repository: 'octocat/demo' },
        { fetch: failDownloadFetch, tempBaseDir: workspaceBase, historyDir },
      ),
    ).rejects.toMatchObject({ code: 'GITHUB_API_ERROR' });
    expect(await readdir(workspaceBase)).toEqual([]);

    // Cancellation cleans up automatically
    const controller = new AbortController();
    const abortFetch: GitHubFetchLike = async (url) => {
      if (url.endsWith('/demo')) {
        return new Response(
          JSON.stringify({ full_name: 'octocat/demo', default_branch: 'main', private: false }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes('/commits/')) {
        return new Response(JSON.stringify({ sha: COMMIT_SHA }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      controller.abort();
      return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    };

    await expect(
      acquireGitHubScanSource(
        { repository: 'octocat/demo' },
        {
          fetch: abortFetch,
          tempBaseDir: workspaceBase,
          historyDir,
          signal: controller.signal,
        },
      ),
    ).rejects.toBeInstanceOf(ScanCancelledError);
    expect(await readdir(workspaceBase)).toEqual([]);

    // Global PAX header with path override is rejected and workspace is cleaned up
    const globalPaxOverrideFetch: GitHubFetchLike = async (url) => {
      if (url.endsWith('/demo')) {
        return new Response(
          JSON.stringify({ full_name: 'octocat/demo', default_branch: 'main', private: false }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes('/commits/')) {
        return new Response(JSON.stringify({ sha: COMMIT_SHA }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      const globalPaxTar = buildTarGzBuffer([
        {
          name: 'pax_global_header',
          typeFlag: 'g',
          content: buildPaxRecord('path', 'repo/override.txt'),
        },
        { name: 'repo/', typeFlag: '5' },
        { name: 'repo/file.txt', typeFlag: '0', content: 'data' },
      ]);
      return new Response(new Uint8Array(globalPaxTar), { status: 200 });
    };

    await expect(
      acquireGitHubScanSource(
        { repository: 'octocat/demo' },
        { fetch: globalPaxOverrideFetch, tempBaseDir: workspaceBase, historyDir },
      ),
    ).rejects.toMatchObject({ code: 'ARCHIVE_SECURITY_VIOLATION' });
    expect(await readdir(workspaceBase)).toEqual([]);
  });
});
