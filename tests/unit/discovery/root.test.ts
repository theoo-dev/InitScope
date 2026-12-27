import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  DiscoveryError,
  assertPathWithinRoot,
  isPathWithinRoot,
  normalizeExtension,
  resolveRepositoryRoot,
  toRepositoryRelativePosixPath,
} from '../../../src/core/discovery/root.js';
import type { DiscoveryFsAdapter } from '../../../src/core/discovery/types.js';

describe('resolveRepositoryRoot', () => {
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), 'initscope-root-test-'));
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it('resolves the current directory when given "."', async () => {
    const resolved = await resolveRepositoryRoot('.', { cwd: tempRoot });
    expect(resolved).toBe(await realpath(tempRoot));
  });

  it('resolves a relative path to a canonical absolute path', async () => {
    const nested = path.join(tempRoot, 'sample-repo');
    await mkdir(nested);

    const resolved = await resolveRepositoryRoot('./sample-repo', { cwd: tempRoot });
    expect(resolved).toBe(await realpath(nested));
  });

  it('resolves an absolute Windows path with drive letter and spaces', async () => {
    const spaced = path.join(tempRoot, 'my repo with spaces');
    await mkdir(spaced);

    const resolved = await resolveRepositoryRoot(spaced);
    expect(resolved).toBe(await realpath(spaced));
    if (process.platform === 'win32') {
      expect(resolved).toMatch(/^[A-Za-z]:\\/);
    }
  });

  it.each(['', '   ', 'bad\0path'])(
    'rejects empty, whitespace, or null-byte path %j',
    async (bad) => {
      await expect(resolveRepositoryRoot(bad, { cwd: tempRoot })).rejects.toMatchObject({
        name: 'DiscoveryError',
        code: 'INVALID_ROOT',
      });
    },
  );

  it('rejects a nonexistent path with INVALID_ROOT', async () => {
    const missing = path.join(tempRoot, 'missing-dir');
    await expect(resolveRepositoryRoot(missing)).rejects.toMatchObject({
      name: 'DiscoveryError',
      code: 'INVALID_ROOT',
    });
  });

  it('rejects a regular file instead of a directory with INVALID_ROOT', async () => {
    const filePath = path.join(tempRoot, 'README.md');
    await writeFile(filePath, '# demo\n', 'utf8');

    await expect(resolveRepositoryRoot(filePath)).rejects.toMatchObject({
      name: 'DiscoveryError',
      code: 'INVALID_ROOT',
    });
  });

  it.each(['EACCES', 'EPERM'])(
    'maps %s during root access check to INACCESSIBLE_ROOT',
    async (errorCode) => {
      const denied = Object.assign(new Error('Permission denied'), { code: errorCode });
      const fsAdapter: DiscoveryFsAdapter = {
        stat: async () => ({ isDirectory: () => true, isFile: () => false, size: 0 }),
        lstat: async () => ({
          isDirectory: () => true,
          isFile: () => false,
          isSymbolicLink: () => false,
          size: 0,
        }),
        realpath: async (target) => target,
        access: async () => {
          throw denied;
        },
        readdir: async () => [],
        open: async () => {
          throw new Error('should not open');
        },
      };

      await expect(resolveRepositoryRoot(tempRoot, { fs: fsAdapter })).rejects.toMatchObject({
        name: 'DiscoveryError',
        code: 'INACCESSIBLE_ROOT',
      });
    },
  );

  it.each([
    { code: 'EACCES', expected: 'INACCESSIBLE_ROOT' },
    { code: 'ENOENT', expected: 'INVALID_ROOT' },
  ])('maps canonical stat failure $code to $expected', async ({ code, expected }) => {
    const canonicalPath = path.join(tempRoot, 'canonical');
    const fsAdapter: DiscoveryFsAdapter = {
      stat: async (target) => {
        if (target === canonicalPath) {
          throw Object.assign(new Error('Canonical stat failed'), { code });
        }
        return { isDirectory: () => true, isFile: () => false, size: 0 };
      },
      lstat: async () => ({
        isDirectory: () => true,
        isFile: () => false,
        isSymbolicLink: () => false,
        size: 0,
      }),
      realpath: async () => canonicalPath,
      access: async () => undefined,
      readdir: async () => [],
      open: async () => {
        throw new Error('should not open');
      },
    };

    await expect(resolveRepositoryRoot(tempRoot, { fs: fsAdapter })).rejects.toMatchObject({
      name: 'DiscoveryError',
      code: expected,
    });
  });
});

describe('containment and POSIX path normalization', () => {
  it('accepts paths inside root and rejects sibling prefix collisions and parent escapes', () => {
    const root = path.resolve(tmpdir(), 'initscope-repo');
    const inside = path.join(root, 'src', 'index.ts');
    const dotPrefixFile = path.join(root, '..notes.md');
    const siblingPrefix = `${root}-other`;
    const outside = path.resolve(tmpdir(), 'outside.txt');

    expect(isPathWithinRoot(root, root)).toBe(true);
    expect(isPathWithinRoot(root, inside)).toBe(true);
    expect(isPathWithinRoot(root, dotPrefixFile)).toBe(true);
    expect(isPathWithinRoot(root, siblingPrefix)).toBe(false);
    expect(isPathWithinRoot(root, outside)).toBe(false);
    expect(() => assertPathWithinRoot(root, outside)).toThrow(DiscoveryError);
  });

  if (process.platform === 'win32') {
    it('handles Windows drive-letter differences and case-insensitive roots', () => {
      expect(isPathWithinRoot('C:\\Projects\\InitScope', 'D:\\Projects\\InitScope\\a.ts')).toBe(
        false,
      );
      expect(
        isPathWithinRoot('C:\\Projects\\InitScope', 'c:\\projects\\initscope\\src\\a.ts'),
      ).toBe(true);
      expect(isPathWithinRoot('C:\\Projects\\InitScope', 'C:\\Projects\\InitScope2\\a.ts')).toBe(
        false,
      );
    });
  }

  it('converts nested paths with spaces to repository-relative POSIX paths preserving casing', () => {
    const root = path.resolve(tmpdir(), 'InitScope-Fixture');
    const nested = path.join(root, 'My Folder', 'SubDir', 'ReadMe File.MD');

    expect(toRepositoryRelativePosixPath(root, nested)).toBe('My Folder/SubDir/ReadMe File.MD');
  });

  it('rejects converting paths outside the canonical root', () => {
    const root = path.resolve(tmpdir(), 'InitScope-Fixture');
    const outside = path.resolve(tmpdir(), 'other.txt');

    expect(() => toRepositoryRelativePosixPath(root, outside)).toThrow(DiscoveryError);
  });

  it('normalizes extensions to lowercase', () => {
    expect(normalizeExtension('src/App.TS')).toBe('.ts');
    expect(normalizeExtension('README.MD')).toBe('.md');
    expect(normalizeExtension('.env.example')).toBe('.example');
    expect(normalizeExtension('Dockerfile')).toBe('');
  });
});
