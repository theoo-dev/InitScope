import { readFileSync } from 'node:fs';
import path from 'node:path';

export type RuntimeAssetKey =
  'package.json' | 'schemas/config.schema.json' | 'schemas/report.schema.json';

export interface SeaModuleLike {
  isSea(): boolean;
  getAsset(key: string, encoding: 'utf8'): string;
}

export interface RuntimeAssetOptions {
  readonly sea?: SeaModuleLike;
  readonly portableAppDir?: string;
  readonly execPath?: string;
  readonly readFile?: (target: URL | string, encoding: 'utf8') => string;
}

interface ProcessWithBuiltinModule {
  readonly execPath?: string;
  getBuiltinModule?: (id: string) => unknown;
}

let configuredPortableAppDir: string | undefined;

export function setPortableAppDirectory(directory: string | undefined): void {
  if (directory === undefined || directory.trim().length === 0) {
    configuredPortableAppDir = undefined;
    return;
  }
  configuredPortableAppDir = path.resolve(directory);
}

export function getPortableAppDirectory(): string | undefined {
  return configuredPortableAppDir;
}

export function getSeaModule(
  processLike: ProcessWithBuiltinModule = process as ProcessWithBuiltinModule,
): SeaModuleLike | undefined {
  if (typeof processLike.getBuiltinModule !== 'function') {
    return undefined;
  }

  const candidate = processLike.getBuiltinModule('node:sea');
  if (typeof candidate !== 'object' || candidate === null) {
    return undefined;
  }

  const maybeSea = candidate as Partial<SeaModuleLike>;
  if (typeof maybeSea.isSea !== 'function' || typeof maybeSea.getAsset !== 'function') {
    return undefined;
  }

  return maybeSea as SeaModuleLike;
}

export function readRuntimeTextAsset(
  assetKey: RuntimeAssetKey,
  fallbackUrl: URL,
  options: RuntimeAssetOptions = {},
): string {
  const sea = options.sea ?? getSeaModule();
  if (sea !== undefined && sea.isSea()) {
    return sea.getAsset(assetKey, 'utf8');
  }

  const readFile = options.readFile ?? readFileSync;
  const portableAppDir = options.portableAppDir ?? configuredPortableAppDir;
  if (portableAppDir !== undefined) {
    return readFile(path.join(portableAppDir, assetKey), 'utf8');
  }

  return readFile(fallbackUrl, 'utf8');
}

export function resolveRuntimeInstallRoots(
  fallbackDir: string,
  options: Pick<RuntimeAssetOptions, 'sea' | 'portableAppDir' | 'execPath'> = {},
): string[] {
  const sea = options.sea ?? getSeaModule();
  if (sea !== undefined && sea.isSea()) {
    const execPath = options.execPath ?? process.execPath;
    return [path.resolve(path.dirname(execPath))];
  }

  const portableAppDir = options.portableAppDir ?? configuredPortableAppDir;
  if (portableAppDir !== undefined) {
    const resolvedAppDir = path.resolve(portableAppDir);
    const parentDir = path.resolve(resolvedAppDir, '..');
    const roots = [resolvedAppDir];
    if (parentDir !== resolvedAppDir) {
      roots.push(parentDir);
    }
    return roots;
  }

  return [path.resolve(fallbackDir)];
}
