import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PORTABLE_BUILD_ROOT = path.join(REPO_ROOT, '.portable-build');
export const BUNDLE_DIR = path.join(PORTABLE_BUILD_ROOT, 'bundle');

export async function buildPortableBundle(options = {}) {
  const outputDir = path.resolve(options.outputDir ?? BUNDLE_DIR);
  const bundlePath = path.join(outputDir, 'initscope.cjs');
  const schemasDir = path.join(outputDir, 'schemas');

  rmSync(outputDir, { recursive: true, force: true });
  mkdirSync(schemasDir, { recursive: true });

  const pkgRaw = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const runtimePackageMetadata = {
    name: pkgRaw.name,
    version: pkgRaw.version,
    license: pkgRaw.license,
  };

  await build({
    entryPoints: [path.join(REPO_ROOT, 'packaging', 'entry.ts')],
    outfile: bundlePath,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node24',
    minify: false,
    sourcemap: false,
    legalComments: 'none',
    treeShaking: true,
    banner: {
      js: 'const __initscopeBundleUrl = require("node:url").pathToFileURL(__filename).href;',
    },
    define: {
      'import.meta.url': '__initscopeBundleUrl',
    },
  });

  const runtimePackageJsonPath = path.join(outputDir, 'package.json');
  writeFileSync(runtimePackageJsonPath, `${JSON.stringify(runtimePackageMetadata, null, 2)}\n`);

  const reportSchemaPath = path.join(schemasDir, 'report.schema.json');
  const configSchemaPath = path.join(schemasDir, 'config.schema.json');
  copyFileSync(path.join(REPO_ROOT, 'schemas', 'report.schema.json'), reportSchemaPath);
  copyFileSync(path.join(REPO_ROOT, 'schemas', 'config.schema.json'), configSchemaPath);

  return {
    outputDir,
    bundlePath,
    runtimePackageJsonPath,
    reportSchemaPath,
    configSchemaPath,
    version: String(pkgRaw.version),
  };
}

const isDirectRun =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  buildPortableBundle()
    .then((result) => {
      console.log(`Built portable bundle at ${result.bundlePath}`);
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}
