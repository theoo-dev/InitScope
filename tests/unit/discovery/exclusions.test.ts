import { describe, expect, it } from 'vitest';

import {
  DEFAULT_EXCLUDED_DIRECTORIES,
  createGitignoreLayer,
  isDefaultExcludedDirectory,
  isIgnoredByGitignoreLayers,
  isSensitiveFilePath,
} from '../../../src/core/discovery/exclusions.js';

describe('default excluded directories', () => {
  it('includes the required built-in exclusions', () => {
    expect(DEFAULT_EXCLUDED_DIRECTORIES).toEqual([
      '.git',
      'node_modules',
      'vendor',
      'dist',
      'build',
      'coverage',
    ]);
  });

  it('matches default exclusions case-insensitively and preserves important files', () => {
    for (const dir of ['.git', 'NODE_MODULES', 'Vendor', 'Dist', 'BUILD', 'Coverage']) {
      expect(isDefaultExcludedDirectory(dir)).toBe(true);
    }

    for (const keep of [
      '.nvmrc',
      '.gitignore',
      '.env.example',
      'package.json',
      'README.md',
      'src',
    ]) {
      expect(isDefaultExcludedDirectory(keep)).toBe(false);
    }
  });
});

describe('sensitive file policy', () => {
  it.each([
    '.env',
    'apps/api/.env',
    '.env.local',
    '.env.production',
    '.env.development.local',
    '.envrc',
    'certs/server.key',
    'certs/client.pem',
    'keys/id_rsa',
    'keys/id_ed25519',
    '.npmrc',
    '.netrc',
    'config/credentials.json',
    'config/service-account.json',
    'config/secrets.yaml',
    'store.p12',
    'store.pfx',
  ])('blocks sensitive file %s', (filePath) => {
    expect(isSensitiveFilePath(filePath).sensitive).toBe(true);
  });

  it.each([
    '.env.example',
    '.env.sample',
    '.env.template',
    '.env.local.example',
    'apps/web/.env.production.sample',
    'README.md',
    'package.json',
    'src/index.ts',
  ])('allows non-secret file or example template %s', (filePath) => {
    expect(isSensitiveFilePath(filePath).sensitive).toBe(false);
  });
});

describe('.gitignore layers', () => {
  it('matches basic files, directories, wildcards, and negation patterns', () => {
    const rootLayer = createGitignoreLayer(
      '',
      '*.log\n!important.log\ntmp/\nsecret-dir/file.txt\n',
      {
        caseInsensitive: true,
      },
    );

    expect(isIgnoredByGitignoreLayers([rootLayer], 'debug.log', false)).toBe(true);
    expect(isIgnoredByGitignoreLayers([rootLayer], 'important.log', false)).toBe(false);
    expect(isIgnoredByGitignoreLayers([rootLayer], 'tmp', true)).toBe(true);
    expect(isIgnoredByGitignoreLayers([rootLayer], 'tmp/cache.txt', false)).toBe(true);
    expect(isIgnoredByGitignoreLayers([rootLayer], 'secret-dir/file.txt', false)).toBe(true);
    expect(isIgnoredByGitignoreLayers([rootLayer], 'src/index.ts', false)).toBe(false);
  });

  it('applies nested .gitignore rules relative to their directory and allows deeper unignore', () => {
    const rootLayer = createGitignoreLayer('', '*.generated.ts\n', { caseInsensitive: true });
    const nestedLayer = createGitignoreLayer('packages/app', '!keep.generated.ts\nlocal.tmp\n', {
      caseInsensitive: true,
    });

    expect(
      isIgnoredByGitignoreLayers([rootLayer, nestedLayer], 'packages/app/foo.generated.ts', false),
    ).toBe(true);
    expect(
      isIgnoredByGitignoreLayers([rootLayer, nestedLayer], 'packages/app/keep.generated.ts', false),
    ).toBe(false);
    expect(
      isIgnoredByGitignoreLayers([rootLayer, nestedLayer], 'packages/app/local.tmp', false),
    ).toBe(true);
    expect(isIgnoredByGitignoreLayers([rootLayer, nestedLayer], 'local.tmp', false)).toBe(false);
  });

  it('keeps child negated files ignored when their parent directory remains ignored (Case A)', () => {
    const rootLayer = createGitignoreLayer('', 'build/\n!build/important.txt\n', {
      caseInsensitive: true,
    });

    expect(isIgnoredByGitignoreLayers([rootLayer], 'build', true)).toBe(true);
    expect(isIgnoredByGitignoreLayers([rootLayer], 'build/important.txt', false)).toBe(true);
  });

  it('allows child re-inclusion when both parent directory and child are re-included (Case B)', () => {
    const rootLayer = createGitignoreLayer('', 'build/\n!build/\nbuild/*\n!build/important.txt\n', {
      caseInsensitive: true,
    });

    expect(isIgnoredByGitignoreLayers([rootLayer], 'build', true)).toBe(false);
    expect(isIgnoredByGitignoreLayers([rootLayer], 'build/important.txt', false)).toBe(false);
    expect(isIgnoredByGitignoreLayers([rootLayer], 'build/other.txt', false)).toBe(true);
  });

  it('prevents a nested .gitignore from bypassing an ignored ancestor directory (Case C)', () => {
    const rootLayer = createGitignoreLayer('', 'logs/\na/\n', { caseInsensitive: true });
    const logsLayer = createGitignoreLayer('logs', '!important.txt\n', { caseInsensitive: true });
    const deepLayer = createGitignoreLayer('a/b', '!keep.txt\n', { caseInsensitive: true });

    expect(isIgnoredByGitignoreLayers([rootLayer, logsLayer], 'logs/important.txt', false)).toBe(
      true,
    );
    expect(isIgnoredByGitignoreLayers([rootLayer, deepLayer], 'a/b/keep.txt', false)).toBe(true);
  });

  it('supports unignoring a nested directory in a parent-visible nested .gitignore while keeping other rules active', () => {
    const rootLayer = createGitignoreLayer('', 'sub/\n*.log\n', { caseInsensitive: true });
    const packagesLayer = createGitignoreLayer('packages', '!sub/\n', { caseInsensitive: true });

    expect(isIgnoredByGitignoreLayers([rootLayer, packagesLayer], 'packages/sub', true)).toBe(
      false,
    );
    expect(
      isIgnoredByGitignoreLayers([rootLayer, packagesLayer], 'packages/sub/file.txt', false),
    ).toBe(false);
    expect(
      isIgnoredByGitignoreLayers([rootLayer, packagesLayer], 'packages/sub/app.log', false),
    ).toBe(true);
  });
});
