import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  CONFIG_FILENAME,
  ConfigError,
  DEFAULT_REPOSITORY_CONFIG,
  MAX_CONFIG_FILE_SIZE_BYTES,
  defaultDiscoveryFs,
  loadRepositoryConfig,
  type DiscoveryDirentLike,
  type DiscoveryFsAdapter,
} from '../../../src/index.js';

function makeDirent(name: string, kind: 'file' | 'dir' | 'symlink'): DiscoveryDirentLike {
  return {
    name,
    isDirectory: () => kind === 'dir',
    isFile: () => kind === 'file',
    isSymbolicLink: () => kind === 'symlink',
  };
}

describe('loadRepositoryConfig', () => {
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), 'initscope-config-loader-'));
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it('returns built-in defaults when no configuration file exists', async () => {
    const resolved = await loadRepositoryConfig({ targetPath: tempRoot });
    expect(resolved.source).toBe('defaults');
    expect(resolved.configFile).toBeUndefined();
    expect(resolved.noConfig).toBe(false);
    expect(resolved.config).toEqual(DEFAULT_REPOSITORY_CONFIG);
    expect(resolved.origin.profile).toBe('default');
    expect(resolved.origin.failOn).toBe('default');
  });

  it('auto-discovers root initscope.config.json (including UTF-8 BOM and Windows casing)', async () => {
    await writeFile(
      path.join(tempRoot, 'InitScope.Config.JSON'),
      '\uFEFF' +
        JSON.stringify({
          version: 1,
          profile: 'node',
          environment: { required: ['API_KEY', 'APP_URL'] },
          failurePolicy: { failOn: 'warning' },
        }),
      'utf8',
    );

    const resolved = await loadRepositoryConfig({
      targetPath: tempRoot,
      caseInsensitive: true,
    });
    expect(resolved.source).toBe('auto_discovered');
    expect(resolved.configFile).toBe('InitScope.Config.JSON');
    expect(resolved.config.profile).toBe('node');
    expect(resolved.config.environment.required).toEqual(['API_KEY', 'APP_URL']);
    expect(resolved.config.failurePolicy.failOn).toBe('warning');
    expect(resolved.origin.profile).toBe('auto_config');
    expect(resolved.origin.failOn).toBe('auto_config');
    expect(resolved.origin.environmentRequired).toBe('auto_config');
    expect(resolved.origin.scanExclude).toBe('default');
    expect(path.isAbsolute(resolved.configFile ?? '')).toBe(false);
  });

  it('supports explicit --config (relative, nested, spaced, absolute inside repo) over auto config', async () => {
    await writeFile(
      path.join(tempRoot, CONFIG_FILENAME),
      JSON.stringify({ version: 1, profile: 'php', failurePolicy: { failOn: 'error' } }),
      'utf8',
    );

    const customDir = path.join(tempRoot, 'config dir');
    await mkdir(customDir);
    const customFile = path.join(customDir, 'ci.config.json');
    await writeFile(
      customFile,
      JSON.stringify({
        version: 1,
        profile: 'java',
        failurePolicy: { failOn: 'warning' },
      }),
      'utf8',
    );

    const relResolved = await loadRepositoryConfig({
      targetPath: tempRoot,
      configPath: 'config dir/ci.config.json',
    });
    const absResolved = await loadRepositoryConfig({
      targetPath: tempRoot,
      configPath: customFile,
    });

    expect(relResolved.source).toBe('explicit');
    expect(relResolved.configFile).toBe('config dir/ci.config.json');
    expect(relResolved.config.profile).toBe('java');
    expect(relResolved.config.failurePolicy.failOn).toBe('warning');
    expect(relResolved.origin.profile).toBe('explicit_config');
    expect(absResolved).toEqual(relResolved);
  });

  it('applies strict 4-layer precedence: CLI > explicit config > auto config > defaults', async () => {
    await writeFile(
      path.join(tempRoot, CONFIG_FILENAME),
      JSON.stringify({
        version: 1,
        profile: 'php',
        scan: { exclude: ['auto-only/**'] },
        environment: { required: ['AUTO_VAR'] },
        failurePolicy: { failOn: 'warning' },
      }),
      'utf8',
    );
    await writeFile(
      path.join(tempRoot, 'explicit.config.json'),
      JSON.stringify({
        version: 1,
        profile: 'node',
        scan: { exclude: ['explicit-only/**'] },
        failurePolicy: { failOn: 'warning' },
      }),
      'utf8',
    );

    const resolved = await loadRepositoryConfig({
      targetPath: tempRoot,
      configPath: 'explicit.config.json',
      cliOverrides: {
        profile: 'auto',
        failOn: 'error',
      },
    });

    expect(resolved.source).toBe('explicit');
    expect(resolved.configFile).toBe('explicit.config.json');
    expect(resolved.config.profile).toBe('auto');
    expect(resolved.config.failurePolicy.failOn).toBe('error');
    expect(resolved.config.scan.exclude).toEqual(['explicit-only/**']);
    expect(resolved.config.environment.required).toEqual([]);
    expect(resolved.origin.profile).toBe('cli');
    expect(resolved.origin.failOn).toBe('cli');
    expect(resolved.origin.scanExclude).toBe('explicit_config');
    expect(resolved.origin.environmentRequired).toBe('default');
  });

  it('ignores valid and malformed auto-discovered config when --no-config is enabled', async () => {
    await writeFile(path.join(tempRoot, CONFIG_FILENAME), '{ broken json', 'utf8');

    const resolved = await loadRepositoryConfig({
      targetPath: tempRoot,
      noConfig: true,
      cliOverrides: { profile: 'library' },
    });

    expect(resolved.source).toBe('defaults');
    expect(resolved.noConfig).toBe(true);
    expect(resolved.configFile).toBeUndefined();
    expect(resolved.config.profile).toBe('library');
    expect(resolved.origin.profile).toBe('cli');
  });

  it('rejects combining configPath and noConfig with CONFLICTING_CONFIG_OPTIONS', async () => {
    await expect(
      loadRepositoryConfig({
        targetPath: tempRoot,
        configPath: CONFIG_FILENAME,
        noConfig: true,
      }),
    ).rejects.toMatchObject({ code: 'CONFLICTING_CONFIG_OPTIONS' });
  });

  it('fails deterministically for missing explicit config, malformed JSON (redacted), and unsupported versions', async () => {
    await expect(
      loadRepositoryConfig({
        targetPath: tempRoot,
        configPath: 'does-not-exist.json',
      }),
    ).rejects.toMatchObject({ code: 'CONFIG_NOT_FOUND' });

    await writeFile(
      path.join(tempRoot, CONFIG_FILENAME),
      '{"version": 1, "secret": "TOP_SECRET_SENTINEL"',
      'utf8',
    );
    try {
      await loadRepositoryConfig({ targetPath: tempRoot });
      expect.unreachable('Expected INVALID_CONFIG_JSON');
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as ConfigError).code).toBe('INVALID_CONFIG_JSON');
      expect((error as ConfigError).message).not.toContain('TOP_SECRET_SENTINEL');
      expect((error as ConfigError).cause).toBeUndefined();
    }

    await writeFile(path.join(tempRoot, CONFIG_FILENAME), JSON.stringify({ version: 9 }), 'utf8');
    await expect(loadRepositoryConfig({ targetPath: tempRoot })).rejects.toMatchObject({
      code: 'UNSUPPORTED_CONFIG_VERSION',
    });
  });

  it('rejects out-of-root paths, root directory path, and sensitive filenames', async () => {
    const outsideDir = await mkdtemp(path.join(tmpdir(), 'initscope-outside-'));
    const outsideFile = path.join(outsideDir, 'outside.json');
    await writeFile(outsideFile, JSON.stringify({ version: 1 }), 'utf8');

    try {
      await expect(
        loadRepositoryConfig({ targetPath: tempRoot, configPath: '../outside.json' }),
      ).rejects.toMatchObject({ code: 'CONFIG_PATH_OUTSIDE_ROOT' });

      await expect(
        loadRepositoryConfig({ targetPath: tempRoot, configPath: outsideFile }),
      ).rejects.toMatchObject({ code: 'CONFIG_PATH_OUTSIDE_ROOT' });

      await expect(
        loadRepositoryConfig({ targetPath: tempRoot, configPath: '.' }),
      ).rejects.toMatchObject({ code: 'INVALID_CONFIG_PATH' });

      await expect(
        loadRepositoryConfig({ targetPath: tempRoot, configPath: '.env' }),
      ).rejects.toMatchObject({ code: 'SENSITIVE_CONFIG_PATH' });

      await expect(
        loadRepositoryConfig({ targetPath: tempRoot, configPath: 'secrets.json' }),
      ).rejects.toMatchObject({ code: 'SENSITIVE_CONFIG_PATH' });

      await expect(
        loadRepositoryConfig({ targetPath: tempRoot, configPath: '.env.' }),
      ).rejects.toMatchObject({ code: 'SENSITIVE_CONFIG_PATH' });

      await expect(
        loadRepositoryConfig({ targetPath: tempRoot, configPath: 'secrets.json ' }),
      ).rejects.toMatchObject({ code: 'SENSITIVE_CONFIG_PATH' });

      await expect(
        loadRepositoryConfig({ targetPath: tempRoot, configPath: 'secrets.json::$DATA' }),
      ).rejects.toMatchObject({ code: 'SENSITIVE_CONFIG_PATH' });

      await expect(
        loadRepositoryConfig({
          targetPath: tempRoot,
          configPath: tempRoot.toLowerCase(),
          caseInsensitive: true,
        }),
      ).rejects.toMatchObject({ code: 'INVALID_CONFIG_PATH' });
    } finally {
      await rm(outsideDir, { recursive: true, force: true });
    }
  });

  it('rejects oversized config files, unreadable files, ambiguous case matches, and symlinks', async () => {
    await writeFile(
      path.join(tempRoot, CONFIG_FILENAME),
      JSON.stringify({ version: 1, scan: { exclude: ['a'.repeat(120)] } }),
      'utf8',
    );
    await expect(
      loadRepositoryConfig({ targetPath: tempRoot, maxFileSizeBytes: 64 }),
    ).rejects.toMatchObject({ code: 'CONFIG_TOO_LARGE' });

    const root = path.resolve(tempRoot);
    const ambiguousFs: DiscoveryFsAdapter = {
      ...defaultDiscoveryFs,
      readdir: async () => [
        makeDirent('initscope.config.json', 'file'),
        makeDirent('InitScope.Config.JSON', 'file'),
      ],
    };
    await expect(
      loadRepositoryConfig({ targetPath: root, fs: ambiguousFs, caseInsensitive: true }),
    ).rejects.toMatchObject({ code: 'AMBIGUOUS_CONFIG' });

    const symlinkFs: DiscoveryFsAdapter = {
      ...defaultDiscoveryFs,
      readdir: async () => [makeDirent(CONFIG_FILENAME, 'symlink')],
    };
    await expect(loadRepositoryConfig({ targetPath: root, fs: symlinkFs })).rejects.toMatchObject({
      code: 'SYMLINK_NOT_ALLOWED',
    });

    const explicitSymlinkFs: DiscoveryFsAdapter = {
      ...defaultDiscoveryFs,
      lstat: async () => ({
        isDirectory: () => false,
        isFile: () => false,
        isSymbolicLink: () => true,
        size: 0,
      }),
    };
    await expect(
      loadRepositoryConfig({
        targetPath: root,
        configPath: CONFIG_FILENAME,
        fs: explicitSymlinkFs,
      }),
    ).rejects.toMatchObject({ code: 'SYMLINK_NOT_ALLOWED' });

    const autoDirFs: DiscoveryFsAdapter = {
      ...defaultDiscoveryFs,
      readdir: async () => [makeDirent(CONFIG_FILENAME, 'dir')],
    };
    await expect(loadRepositoryConfig({ targetPath: root, fs: autoDirFs })).rejects.toMatchObject({
      code: 'INVALID_CONFIG_PATH',
    });

    const subDir = path.join(root, 'sub-as-config');
    await mkdir(subDir);
    await expect(
      loadRepositoryConfig({ targetPath: root, configPath: 'sub-as-config' }),
    ).rejects.toMatchObject({ code: 'INVALID_CONFIG_PATH' });

    const deniedFs: DiscoveryFsAdapter = {
      ...defaultDiscoveryFs,
      lstat: async () => {
        throw Object.assign(new Error('Permission denied'), { code: 'EACCES' });
      },
    };
    await expect(
      loadRepositoryConfig({
        targetPath: root,
        configPath: CONFIG_FILENAME,
        fs: deniedFs,
      }),
    ).rejects.toMatchObject({ code: 'CONFIG_UNREADABLE' });

    const canonicalRoot = await realpath(tempRoot);
    const escapeFs: DiscoveryFsAdapter = {
      ...defaultDiscoveryFs,
      realpath: async (p) => {
        if (p.toLowerCase() === path.join(canonicalRoot, CONFIG_FILENAME).toLowerCase()) {
          return path.resolve(canonicalRoot, '..', 'escaped.json');
        }
        return defaultDiscoveryFs.realpath(p);
      },
    };
    await expect(
      loadRepositoryConfig({
        targetPath: root,
        configPath: CONFIG_FILENAME,
        fs: escapeFs,
      }),
    ).rejects.toMatchObject({ code: 'CONFIG_PATH_OUTSIDE_ROOT' });

    // Synthetic Windows 8.3 short-path alias (e.g. RUNNER~1 -> runneradmin) resolving inside root
    const shortParent = path.resolve(canonicalRoot, '..', 'SHORT~1');
    const shortConfigFile = path.join(shortParent, 'sub', CONFIG_FILENAME);
    await writeFile(
      path.join(canonicalRoot, CONFIG_FILENAME),
      JSON.stringify({ version: 1, profile: 'generic' }),
      'utf8',
    );
    const shortPathFs: DiscoveryFsAdapter = {
      ...defaultDiscoveryFs,
      realpath: async (p) => {
        if (p.toLowerCase() === path.join(shortParent, 'sub').toLowerCase()) {
          return canonicalRoot;
        }
        return defaultDiscoveryFs.realpath(p);
      },
    };
    const shortResolved = await loadRepositoryConfig({
      targetPath: root,
      configPath: shortConfigFile,
      fs: shortPathFs,
    });
    expect(shortResolved.source).toBe('explicit');
    expect(shortResolved.configFile).toBe(CONFIG_FILENAME);
    expect(shortResolved.config.profile).toBe('generic');

    expect(MAX_CONFIG_FILE_SIZE_BYTES).toBe(65_536);
  });

  it('produces identical deterministic output across repeated loads', async () => {
    await writeFile(
      path.join(tempRoot, CONFIG_FILENAME),
      JSON.stringify({
        version: 1,
        profile: 'node',
        scan: { exclude: ['tmp/**', 'generated/**'] },
        environment: { required: ['Z_VAR', 'A_VAR'] },
      }),
      'utf8',
    );

    const first = await loadRepositoryConfig({ targetPath: tempRoot });
    const second = await loadRepositoryConfig({ targetPath: tempRoot });
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
  });
});
