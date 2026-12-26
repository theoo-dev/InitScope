import { mkdtemp, readFile, rm, stat, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CliError } from '../../src/cli/errors.js';
import { validateTargetDirectory } from '../../src/cli/path-validator.js';

describe('validateTargetDirectory', () => {
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), 'initscope-path-test-'));
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it('defaults to the provided cwd when inputPath is undefined', async () => {
    const resolved = await validateTargetDirectory(undefined, { cwd: tempRoot });
    expect(resolved).toBe(path.resolve(tempRoot));
  });

  it('resolves and validates an explicit relative directory path', async () => {
    const nested = path.join(tempRoot, 'sample-repo');
    await mkdir(nested);

    const resolved = await validateTargetDirectory('./sample-repo', { cwd: tempRoot });
    expect(resolved).toBe(path.resolve(nested));
  });

  it('validates an absolute path including drive letter on Windows', async () => {
    const resolved = await validateTargetDirectory(tempRoot);
    expect(resolved).toBe(path.resolve(tempRoot));
    if (process.platform === 'win32') {
      expect(resolved).toMatch(/^[A-Za-z]:\\/);
    }
  });

  it('validates directory paths containing spaces', async () => {
    const spacedDir = path.join(tempRoot, 'my repo with spaces');
    await mkdir(spacedDir);

    const resolved = await validateTargetDirectory(spacedDir);
    expect(resolved).toBe(path.resolve(spacedDir));
  });

  it('rejects a non-existent path with INVALID_PATH', async () => {
    const missingPath = path.join(tempRoot, 'does-not-exist');

    await expect(validateTargetDirectory(missingPath)).rejects.toMatchObject({
      name: 'CliError',
      code: 'INVALID_PATH',
      exitCode: 2,
    });
  });

  it('rejects a file path instead of a directory with INVALID_PATH', async () => {
    const filePath = path.join(tempRoot, 'file.txt');
    await writeFile(filePath, 'hello', 'utf8');

    await expect(validateTargetDirectory(filePath)).rejects.toMatchObject({
      name: 'CliError',
      code: 'INVALID_PATH',
      exitCode: 2,
    });
  });

  it.each(['', '   ', 'bad\0path'])(
    'rejects empty, whitespace, or null-byte path %j with INVALID_PATH',
    async (badPath) => {
      await expect(validateTargetDirectory(badPath, { cwd: tempRoot })).rejects.toThrow(CliError);
      await expect(validateTargetDirectory(badPath, { cwd: tempRoot })).rejects.toMatchObject({
        code: 'INVALID_PATH',
        exitCode: 2,
      });
    },
  );

  it.each(['EACCES', 'EPERM'])('maps %s during stat to INACCESSIBLE_PATH', async (errorCode) => {
    const denied = Object.assign(new Error('Permission denied'), { code: errorCode });

    await expect(
      validateTargetDirectory(tempRoot, {
        fsAccess: {
          stat: async () => {
            throw denied;
          },
          access: async () => undefined,
        },
      }),
    ).rejects.toMatchObject({
      code: 'INACCESSIBLE_PATH',
      exitCode: 2,
    });
  });

  it.each(['EACCES', 'EPERM'])(
    'maps %s during readability check to INACCESSIBLE_PATH',
    async (errorCode) => {
      const denied = Object.assign(new Error('Permission denied'), { code: errorCode });

      await expect(
        validateTargetDirectory(tempRoot, {
          fsAccess: {
            stat: async () => stat(tempRoot),
            access: async () => {
              throw denied;
            },
          },
        }),
      ).rejects.toMatchObject({
        code: 'INACCESSIBLE_PATH',
        exitCode: 2,
      });
    },
  );

  it('does not modify files inside the target directory', async () => {
    const sentinelPath = path.join(tempRoot, 'sentinel.txt');
    await writeFile(sentinelPath, 'immutable-content', 'utf8');
    const beforeStats = await stat(sentinelPath);

    await validateTargetDirectory(tempRoot);

    const afterContent = await readFile(sentinelPath, 'utf8');
    const afterStats = await stat(sentinelPath);
    expect(afterContent).toBe('immutable-content');
    expect(afterStats.mtimeMs).toBe(beforeStats.mtimeMs);
  });
});
