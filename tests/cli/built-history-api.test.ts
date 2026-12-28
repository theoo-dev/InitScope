import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

describe('compiled history API', () => {
  const originalCwd = process.cwd();
  let tempRoot: string | undefined;

  afterEach(async () => {
    process.chdir(originalCwd);
    if (tempRoot !== undefined) {
      await rm(tempRoot, { recursive: true, force: true });
      tempRoot = undefined;
    }
  });

  it('exports history helpers from dist/index.js and executes from an unrelated cwd', async () => {
    const distEntryUrl = pathToFileURL(path.resolve('dist/index.js')).href;
    tempRoot = await mkdtemp(path.join(tmpdir(), 'initscope-built-history-'));
    process.chdir(tempRoot);

    const api = (await import(distEntryUrl)) as typeof import('../../src/index.js');

    expect(api.DEFAULT_HISTORY_LIMIT).toBe(20);
    expect(api.HISTORY_STORAGE_VERSION).toBe('v1');
    expect(typeof api.resolveHistoryDirectory).toBe('function');
    expect(typeof api.saveHistoryRecord).toBe('function');
    expect(typeof api.listHistoryEntries).toBe('function');
    expect(typeof api.renderHistoryList).toBe('function');

    const storageDir = path.join(tempRoot, 'local-history', 'v1');
    const report = api.createScanReport({
      tool: { name: 'InitScope', version: '0.0.0' },
      project: { name: 'built-api-demo' },
      profiles: ['generic'],
      timestamp: '2026-12-28T13:36:39.000Z',
      ruleSetVersion: api.RULE_SET_VERSION,
      findings: [],
    });

    const saved = await api.saveHistoryRecord(report, {
      storageDir,
      idFactory: () => 'built-check-01',
    });
    expect(saved.saved).toBe(true);

    const listed = await api.listHistoryEntries({ storageDir });
    expect(listed.totalValidCount).toBe(1);
    expect(api.renderHistoryList(listed, { color: false, width: 80 })).toContain('built-api-demo');
  });
});
