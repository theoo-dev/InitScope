import { describe, expect, it } from 'vitest';

import { parseNodeRuntimeFile, parsePackageJson } from '../../../src/parsers/node.js';

describe('parsePackageJson', () => {
  it('extracts normalized metadata and script names without exposing script command values', () => {
    const raw = JSON.stringify({
      name: '@acme/widget',
      version: '1.2.3',
      description: 'Reusable widget package',
      type: 'module',
      private: false,
      engines: { node: '^24.0.0 || ^26.0.0' },
      packageManager: 'pnpm@9.15.0+sha256.abc',
      scripts: {
        test: 'vitest run --secret=should-not-appear',
        build: 'tsc -p tsconfig.build.json',
      },
      main: './dist/index.cjs',
      module: './dist/index.js',
      types: './dist/index.d.ts',
      exports: { '.': './dist/index.js', './utils': './dist/utils.js' },
      bin: { widget: './dist/bin.js' },
      files: ['dist'],
      publishConfig: { access: 'public' },
    });

    const result = parsePackageJson(raw, 'packages/widget/package.json');
    expect(result.metadata).toMatchObject({
      id: 'node:packages/widget/package.json',
      sourcePath: 'packages/widget/package.json',
      directory: 'packages/widget',
      valid: true,
      name: '@acme/widget',
      version: '1.2.3',
      description: 'Reusable widget package',
      packageType: 'module',
      private: false,
      enginesNode: '^24.0.0 || ^26.0.0',
      packageManager: {
        raw: 'pnpm@9.15.0+sha256.abc',
        name: 'pnpm',
        version: '9.15.0',
        resolved: true,
      },
      scriptNames: ['build', 'test'],
      entryPoints: {
        main: './dist/index.cjs',
        module: './dist/index.js',
        types: './dist/index.d.ts',
        hasExports: true,
        exportKeys: ['.', './utils'],
        binNames: ['widget'],
        hasFilesField: true,
        hasPublishConfig: true,
      },
    });
    expect(JSON.stringify(result)).not.toContain('should-not-appear');
    expect(result.diagnostics).toEqual([]);
  });

  it('handles malformed JSON, wrong field types, and unsupported packageManager values safely', () => {
    const malformed = parsePackageJson('{bad json', 'package.json');
    expect(malformed.metadata.valid).toBe(false);
    expect(malformed.diagnostics.some((d) => d.code === 'MALFORMED_JSON')).toBe(true);

    const nonObject = parsePackageJson('["not-an-object"]', 'package.json');
    expect(nonObject.metadata.valid).toBe(false);
    expect(nonObject.diagnostics.some((d) => d.code === 'INVALID_FIELD_TYPE')).toBe(true);

    const badFields = parsePackageJson(
      JSON.stringify({
        name: 123,
        type: 'esm',
        private: 'yes',
        engines: { node: 24 },
        packageManager: 'custom-pm',
        scripts: 'build',
      }),
      'package.json',
    );
    expect(badFields.metadata.valid).toBe(true);
    expect(badFields.metadata.name).toBeUndefined();
    expect(badFields.metadata.packageType).toBeUndefined();
    expect(badFields.metadata.private).toBeUndefined();
    expect(badFields.metadata.enginesNode).toBeUndefined();
    expect(badFields.metadata.packageManager).toEqual({ raw: 'custom-pm', resolved: false });
    expect(badFields.diagnostics.filter((d) => d.code === 'INVALID_FIELD_TYPE').length).toBe(5);
    expect(badFields.diagnostics.some((d) => d.code === 'UNSUPPORTED_SYNTAX')).toBe(true);
  });

  it('enforces maxEntriesPerDocument on script names and export keys', () => {
    const scripts: Record<string, string> = {};
    for (let i = 0; i < 10; i += 1) {
      scripts[`s${i}`] = 'echo x';
    }
    const result = parsePackageJson(JSON.stringify({ scripts }), 'package.json', {
      maxEntriesPerDocument: 3,
    });
    expect(result.metadata.scriptNames).toEqual(['s0', 's1', 's2']);
    expect(result.truncated).toBe(true);
    expect(result.diagnostics.some((d) => d.code === 'LIMIT_REACHED')).toBe(true);
  });

  it('sanitizes control characters from script names, export keys, and bin names', () => {
    const raw = JSON.stringify({
      scripts: { 'test\n\u0007cmd': 'echo hi' },
      exports: { './sub\tpath': './dist/sub.js' },
      bin: { 'my\u0007cli': './dist/cli.js' },
    });
    const result = parsePackageJson(raw, 'package.json');
    expect(result.metadata.scriptNames).toEqual(['test cmd']);
    expect(result.metadata.entryPoints.exportKeys).toEqual(['./sub path']);
    expect(result.metadata.entryPoints.binNames).toEqual(['mycli']);
  });
});

describe('parseNodeRuntimeFile', () => {
  it('normalizes literal versions and marks aliases and invalid strings safely', () => {
    expect(parseNodeRuntimeFile('v24.12.0\n', '.nvmrc', 'nvmrc').record).toMatchObject({
      ecosystem: 'node',
      kind: 'nvmrc',
      raw: 'v24.12.0',
      normalizedVersion: '24.12.0',
      resolved: true,
    });

    expect(
      parseNodeRuntimeFile('# pinned\n26\n', '.node-version', 'node-version').record,
    ).toMatchObject({
      normalizedVersion: '26',
      resolved: true,
    });

    const lts = parseNodeRuntimeFile('lts/krypton\n', '.nvmrc', 'nvmrc');
    expect(lts.record).toMatchObject({
      raw: 'lts/krypton',
      alias: 'lts/krypton',
      resolved: false,
    });
    expect(lts.diagnostics.some((d) => d.code === 'DYNAMIC_DECLARATION')).toBe(true);

    const invalid = parseNodeRuntimeFile('not a version!!!\n', '.nvmrc', 'nvmrc');
    expect(invalid.record.resolved).toBe(false);
    expect(invalid.diagnostics.some((d) => d.code === 'INVALID_RUNTIME_DECLARATION')).toBe(true);
  });
});
