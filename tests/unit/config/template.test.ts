import { constants } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  CONFIG_FILENAME,
  ConfigError,
  createStarterConfigTemplate,
  defaultStarterConfigFs,
  serializeStarterConfigTemplate,
  validateRepositoryConfig,
  writeStarterConfigFile,
  type DiscoveryDirentLike,
  type DiscoveryFsAdapter,
  type StarterConfigFsAdapter,
} from '../../../src/index.js';

function makeDirent(name: string, kind: 'file' | 'dir' = 'file'): DiscoveryDirentLike {
  return {
    name,
    isDirectory: () => kind === 'dir',
    isFile: () => kind === 'file',
    isSymbolicLink: () => false,
  };
}

function makeVirtualDiscoveryFs(
  rootPath: string,
  entries: readonly DiscoveryDirentLike[] = [],
  overrides: Partial<DiscoveryFsAdapter> = {},
): DiscoveryFsAdapter {
  const normalizedRoot = path.resolve(rootPath);
  return {
    stat: async () => ({
      isDirectory: () => true,
      isFile: () => false,
      size: 0,
    }),
    lstat: async () => ({
      isDirectory: () => true,
      isFile: () => false,
      isSymbolicLink: () => false,
      size: 0,
    }),
    realpath: async () => normalizedRoot,
    access: async () => undefined,
    readdir: async () => entries,
    open: async () => {
      throw new Error('Unexpected read open in starter config writer test.');
    },
    ...overrides,
  };
}

describe('starter configuration template', () => {
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), 'initscope-config-tpl-'));
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it('produces a deterministic, schema-valid starter JSON template with no secrets or deferred keys', () => {
    const template = createStarterConfigTemplate();
    const validation = validateRepositoryConfig(template);
    expect(validation.valid).toBe(true);

    const serialized = serializeStarterConfigTemplate();
    expect(serialized.endsWith('\n')).toBe(true);
    expect(JSON.parse(serialized)).toEqual(template);
    expect(serialized).not.toMatch(/docker|containerized|html/i);
  });

  it('writes initscope.config.json and refuses to overwrite existing files (including case variants)', async () => {
    const created = await writeStarterConfigFile(tempRoot);
    expect(created.configFile).toBe(CONFIG_FILENAME);

    const diskContent = await readFile(path.join(tempRoot, CONFIG_FILENAME), 'utf8');
    expect(diskContent).toBe(serializeStarterConfigTemplate());

    await expect(writeStarterConfigFile(tempRoot)).rejects.toMatchObject({
      code: 'CONFIG_ALREADY_EXISTS',
    });

    const caseRoot = await mkdtemp(path.join(tmpdir(), 'initscope-config-tpl-case-'));
    try {
      await writeFile(path.join(caseRoot, 'InitScope.Config.JSON'), '{"version":1}\n', 'utf8');
      await expect(
        writeStarterConfigFile(caseRoot, { caseInsensitive: true }),
      ).rejects.toMatchObject({
        code: 'CONFIG_ALREADY_EXISTS',
      });
    } finally {
      await rm(caseRoot, { recursive: true, force: true });
    }
  });

  it('rejects missing or non-directory targets with INVALID_CONFIG_PATH', async () => {
    const missingDir = path.join(tempRoot, 'missing');
    await expect(writeStarterConfigFile(missingDir)).rejects.toMatchObject({
      code: 'INVALID_CONFIG_PATH',
    });

    const filePath = path.join(tempRoot, 'README.md');
    await writeFile(filePath, '# demo\n', 'utf8');
    await expect(writeStarterConfigFile(filePath)).rejects.toMatchObject({
      code: 'INVALID_CONFIG_PATH',
    });
  });

  it('uses injected StarterConfigFsAdapter with exclusive creation flags and handles readdir failures', async () => {
    const virtualRoot = path.resolve(tmpdir(), 'virtual-initscope-tpl');
    const events: string[] = [];
    let observedFlags: number | undefined;
    let observedContent: string | undefined;
    let observedMode: number | undefined;

    const adapter: StarterConfigFsAdapter = {
      discoveryFs: makeVirtualDiscoveryFs(virtualRoot, [makeDirent('README.md')]),
      openExclusive: async (targetPath, flags, mode) => {
        events.push(`open:${path.basename(targetPath)}`);
        observedFlags = flags;
        observedMode = mode;
        return {
          writeFile: async (content, encoding) => {
            events.push(`write:${encoding}`);
            observedContent = content;
          },
          close: async () => {
            events.push('close');
          },
        };
      },
      unlink: async (targetPath) => {
        events.push(`unlink:${path.basename(targetPath)}`);
      },
    };

    const result = await writeStarterConfigFile(virtualRoot, { fs: adapter });
    expect(result).toEqual({
      configFile: CONFIG_FILENAME,
      targetDirectory: virtualRoot,
    });
    expect(observedFlags).toBe(constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY);
    expect(observedMode).toBe(0o644);
    expect(observedContent).toBe(serializeStarterConfigTemplate());
    expect(events).toEqual([`open:${CONFIG_FILENAME}`, 'write:utf8', 'close']);

    const unreadableAdapter: StarterConfigFsAdapter = {
      ...adapter,
      discoveryFs: makeVirtualDiscoveryFs(virtualRoot, [], {
        readdir: async () => {
          throw Object.assign(new Error('Permission denied'), { code: 'EACCES' });
        },
      }),
    };
    await expect(
      writeStarterConfigFile(virtualRoot, { fs: unreadableAdapter }),
    ).rejects.toMatchObject({
      code: 'CONFIG_UNREADABLE',
    });

    expect(typeof defaultStarterConfigFs.openExclusive).toBe('function');
  });

  it('handles case-variant existing file, EEXIST race, and openExclusive creation failure', async () => {
    const virtualRoot = path.resolve(tmpdir(), 'virtual-initscope-tpl-race');
    let openCalled = false;

    const caseAdapter: StarterConfigFsAdapter = {
      discoveryFs: makeVirtualDiscoveryFs(virtualRoot, [makeDirent('INITSCOPE.CONFIG.JSON')]),
      openExclusive: async () => {
        openCalled = true;
        throw new Error('Should not attempt open when case-variant file exists.');
      },
      unlink: async () => undefined,
    };
    await expect(
      writeStarterConfigFile(virtualRoot, { fs: caseAdapter, caseInsensitive: true }),
    ).rejects.toMatchObject({
      code: 'CONFIG_ALREADY_EXISTS',
    });
    expect(openCalled).toBe(false);

    const eexistAdapter: StarterConfigFsAdapter = {
      discoveryFs: makeVirtualDiscoveryFs(virtualRoot, []),
      openExclusive: async () => {
        throw Object.assign(new Error('File exists'), { code: 'EEXIST' });
      },
      unlink: async () => undefined,
    };
    await expect(writeStarterConfigFile(virtualRoot, { fs: eexistAdapter })).rejects.toMatchObject({
      code: 'CONFIG_ALREADY_EXISTS',
    });

    const deniedOpenAdapter: StarterConfigFsAdapter = {
      discoveryFs: makeVirtualDiscoveryFs(virtualRoot, []),
      openExclusive: async () => {
        throw Object.assign(new Error('Access denied'), { code: 'EACCES' });
      },
      unlink: async () => undefined,
    };
    await expect(
      writeStarterConfigFile(virtualRoot, { fs: deniedOpenAdapter }),
    ).rejects.toMatchObject({
      code: 'CONFIG_UNREADABLE',
    });
  });

  it('closes handle, cleans up partial file on write failure, and never masks the original write error', async () => {
    const virtualRoot = path.resolve(tmpdir(), 'virtual-initscope-tpl-cleanup');
    const writeError = Object.assign(new Error('No space left on device'), { code: 'ENOSPC' });
    const events: string[] = [];
    const expectedTarget = path.join(virtualRoot, CONFIG_FILENAME);

    const adapter: StarterConfigFsAdapter = {
      discoveryFs: makeVirtualDiscoveryFs(virtualRoot, []),
      openExclusive: async () => ({
        writeFile: async () => {
          events.push('write');
          throw writeError;
        },
        close: async () => {
          events.push('close');
          throw new Error('close error must not mask write error');
        },
      }),
      unlink: async (targetPath) => {
        events.push(`unlink:${targetPath}`);
        throw new Error('unlink error must not mask write error');
      },
    };

    try {
      await writeStarterConfigFile(virtualRoot, { fs: adapter });
      expect.unreachable('Expected CONFIG_UNREADABLE on write failure');
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as ConfigError).code).toBe('CONFIG_UNREADABLE');
      expect((error as ConfigError).cause).toBe(writeError);
    }
    expect(events).toEqual(['write', 'close', `unlink:${expectedTarget}`]);
  });

  it('ignores close failure after a successful write without unlinking the created file', async () => {
    const virtualRoot = path.resolve(tmpdir(), 'virtual-initscope-tpl-close');
    const events: string[] = [];

    const adapter: StarterConfigFsAdapter = {
      discoveryFs: makeVirtualDiscoveryFs(virtualRoot, []),
      openExclusive: async () => ({
        writeFile: async () => {
          events.push('write');
        },
        close: async () => {
          events.push('close');
          throw new Error('benign close failure');
        },
      }),
      unlink: async () => {
        events.push('unlink');
      },
    };

    const result = await writeStarterConfigFile(virtualRoot, { fs: adapter });
    expect(result).toEqual({
      configFile: CONFIG_FILENAME,
      targetDirectory: virtualRoot,
    });
    expect(events).toEqual(['write', 'close']);
  });
});
