import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_DISCOVERY_LIMITS,
  type DiscoveryResult,
} from '../../../src/core/discovery/index.js';
import type { ProfileId } from '../../../src/core/domain/index.js';
import { fingerprintRepository } from '../../../src/core/fingerprint/detector.js';
import { selectProfiles } from '../../../src/core/fingerprint/selector.js';

function fp(paths: readonly string[], overrides: Partial<DiscoveryResult> = {}) {
  const discovery: DiscoveryResult = {
    canonicalRootPath: 'D:\\virtual\\repo',
    files: paths.map((p) => ({
      path: p,
      extension: path.posix.extname(p).toLowerCase(),
      sizeBytes: 64,
      isSymlink: false,
    })),
    complete: true,
    truncatedReasons: [],
    limits: DEFAULT_DISCOVERY_LIMITS,
    stats: {
      directoriesVisited: 1,
      filesDiscovered: paths.length,
      symlinksSkipped: 0,
      unsupportedEntriesSkipped: 0,
      excludedByDefaultCount: 0,
      excludedByGitignoreCount: 0,
      diagnosticsRecorded: 0,
      diagnosticsSuppressed: 0,
      durationMs: 1,
    },
    diagnostics: [],
    ...overrides,
  };
  return fingerprintRepository(discovery);
}

describe('selectProfiles', () => {
  it('automatically selects single ecosystems when library markers are absent', () => {
    const node = selectProfiles(fp(['package.json', 'src/index.ts']));
    expect(node.mode).toBe('automatic');
    expect(node.requestedProfile).toBe('auto');
    expect(node.primaryProfile).toBe('node');
    expect(node.selectedProfiles).toEqual(['node']);
    expect(node.confidence).toBe('high');

    const php = selectProfiles(fp(['composer.json']), { requestedProfile: 'auto' });
    expect(php.mode).toBe('automatic');
    expect(php.primaryProfile).toBe('php');
    expect(php.selectedProfiles).toEqual(['php']);

    const java = selectProfiles(fp(['pom.xml']));
    expect(java.mode).toBe('automatic');
    expect(java.primaryProfile).toBe('java');
    expect(java.selectedProfiles).toEqual(['java']);
  });

  it('selects full-stack and preserves individual ecosystems for all mixed combinations', () => {
    expect(selectProfiles(fp(['package.json', 'composer.json']))).toMatchObject({
      mode: 'automatic',
      primaryProfile: 'full-stack',
      selectedProfiles: ['node', 'php', 'full-stack'],
      detectedEcosystems: ['node', 'php'],
    });

    expect(selectProfiles(fp(['package.json', 'pom.xml']))).toMatchObject({
      mode: 'automatic',
      primaryProfile: 'full-stack',
      selectedProfiles: ['node', 'java', 'full-stack'],
      detectedEcosystems: ['node', 'java'],
    });

    expect(selectProfiles(fp(['composer.json', 'build.gradle']))).toMatchObject({
      mode: 'automatic',
      primaryProfile: 'full-stack',
      selectedProfiles: ['php', 'java', 'full-stack'],
      detectedEcosystems: ['php', 'java'],
    });

    expect(selectProfiles(fp(['package.json', 'composer.json', 'pom.xml']))).toMatchObject({
      mode: 'automatic',
      primaryProfile: 'full-stack',
      selectedProfiles: ['node', 'php', 'java', 'full-stack'],
      detectedEcosystems: ['node', 'php', 'java'],
    });
  });

  it('falls back to generic for empty, docs-only, Docker-only, weak-only, and ambiguous repos', () => {
    for (const files of [
      [],
      ['README.md'],
      ['Dockerfile', 'docker-compose.yml'],
      ['index.php'],
      ['.nvmrc'],
      ['.nvmrc', '.node-version'],
      ['mvnw', 'mvnw.cmd'],
      ['src/main.txt', 'lib/util.txt'],
      ['.gitignore', '.editorconfig', 'eslint.config.js'],
      ['pyproject.toml', 'Cargo.toml', 'go.mod'],
    ]) {
      const result = selectProfiles(fp(files));
      expect(result.mode).toBe('automatic');
      expect(result.primaryProfile).toBe('generic');
      expect(result.selectedProfiles).toEqual(['generic']);
      expect(result.confidence).toBe('low');
    }
  });

  it('selects library automatically only for unambiguous library evidence and lowers confidence on lockfile conflicts', () => {
    const libSelection = selectProfiles(fp(['package.json', 'tsup.config.ts', 'src/index.ts']));
    expect(libSelection.mode).toBe('automatic');
    expect(libSelection.primaryProfile).toBe('library');
    expect(libSelection.selectedProfiles).toEqual(['node', 'library']);
    expect(libSelection.confidence).toBe('medium');

    const conflictLibApp = selectProfiles(fp(['package.json', '.npmignore', 'Dockerfile']));
    expect(conflictLibApp.primaryProfile).toBe('node');
    expect(conflictLibApp.selectedProfiles).toEqual(['node']);

    const appSelection = selectProfiles(fp(['package.json', 'next.config.mjs']));
    expect(appSelection.primaryProfile).toBe('node');
    expect(appSelection.selectedProfiles).toEqual(['node']);

    const lockConflict = selectProfiles(
      fp(['package.json', 'package-lock.json', 'pnpm-lock.yaml']),
    );
    expect(lockConflict.primaryProfile).toBe('node');
    expect(lockConflict.selectedProfiles).toEqual(['node']);
    expect(lockConflict.confidence).toBe('medium');
    expect(lockConflict.ambiguities.some((a) => a.toLowerCase().includes('lockfile'))).toBe(true);
    expect(lockConflict.reasons.some((r) => r.toLowerCase().includes('conflict'))).toBe(true);

    const independentNode = selectProfiles(fp(['.nvmrc', 'vite.config.ts']));
    expect(independentNode.primaryProfile).toBe('node');
    expect(independentNode.selectedProfiles).toEqual(['node']);
    expect(independentNode.confidence).toBe('medium');
  });

  it('caps automatic selection confidence at medium when discovery is incomplete', () => {
    const result = selectProfiles(
      fp(['package.json'], { complete: false, truncatedReasons: ['max_files'] }),
    );
    expect(result.primaryProfile).toBe('node');
    expect(result.confidence).toBe('medium');
    expect(result.reasons.some((r) => r.toLowerCase().includes('incomplete'))).toBe(true);
  });

  it('honors every explicit concrete profile without letting automatic detection override it', () => {
    const nodeFp = fp(['package.json']);

    for (const explicit of ['node', 'php', 'java', 'full-stack', 'library', 'generic'] as const) {
      const result = selectProfiles(nodeFp, { requestedProfile: explicit });
      expect(result.mode).toBe('explicit');
      expect(result.requestedProfile).toBe(explicit);
      expect(result.primaryProfile).toBe(explicit);
      expect(result.selectedProfiles).toEqual([explicit]);
      expect(result.detectedEcosystems).toEqual(['node']);
    }

    const mismatch = selectProfiles(nodeFp, { requestedProfile: 'php' });
    expect(mismatch.ambiguities.some((a) => a.toLowerCase().includes('php'))).toBe(true);

    const singleFullStack = selectProfiles(nodeFp, { requestedProfile: 'full-stack' });
    expect(singleFullStack.confidence).toBe('low');
    expect(singleFullStack.ambiguities.some((a) => a.toLowerCase().includes('full-stack'))).toBe(
      true,
    );

    const matchedFullStack = selectProfiles(fp(['package.json', 'composer.json']), {
      requestedProfile: 'full-stack',
    });
    expect(matchedFullStack.confidence).toBe('high');
  });

  it('throws RangeError for unsupported profile IDs and produces deterministic output', () => {
    const nodeFp = fp(['package.json', 'composer.json']);
    for (const bad of ['containerized', '__proto__', 'toString', '']) {
      expect(() => selectProfiles(nodeFp, { requestedProfile: bad as ProfileId })).toThrow(
        RangeError,
      );
    }

    expect(selectProfiles(nodeFp)).toEqual(selectProfiles(nodeFp));
  });
});
