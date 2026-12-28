import { constants } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  DEFAULT_HISTORY_LIMIT,
  HISTORY_STORAGE_VERSION,
  HistoryError,
  REPORT_SCHEMA_VERSION,
  RULE_SET_VERSION,
  createScanReport,
  defaultHistoryFs,
  listHistoryEntries,
  resolveHistoryDirectory,
  saveHistoryRecord,
  validateScanReport,
  type DiscoveryDirentLike,
  type DiscoveryLstatLike,
  type Finding,
  type HistoryFsAdapter,
} from '../../../src/index.js';

function makeReport(
  overrides: {
    readonly projectName?: string;
    readonly timestamp?: string;
    readonly profiles?: readonly ('node' | 'php' | 'java' | 'full-stack' | 'library' | 'generic')[];
    readonly findings?: readonly Finding[];
  } = {},
) {
  return createScanReport({
    tool: { name: 'InitScope', version: '0.0.0' },
    project: { name: overrides.projectName ?? 'history-demo' },
    profiles: overrides.profiles ?? ['node'],
    timestamp: overrides.timestamp ?? '2026-12-28T13:36:39.000Z',
    ruleSetVersion: RULE_SET_VERSION,
    findings: overrides.findings ?? [],
  });
}

describe('resolveHistoryDirectory', () => {
  it('resolves Windows LOCALAPPDATA, APPDATA fallback, and homeDir fallback', () => {
    expect(
      resolveHistoryDirectory({
        platform: 'win32',
        env: {
          LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local',
          APPDATA: 'C:\\Users\\Alice\\AppData\\Roaming',
        },
        homeDir: 'C:\\Users\\Alice',
      }),
    ).toBe(`C:\\Users\\Alice\\AppData\\Local\\InitScope\\history\\${HISTORY_STORAGE_VERSION}`);

    expect(
      resolveHistoryDirectory({
        platform: 'win32',
        env: {
          LOCALAPPDATA: '   ',
          APPDATA: 'C:\\Users\\Alice\\AppData\\Roaming',
        },
        homeDir: 'C:\\Users\\Alice',
      }),
    ).toBe(`C:\\Users\\Alice\\AppData\\Roaming\\InitScope\\history\\${HISTORY_STORAGE_VERSION}`);

    expect(
      resolveHistoryDirectory({
        platform: 'win32',
        env: {
          LOCALAPPDATA: 'relative\\path',
          APPDATA: 'bad\0path',
        },
        homeDir: 'C:\\Users\\Alice',
      }),
    ).toBe(`C:\\Users\\Alice\\AppData\\Local\\InitScope\\history\\${HISTORY_STORAGE_VERSION}`);
  });

  it('resolves non-Windows absolute XDG_STATE_HOME and falls back to ~/.local/state when missing or relative', () => {
    expect(
      resolveHistoryDirectory({
        platform: 'linux',
        env: { XDG_STATE_HOME: '/var/lib/alice/state' },
        homeDir: '/home/alice',
      }),
    ).toBe(`/var/lib/alice/state/initscope/history/${HISTORY_STORAGE_VERSION}`);

    expect(
      resolveHistoryDirectory({
        platform: 'linux',
        env: { XDG_STATE_HOME: 'relative/state' },
        homeDir: '/home/alice',
      }),
    ).toBe(`/home/alice/.local/state/initscope/history/${HISTORY_STORAGE_VERSION}`);

    expect(
      resolveHistoryDirectory({
        platform: 'darwin',
        env: {},
        homeDir: '/Users/alice',
      }),
    ).toBe(`/Users/alice/.local/state/initscope/history/${HISTORY_STORAGE_VERSION}`);
  });

  it('throws HISTORY_WRITE_FAILED when no valid absolute path can be resolved', () => {
    expect(() =>
      resolveHistoryDirectory({
        platform: 'linux',
        env: {},
        homeDir: '   ',
      }),
    ).toThrowError(HistoryError);

    expect(() =>
      resolveHistoryDirectory({
        platform: 'linux',
        env: {},
        homeDir: 'relative/home',
      }),
    ).toThrowError(HistoryError);

    expect(() =>
      resolveHistoryDirectory({
        platform: 'win32',
        env: {},
        homeDir: 'relative\\home',
      }),
    ).toThrowError(HistoryError);
  });
});

describe('saveHistoryRecord and listHistoryEntries', () => {
  let tempRoot: string;
  let historyDir: string;
  let repoDir: string;

  beforeEach(async () => {
    tempRoot = await realpath(await mkdtemp(path.join(tmpdir(), 'initscope-history-test-')));
    historyDir = path.join(tempRoot, 'state', 'history', 'v1');
    repoDir = path.join(tempRoot, 'repo');
    await mkdir(repoDir, { recursive: true });
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it('saves a schema-valid canonical ScanReport with UTC+UUID filename and reads it back', async () => {
    const report = makeReport({
      projectName: 'acme-app',
      timestamp: '2026-12-28T13:36:39.000Z',
      findings: [
        {
          ruleId: 'ENV001',
          category: 'environment',
          status: 'warning',
          severity: 'warning',
          title: 'Missing example var',
          message: 'PORT is missing from .env.example.',
          evidence: 'ref=PORT',
          file: 'src/index.ts',
          line: 4,
          recommendation: 'Add PORT to .env.example.',
          confidence: 'high',
        },
      ],
    });

    const saveResult = await saveHistoryRecord(report, {
      storageDir: historyDir,
      targetRepositoryRoot: repoDir,
      idFactory: () => '550e8400-e29b-41d4-a716-446655440000',
    });

    expect(saveResult.saved).toBe(true);
    if (!saveResult.saved) {
      return;
    }

    expect(saveResult.entry.id).toBe('20261228T133639000Z_550e8400-e29b-41d4-a716-446655440000');
    const files = await readdir(historyDir);
    expect(files).toEqual(['20261228T133639000Z_550e8400-e29b-41d4-a716-446655440000.json']);
    const firstFile = files[0];
    if (firstFile === undefined) {
      expect.unreachable('Expected saved history file');
    }

    const rawText = await readFile(path.join(historyDir, firstFile), 'utf8');
    expect(rawText).not.toContain(repoDir);
    expect(rawText).not.toContain(historyDir);

    const parsed = JSON.parse(rawText) as Record<string, unknown>;
    expect(parsed['schemaVersion']).toBe(REPORT_SCHEMA_VERSION);
    expect(parsed['ruleSetVersion']).toBe(RULE_SET_VERSION);
    expect('historyId' in parsed).toBe(false);
    expect(validateScanReport(parsed).valid).toBe(true);

    const listed = await listHistoryEntries({ storageDir: historyDir });
    expect(listed.totalValidCount).toBe(1);
    expect(listed.skippedCount).toBe(0);
    expect(listed.entries[0]?.id).toBe(saveResult.entry.id);
    expect(listed.entries[0]?.report.project.name).toBe('acme-app');
    expect(await readdir(repoDir)).toEqual([]);
  });

  it('uses mkdir mode 0o700, O_CREAT | O_EXCL | O_WRONLY, mode 0o600, and retries colliding IDs', async () => {
    let observedMkdirMode: number | undefined;
    let observedOpenFlags: number | undefined;
    let observedOpenMode: number | undefined;
    const ids = ['colliding-id', 'unique-id'];
    let idIndex = 0;
    let openAttempts = 0;

    const fsAdapter: HistoryFsAdapter = {
      ...defaultHistoryFs,
      mkdir: async (_target, opts) => {
        observedMkdirMode = opts.mode;
        await defaultHistoryFs.mkdir(_target, opts);
      },
      openExclusive: async (targetPath, flags, mode) => {
        openAttempts += 1;
        observedOpenFlags = flags;
        observedOpenMode = mode;
        if (openAttempts === 1) {
          throw Object.assign(new Error('Already exists'), { code: 'EEXIST' });
        }
        return defaultHistoryFs.openExclusive(targetPath, flags, mode);
      },
    };

    const result = await saveHistoryRecord(makeReport(), {
      storageDir: historyDir,
      fs: fsAdapter,
      idFactory: () => ids[idIndex++] ?? 'fallback-id',
    });

    expect(result.saved).toBe(true);
    if (result.saved) {
      expect(result.entry.id).toBe('20261228T133639000Z_unique-id');
    }
    expect(observedMkdirMode).toBe(0o700);
    expect(observedOpenFlags).toBe(constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY);
    expect(observedOpenMode).toBe(0o600);
    expect(openAttempts).toBe(2);
  });

  it('refuses to overwrite and fails cleanly when ID collisions exhaust retries', async () => {
    const collidingFs: HistoryFsAdapter = {
      ...defaultHistoryFs,
      openExclusive: async () => {
        throw Object.assign(new Error('Already exists'), { code: 'EEXIST' });
      },
    };

    await expect(
      saveHistoryRecord(makeReport(), {
        storageDir: historyDir,
        fs: collidingFs,
        idFactory: () => 'same-id',
      }),
    ).rejects.toMatchObject({ code: 'HISTORY_WRITE_FAILED' });
  });

  it('skips persistence without creating directories when resolved storage dir is inside the scanned repository', async () => {
    const nestedHistoryDir = path.join(repoDir, '.initscope-history', 'v1');
    const result = await saveHistoryRecord(makeReport(), {
      storageDir: nestedHistoryDir,
      targetRepositoryRoot: repoDir,
    });

    expect(result.saved).toBe(false);
    if (!result.saved) {
      expect(result.reason).toBe('STORAGE_INSIDE_TARGET_REPO');
      expect(result.warning.toLowerCase()).toContain('inside the scanned repository');
      expect(result.warning).not.toContain(repoDir);
    }
    expect(await readdir(repoDir)).toEqual([]);
  });

  it('returns an empty result for a missing history directory', async () => {
    const missingDir = path.join(tempRoot, 'does-not-exist');
    const result = await listHistoryEntries({ storageDir: missingDir });
    expect(result).toEqual({
      entries: [],
      totalValidCount: 0,
      skippedCount: 0,
      diagnostics: [],
      diagnosticsSuppressed: 0,
    });
  });

  it('orders entries newest-first with deterministic ID tie-breaker and respects limit', async () => {
    await saveHistoryRecord(makeReport({ timestamp: '2026-12-28T10:00:00.000Z' }), {
      storageDir: historyDir,
      idFactory: () => '00000000-0000-4000-8000-000000000001',
    });
    await saveHistoryRecord(makeReport({ timestamp: '2026-12-28T12:00:00.000Z' }), {
      storageDir: historyDir,
      idFactory: () => '00000000-0000-4000-8000-00000000000b',
    });
    await saveHistoryRecord(makeReport({ timestamp: '2026-12-28T12:00:00.000Z' }), {
      storageDir: historyDir,
      idFactory: () => '00000000-0000-4000-8000-00000000000a',
    });

    expect(DEFAULT_HISTORY_LIMIT).toBe(20);
    const full = await listHistoryEntries({ storageDir: historyDir });
    expect(full.totalValidCount).toBe(3);
    expect(full.entries.map((entry) => entry.id)).toEqual([
      '20261228T120000000Z_00000000-0000-4000-8000-00000000000a',
      '20261228T120000000Z_00000000-0000-4000-8000-00000000000b',
      '20261228T100000000Z_00000000-0000-4000-8000-000000000001',
    ]);

    const limited = await listHistoryEntries({ storageDir: historyDir, limit: 2 });
    expect(limited.totalValidCount).toBe(3);
    expect(limited.entries).toHaveLength(2);
  });

  it('ignores unrelated files/directories and skips malformed JSON, schema-invalid, and oversized records', async () => {
    await mkdir(historyDir, { recursive: true });
    await saveHistoryRecord(makeReport({ projectName: 'valid-repo' }), {
      storageDir: historyDir,
      idFactory: () => 'valid-0001',
    });
    // Unrelated files and directory
    await writeFile(path.join(historyDir, 'notes.txt'), 'ignore me', 'utf8');
    await writeFile(path.join(historyDir, 'random.json'), '{}', 'utf8');
    await mkdir(path.join(historyDir, '20261228T133639000Z_subdir.json'));

    // Malformed JSON record
    await writeFile(
      path.join(historyDir, '20261228T133639000Z_badjson-1.json'),
      '{ broken json',
      'utf8',
    );
    // Schema-invalid record
    await writeFile(
      path.join(historyDir, '20261228T133639000Z_badschema-1.json'),
      JSON.stringify({ schemaVersion: '1.0', extra: true }),
      'utf8',
    );

    const listed = await listHistoryEntries({ storageDir: historyDir, maxRecordBytes: 10_000 });
    expect(listed.totalValidCount).toBe(1);
    expect(listed.entries[0]?.report.project.name).toBe('valid-repo');
    expect(listed.skippedCount).toBe(2);
    expect(listed.diagnostics.map((d) => d.code).sort()).toEqual([
      'INVALID_REPORT_SCHEMA',
      'MALFORMED_JSON',
    ]);
    for (const diagnostic of listed.diagnostics) {
      expect(diagnostic.message).not.toContain(historyDir);
      expect(diagnostic.message).not.toContain('broken json');
    }

    // Small record-byte cap skips even the valid record safely
    const bounded = await listHistoryEntries({ storageDir: historyDir, maxRecordBytes: 20 });
    expect(bounded.totalValidCount).toBe(0);
    expect(bounded.skippedCount).toBe(3);
    expect(bounded.diagnostics.some((d) => d.code === 'RECORD_TOO_LARGE')).toBe(true);
  });

  it('never follows symlinked history entries and skips them with SYMLINK_SKIPPED', async () => {
    const symlinkName = '20261228T133639000Z_symlink-1.json';
    const fakeDir: DiscoveryLstatLike = {
      isDirectory: () => true,
      isFile: () => false,
      isSymbolicLink: () => false,
      size: 0,
    };
    const fakeDirent: DiscoveryDirentLike = {
      name: symlinkName,
      isDirectory: () => false,
      isFile: () => false,
      isSymbolicLink: () => true,
    };
    let opened = false;
    const fsAdapter: HistoryFsAdapter = {
      ...defaultHistoryFs,
      lstat: async () => fakeDir,
      realpath: async (p) => p,
      readdir: async () => [fakeDirent],
      open: async () => {
        opened = true;
        throw new Error('must never open symlinked history entry');
      },
    };

    const listed = await listHistoryEntries({ storageDir: historyDir, fs: fsAdapter });
    expect(opened).toBe(false);
    expect(listed.entries).toEqual([]);
    expect(listed.skippedCount).toBe(1);
    expect(listed.diagnostics[0]?.code).toBe('SYMLINK_SKIPPED');
  });

  it('surfaces HISTORY_READ_FAILED without leaking paths for inaccessible history directory', async () => {
    const deniedFs: HistoryFsAdapter = {
      ...defaultHistoryFs,
      lstat: async () => {
        throw Object.assign(new Error(`EACCES: ${historyDir}`), { code: 'EACCES' });
      },
    };

    try {
      await listHistoryEntries({ storageDir: historyDir, fs: deniedFs });
      expect.unreachable('Expected HISTORY_READ_FAILED');
    } catch (error) {
      expect(error).toBeInstanceOf(HistoryError);
      const historyError = error as HistoryError;
      expect(historyError.code).toBe('HISTORY_READ_FAILED');
      expect(historyError.message).not.toContain(historyDir);
    }
  });

  it('cleans up partial files on write failure and reports partialFileMayRemain when unlink fails', async () => {
    const writeError = Object.assign(new Error('Disk full'), { code: 'ENOSPC' });
    const unlinkError = Object.assign(new Error('Permission denied'), { code: 'EACCES' });
    const events: string[] = [];

    const fsAdapter: HistoryFsAdapter = {
      ...defaultHistoryFs,
      openExclusive: async () => {
        events.push('open');
        return {
          writeFile: async () => {
            events.push('write');
            throw writeError;
          },
          close: async () => {
            events.push('close');
          },
        };
      },
      unlink: async () => {
        events.push('unlink');
        throw unlinkError;
      },
    };

    try {
      await saveHistoryRecord(makeReport(), {
        storageDir: historyDir,
        fs: fsAdapter,
        idFactory: () => 'partial-1',
      });
      expect.unreachable('Expected HISTORY_WRITE_FAILED');
    } catch (error) {
      expect(error).toBeInstanceOf(HistoryError);
      const historyError = error as HistoryError;
      expect(historyError.code).toBe('HISTORY_WRITE_FAILED');
      expect(historyError.cause).toBe(writeError);
      expect(historyError.cleanupCause).toBe(unlinkError);
      expect(historyError.partialFileMayRemain).toBe(true);
      expect(historyError.message).not.toContain(historyDir);
    }

    expect(events).toEqual(['open', 'write', 'close', 'unlink']);
  });

  it('rejects invalid limit, invalid maxRecordBytes, symlinked storage dir, and invalid report payload', async () => {
    await expect(listHistoryEntries({ storageDir: historyDir, limit: 0 })).rejects.toMatchObject({
      code: 'HISTORY_READ_FAILED',
    });
    await expect(
      listHistoryEntries({ storageDir: historyDir, maxRecordBytes: 0 }),
    ).rejects.toMatchObject({ code: 'HISTORY_READ_FAILED' });

    const symlinkStorageFs: HistoryFsAdapter = {
      ...defaultHistoryFs,
      lstat: async () => ({
        isDirectory: () => false,
        isFile: () => false,
        isSymbolicLink: () => true,
        size: 0,
      }),
    };
    await expect(
      listHistoryEntries({ storageDir: historyDir, fs: symlinkStorageFs }),
    ).rejects.toMatchObject({ code: 'HISTORY_READ_FAILED' });

    // Ancestor realpath inside target repo skips persistence safely without creating dirs
    const aliasDir = path.join(tempRoot, 'alias-dir');
    const aliasFs: HistoryFsAdapter = {
      ...defaultHistoryFs,
      realpath: async (targetPath) =>
        path.resolve(targetPath) === path.resolve(aliasDir)
          ? repoDir
          : defaultHistoryFs.realpath(targetPath),
    };
    const skippedAlias = await saveHistoryRecord(makeReport(), {
      storageDir: path.join(aliasDir, 'nested', 'v1'),
      targetRepositoryRoot: repoDir,
      fs: aliasFs,
    });
    expect(skippedAlias.saved).toBe(false);

    // Invalid report throws ReportValidationError without writing to disk
    const invalidReport = { ...makeReport(), schemaVersion: '9.9' } as unknown as ReturnType<
      typeof makeReport
    >;
    await expect(
      saveHistoryRecord(invalidReport, { storageDir: historyDir }),
    ).rejects.toMatchObject({ name: 'ReportValidationError' });
  });
});
