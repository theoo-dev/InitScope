import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { readRepositoryTextFile } from '../../../src/core/discovery/safe-reader.js';
import {
  defaultDiscoveryFs,
  type DiscoveryFsAdapter,
  type DiscoveryResult,
} from '../../../src/core/discovery/types.js';
import { discoverRepository } from '../../../src/core/discovery/walker.js';

describe('readRepositoryTextFile', () => {
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), 'initscope-reader-test-'));
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it('reads a normal UTF-8 text file and an empty 0-byte file', async () => {
    await writeFile(path.join(tempRoot, 'README.md'), '# Hello InitScope\n', 'utf8');
    await writeFile(path.join(tempRoot, 'empty.txt'), '', 'utf8');

    const discovery = await discoverRepository(tempRoot);
    const readme = await readRepositoryTextFile(discovery, 'README.md');
    const empty = await readRepositoryTextFile(discovery, 'empty.txt');

    expect(readme).toEqual({
      ok: true,
      path: 'README.md',
      content: '# Hello InitScope\n',
      sizeBytes: 18,
    });
    expect(empty).toEqual({
      ok: true,
      path: 'empty.txt',
      content: '',
      sizeBytes: 0,
    });
  });

  it('allows reading explicit example environment templates when requested', async () => {
    await writeFile(path.join(tempRoot, '.env.example'), 'DATABASE_URL=\n', 'utf8');
    await writeFile(path.join(tempRoot, '.env.sample'), 'PORT=\n', 'utf8');
    await writeFile(path.join(tempRoot, '.env.template'), 'HOST=\n', 'utf8');

    const discovery = await discoverRepository(tempRoot);
    for (const file of ['.env.example', '.env.sample', '.env.template']) {
      const result = await readRepositoryTextFile(discovery, file);
      expect(result.ok).toBe(true);
    }
  });

  it('rejects .env, .env.local, .env.production, and private keys BEFORE opening them', async () => {
    const sensitiveFiles = ['.env', '.env.local', '.env.production', 'server.key', 'id_rsa'];
    for (const file of sensitiveFiles) {
      await writeFile(path.join(tempRoot, file), 'TOP_SECRET=do-not-read\n', 'utf8');
    }

    const discovery = await discoverRepository(tempRoot);
    const openSpy = vi.fn(defaultDiscoveryFs.open);
    const lstatSpy = vi.fn(defaultDiscoveryFs.lstat);
    const spyFs: DiscoveryFsAdapter = {
      ...defaultDiscoveryFs,
      open: openSpy,
      lstat: lstatSpy,
    };

    for (const file of sensitiveFiles) {
      const result = await readRepositoryTextFile(discovery, file, { fs: spyFs });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.reason).toBe('SENSITIVE_FILE_BLOCKED');
        expect(result.diagnostic.code).toBe('SENSITIVE_FILE_BLOCKED');
        expect(result.diagnostic.message).not.toContain('TOP_SECRET');
      }
    }

    expect(lstatSpy).not.toHaveBeenCalled();
    expect(openSpy).not.toHaveBeenCalled();
  });

  it('rejects binary files (NUL byte and invalid UTF-8)', async () => {
    await writeFile(path.join(tempRoot, 'nul.bin'), Buffer.from([0x61, 0x00, 0x62]));
    await writeFile(path.join(tempRoot, 'bad-utf8.bin'), Buffer.from([0xff, 0xfe, 0xfd]));

    const discovery = await discoverRepository(tempRoot);
    const nulResult = await readRepositoryTextFile(discovery, 'nul.bin');
    const badUtf8Result = await readRepositoryTextFile(discovery, 'bad-utf8.bin');

    expect(nulResult.ok).toBe(false);
    if (!nulResult.ok) expect(nulResult.reason).toBe('BINARY_FILE');

    expect(badUtf8Result.ok).toBe(false);
    if (!badUtf8Result.ok) expect(badUtf8Result.reason).toBe('BINARY_FILE');
  });

  it('rejects oversized files and files that grow during read', async () => {
    await writeFile(path.join(tempRoot, 'large.txt'), 'a'.repeat(100), 'utf8');
    await writeFile(path.join(tempRoot, 'grow.txt'), 'ok', 'utf8');

    const discovery = await discoverRepository(tempRoot);
    const largeResult = await readRepositoryTextFile(discovery, 'large.txt', {
      maxFileSizeBytes: 50,
    });
    expect(largeResult.ok).toBe(false);
    if (!largeResult.ok) expect(largeResult.reason).toBe('FILE_TOO_LARGE');

    let reads = 0;
    const growingFs: DiscoveryFsAdapter = {
      ...defaultDiscoveryFs,
      lstat: async () => ({
        isDirectory: () => false,
        isFile: () => true,
        isSymbolicLink: () => false,
        size: 2,
      }),
      open: async () => ({
        read: async (buf) => {
          reads += 1;
          if (reads === 1) {
            const payload = Buffer.from('a'.repeat(Math.min(buf.length, 40)));
            buf.set(payload, 0);
            return { bytesRead: payload.length };
          }
          return { bytesRead: 0 };
        },
        close: async () => undefined,
      }),
    };

    const growResult = await readRepositoryTextFile(discovery, 'grow.txt', {
      maxFileSizeBytes: 10,
      fs: growingFs,
    });
    expect(growResult.ok).toBe(false);
    if (!growResult.ok) expect(growResult.reason).toBe('FILE_TOO_LARGE');
  });

  it('rejects unreadable files without exposing raw contents', async () => {
    await writeFile(path.join(tempRoot, 'locked.txt'), 'content', 'utf8');
    const discovery = await discoverRepository(tempRoot);

    const deniedFs: DiscoveryFsAdapter = {
      ...defaultDiscoveryFs,
      open: async () => {
        throw Object.assign(new Error('Permission denied'), { code: 'EACCES' });
      },
    };

    const result = await readRepositoryTextFile(discovery, 'locked.txt', { fs: deniedFs });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('UNREADABLE_FILE');
  });

  it('rejects files not in inventory and path-escape attempts', async () => {
    await writeFile(path.join(tempRoot, 'present.txt'), 'hi', 'utf8');
    const discovery = await discoverRepository(tempRoot);

    const missing = await readRepositoryTextFile(discovery, 'absent.txt');
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.reason).toBe('NOT_IN_INVENTORY');
      expect(missing.diagnostic.code).toBe('NOT_IN_INVENTORY');
    }

    for (const escapePath of [
      '../outside.txt',
      '/etc/passwd',
      'C:\\outside.txt',
      'src\\a.ts',
      'bad\0.txt',
    ]) {
      const res = await readRepositoryTextFile(discovery, escapePath);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.reason).toBe('PATH_OUTSIDE_ROOT');
    }
  });

  it('rejects symlink reads both via inventory flag and TOCTOU lstat check', async () => {
    await writeFile(path.join(tempRoot, 'target.txt'), 'ok', 'utf8');
    await mkdir(path.join(tempRoot, 'dir'));

    const discovery = await discoverRepository(tempRoot);
    const fakeWithSymlink: DiscoveryResult = {
      ...discovery,
      files: [
        ...discovery.files,
        { path: 'link-dir', extension: '', sizeBytes: 0, isSymlink: true },
      ],
    };

    const invLinkResult = await readRepositoryTextFile(fakeWithSymlink, 'link-dir');
    expect(invLinkResult.ok).toBe(false);
    if (!invLinkResult.ok) expect(invLinkResult.reason).toBe('SYMLINK_SKIPPED');

    const toctouFs: DiscoveryFsAdapter = {
      ...defaultDiscoveryFs,
      lstat: async () => ({
        isDirectory: () => false,
        isFile: () => false,
        isSymbolicLink: () => true,
        size: 2,
      }),
    };

    const toctouResult = await readRepositoryTextFile(discovery, 'target.txt', {
      fs: toctouFs,
    });
    expect(toctouResult.ok).toBe(false);
    if (!toctouResult.ok) expect(toctouResult.reason).toBe('SYMLINK_SKIPPED');

    const escapingRealpathFs: DiscoveryFsAdapter = {
      ...defaultDiscoveryFs,
      realpath: async () => path.resolve(tmpdir(), 'escaped.txt'),
    };
    const escapedResult = await readRepositoryTextFile(discovery, 'target.txt', {
      fs: escapingRealpathFs,
    });
    expect(escapedResult.ok).toBe(false);
    if (!escapedResult.ok) expect(escapedResult.reason).toBe('UNREADABLE_FILE');
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects invalid maxFileSizeBytes override %s with RangeError',
    async (badLimit) => {
      await writeFile(path.join(tempRoot, 'a.txt'), 'ok', 'utf8');
      const discovery = await discoverRepository(tempRoot);

      await expect(
        readRepositoryTextFile(discovery, 'a.txt', { maxFileSizeBytes: badLimit }),
      ).rejects.toThrow(RangeError);
    },
  );

  it('rejects files with excessive control characters as BINARY_FILE', async () => {
    const controlHeavy = Buffer.from([0x01, 0x02, 0x03, 0x04, 0x61, 0x62]);
    await writeFile(path.join(tempRoot, 'ctrl.bin'), controlHeavy);
    const discovery = await discoverRepository(tempRoot);

    const result = await readRepositoryTextFile(discovery, 'ctrl.bin');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('BINARY_FILE');
  });
});
