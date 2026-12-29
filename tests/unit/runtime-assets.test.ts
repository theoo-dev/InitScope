import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  getPortableAppDirectory,
  getSeaModule,
  readRuntimeTextAsset,
  resolveRuntimeInstallRoots,
  setPortableAppDirectory,
  type SeaModuleLike,
} from '../../src/runtime/assets.js';

describe('runtime asset loading', () => {
  afterEach(() => {
    setPortableAppDirectory(undefined);
  });

  it('reads embedded assets from node:sea when running inside a SEA binary', () => {
    const sea: SeaModuleLike = {
      isSea: vi.fn(() => true),
      getAsset: vi.fn((key: string) => `sea:${key}`),
    };
    const readFile = vi.fn(() => 'disk');

    const content = readRuntimeTextAsset('package.json', new URL('file:///repo/package.json'), {
      sea,
      portableAppDir: 'C:\\portable\\app',
      readFile,
    });

    expect(content).toBe('sea:package.json');
    expect(sea.getAsset).toHaveBeenCalledWith('package.json', 'utf8');
    expect(readFile).not.toHaveBeenCalled();
  });

  it('reads sibling assets from the configured portable app directory when not in SEA mode', () => {
    const sea: SeaModuleLike = {
      isSea: vi.fn(() => false),
      getAsset: vi.fn(() => 'sea'),
    };
    const readFile = vi.fn(() => '{"version":"0.0.0"}');
    const appDir = path.resolve('C:', 'InitScope Portable', 'app');

    setPortableAppDirectory(appDir);
    expect(getPortableAppDirectory()).toBe(appDir);

    const content = readRuntimeTextAsset(
      'schemas/report.schema.json',
      new URL('file:///repo/schemas/report.schema.json'),
      { sea, readFile },
    );

    expect(content).toBe('{"version":"0.0.0"}');
    expect(readFile).toHaveBeenCalledWith(path.join(appDir, 'schemas/report.schema.json'), 'utf8');
  });

  it('falls back to the module-relative URL during normal Node.js execution', () => {
    const sea: SeaModuleLike = {
      isSea: vi.fn(() => false),
      getAsset: vi.fn(() => 'sea'),
    };
    const readFile = vi.fn(() => 'url-content');
    const fallbackUrl = new URL('file:///repo/schemas/config.schema.json');

    const content = readRuntimeTextAsset('schemas/config.schema.json', fallbackUrl, {
      sea,
      readFile,
    });

    expect(content).toBe('url-content');
    expect(readFile).toHaveBeenCalledWith(fallbackUrl, 'utf8');
  });

  it('returns undefined when process.getBuiltinModule is unavailable or invalid', () => {
    expect(getSeaModule({})).toBeUndefined();
    expect(getSeaModule({ getBuiltinModule: () => undefined })).toBeUndefined();
    expect(getSeaModule({ getBuiltinModule: () => ({ isSea: () => false }) })).toBeUndefined();
  });

  it('resolves protected install roots for SEA, portable runtime, and standard execution', () => {
    const seaExec = path.resolve('C:', 'Users', 'dev', 'InitScope', 'initscope.exe');
    expect(
      resolveRuntimeInstallRoots(path.resolve('fallback'), {
        sea: { isSea: () => true, getAsset: () => '' },
        execPath: seaExec,
      }),
    ).toEqual([path.dirname(seaExec)]);

    const portableRoot = path.resolve('C:', 'InitScope Portable');
    const portableApp = path.join(portableRoot, 'app');
    expect(
      resolveRuntimeInstallRoots(path.resolve('fallback'), {
        sea: { isSea: () => false, getAsset: () => '' },
        portableAppDir: portableApp,
      }),
    ).toEqual([portableApp, portableRoot]);

    const fallback = path.resolve('C:', 'repo');
    expect(
      resolveRuntimeInstallRoots(fallback, {
        sea: { isSea: () => false, getAsset: () => '' },
      }),
    ).toEqual([fallback]);
  });
});
