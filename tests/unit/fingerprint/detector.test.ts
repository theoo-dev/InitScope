import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_DISCOVERY_LIMITS,
  type DiscoveryResult,
} from '../../../src/core/discovery/index.js';
import type { FileInventoryItem } from '../../../src/core/domain/index.js';
import { fingerprintRepository } from '../../../src/core/fingerprint/detector.js';

function makeDiscovery(
  paths: readonly (string | (Partial<FileInventoryItem> & { path: string }))[],
  overrides: Partial<DiscoveryResult> = {},
): DiscoveryResult {
  const files: FileInventoryItem[] = paths.map((entry) => {
    if (typeof entry === 'string') {
      return {
        path: entry,
        extension: path.posix.extname(entry).toLowerCase(),
        sizeBytes: 64,
        isSymlink: false,
      };
    }
    return {
      path: entry.path,
      extension: entry.extension ?? path.posix.extname(entry.path).toLowerCase(),
      sizeBytes: entry.sizeBytes ?? 64,
      isSymlink: entry.isSymlink ?? false,
    };
  });

  return {
    canonicalRootPath: 'D:\\virtual\\repo',
    files,
    complete: true,
    truncatedReasons: [],
    limits: DEFAULT_DISCOVERY_LIMITS,
    stats: {
      directoriesVisited: 1,
      filesDiscovered: files.length,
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
}

describe('fingerprintRepository', () => {
  it('detects a pure Node.js repository with strong, moderate, and weak signals', () => {
    const result = fingerprintRepository(
      makeDiscovery([
        'package.json',
        'pnpm-lock.yaml',
        '.nvmrc',
        'vite.config.ts',
        'tsconfig.json',
        'src/index.ts',
        'src/app.tsx',
        'README.md',
      ]),
    );

    expect(result.detectedEcosystems).toEqual(['node']);
    expect(result.hasContainerSignals).toBe(false);
    expect(result.ambiguities).toEqual([]);

    const nodeSummary = result.ecosystems.find((e) => e.ecosystem === 'node');
    expect(nodeSummary).toEqual({
      ecosystem: 'node',
      detected: true,
      ambiguous: false,
      confidence: 'high',
      strongSignalCount: 2,
      moderateSignalCount: 2,
      moderateCategoryCount: 2,
      weakSignalCount: 2,
      evidencePaths: [
        '.nvmrc',
        'package.json',
        'pnpm-lock.yaml',
        'src/app.tsx',
        'tsconfig.json',
        'vite.config.ts',
      ],
    });
    expect(result.signals.some((s) => s.kind === 'manifest' && s.source === 'package.json')).toBe(
      true,
    );
    expect(result.signals.some((s) => s.kind === 'lockfile' && s.value === 'pnpm-lockfile')).toBe(
      true,
    );
    expect(
      result.signals.some((s) => s.kind === 'runtime_declaration' && s.source === '.nvmrc'),
    ).toBe(true);
    expect(
      result.signals.some((s) => s.kind === 'framework_marker' && s.source === 'vite.config.ts'),
    ).toBe(true);
    expect(result.signals.some((s) => s.kind === 'documentation' && s.source === 'README.md')).toBe(
      true,
    );
  });

  it('detects a pure PHP repository and treats companion artisan as moderate evidence', () => {
    const result = fingerprintRepository(
      makeDiscovery([
        'composer.json',
        'composer.lock',
        '.php-version',
        'symfony.lock',
        'artisan',
        'src/Kernel.php',
      ]),
    );

    expect(result.detectedEcosystems).toEqual(['php']);
    expect(result.ambiguities).toEqual([]);

    const phpSummary = result.ecosystems.find((e) => e.ecosystem === 'php');
    expect(phpSummary?.detected).toBe(true);
    expect(phpSummary?.confidence).toBe('high');
    expect(phpSummary?.strongSignalCount).toBe(2);
    expect(phpSummary?.moderateSignalCount).toBe(3);
    expect(phpSummary?.weakSignalCount).toBe(1);

    const artisanSignal = result.signals.find((s) => s.source === 'artisan');
    expect(artisanSignal?.strength).toBe('moderate');
    expect(artisanSignal?.value).toBe('laravel-artisan');
  });

  it('detects a pure Java repository across Maven and Gradle build/wrapper indicators', () => {
    const maven = fingerprintRepository(
      makeDiscovery([
        'pom.xml',
        'mvnw',
        'mvnw.cmd',
        '.mvn/wrapper/maven-wrapper.properties',
        'src/main/java/App.java',
      ]),
    );
    expect(maven.detectedEcosystems).toEqual(['java']);
    expect(maven.ambiguities).toEqual([]);
    expect(maven.signals.some((s) => s.kind === 'build_file' && s.value === 'maven-pom')).toBe(
      true,
    );
    expect(maven.signals.some((s) => s.kind === 'wrapper' && s.value === 'maven-wrapper')).toBe(
      true,
    );

    const gradle = fingerprintRepository(
      makeDiscovery([
        'build.gradle.kts',
        'settings.gradle.kts',
        'gradlew',
        'gradle/wrapper/gradle-wrapper.properties',
        'src/Main.java',
      ]),
    );
    expect(gradle.detectedEcosystems).toEqual(['java']);
    expect(gradle.ambiguities).toEqual([]);
    expect(gradle.signals.some((s) => s.kind === 'build_file' && s.value === 'gradle-build')).toBe(
      true,
    );
    expect(
      gradle.signals.some((s) => s.kind === 'build_file' && s.value === 'gradle-settings'),
    ).toBe(true);
  });

  it('handles empty, docs-only, and unrelated repositories without false ecosystem detection', () => {
    for (const files of [[], ['README.md', 'CONTRIBUTING.md'], ['notes.txt', 'data/sample.csv']]) {
      const result = fingerprintRepository(makeDiscovery(files));
      expect(result.detectedEcosystems).toEqual([]);
      expect(result.hasContainerSignals).toBe(false);
      expect(result.ambiguities).toEqual([]);
    }
  });

  it('records Docker and Compose files as presence-only signals (FR-009 deferred)', () => {
    const result = fingerprintRepository(
      makeDiscovery(['Dockerfile', 'Dockerfile.dev', 'docker-compose.yml', 'compose.yaml']),
    );

    expect(result.hasContainerSignals).toBe(true);
    expect(result.detectedEcosystems).toEqual([]);
    const dockerSignals = result.signals.filter((s) => s.ecosystem === 'docker');
    expect(dockerSignals).toHaveLength(4);
    for (const signal of dockerSignals) {
      expect(signal.kind).toBe('container_file');
      expect(signal.notes).toContain('FR-009');
    }
  });

  it('detects mixed and monorepo ecosystems without double-counting repeated manifests', () => {
    const result = fingerprintRepository(
      makeDiscovery([
        'apps/web/package.json',
        'apps/admin/package.json',
        'services/api/composer.json',
        'services/jobs/pom.xml',
      ]),
    );

    expect(result.detectedEcosystems).toEqual(['node', 'php', 'java']);
    const nodeSummary = result.ecosystems.find((e) => e.ecosystem === 'node');
    expect(nodeSummary?.strongSignalCount).toBe(2);
    expect(nodeSummary?.evidencePaths).toEqual([
      'apps/admin/package.json',
      'apps/web/package.json',
    ]);
  });

  it('marks weak-only, single-moderate, and isolated artisan evidence as ambiguous rather than confirmed', () => {
    const cases = [
      { files: ['index.php'], ecosystem: 'php' },
      { files: ['Main.java'], ecosystem: 'java' },
      { files: ['tsconfig.json', 'src/index.ts'], ecosystem: 'node' },
      { files: ['.nvmrc'], ecosystem: 'node' },
      { files: ['artisan'], ecosystem: 'php' },
    ] as const;

    for (const { files, ecosystem } of cases) {
      const result = fingerprintRepository(makeDiscovery(files));
      expect(result.detectedEcosystems).toEqual([]);
      const summary = result.ecosystems.find((e) => e.ecosystem === ecosystem);
      expect(summary?.detected).toBe(false);
      expect(summary?.ambiguous).toBe(true);
      expect(result.ambiguities.length).toBeGreaterThan(0);
    }
  });

  it('reports ambiguity and downgrades confidence when conflicting lockfiles or build tools coexist in the same directory', () => {
    const lockConflict = fingerprintRepository(
      makeDiscovery(['package.json', 'package-lock.json', 'pnpm-lock.yaml']),
    );
    expect(lockConflict.detectedEcosystems).toEqual(['node']);
    expect(lockConflict.ecosystems.find((e) => e.ecosystem === 'node')).toMatchObject({
      detected: true,
      ambiguous: true,
      confidence: 'medium',
    });
    expect(lockConflict.ambiguities.some((a) => a.toLowerCase().includes('lockfile'))).toBe(true);

    const javaConflict = fingerprintRepository(makeDiscovery(['pom.xml', 'build.gradle']));
    expect(javaConflict.detectedEcosystems).toEqual(['java']);
    expect(javaConflict.ecosystems.find((e) => e.ecosystem === 'java')).toMatchObject({
      detected: true,
      ambiguous: true,
      confidence: 'medium',
    });
    expect(javaConflict.ambiguities.some((a) => a.toLowerCase().includes('maven'))).toBe(true);

    const monorepoSeparateDirs = fingerprintRepository(
      makeDiscovery([
        'apps/a/package.json',
        'apps/a/package-lock.json',
        'apps/b/package.json',
        'apps/b/pnpm-lock.yaml',
      ]),
    );
    expect(monorepoSeparateDirs.ecosystems.find((e) => e.ecosystem === 'node')).toMatchObject({
      detected: true,
      ambiguous: false,
      confidence: 'high',
    });
  });

  it('requires independent moderate evidence categories rather than correlated duplicate signals', () => {
    // Correlated runtime files (.nvmrc + .node-version) -> NOT confirmed
    const correlatedRuntime = fingerprintRepository(makeDiscovery(['.nvmrc', '.node-version']));
    expect(correlatedRuntime.detectedEcosystems).toEqual([]);
    expect(correlatedRuntime.ecosystems.find((e) => e.ecosystem === 'node')).toMatchObject({
      detected: false,
      ambiguous: true,
      moderateSignalCount: 2,
      moderateCategoryCount: 1,
    });

    // Multiple framework markers -> NOT confirmed
    const multiFrameworkNode = fingerprintRepository(
      makeDiscovery(['next.config.mjs', 'vite.config.ts']),
    );
    expect(multiFrameworkNode.detectedEcosystems).toEqual([]);
    expect(multiFrameworkNode.ecosystems.find((e) => e.ecosystem === 'node')).toMatchObject({
      detected: false,
      ambiguous: true,
      moderateSignalCount: 2,
      moderateCategoryCount: 1,
    });

    const multiFrameworkPhp = fingerprintRepository(
      makeDiscovery(['symfony.lock', 'wp-config-sample.php']),
    );
    expect(multiFrameworkPhp.detectedEcosystems).toEqual([]);
    expect(multiFrameworkPhp.ecosystems.find((e) => e.ecosystem === 'php')).toMatchObject({
      detected: false,
      ambiguous: true,
      moderateSignalCount: 2,
      moderateCategoryCount: 1,
    });

    // Multiple wrapper files -> NOT confirmed
    const mavenWrappersOnly = fingerprintRepository(
      makeDiscovery(['mvnw', 'mvnw.cmd', '.mvn/wrapper/maven-wrapper.properties']),
    );
    expect(mavenWrappersOnly.detectedEcosystems).toEqual([]);
    expect(mavenWrappersOnly.ecosystems.find((e) => e.ecosystem === 'java')).toMatchObject({
      detected: false,
      ambiguous: true,
      moderateSignalCount: 3,
      moderateCategoryCount: 1,
    });

    const gradleWrappersOnly = fingerprintRepository(
      makeDiscovery(['gradlew', 'gradlew.bat', 'gradle/wrapper/gradle-wrapper.properties']),
    );
    expect(gradleWrappersOnly.detectedEcosystems).toEqual([]);
    expect(gradleWrappersOnly.ecosystems.find((e) => e.ecosystem === 'java')).toMatchObject({
      detected: false,
      ambiguous: true,
      moderateSignalCount: 3,
      moderateCategoryCount: 1,
    });

    // Mixed Maven + Gradle wrappers -> still 1 moderate category ('wrapper'), NOT confirmed
    const mixedWrappers = fingerprintRepository(makeDiscovery(['mvnw', 'gradlew']));
    expect(mixedWrappers.detectedEcosystems).toEqual([]);
    expect(mixedWrappers.ecosystems.find((e) => e.ecosystem === 'java')).toMatchObject({
      detected: false,
      ambiguous: true,
      moderateSignalCount: 2,
      moderateCategoryCount: 1,
    });

    // Two independent moderate categories -> confirmed at medium confidence
    const independentNode = fingerprintRepository(makeDiscovery(['.nvmrc', 'vite.config.ts']));
    expect(independentNode.detectedEcosystems).toEqual(['node']);
    expect(independentNode.ecosystems.find((e) => e.ecosystem === 'node')).toMatchObject({
      detected: true,
      ambiguous: false,
      confidence: 'medium',
      moderateCategoryCount: 2,
    });

    const independentPhp = fingerprintRepository(makeDiscovery(['.php-version', 'symfony.lock']));
    expect(independentPhp.detectedEcosystems).toEqual(['php']);
    expect(independentPhp.ecosystems.find((e) => e.ecosystem === 'php')).toMatchObject({
      detected: true,
      confidence: 'medium',
      moderateCategoryCount: 2,
    });

    const independentJava = fingerprintRepository(makeDiscovery(['settings.gradle', 'gradlew']));
    expect(independentJava.detectedEcosystems).toEqual(['java']);
    expect(independentJava.ecosystems.find((e) => e.ecosystem === 'java')).toMatchObject({
      detected: true,
      confidence: 'medium',
      moderateCategoryCount: 2,
    });

    // Mixed strong + moderate -> confirmed at high confidence
    const mixedStrongModerate = fingerprintRepository(
      makeDiscovery(['package.json', '.nvmrc', 'vite.config.ts']),
    );
    expect(mixedStrongModerate.detectedEcosystems).toEqual(['node']);
    expect(mixedStrongModerate.ecosystems.find((e) => e.ecosystem === 'node')).toMatchObject({
      detected: true,
      ambiguous: false,
      confidence: 'high',
      strongSignalCount: 1,
      moderateCategoryCount: 2,
    });
  });

  it('classifies library, application, ambiguous, mixed, and unknown project types conservatively', () => {
    // Reusable library markers + confirmed Node.js (no app/deploy indicators)
    const library = fingerprintRepository(
      makeDiscovery(['package.json', 'tsup.config.ts', 'src/index.ts']),
    );
    expect(library.projectClassification).toMatchObject({
      projectType: 'library',
      confidence: 'medium',
      ambiguous: false,
    });
    expect(library.signals.filter((s) => s.kind === 'source_file')).toHaveLength(1);

    // Library markers alone without confirmed ecosystem -> unknown, does NOT confirm Node
    const unconfirmedLib = fingerprintRepository(makeDiscovery(['.npmignore', 'README.md']));
    expect(unconfirmedLib.detectedEcosystems).toEqual([]);
    expect(unconfirmedLib.projectClassification.projectType).toBe('unknown');

    // Deployable applications
    for (const appFiles of [
      ['package.json', 'next.config.mjs'],
      ['package.json', 'index.html'],
      ['package.json', 'vercel.json'],
      ['composer.json', 'public/index.php'],
      ['composer.json', 'artisan'],
      ['pom.xml', 'Dockerfile'],
    ]) {
      const app = fingerprintRepository(makeDiscovery(appFiles));
      expect(app.projectClassification).toMatchObject({
        projectType: 'application',
        confidence: 'medium',
        ambiguous: false,
      });
    }

    // Source/manifest only -> insufficient inventory evidence (unknown, not ambiguous)
    for (const minimalFiles of [
      ['package.json', 'src/index.ts'],
      ['composer.json', 'src/Helper.php'],
      ['pom.xml', 'src/Main.java'],
    ]) {
      const minimal = fingerprintRepository(makeDiscovery(minimalFiles));
      expect(minimal.projectClassification).toMatchObject({
        projectType: 'unknown',
        confidence: 'low',
        ambiguous: false,
      });
      expect(
        minimal.projectClassification.reasons.some((r) => r.toLowerCase().includes('phase 5')),
      ).toBe(true);
    }

    // Conflicting library + application markers -> unknown & ambiguous
    const conflict = fingerprintRepository(
      makeDiscovery(['package.json', '.npmignore', 'Dockerfile']),
    );
    expect(conflict.projectClassification).toMatchObject({
      projectType: 'unknown',
      confidence: 'low',
      ambiguous: true,
    });
    expect(conflict.ambiguities.some((a) => a.toLowerCase().includes('library'))).toBe(true);

    // Unconfirmed PHP framework marker does not conflict with a Node.js library
    const nodeLibWithStrayWp = fingerprintRepository(
      makeDiscovery(['package.json', '.npmignore', 'wp-config-sample.php']),
    );
    expect(nodeLibWithStrayWp.detectedEcosystems).toEqual(['node']);
    expect(nodeLibWithStrayWp.projectClassification).toMatchObject({
      projectType: 'library',
      confidence: 'medium',
      ambiguous: false,
    });

    // Docker + deployment config without any confirmed ecosystem -> unknown, generic
    const dockerDeployOnly = fingerprintRepository(makeDiscovery(['Dockerfile', 'vercel.json']));
    expect(dockerDeployOnly.detectedEcosystems).toEqual([]);
    expect(dockerDeployOnly.projectClassification.projectType).toBe('unknown');

    // Mixed ecosystems -> full-stack even when .npmignore is present
    const mixed = fingerprintRepository(
      makeDiscovery(['package.json', '.npmignore', 'composer.json']),
    );
    expect(mixed.projectClassification.projectType).toBe('full-stack');
  });

  it('emits bounded weak generic signals without confirming primary ecosystems', () => {
    // Documentation-only
    const docsOnly = fingerprintRepository(
      makeDiscovery(['README.md', 'CONTRIBUTING.md', 'CHANGELOG.md', 'LICENSE']),
    );
    expect(docsOnly.detectedEcosystems).toEqual([]);
    expect(docsOnly.signals.every((s) => s.ecosystem === 'generic' && s.strength === 'weak')).toBe(
      true,
    );
    expect(docsOnly.signals.map((s) => s.value)).toEqual([
      'changelog',
      'contributing',
      'license',
      'readme',
    ]);

    // Source-directory-only
    const dirsOnly = fingerprintRepository(
      makeDiscovery([
        'src/main.txt',
        'src/other.txt',
        'app/notes.txt',
        'lib/util.txt',
        'tests/a.txt',
      ]),
    );
    expect(dirsOnly.detectedEcosystems).toEqual([]);
    expect(dirsOnly.ambiguities).toEqual([]);
    expect(dirsOnly.signals.map((s) => ({ kind: s.kind, value: s.value }))).toEqual([
      { kind: 'directory_structure', value: 'directory:app' },
      { kind: 'directory_structure', value: 'directory:lib' },
      { kind: 'directory_structure', value: 'directory:src' },
      { kind: 'directory_structure', value: 'directory:tests' },
    ]);

    // Configuration-only (including eslint.config.js not double-counted as Node source)
    const configOnly = fingerprintRepository(
      makeDiscovery([
        '.gitignore',
        '.editorconfig',
        '.env.example',
        '.prettierrc.json',
        'eslint.config.js',
        '.github/workflows/ci.yml',
        'Makefile',
      ]),
    );
    expect(configOnly.detectedEcosystems).toEqual([]);
    expect(configOnly.ambiguities).toEqual([]);
    expect(
      configOnly.signals.every((s) => s.ecosystem === 'generic' && s.strength === 'weak'),
    ).toBe(true);
    expect(configOnly.signals.some((s) => s.ecosystem === 'node')).toBe(false);
    expect(configOnly.signals.some((s) => s.value === 'github-workflows')).toBe(true);

    // Non-initial-ecosystem manifests
    const otherEcosystems = fingerprintRepository(
      makeDiscovery(['pyproject.toml', 'Cargo.toml', 'go.mod', 'Makefile']),
    );
    expect(otherEcosystems.detectedEcosystems).toEqual([]);
    expect(
      otherEcosystems.signals.every((s) => s.ecosystem === 'generic' && s.kind === 'manifest'),
    ).toBe(true);

    // Unrelated files only -> zero signals
    const unrelated = fingerprintRepository(makeDiscovery(['notes.txt', 'data/sample.csv']));
    expect(unrelated.signals).toEqual([]);
    expect(unrelated.detectedEcosystems).toEqual([]);
  });

  it('ignores symlink entries and malformed inventory paths and deduplicates exact duplicates', () => {
    const result = fingerprintRepository(
      makeDiscovery([
        { path: 'package.json', isSymlink: true },
        { path: 'composer.json', isSymlink: false },
        { path: 'composer.json', isSymlink: false },
        { path: '../escape/pom.xml', isSymlink: false },
        { path: 'C:\\win\\build.gradle', isSymlink: false },
        { path: '/etc/package.json', isSymlink: false },
        { path: 'bad\\path.php', isSymlink: false },
        { path: '', isSymlink: false },
        { path: 'null\0.java', isSymlink: false },
      ]),
    );

    expect(result.detectedEcosystems).toEqual(['php']);
    expect(result.signals.filter((s) => s.source === 'composer.json')).toHaveLength(1);
    expect(result.limitations.some((l) => l.toLowerCase().includes('symbolic link'))).toBe(true);
    expect(result.limitations.some((l) => l.toLowerCase().includes('malformed'))).toBe(true);
  });

  it('caps confidence at medium and preserves diagnostics when discovery is incomplete', () => {
    const result = fingerprintRepository(
      makeDiscovery(['package.json'], {
        complete: false,
        truncatedReasons: ['max_files'],
        diagnostics: [
          { code: 'MAX_FILES_REACHED', message: 'Limit hit', path: 'src/a.ts' },
          { code: 'UNREADABLE_DIRECTORY', message: 'Denied', path: 'private' },
        ],
      }),
    );

    expect(result.discoveryIncomplete).toBe(true);
    expect(result.truncatedReasons).toEqual(['max_files']);
    expect(result.discoveryDiagnostics).toHaveLength(2);
    expect(result.ecosystems.find((e) => e.ecosystem === 'node')?.confidence).toBe('medium');
    expect(result.signals.every((s) => s.confidence !== 'high')).toBe(true);
    expect(result.limitations.some((l) => l.includes('max_files'))).toBe(true);
    expect(result.limitations.some((l) => l.toLowerCase().includes('unreadable'))).toBe(true);
  });

  it('matches Windows filename casing insensitively while preserving original POSIX path casing', () => {
    const result = fingerprintRepository(makeDiscovery(['PACKAGE.JSON', 'Src/App.TS']));
    expect(result.detectedEcosystems).toEqual(['node']);
    expect(result.signals.some((s) => s.source === 'PACKAGE.JSON')).toBe(true);
  });

  it('does not double-count framework config files as source_file evidence', () => {
    const viteOnly = fingerprintRepository(makeDiscovery(['vite.config.ts']));
    expect(viteOnly.signals.filter((s) => s.kind === 'source_file')).toEqual([]);
    expect(viteOnly.ecosystems.find((e) => e.ecosystem === 'node')).toMatchObject({
      moderateSignalCount: 1,
      weakSignalCount: 0,
    });

    const wpOnly = fingerprintRepository(makeDiscovery(['wp-config-sample.php']));
    expect(wpOnly.signals.filter((s) => s.kind === 'source_file')).toEqual([]);
    expect(wpOnly.ecosystems.find((e) => e.ecosystem === 'php')).toMatchObject({
      moderateSignalCount: 1,
      weakSignalCount: 0,
    });
  });

  it('requires path-segment boundaries for Java wrapper properties and classifies Docker files accurately', () => {
    const fakeWrappers = fingerprintRepository(
      makeDiscovery([
        'old.mvn/wrapper/maven-wrapper.properties',
        'my-gradle/wrapper/gradle-wrapper.properties',
      ]),
    );
    expect(fakeWrappers.signals.filter((s) => s.kind === 'wrapper')).toEqual([]);

    const dockerEdge = fingerprintRepository(
      makeDiscovery([
        'Dockerfile.compose',
        'compose.dockerfile',
        'Dockerfile.txt',
        'Dockerfile.md',
        'Dockerfile.bak',
        'docker-compose.prod.yml',
      ]),
    );
    expect(dockerEdge.signals.map((s) => ({ source: s.source, value: s.value }))).toEqual([
      { source: 'docker-compose.prod.yml', value: 'compose-file' },
      { source: 'Dockerfile.compose', value: 'dockerfile' },
      { source: 'compose.dockerfile', value: 'dockerfile' },
    ]);
  });

  it('notes suppressed discovery diagnostics in limitations', () => {
    const base = makeDiscovery(['package.json']);
    const result = fingerprintRepository({
      ...base,
      stats: { ...base.stats, diagnosticsSuppressed: 3 },
    });
    expect(result.limitations.some((l) => l.includes('suppressed 3'))).toBe(true);
  });

  it('produces identical results regardless of inventory input order', () => {
    const forward = ['README.md', 'apps/web/package.json', 'services/api/composer.json', 'pom.xml'];
    const reversed = [...forward].reverse();

    const r1 = fingerprintRepository(makeDiscovery(forward));
    const r2 = fingerprintRepository(makeDiscovery(reversed));
    expect(r2).toEqual(r1);

    const t1 = fingerprintRepository(
      makeDiscovery(['package.json'], {
        complete: false,
        truncatedReasons: ['max_files', 'max_depth'],
      }),
    );
    const t2 = fingerprintRepository(
      makeDiscovery(['package.json'], {
        complete: false,
        truncatedReasons: ['max_depth', 'max_files'],
      }),
    );
    expect(t2.limitations).toEqual(t1.limitations);
    expect(t2.truncatedReasons).toEqual(t1.truncatedReasons);
  });
});
