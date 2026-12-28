import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  DEFAULT_CONFIGURATION_LIMITS,
  createScanReport,
  defaultDiscoveryFs,
  discoverRepository,
  evaluateConfigurationCrossValidation,
  evaluateDocumentationConsistency,
  evaluateEnvironmentConsistency,
  parseRepositoryMetadata,
  validateConfigurationLimits,
  validateScanReport,
  type DiscoveryFsAdapter,
  type DiscoveryResult,
} from '../../../src/index.js';

const tempDirs: string[] = [];

async function makeTempRepo(files: Readonly<Record<string, string>>): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'initscope-cfg-'));
  tempDirs.push(root);
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = path.join(root, ...relPath.split('/'));
    await mkdir(path.dirname(absPath), { recursive: true });
    await writeFile(absPath, content, 'utf8');
  }
  return root;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe('evaluateConfigurationCrossValidation', () => {
  describe('Runtime version consistency (RNT001–RNT003)', () => {
    it('passes compatible Node.js ranges/exact versions and consolidates conflicting declarations into one RNT001', async () => {
      const validRoot = await makeTempRepo({
        'package.json': JSON.stringify({
          name: 'ok-node',
          engines: { node: '^24.0.0 || ^26.0.0' },
          packageManager: 'npm@11.0.0',
          scripts: { build: 'tsc' },
        }),
        'package-lock.json': '{}',
        '.nvmrc': '26.15.1\n',
        '.node-version': '26\n',
        'README.md': 'Requires Node.js 24.x or 26.x.\n```bash\nnpm install\nnpm run build\n```\n',
      });

      const validDisc = await discoverRepository(validRoot);
      const validMeta = await parseRepositoryMetadata(validDisc);
      const validRes = await evaluateConfigurationCrossValidation(validDisc, validMeta);
      expect(validRes.findings.filter((f) => f.severity === 'warning')).toEqual([]);

      const conflictRoot = await makeTempRepo({
        'package.json': JSON.stringify({
          name: 'bad-node',
          engines: { node: '>=22.0.0' },
        }),
        '.nvmrc': '18.20.0\n',
        '.node-version': '20.11.0\n',
        'README.md': 'Requires Node.js 16.x.\n',
      });

      const conflictDisc = await discoverRepository(conflictRoot);
      const conflictMeta = await parseRepositoryMetadata(conflictDisc);
      const conflictRes = await evaluateConfigurationCrossValidation(conflictDisc, conflictMeta);
      const rnt001Warnings = conflictRes.findings.filter(
        (f) => f.ruleId === 'RNT001' && f.status === 'warning',
      );
      expect(rnt001Warnings).toHaveLength(1);
      expect(rnt001Warnings[0]?.evidence).toContain('package.json');
      expect(rnt001Warnings[0]?.evidence).toContain('.nvmrc');
      expect(rnt001Warnings[0]?.evidence).toContain('.node-version');
      expect(rnt001Warnings[0]?.evidence).toContain('README.md');
    });

    it('reports unresolved Node.js aliases and invalid runtime files as not_checked (not warnings)', async () => {
      const root = await makeTempRepo({
        'package.json': JSON.stringify({ name: 'alias-node', engines: { node: '>=20' } }),
        '.nvmrc': 'lts/*\n',
        '.node-version': 'totally-invalid\n',
      });

      const disc = await discoverRepository(root);
      const meta = await parseRepositoryMetadata(disc);
      const res = await evaluateConfigurationCrossValidation(disc, meta);

      expect(res.findings.filter((f) => f.ruleId === 'RNT001' && f.status === 'warning')).toEqual(
        [],
      );
      expect(res.findings.some((f) => f.ruleId === 'RNT001' && f.status === 'not_checked')).toBe(
        true,
      );
    });

    it('distinguishes PHP require.php conflicts from simulated config.platform.php differences', async () => {
      const simDiffRoot = await makeTempRepo({
        'composer.json': JSON.stringify({
          name: 'acme/sim',
          require: { php: '^8.1' },
          config: { platform: { php: '8.1.10' } },
        }),
        '.php-version': '8.3.2\n',
        'README.md': 'Requires PHP 8.2+.\n',
      });

      const simDisc = await discoverRepository(simDiffRoot);
      const simRes = await evaluateConfigurationCrossValidation(
        simDisc,
        await parseRepositoryMetadata(simDisc),
      );
      // platform.php (8.1.10) satisfies require.php (^8.1), so NO warning — only informational not_checked.
      expect(
        simRes.findings.filter((f) => f.ruleId === 'RNT002' && f.status === 'warning'),
      ).toEqual([]);
      expect(
        simRes.findings.some(
          (f) =>
            f.ruleId === 'RNT002' && f.status === 'not_checked' && f.message.includes('simulates'),
        ),
      ).toBe(true);

      const conflictRoot = await makeTempRepo({
        'composer.json': JSON.stringify({
          name: 'acme/bad-php',
          require: { php: '>=8.2' },
          config: { platform: { php: '7.4.33' } },
        }),
        '.php-version': '8.1.0\n',
        'README.md': 'Requires PHP 8.0.\n',
      });

      const badDisc = await discoverRepository(conflictRoot);
      const badRes = await evaluateConfigurationCrossValidation(
        badDisc,
        await parseRepositoryMetadata(badDisc),
      );
      const warnings = badRes.findings.filter(
        (f) => f.ruleId === 'RNT002' && f.status === 'warning',
      );
      expect(warnings).toHaveLength(1);
      expect(warnings[0]?.message).toContain('simulated Composer platform version');
    });

    it('respects Java semantic roles (newer toolchain building older target is valid; older toolchain or source>target warns)', async () => {
      const validGradleRoot = await makeTempRepo({
        'build.gradle.kts': [
          'plugins { java }',
          'java {',
          '  toolchain { languageVersion = JavaLanguageVersion.of(21) }',
          '  sourceCompatibility = JavaVersion.VERSION_17',
          '  targetCompatibility = JavaVersion.VERSION_17',
          '}',
        ].join('\n'),
        'README.md': 'Build with Java 21.\n',
      });

      const validDisc = await discoverRepository(validGradleRoot);
      const validRes = await evaluateConfigurationCrossValidation(
        validDisc,
        await parseRepositoryMetadata(validDisc),
      );
      expect(
        validRes.findings.filter((f) => f.ruleId === 'RNT003' && f.status === 'warning'),
      ).toEqual([]);

      const badMavenRoot = await makeTempRepo({
        'pom.xml': [
          '<project>',
          '  <properties>',
          '    <maven.compiler.source>21</maven.compiler.source>',
          '    <maven.compiler.target>17</maven.compiler.target>',
          '  </properties>',
          '  <build>',
          '    <plugins>',
          '      <plugin>',
          '        <artifactId>maven-toolchains-plugin</artifactId>',
          '        <configuration><toolchains><jdk><version>11</version></jdk></toolchains></configuration>',
          '      </plugin>',
          '    </plugins>',
          '    <pluginManagement>',
          '      <plugins>',
          '        <plugin>',
          '          <artifactId>maven-compiler-plugin</artifactId>',
          '          <configuration><release>${unresolved.java}</release></configuration>',
          '        </plugin>',
          '      </plugins>',
          '    </pluginManagement>',
          '  </build>',
          '</project>',
        ].join('\n'),
        'README.md': 'Requires Java 8.\n',
      });

      const badDisc = await discoverRepository(badMavenRoot);
      const badRes = await evaluateConfigurationCrossValidation(
        badDisc,
        await parseRepositoryMetadata(badDisc),
      );
      const warnings = badRes.findings.filter(
        (f) => f.ruleId === 'RNT003' && f.status === 'warning',
      );
      expect(warnings).toHaveLength(1);
      expect(warnings[0]?.message).toContain('source (21) is newer than target (17)');
      expect(warnings[0]?.message).toContain('JDK toolchain (11)');
      expect(badRes.findings.some((f) => f.ruleId === 'RNT003' && f.status === 'not_checked')).toBe(
        true,
      );
    });
  });

  describe('Package manager consistency (CFG001, CFG002) and workspaces', () => {
    it('detects conflicting packageManager/lockfiles and documented install commands', async () => {
      const root = await makeTempRepo({
        'package.json': JSON.stringify({
          name: 'pm-conflict',
          packageManager: 'pnpm@9.0.0',
        }),
        'package-lock.json': '{}',
        'yarn.lock': '# yarn\n',
        'README.md': '```bash\nyarn install\nbun install\n```\n',
      });

      const disc = await discoverRepository(root);
      const res = await evaluateConfigurationCrossValidation(
        disc,
        await parseRepositoryMetadata(disc),
      );

      expect(
        res.findings.filter((f) => f.ruleId === 'CFG001' && f.status === 'warning'),
      ).toHaveLength(1);
      expect(
        res.findings.filter((f) => f.ruleId === 'CFG002' && f.status === 'warning'),
      ).toHaveLength(1);
      expect(
        res.findings.some(
          (f) => f.ruleId === 'CFG002' && f.status === 'not_checked' && f.evidence.includes('bun'),
        ),
      ).toBe(true);
    });

    it('supports root-workspace layouts without falsely warning nested packages and marks Bun/missing evidence as not_checked', async () => {
      const wsRoot = await makeTempRepo({
        'package.json': JSON.stringify({
          name: 'mono-root',
          packageManager: 'pnpm@9.0.0',
        }),
        'pnpm-lock.yaml': 'lockfileVersion: "9.0"\n',
        'apps/web/package.json': JSON.stringify({ name: 'web' }),
        'apps/web/README.md': '```bash\npnpm install\n```\n',
        'apps/alt/package.json': JSON.stringify({ name: 'alt', packageManager: 'bun@1.1.0' }),
        'apps/empty/package.json': JSON.stringify({ name: 'empty', packageManager: 'yarn@4.0.0' }),
      });

      const disc = await discoverRepository(wsRoot);
      const res = await evaluateConfigurationCrossValidation(
        disc,
        await parseRepositoryMetadata(disc),
      );

      // Zero CFG warnings for workspace child packages under root pnpm lockfile
      expect(
        res.findings.filter((f) => f.category === 'configuration' && f.status === 'warning'),
      ).toEqual([]);
      // Bun manager and conflicting nested packageManager emit not_checked
      expect(
        res.findings.filter((f) => f.ruleId === 'CFG001' && f.status === 'not_checked').length,
      ).toBe(2);
    });

    it('does not warn on absent packageManager/lockfile evidence and isolates sibling projects', async () => {
      const root = await makeTempRepo({
        'apps/a/package.json': JSON.stringify({ name: 'a', engines: { node: '20' } }),
        'apps/a/README.md': '```bash\nnpm install\n```\n',
        'apps/b/package.json': JSON.stringify({ name: 'b', engines: { node: '22' } }),
        'apps/b/yarn.lock': '# yarn\n',
        'apps/b/README.md': '```bash\nyarn install\n```\n',
      });

      const disc = await discoverRepository(root);
      const res = await evaluateConfigurationCrossValidation(
        disc,
        await parseRepositoryMetadata(disc),
      );

      expect(res.findings.filter((f) => f.status === 'warning')).toEqual([]);
      expect(res.findings.some((f) => f.ruleId === 'CFG002' && f.status === 'not_checked')).toBe(
        true,
      );
    });
  });

  describe('Build configuration (CFG003), Phase 6/7 reuse, safety, and report schema', () => {
    it('detects dual Maven+Gradle and incomplete wrapper configs without duplicating DOC001–DOC003', async () => {
      const root = await makeTempRepo({
        'services/dual/pom.xml': '<project></project>',
        'services/dual/build.gradle': 'plugins { id "java" }\n',
        'services/dual/mvnw': '#!/bin/sh\n',
        'services/api/package.json': JSON.stringify({ name: 'api', scripts: {} }),
        'services/api/package-lock.json': '{}',
        'services/api/README.md': '```bash\nnpm run missing-script\n```\n',
        'services/php/composer.json': JSON.stringify({ name: 'acme/php', scripts: {} }),
        'services/php/README.md': '```bash\ncomposer missing-cmd\n```\n',
      });

      const disc = await discoverRepository(root);
      const res = await evaluateConfigurationCrossValidation(
        disc,
        await parseRepositoryMetadata(disc),
      );

      // Dual Maven+Gradle and missing maven-wrapper.properties emit CFG003
      expect(
        res.findings.filter((f) => f.ruleId === 'CFG003' && f.status === 'warning'),
      ).toHaveLength(2);
      // DOC001 and DOC002 are reused once each, never duplicated as CFG findings
      expect(res.findings.filter((f) => f.ruleId === 'DOC001')).toHaveLength(1);
      expect(res.findings.filter((f) => f.ruleId === 'DOC002')).toHaveLength(1);
      expect(res.stats.documentationFindingsReused).toBeGreaterThanOrEqual(2);
    });

    it('reuses precomputed Phase 6 and Phase 7 results without re-reading files, keeps .env secret-safe, and emits no DKR rules', async () => {
      const root = await makeTempRepo({
        'package.json': JSON.stringify({ name: 'full', engines: { node: '26' }, scripts: {} }),
        'package-lock.json': '{}',
        '.env': 'API_SECRET=ULTRA_SECRET_DO_NOT_READ\n',
        '.env.example': 'API_SECRET=\n',
        'src/index.js': 'export const k = process.env.MISSING_KEY;\n',
        'README.md': 'Requires Node.js 26.\n',
        Dockerfile: 'FROM node:18\n',
        'docker-compose.yml': 'services:\n  web:\n    build: .\n',
      });

      const disc = await discoverRepository(root);
      const meta = await parseRepositoryMetadata(disc);
      const docResult = await evaluateDocumentationConsistency(disc, meta);
      const envResult = await evaluateEnvironmentConsistency(disc, {
        metadata: meta,
        requiredVariables: ['EXPLICIT_REQ'],
      });

      let openCount = 0;
      const countingFs: DiscoveryFsAdapter = {
        ...defaultDiscoveryFs,
        open: async (filePath, flags) => {
          openCount += 1;
          return defaultDiscoveryFs.open(filePath, flags);
        },
      };

      const res = await evaluateConfigurationCrossValidation(disc, meta, {
        documentationResult: docResult,
        environmentResult: envResult,
        fs: countingFs,
      });

      expect(openCount).toBe(0);
      expect(res.findings.some((f) => f.ruleId.startsWith('DKR'))).toBe(false);
      expect(res.findings.filter((f) => f.ruleId === 'ENV001')).toHaveLength(2);
      expect(JSON.stringify(res)).not.toContain('ULTRA_SECRET_DO_NOT_READ');

      const report = createScanReport({
        tool: { name: 'InitScope', version: '0.0.0' },
        ruleSetVersion: '1.0.0',
        project: { name: 'full' },
        profiles: ['node'],
        timestamp: '2026-12-28T06:00:00.000Z',
        findings: res.findings,
      });
      const validation = validateScanReport(report);
      expect(validation.valid, JSON.stringify(validation.issues)).toBe(true);
    });

    it('never imports node:fs or node:child_process in src/core/configuration/', async () => {
      const cfgDir = path.resolve('src/core/configuration');
      const entries = await readdir(cfgDir);
      for (const entry of entries) {
        if (!entry.endsWith('.ts')) {
          continue;
        }
        const source = await readFile(path.join(cfgDir, entry), 'utf8');
        expect(source).not.toMatch(/from\s+['"](?:node:)?fs(?:\/promises)?['"]/);
        expect(source).not.toMatch(/from\s+['"](?:node:)?child_process['"]/);
      }
    });

    it('handles incomplete discovery, truncation, limits, and produces deterministic output', async () => {
      expect(() => validateConfigurationLimits({ maxFindings: 0 })).toThrow(RangeError);
      expect(() => validateConfigurationLimits({ maxDiagnostics: -1 })).toThrow(RangeError);
      expect(validateConfigurationLimits()).toEqual(DEFAULT_CONFIGURATION_LIMITS);

      const root = await makeTempRepo({
        'package.json': JSON.stringify({
          name: 'det',
          engines: { node: '20' },
          packageManager: 'pnpm@9.0.0',
        }),
        'package-lock.json': '{}',
        '.nvmrc': '22\n',
        'README.md': 'Requires Node.js 18.\n```bash\nyarn install\n```\n',
      });

      const disc = await discoverRepository(root);
      const reversed: DiscoveryResult = { ...disc, files: [...disc.files].reverse() };
      const meta = await parseRepositoryMetadata(disc);

      const first = await evaluateConfigurationCrossValidation(disc, meta);
      const second = await evaluateConfigurationCrossValidation(reversed, meta);
      expect(JSON.stringify(first)).toBe(JSON.stringify(second));

      const limited = await evaluateConfigurationCrossValidation(
        { ...disc, complete: false },
        { ...meta, truncated: true, truncatedReasons: ['max_metadata_files'] },
        { limits: { maxFindings: 1, maxDeclarationsPerProject: 1 } },
      );
      expect(limited.truncated).toBe(true);
      expect(limited.findings).toHaveLength(1);
      expect(limited.stats.findingsSuppressed).toBeGreaterThan(0);
      expect(limited.diagnostics.some((d) => d.code === 'DISCOVERY_INCOMPLETE')).toBe(true);
      expect(limited.diagnostics.some((d) => d.code === 'METADATA_INCOMPLETE')).toBe(true);
    });

    it('handles trailing qualifiers, ignores hyphen-suffixed tags, checks conflicting lockfiles even with Bun, and flags extractor truncation', async () => {
      const qualRoot = await makeTempRepo({
        'package.json': JSON.stringify({
          name: 'qual-node',
          engines: { node: '>=20' },
          packageManager: 'bun@1.1.0',
        }),
        'package-lock.json': '{}',
        'yarn.lock': '# yarn\n',
        '.nvmrc': '22.11.0\n',
        'composer.json': JSON.stringify({
          name: 'acme/qual-php',
          require: { php: '>=8.1' },
        }),
        '.php-version': '8.3.0\n',
        'pom.xml':
          '<project><properties><maven.compiler.release>21</maven.compiler.release></properties></project>',
        'README.md': [
          'Requires Node.js 20 or higher.',
          'Also tested on Node.js 20-alpine and Node.js 20.11.0-alpha.1.',
          'Requires PHP 8.1 or later (not PHP 8.4.0-rc1).',
          'Requires Java 17 or newer (not Java 17-jdk).',
          '```bash',
          'npm install -wweb',
          '```',
        ].join('\n'),
      });

      const disc = await discoverRepository(qualRoot);
      const meta = await parseRepositoryMetadata(disc);
      const docRes = await evaluateDocumentationConsistency(disc, meta);
      expect(docRes.extractedInstallCommands).toEqual([]);

      const res = await evaluateConfigurationCrossValidation(disc, meta, {
        documentationResult: docRes,
      });

      // No false RNT warnings from "or higher"/"or later"/"or newer" or hyphen-suffixed tags
      expect(
        res.findings.filter((f) => f.category === 'runtime' && f.status === 'warning'),
      ).toEqual([]);
      // Bun packageManager still allows conflicting supported lockfiles warning
      expect(res.findings.some((f) => f.ruleId === 'CFG001' && f.status === 'not_checked')).toBe(
        true,
      );
      expect(res.findings.some((f) => f.ruleId === 'CFG001' && f.status === 'warning')).toBe(true);

      // Reused stats count retained findings after maxFindings slicing
      const truncatedReuseRoot = await makeTempRepo({
        'package.json': JSON.stringify({
          name: 'trunc-reuse',
          engines: { node: '20' },
          scripts: {},
        }),
        'package-lock.json': '{}',
        '.nvmrc': '22\n',
        'README.md': '```bash\nnpm run missing-a\n```\nCopy `.env.example`.\n',
      });
      const truncDisc = await discoverRepository(truncatedReuseRoot);
      const truncMeta = await parseRepositoryMetadata(truncDisc);
      const truncRes = await evaluateConfigurationCrossValidation(truncDisc, truncMeta, {
        limits: { maxFindings: 1 },
      });
      expect(truncRes.findings).toHaveLength(1);
      expect(truncRes.stats.documentationFindingsReused).toBe(
        truncRes.findings.filter((f) => f.category === 'documentation').length,
      );
      expect(truncRes.stats.environmentFindingsReused).toBe(
        truncRes.findings.filter((f) => f.category === 'environment').length,
      );
      expect(truncRes.stats.runtimeFindingsCount).toBe(
        truncRes.findings.filter((f) => f.category === 'runtime').length,
      );

      // Extractor/evaluator surface truncation when installCommands or runtimeMentions hit limit
      const manyMentionsRoot = await makeTempRepo({
        'README.md': [
          'Requires Node.js 20.x.',
          'Requires Node.js 22.x.',
          'Requires Node.js 24.x.',
          '```bash',
          'npm install',
          'pnpm install',
          'yarn install',
          '```',
        ].join('\n'),
      });
      const manyDisc = await discoverRepository(manyMentionsRoot);
      const manyMeta = await parseRepositoryMetadata(manyDisc);
      const manyDoc = await evaluateDocumentationConsistency(manyDisc, manyMeta, {
        limits: { maxCommandsPerDocument: 1 },
      });
      expect(manyDoc.truncated).toBe(true);
      expect(manyDoc.truncatedReasons).toContain('max_commands_per_document');
      expect(manyDoc.diagnostics.some((d) => d.code === 'LIMIT_REACHED')).toBe(true);
    });

    it('distinguishes Java documented minimum runtime requirements from bytecode target/source/release vs toolchain', async () => {
      // Newer doc runtime vs older bytecode target/source (no toolchain) -> not_checked, NOT warning
      const gradleNoTcRoot = await makeTempRepo({
        'build.gradle.kts': [
          'plugins { java }',
          'java {',
          '  sourceCompatibility = JavaVersion.VERSION_17',
          '  targetCompatibility = JavaVersion.VERSION_17',
          '}',
        ].join('\n'),
        'README.md': 'Requires Java 21 or newer.\n',
      });
      const gradleDisc = await discoverRepository(gradleNoTcRoot);
      const gradleRes = await evaluateConfigurationCrossValidation(
        gradleDisc,
        await parseRepositoryMetadata(gradleDisc),
      );
      expect(
        gradleRes.findings.filter((f) => f.ruleId === 'RNT003' && f.status === 'warning'),
      ).toEqual([]);
      expect(
        gradleRes.findings.some((f) => f.ruleId === 'RNT003' && f.status === 'not_checked'),
      ).toBe(true);

      // Exact Java 21 doc vs Maven release 17 (no toolchain) -> not_checked, NOT warning
      const mavenNoTcRoot = await makeTempRepo({
        'pom.xml':
          '<project><properties><maven.compiler.release>17</maven.compiler.release></properties></project>',
        'README.md': 'Requires Java 21.\n',
      });
      const mavenDisc = await discoverRepository(mavenNoTcRoot);
      const mavenRes = await evaluateConfigurationCrossValidation(
        mavenDisc,
        await parseRepositoryMetadata(mavenDisc),
      );
      expect(
        mavenRes.findings.filter((f) => f.ruleId === 'RNT003' && f.status === 'warning'),
      ).toEqual([]);
      expect(
        mavenRes.findings.some((f) => f.ruleId === 'RNT003' && f.status === 'not_checked'),
      ).toBe(true);

      // Older doc Java 17 vs release 21 (with or without toolchain 21) -> definite warning
      const olderDocRoot = await makeTempRepo({
        'pom.xml':
          '<project><properties><maven.compiler.release>21</maven.compiler.release></properties></project>',
        'README.md': 'Requires Java 17.\n',
      });
      const olderDisc = await discoverRepository(olderDocRoot);
      const olderRes = await evaluateConfigurationCrossValidation(
        olderDisc,
        await parseRepositoryMetadata(olderDisc),
      );
      expect(
        olderRes.findings.filter((f) => f.ruleId === 'RNT003' && f.status === 'warning'),
      ).toHaveLength(1);

      const olderDocWithTcRoot = await makeTempRepo({
        'build.gradle.kts': [
          'plugins { java }',
          'java {',
          '  toolchain { languageVersion = JavaLanguageVersion.of(21) }',
          '  targetCompatibility = JavaVersion.VERSION_21',
          '}',
        ].join('\n'),
        'README.md': 'Requires Java 17.\n',
      });
      const olderDocWithTcDisc = await discoverRepository(olderDocWithTcRoot);
      const olderDocWithTcRes = await evaluateConfigurationCrossValidation(
        olderDocWithTcDisc,
        await parseRepositoryMetadata(olderDocWithTcDisc),
      );
      expect(
        olderDocWithTcRes.findings.filter((f) => f.ruleId === 'RNT003' && f.status === 'warning'),
      ).toHaveLength(1);
    });

    it('emits RNT003 not_checked when generic or runtime Java doc mentions differ from a JDK toolchain', async () => {
      // Toolchain 17 + target 17 + generic doc "Requires Java 21 or newer." -> not_checked (NOT warning)
      const olderTcRoot = await makeTempRepo({
        'build.gradle.kts': [
          'plugins { java }',
          'java {',
          '  toolchain { languageVersion = JavaLanguageVersion.of(17) }',
          '  targetCompatibility = JavaVersion.VERSION_17',
          '}',
        ].join('\n'),
        'README.md': 'Requires Java 21 or newer.\n',
      });
      const olderTcDisc = await discoverRepository(olderTcRoot);
      const olderTcRes = await evaluateConfigurationCrossValidation(
        olderTcDisc,
        await parseRepositoryMetadata(olderTcDisc),
      );
      expect(
        olderTcRes.findings.filter((f) => f.ruleId === 'RNT003' && f.status === 'warning'),
      ).toEqual([]);
      const olderTcNotChecked = olderTcRes.findings.filter(
        (f) => f.ruleId === 'RNT003' && f.status === 'not_checked',
      );
      expect(olderTcNotChecked).toHaveLength(1);
      expect(olderTcNotChecked[0]?.message).toContain(
        'without specifying whether the requirement applies to the compiler JDK or a runtime environment',
      );

      // Toolchain 17 + target 17 + explicit runtime mention -> not_checked with role=runtime evidence & wording
      const explicitRuntimeRoot = await makeTempRepo({
        'build.gradle.kts': [
          'plugins { java }',
          'java {',
          '  toolchain { languageVersion = JavaLanguageVersion.of(17) }',
          '  targetCompatibility = JavaVersion.VERSION_17',
          '}',
        ].join('\n'),
        'README.md': 'Runs on Java 21 or newer.\n',
      });
      const explicitRuntimeDisc = await discoverRepository(explicitRuntimeRoot);
      const explicitRuntimeRes = await evaluateConfigurationCrossValidation(
        explicitRuntimeDisc,
        await parseRepositoryMetadata(explicitRuntimeDisc),
      );
      expect(
        explicitRuntimeRes.findings.filter((f) => f.ruleId === 'RNT003' && f.status === 'warning'),
      ).toEqual([]);
      const explicitRuntimeNotChecked = explicitRuntimeRes.findings.filter(
        (f) => f.ruleId === 'RNT003' && f.status === 'not_checked',
      );
      expect(explicitRuntimeNotChecked).toHaveLength(1);
      expect(explicitRuntimeNotChecked[0]?.evidence).toContain('role=runtime');
      expect(explicitRuntimeNotChecked[0]?.message).toContain(
        'explicitly describe a runtime requirement that differs from the declared JDK toolchain (17)',
      );

      // Bytecode target / project phrasings must NOT be misclassified as build_jdk
      const targetPhraseRoot = await makeTempRepo({
        'build.gradle.kts': [
          'plugins { java }',
          'java {',
          '  toolchain { languageVersion = JavaLanguageVersion.of(21) }',
          '  targetCompatibility = JavaVersion.VERSION_17',
          '}',
        ].join('\n'),
        'README.md': 'Compile Java 17 bytecode with JDK 21.\nJava 17 compiler target.\n',
      });
      const targetPhraseDisc = await discoverRepository(targetPhraseRoot);
      const targetPhraseRes = await evaluateConfigurationCrossValidation(
        targetPhraseDisc,
        await parseRepositoryMetadata(targetPhraseDisc),
      );
      expect(
        targetPhraseRes.findings.filter((f) => f.ruleId === 'RNT003' && f.status === 'warning'),
      ).toEqual([]);

      // Doc Java 17 when JDK toolchain is 21 AND bytecode target is 17 -> ambiguous role -> not_checked (NOT warning)
      const splitRoleRoot = await makeTempRepo({
        'build.gradle.kts': [
          'plugins { java }',
          'java {',
          '  toolchain { languageVersion = JavaLanguageVersion.of(21) }',
          '  targetCompatibility = JavaVersion.VERSION_17',
          '}',
        ].join('\n'),
        'README.md': 'Requires Java 17.\n',
      });
      const splitRoleDisc = await discoverRepository(splitRoleRoot);
      const splitRoleRes = await evaluateConfigurationCrossValidation(
        splitRoleDisc,
        await parseRepositoryMetadata(splitRoleDisc),
      );
      expect(
        splitRoleRes.findings.filter((f) => f.ruleId === 'RNT003' && f.status === 'warning'),
      ).toEqual([]);
      const splitRoleNotChecked = splitRoleRes.findings.filter(
        (f) => f.ruleId === 'RNT003' && f.status === 'not_checked',
      );
      expect(splitRoleNotChecked).toHaveLength(1);
      expect(splitRoleNotChecked[0]?.message).toContain(
        'match declared bytecode level(s) (17) while the declared JDK toolchain is (21)',
      );

      // Mixed bytecode-matching + exceeding-toolchain mentions -> combined accurate message
      const mixedRoot = await makeTempRepo({
        'build.gradle.kts': [
          'plugins { java }',
          'java {',
          '  toolchain { languageVersion = JavaLanguageVersion.of(21) }',
          '  targetCompatibility = JavaVersion.VERSION_17',
          '}',
        ].join('\n'),
        'README.md': 'Requires Java 17.\nRequires Java 24 or newer.\n',
      });
      const mixedDisc = await discoverRepository(mixedRoot);
      const mixedRes = await evaluateConfigurationCrossValidation(
        mixedDisc,
        await parseRepositoryMetadata(mixedDisc),
      );
      expect(
        mixedRes.findings.filter((f) => f.ruleId === 'RNT003' && f.status === 'warning'),
      ).toEqual([]);
      const mixedNotChecked = mixedRes.findings.filter(
        (f) => f.ruleId === 'RNT003' && f.status === 'not_checked',
      );
      expect(mixedNotChecked).toHaveLength(1);
      expect(mixedNotChecked[0]?.message).toContain(
        'matching or exceeding declared bytecode level(s) (17)',
      );
    });

    it('warns on explicit build-JDK conflicts with toolchain and marks unsupported Java doc syntax not_checked', async () => {
      // Explicit build/compiler JDK doc conflicting with toolchain 17 -> definite warning
      const buildJdkConflictRoot = await makeTempRepo({
        'build.gradle.kts': [
          'plugins { java }',
          'java {',
          '  toolchain { languageVersion = JavaLanguageVersion.of(17) }',
          '  targetCompatibility = JavaVersion.VERSION_17',
          '}',
        ].join('\n'),
        'README.md': 'Build with JDK 21.\nRequires compiler JDK 21.\n',
      });
      const buildJdkConflictDisc = await discoverRepository(buildJdkConflictRoot);
      const buildJdkConflictRes = await evaluateConfigurationCrossValidation(
        buildJdkConflictDisc,
        await parseRepositoryMetadata(buildJdkConflictDisc),
      );
      const buildJdkWarnings = buildJdkConflictRes.findings.filter(
        (f) => f.ruleId === 'RNT003' && f.status === 'warning',
      );
      expect(buildJdkWarnings).toHaveLength(1);
      expect(buildJdkWarnings[0]?.evidence).toContain('role=build_jdk');

      // Explicit build/compiler JDK doc matching toolchain 21 -> zero RNT003 findings
      const buildJdkMatchRoot = await makeTempRepo({
        'build.gradle.kts': [
          'plugins { java }',
          'java {',
          '  toolchain { languageVersion = JavaLanguageVersion.of(21) }',
          '  targetCompatibility = JavaVersion.VERSION_17',
          '}',
        ].join('\n'),
        'README.md': 'Build with JDK 21.\n',
      });
      const buildJdkMatchDisc = await discoverRepository(buildJdkMatchRoot);
      const buildJdkMatchRes = await evaluateConfigurationCrossValidation(
        buildJdkMatchDisc,
        await parseRepositoryMetadata(buildJdkMatchDisc),
      );
      expect(buildJdkMatchRes.findings.filter((f) => f.ruleId === 'RNT003')).toEqual([]);

      // Unsupported Java documentation version syntax (injected directly since Markdown extractor normalizes major integers)
      const unsupportedDocRoot = await makeTempRepo({
        'build.gradle.kts': [
          'plugins { java }',
          'java { toolchain { languageVersion = JavaLanguageVersion.of(17) } }',
        ].join('\n'),
        'README.md': '# Java Project\n',
      });
      const unsupportedDocDisc = await discoverRepository(unsupportedDocRoot);
      const unsupportedDocMeta = await parseRepositoryMetadata(unsupportedDocDisc);
      const baseDocResult = await evaluateDocumentationConsistency(
        unsupportedDocDisc,
        unsupportedDocMeta,
      );
      const unsupportedDocRes = await evaluateConfigurationCrossValidation(
        unsupportedDocDisc,
        unsupportedDocMeta,
        {
          documentationResult: {
            ...baseDocResult,
            extractedRuntimeMentions: [
              {
                ecosystem: 'java',
                rawVersion: '17.0',
                role: 'unspecified',
                file: 'README.md',
                line: 1,
              },
            ],
          },
        },
      );
      expect(
        unsupportedDocRes.findings.filter((f) => f.ruleId === 'RNT003' && f.status === 'warning'),
      ).toEqual([]);
      const unsupportedNotChecked = unsupportedDocRes.findings.filter(
        (f) => f.ruleId === 'RNT003' && f.status === 'not_checked',
      );
      expect(unsupportedNotChecked).toHaveLength(1);
      expect(unsupportedNotChecked[0]?.title).toContain('syntax could not be normalized');
      expect(
        unsupportedDocRes.diagnostics.some((d) => d.code === 'UNSUPPORTED_VERSION_SYNTAX'),
      ).toBe(true);
    });

    it('propagates conflicting and unsupported root workspace evidence to nested CFG001/CFG002 checks', async () => {
      // Conflicting root lockfiles (package-lock.json + yarn.lock)
      const rootConflict = await makeTempRepo({
        'package.json': JSON.stringify({ name: 'root-ws', packageManager: 'pnpm@9.0.0' }),
        'package-lock.json': '{}',
        'yarn.lock': '# yarn\n',
        'apps/web/package.json': JSON.stringify({ name: 'web' }),
        'apps/web/README.md': '```bash\npnpm install\n```\n',
        'apps/api/package.json': JSON.stringify({ name: 'api', packageManager: 'npm@10.0.0' }),
      });
      const conflictDisc = await discoverRepository(rootConflict);
      const conflictRes = await evaluateConfigurationCrossValidation(
        conflictDisc,
        await parseRepositoryMetadata(conflictDisc),
      );
      // Root itself gets CFG001 warning
      expect(
        conflictRes.findings.filter(
          (f) => f.ruleId === 'CFG001' && f.status === 'warning' && f.file === 'package.json',
        ),
      ).toHaveLength(1);
      // Nested packages without local lockfiles must report root_workspace_conflict (not no_local_evidence)
      expect(
        conflictRes.findings.some(
          (f) =>
            f.ruleId === 'CFG002' &&
            f.status === 'not_checked' &&
            f.evidence.includes('root_workspace_conflicting'),
        ),
      ).toBe(true);
      expect(
        conflictRes.findings.some(
          (f) =>
            f.ruleId === 'CFG001' &&
            f.status === 'not_checked' &&
            f.file === 'apps/web/package.json' &&
            f.evidence.includes('rootState=conflicting'),
        ),
      ).toBe(true);
      expect(
        conflictRes.findings.some(
          (f) =>
            f.ruleId === 'CFG001' &&
            f.status === 'not_checked' &&
            f.file === 'apps/api/package.json' &&
            f.evidence.includes('rootState=conflicting'),
        ),
      ).toBe(true);
      expect(conflictRes.diagnostics.some((d) => d.code === 'AMBIGUOUS_PROJECT_SCOPE')).toBe(true);

      // Unsupported root packageManager (bun@1.1.0)
      const rootBun = await makeTempRepo({
        'package.json': JSON.stringify({ name: 'root-bun', packageManager: 'bun@1.1.0' }),
        'apps/web/package.json': JSON.stringify({ name: 'web' }),
        'apps/web/README.md': '```bash\nnpm install\n```\n',
      });
      const bunDisc = await discoverRepository(rootBun);
      const bunRes = await evaluateConfigurationCrossValidation(
        bunDisc,
        await parseRepositoryMetadata(bunDisc),
      );
      expect(
        bunRes.findings.some(
          (f) =>
            f.ruleId === 'CFG002' &&
            f.status === 'not_checked' &&
            f.evidence.includes('root_workspace_unsupported'),
        ),
      ).toBe(true);
    });

    it('reports unsupported version constraints through evaluator as not_checked (never false warnings)', async () => {
      const root = await makeTempRepo({
        'package.json': JSON.stringify({ name: 'unsup-node', engines: { node: '>=20 && <22' } }),
        '.nvmrc': '20.0.0-rc.1\n',
        'composer.json': JSON.stringify({
          name: 'acme/unsup-php',
          require: { php: '^8.2@dev' },
        }),
        '.php-version': '8.2.0\n',
      });
      const disc = await discoverRepository(root);
      const res = await evaluateConfigurationCrossValidation(
        disc,
        await parseRepositoryMetadata(disc),
      );
      expect(
        res.findings.filter((f) => f.category === 'runtime' && f.status === 'warning'),
      ).toEqual([]);
      expect(res.findings.some((f) => f.ruleId === 'RNT001' && f.status === 'not_checked')).toBe(
        true,
      );
      expect(res.findings.some((f) => f.ruleId === 'RNT002' && f.status === 'not_checked')).toBe(
        true,
      );
    });

    it('handles CFG003 wrapper discovery completeness, truncation, unreadable, malformed, missing properties, and missing scripts conservatively', async () => {
      const baseRoot = await makeTempRepo({
        'pom.xml': '<project></project>',
      });
      const baseDisc = await discoverRepository(baseRoot);
      const baseMeta = await parseRepositoryMetadata(baseDisc);

      const mkWrapperMeta = (
        status:
          | 'ok'
          | 'missing_properties'
          | 'malformed_properties'
          | 'unreadable_properties'
          | 'skipped_due_to_limit',
        scriptPaths: readonly string[],
        propertiesPath?: string,
      ) => ({
        ...baseMeta,
        javaWrappers: [
          {
            tool: 'maven' as const,
            directory: '',
            scriptPaths,
            ...(propertiesPath !== undefined ? { propertiesPath } : {}),
            status,
          },
        ],
      });

      // 1. Incomplete discovery with missing properties -> not_checked
      const incMissingProps = await evaluateConfigurationCrossValidation(
        { ...baseDisc, complete: false },
        mkWrapperMeta('missing_properties', ['mvnw']),
      );
      expect(incMissingProps.findings.find((f) => f.ruleId === 'CFG003')?.status).toBe(
        'not_checked',
      );

      // 2. UNREADABLE_DIRECTORY affecting .mvn -> not_checked
      const unreadDirProps = await evaluateConfigurationCrossValidation(
        {
          ...baseDisc,
          complete: true,
          diagnostics: [{ code: 'UNREADABLE_DIRECTORY', message: 'denied', path: '.mvn' }],
        },
        mkWrapperMeta('missing_properties', ['mvnw']),
      );
      expect(unreadDirProps.findings.find((f) => f.ruleId === 'CFG003')?.status).toBe(
        'not_checked',
      );

      // 3. Metadata truncation with missing scripts -> not_checked
      const truncMissingScripts = await evaluateConfigurationCrossValidation(
        { ...baseDisc, complete: true },
        {
          ...mkWrapperMeta('ok', [], '.mvn/wrapper/maven-wrapper.properties'),
          truncated: true,
          truncatedReasons: ['max_metadata_files' as const],
        },
      );
      expect(truncMissingScripts.findings.find((f) => f.ruleId === 'CFG003')?.status).toBe(
        'not_checked',
      );

      // 4. skipped_due_to_limit and unreadable_properties -> not_checked
      const skippedRes = await evaluateConfigurationCrossValidation(
        baseDisc,
        mkWrapperMeta('skipped_due_to_limit', ['mvnw'], '.mvn/wrapper/maven-wrapper.properties'),
      );
      expect(skippedRes.findings.find((f) => f.ruleId === 'CFG003')?.status).toBe('not_checked');

      const unreadablePropsRes = await evaluateConfigurationCrossValidation(
        baseDisc,
        mkWrapperMeta('unreadable_properties', ['mvnw'], '.mvn/wrapper/maven-wrapper.properties'),
      );
      expect(unreadablePropsRes.findings.find((f) => f.ruleId === 'CFG003')?.status).toBe(
        'not_checked',
      );

      // 5. malformed_properties -> definite warning
      const malformedRes = await evaluateConfigurationCrossValidation(
        baseDisc,
        mkWrapperMeta('malformed_properties', ['mvnw'], '.mvn/wrapper/maven-wrapper.properties'),
      );
      expect(malformedRes.findings.find((f) => f.ruleId === 'CFG003')?.status).toBe('warning');

      // 6. Complete discovery, non-truncated: missing_properties and missing scripts -> warning
      const completeMissingProps = await evaluateConfigurationCrossValidation(
        baseDisc,
        mkWrapperMeta('missing_properties', ['mvnw']),
      );
      expect(completeMissingProps.findings.find((f) => f.ruleId === 'CFG003')?.status).toBe(
        'warning',
      );

      const completeMissingScripts = await evaluateConfigurationCrossValidation(
        baseDisc,
        mkWrapperMeta('ok', [], '.mvn/wrapper/maven-wrapper.properties'),
      );
      expect(completeMissingScripts.findings.find((f) => f.ruleId === 'CFG003')?.status).toBe(
        'warning',
      );

      // Synthetic skipped_due_to_limit with scriptPaths: [] must still emit not_checked
      const skippedNoScripts = await evaluateConfigurationCrossValidation(
        baseDisc,
        mkWrapperMeta('skipped_due_to_limit', [], '.mvn/wrapper/maven-wrapper.properties'),
      );
      expect(skippedNoScripts.findings.find((f) => f.ruleId === 'CFG003')?.status).toBe(
        'not_checked',
      );

      // Unrelated UNREADABLE_DIRECTORY does not suppress genuine root missing_properties warning
      const unrelatedUnread = await evaluateConfigurationCrossValidation(
        {
          ...baseDisc,
          complete: true,
          diagnostics: [{ code: 'UNREADABLE_DIRECTORY', message: 'denied', path: 'apps/other' }],
        },
        mkWrapperMeta('missing_properties', ['mvnw']),
      );
      expect(unrelatedUnread.findings.find((f) => f.ruleId === 'CFG003')?.status).toBe('warning');
    });

    it('reports exact per-document vs total truncation reasons for install commands and runtime mentions independently of commands', async () => {
      // Per-document install command truncation
      const perDocRoot = await makeTempRepo({
        'README.md': '```bash\nnpm install\npnpm install\nyarn install\n```\n',
      });
      const perDocDisc = await discoverRepository(perDocRoot);
      const perDocRes = await evaluateDocumentationConsistency(
        perDocDisc,
        await parseRepositoryMetadata(perDocDisc),
        { limits: { maxCommandsPerDocument: 1, maxTotalCommands: 10 } },
      );
      expect(perDocRes.truncatedReasons).toContain('max_commands_per_document');
      expect(perDocRes.truncatedReasons).not.toContain('max_total_commands');

      // Partially consumed total budget for install commands and runtime mentions -> max_total_commands
      const totalRoot = await makeTempRepo({
        'README.md': [
          'Requires Node.js 20.x.',
          'Requires Node.js 22.x.',
          '```bash',
          'npm install',
          'pnpm install',
          '```',
        ].join('\n'),
        'CONTRIBUTING.md': [
          'Requires Node.js 24.x.',
          'Requires Node.js 26.x.',
          '```bash',
          'yarn install',
          'npm ci',
          '```',
        ].join('\n'),
      });
      const totalDisc = await discoverRepository(totalRoot);
      const totalRes = await evaluateDocumentationConsistency(
        totalDisc,
        await parseRepositoryMetadata(totalDisc),
        { limits: { maxCommandsPerDocument: 5, maxTotalCommands: 3 } },
      );
      expect(totalRes.truncated).toBe(true);
      expect(totalRes.truncatedReasons).toContain('max_total_commands');
      expect(totalRes.truncatedReasons).not.toContain('max_commands_per_document');
      expect(totalRes.extractedInstallCommands).toHaveLength(3);
      expect(totalRes.extractedRuntimeMentions).toHaveLength(3);

      // Exhausted commands budget must NOT starve installCommands or runtimeMentions
      const noStarveRoot = await makeTempRepo({
        'README.md': [
          'Requires Node.js 24.x.',
          '```bash',
          'npm run a',
          'npm run b',
          'npm install',
          '```',
        ].join('\n'),
        'CONTRIBUTING.md': ['Requires Node.js 26.x.', '```bash', 'npm install', '```'].join('\n'),
      });
      const noStarveDisc = await discoverRepository(noStarveRoot);
      const noStarveRes = await evaluateDocumentationConsistency(
        noStarveDisc,
        await parseRepositoryMetadata(noStarveDisc),
        { limits: { maxCommandsPerDocument: 2, maxTotalCommands: 2 } },
      );
      expect(noStarveRes.extractedCommands).toHaveLength(2);
      expect(noStarveRes.extractedInstallCommands).toHaveLength(2);
      expect(noStarveRes.extractedRuntimeMentions).toHaveLength(2);
    });
  });
});
