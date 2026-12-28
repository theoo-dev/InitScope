import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  defaultDiscoveryFs,
  deriveSafeProjectName,
  readReadOnlyGitMetadata,
  type DiscoveryFsAdapter,
} from '../../../src/index.js';

describe('deriveSafeProjectName', () => {
  it('returns a safe basename without exposing absolute paths or drive prefixes', () => {
    expect(deriveSafeProjectName(path.resolve('my-awesome-repo'))).toBe('my-awesome-repo');
    expect(deriveSafeProjectName(path.join(tmpdir(), 'space repo name'))).toBe('space repo name');
    expect(deriveSafeProjectName('C:\\')).toBe('repository');
    expect(deriveSafeProjectName('D:/')).toBe('repository');
  });
});

describe('readReadOnlyGitMetadata', () => {
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await realpath(await mkdtemp(path.join(tmpdir(), 'initscope-git-meta-')));
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it('returns empty metadata for a non-Git repository', async () => {
    expect(await readReadOnlyGitMetadata(tempRoot)).toEqual({});
  });

  it('reads branch and commit from a loose ref safely', async () => {
    const sha = '0123456789abcdef0123456789abcdef01234567';
    await mkdir(path.join(tempRoot, '.git', 'refs', 'heads', 'feature'), { recursive: true });
    await writeFile(path.join(tempRoot, '.git', 'HEAD'), 'ref: refs/heads/feature/demo\n', 'utf8');
    await writeFile(
      path.join(tempRoot, '.git', 'refs', 'heads', 'feature', 'demo'),
      `${sha}\n`,
      'utf8',
    );

    expect(await readReadOnlyGitMetadata(tempRoot)).toEqual({
      branch: 'feature/demo',
      commit: sha,
    });
  });

  it('falls back to packed-refs when loose ref is absent', async () => {
    const sha = 'ABCDEF0123456789ABCDEF0123456789ABCDEF01';
    await mkdir(path.join(tempRoot, '.git'), { recursive: true });
    await writeFile(path.join(tempRoot, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8');
    await writeFile(
      path.join(tempRoot, '.git', 'packed-refs'),
      `# pack-refs with: peeled\n${sha} refs/heads/main\n`,
      'utf8',
    );

    expect(await readReadOnlyGitMetadata(tempRoot)).toEqual({
      branch: 'main',
      commit: sha.toLowerCase(),
    });
  });

  it('reads detached HEAD commit SHA without a branch', async () => {
    const sha = 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef';
    await mkdir(path.join(tempRoot, '.git'), { recursive: true });
    await writeFile(path.join(tempRoot, '.git', 'HEAD'), `${sha}\n`, 'utf8');

    expect(await readReadOnlyGitMetadata(tempRoot)).toEqual({
      commit: sha,
    });
  });

  it('returns branch only when ref target is missing and rejects invalid branch names', async () => {
    await mkdir(path.join(tempRoot, '.git'), { recursive: true });
    await writeFile(path.join(tempRoot, '.git', 'HEAD'), 'ref: refs/heads/unborn\n', 'utf8');
    expect(await readReadOnlyGitMetadata(tempRoot)).toEqual({ branch: 'unborn' });

    await writeFile(path.join(tempRoot, '.git', 'HEAD'), 'ref: refs/heads/../../outside\n', 'utf8');
    expect(await readReadOnlyGitMetadata(tempRoot)).toEqual({});
  });

  it('skips symlinked .git entries and gitdir pointer files safely', async () => {
    const symlinkFs: DiscoveryFsAdapter = {
      ...defaultDiscoveryFs,
      lstat: async (p) => {
        if (path.basename(p) === '.git') {
          return {
            isDirectory: () => false,
            isFile: () => false,
            isSymbolicLink: () => true,
            size: 0,
          };
        }
        return defaultDiscoveryFs.lstat(p);
      },
    };
    expect(await readReadOnlyGitMetadata(tempRoot, symlinkFs)).toEqual({});

    // `.git` as regular file (e.g. external worktree gitdir pointer)
    await writeFile(path.join(tempRoot, '.git'), 'gitdir: ../external-git\n', 'utf8');
    expect(await readReadOnlyGitMetadata(tempRoot)).toEqual({});
  });
});
