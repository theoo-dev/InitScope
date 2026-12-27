import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  defaultDiscoveryFs,
  discoverRepository,
  type DiscoveryDirentLike,
  type DiscoveryFsAdapter,
} from '../../../src/core/discovery/index.js';
import { fingerprintRepository, selectProfiles } from '../../../src/core/fingerprint/index.js';
import { parseRepositoryMetadata } from '../../../src/parsers/orchestrator.js';

async function snapshotHashes(root: string): Promise<Record<string, string>> {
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
        result[rel] = createHash('sha256')
          .update(await readFile(full))
          .digest('hex');
      }
    }
  }
  await walk(root);
  return result;
}

describe('parseRepositoryMetadata', () => {
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), 'initscope-parsers-orch-'));
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it('parses a mixed monorepo keeping per-project metadata tied to source paths without modifying files', async () => {
    await mkdir(path.join(tempRoot, 'apps', 'web'), { recursive: true });
    await mkdir(path.join(tempRoot, 'apps', 'cli'), { recursive: true });
    await mkdir(path.join(tempRoot, 'services', 'api'), { recursive: true });
    await mkdir(path.join(tempRoot, 'services', 'maven-svc', '.mvn', 'wrapper'), {
      recursive: true,
    });
    await mkdir(path.join(tempRoot, 'services', 'gradle-svc', 'gradle', 'wrapper'), {
      recursive: true,
    });

    await writeFile(
      path.join(tempRoot, 'apps', 'web', 'package.json'),
      JSON.stringify({ name: 'web', engines: { node: '26.x' }, scripts: { dev: 'vite' } }),
      'utf8',
    );
    await writeFile(
      path.join(tempRoot, 'apps', 'web', 'pnpm-lock.yaml'),
      'lockfileVersion: 9\n',
      'utf8',
    );
    await writeFile(path.join(tempRoot, 'apps', 'web', '.nvmrc'), 'v26.1.0\n', 'utf8');

    await writeFile(
      path.join(tempRoot, 'apps', 'cli', 'package.json'),
      JSON.stringify({ name: 'cli', packageManager: 'npm@11.0.0', bin: { cli: './bin.js' } }),
      'utf8',
    );
    await writeFile(path.join(tempRoot, 'apps', 'cli', 'package-lock.json'), '{}\n', 'utf8');

    await writeFile(
      path.join(tempRoot, 'services', 'api', 'composer.json'),
      JSON.stringify({ name: 'acme/api', type: 'library', require: { php: '^8.3' } }),
      'utf8',
    );
    await writeFile(path.join(tempRoot, 'services', 'api', 'composer.lock'), '{}\n', 'utf8');
    await writeFile(path.join(tempRoot, 'services', 'api', '.php-version'), '8.3.14\n', 'utf8');

    await writeFile(
      path.join(tempRoot, 'services', 'maven-svc', 'pom.xml'),
      '<project><groupId>com.acme</groupId><artifactId>mvn-svc</artifactId><properties><java.version>21</java.version></properties></project>',
      'utf8',
    );
    await writeFile(
      path.join(tempRoot, 'services', 'maven-svc', 'mvnw'),
      '#!/bin/sh\necho NO\n',
      'utf8',
    );
    await writeFile(
      path.join(tempRoot, 'services', 'maven-svc', '.mvn', 'wrapper', 'maven-wrapper.properties'),
      'distributionUrl=https://repo.maven.apache.org/maven2/org/apache/maven/apache-maven/3.9.9/apache-maven-3.9.9-bin.zip\n',
      'utf8',
    );

    await writeFile(
      path.join(tempRoot, 'services', 'gradle-svc', 'build.gradle.kts'),
      'plugins { id("java-library") }\njava { toolchain { languageVersion.set(JavaLanguageVersion.of(17)) } }\n',
      'utf8',
    );
    await writeFile(
      path.join(tempRoot, 'services', 'gradle-svc', 'gradlew'),
      '#!/bin/sh\necho NO\n',
      'utf8',
    );
    await writeFile(
      path.join(
        tempRoot,
        'services',
        'gradle-svc',
        'gradle',
        'wrapper',
        'gradle-wrapper.properties',
      ),
      'distributionUrl=https\\://services.gradle.org/distributions/gradle-8.10.2-bin.zip\n',
      'utf8',
    );

    await writeFile(path.join(tempRoot, 'README.md'), '# Monorepo\n\n## Apps\n', 'utf8');
    await writeFile(path.join(tempRoot, '.env'), 'SECRET=NEVER_READ\n', 'utf8');

    const before = await snapshotHashes(tempRoot);
    const openedPaths: string[] = [];
    const spyFs: DiscoveryFsAdapter = {
      ...defaultDiscoveryFs,
      open: async (targetPath, flags) => {
        openedPaths.push(path.relative(tempRoot, targetPath).split(path.sep).join('/'));
        return defaultDiscoveryFs.open(targetPath, flags);
      },
    };

    const discovery = await discoverRepository(tempRoot);
    const fingerprint = fingerprintRepository(discovery);
    const result = await parseRepositoryMetadata(discovery, fingerprint, { fs: spyFs });
    const after = await snapshotHashes(tempRoot);

    expect(after).toEqual(before);

    // Must NEVER open .env, lockfiles, or wrapper scripts
    expect(openedPaths).not.toContain('.env');
    expect(openedPaths).not.toContain('apps/web/pnpm-lock.yaml');
    expect(openedPaths).not.toContain('apps/cli/package-lock.json');
    expect(openedPaths).not.toContain('services/api/composer.lock');
    expect(openedPaths).not.toContain('services/maven-svc/mvnw');
    expect(openedPaths).not.toContain('services/gradle-svc/gradlew');

    expect(result.nodeProjects.map((p) => p.sourcePath)).toEqual([
      'apps/cli/package.json',
      'apps/web/package.json',
    ]);
    expect(result.nodeProjects[0]?.lockfiles.map((l) => l.type)).toEqual(['npm']);
    expect(result.nodeProjects[1]?.lockfiles.map((l) => l.type)).toEqual(['pnpm']);
    expect(result.nodeProjects[1]?.runtimeFiles[0]?.normalizedVersion).toBe('26.1.0');

    expect(result.phpProjects).toHaveLength(1);
    expect(result.phpProjects[0]?.lockfile?.sourcePath).toBe('services/api/composer.lock');
    expect(result.phpProjects[0]?.runtimeFiles[0]?.normalizedVersion).toBe('8.3.14');

    expect(result.mavenProjects[0]?.wrapper?.distributionVersion).toBe('3.9.9');
    expect(result.gradleProjects[0]?.wrapper?.distributionVersion).toBe('8.10.2');
    expect(result.markdownDocuments[0]?.title).toBe('Monorepo');
    expect(result.refinedProjectClassification.projectType).toBe('full-stack');
    expect(
      selectProfiles({ ...fingerprint, projectClassification: result.refinedProjectClassification })
        .primaryProfile,
    ).toBe('full-stack');
    expect(JSON.stringify(result)).not.toContain('NEVER_READ');
  });

  it('skips excluded, gitignored, symlinked, and malformed entries and isolates safe-read failures', async () => {
    await mkdir(path.join(tempRoot, 'node_modules', 'dep'), { recursive: true });
    await writeFile(path.join(tempRoot, 'node_modules', 'dep', 'package.json'), '{}', 'utf8');
    await mkdir(path.join(tempRoot, 'ignored'), { recursive: true });
    await writeFile(path.join(tempRoot, 'ignored', 'package.json'), '{}', 'utf8');
    await writeFile(path.join(tempRoot, '.gitignore'), 'ignored/\n', 'utf8');
    await writeFile(path.join(tempRoot, 'package.json'), JSON.stringify({ name: 'root' }), 'utf8');
    await mkdir(path.join(tempRoot, 'broken'), { recursive: true });
    await writeFile(
      path.join(tempRoot, 'broken', 'package.json'),
      JSON.stringify({ name: 'b' }),
      'utf8',
    );

    const discovery = await discoverRepository(tempRoot);
    const spyFs: DiscoveryFsAdapter = {
      ...defaultDiscoveryFs,
      open: async (targetPath, flags) => {
        if (targetPath.includes('broken')) {
          throw Object.assign(new Error('Permission denied'), { code: 'EACCES' });
        }
        return defaultDiscoveryFs.open(targetPath, flags);
      },
    };

    const result = await parseRepositoryMetadata(
      {
        ...discovery,
        files: [
          ...discovery.files,
          { path: 'link/package.json', extension: '.json', sizeBytes: 10, isSymlink: true },
          { path: '../outside/package.json', extension: '.json', sizeBytes: 10, isSymlink: false },
        ],
      },
      undefined,
      { fs: spyFs },
    );

    expect(result.nodeProjects.map((p) => p.sourcePath)).toEqual(['package.json']);
    expect(result.diagnostics.some((d) => d.code === 'SAFE_READ_FAILED')).toBe(true);
  });

  it('enforces metadata file, markdown document, and aggregate byte limits deterministically', async () => {
    await writeFile(path.join(tempRoot, 'package.json'), JSON.stringify({ name: 'a' }), 'utf8');
    await mkdir(path.join(tempRoot, 'sub'), { recursive: true });
    await writeFile(
      path.join(tempRoot, 'sub', 'package.json'),
      JSON.stringify({ name: 'b' }),
      'utf8',
    );
    await writeFile(path.join(tempRoot, 'README.md'), '# Root\n', 'utf8');
    await writeFile(path.join(tempRoot, 'CONTRIBUTING.md'), '# Contrib\n', 'utf8');

    const discovery = await discoverRepository(tempRoot);

    const fileLimited = await parseRepositoryMetadata(discovery, undefined, {
      limits: { maxMetadataFiles: 1, maxMarkdownDocuments: 1 },
    });
    expect(fileLimited.truncated).toBe(true);
    expect(fileLimited.truncatedReasons).toEqual(['max_markdown_documents', 'max_metadata_files']);
    expect(fileLimited.nodeProjects.map((p) => p.sourcePath)).toEqual(['package.json']);
    expect(fileLimited.markdownDocuments.map((d) => d.sourcePath)).toEqual(['CONTRIBUTING.md']);

    const byteLimited = await parseRepositoryMetadata(discovery, undefined, {
      limits: { maxAggregateBytes: 10 },
    });
    expect(byteLimited.truncated).toBe(true);
    expect(byteLimited.truncatedReasons).toContain('max_aggregate_bytes');
  });

  it('produces identical deterministic output regardless of inventory ordering and ignores symlinked adapters', async () => {
    await writeFile(path.join(tempRoot, 'package.json'), JSON.stringify({ name: 'app' }), 'utf8');
    await writeFile(path.join(tempRoot, 'composer.json'), JSON.stringify({ name: 'a/b' }), 'utf8');
    await writeFile(path.join(tempRoot, 'README.md'), '# Demo\n', 'utf8');

    const discovery = await discoverRepository(tempRoot);
    const reversedDiscovery = { ...discovery, files: [...discovery.files].reverse() };

    const r1 = await parseRepositoryMetadata(discovery);
    const r2 = await parseRepositoryMetadata(reversedDiscovery);
    expect(r2).toEqual(r1);

    const makeDirent = (name: string): DiscoveryDirentLike => ({
      name,
      isDirectory: () => false,
      isFile: () => true,
      isSymbolicLink: () => false,
    });
    const openSpy = vi.fn(defaultDiscoveryFs.open);
    const emptyDiscovery = await discoverRepository(path.resolve(tmpdir(), 'virtual-p5-empty'), {
      fs: {
        stat: async () => ({ isDirectory: () => true, isFile: () => false, size: 0 }),
        lstat: async () => ({
          isDirectory: () => true,
          isFile: () => false,
          isSymbolicLink: () => false,
          size: 0,
        }),
        realpath: async (p) => p,
        access: async () => undefined,
        readdir: async () => [makeDirent('.env')],
        open: openSpy,
      },
    });
    await parseRepositoryMetadata(emptyDiscovery, undefined, {
      fs: { ...defaultDiscoveryFs, open: openSpy },
    });
    expect(openSpy).not.toHaveBeenCalled();
  });

  it('reports skipped_due_to_limit vs missing_properties, skips .txt/.rst README, and tracks maxDiagnostics suppression', async () => {
    await mkdir(path.join(tempRoot, 'svc-a', '.mvn', 'wrapper'), { recursive: true });
    await writeFile(path.join(tempRoot, 'svc-a', 'mvnw'), '#!/bin/sh\n', 'utf8');
    await writeFile(
      path.join(tempRoot, 'svc-a', '.mvn', 'wrapper', 'maven-wrapper.properties'),
      'distributionUrl=https://repo.maven.apache.org/maven2/org/apache/maven/apache-maven/3.9.9/apache-maven-3.9.9-bin.zip\n',
      'utf8',
    );
    await mkdir(path.join(tempRoot, 'svc-b'), { recursive: true });
    await writeFile(path.join(tempRoot, 'svc-b', 'mvnw'), '#!/bin/sh\n', 'utf8');
    await writeFile(path.join(tempRoot, 'package.json'), '{bad json', 'utf8');
    await writeFile(path.join(tempRoot, 'README.txt'), '# Not Markdown\n', 'utf8');
    await writeFile(path.join(tempRoot, 'CONTRIBUTING.rst'), 'Not Markdown\n', 'utf8');

    const discovery = await discoverRepository(tempRoot);

    const limited = await parseRepositoryMetadata(discovery, undefined, {
      limits: { maxMetadataFiles: 1, maxDiagnostics: 1 },
    });

    expect(limited.markdownDocuments).toEqual([]);
    const wrapperA = limited.javaWrappers.find((w) => w.directory === 'svc-a');
    const wrapperB = limited.javaWrappers.find((w) => w.directory === 'svc-b');
    expect(wrapperA?.status).toBe('skipped_due_to_limit');
    expect(wrapperB?.status).toBe('missing_properties');
    expect(limited.stats.diagnosticsRecorded).toBe(1);
    expect(limited.stats.diagnosticsSuppressed).toBeGreaterThanOrEqual(1);
    expect(limited.limitations.some((l) => l.includes('Suppressed'))).toBe(true);
  });

  it('skips markdown reads when aggregate byte budget is already exhausted', async () => {
    await writeFile(path.join(tempRoot, 'package.json'), JSON.stringify({ name: 'app' }), 'utf8');
    await writeFile(path.join(tempRoot, 'README.md'), '# Hello\n', 'utf8');

    const discovery = await discoverRepository(tempRoot);
    const opened: string[] = [];
    const spyFs: DiscoveryFsAdapter = {
      ...defaultDiscoveryFs,
      open: async (targetPath, flags) => {
        opened.push(path.relative(tempRoot, targetPath).split(path.sep).join('/'));
        return defaultDiscoveryFs.open(targetPath, flags);
      },
    };

    const res = await parseRepositoryMetadata(discovery, undefined, {
      limits: { maxAggregateBytes: 5 },
      fs: spyFs,
    });
    expect(res.truncated).toBe(true);
    expect(res.truncatedReasons).toContain('max_aggregate_bytes');
    expect(opened).not.toContain('README.md');
  });
});
