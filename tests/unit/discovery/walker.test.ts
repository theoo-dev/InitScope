import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_DISCOVERY_LIMITS,
  defaultDiscoveryFs,
  type DiscoveryDirentLike,
  type DiscoveryFsAdapter,
} from '../../../src/core/discovery/types.js';
import { discoverRepository } from '../../../src/core/discovery/walker.js';

async function snapshotDirectoryHashes(root: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {};

  async function walk(dir: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full).split(path.sep).join('/');
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        const content = await readFile(full);
        result[rel] = createHash('sha256').update(content).digest('hex');
      }
    }
  }

  await walk(root);
  return result;
}

describe('discoverRepository', () => {
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), 'initscope-walker-test-'));
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it('discovers nested files with POSIX paths, preserved casing, and spaces without exposing absolute paths', async () => {
    await mkdir(path.join(tempRoot, 'My Folder', 'SubDir'), { recursive: true });
    await writeFile(path.join(tempRoot, 'README.md'), '# Repo\n', 'utf8');
    await writeFile(
      path.join(tempRoot, 'My Folder', 'SubDir', 'App File.TS'),
      'export {};\n',
      'utf8',
    );

    const result = await discoverRepository(tempRoot);

    expect(result.complete).toBe(true);
    expect(result.truncatedReasons).toEqual([]);
    expect(result.files.map((f) => f.path)).toEqual(['My Folder/SubDir/App File.TS', 'README.md']);
    expect(result.files[0]).toEqual({
      path: 'My Folder/SubDir/App File.TS',
      extension: '.ts',
      sizeBytes: 11,
      isSymlink: false,
    });
    for (const item of result.files) {
      expect(path.isAbsolute(item.path)).toBe(false);
      expect(item.path).not.toContain('\\');
      expect(item.path).not.toContain(tempRoot);
    }
  });

  it('excludes built-in directories at root and nested levels (case-insensitively) and keeps important files', async () => {
    const excludedDirs = [
      '.git',
      'node_modules',
      'vendor',
      'dist',
      'build',
      'coverage',
      path.join('packages', 'app', 'NODE_MODULES'),
      path.join('packages', 'app', 'Dist'),
    ];
    for (const dir of excludedDirs) {
      const full = path.join(tempRoot, dir);
      await mkdir(full, { recursive: true });
      await writeFile(path.join(full, 'ignored.js'), 'x', 'utf8');
    }

    const keptFiles = ['.nvmrc', '.gitignore', 'package.json', 'README.md', '.env.example'];
    for (const file of keptFiles) {
      await writeFile(path.join(tempRoot, file), 'ok\n', 'utf8');
    }

    const result = await discoverRepository(tempRoot);
    expect(result.files.map((f) => f.path)).toEqual([
      '.env.example',
      '.gitignore',
      '.nvmrc',
      'README.md',
      'package.json',
    ]);
    expect(result.stats.excludedByDefaultCount).toBe(excludedDirs.length);
  });

  it('respects .gitignore files, wildcards, negations, nested .gitignore, and prevents negating built-in exclusions', async () => {
    await mkdir(path.join(tempRoot, 'node_modules', 'pkg'), { recursive: true });
    await writeFile(path.join(tempRoot, 'node_modules', 'pkg', 'index.js'), 'x', 'utf8');
    await mkdir(path.join(tempRoot, 'logs'), { recursive: true });
    await writeFile(path.join(tempRoot, 'logs', 'app.log'), 'log', 'utf8');
    await mkdir(path.join(tempRoot, 'packages', 'web'), { recursive: true });
    await writeFile(path.join(tempRoot, 'packages', 'web', 'a.tmp'), 'a', 'utf8');
    await writeFile(path.join(tempRoot, 'packages', 'web', 'keep.tmp'), 'keep', 'utf8');
    await writeFile(path.join(tempRoot, 'packages', 'web', '.gitignore'), '!keep.tmp\n', 'utf8');
    await writeFile(
      path.join(tempRoot, '.gitignore'),
      '!node_modules/\n!node_modules/**\nlogs/\n*.tmp\n',
      'utf8',
    );
    await writeFile(path.join(tempRoot, 'src.ts'), 'export {};\n', 'utf8');

    const result = await discoverRepository(tempRoot);
    expect(result.files.map((f) => f.path)).toEqual([
      '.gitignore',
      'packages/web/.gitignore',
      'packages/web/keep.tmp',
      'src.ts',
    ]);
  });

  it('emits GITIGNORE_LIMITATION and continues safely when .gitignore is unreadable or oversized', async () => {
    await writeFile(path.join(tempRoot, '.gitignore'), 'a'.repeat(512), 'utf8');
    await writeFile(path.join(tempRoot, 'index.ts'), 'export {};\n', 'utf8');

    const oversizedResult = await discoverRepository(tempRoot, {
      limits: { maxGitignoreSizeBytes: 64 },
    });
    expect(oversizedResult.files.map((f) => f.path)).toContain('index.ts');
    expect(oversizedResult.diagnostics.some((d) => d.code === 'GITIGNORE_LIMITATION')).toBe(true);
  });

  it('never follows internal/external file or directory symlinks or loops (adapter tests)', async () => {
    const root = path.resolve(tmpdir(), 'virtual-repo');
    const outside = path.resolve(tmpdir(), 'virtual-outside');

    const makeDirent = (name: string, kind: 'file' | 'dir' | 'symlink'): DiscoveryDirentLike => ({
      name,
      isDirectory: () => kind === 'dir',
      isFile: () => kind === 'file',
      isSymbolicLink: () => kind === 'symlink',
    });

    const adapter: DiscoveryFsAdapter = {
      stat: async (p) => ({
        isDirectory: () => p === root || p === path.join(root, 'real-dir'),
        isFile: () => p === path.join(root, 'real.txt'),
        size: 5,
      }),
      lstat: async (p) => {
        const isSym = p.includes('link-');
        const isDir = p === root || p === path.join(root, 'real-dir');
        return {
          isDirectory: () => !isSym && isDir,
          isFile: () => !isSym && !isDir,
          isSymbolicLink: () => isSym,
          size: 5,
        };
      },
      realpath: async (p) => {
        if (p === path.join(root, 'link-outside-dir')) return outside;
        if (p === path.join(root, 'link-outside-file')) return path.join(outside, 'secret.txt');
        if (p === path.join(root, 'link-loop')) return root;
        return p;
      },
      access: async () => undefined,
      readdir: async (p) => {
        if (p === root) {
          return [
            makeDirent('real.txt', 'file'),
            makeDirent('real-dir', 'dir'),
            makeDirent('link-inside-file', 'symlink'),
            makeDirent('link-inside-dir', 'symlink'),
            makeDirent('link-outside-file', 'symlink'),
            makeDirent('link-outside-dir', 'symlink'),
            makeDirent('link-loop', 'symlink'),
          ];
        }
        if (p === path.join(root, 'real-dir')) {
          return [makeDirent('nested.txt', 'file')];
        }
        throw new Error(`Unexpected readdir into ${p}`);
      },
      open: async () => {
        throw new Error('Must not open regular files during inventory walk');
      },
    };

    const result = await discoverRepository(root, { fs: adapter });
    expect(result.files.map((f) => ({ path: f.path, isSymlink: f.isSymlink }))).toEqual([
      { path: 'link-inside-dir', isSymlink: true },
      { path: 'link-inside-file', isSymlink: true },
      { path: 'link-loop', isSymlink: true },
      { path: 'link-outside-dir', isSymlink: true },
      { path: 'link-outside-file', isSymlink: true },
      { path: 'real-dir/nested.txt', isSymlink: false },
      { path: 'real.txt', isSymlink: false },
    ]);
    expect(result.stats.symlinksSkipped).toBe(5);
    expect(result.diagnostics.filter((d) => d.code === 'SYMLINK_SKIPPED')).toHaveLength(5);
  });

  it('skips real internal and external Windows directory junctions safely', async (ctx) => {
    const externalDir = await mkdtemp(path.join(tmpdir(), 'initscope-external-'));
    try {
      await writeFile(path.join(externalDir, 'outside.txt'), 'secret', 'utf8');
      await mkdir(path.join(tempRoot, 'internal'));
      await writeFile(path.join(tempRoot, 'internal', 'ok.txt'), 'ok', 'utf8');

      const linkType = process.platform === 'win32' ? 'junction' : 'dir';
      try {
        await symlink(
          path.join(tempRoot, 'internal'),
          path.join(tempRoot, 'internal-link'),
          linkType,
        );
        await symlink(externalDir, path.join(tempRoot, 'external-link'), linkType);
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (code === 'EPERM' || code === 'EACCES') {
          ctx.skip(`OS restricted junction/symlink creation (${code}); covered by adapter tests.`);
          return;
        }
        throw error;
      }

      const result = await discoverRepository(tempRoot);
      expect(result.files.some((f) => f.path.includes('outside.txt'))).toBe(false);
      expect(result.files.find((f) => f.path === 'internal-link')?.isSymlink).toBe(true);
      expect(result.files.find((f) => f.path === 'external-link')?.isSymlink).toBe(true);
      expect(result.files.some((f) => f.path === 'internal/ok.txt')).toBe(true);
    } finally {
      await rm(externalDir, { recursive: true, force: true });
    }
  });

  it('enforces maxFiles, maxDepth, maxDurationMs (via clock), and maxDiagnostics deterministically', async () => {
    await mkdir(path.join(tempRoot, 'd1', 'd2', 'd3'), { recursive: true });
    await writeFile(path.join(tempRoot, 'a.txt'), 'a', 'utf8');
    await writeFile(path.join(tempRoot, 'b.txt'), 'b', 'utf8');
    await writeFile(path.join(tempRoot, 'c.txt'), 'c', 'utf8');
    await writeFile(path.join(tempRoot, 'd1', 'd2', 'd3', 'deep.txt'), 'deep', 'utf8');

    const limitedFiles = await discoverRepository(tempRoot, {
      limits: { maxFiles: 2, maxDiagnostics: 1 },
    });
    expect(limitedFiles.complete).toBe(false);
    expect(limitedFiles.truncatedReasons).toContain('max_files');
    expect(limitedFiles.files).toHaveLength(2);
    expect(limitedFiles.diagnostics).toHaveLength(1);

    await mkdir(path.join(tempRoot, 'node_modules'));
    await mkdir(path.join(tempRoot, 'dist'));
    await mkdir(path.join(tempRoot, 'build'));
    const cappedDiagnostics = await discoverRepository(tempRoot, {
      limits: { maxDiagnostics: 1 },
    });
    expect(cappedDiagnostics.diagnostics).toHaveLength(1);
    expect(cappedDiagnostics.stats.diagnosticsSuppressed).toBe(2);

    const limitedDepth = await discoverRepository(tempRoot, { limits: { maxDepth: 1 } });
    expect(limitedDepth.complete).toBe(false);
    expect(limitedDepth.truncatedReasons).toContain('max_depth');
    expect(limitedDepth.files.some((f) => f.path.includes('deep.txt'))).toBe(false);

    let tick = 0;
    const limitedDuration = await discoverRepository(tempRoot, {
      limits: { maxDurationMs: 10 },
      clock: () => {
        tick += 10;
        return tick;
      },
    });
    expect(limitedDuration.complete).toBe(false);
    expect(limitedDuration.truncatedReasons).toContain('max_duration');
  });

  it('rejects invalid discovery limits and supports case-insensitive .GITIGNORE lookup', async () => {
    await expect(discoverRepository(tempRoot, { limits: { maxFiles: 0 } })).rejects.toThrow(
      RangeError,
    );
    await expect(discoverRepository(tempRoot, { limits: { maxDepth: -1 } })).rejects.toThrow(
      RangeError,
    );
    await expect(discoverRepository(tempRoot, { limits: { maxDurationMs: 1.5 } })).rejects.toThrow(
      RangeError,
    );

    await writeFile(path.join(tempRoot, '.GITIGNORE'), 'ignored.log\n', 'utf8');
    await writeFile(path.join(tempRoot, 'ignored.log'), 'x', 'utf8');
    await writeFile(path.join(tempRoot, 'kept.txt'), 'ok', 'utf8');

    const result = await discoverRepository(tempRoot, { caseInsensitive: true });
    expect(result.files.map((f) => f.path)).toEqual(['.GITIGNORE', 'kept.txt']);
  });

  it('enforces .gitignore ancestor exclusion, parent+child re-inclusion, nested ancestor rules, and non-negatable built-ins (real FS)', async () => {
    // Case A: parent ignored, child negated -> stays excluded (tested with non-built-in output/;
    // built-in build/ is verified in exclusions.test.ts Case A/B and walker Case D below)
    await mkdir(path.join(tempRoot, 'output'), { recursive: true });
    await writeFile(path.join(tempRoot, 'output', 'important.txt'), 'keep?', 'utf8');
    await writeFile(path.join(tempRoot, 'output', 'other.txt'), 'skip', 'utf8');
    await writeFile(path.join(tempRoot, '.gitignore'), 'output/\n!output/important.txt\n', 'utf8');

    const caseA = await discoverRepository(tempRoot);
    expect(caseA.files.map((f) => f.path)).toEqual(['.gitignore']);

    // Case B: parent and child re-included -> only important.txt is discoverable.
    // Note: uses non-built-in output/ because build/ is non-negatable (verified in Case D below);
    // exclusions.test.ts covers literal build/ patterns on the .gitignore layer directly.
    await writeFile(
      path.join(tempRoot, '.gitignore'),
      'output/\n!output/\noutput/*\n!output/important.txt\n',
      'utf8',
    );
    const caseB = await discoverRepository(tempRoot);
    expect(caseB.files.map((f) => f.path)).toEqual(['.gitignore', 'output/important.txt']);

    // Case C: nested .gitignore cannot bypass ignored ancestor directory
    await mkdir(path.join(tempRoot, 'logs'), { recursive: true });
    await writeFile(path.join(tempRoot, 'logs', '.gitignore'), '!important.txt\n', 'utf8');
    await writeFile(path.join(tempRoot, 'logs', 'important.txt'), 'nope', 'utf8');
    await mkdir(path.join(tempRoot, 'packages', 'sub'), { recursive: true });
    await writeFile(path.join(tempRoot, 'packages', '.gitignore'), 'sub/\n', 'utf8');
    await writeFile(path.join(tempRoot, 'packages', 'sub', '.gitignore'), '!keep.txt\n', 'utf8');
    await writeFile(path.join(tempRoot, 'packages', 'sub', 'keep.txt'), 'nope', 'utf8');
    await writeFile(path.join(tempRoot, '.gitignore'), 'logs/\noutput/\n', 'utf8');

    const caseC = await discoverRepository(tempRoot);
    expect(caseC.files.map((f) => f.path)).toEqual(['.gitignore', 'packages/.gitignore']);

    // Case C (re-included parent): nested .gitignore works once parent is re-included
    await writeFile(
      path.join(tempRoot, 'packages', '.gitignore'),
      'sub/\n!sub/\nsub/*\n!sub/keep.txt\n',
      'utf8',
    );
    const caseCAllowed = await discoverRepository(tempRoot);
    expect(caseCAllowed.files.map((f) => f.path)).toEqual([
      '.gitignore',
      'packages/.gitignore',
      'packages/sub/keep.txt',
    ]);

    // Case D: all six built-in exclusions remain immune even with parent+child negations
    const builtins = ['.git', 'node_modules', 'vendor', 'dist', 'build', 'coverage'];
    const negateLines: string[] = [];
    for (const dir of builtins) {
      await mkdir(path.join(tempRoot, dir), { recursive: true });
      await writeFile(path.join(tempRoot, dir, 'important.txt'), 'never', 'utf8');
      negateLines.push(`!${dir}/`, `!${dir}/*`, `!${dir}/important.txt`);
    }
    await writeFile(path.join(tempRoot, '.gitignore'), negateLines.join('\n') + '\n', 'utf8');

    const caseD = await discoverRepository(tempRoot);
    for (const dir of builtins) {
      expect(caseD.files.some((f) => f.path.startsWith(`${dir}/`))).toBe(false);
    }
  });

  it('skips special filesystem entry types safely with bounded UNSUPPORTED_FILE_TYPE diagnostics', async () => {
    const root = path.resolve(tmpdir(), 'virtual-special-repo');
    const touched: string[] = [];

    const specialEntries: readonly DiscoveryDirentLike[] = [
      {
        name: 'pipe.fifo',
        isDirectory: () => false,
        isFile: () => false,
        isSymbolicLink: () => false,
        isFIFO: () => true,
      },
      {
        name: 'app.sock',
        isDirectory: () => false,
        isFile: () => false,
        isSymbolicLink: () => false,
        isSocket: () => true,
      },
      {
        name: 'tty0',
        isDirectory: () => false,
        isFile: () => false,
        isSymbolicLink: () => false,
        isCharacterDevice: () => true,
      },
      {
        name: 'sda',
        isDirectory: () => false,
        isFile: () => false,
        isSymbolicLink: () => false,
        isBlockDevice: () => true,
      },
      {
        name: 'mystery',
        isDirectory: () => false,
        isFile: () => false,
        isSymbolicLink: () => false,
      },
      {
        name: 'changed-to-special',
        isDirectory: () => false,
        isFile: () => true,
        isSymbolicLink: () => false,
      },
      {
        name: 'normal.txt',
        isDirectory: () => false,
        isFile: () => true,
        isSymbolicLink: () => false,
      },
    ];

    const adapter: DiscoveryFsAdapter = {
      stat: async (p) => ({
        isDirectory: () => p === root,
        isFile: () => p !== root,
        size: 5,
      }),
      lstat: async (p) => {
        touched.push(`lstat:${path.basename(p)}`);
        if (p === path.join(root, 'changed-to-special')) {
          return {
            isDirectory: () => false,
            isFile: () => false,
            isSymbolicLink: () => false,
            size: 0,
          };
        }
        return {
          isDirectory: () => p === root,
          isFile: () => p === path.join(root, 'normal.txt'),
          isSymbolicLink: () => false,
          size: 5,
        };
      },
      realpath: async (p) => {
        if (p !== root) {
          touched.push(`realpath:${path.basename(p)}`);
        }
        return p;
      },
      access: async () => undefined,
      readdir: async () => specialEntries,
      open: async (p) => {
        touched.push(`open:${path.basename(p)}`);
        throw new Error(`Must not open ${p}`);
      },
    };

    const result = await discoverRepository(root, { fs: adapter });
    expect(result.complete).toBe(true);
    expect(result.files.map((f) => f.path)).toEqual(['normal.txt']);
    expect(result.stats.unsupportedEntriesSkipped).toBe(6);
    expect(result.diagnostics.filter((d) => d.code === 'UNSUPPORTED_FILE_TYPE')).toHaveLength(6);
    for (const name of ['pipe.fifo', 'app.sock', 'tty0', 'sda', 'mystery']) {
      expect(touched).not.toContain(`lstat:${name}`);
      expect(touched).not.toContain(`realpath:${name}`);
      expect(touched).not.toContain(`open:${name}`);
    }
    expect(touched).not.toContain('open:changed-to-special');

    const capped = await discoverRepository(root, {
      fs: adapter,
      limits: { maxDiagnostics: 2 },
    });
    expect(capped.diagnostics).toHaveLength(2);
    expect(capped.stats.diagnosticsSuppressed).toBe(4);
    expect(capped.stats.unsupportedEntriesSkipped).toBe(6);
  });

  it('enforces maxDurationMs cooperatively after slow readdir, realpath, and chunked .gitignore reads without leaking handles', async () => {
    const root = path.resolve(tmpdir(), 'virtual-slow-repo');
    const makeDirent = (name: string, kind: 'file' | 'dir'): DiscoveryDirentLike => ({
      name,
      isDirectory: () => kind === 'dir',
      isFile: () => kind === 'file',
      isSymbolicLink: () => false,
    });

    // 1. Slow readdir: stops immediately without reading .gitignore or calling lstat
    let now = 0;
    const slowReaddirLstat = vi.fn(async () => ({
      isDirectory: () => false,
      isFile: () => true,
      isSymbolicLink: () => false,
      size: 1,
    }));
    const slowReaddirOpen = vi.fn(async () => {
      throw new Error('Should not open .gitignore after readdir exceeded duration budget');
    });
    const slowReaddirFs: DiscoveryFsAdapter = {
      stat: async () => ({ isDirectory: () => true, isFile: () => false, size: 0 }),
      lstat: slowReaddirLstat,
      realpath: async (p) => p,
      access: async () => undefined,
      readdir: async () => {
        now += 50;
        return [makeDirent('.gitignore', 'file'), makeDirent('a.txt', 'file')];
      },
      open: slowReaddirOpen,
    };

    const readdirRes = await discoverRepository(root, {
      fs: slowReaddirFs,
      clock: () => now,
      limits: { maxDurationMs: 10 },
    });
    expect(readdirRes.complete).toBe(false);
    expect(readdirRes.truncatedReasons).toEqual(['max_duration']);
    expect(readdirRes.diagnostics.some((d) => d.code === 'MAX_DURATION_REACHED')).toBe(true);
    expect(readdirRes.stats.durationMs).toBeGreaterThanOrEqual(10);
    expect(slowReaddirOpen).not.toHaveBeenCalled();
    expect(slowReaddirLstat).not.toHaveBeenCalled();

    // 2. Slow realpath on subdirectory: does not descend into sub or inspect sibling
    now = 0;
    const subReaddir = vi.fn(async (p: string) => {
      if (p === root) {
        return [makeDirent('sub', 'dir'), makeDirent('z.txt', 'file')];
      }
      throw new Error(`Must not descend into ${p} after realpath exceeded budget`);
    });
    const slowRealpathFs: DiscoveryFsAdapter = {
      stat: async () => ({ isDirectory: () => true, isFile: () => false, size: 0 }),
      lstat: async (p) => ({
        isDirectory: () => p === path.join(root, 'sub'),
        isFile: () => p === path.join(root, 'z.txt'),
        isSymbolicLink: () => false,
        size: 1,
      }),
      realpath: async (p) => {
        if (p === path.join(root, 'sub')) {
          now += 50;
        }
        return p;
      },
      access: async () => undefined,
      readdir: subReaddir,
      open: async () => {
        throw new Error('Must not open files');
      },
    };

    const realpathRes = await discoverRepository(root, {
      fs: slowRealpathFs,
      clock: () => now,
      limits: { maxDurationMs: 10 },
    });
    expect(realpathRes.complete).toBe(false);
    expect(realpathRes.truncatedReasons).toEqual(['max_duration']);
    expect(realpathRes.files).toEqual([]);
    expect(subReaddir).toHaveBeenCalledTimes(1);

    // 3. Slow chunked .gitignore read: stops before chunk 2, closes handle, no GITIGNORE_LIMITATION
    now = 0;
    let readCalls = 0;
    const closeSpy = vi.fn(async () => undefined);
    const slowGitignoreFs: DiscoveryFsAdapter = {
      stat: async () => ({ isDirectory: () => true, isFile: () => false, size: 0 }),
      lstat: async (p) => ({
        isDirectory: () => p === root,
        isFile: () => p !== root,
        isSymbolicLink: () => false,
        size: 20_000,
      }),
      realpath: async (p) => p,
      access: async () => undefined,
      readdir: async () => [makeDirent('.gitignore', 'file'), makeDirent('a.txt', 'file')],
      open: async () => ({
        stat: async () => ({ isDirectory: () => false, isFile: () => true, size: 20_000 }),
        read: async (buf) => {
          readCalls += 1;
          if (readCalls === 1) {
            now += 50;
            buf.fill(0x61, 0, buf.length);
            return { bytesRead: buf.length };
          }
          return { bytesRead: 0 };
        },
        close: closeSpy,
      }),
    };

    const gitignoreRes = await discoverRepository(root, {
      fs: slowGitignoreFs,
      clock: () => now,
      limits: { maxDurationMs: 10 },
    });
    expect(gitignoreRes.complete).toBe(false);
    expect(gitignoreRes.truncatedReasons).toEqual(['max_duration']);
    expect(gitignoreRes.diagnostics.some((d) => d.code === 'MAX_DURATION_REACHED')).toBe(true);
    expect(gitignoreRes.diagnostics.some((d) => d.code === 'GITIGNORE_LIMITATION')).toBe(false);
    expect(readCalls).toBe(1);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(gitignoreRes.files).toEqual([]);
  });

  it('produces identical deterministic results even when readdir returns shuffled entries', async () => {
    await mkdir(path.join(tempRoot, 'src'));
    await writeFile(path.join(tempRoot, 'z.txt'), 'z', 'utf8');
    await writeFile(path.join(tempRoot, 'a.txt'), 'a', 'utf8');
    await writeFile(path.join(tempRoot, 'src', 'm.ts'), 'm', 'utf8');

    const reversedFs: DiscoveryFsAdapter = {
      ...defaultDiscoveryFs,
      readdir: async (target) => {
        const entries = [...(await defaultDiscoveryFs.readdir(target))];
        return entries.reverse();
      },
    };

    const run1 = await discoverRepository(tempRoot);
    const run2 = await discoverRepository(tempRoot, { fs: reversedFs });

    expect(run2.files).toEqual(run1.files);
    expect(run2.truncatedReasons).toEqual(run1.truncatedReasons);
    expect(run2.diagnostics).toEqual(run1.diagnostics);
    expect(run2.stats.filesDiscovered).toBe(run1.stats.filesDiscovered);
    expect(run2.limits).toEqual(DEFAULT_DISCOVERY_LIMITS);
  });

  it('does not create, modify, delete, or rename any target repository files', async () => {
    await mkdir(path.join(tempRoot, 'src'));
    await writeFile(path.join(tempRoot, 'package.json'), '{"name":"demo"}\n', 'utf8');
    await writeFile(path.join(tempRoot, 'src', 'index.ts'), 'export const x = 1;\n', 'utf8');
    await writeFile(path.join(tempRoot, '.env'), 'SECRET=do-not-read\n', 'utf8');

    const before = await snapshotDirectoryHashes(tempRoot);
    await discoverRepository(tempRoot);
    const after = await snapshotDirectoryHashes(tempRoot);

    expect(after).toEqual(before);
  });
});
