import { constants } from 'node:fs';
import { open, unlink } from 'node:fs/promises';
import path from 'node:path';

import {
  DiscoveryError,
  defaultDiscoveryFs,
  getNodeErrorCode,
  isPathWithinRoot,
  resolveRepositoryRoot,
  type DiscoveryFsAdapter,
} from '../core/discovery/index.js';
import {
  CONFIG_FILENAME,
  ConfigError,
  SUPPORTED_CONFIG_VERSION,
  type RawRepositoryConfig,
} from './types.js';

export interface StarterConfigWriteHandle {
  writeFile(content: string, encoding: 'utf8'): Promise<void>;
  close(): Promise<void>;
}

/**
 * Narrowly scoped injectable filesystem adapter for starter configuration creation.
 * Keeps `DiscoveryFsAdapter` strictly read-only while letting tests inject write,
 * close, and cleanup failures deterministically.
 */
export interface StarterConfigFsAdapter {
  readonly discoveryFs: DiscoveryFsAdapter;
  readonly openExclusive: (
    targetPath: string,
    flags: number,
    mode: number,
  ) => Promise<StarterConfigWriteHandle>;
  readonly unlink: (targetPath: string) => Promise<void>;
}

export const defaultStarterConfigFs: StarterConfigFsAdapter = {
  discoveryFs: defaultDiscoveryFs,
  openExclusive: async (targetPath, flags, mode) => {
    const handle = await open(targetPath, flags, mode);
    return {
      writeFile: (content, encoding) => handle.writeFile(content, encoding),
      close: () => handle.close(),
    };
  },
  unlink: (targetPath) => unlink(targetPath),
};

export interface WriteStarterConfigOptions {
  readonly cwd?: string;
  readonly caseInsensitive?: boolean;
  readonly fs?: StarterConfigFsAdapter;
}

export interface WriteStarterConfigResult {
  readonly configFile: string;
  readonly targetDirectory: string;
}

/**
 * Creates a minimal, safe, schema-valid starter `initscope.config.json` object.
 * Contains no secrets and no deferred Docker/HTML options.
 */
export function createStarterConfigTemplate(): RawRepositoryConfig {
  return {
    version: SUPPORTED_CONFIG_VERSION,
    profile: 'auto',
    scan: {
      exclude: [],
    },
    checks: {
      environmentConsistency: true,
      documentationConsistency: true,
      configurationCrossValidation: true,
    },
    environment: {
      required: [],
    },
    failurePolicy: {
      failOn: 'error',
    },
  };
}

export function serializeStarterConfigTemplate(): string {
  return `${JSON.stringify(createStarterConfigTemplate(), null, 2)}\n`;
}

/**
 * Writes a starter `initscope.config.json` file into the target directory without
 * overwriting an existing file (including case variants on Windows).
 */
export async function writeStarterConfigFile(
  targetDirectory: string,
  options: WriteStarterConfigOptions = {},
): Promise<WriteStarterConfigResult> {
  const caseInsensitive = options.caseInsensitive ?? process.platform === 'win32';
  const fsAdapter = options.fs ?? defaultStarterConfigFs;

  let canonicalRoot: string;
  try {
    canonicalRoot = await resolveRepositoryRoot(targetDirectory, {
      cwd: options.cwd,
      fs: fsAdapter.discoveryFs,
    });
  } catch (error) {
    if (error instanceof DiscoveryError) {
      throw new ConfigError('INVALID_CONFIG_PATH', error.message, {
        hint: 'Provide a valid, readable repository directory.',
        cause: error,
      });
    }
    throw error;
  }

  let existingEntries;
  try {
    existingEntries = await fsAdapter.discoveryFs.readdir(canonicalRoot);
  } catch (error) {
    throw new ConfigError(
      'CONFIG_UNREADABLE',
      `Unable to inspect target directory for existing "${CONFIG_FILENAME}".`,
      {
        hint: 'Check read permissions for the target directory.',
        cause: error,
      },
    );
  }

  const existingMatch = existingEntries.find((entry) =>
    caseInsensitive
      ? entry.name.toLowerCase() === CONFIG_FILENAME.toLowerCase()
      : entry.name === CONFIG_FILENAME,
  );
  if (existingMatch !== undefined) {
    throw new ConfigError(
      'CONFIG_ALREADY_EXISTS',
      `Configuration file "${existingMatch.name}" already exists in the target directory.`,
      {
        hint: 'Remove or rename the existing file if you want to generate a new starter template.',
      },
    );
  }

  const targetFile = path.join(canonicalRoot, CONFIG_FILENAME);
  if (!isPathWithinRoot(canonicalRoot, targetFile)) {
    throw new ConfigError(
      'CONFIG_PATH_OUTSIDE_ROOT',
      'Resolved starter configuration path escapes the target repository root.',
      {
        hint: 'Provide a valid target repository directory.',
      },
    );
  }

  const content = serializeStarterConfigTemplate();

  let handle: StarterConfigWriteHandle;
  try {
    handle = await fsAdapter.openExclusive(
      targetFile,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
      0o644,
    );
  } catch (error) {
    const code = getNodeErrorCode(error);
    if (code === 'EEXIST') {
      throw new ConfigError(
        'CONFIG_ALREADY_EXISTS',
        `Configuration file "${CONFIG_FILENAME}" already exists in the target directory.`,
        {
          hint: 'Remove or rename the existing file if you want to generate a new starter template.',
          cause: error,
        },
      );
    }
    throw new ConfigError(
      'CONFIG_UNREADABLE',
      `Unable to create "${CONFIG_FILENAME}" in the target directory.`,
      {
        hint: 'Check write permissions for the target directory.',
        cause: error,
      },
    );
  }

  let writeFailed = false;
  try {
    await handle.writeFile(content, 'utf8');
  } catch (error) {
    writeFailed = true;
    throw new ConfigError('CONFIG_UNREADABLE', `Failed while writing "${CONFIG_FILENAME}".`, {
      hint: 'Inspect the target directory and check available disk space and permissions.',
      cause: error,
    });
  } finally {
    try {
      await handle.close();
    } catch {
      // Closing must not mask the original error or success result.
    }
    if (writeFailed) {
      try {
        await fsAdapter.unlink(targetFile);
      } catch {
        // Best-effort cleanup of a partial file must not mask the write failure.
      }
    }
  }

  return {
    configFile: CONFIG_FILENAME,
    targetDirectory: canonicalRoot,
  };
}
