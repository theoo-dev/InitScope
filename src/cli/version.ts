import { readRuntimeTextAsset } from '../runtime/assets.js';
import { CliError } from './errors.js';

const PACKAGE_JSON_URL = new URL('../../package.json', import.meta.url);

export function readPackageVersion(): string {
  let raw: string;
  try {
    raw = readRuntimeTextAsset('package.json', PACKAGE_JSON_URL);
  } catch (error) {
    throw new CliError('INTERNAL_ERROR', 'Unable to read package metadata.', {
      cause: error,
    });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new CliError('INTERNAL_ERROR', 'Unable to parse package metadata.', {
      cause: error,
    });
  }

  if (typeof parsed === 'object' && parsed !== null && 'version' in parsed) {
    const { version } = parsed as { version: unknown };
    if (typeof version === 'string' && version.trim().length > 0) {
      return version;
    }
  }

  throw new CliError('INTERNAL_ERROR', 'Package version metadata is missing or invalid.');
}
