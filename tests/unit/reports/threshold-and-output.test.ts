import { constants } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  RULE_SET_VERSION,
  ReportOutputError,
  createScanReport,
  defaultReportOutputFs,
  evaluateFailureThreshold,
  serializeScanReport,
  writeJsonReportFile,
  type Finding,
  type ReportOutputFsAdapter,
} from '../../../src/index.js';

function makeReport(findings: readonly Finding[]) {
  return createScanReport({
    tool: { name: 'InitScope', version: '0.0.0' },
    project: { name: 'threshold-demo' },
    profiles: ['node'],
    timestamp: '2026-12-28T13:00:00.000Z',
    ruleSetVersion: RULE_SET_VERSION,
    findings,
  });
}

describe('evaluateFailureThreshold', () => {
  it('evaluates exit codes strictly by finding status, not severity alone', () => {
    const empty = makeReport([]);
    expect(evaluateFailureThreshold(empty, 'error')).toEqual({
      threshold: 'error',
      exceeded: false,
      matchingFindingCount: 0,
      exitCode: 0,
    });

    const passWithErrorSeverity = makeReport([
      {
        ruleId: 'ENV001',
        category: 'environment',
        status: 'pass',
        severity: 'error',
        title: 'Checked and passed',
        message: 'Everything matches.',
        evidence: 'ok=true',
        recommendation: 'None.',
      },
    ]);
    expect(evaluateFailureThreshold(passWithErrorSeverity, 'error').exitCode).toBe(0);
    expect(evaluateFailureThreshold(passWithErrorSeverity, 'warning').exitCode).toBe(0);

    const notCheckedWithWarningSeverity = makeReport([
      {
        ruleId: 'ENV003',
        category: 'environment',
        status: 'not_checked',
        severity: 'warning',
        title: 'Unchecked',
        message: 'Could not verify.',
        evidence: 'dynamic=true',
        recommendation: 'Verify manually.',
      },
    ]);
    expect(evaluateFailureThreshold(notCheckedWithWarningSeverity, 'error').exitCode).toBe(0);
    expect(evaluateFailureThreshold(notCheckedWithWarningSeverity, 'warning').exitCode).toBe(0);

    const warningOnly = makeReport([
      {
        ruleId: 'DOC001',
        category: 'documentation',
        status: 'warning',
        severity: 'warning',
        title: 'Missing script',
        message: 'Missing build script.',
        evidence: 'script=build',
        recommendation: 'Add build script.',
      },
    ]);
    expect(evaluateFailureThreshold(warningOnly, 'error').exitCode).toBe(0);
    expect(evaluateFailureThreshold(warningOnly, 'warning')).toEqual({
      threshold: 'warning',
      exceeded: true,
      matchingFindingCount: 1,
      exitCode: 1,
    });

    const withError = makeReport([
      {
        ruleId: 'CFG001',
        category: 'configuration',
        status: 'error',
        severity: 'error',
        title: 'Hard conflict',
        message: 'Conflict found.',
        evidence: 'conflict=true',
        recommendation: 'Fix conflict.',
      },
    ]);
    expect(evaluateFailureThreshold(withError, 'error')).toEqual({
      threshold: 'error',
      exceeded: true,
      matchingFindingCount: 1,
      exitCode: 1,
    });
    expect(evaluateFailureThreshold(withError, 'warning').exitCode).toBe(1);
  });
});

describe('writeJsonReportFile', () => {
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), 'initscope-report-out-'));
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it('writes canonical JSON exclusively relative to cwd and refuses to overwrite existing files', async () => {
    const json = serializeScanReport(makeReport([]));
    const result = await writeJsonReportFile('out.json', json, { cwd: tempRoot });
    expect(result.outputPath).toBe(path.resolve(tempRoot, 'out.json'));
    expect(await readFile(result.outputPath, 'utf8')).toBe(json);

    await expect(writeJsonReportFile('out.json', json, { cwd: tempRoot })).rejects.toMatchObject({
      code: 'OUTPUT_ALREADY_EXISTS',
    });
  });

  it('rejects blank/NUL paths, directory targets, and missing parent directories', async () => {
    await expect(writeJsonReportFile('   ', '{}', { cwd: tempRoot })).rejects.toMatchObject({
      code: 'INVALID_OUTPUT_PATH',
    });
    await expect(writeJsonReportFile('bad\0.json', '{}', { cwd: tempRoot })).rejects.toMatchObject({
      code: 'INVALID_OUTPUT_PATH',
    });
    await expect(writeJsonReportFile(tempRoot, '{}', { cwd: tempRoot })).rejects.toMatchObject({
      code: 'INVALID_OUTPUT_PATH',
    });
    await expect(
      writeJsonReportFile(path.join(tempRoot, 'missing-dir', 'report.json'), '{}', {
        cwd: tempRoot,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_OUTPUT_PATH' });
  });

  it('handles inaccessible parent, uses O_EXCL + 0o600, and cleans up partial file on write failure', async () => {
    const deniedParentFs: ReportOutputFsAdapter = {
      ...defaultReportOutputFs,
      stat: async () => {
        throw Object.assign(new Error('Permission denied'), { code: 'EACCES' });
      },
    };
    await expect(
      writeJsonReportFile('report.json', '{}', { cwd: tempRoot, fs: deniedParentFs }),
    ).rejects.toMatchObject({ code: 'OUTPUT_WRITE_FAILED' });

    const events: string[] = [];
    let observedFlags: number | undefined;
    let observedMode: number | undefined;
    const writeError = Object.assign(new Error('Disk full'), { code: 'ENOSPC' });

    const writeFailFs: ReportOutputFsAdapter = {
      stat: async (targetPath) => {
        if (path.resolve(targetPath) === path.resolve(tempRoot)) {
          return { isDirectory: () => true };
        }
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      },
      openExclusive: async (_targetPath, flags, mode) => {
        observedFlags = flags;
        observedMode = mode;
        events.push('open');
        return {
          writeFile: async () => {
            events.push('write');
            throw writeError;
          },
          close: async () => {
            events.push('close');
            throw new Error('close failure must not mask write error');
          },
        };
      },
      unlink: async () => {
        events.push('unlink');
      },
    };

    try {
      await writeJsonReportFile('report.json', '{}', { cwd: tempRoot, fs: writeFailFs });
      expect.unreachable('Expected OUTPUT_WRITE_FAILED');
    } catch (error) {
      expect(error).toBeInstanceOf(ReportOutputError);
      const outputError = error as ReportOutputError;
      expect(outputError.code).toBe('OUTPUT_WRITE_FAILED');
      expect(outputError.cause).toBe(writeError);
      expect(outputError.cleanupCause).toBeUndefined();
      expect(outputError.partialFileMayRemain).toBe(false);
      expect(outputError.message).not.toContain('partial output file may remain');
    }

    expect(observedFlags).toBe(constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY);
    expect(observedMode).toBe(0o600);
    expect(events).toEqual(['open', 'write', 'close', 'unlink']);
  });

  it('reports cleanup failure when both write and unlink fail without losing the original write error', async () => {
    const events: string[] = [];
    const writeError = Object.assign(new Error('Disk full'), { code: 'ENOSPC' });
    const unlinkError = Object.assign(new Error('Permission denied'), { code: 'EACCES' });

    const bothFailFs: ReportOutputFsAdapter = {
      stat: async (targetPath) => {
        if (path.resolve(targetPath) === path.resolve(tempRoot)) {
          return { isDirectory: () => true };
        }
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      },
      openExclusive: async () => {
        events.push('open');
        return {
          writeFile: async () => {
            events.push('write');
            throw writeError;
          },
          close: async () => {
            events.push('close');
            throw new Error('close failure must not mask write error');
          },
        };
      },
      unlink: async () => {
        events.push('unlink');
        throw unlinkError;
      },
    };

    try {
      await writeJsonReportFile('report.json', '{}', { cwd: tempRoot, fs: bothFailFs });
      expect.unreachable('Expected OUTPUT_WRITE_FAILED');
    } catch (error) {
      expect(error).toBeInstanceOf(ReportOutputError);
      const outputError = error as ReportOutputError;
      expect(outputError.code).toBe('OUTPUT_WRITE_FAILED');
      expect(outputError.cause).toBe(writeError);
      expect(outputError.cleanupCause).toBe(unlinkError);
      expect(outputError.partialFileMayRemain).toBe(true);
      expect(outputError.message.toLowerCase()).toContain('cleanup');
      expect(outputError.message.toLowerCase()).toContain('partial output file may remain');
      expect(outputError.hint?.toLowerCase()).toContain('partial');
    }

    expect(events).toEqual(['open', 'write', 'close', 'unlink']);
  });

  it('writes no files inside the target repository during normal default output handling', async () => {
    const sentinel = path.join(tempRoot, 'sentinel.txt');
    await writeFile(sentinel, 'untouched', 'utf8');
    const json = serializeScanReport(makeReport([]));
    expect(JSON.parse(json)).toMatchObject({
      schemaVersion: '1.1',
      source: { kind: 'local' },
      ruleSetVersion: RULE_SET_VERSION,
    });
    expect(await readFile(sentinel, 'utf8')).toBe('untouched');
  });
});
