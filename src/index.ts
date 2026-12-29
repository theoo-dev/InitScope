export const SUPPORTED_NODE_MAJORS = [24, 26] as const;

const NODE_RELEASE_VERSION_PATTERN = /^v?(\d+)\.\d+\.\d+$/;

export function isSupportedNodeVersion(version: string): boolean {
  const match = NODE_RELEASE_VERSION_PATTERN.exec(version.trim());
  if (!match?.[1]) {
    return false;
  }

  const major = Number(match[1]);
  return SUPPORTED_NODE_MAJORS.some((supportedMajor) => supportedMajor === major);
}

export * from './core/domain/index.js';
export * from './core/reports/index.js';
export * from './core/discovery/index.js';
export * from './core/fingerprint/index.js';
export * from './parsers/index.js';
export * from './core/environment/index.js';
export * from './core/documentation/index.js';
export * from './core/configuration/index.js';
export * from './config/index.js';
export * from './git/index.js';
export * from './sources/index.js';
export * from './core/scanner/index.js';
export * from './core/history/index.js';
