import { describe, expect, it } from 'vitest';

import { parseGradleBuild } from '../../../src/parsers/java-gradle.js';

describe('parseGradleBuild', () => {
  it('extracts plugins and literal Java declarations from Groovy build.gradle while ignoring comments', () => {
    const groovy = [
      '// sourceCompatibility = JavaVersion.VERSION_11',
      'plugins {',
      "  id 'java-library'",
      "  id 'org.springframework.boot' version '3.4.0'",
      '}',
      '/* targetCompatibility = JavaVersion.VERSION_1_8 */',
      'java {',
      '  sourceCompatibility = JavaVersion.VERSION_17',
      '  targetCompatibility = "1.8"',
      '  toolchain {',
      '    languageVersion = JavaLanguageVersion.of(21)',
      '  }',
      '}',
      'tasks.withType(JavaCompile).configureEach {',
      '  options.release = 21',
      '}',
    ].join('\n');

    const result = parseGradleBuild(groovy, 'app/build.gradle', 'groovy');
    expect(result.metadata.valid).toBe(true);
    expect(result.metadata.dsl).toBe('groovy');
    expect(result.metadata.plugins).toEqual(['java-library', 'org.springframework.boot']);
    expect(result.metadata.javaDeclarations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'gradle_source_compatibility',
          normalizedVersion: '17',
          resolved: true,
        }),
        expect.objectContaining({
          kind: 'gradle_target_compatibility',
          normalizedVersion: '8',
          resolved: true,
        }),
        expect.objectContaining({
          kind: 'gradle_toolchain_language_version',
          normalizedVersion: '21',
          resolved: true,
        }),
        expect.objectContaining({
          kind: 'gradle_compiler_release',
          normalizedVersion: '21',
          resolved: true,
        }),
      ]),
    );
    expect(result.metadata.javaDeclarations.some((d) => d.normalizedVersion === '11')).toBe(false);
  });

  it('extracts Kotlin DSL declarations and marks dynamic expressions unresolved without guessing', () => {
    const kts = [
      'plugins {',
      '  java',
      '  id("application")',
      '}',
      'java {',
      '  sourceCompatibility = JavaVersion.VERSION_21',
      '  targetCompatibility = javaVer',
      '  toolchain {',
      '    languageVersion.set(JavaLanguageVersion.of(findProperty("jdk") as String))',
      '  }',
      '}',
      'tasks.withType<JavaCompile>().configureEach {',
      '  options.release.set(17)',
      '}',
    ].join('\n');

    const result = parseGradleBuild(kts, 'build.gradle.kts', 'kotlin');
    expect(result.metadata.plugins).toEqual(['application', 'java']);
    expect(
      result.metadata.javaDeclarations.some(
        (d) => d.kind === 'gradle_source_compatibility' && d.normalizedVersion === '21',
      ),
    ).toBe(true);
    expect(
      result.metadata.javaDeclarations.some(
        (d) => d.kind === 'gradle_target_compatibility' && !d.resolved,
      ),
    ).toBe(true);
    expect(
      result.metadata.javaDeclarations.some(
        (d) => d.kind === 'gradle_toolchain_language_version' && !d.resolved,
      ),
    ).toBe(true);
    expect(
      result.metadata.javaDeclarations.some(
        (d) => d.kind === 'gradle_compiler_release' && d.normalizedVersion === '17',
      ),
    ).toBe(true);
    expect(result.diagnostics.some((d) => d.code === 'DYNAMIC_DECLARATION')).toBe(true);
  });

  it('handles nested Kotlin block comments, single-line blocks, backticked plugins, apply(plugin=...), 1.8.0, and declaration caps', () => {
    const kts = [
      '/* outer /* inner */ sourceCompatibility = JavaVersion.VERSION_11 */',
      'plugins {',
      '  `java-library`',
      '}',
      'apply(plugin = "application")',
      'java { sourceCompatibility = JavaVersion.VERSION_17 }',
      'java { targetCompatibility = "1.8.0" }',
      'val raw = """/* not a comment */ sourceCompatibility = JavaVersion.VERSION_11"""',
      'val doc = "sourceCompatibility = JavaVersion.VERSION_11"',
    ].join('\n');

    const res = parseGradleBuild(kts, 'build.gradle.kts', 'kotlin');
    expect(res.metadata.plugins).toEqual(['application', 'java-library']);
    expect(res.metadata.javaDeclarations).toEqual([
      {
        kind: 'gradle_source_compatibility',
        raw: 'JavaVersion.VERSION_17',
        normalizedVersion: '17',
        resolved: true,
      },
      {
        kind: 'gradle_target_compatibility',
        raw: '"1.8.0"',
        normalizedVersion: '8',
        resolved: true,
      },
    ]);
    expect(res.diagnostics).toEqual([]);
    // Verify nested block comment did NOT leak outer VERSION_11
    const nestedOnly = [
      '/* outer /* inner */ sourceCompatibility = JavaVersion.VERSION_11 */',
      'java { sourceCompatibility = JavaVersion.VERSION_21 }',
    ].join('\n');
    const nestedRes = parseGradleBuild(nestedOnly, 'nested/build.gradle.kts', 'kotlin');
    expect(nestedRes.metadata.javaDeclarations).toHaveLength(1);
    expect(nestedRes.metadata.javaDeclarations[0]?.normalizedVersion).toBe('21');

    const capped = parseGradleBuild(
      [
        'java { sourceCompatibility = JavaVersion.VERSION_17 }',
        'java { targetCompatibility = JavaVersion.VERSION_17 }',
        'tasks.withType<JavaCompile>().configureEach { options.release.set(21) }',
      ].join('\n'),
      'cap/build.gradle.kts',
      'kotlin',
      { maxEntriesPerDocument: 1 },
    );
    expect(capped.truncated).toBe(true);
    expect(capped.metadata.javaDeclarations).toHaveLength(1);
    expect(capped.diagnostics.some((d) => d.code === 'LIMIT_REACHED')).toBe(true);
  });
});
