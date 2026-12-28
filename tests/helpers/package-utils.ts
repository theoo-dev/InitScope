import { existsSync } from 'node:fs';
import path from 'node:path';
import { expect } from 'vitest';

export interface NpmPackFileEntry {
  readonly path: string;
}

export interface NpmPackOutput {
  readonly name: string;
  readonly version: string;
  readonly filename: string;
  readonly files: readonly NpmPackFileEntry[];
}

export const REQUIRED_TARBALL_FILES = [
  'package.json',
  'README.md',
  'LICENSE',
  'dist/cli/bin.js',
  'dist/index.js',
  'dist/index.d.ts',
  'schemas/report.schema.json',
  'schemas/config.schema.json',
] as const;

export const FORBIDDEN_TARBALL_PATTERNS = [
  /^src\//,
  /^tests\//,
  /^\.github\//,
  /^docs\//,
  /^examples\//,
  /^coverage\//,
  /^node_modules\//,
  /^AGENTS\.md$/i,
  /^\.env/i,
  /tsconfig/i,
  /eslint/i,
  /prettier/i,
  /vitest/i,
  /\.map$/,
  /\.tgz$/,
] as const;

export function getNpmInvocation(args: readonly string[]): { command: string; args: string[] } {
  const npmExecPath = process.env['npm_execpath'];
  if (npmExecPath !== undefined && npmExecPath.endsWith('.js') && existsSync(npmExecPath)) {
    return { command: process.execPath, args: [npmExecPath, ...args] };
  }
  const siblingCli = path.join(
    path.dirname(process.execPath),
    'node_modules',
    'npm',
    'bin',
    'npm-cli.js',
  );
  if (existsSync(siblingCli)) {
    return { command: process.execPath, args: [siblingCli, ...args] };
  }
  return process.platform === 'win32'
    ? { command: 'cmd.exe', args: ['/d', '/s', '/c', 'npm', ...args] }
    : { command: 'npm', args: [...args] };
}

export function assertTarballContents(
  packInfo: NpmPackOutput,
  expectedName: string,
  expectedVersion: string,
): void {
  expect(packInfo.name).toBe(expectedName);
  expect(packInfo.version).toBe(expectedVersion);

  const packedPaths = packInfo.files.map((entry) => entry.path.replaceAll('\\', '/'));

  for (const required of REQUIRED_TARBALL_FILES) {
    expect(packedPaths, `Tarball missing ${required}`).toContain(required);
  }

  for (const filePath of packedPaths) {
    for (const pattern of FORBIDDEN_TARBALL_PATTERNS) {
      expect(filePath, `Unexpected dev/non-runtime file in tarball: ${filePath}`).not.toMatch(
        pattern,
      );
    }
  }
}

/**
 * Checks that none of the supplied local absolute paths appear in raw,
 * JSON-escaped (`C:\\...`), or POSIX-normalized (`C:/...`) form.
 */
export function assertNoLocalPathLeak(output: string, localPaths: readonly string[]): void {
  for (const localPath of localPaths) {
    const jsonEscaped = JSON.stringify(localPath).slice(1, -1);
    const posixForm = localPath.replaceAll('\\', '/');
    expect(output).not.toContain(localPath);
    expect(output).not.toContain(jsonEscaped);
    expect(output).not.toContain(posixForm);
  }
}
