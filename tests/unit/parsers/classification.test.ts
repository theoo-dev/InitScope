import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_DISCOVERY_LIMITS,
  type DiscoveryResult,
} from '../../../src/core/discovery/index.js';
import { fingerprintRepository } from '../../../src/core/fingerprint/index.js';
import { refineProjectClassification } from '../../../src/parsers/classification.js';
import { parseGradleBuild } from '../../../src/parsers/java-gradle.js';
import { parseMavenPom } from '../../../src/parsers/java-maven.js';
import { parsePackageJson } from '../../../src/parsers/node.js';
import { parseComposerJson } from '../../../src/parsers/php.js';

function fp(paths: readonly string[]) {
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
  };
  return fingerprintRepository(discovery);
}

describe('refineProjectClassification', () => {
  it('refines Node.js projects conservatively using exports/types/main, bin, and private', () => {
    const libPkg = parsePackageJson(
      JSON.stringify({
        name: 'pkg',
        exports: { '.': './dist/index.js' },
        types: './dist/index.d.ts',
      }),
      'package.json',
    ).metadata;
    expect(
      refineProjectClassification(fp(['package.json', 'src/index.ts']), {
        nodeProjects: [libPkg],
        phpProjects: [],
        mavenProjects: [],
        gradleProjects: [],
      }).classification,
    ).toMatchObject({ projectType: 'library', confidence: 'medium', ambiguous: false });

    const cliPkg = parsePackageJson(
      JSON.stringify({ name: 'cli', bin: { mycli: './dist/bin.js' } }),
      'package.json',
    ).metadata;
    expect(
      refineProjectClassification(fp(['package.json', 'src/bin.ts']), {
        nodeProjects: [cliPkg],
        phpProjects: [],
        mavenProjects: [],
        gradleProjects: [],
      }).classification,
    ).toMatchObject({ projectType: 'application', confidence: 'medium', ambiguous: false });

    const privateOnly = parsePackageJson(
      JSON.stringify({ name: 'x', private: true }),
      'package.json',
    ).metadata;
    expect(
      refineProjectClassification(fp(['package.json']), {
        nodeProjects: [privateOnly],
        phpProjects: [],
        mavenProjects: [],
        gradleProjects: [],
      }).classification,
    ).toMatchObject({ projectType: 'unknown', confidence: 'low', ambiguous: false });

    const binAndExports = parsePackageJson(
      JSON.stringify({ name: 'both', bin: { tool: './bin.js' }, exports: { '.': './index.js' } }),
      'package.json',
    ).metadata;
    const bothRes = refineProjectClassification(fp(['package.json']), {
      nodeProjects: [binAndExports],
      phpProjects: [],
      mavenProjects: [],
      gradleProjects: [],
    });
    expect(bothRes.classification).toMatchObject({
      projectType: 'unknown',
      confidence: 'low',
      ambiguous: true,
    });
    expect(bothRes.ambiguities.length).toBeGreaterThan(0);
  });

  it('refines PHP projects from explicit Composer type without guessing missing types', () => {
    const lib = parseComposerJson(JSON.stringify({ type: 'library' }), 'composer.json').metadata;
    expect(
      refineProjectClassification(fp(['composer.json']), {
        nodeProjects: [],
        phpProjects: [lib],
        mavenProjects: [],
        gradleProjects: [],
      }).classification,
    ).toMatchObject({ projectType: 'library', confidence: 'medium', ambiguous: false });

    const project = parseComposerJson(
      JSON.stringify({ type: 'project' }),
      'composer.json',
    ).metadata;
    expect(
      refineProjectClassification(fp(['composer.json']), {
        nodeProjects: [],
        phpProjects: [project],
        mavenProjects: [],
        gradleProjects: [],
      }).classification,
    ).toMatchObject({ projectType: 'application', confidence: 'medium', ambiguous: false });

    const untyped = parseComposerJson(JSON.stringify({ name: 'acme/x' }), 'composer.json').metadata;
    expect(
      refineProjectClassification(fp(['composer.json']), {
        nodeProjects: [],
        phpProjects: [untyped],
        mavenProjects: [],
        gradleProjects: [],
      }).classification,
    ).toMatchObject({ projectType: 'unknown', confidence: 'low', ambiguous: false });
  });

  it('refines Java projects conservatively (Gradle java-library vs application, Maven war/ear vs jar)', () => {
    const gradleLib = parseGradleBuild(
      "plugins { id 'java-library' }",
      'build.gradle',
      'groovy',
    ).metadata;
    expect(
      refineProjectClassification(fp(['build.gradle']), {
        nodeProjects: [],
        phpProjects: [],
        mavenProjects: [],
        gradleProjects: [gradleLib],
      }).classification,
    ).toMatchObject({ projectType: 'library', confidence: 'medium', ambiguous: false });

    const gradleApp = parseGradleBuild(
      "plugins { id 'org.springframework.boot' }",
      'build.gradle',
      'groovy',
    ).metadata;
    expect(
      refineProjectClassification(fp(['build.gradle']), {
        nodeProjects: [],
        phpProjects: [],
        mavenProjects: [],
        gradleProjects: [gradleApp],
      }).classification,
    ).toMatchObject({ projectType: 'application', confidence: 'medium', ambiguous: false });

    const mavenWar = parseMavenPom(
      '<project><packaging>war</packaging></project>',
      'pom.xml',
    ).metadata;
    expect(
      refineProjectClassification(fp(['pom.xml']), {
        nodeProjects: [],
        phpProjects: [],
        mavenProjects: [mavenWar],
        gradleProjects: [],
      }).classification,
    ).toMatchObject({ projectType: 'application', confidence: 'medium', ambiguous: false });

    const mavenJar = parseMavenPom(
      '<project><packaging>jar</packaging></project>',
      'pom.xml',
    ).metadata;
    expect(
      refineProjectClassification(fp(['pom.xml']), {
        nodeProjects: [],
        phpProjects: [],
        mavenProjects: [mavenJar],
        gradleProjects: [],
      }).classification,
    ).toMatchObject({ projectType: 'unknown', confidence: 'low', ambiguous: false });
  });

  it('reports ambiguity when Phase 4 inventory conflicts with Phase 5 manifest metadata and preserves full-stack', () => {
    const nodeFp = fp(['package.json', '.npmignore']);
    const cliPkg = parsePackageJson(
      JSON.stringify({ name: 'cli', bin: { app: './bin.js' } }),
      'package.json',
    ).metadata;
    const conflict = refineProjectClassification(nodeFp, {
      nodeProjects: [cliPkg],
      phpProjects: [],
      mavenProjects: [],
      gradleProjects: [],
    });
    expect(conflict.classification).toMatchObject({
      projectType: 'unknown',
      confidence: 'low',
      ambiguous: true,
    });
    expect(conflict.ambiguities.length).toBeGreaterThan(0);
    // Original fingerprint is never mutated
    expect(nodeFp.projectClassification.projectType).toBe('library');

    const mixedFp = fp(['package.json', 'composer.json']);
    const mixed = refineProjectClassification(mixedFp, {
      nodeProjects: [cliPkg],
      phpProjects: [],
      mavenProjects: [],
      gradleProjects: [],
    });
    expect(mixed.classification.projectType).toBe('full-stack');
  });
});
