import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { defaultCliHandlers, executeScanApplication } from '../../src/cli/handlers.js';
import * as sourcesModule from '../../src/sources/index.js';
import {
  createScanReport,
  listHistoryEntries,
  renderHistoryList,
  saveHistoryRecord,
  validateScanReport,
  type GitHubFetchLike,
} from '../../src/index.js';
import { buildTarGzBuffer } from '../helpers/tar-utils.js';

const COMMIT_SHA = '11223344556677889900aabbccddeeff00112233';

describe('GitHub scan integration and provenance backward compatibility', () => {
  let tempRoot: string;
  let localRepoDir: string;
  let workspaceBase: string;
  let historyDir: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), 'initscope-gh-int-'));
    localRepoDir = path.join(tempRoot, 'sample-app');
    workspaceBase = path.join(tempRoot, 'workspaces');
    historyDir = path.join(tempRoot, 'history');
    await mkdir(localRepoDir, { recursive: true });
    await mkdir(workspaceBase, { recursive: true });
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it('produces equivalent findings for local and GitHub snapshots with distinct provenance, records history, reads schema 1.0, and cleans up temp workspace', async () => {
    const pkgJson = JSON.stringify({
      name: 'sample-app',
      engines: { node: '^24.0.0' },
      scripts: { test: 'vitest run' },
    });
    const appJs = 'console.log(process.env.API_KEY);\n';
    const readme = '```bash\nnpm run missing\n```\n';
    const configJson = JSON.stringify({ version: 1, failurePolicy: { failOn: 'error' } });

    await writeFile(path.join(localRepoDir, 'package.json'), pkgJson, 'utf8');
    await writeFile(path.join(localRepoDir, 'app.js'), appJs, 'utf8');
    await writeFile(path.join(localRepoDir, 'README.md'), readme, 'utf8');
    await writeFile(path.join(localRepoDir, 'initscope.config.json'), configJson, 'utf8');

    const tarball = buildTarGzBuffer([
      { name: 'octocat-sample-app-1122334/', typeFlag: '5' },
      { name: 'octocat-sample-app-1122334/package.json', typeFlag: '0', content: pkgJson },
      { name: 'octocat-sample-app-1122334/app.js', typeFlag: '0', content: appJs },
      { name: 'octocat-sample-app-1122334/README.md', typeFlag: '0', content: readme },
      {
        name: 'octocat-sample-app-1122334/initscope.config.json',
        typeFlag: '0',
        content: configJson,
      },
    ]);

    const fetchImpl: GitHubFetchLike = async (url) => {
      if (url === 'https://api.github.com/repos/octocat/sample-app') {
        return new Response(
          JSON.stringify({
            full_name: 'octocat/sample-app',
            default_branch: 'main',
            private: false,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url === 'https://api.github.com/repos/octocat/sample-app/commits/main') {
        return new Response(JSON.stringify({ sha: COMMIT_SHA }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url === `https://api.github.com/repos/octocat/sample-app/tarball/${COMMIT_SHA}`) {
        return new Response(new Uint8Array(tarball), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const options = {
      profile: 'auto' as const,
      format: 'json' as const,
      noConfig: false,
      noHistory: false,
      failOn: 'error' as const,
    };

    const localRes = await executeScanApplication(
      { targetPath: localRepoDir, options },
      {
        cwd: tempRoot,
        historyDir,
        now: () => '2026-12-29T10:00:00.000Z',
        version: '0.0.0',
      },
    );

    const githubRes = await executeScanApplication(
      { github: { repository: 'octocat/sample-app' }, options },
      {
        cwd: tempRoot,
        historyDir,
        now: () => '2026-12-29T10:01:00.000Z',
        version: '0.0.0',
        githubAcquisition: {
          fetch: fetchImpl,
          tempBaseDir: workspaceBase,
        },
      },
    );

    expect(githubRes.cleanupWarning).toBeUndefined();
    expect(await readdir(workspaceBase)).toEqual([]);

    expect(localRes.scanResult.report.source).toEqual({ kind: 'local' });
    expect(githubRes.scanResult.report.source).toEqual({
      kind: 'github',
      repository: 'octocat/sample-app',
      repositoryUrl: 'https://github.com/octocat/sample-app',
      requestedRef: 'main',
      resolvedCommit: COMMIT_SHA,
    });
    expect(githubRes.scanResult.report.project).toEqual({
      name: 'sample-app',
      commit: COMMIT_SHA,
      branch: 'main',
    });

    // Findings are equivalent between local and extracted GitHub snapshot
    expect(githubRes.scanResult.report.findings).toEqual(localRes.scanResult.report.findings);
    expect(githubRes.scanResult.report.summary).toEqual(localRes.scanResult.report.summary);
    expect(validateScanReport(githubRes.scanResult.report).valid).toBe(true);

    // Seed a legacy schema 1.0 history record and confirm both 1.0 and 1.1 remain readable
    const legacyReport = createScanReport({
      schemaVersion: '1.0',
      tool: { name: 'InitScope', version: '0.0.0' },
      project: { name: 'legacy-project' },
      profiles: ['generic'],
      timestamp: '2026-12-28T10:00:00.000Z',
      ruleSetVersion: '0.1.0',
      findings: [],
    });
    await saveHistoryRecord(legacyReport, { storageDir: historyDir });

    const history = await listHistoryEntries({ storageDir: historyDir });
    expect(history.skippedCount).toBe(0);
    expect(history.entries).toHaveLength(3);
    expect(history.entries[0]?.report.source).toMatchObject({
      kind: 'github',
      repository: 'octocat/sample-app',
      resolvedCommit: COMMIT_SHA,
    });
    expect(history.entries[2]?.report.schemaVersion).toBe('1.0');

    const rendered = renderHistoryList(history, { width: 100 });
    expect(rendered).toContain('octocat/sample-app');
    expect(rendered).toContain('legacy-project');
    expect(rendered).not.toContain(workspaceBase);
  });

  it('rejects supplying both targetPath and github programmatically', async () => {
    await expect(
      executeScanApplication({
        targetPath: localRepoDir,
        github: { repository: 'octocat/sample-app' },
        options: {
          profile: 'auto',
          format: 'json',
          noConfig: false,
          noHistory: true,
          failOn: 'error',
        },
      }),
    ).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
  });

  it('delivers cleanup warnings through a custom onCleanupWarning callback without duplicate direct stderr output', async () => {
    await writeFile(
      path.join(localRepoDir, 'package.json'),
      JSON.stringify({ name: 'cleanup-demo' }),
      'utf8',
    );

    const warningText =
      'Unable to remove temporary GitHub workspace completely. Some temporary files may remain in your OS temp directory.';
    const spy = vi.spyOn(sourcesModule, 'acquireGitHubScanSource').mockResolvedValue({
      kind: 'github',
      localScanRoot: localRepoDir,
      provenance: {
        kind: 'github',
        repository: 'octocat/cleanup-demo',
        repositoryUrl: 'https://github.com/octocat/cleanup-demo',
        requestedRef: 'main',
        resolvedCommit: COMMIT_SHA,
      },
      repositoryIdentity: {
        name: 'cleanup-demo',
        remoteUrl: 'https://github.com/octocat/cleanup-demo',
        commit: COMMIT_SHA,
        branch: 'main',
      },
      projectMetadata: {
        name: 'cleanup-demo',
        commit: COMMIT_SHA,
        branch: 'main',
      },
      ownsTemporaryWorkspace: true,
      cleanup: async () => ({ cleaned: false, warning: warningText }),
    });

    try {
      // Custom callback on success path: receives warning once; stderr stays empty.
      const callbackWarnings: string[] = [];
      let customStderr = '';
      let customStdout = '';
      const customExit = await defaultCliHandlers.scan(
        {
          github: { repository: 'octocat/cleanup-demo' },
          options: {
            profile: 'auto',
            format: 'json',
            noConfig: true,
            noHistory: true,
            failOn: 'error',
          },
        },
        {
          cwd: tempRoot,
          version: '0.0.0',
          stdout: (chunk) => {
            customStdout += chunk;
          },
          stderr: (chunk) => {
            customStderr += chunk;
          },
          onCleanupWarning: (warning) => {
            callbackWarnings.push(warning);
          },
        },
      );
      expect(customExit).toBe(0);
      expect(callbackWarnings).toEqual([warningText]);
      expect(customStderr).toBe('');
      expect(JSON.parse(customStdout)).toMatchObject({
        source: { kind: 'github', repository: 'octocat/cleanup-demo' },
      });

      // Default behavior without callback: stderr receives warning exactly once.
      let defaultStderr = '';
      const defaultExit = await defaultCliHandlers.scan(
        {
          github: { repository: 'octocat/cleanup-demo' },
          options: {
            profile: 'auto',
            format: 'json',
            noConfig: true,
            noHistory: true,
            failOn: 'error',
          },
        },
        {
          cwd: tempRoot,
          version: '0.0.0',
          stdout: () => {},
          stderr: (chunk) => {
            defaultStderr += chunk;
          },
        },
      );
      expect(defaultExit).toBe(0);
      expect(defaultStderr).toBe(`Warning: ${warningText}\n`);
    } finally {
      spy.mockRestore();
    }
  });
});
