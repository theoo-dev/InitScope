import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import path from 'node:path';

import { CliError } from './errors.js';

export interface PathAccessAdapter {
  readonly stat: (targetPath: string) => Promise<{ isDirectory(): boolean }>;
  readonly access: (targetPath: string, mode: number) => Promise<void>;
}

export interface ValidateTargetDirectoryOptions {
  readonly cwd?: string;
  readonly fsAccess?: PathAccessAdapter;
}

const defaultPathAccess: PathAccessAdapter = {
  stat: (targetPath) => stat(targetPath),
  access: (targetPath, mode) => access(targetPath, mode),
};

function getNodeErrorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }

  return undefined;
}

function mapAccessPermissionError(
  resolvedPath: string,
  error: unknown,
  hint: string,
  fallbackMessage: string,
): CliError {
  const code = getNodeErrorCode(error);
  if (code === 'EACCES' || code === 'EPERM') {
    return new CliError('INACCESSIBLE_PATH', fallbackMessage, { hint, cause: error });
  }

  return new CliError(
    'INACCESSIBLE_PATH',
    `Target directory is not accessible: "${resolvedPath}".`,
    { cause: error },
  );
}

export async function validateTargetDirectory(
  inputPath: string | undefined,
  options: ValidateTargetDirectoryOptions = {},
): Promise<string> {
  const cwd = options.cwd ?? process.cwd();
  const fsAccess = options.fsAccess ?? defaultPathAccess;

  if (inputPath !== undefined) {
    if (inputPath.trim().length === 0 || inputPath.includes('\0')) {
      throw new CliError('INVALID_PATH', `Invalid target path: ${JSON.stringify(inputPath)}.`, {
        hint: 'Provide a valid path to an existing repository directory.',
      });
    }
  }

  const resolvedPath = inputPath === undefined ? path.resolve(cwd) : path.resolve(cwd, inputPath);

  let stats: { isDirectory(): boolean };
  try {
    stats = await fsAccess.stat(resolvedPath);
  } catch (error) {
    const code = getNodeErrorCode(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      throw new CliError('INVALID_PATH', `Target path does not exist: "${resolvedPath}".`, {
        hint: 'Check the path and try again.',
        cause: error,
      });
    }

    if (code === 'EACCES' || code === 'EPERM') {
      throw mapAccessPermissionError(
        resolvedPath,
        error,
        'Check filesystem permissions for the directory.',
        `Target directory is not accessible: "${resolvedPath}".`,
      );
    }

    throw new CliError(
      'INVALID_PATH',
      `Target path is invalid or inaccessible: "${resolvedPath}".`,
      {
        cause: error,
      },
    );
  }

  if (!stats.isDirectory()) {
    throw new CliError('INVALID_PATH', `Target path is not a directory: "${resolvedPath}".`, {
      hint: 'Provide the path to a repository directory.',
    });
  }

  try {
    await fsAccess.access(resolvedPath, constants.R_OK);
  } catch (error) {
    throw mapAccessPermissionError(
      resolvedPath,
      error,
      'Check read permissions for the directory.',
      `Target directory is not readable: "${resolvedPath}".`,
    );
  }

  return resolvedPath;
}
