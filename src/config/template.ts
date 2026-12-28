import { constants } from 'node:fs';
import { open, readdir, unlink } from 'node:fs/promises';
import path from 'node:path';

import {
  DiscoveryError,
  getNodeErrorCode,
  resolveRepositoryRoot,
} from '../core/discovery/index.js';
import {
  CONFIG_FILENAME,
  ConfigError,
  SUPPORTED_CONFIG_VERSION,
  type RawRepositoryConfig,
} from './types.js';

export interface WriteStarterConfigOptions {
  readonly cwd?: string;
  readonly caseInsensitive?: boolean;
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

  let canonicalRoot: string;
  try {
    canonicalRoot = await resolveRepositoryRoot(targetDirectory, { cwd: options.cwd });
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
    existingEntries = await readdir(canonicalRoot, { withFileTypes: true });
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
  const content = serializeStarterConfigTemplate();

  let handle;
  try {
    handle = await open(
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
        await unlink(targetFile);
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
