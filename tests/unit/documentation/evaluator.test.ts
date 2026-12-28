import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  DEFAULT_DOCUMENTATION_LIMITS,
  createScanReport,
  discoverRepository,
  evaluateDocumentationConsistency,
  parseRepositoryMetadata,
  validateDocumentationLimits,
  validateScanReport,
  type DiscoveryFsAdapter,
  type DiscoveryResult,
} from '../../../src/index.js';
import { defaultDiscoveryFs } from '../../../src/core/discovery/index.js';

const tempDirs: string[] = [];

async function makeTempRepo(files: Readonly<Record<string, string>>): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'initscope-doc-'));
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

describe('evaluateDocumentationConsistency', () => {
  describe('Node.js package scripts and package-manager corroboration', () => {
    it('accepts existing npm scripts and reports missing npm scripts as DOC001', async () => {
      const root = await makeTempRepo({
        'package.json': JSON.stringify({
          name: 'web-app',
          scripts: { build: 'tsc', test: 'vitest' },
        }),
        'package-lock.json': '{}',
        'README.md': ['```bash', 'npm run build', 'npm test', 'npm run-script missing', '```'].join(
          '\n',
        ),
      });

      const discovery = await discoverRepository(root);
      const metadata = await parseRepositoryMetadata(discovery);
      const result = await evaluateDocumentationConsistency(discovery, metadata);

      expect(result.findings).toHaveLength(1);
      expect(result.findings[0]).toMatchObject({
        ruleId: 'DOC001',
        category: 'documentation',
        status: 'warning',
        severity: 'warning',
        confidence: 'high',
        file: 'README.md',
        line: 4,
      });
      expect(result.findings[0]?.message).toContain('missing');
    });

    it('corroborates pnpm and yarn scripts when matching lockfile or packageManager exists', async () => {
      const pnpmRoot = await makeTempRepo({
        'package.json': JSON.stringify({
          name: 'pnpm-app',
          packageManager: 'pnpm@9.0.0',
          scripts: { lint: 'eslint .' },
        }),
        'pnpm-lock.yaml': 'lockfileVersion: "9.0"\n',
        'README.md': '```bash\npnpm run lint\npnpm missing-task\n```\n',
      });

      const yarnRoot = await makeTempRepo({
        'package.json': JSON.stringify({
          name: 'yarn-app',
          scripts: { build: 'tsc' },
        }),
        'yarn.lock': '# yarn lockfile v1\n',
        'README.md': '```bash\nyarn build\nyarn deploy-docs\n```\n',
      });

      const pnpmDiscovery = await discoverRepository(pnpmRoot);
      const pnpmMeta = await parseRepositoryMetadata(pnpmDiscovery);
      const pnpmResult = await evaluateDocumentationConsistency(pnpmDiscovery, pnpmMeta);

      expect(pnpmResult.findings).toHaveLength(1);
      expect(pnpmResult.findings[0]).toMatchObject({
        ruleId: 'DOC001',
        status: 'warning',
        confidence: 'high',
      });

      const yarnDiscovery = await discoverRepository(yarnRoot);
      const yarnMeta = await parseRepositoryMetadata(yarnDiscovery);
      const yarnResult = await evaluateDocumentationConsistency(yarnDiscovery, yarnMeta);

      expect(yarnResult.findings).toHaveLength(1);
      expect(yarnResult.findings[0]).toMatchObject({
        ruleId: 'DOC001',
        status: 'warning',
        confidence: 'high',
      });
    });

    it('emits DOC005 when pnpm/yarn lacks corroborating lockfile or conflicts with lockfile/packageManager', async () => {
      const missingPmRoot = await makeTempRepo({
        'package.json': JSON.stringify({
          name: 'no-lock-app',
          scripts: { build: 'tsc' },
        }),
        'README.md': '```bash\npnpm run build\n```\n',
      });

      const conflictRoot = await makeTempRepo({
        'package.json': JSON.stringify({
          name: 'conflict-app',
          packageManager: 'npm@10.0.0',
          scripts: { build: 'tsc' },
        }),
        'package-lock.json': '{}',
        'README.md': '```bash\nyarn run build\nyarn missing-script\n```\n',
      });

      const missingDisc = await discoverRepository(missingPmRoot);
      const missingRes = await evaluateDocumentationConsistency(
        missingDisc,
        await parseRepositoryMetadata(missingDisc),
      );
      expect(missingRes.findings).toHaveLength(1);
      expect(missingRes.findings[0]).toMatchObject({
        ruleId: 'DOC005',
        status: 'not_checked',
        severity: 'info',
        confidence: 'low',
      });

      const conflictDisc = await discoverRepository(conflictRoot);
      const conflictRes = await evaluateDocumentationConsistency(
        conflictDisc,
        await parseRepositoryMetadata(conflictDisc),
      );
      expect(conflictRes.findings.map((f) => [f.ruleId, f.status, f.confidence])).toEqual([
        ['DOC001', 'warning', 'medium'],
        ['DOC005', 'not_checked', 'low'],
        ['DOC005', 'not_checked', 'low'],
      ]);
    });
  });

  describe('Composer scripts', () => {
    it('checks custom Composer scripts and ignores built-in Composer commands', async () => {
      const root = await makeTempRepo({
        'services/api/composer.json': JSON.stringify({
          name: 'acme/api',
          scripts: { test: 'phpunit', 'check-style': 'phpcs' },
        }),
        'services/api/README.md': [
          '```bash',
          'composer install',
          'composer update',
          'composer dump-autoload',
          'composer validate',
          'composer require vendor/pkg',
          'composer audit',
          'composer test',
          'composer run-script check-style',
          'composer missing-custom',
          '```',
        ].join('\n'),
      });

      const discovery = await discoverRepository(root);
      const metadata = await parseRepositoryMetadata(discovery);
      const result = await evaluateDocumentationConsistency(discovery, metadata);

      expect(result.findings).toHaveLength(1);
      expect(result.findings[0]).toMatchObject({
        ruleId: 'DOC002',
        category: 'documentation',
        status: 'warning',
        severity: 'warning',
        confidence: 'high',
        file: 'services/api/README.md',
        line: 10,
      });
      expect(result.findings[0]?.message).toContain('missing-custom');
    });
  });

  describe('Maven and Gradle build entry points and wrappers', () => {
    it('distinguishes global mvn/gradle commands from explicit wrapper invocations', async () => {
      const root = await makeTempRepo({
        'services/maven-no-wrapper/pom.xml': '<project></project>',
        'services/maven-no-wrapper/README.md': '```bash\nmvn test\n./mvnw verify\n```\n',
        'services/maven-with-wrapper/pom.xml': '<project></project>',
        'services/maven-with-wrapper/mvnw': '#!/bin/sh\n',
        'services/maven-with-wrapper/README.md': '```bash\n./mvnw test\n.\\mvnw.cmd test\n```\n',
        'services/gradle-with-wrapper/build.gradle.kts': 'plugins { java }\n',
        'services/gradle-with-wrapper/gradlew': '#!/bin/sh\n',
        'services/gradle-with-wrapper/gradlew.bat': '@echo off\n',
        'services/gradle-with-wrapper/README.md':
          '```bash\ngradle build\n./gradlew check\n.\\gradlew.bat test\n```\n',
        'services/gradle-no-wrapper/build.gradle': 'plugins { id "java" }\n',
        'services/gradle-no-wrapper/README.md': '```bash\ngradle test\n./gradlew test\n```\n',
      });

      const discovery = await discoverRepository(root);
      const metadata = await parseRepositoryMetadata(discovery);
      const result = await evaluateDocumentationConsistency(discovery, metadata);

      expect(
        result.findings.map((f) => ({
          ruleId: f.ruleId,
          status: f.status,
          file: f.file,
          line: f.line,
        })),
      ).toEqual([
        {
          ruleId: 'DOC003',
          status: 'warning',
          file: 'services/gradle-no-wrapper/README.md',
          line: 3,
        },
        {
          ruleId: 'DOC003',
          status: 'warning',
          file: 'services/maven-no-wrapper/README.md',
          line: 3,
        },
        {
          ruleId: 'DOC003',
          status: 'warning',
          file: 'services/maven-with-wrapper/README.md',
          line: 3,
        },
      ]);
    });

    it('reports DOC003 when Maven or Gradle build file is missing in an unambiguous scope', async () => {
      const root = await makeTempRepo({
        'README.md': '```bash\nmvn test\ngradle build\n```\n',
      });

      const discovery = await discoverRepository(root);
      const metadata = await parseRepositoryMetadata(discovery);
      const result = await evaluateDocumentationConsistency(discovery, metadata);

      expect(result.findings).toHaveLength(2);
      expect(result.findings.every((f) => f.ruleId === 'DOC003' && f.status === 'warning')).toBe(
        true,
      );
    });
  });

  describe('Setup and configuration file references', () => {
    it('resolves nested relative paths, reports missing files as DOC004, and ignores URLs/anchors/traversal', async () => {
      const root = await makeTempRepo({
        'docs/setup.md': '# Setup\n',
        'apps/web/.env.example': 'API_URL=\n',
        'apps/web/README.md': [
          'Read [setup](../../docs/setup.md) and copy `.env.example`.',
          'Missing [config](./missing.config.json) and `tsconfig.json`.',
          'Ignore [site](https://example.com), [anchor](#top), and [escape](../../../secret.md).',
          'Never flag `.env` or `.env.local` as missing committed files.',
        ].join('\n'),
      });

      const discovery = await discoverRepository(root);
      const metadata = await parseRepositoryMetadata(discovery);
      const result = await evaluateDocumentationConsistency(discovery, metadata);

      expect(
        result.findings.map((f) => ({ ruleId: f.ruleId, status: f.status, line: f.line })),
      ).toEqual([
        { ruleId: 'DOC004', status: 'warning', line: 2 },
        { ruleId: 'DOC004', status: 'warning', line: 2 },
      ]);
      expect(result.diagnostics.some((d) => d.code === 'INVALID_FILE_REFERENCE')).toBe(true);
    });

    it('treats symlinked references and incomplete discovery conservatively as DOC004 not_checked', async () => {
      const root = await makeTempRepo({
        'README.md': 'See [guide](./setup.md) and [missing](./missing.json).\n',
      });

      const baseDiscovery = await discoverRepository(root);
      const metadata = await parseRepositoryMetadata(baseDiscovery);

      const incompleteDiscovery: DiscoveryResult = {
        ...baseDiscovery,
        complete: false,
        files: [
          ...baseDiscovery.files,
          {
            path: 'setup.md',
            extension: '.md',
            sizeBytes: 0,
            isSymlink: true,
          },
        ],
      };

      const result = await evaluateDocumentationConsistency(incompleteDiscovery, metadata);
      expect(
        result.findings.map((f) => ({
          ruleId: f.ruleId,
          status: f.status,
          severity: f.severity,
          confidence: f.confidence,
        })),
      ).toEqual([
        { ruleId: 'DOC004', status: 'not_checked', severity: 'info', confidence: 'low' },
        { ruleId: 'DOC004', status: 'not_checked', severity: 'info', confidence: 'low' },
      ]);
    });

    it('downgrades missing file references affected by UNREADABLE_DIRECTORY', async () => {
      const root = await makeTempRepo({
        'README.md': 'See [config](./config/app.json).\n',
      });

      const baseDiscovery = await discoverRepository(root);
      const metadata = await parseRepositoryMetadata(baseDiscovery);
      const unreadableDiscovery: DiscoveryResult = {
        ...baseDiscovery,
        complete: true,
        diagnostics: [
          {
            code: 'UNREADABLE_DIRECTORY',
            message: 'Permission denied',
            path: 'config',
          },
        ],
      };

      const result = await evaluateDocumentationConsistency(unreadableDiscovery, metadata);
      expect(result.findings).toHaveLength(1);
      expect(result.findings[0]).toMatchObject({
        ruleId: 'DOC004',
        status: 'not_checked',
        severity: 'info',
        confidence: 'low',
      });
    });
  });

  describe('Monorepo scoping, uncertainty, safety, limits, and report schema', () => {
    it('isolates sibling subprojects and marks root README without root manifest as ambiguous DOC005', async () => {
      const root = await makeTempRepo({
        'README.md': '```bash\nnpm run build\nmvn test\n```\n',
        'apps/web/package.json': JSON.stringify({ name: 'web', scripts: { build: 'vite build' } }),
        'apps/web/package-lock.json': '{}',
        'apps/web/README.md': '```bash\nnpm run build\nnpm run api-only\n```\n',
        'apps/api/package.json': JSON.stringify({
          name: 'api',
          scripts: { 'api-only': 'node index.js' },
        }),
        'apps/api/package-lock.json': '{}',
        'apps/api/README.md': '```bash\nnpm run api-only\n```\n',
      });

      const discovery = await discoverRepository(root);
      const metadata = await parseRepositoryMetadata(discovery);
      const result = await evaluateDocumentationConsistency(discovery, metadata);

      // apps/web/README.md cannot be satisfied by sibling apps/api's `api-only` script -> DOC001.
      // Root README.md has no root project -> both commands DOC005 not_checked (never guesses a child).
      expect(
        result.findings.map((f) => ({
          ruleId: f.ruleId,
          status: f.status,
          file: f.file,
          line: f.line,
        })),
      ).toEqual([
        { ruleId: 'DOC001', status: 'warning', file: 'apps/web/README.md', line: 3 },
        { ruleId: 'DOC005', status: 'not_checked', file: 'README.md', line: 2 },
        { ruleId: 'DOC005', status: 'not_checked', file: 'README.md', line: 3 },
      ]);
    });

    it('uses genuine root project metadata when root README shares a directory with root package.json', async () => {
      const root = await makeTempRepo({
        'package.json': JSON.stringify({ name: 'root-pkg', scripts: { test: 'vitest' } }),
        'package-lock.json': '{}',
        'README.md': '```bash\nnpm test\n```\n',
        'apps/web/package.json': JSON.stringify({ name: 'web', scripts: {} }),
      });

      const discovery = await discoverRepository(root);
      const metadata = await parseRepositoryMetadata(discovery);
      const result = await evaluateDocumentationConsistency(discovery, metadata);

      expect(result.findings).toEqual([]);
    });

    it('surfaces unreadable Markdown files and Phase 5 metadata omissions as DOC005 not_checked', async () => {
      const root = await makeTempRepo({
        'README.md': '```bash\nnpm run build\n```\n',
        'CONTRIBUTING.md': '# Contributing\n',
      });

      const discovery = await discoverRepository(root);
      const metadata = await parseRepositoryMetadata(discovery);

      // Remove CONTRIBUTING.md from metadata to simulate Phase 5 skip/failure
      const partialMetadata = {
        ...metadata,
        markdownDocuments: metadata.markdownDocuments.filter((d) => d.sourcePath === 'README.md'),
      };

      const failingReadFs: DiscoveryFsAdapter = {
        ...defaultDiscoveryFs,
        open: async (filePath, flags) => {
          if (filePath.toLowerCase().endsWith('readme.md')) {
            throw new Error('simulated read failure');
          }
          return defaultDiscoveryFs.open(filePath, flags);
        },
      };

      const result = await evaluateDocumentationConsistency(discovery, partialMetadata, {
        fs: failingReadFs,
      });

      expect(result.findings).toHaveLength(2);
      expect(
        result.findings.every((f) => f.ruleId === 'DOC005' && f.status === 'not_checked'),
      ).toBe(true);
      expect(result.diagnostics.some((d) => d.code === 'SAFE_READ_FAILED')).toBe(true);
      expect(result.diagnostics.some((d) => d.code === 'METADATA_INCOMPLETE')).toBe(true);
    });

    it('only opens supported Markdown files via safe reader and never opens referenced files or .env', async () => {
      const root = await makeTempRepo({
        'package.json': JSON.stringify({ name: 'safe-app', scripts: { test: 'vitest' } }),
        '.env': 'SECRET_TOKEN=super-secret-value\n',
        '.env.example': 'SECRET_TOKEN=replace-me\n',
        'tsconfig.json': '{}',
        'docs/guide.md': '# Guide\n',
        'README.md':
          'Copy `.env.example` to `.env`, see `tsconfig.json` and [guide](./docs/guide.md).\n',
      });

      const discovery = await discoverRepository(root);
      const metadata = await parseRepositoryMetadata(discovery);

      const openedPaths: string[] = [];
      const instrumentedFs: DiscoveryFsAdapter = {
        ...defaultDiscoveryFs,
        open: async (filePath, flags) => {
          openedPaths.push(path.basename(filePath).toLowerCase());
          return defaultDiscoveryFs.open(filePath, flags);
        },
      };

      const result = await evaluateDocumentationConsistency(discovery, metadata, {
        fs: instrumentedFs,
      });

      expect(openedPaths).toEqual(['readme.md']);
      expect(openedPaths).not.toContain('.env');
      expect(openedPaths).not.toContain('.env.example');
      expect(openedPaths).not.toContain('tsconfig.json');
      expect(openedPaths).not.toContain('guide.md');
      expect(JSON.stringify(result)).not.toContain('super-secret-value');
    });

    it('never imports node:fs or node:child_process in src/core/documentation/', async () => {
      const docDir = path.resolve('src/core/documentation');
      const entries = await readdir(docDir);
      for (const entry of entries) {
        if (!entry.endsWith('.ts')) {
          continue;
        }
        const source = await readFile(path.join(docDir, entry), 'utf8');
        expect(source).not.toMatch(/from\s+['"](?:node:)?fs(?:\/promises)?['"]/);
        expect(source).not.toMatch(/from\s+['"](?:node:)?child_process['"]/);
      }
    });

    it('produces deterministic byte-for-byte results regardless of inventory order and deduplicates findings', async () => {
      const root = await makeTempRepo({
        'package.json': JSON.stringify({ name: 'det-app', scripts: {} }),
        'package-lock.json': '{}',
        'README.md': '```bash\nnpm run missing\nnpm run missing\n```\n',
        'CONTRIBUTING.md': 'See `tsconfig.json` and `tsconfig.json`.\n',
      });

      const discovery = await discoverRepository(root);
      const reversedDiscovery: DiscoveryResult = {
        ...discovery,
        files: [...discovery.files].reverse(),
      };
      const metadata = await parseRepositoryMetadata(discovery);

      const first = await evaluateDocumentationConsistency(discovery, metadata);
      const second = await evaluateDocumentationConsistency(reversedDiscovery, metadata);

      expect(JSON.stringify(first)).toBe(JSON.stringify(second));
      // Identical lines/refs deduplicate cleanly
      const doc004Findings = first.findings.filter((f) => f.ruleId === 'DOC004');
      expect(doc004Findings).toHaveLength(1);
    });

    it('enforces resource limits and validates invalid limits', async () => {
      expect(() => validateDocumentationLimits({ maxDocuments: 0 })).toThrow(RangeError);
      expect(() => validateDocumentationLimits({ maxDiagnostics: -1 })).toThrow(RangeError);
      expect(validateDocumentationLimits()).toEqual(DEFAULT_DOCUMENTATION_LIMITS);

      const root = await makeTempRepo({
        'package.json': JSON.stringify({ name: 'lim-app', scripts: {} }),
        'package-lock.json': '{}',
        'README.md': '```bash\nnpm run a\nnpm run b\nnpm run c\n```\n',
        'CONTRIBUTING.md': '```bash\nnpm run d\n```\n',
      });

      const discovery = await discoverRepository(root);
      const metadata = await parseRepositoryMetadata(discovery);
      const result = await evaluateDocumentationConsistency(discovery, metadata, {
        limits: { maxDocuments: 1, maxFindings: 1 },
      });

      expect(result.truncated).toBe(true);
      expect(result.truncatedReasons).toContain('max_documents');
      expect(result.truncatedReasons).toContain('max_findings');
      expect(result.findings).toHaveLength(1);
      expect(result.stats.findingsSuppressed).toBeGreaterThan(0);
    });

    it('emits findings that pass canonical report JSON Schema validation', async () => {
      const root = await makeTempRepo({
        'package.json': JSON.stringify({ name: 'schema-app', scripts: {} }),
        'package-lock.json': '{}',
        'README.md': [
          '```bash',
          'npm run missing-script',
          'npm run a && npm run b',
          '```',
          'Copy `.env.example`.',
        ].join('\n'),
      });

      const discovery = await discoverRepository(root);
      const metadata = await parseRepositoryMetadata(discovery);
      const result = await evaluateDocumentationConsistency(discovery, metadata);

      const report = createScanReport({
        tool: { name: 'InitScope', version: '0.0.0' },
        ruleSetVersion: '1.0.0',
        project: { name: 'schema-app' },
        profiles: ['node'],
        timestamp: '2026-12-28T05:30:00.000Z',
        findings: result.findings,
      });

      const validation = validateScanReport(report);
      expect(validation.valid).toBe(true);
      expect(validation.issues).toEqual([]);
    });

    it('handles symlinked directories, symlinked wrappers, dot unreadable paths, byte-budget accounting, and unsupported doc filtering', async () => {
      const root = await makeTempRepo({
        'pom.xml': '<project></project>',
        'README.md': 'See [guide](./linked-dir/setup.md) and run `./mvnw test`.\n',
        'CONTRIBUTING.md': '# Contributing\n',
        'notes.txt': 'npm run should-not-run\n',
      });

      const baseDiscovery = await discoverRepository(root);
      const baseMeta = await parseRepositoryMetadata(baseDiscovery);

      const syntheticDiscovery: DiscoveryResult = {
        ...baseDiscovery,
        complete: true,
        files: [
          ...baseDiscovery.files,
          { path: 'linked-dir', extension: '', sizeBytes: 0, isSymlink: true },
          { path: 'mvnw', extension: '', sizeBytes: 0, isSymlink: true },
        ],
      };

      const syntheticMeta = {
        ...baseMeta,
        markdownDocuments: [
          ...baseMeta.markdownDocuments,
          {
            id: 'notes.txt',
            sourcePath: 'notes.txt',
            directory: '',
            kind: 'readme' as const,
            headings: [],
            codeBlocks: [],
            lineCount: 1,
            truncated: false,
          },
        ],
      };

      const symlinkResult = await evaluateDocumentationConsistency(
        syntheticDiscovery,
        syntheticMeta,
      );
      expect(symlinkResult.documentsAnalyzed).not.toContain('notes.txt');
      expect(symlinkResult.findings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            ruleId: 'DOC004',
            status: 'not_checked',
            severity: 'info',
            confidence: 'low',
          }),
          expect.objectContaining({
            ruleId: 'DOC005',
            status: 'not_checked',
            severity: 'info',
            confidence: 'low',
          }),
        ]),
      );

      // `./config` unreadable directory normalization
      const unreadableRoot = await makeTempRepo({
        'README.md': 'See [config](./config/app.json).\n',
      });
      const unreadDisc = await discoverRepository(unreadableRoot);
      const unreadMeta = await parseRepositoryMetadata(unreadDisc);
      const unreadResult = await evaluateDocumentationConsistency(
        {
          ...unreadDisc,
          complete: true,
          diagnostics: [{ code: 'UNREADABLE_DIRECTORY', message: 'denied', path: './config' }],
        },
        unreadMeta,
      );
      expect(unreadResult.findings[0]).toMatchObject({
        ruleId: 'DOC004',
        status: 'not_checked',
        confidence: 'low',
      });

      // max_aggregate_bytes keeps read + skipped == considered and surfaces DOC005 for all skipped docs
      const budgetRoot = await makeTempRepo({
        'README.md': 'x'.repeat(200),
        'CONTRIBUTING.md': 'y'.repeat(200),
      });
      const budgetDisc = await discoverRepository(budgetRoot);
      const budgetMeta = await parseRepositoryMetadata(budgetDisc);
      const budgetResult = await evaluateDocumentationConsistency(budgetDisc, budgetMeta, {
        limits: { maxAggregateBytes: 100 },
      });
      expect(budgetResult.truncated).toBe(true);
      expect(budgetResult.truncatedReasons).toContain('max_aggregate_bytes');
      expect(budgetResult.stats.documentsRead + budgetResult.stats.documentsSkippedOrFailed).toBe(
        budgetResult.stats.documentsConsidered,
      );
      expect(budgetResult.findings.filter((f) => f.ruleId === 'DOC005')).toHaveLength(2);
    });
  });
});
