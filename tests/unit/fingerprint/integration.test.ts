import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  defaultDiscoveryFs,
  discoverRepository,
  type DiscoveryDirentLike,
  type DiscoveryFsAdapter,
} from '../../../src/core/discovery/index.js';
import { fingerprintRepository } from '../../../src/core/fingerprint/detector.js';
import { selectProfiles } from '../../../src/core/fingerprint/selector.js';

describe('Phase 3 -> Phase 4 integration', () => {
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), 'initscope-fp-int-'));
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it('ignores excluded directories and .gitignored manifests when fingerprinting', async () => {
    await mkdir(path.join(tempRoot, 'node_modules', 'pkg'), { recursive: true });
    await writeFile(path.join(tempRoot, 'node_modules', 'pkg', 'package.json'), '{}', 'utf8');
    await mkdir(path.join(tempRoot, 'vendor', 'pkg'), { recursive: true });
    await writeFile(path.join(tempRoot, 'vendor', 'pkg', 'composer.json'), '{}', 'utf8');
    await mkdir(path.join(tempRoot, 'build'), { recursive: true });
    await writeFile(path.join(tempRoot, 'build', 'pom.xml'), '<project/>', 'utf8');
    await mkdir(path.join(tempRoot, 'ignored'), { recursive: true });
    await writeFile(path.join(tempRoot, 'ignored', 'package.json'), '{}', 'utf8');
    await writeFile(path.join(tempRoot, 'ignored', 'composer.json'), '{}', 'utf8');
    await writeFile(path.join(tempRoot, '.gitignore'), 'ignored/\n', 'utf8');
    await writeFile(path.join(tempRoot, 'README.md'), '# Empty docs repo\n', 'utf8');

    const discovery = await discoverRepository(tempRoot);
    const fingerprint = fingerprintRepository(discovery);
    const selection = selectProfiles(fingerprint);

    expect(fingerprint.detectedEcosystems).toEqual([]);
    expect(selection.primaryProfile).toBe('generic');
    expect(selection.selectedProfiles).toEqual(['generic']);
  });

  it('never opens or leaks sensitive .env files during discovery and fingerprinting', async () => {
    const sentinel = 'SUPER_SECRET_SENTINEL_VALUE_9876';
    await writeFile(path.join(tempRoot, 'package.json'), '{"name":"demo"}\n', 'utf8');
    await writeFile(path.join(tempRoot, '.env'), `API_KEY=${sentinel}\n`, 'utf8');

    const openSpy = vi.fn(defaultDiscoveryFs.open);
    const spyFs: DiscoveryFsAdapter = { ...defaultDiscoveryFs, open: openSpy };

    const discovery = await discoverRepository(tempRoot, { fs: spyFs });
    const fingerprint = fingerprintRepository(discovery);
    const selection = selectProfiles(fingerprint);

    expect(openSpy).not.toHaveBeenCalled();
    expect(JSON.stringify({ fingerprint, selection })).not.toContain(sentinel);
    expect(fingerprint.detectedEcosystems).toEqual(['node']);
    expect(selection.primaryProfile).toBe('node');
  });

  it('never uses symlinked manifests as ecosystem evidence', async () => {
    const root = path.resolve(tmpdir(), 'virtual-fp-symlink');
    const makeDirent = (name: string, kind: 'file' | 'symlink'): DiscoveryDirentLike => ({
      name,
      isDirectory: () => false,
      isFile: () => kind === 'file',
      isSymbolicLink: () => kind === 'symlink',
    });

    const adapter: DiscoveryFsAdapter = {
      stat: async () => ({ isDirectory: () => true, isFile: () => false, size: 0 }),
      lstat: async () => ({
        isDirectory: () => true,
        isFile: () => false,
        isSymbolicLink: () => false,
        size: 0,
      }),
      realpath: async (p) => p,
      access: async () => undefined,
      readdir: async () => [makeDirent('package.json', 'symlink'), makeDirent('README.md', 'file')],
      open: async () => {
        throw new Error('Must not open files');
      },
    };

    const discovery = await discoverRepository(root, { fs: adapter });
    const fingerprint = fingerprintRepository(discovery);
    const selection = selectProfiles(fingerprint);

    expect(fingerprint.detectedEcosystems).toEqual([]);
    expect(selection.primaryProfile).toBe('generic');
    expect(fingerprint.limitations.some((l) => l.toLowerCase().includes('symbolic link'))).toBe(
      true,
    );
  });

  it('handles incomplete discovery conservatively and preserves discovery diagnostics', async () => {
    await writeFile(path.join(tempRoot, 'package.json'), '{}', 'utf8');
    await writeFile(path.join(tempRoot, 'composer.json'), '{}', 'utf8');

    const discovery = await discoverRepository(tempRoot, { limits: { maxFiles: 1 } });
    const fingerprint = fingerprintRepository(discovery);
    const selection = selectProfiles(fingerprint);

    expect(discovery.complete).toBe(false);
    expect(fingerprint.discoveryIncomplete).toBe(true);
    expect(fingerprint.discoveryDiagnostics.some((d) => d.code === 'MAX_FILES_REACHED')).toBe(true);
    expect(selection.confidence).toBe('medium');
    expect(fingerprint.signals.every((s) => s.confidence !== 'high')).toBe(true);
  });

  it('classifies end-to-end real-FS monorepo deterministically', async () => {
    await mkdir(path.join(tempRoot, 'apps', 'web'), { recursive: true });
    await mkdir(path.join(tempRoot, 'services', 'api'), { recursive: true });
    await mkdir(path.join(tempRoot, 'services', 'jobs'), { recursive: true });
    await writeFile(path.join(tempRoot, 'apps', 'web', 'package.json'), '{}', 'utf8');
    await writeFile(path.join(tempRoot, 'services', 'api', 'composer.json'), '{}', 'utf8');
    await writeFile(path.join(tempRoot, 'services', 'jobs', 'pom.xml'), '<project/>', 'utf8');
    await writeFile(path.join(tempRoot, 'Dockerfile'), 'FROM node:26\n', 'utf8');

    const discovery = await discoverRepository(tempRoot);
    const fp1 = fingerprintRepository(discovery);
    const fp2 = fingerprintRepository(discovery);
    const sel = selectProfiles(fp1);

    expect(fp2).toEqual(fp1);
    expect(fp1.hasContainerSignals).toBe(true);
    expect(fp1.detectedEcosystems).toEqual(['node', 'php', 'java']);
    expect(sel.primaryProfile).toBe('full-stack');
    expect(sel.selectedProfiles).toEqual(['node', 'php', 'java', 'full-stack']);
  });
});
