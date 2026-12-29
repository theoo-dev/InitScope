import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

import { buildPortableRuntimePrototype } from './build-portable-runtime.mjs';
import { buildSeaPrototype, supportsNativeBuildSea } from './build-sea.mjs';

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function getAuthenticodeStatus(exePath) {
  const result = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `(Get-AuthenticodeSignature -LiteralPath '${exePath.replaceAll("'", "''")}').Status.ToString()`,
    ],
    { encoding: 'utf8', timeout: 15_000 },
  );
  return result.status === 0 ? result.stdout.trim() : `error:${result.status}`;
}

function createMinimalWindowsEnv(localAppDataDir) {
  const sysRoot = process.env.SystemRoot ?? 'C:\\Windows';
  const tempDir = process.env.TEMP ?? tmpdir();
  return {
    SystemRoot: sysRoot,
    ComSpec: path.join(sysRoot, 'System32', 'cmd.exe'),
    PATHEXT: '.COM;.EXE;.BAT;.CMD',
    PATH: `${path.join(sysRoot, 'System32')};${sysRoot}`,
    TEMP: tempDir,
    TMP: tempDir,
    LOCALAPPDATA: localAppDataDir,
    APPDATA: localAppDataDir,
    NO_COLOR: '1',
  };
}

function measureRuns(command, baseArgs, cwd, env, count = 5) {
  const times = [];
  let lastResult;
  for (let i = 0; i < count; i += 1) {
    const start = process.hrtime.bigint();
    lastResult = spawnSync(command, baseArgs, {
      cwd,
      env,
      encoding: 'utf8',
      timeout: 30_000,
    });
    const elapsedMs = Number(process.hrtime.bigint() - start) / 1_000_000;
    times.push(elapsedMs);
  }
  times.sort((a, b) => a - b);
  return {
    minMs: Number(times[0].toFixed(1)),
    medianMs: Number(times[Math.floor(times.length / 2)].toFixed(1)),
    maxMs: Number(times[times.length - 1].toFixed(1)),
    status: lastResult?.status,
    stdout: lastResult?.stdout ?? '',
    stderr: lastResult?.stderr ?? '',
  };
}

function createSampleFixture(rootDir) {
  mkdirSync(path.join(rootDir, 'src'), { recursive: true });
  writeFileSync(
    path.join(rootDir, 'package.json'),
    JSON.stringify(
      {
        name: 'portable-bench-app',
        version: '1.0.0',
        scripts: { build: 'echo ok', test: 'echo ok' },
      },
      null,
      2,
    ),
  );
  writeFileSync(path.join(rootDir, 'package-lock.json'), '{"lockfileVersion":3}\n');
  writeFileSync(path.join(rootDir, 'README.md'), '# Sample\n\nRun `npm run build`.\n');
  writeFileSync(path.join(rootDir, 'src', 'index.js'), 'export const port = process.env.PORT;\n');
  writeFileSync(path.join(rootDir, '.env.example'), 'PORT=3000\n');
}

function checkIsolatedNodeAbsence(env) {
  const nodeCheck = spawnSync('where.exe', ['node'], { env, encoding: 'utf8' });
  const npmCheck = spawnSync('where.exe', ['npm'], { env, encoding: 'utf8' });
  return {
    whereNodeStatus: nodeCheck.status,
    whereNpmStatus: npmCheck.status,
  };
}

function verifyPrototype(label, command, prefixArgs, tempRoot) {
  const unicodeFixture = path.join(tempRoot, `fixture ${label} 日本語`);
  const localAppDataDir = path.join(tempRoot, `appdata ${label}`);
  const exportPath = path.join(tempRoot, `report ${label}.json`);
  createSampleFixture(unicodeFixture);
  mkdirSync(localAppDataDir, { recursive: true });

  const env = createMinimalWindowsEnv(localAppDataDir);
  const isolated = checkIsolatedNodeAbsence(env);

  const versionRun = measureRuns(command, [...prefixArgs, '--version'], unicodeFixture, env, 5);
  const helpRun = measureRuns(command, [...prefixArgs, '--help'], unicodeFixture, env, 5);
  const scanRun = measureRuns(
    command,
    [...prefixArgs, 'scan', '.', '--format', 'json'],
    unicodeFixture,
    env,
    3,
  );

  const exportRun = spawnSync(
    command,
    [...prefixArgs, 'scan', unicodeFixture, '--format', 'json', '--output', exportPath],
    { cwd: tempRoot, env, encoding: 'utf8', timeout: 30_000 },
  );

  const historyRun = spawnSync(command, [...prefixArgs, 'history'], {
    cwd: tempRoot,
    env,
    encoding: 'utf8',
    timeout: 30_000,
  });

  const interactiveNonTty = spawnSync(command, [...prefixArgs, '--interactive'], {
    cwd: tempRoot,
    env,
    encoding: 'utf8',
    timeout: 30_000,
  });

  const badArg = spawnSync(command, [...prefixArgs, 'scan', '--bogus'], {
    cwd: tempRoot,
    env,
    encoding: 'utf8',
    timeout: 30_000,
  });

  let parsedReportValid = false;
  try {
    const parsed = JSON.parse(scanRun.stdout);
    parsedReportValid = parsed.schemaVersion === '1.1' && parsed.source?.kind === 'local';
  } catch {
    // Keep parsedReportValid as false when stdout is not valid JSON.
  }

  const normalizedHistory = historyRun.stdout.replaceAll(/\s+/g, '');
  const expectedHistoryLabel = `fixture${label}日本語`;

  return {
    isolatedNodeAbsent: isolated.whereNodeStatus !== 0 && isolated.whereNpmStatus !== 0,
    version: {
      status: versionRun.status,
      text: versionRun.stdout.trim(),
      stderr: versionRun.stderr.trim(),
      medianMs: versionRun.medianMs,
      minMs: versionRun.minMs,
      maxMs: versionRun.maxMs,
    },
    help: {
      status: helpRun.status,
      medianMs: helpRun.medianMs,
      hasCommands:
        helpRun.stdout.includes('scan') &&
        helpRun.stdout.includes('history') &&
        helpRun.stdout.includes('config'),
    },
    scanJson: {
      status: scanRun.status,
      medianMs: scanRun.medianMs,
      parsedReportValid,
      stderr: scanRun.stderr.trim(),
    },
    exportJson: {
      status: exportRun.status,
      fileExists: existsSync(exportPath),
    },
    history: {
      status: historyRun.status,
      containsFixture: normalizedHistory.includes(expectedHistoryLabel),
    },
    interactiveNonTty: {
      status: interactiveNonTty.status,
      hasCode: interactiveNonTty.stderr.includes('INTERACTIVE_NOT_AVAILABLE'),
    },
    invalidArg: {
      status: badArg.status,
    },
  };
}

async function main() {
  const tempRoot = mkdtempSync(path.join(tmpdir(), 'initscope-bench-'));
  try {
    const results = {
      platform: process.platform,
      arch: process.arch,
      nodeVersion: process.versions.node,
      timestamp: new Date().toISOString(),
    };

    if (supportsNativeBuildSea()) {
      const seaDir1 = path.join(tempRoot, 'sea-build-1');
      const seaDir2 = path.join(tempRoot, 'sea-build-2');
      const b1 = await buildSeaPrototype({ outputDir: seaDir1 });
      const b2 = await buildSeaPrototype({ outputDir: seaDir2 });
      const hash1 = sha256File(b1.exePath);
      const hash2 = sha256File(b2.exePath);

      const exeCopyDir = path.join(tempRoot, 'sea run 日本語');
      mkdirSync(exeCopyDir, { recursive: true });
      const exeCopyPath = path.join(exeCopyDir, 'initscope.exe');
      cpSync(b1.exePath, exeCopyPath);

      const compressedBytes = gzipSync(readFileSync(b1.exePath), { level: 6 }).length;

      results.optionA_nodeSea = {
        buildDurationMs: b1.buildDurationMs,
        sizeBytes: b1.sizeBytes,
        gzipSizeBytes: compressedBytes,
        reproducible: hash1 === hash2,
        authenticodeStatus: getAuthenticodeStatus(exeCopyPath),
        hash1,
        hash2,
        checks: verifyPrototype('sea', exeCopyPath, [], tempRoot),
      };
    }

    const prDir1 = path.join(tempRoot, 'pr-build-1');
    const prDir2 = path.join(tempRoot, 'pr-build-2');
    const p1 = await buildPortableRuntimePrototype({ outputDir: prDir1 });
    const p2 = await buildPortableRuntimePrototype({ outputDir: prDir2 });
    const prHash1 = sha256File(p1.zipPath);
    const prHash2 = sha256File(p2.zipPath);

    const prRunDir = path.join(tempRoot, 'pr run 日本語');
    cpSync(p1.packageDir, prRunDir, { recursive: true });

    results.optionB_portableRuntime = {
      buildDurationMs: p1.buildDurationMs,
      unpackedSizeBytes: p1.unpackedSizeBytes,
      zipSizeBytes: p1.zipSizeBytes,
      entryCount: p1.entryCount,
      reproducible: prHash1 === prHash2,
      nodeExeAuthenticodeStatus: getAuthenticodeStatus(path.join(prRunDir, 'runtime', 'node.exe')),
      hash1: prHash1,
      hash2: prHash2,
      checks: verifyPrototype(
        'portable',
        path.join(prRunDir, 'runtime', 'node.exe'),
        [path.join(prRunDir, 'app', 'initscope.cjs')],
        tempRoot,
      ),
    };

    console.log(JSON.stringify(results, null, 2));
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
