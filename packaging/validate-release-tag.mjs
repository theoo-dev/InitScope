import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ALPHA_VERSION_PATTERN, COMMIT_SHA_PATTERN } from './manifest.mjs';

export function parseAlphaReleaseTag(tagName) {
  if (typeof tagName !== 'string' || !tagName.startsWith('v')) {
    throw new Error(`Release tag must start with 'v' (got '${String(tagName)}').`);
  }
  const version = tagName.slice(1);
  if (!ALPHA_VERSION_PATTERN.test(version)) {
    throw new Error(
      `Release tag '${tagName}' is not an eligible alpha prerelease tag (expected vMAJOR.MINOR.PATCH-alpha or vMAJOR.MINOR.PATCH-alpha.N).`,
    );
  }
  return version;
}

export function validateReleaseTag({
  tagName,
  packageVersion,
  commitSha,
  isAncestorOfMain,
  embeddedVersion,
  cliVersionOutput,
}) {
  const version = parseAlphaReleaseTag(tagName);
  if (typeof packageVersion !== 'string' || packageVersion !== version) {
    throw new Error(
      `Release tag version (${version}) does not match package.json version (${String(packageVersion)}).`,
    );
  }
  if (typeof commitSha !== 'string' || !COMMIT_SHA_PATTERN.test(commitSha)) {
    throw new Error(
      `Invalid commit SHA (expected 40-char SHA-1 or 64-char SHA-256 lowercase hex): ${String(commitSha)}`,
    );
  }
  if (isAncestorOfMain !== true) {
    throw new Error(`Commit ${commitSha} is not an ancestor of the approved main branch.`);
  }
  if (embeddedVersion !== undefined && embeddedVersion !== version) {
    throw new Error(
      `Portable bundle app/package.json version (${embeddedVersion}) does not match release tag version (${version}).`,
    );
  }
  if (cliVersionOutput !== undefined && cliVersionOutput.trim() !== version) {
    throw new Error(
      `Portable initscope --version output ('${cliVersionOutput.trim()}') does not match release tag version (${version}).`,
    );
  }
  return { tagName, version, channel: 'alpha', commitSha };
}

function checkAncestorOfMain(commitSha, mainRef, cwd) {
  const result = spawnSync('git', ['merge-base', '--is-ancestor', commitSha, mainRef], {
    cwd,
    encoding: 'utf8',
  });
  return result.status === 0;
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    const next = argv[i + 1];
    if (token === '--tag' && next !== undefined) {
      args.tagName = next;
      i += 1;
    } else if (token === '--commit' && next !== undefined) {
      args.commitSha = next;
      i += 1;
    } else if (token === '--main-ref' && next !== undefined) {
      args.mainRef = next;
      i += 1;
    } else if (token === '--package-json' && next !== undefined) {
      args.packageJsonPath = next;
      i += 1;
    } else if (token === '--portable-dir' && next !== undefined) {
      args.portableDir = next;
      i += 1;
    } else {
      throw new Error(`Unknown or incomplete argument: ${token}`);
    }
  }
  return args;
}

const isDirectRun =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  try {
    const parsed = parseArgs(process.argv.slice(2));
    const tagName = parsed.tagName ?? process.env.GITHUB_REF_NAME;
    const commitSha = parsed.commitSha ?? process.env.GITHUB_SHA;
    const mainRef = parsed.mainRef ?? 'origin/main';

    // Validate untrusted tag and commit inputs before touching disk or spawning subprocesses.
    parseAlphaReleaseTag(tagName);
    if (typeof commitSha !== 'string' || !COMMIT_SHA_PATTERN.test(commitSha)) {
      throw new Error(
        `Invalid commit SHA (expected 40-char SHA-1 or 64-char SHA-256 lowercase hex): ${String(commitSha)}`,
      );
    }

    const packageJsonPath = path.resolve(parsed.packageJsonPath ?? 'package.json');
    const pkg = JSON.parse(readFileSync(packageJsonPath, 'utf8'));

    let embeddedVersion;
    let cliVersionOutput;
    if (parsed.portableDir !== undefined) {
      const appPkgPath = path.join(parsed.portableDir, 'app', 'package.json');
      const appPkg = JSON.parse(readFileSync(appPkgPath, 'utf8'));
      embeddedVersion = String(appPkg.version);

      const nodeExe = path.join(parsed.portableDir, 'runtime', 'node.exe');
      const entryPath = path.join(parsed.portableDir, 'app', 'initscope.cjs');
      const run = spawnSync(nodeExe, [entryPath, '--version'], { encoding: 'utf8' });
      if (run.status !== 0) {
        const detail = run.error ? run.error.message : (run.stderr ?? '').trim();
        throw new Error(`Portable initscope --version failed (exit ${run.status}): ${detail}`);
      }
      cliVersionOutput = run.stdout;
    }

    const isAncestorOfMain = checkAncestorOfMain(commitSha, mainRef, process.cwd());
    const result = validateReleaseTag({
      tagName,
      packageVersion: String(pkg.version),
      commitSha,
      isAncestorOfMain,
      embeddedVersion,
      cliVersionOutput,
    });
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
