import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PORTABLE_BUILD_ROOT, buildPortableBundle } from './build-bundle.mjs';

export const SEA_OUTPUT_DIR = path.join(PORTABLE_BUILD_ROOT, 'sea');

export function supportsNativeBuildSea(nodeVersion = process.versions.node) {
  const [majorStr, minorStr] = nodeVersion.split('.');
  const major = Number(majorStr);
  const minor = Number(minorStr);
  return major > 25 || (major === 25 && minor >= 5);
}

/**
 * Option A prototype: Node.js Single Executable Application built with native `--build-sea`.
 */
export async function buildSeaPrototype(options = {}) {
  if (!supportsNativeBuildSea()) {
    throw new Error(
      `Option A (node --build-sea) requires Node.js >= 25.5.0; current runtime is v${process.versions.node}.`,
    );
  }

  const outputDir = path.resolve(options.outputDir ?? SEA_OUTPUT_DIR);
  const bundleDir = path.join(outputDir, '_bundle');
  const seaConfigPath = path.join(outputDir, 'sea-config.json');
  const exePath = path.join(outputDir, 'initscope.exe');

  rmSync(outputDir, { recursive: true, force: true });
  mkdirSync(outputDir, { recursive: true });

  const bundle = await buildPortableBundle({ outputDir: bundleDir });

  const seaConfig = {
    main: bundle.bundlePath,
    output: exePath,
    disableExperimentalSEAWarning: true,
    useSnapshot: false,
    useCodeCache: false,
    execArgvExtension: 'none',
    assets: {
      'package.json': bundle.runtimePackageJsonPath,
      'schemas/report.schema.json': bundle.reportSchemaPath,
      'schemas/config.schema.json': bundle.configSchemaPath,
    },
  };

  writeFileSync(seaConfigPath, `${JSON.stringify(seaConfig, null, 2)}\n`);

  const startMs = Date.now();
  execFileSync(process.execPath, ['--build-sea', seaConfigPath], {
    cwd: outputDir,
    stdio: 'pipe',
  });
  const buildDurationMs = Date.now() - startMs;

  if (!existsSync(exePath)) {
    throw new Error(`Expected SEA executable was not created at ${exePath}.`);
  }

  return {
    strategy: 'node-sea',
    outputDir,
    exePath,
    seaConfigPath,
    sizeBytes: statSync(exePath).size,
    buildDurationMs,
    nodeVersion: process.versions.node,
    version: bundle.version,
  };
}

const isDirectRun =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  buildSeaPrototype()
    .then((result) => {
      console.log(
        `Built Option A (Node SEA): ${result.exePath} (${result.sizeBytes} bytes, ${result.buildDurationMs} ms)`,
      );
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}
