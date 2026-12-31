import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

interface PackageJson {
  readonly name: string;
  readonly version: string;
  readonly description?: string;
  readonly private?: boolean;
  readonly license?: string;
  readonly type?: string;
  readonly main?: string;
  readonly types?: string;
  readonly bin?: Readonly<Record<string, string>>;
  readonly repository?: { readonly type?: string; readonly url?: string };
  readonly homepage?: string;
  readonly bugs?: { readonly url?: string };
  readonly keywords?: readonly string[];
  readonly files?: readonly string[];
  readonly engines?: { readonly node?: string };
  readonly scripts?: Readonly<Record<string, string>>;
  readonly dependencies?: Readonly<Record<string, string>>;
}

interface PackageLockJson {
  readonly name: string;
  readonly version: string;
  readonly packages?: Readonly<
    Record<
      string,
      {
        readonly name?: string;
        readonly version?: string;
        readonly license?: string;
      }
    >
  >;
}

const ALPHA_VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)-alpha(?:\.(0|[1-9]\d*))?$/;

describe('npm package metadata contract', () => {
  const pkgPath = path.resolve('package.json');
  const lockPath = path.resolve('package-lock.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as PackageJson;
  const lock = JSON.parse(readFileSync(lockPath, 'utf8')) as PackageLockJson;

  it('preserves alpha version contract, MIT license, private protection, Node engines, entry points, and strict files allowlist', () => {
    expect(pkg.name).toBe('initscope');
    expect(pkg.version).toMatch(ALPHA_VERSION_PATTERN);
    expect(pkg.private).toBe(true);
    expect(pkg.license).toBe('MIT');
    expect(pkg.type).toBe('module');
    expect(pkg.main).toBe('./dist/index.js');
    expect(pkg.types).toBe('./dist/index.d.ts');
    expect(pkg.bin?.['initscope']).toBe('./dist/cli/bin.js');
    expect(pkg.engines?.node).toBe('^24.0.0 || ^26.0.0');
    expect(pkg.repository?.type).toBe('git');
    expect(pkg.repository?.url).toBe('https://github.com/theoo-dev/InitScope.git');
    expect(pkg.homepage).toContain('github.com/theoo-dev/InitScope');
    expect(pkg.bugs?.url).toContain('github.com/theoo-dev/InitScope/issues');
    expect(pkg.scripts?.['prepack']).toBe('npm run build');
    expect(pkg.scripts?.['test:package']).toContain('vitest.package.config.ts');

    expect(pkg.files).toEqual([
      'dist/**/*.js',
      'dist/**/*.d.ts',
      'schemas/report.schema.json',
      'schemas/config.schema.json',
    ]);

    expect(pkg.dependencies).toMatchObject({
      ajv: expect.any(String),
      'ajv-formats': expect.any(String),
      commander: expect.any(String),
      ignore: expect.any(String),
    });
  });

  it('keeps package-lock.json root metadata synchronized with package.json', () => {
    const rootLockPackage = lock.packages?.[''];
    expect(lock.name).toBe(pkg.name);
    expect(lock.version).toBe(pkg.version);
    expect(rootLockPackage?.name).toBe(pkg.name);
    expect(rootLockPackage?.version).toBe(pkg.version);
    expect(rootLockPackage?.license).toBe(pkg.license);
  });

  it('keeps all non-compiled runtime assets referenced via import.meta.url present on disk', () => {
    for (const asset of [
      'package.json',
      'README.md',
      'LICENSE',
      'schemas/report.schema.json',
      'schemas/config.schema.json',
    ]) {
      expect(existsSync(path.resolve(asset)), `Missing required asset: ${asset}`).toBe(true);
    }
  });
});
