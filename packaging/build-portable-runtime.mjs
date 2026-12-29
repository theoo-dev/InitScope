import { copyFileSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PORTABLE_BUILD_ROOT, REPO_ROOT, buildPortableBundle } from './build-bundle.mjs';
import { writeDeterministicZip } from './zip-utils.mjs';

export const PORTABLE_RUNTIME_DIR = path.join(PORTABLE_BUILD_ROOT, 'portable-runtime');

function directorySizeBytes(entries) {
  let total = 0;
  for (const entry of entries) {
    total += statSync(entry.filePath).size;
  }
  return total;
}

/**
 * Option B prototype: Self-contained portable Node.js runtime directory + deterministic ZIP.
 */
export async function buildPortableRuntimePrototype(options = {}) {
  const outputDir = path.resolve(options.outputDir ?? PORTABLE_RUNTIME_DIR);
  const packageDir = path.join(outputDir, 'initscope-win-x64');
  const runtimeDir = path.join(packageDir, 'runtime');
  const appDir = path.join(packageDir, 'app');
  const zipPath = path.join(outputDir, 'initscope-win-x64.zip');

  rmSync(outputDir, { recursive: true, force: true });
  mkdirSync(runtimeDir, { recursive: true });
  mkdirSync(appDir, { recursive: true });

  const startMs = Date.now();
  const bundle = await buildPortableBundle({ outputDir: appDir });

  const nodeExeDest = path.join(runtimeDir, 'node.exe');
  copyFileSync(process.execPath, nodeExeDest);

  const cmdShimPath = path.join(packageDir, 'initscope.cmd');
  writeFileSync(
    cmdShimPath,
    '@echo off\r\n"%~dp0runtime\\node.exe" "%~dp0app\\initscope.cjs" %*\r\n',
  );

  const licensePath = path.join(packageDir, 'LICENSE');
  copyFileSync(path.join(REPO_ROOT, 'LICENSE'), licensePath);

  const entries = [
    { entryName: 'LICENSE', filePath: licensePath },
    { entryName: 'initscope.cmd', filePath: cmdShimPath },
    { entryName: 'runtime/node.exe', filePath: nodeExeDest },
    { entryName: 'app/initscope.cjs', filePath: bundle.bundlePath },
    { entryName: 'app/package.json', filePath: bundle.runtimePackageJsonPath },
    { entryName: 'app/schemas/report.schema.json', filePath: bundle.reportSchemaPath },
    { entryName: 'app/schemas/config.schema.json', filePath: bundle.configSchemaPath },
  ];

  const zipResult = writeDeterministicZip(entries, zipPath);
  const buildDurationMs = Date.now() - startMs;

  return {
    strategy: 'portable-runtime',
    outputDir,
    packageDir,
    nodeExePath: nodeExeDest,
    appEntryPath: bundle.bundlePath,
    cmdShimPath,
    zipPath: zipResult.outputZipPath,
    unpackedSizeBytes: directorySizeBytes(entries),
    zipSizeBytes: zipResult.byteSize,
    entryCount: entries.length,
    buildDurationMs,
    nodeVersion: process.versions.node,
    version: bundle.version,
  };
}

const isDirectRun =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  buildPortableRuntimePrototype()
    .then((result) => {
      console.log(
        `Built Option B (Portable Runtime): ${result.zipPath} (unpacked ${result.unpackedSizeBytes} bytes, zip ${result.zipSizeBytes} bytes, ${result.buildDurationMs} ms)`,
      );
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}
