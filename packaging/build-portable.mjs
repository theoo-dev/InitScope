import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PORTABLE_BUILD_ROOT } from './build-bundle.mjs';
import { buildPortableRuntimePrototype } from './build-portable-runtime.mjs';

export const PORTABLE_OUTPUT_DIR = path.join(PORTABLE_BUILD_ROOT, 'dist');

/**
 * Production portable Windows build entry point.
 *
 * Selected strategy: Option B (self-contained portable Node.js runtime ZIP).
 * See packaging/ADR-001-windows-portable-packaging.md for prototype evidence.
 */
export async function buildPortableArtifact(options = {}) {
  const outputDir = path.resolve(options.outputDir ?? PORTABLE_OUTPUT_DIR);
  return buildPortableRuntimePrototype({ outputDir });
}

const isDirectRun =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  buildPortableArtifact()
    .then((result) => {
      console.log(
        `Built portable Windows artifact (Option B): ${result.zipPath} (${result.zipSizeBytes} bytes, Node v${result.nodeVersion})`,
      );
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}
