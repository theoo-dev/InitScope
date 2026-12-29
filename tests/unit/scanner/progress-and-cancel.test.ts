import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  ScanCancelledError,
  defaultDiscoveryFs,
  runRepositoryScan,
  type DiscoveryFsAdapter,
  type ScanProgressEvent,
} from '../../../src/index.js';

describe('runRepositoryScan progress events and AbortSignal cancellation', () => {
  let repoDir: string;

  beforeEach(async () => {
    repoDir = await mkdtemp(path.join(tmpdir(), 'initscope-progress-'));
    await mkdir(path.join(repoDir, 'src'), { recursive: true });
    await writeFile(
      path.join(repoDir, 'package.json'),
      JSON.stringify({ name: 'progress-fixture', scripts: { test: 'node --test' } }),
      'utf8',
    );
    await writeFile(
      path.join(repoDir, 'src', 'index.js'),
      'export const port = process.env.PORT;\n',
      'utf8',
    );
    await writeFile(path.join(repoDir, '.env.example'), 'PORT=\n', 'utf8');
    await writeFile(path.join(repoDir, 'README.md'), '```bash\nnpm test\n```\n', 'utf8');
  });

  afterEach(async () => {
    await rm(repoDir, { recursive: true, force: true });
  });

  it('emits all 6 real pipeline stages in order with started and completed transitions', async () => {
    const events: ScanProgressEvent[] = [];

    const result = await runRepositoryScan({
      targetPath: repoDir,
      toolVersion: '0.0.0',
      now: () => '2026-12-29T00:00:00.000Z',
      onProgress: (event) => {
        events.push(event);
      },
    });

    expect(result.report.project.name).toBe(path.basename(repoDir));
    expect(
      events.map((event) => `${event.step}/${event.totalSteps}:${event.stage}:${event.status}`),
    ).toEqual([
      '1/6:discover:started',
      '1/6:discover:completed',
      '2/6:fingerprint:started',
      '2/6:fingerprint:completed',
      '3/6:parse:started',
      '3/6:parse:completed',
      '4/6:environment:started',
      '4/6:environment:completed',
      '5/6:cross_validation:started',
      '5/6:cross_validation:completed',
      '6/6:report:started',
      '6/6:report:completed',
    ]);
  });

  it('emits skipped status for disabled environment and cross-validation stages', async () => {
    await writeFile(
      path.join(repoDir, 'initscope.config.json'),
      JSON.stringify({
        version: 1,
        checks: {
          environmentConsistency: false,
          documentationConsistency: false,
          configurationCrossValidation: false,
        },
      }),
      'utf8',
    );

    const events: ScanProgressEvent[] = [];
    await runRepositoryScan({
      targetPath: repoDir,
      toolVersion: '0.0.0',
      onProgress: (event) => {
        events.push(event);
      },
    });

    const skippedStages = events
      .filter((event) => event.status === 'skipped')
      .map((event) => event.stage);
    expect(skippedStages).toEqual(['environment', 'cross_validation']);
  });

  it('throws ScanCancelledError when aborted before scan starts', async () => {
    const controller = new AbortController();
    controller.abort();

    const events: ScanProgressEvent[] = [];
    await expect(
      runRepositoryScan({
        targetPath: repoDir,
        toolVersion: '0.0.0',
        signal: controller.signal,
        onProgress: (event) => {
          events.push(event);
        },
      }),
    ).rejects.toBeInstanceOf(ScanCancelledError);
    expect(events).toEqual([]);
  });

  it('throws ScanCancelledError cooperatively during discovery traversal', async () => {
    const controller = new AbortController();
    let readdirCalls = 0;
    const abortingFs: DiscoveryFsAdapter = {
      ...defaultDiscoveryFs,
      readdir: async (targetPath) => {
        readdirCalls += 1;
        if (readdirCalls >= 2) {
          controller.abort();
        }
        return defaultDiscoveryFs.readdir(targetPath);
      },
    };

    await expect(
      runRepositoryScan({
        targetPath: repoDir,
        toolVersion: '0.0.0',
        fs: abortingFs,
        signal: controller.signal,
      }),
    ).rejects.toBeInstanceOf(ScanCancelledError);
  });

  it('throws ScanCancelledError when aborted between pipeline stages', async () => {
    const controller = new AbortController();
    const events: ScanProgressEvent[] = [];

    await expect(
      runRepositoryScan({
        targetPath: repoDir,
        toolVersion: '0.0.0',
        signal: controller.signal,
        onProgress: (event) => {
          events.push(event);
          if (event.stage === 'fingerprint' && event.status === 'completed') {
            controller.abort();
          }
        },
      }),
    ).rejects.toBeInstanceOf(ScanCancelledError);

    expect(events.some((event) => event.stage === 'parse')).toBe(false);
  });
});
