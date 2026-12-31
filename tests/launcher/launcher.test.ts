import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildPortableArtifact } from '../../packaging/build-portable.mjs';
import {
  createReleaseManifest,
  generateTestSigningKeyPair,
  serializeReleaseManifest,
  signManifestBytes,
} from '../../packaging/manifest.mjs';

interface ShellTarget {
  readonly label: string;
  readonly command: string;
  readonly version: string;
}

interface MockReleaseConfig {
  readonly tagName: string;
  readonly version: string;
  readonly draft?: boolean;
  readonly prerelease?: boolean;
  readonly manifestBytes?: Buffer;
  readonly signatureText?: string;
  readonly artifactName?: string;
  readonly artifactBytes?: Buffer;
  readonly omitArtifact?: boolean;
  readonly artifactStatus?: number;
  readonly artifactRedirectLocation?: string;
}

const LAUNCHER_PATH = path.resolve('launcher/launcher.ps1');
const CONPTY_HELPER_PATH = path.resolve('tests/helpers/conpty-ctrlc.ps1');
const PACKAGE_VERSION = (
  JSON.parse(readFileSync(path.resolve('package.json'), 'utf8')) as { version: string }
).version;
const TEST_COMMIT = '28ebe6d72a52b2870abf82b75a8da56d8b166d9f';
const TEST_COMMIT_SHA256 = '6f8773f7ea3809850dfa3cbddb29a9db0ed2fdc5db8f2a79afd174bf94490b2a';

function detectPowerShells(): ShellTarget[] {
  const shells: ShellTarget[] = [];
  for (const candidate of [
    { label: 'Windows PowerShell 5.1', command: 'powershell.exe' },
    { label: 'PowerShell 7.x', command: 'pwsh.exe' },
  ]) {
    const probe = spawnSync(
      candidate.command,
      ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.ToString()'],
      { encoding: 'utf8', timeout: 10_000 },
    );
    if (probe.status === 0 && probe.stdout.trim().length > 0) {
      shells.push({
        label: `${candidate.label} (${probe.stdout.trim()})`,
        command: candidate.command,
        version: probe.stdout.trim(),
      });
    }
  }
  return shells;
}

function psQuote(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function runPsScript(
  shell: ShellTarget,
  script: string,
  options: {
    readonly cwd?: string;
    readonly stdin?: string;
    readonly timeoutMs?: number;
  } = {},
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(
      shell.command,
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script],
      {
        cwd: options.cwd ?? process.cwd(),
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, options.timeoutMs ?? 60_000);

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });

    if (options.stdin !== undefined) {
      child.stdin.write(options.stdin);
    }
    child.stdin.end();

    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) {
        resolve({ exitCode: 124, stdout, stderr: `Timed out\n${stderr}` });
        return;
      }
      resolve({ exitCode: code ?? 1, stdout, stderr });
    });
  });
}

describe('PowerShell bootstrapper (launcher/launcher.ps1)', () => {
  const shells = detectPowerShells();
  let workRoot: string;
  let realZipPath: string;
  let realZipBytes: Buffer;
  let keyPair: ReturnType<typeof generateTestSigningKeyPair>;
  let wrongKeyPair: ReturnType<typeof generateTestSigningKeyPair>;
  let server: Server;
  let baseUrl: string;
  let fixtureDir: string;
  let warnFixtureDir: string;
  let releasesHandler: () => MockReleaseConfig[];
  let requestCounts: Map<string, number>;

  function buildValidSignedRelease(
    version: string,
    overrides: Partial<MockReleaseConfig> = {},
    signingKey: ReturnType<typeof generateTestSigningKeyPair> = keyPair,
    manifestKeyId = signingKey.keyId,
    commitId = TEST_COMMIT,
  ): MockReleaseConfig {
    const manifest = createReleaseManifest({
      version,
      commit: commitId,
      artifactPath: realZipPath,
      artifactFilename: 'initscope-win-x64.zip',
      kind: 'zip',
      entryRelativePath: 'app/initscope.cjs',
      signingKeyId: manifestKeyId,
    });
    const manifestBytes = Buffer.from(serializeReleaseManifest(manifest), 'utf8');
    const signatureText = signManifestBytes(manifestBytes, signingKey.privateKey);
    return {
      tagName: `v${version}`,
      version,
      draft: false,
      prerelease: true,
      manifestBytes,
      signatureText,
      artifactName: 'initscope-win-x64.zip',
      artifactBytes: realZipBytes,
      ...overrides,
    };
  }

  beforeAll(async () => {
    expect(shells.length).toBeGreaterThanOrEqual(1);
    workRoot = await mkdtemp(path.join(tmpdir(), 'initscope-launcher-'));

    const build = await buildPortableArtifact({
      outputDir: path.join(workRoot, 'portable-artifact'),
    });
    realZipPath = build.zipPath;
    realZipBytes = readFileSync(realZipPath);

    keyPair = generateTestSigningKeyPair();
    wrongKeyPair = generateTestSigningKeyPair();

    fixtureDir = path.join(workRoot, 'fixture space 日本語');
    warnFixtureDir = path.join(workRoot, 'warn fixture');
    await mkdir(path.join(fixtureDir, 'src'), { recursive: true });
    await mkdir(path.join(warnFixtureDir, 'src'), { recursive: true });
    await writeFile(
      path.join(fixtureDir, 'package.json'),
      JSON.stringify({ name: 'launcher-fixture', scripts: { test: 'echo ok' } }),
      'utf8',
    );
    await writeFile(path.join(fixtureDir, 'package-lock.json'), '{"lockfileVersion":3}', 'utf8');
    await writeFile(path.join(fixtureDir, 'README.md'), '```bash\nnpm test\n```\n', 'utf8');
    await writeFile(
      path.join(warnFixtureDir, 'package.json'),
      JSON.stringify({ name: 'warn-app' }),
    );
    await writeFile(path.join(warnFixtureDir, 'README.md'), '```bash\nnpm run missing\n```\n');

    requestCounts = new Map();
    releasesHandler = () => [buildValidSignedRelease('0.1.0-alpha.2')];

    server = createServer((req, res) => {
      const reqPath = req.url ?? '/';
      requestCounts.set(reqPath, (requestCounts.get(reqPath) ?? 0) + 1);

      const releases = releasesHandler();
      if (reqPath.startsWith('/repos/theoo-dev/InitScope/releases')) {
        const body = releases.map((rel) => {
          const assets: Array<{ name: string; browser_download_url: string }> = [
            {
              name: 'release-manifest.json',
              browser_download_url: `${baseUrl}/assets/${rel.version}/release-manifest.json`,
            },
            {
              name: 'release-manifest.json.sig',
              browser_download_url: `${baseUrl}/assets/${rel.version}/release-manifest.json.sig`,
            },
          ];
          if (!rel.omitArtifact) {
            assets.push({
              name: rel.artifactName ?? 'initscope-win-x64.zip',
              browser_download_url: `${baseUrl}/assets/${rel.version}/${rel.artifactName ?? 'initscope-win-x64.zip'}`,
            });
          }
          return {
            tag_name: rel.tagName,
            draft: rel.draft ?? false,
            prerelease: rel.prerelease ?? true,
            assets,
          };
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
        return;
      }

      const match = /^\/assets\/([^/]+)\/(.+)$/.exec(reqPath);
      if (match !== null) {
        const rel = releases.find((item) => item.version === match[1]);
        const fileName = match[2];
        if (rel === undefined) {
          res.writeHead(404);
          res.end('release not found');
          return;
        }
        if (fileName === 'release-manifest.json' && rel.manifestBytes !== undefined) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(rel.manifestBytes);
          return;
        }
        if (fileName === 'release-manifest.json.sig' && rel.signatureText !== undefined) {
          res.writeHead(200, { 'Content-Type': 'text/plain' });
          res.end(rel.signatureText);
          return;
        }
        if (fileName === (rel.artifactName ?? 'initscope-win-x64.zip') && !rel.omitArtifact) {
          if (rel.artifactRedirectLocation !== undefined) {
            res.writeHead(302, { Location: rel.artifactRedirectLocation });
            res.end();
            return;
          }
          if (rel.artifactStatus !== undefined && rel.artifactStatus !== 200) {
            res.writeHead(rel.artifactStatus);
            res.end('artifact download error');
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/zip' });
          res.end(rel.artifactBytes ?? realZipBytes);
          return;
        }
      }

      res.writeHead(404);
      res.end('not found');
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr === null || typeof addr === 'string') {
          throw new Error('Expected TCP address');
        }
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(workRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  });

  it('detects both Windows PowerShell 5.1 and PowerShell 7.x', () => {
    expect(shells.some((s) => s.command === 'powershell.exe')).toBe(true);
    expect(shells.some((s) => s.command === 'pwsh.exe')).toBe(true);
    expect(shells.length).toBe(2);
  });

  for (const shell of shells) {
    describe(`${shell.label}`, () => {
      it('fails closed when no manifest verification public key is configured or release is unsigned by the pinned key', async () => {
        const apiUrl = `${baseUrl}/repos/theoo-dev/InitScope/releases`;

        // 1. Empty trusted keyset always fails closed.
        const emptyCacheRoot = path.join(workRoot, `nokey-${shell.version}-${Date.now()}`);
        const emptyRes = await runPsScript(
          shell,
          `& ${psQuote(LAUNCHER_PATH)} -CacheRoot ${psQuote(emptyCacheRoot)} -ReleasesApiUrl ${psQuote(apiUrl)} -Mode exit -TestTrustedKeysJson '{}' -AllowLoopbackForTesting`,
        );
        expect(emptyRes.exitCode).not.toBe(0);
        expect(`${emptyRes.stdout}\n${emptyRes.stderr}`).toMatch(/public key is not configured/i);

        // 2. Without test-key overrides, releases signed by an untrusted ephemeral key fail signature verification.
        releasesHandler = () => [buildValidSignedRelease('0.1.0-alpha.1')];
        const untrustedCacheRoot = path.join(workRoot, `untrusted-${shell.version}-${Date.now()}`);
        const untrustedRes = await runPsScript(
          shell,
          `& ${psQuote(LAUNCHER_PATH)} -CacheRoot ${psQuote(untrustedCacheRoot)} -ReleasesApiUrl ${psQuote(apiUrl)} -Mode exit -AllowLoopbackForTesting`,
        );
        const escChar = String.fromCharCode(0x1b);
        const ansiPattern = new RegExp(`${escChar}\\[[0-9;]*m`, 'g');
        const normalizedUntrustedOutput = `${untrustedRes.stdout}\n${untrustedRes.stderr}`
          .replaceAll(ansiPattern, '')
          .replaceAll(/\r?\n\s*\|\s*/g, ' ')
          .replaceAll(/\s+/g, ' ');
        expect(untrustedRes.exitCode).not.toBe(0);
        expect(normalizedUntrustedOutput).toMatch(/signature verification failed/i);
      });

      it('acquires highest eligible alpha release, reuses valid cache, updates to newer alpha, and falls back offline', async () => {
        const cacheRoot = path.join(workRoot, `lifecycle-${shell.version}-${Date.now()}`);
        const apiUrl = `${baseUrl}/repos/theoo-dev/InitScope/releases`;
        const keyArgs = `-TestPublicKeyModulusBase64Url ${psQuote(keyPair.publicKeyJwk.n)} -TestPublicKeyExponentBase64Url ${psQuote(keyPair.publicKeyJwk.e)} -AllowLoopbackForTesting`;

        // 1. First-time acquisition: ignores draft, stable, and non-alpha; picks alpha.10 over alpha.2.
        requestCounts.clear();
        releasesHandler = () => [
          buildValidSignedRelease('0.1.0-alpha.2'),
          buildValidSignedRelease('0.1.0-alpha.10'),
          buildValidSignedRelease('0.1.0-alpha.99', { draft: true }),
          {
            tagName: 'v1.0.0',
            version: '1.0.0',
            draft: false,
            prerelease: false,
            manifestBytes: Buffer.from('{}', 'utf8'),
            signatureText: 'unused',
            artifactName: 'initscope-win-x64.zip',
            artifactBytes: Buffer.from('unused'),
          },
        ];

        const first = await runPsScript(
          shell,
          `& ${psQuote(LAUNCHER_PATH)} -CacheRoot ${psQuote(cacheRoot)} -ReleasesApiUrl ${psQuote(apiUrl)} -Mode exit ${keyArgs}`,
        );
        expect(first.exitCode, first.stderr).toBe(0);
        expect(
          existsSync(path.join(cacheRoot, 'releases', '0.1.0-alpha.10', 'release-manifest.json')),
        ).toBe(true);
        expect(existsSync(path.join(cacheRoot, 'releases', '0.1.0-alpha.2'))).toBe(false);
        expect(requestCounts.get('/assets/0.1.0-alpha.10/initscope-win-x64.zip')).toBe(1);

        // 2. Existing valid cache reused without re-downloading.
        const second = await runPsScript(
          shell,
          `& ${psQuote(LAUNCHER_PATH)} -CacheRoot ${psQuote(cacheRoot)} -ReleasesApiUrl ${psQuote(apiUrl)} -Mode exit ${keyArgs}`,
        );
        expect(second.exitCode, second.stderr).toBe(0);
        expect(requestCounts.get('/assets/0.1.0-alpha.10/initscope-win-x64.zip')).toBe(1);

        // 3. Newer alpha release with 64-char SHA-256 commit -> installs into isolated version directory preserving exact commit.
        releasesHandler = () => [
          buildValidSignedRelease('0.1.0-alpha.11', {}, keyPair, keyPair.keyId, TEST_COMMIT_SHA256),
        ];
        const third = await runPsScript(
          shell,
          `& ${psQuote(LAUNCHER_PATH)} -CacheRoot ${psQuote(cacheRoot)} -ReleasesApiUrl ${psQuote(apiUrl)} -Mode exit ${keyArgs}`,
        );
        expect(third.exitCode, third.stderr).toBe(0);
        expect(existsSync(path.join(cacheRoot, 'releases', '0.1.0-alpha.11'))).toBe(true);
        const cachedSha256Manifest = JSON.parse(
          await readFile(
            path.join(cacheRoot, 'releases', '0.1.0-alpha.11', 'release-manifest.json'),
            'utf8',
          ),
        ) as { commit: string };
        expect(cachedSha256Manifest.commit).toBe(TEST_COMMIT_SHA256);
        expect(cachedSha256Manifest.commit).toHaveLength(64);
        expect(existsSync(path.join(cacheRoot, 'releases', '0.1.0-alpha.10'))).toBe(true);

        // 4. Failed download of newer release falls back to existing verified cached version.
        releasesHandler = () => [
          buildValidSignedRelease('0.1.0-alpha.12', { artifactStatus: 503 }),
        ];
        const fallback = await runPsScript(
          shell,
          `& ${psQuote(LAUNCHER_PATH)} -CacheRoot ${psQuote(cacheRoot)} -ReleasesApiUrl ${psQuote(apiUrl)} -Mode exit ${keyArgs}`,
        );
        expect(fallback.exitCode, fallback.stderr).toBe(0);
        expect(fallback.stdout).toMatch(/Using verified cached version 0\.1\.0-alpha\.11/);

        // 5. Network unavailable with verified cache -> offline fallback notice.
        const offlineWithCache = await runPsScript(
          shell,
          `& ${psQuote(LAUNCHER_PATH)} -CacheRoot ${psQuote(cacheRoot)} -ReleasesApiUrl 'http://127.0.0.1:1/releases' -Mode exit ${keyArgs}`,
        );
        expect(offlineWithCache.exitCode, offlineWithCache.stderr).toBe(0);
        expect(offlineWithCache.stdout).toMatch(/Using verified cached version 0\.1\.0-alpha\.11/);

        // 6. Network unavailable without cache -> fails closed.
        const emptyCache = path.join(workRoot, `empty-${shell.version}-${Date.now()}`);
        const offlineNoCache = await runPsScript(
          shell,
          `& ${psQuote(LAUNCHER_PATH)} -CacheRoot ${psQuote(emptyCache)} -ReleasesApiUrl 'http://127.0.0.1:1/releases' -Mode exit ${keyArgs}`,
        );
        expect(offlineNoCache.exitCode).not.toBe(0);
        expect(`${offlineNoCache.stdout}\n${offlineNoCache.stderr}`).toMatch(
          /no verified cache exists/i,
        );

        // Staging directory left clean.
        const stagingEntries = await readdir(path.join(cacheRoot, 'staging'));
        expect(stagingEntries).toEqual([]);
      });

      it('rejects invalid signature, tampered manifest, wrong hash, truncated artifact, and missing artifact', async () => {
        const apiUrl = `${baseUrl}/repos/theoo-dev/InitScope/releases`;
        const keyArgs = `-TestPublicKeyModulusBase64Url ${psQuote(keyPair.publicKeyJwk.n)} -TestPublicKeyExponentBase64Url ${psQuote(keyPair.publicKeyJwk.e)} -AllowLoopbackForTesting`;

        const cases: Array<{ name: string; rel: MockReleaseConfig; pattern: RegExp }> = [
          {
            name: 'invalid-sig',
            rel: buildValidSignedRelease('0.2.0-alpha.1', {
              signatureText: signManifestBytes(
                Buffer.from('wrong', 'utf8'),
                wrongKeyPair.privateKey,
              ),
            }),
            pattern: /signature verification failed/i,
          },
          {
            name: 'tampered-manifest',
            rel: (() => {
              const base = buildValidSignedRelease('0.2.0-alpha.2');
              const altered = Buffer.from(
                base.manifestBytes!.toString('utf8').replace(TEST_COMMIT, 'a'.repeat(40)),
                'utf8',
              );
              return { ...base, manifestBytes: altered };
            })(),
            pattern: /signature verification failed/i,
          },
          {
            name: 'wrong-hash',
            rel: (() => {
              const mutated = Buffer.from(realZipBytes);
              mutated[mutated.length - 1] = (mutated[mutated.length - 1] ?? 0) ^ 0xff;
              return buildValidSignedRelease('0.2.0-alpha.3', { artifactBytes: mutated });
            })(),
            pattern: /SHA-256 verification failed/i,
          },
          {
            name: 'truncated',
            rel: buildValidSignedRelease('0.2.0-alpha.4', {
              artifactBytes: realZipBytes.subarray(0, realZipBytes.length - 128),
            }),
            pattern: /size mismatch/i,
          },
          {
            name: 'missing-artifact',
            rel: buildValidSignedRelease('0.2.0-alpha.5', { omitArtifact: true }),
            pattern: /No eligible non-draft alpha release/i,
          },
          {
            name: 'untrusted-redirect',
            rel: buildValidSignedRelease('0.2.0-alpha.6', {
              artifactRedirectLocation: 'https://evil.example.com/initscope-win-x64.zip',
            }),
            pattern: /host not in allowlist/i,
          },
          {
            name: 'uppercase-channel',
            rel: (() => {
              const base = buildValidSignedRelease('0.2.0-alpha.7');
              const upperJson = base.manifestBytes!.toString('utf8').replace('"alpha"', '"ALPHA"');
              const upperBytes = Buffer.from(upperJson, 'utf8');
              return {
                ...base,
                manifestBytes: upperBytes,
                signatureText: signManifestBytes(upperBytes, keyPair.privateKey),
              };
            })(),
            pattern: /Unsupported release channel/i,
          },
          {
            name: 'exe-with-entry-path',
            rel: (() => {
              const manifestJson = JSON.stringify({
                schemaVersion: '1.0',
                version: '0.2.0-alpha.8',
                channel: 'alpha',
                commit: TEST_COMMIT,
                platform: 'win32',
                arch: 'x64',
                signingKeyId: keyPair.keyId,
                artifact: {
                  filename: 'initscope.exe',
                  kind: 'exe',
                  entryRelativePath: 'app/initscope.cjs',
                  size: 16,
                  sha256: 'a'.repeat(64),
                },
              });
              const manifestBytes = Buffer.from(manifestJson, 'utf8');
              return {
                tagName: 'v0.2.0-alpha.8',
                version: '0.2.0-alpha.8',
                draft: false,
                prerelease: true,
                manifestBytes,
                signatureText: signManifestBytes(manifestBytes, keyPair.privateKey),
                artifactName: 'initscope.exe',
                artifactBytes: Buffer.alloc(16, 0x41),
              };
            })(),
            pattern: /must not specify entryRelativePath/i,
          },
          {
            name: 'missing-signature',
            rel: buildValidSignedRelease('0.2.0-alpha.9', { signatureText: '' }),
            pattern: /signature verification failed/i,
          },
          {
            name: 'wrong-key-signature',
            rel: buildValidSignedRelease('0.2.0-alpha.10', {}, wrongKeyPair, keyPair.keyId),
            pattern: /signature verification failed/i,
          },
          {
            name: 'mismatched-signing-key-id',
            rel: buildValidSignedRelease('0.2.0-alpha.11', {}, keyPair, 'other-key-id'),
            pattern: /does not match verifying key/i,
          },
          {
            name: 'mismatched-platform',
            rel: (() => {
              const base = buildValidSignedRelease('0.2.0-alpha.12');
              const altered = Buffer.from(
                base.manifestBytes!.toString('utf8').replace('"win32"', '"linux"'),
                'utf8',
              );
              return {
                ...base,
                manifestBytes: altered,
                signatureText: signManifestBytes(altered, keyPair.privateKey),
              };
            })(),
            pattern: /Unsupported release target/i,
          },
          {
            name: 'mismatched-arch',
            rel: (() => {
              const base = buildValidSignedRelease('0.2.0-alpha.13');
              const altered = Buffer.from(
                base.manifestBytes!.toString('utf8').replace('"x64"', '"arm64"'),
                'utf8',
              );
              return {
                ...base,
                manifestBytes: altered,
                signatureText: signManifestBytes(altered, keyPair.privateKey),
              };
            })(),
            pattern: /Unsupported release target/i,
          },
          {
            name: 'mismatched-version',
            rel: (() => {
              const base = buildValidSignedRelease('0.2.0-alpha.14');
              const altered = Buffer.from(
                base.manifestBytes!.toString('utf8').replace('0.2.0-alpha.14', '0.2.0-alpha.99'),
                'utf8',
              );
              return {
                ...base,
                manifestBytes: altered,
                signatureText: signManifestBytes(altered, keyPair.privateKey),
              };
            })(),
            pattern: /does not match selected release/i,
          },
          ...[
            { suffix: '15', label: 'non-hex', badCommit: 'NOT_A_HEX_SHA' },
            { suffix: '16', label: '39-char', badCommit: 'a'.repeat(39) },
            { suffix: '17', label: '41-char', badCommit: 'a'.repeat(41) },
            { suffix: '18', label: '63-char', badCommit: 'a'.repeat(63) },
            { suffix: '19', label: '65-char', badCommit: 'a'.repeat(65) },
            {
              suffix: '20',
              label: 'uppercase-64',
              badCommit: TEST_COMMIT_SHA256.toUpperCase(),
            },
          ].map(({ suffix, label, badCommit }) => ({
            name: `invalid-commit-${label}`,
            rel: (() => {
              const base = buildValidSignedRelease(`0.2.0-alpha.${suffix}`);
              const altered = Buffer.from(
                base.manifestBytes!.toString('utf8').replace(TEST_COMMIT, badCommit),
                'utf8',
              );
              return {
                ...base,
                manifestBytes: altered,
                signatureText: signManifestBytes(altered, keyPair.privateKey),
              };
            })(),
            pattern: /commit SHA is invalid/i,
          })),
        ];

        for (const testCase of cases) {
          const cacheRoot = path.join(
            workRoot,
            `reject-${testCase.name}-${shell.version}-${Date.now()}`,
          );
          releasesHandler = () => [testCase.rel];
          const res = await runPsScript(
            shell,
            `& ${psQuote(LAUNCHER_PATH)} -CacheRoot ${psQuote(cacheRoot)} -ReleasesApiUrl ${psQuote(apiUrl)} -Mode exit ${keyArgs}`,
          );
          const escChar = String.fromCharCode(0x1b);
          const ansiPattern = new RegExp(`${escChar}\\[[0-9;]*m`, 'g');
          const normalizedOutput = `${res.stdout}\n${res.stderr}`
            .replaceAll(ansiPattern, '')
            .replaceAll(/\r?\n\s*\|\s*/g, ' ')
            .replaceAll(/\s+/g, ' ');
          expect(res.exitCode, `${testCase.name} should fail`).not.toBe(0);
          expect(normalizedOutput).toMatch(testCase.pattern);
          expect(existsSync(path.join(cacheRoot, 'releases', testCase.rel.version))).toBe(false);
        }
      });

      it('supports key rotation, rejects revoked keys (remote and cached), preserves valid cache on failed update, and honors -OfflineOnly', async () => {
        const keyA = generateTestSigningKeyPair('alpha-key-a');
        const keyB = generateTestSigningKeyPair('alpha-key-b');
        const cacheRoot = path.join(workRoot, `keys-${shell.version}-${Date.now()}`);
        const apiUrl = `${baseUrl}/repos/theoo-dev/InitScope/releases`;
        const trustedKeysJson = JSON.stringify({
          [keyA.keyId]: keyA.publicKeyJwk,
          [keyB.keyId]: keyB.publicKeyJwk,
        });
        const multiKeyArgs = `-TestTrustedKeysJson ${psQuote(trustedKeysJson)} -AllowLoopbackForTesting`;

        // 1. -OfflineOnly without cache fails closed.
        const emptyOffline = await runPsScript(
          shell,
          `& ${psQuote(LAUNCHER_PATH)} -CacheRoot ${psQuote(cacheRoot)} -ReleasesApiUrl ${psQuote(apiUrl)} -Mode exit -OfflineOnly ${multiKeyArgs}`,
        );
        expect(emptyOffline.exitCode).not.toBe(0);
        expect(`${emptyOffline.stdout}\n${emptyOffline.stderr}`).toMatch(/no verified cached/i);

        // 2. Install release signed by key A.
        releasesHandler = () => [buildValidSignedRelease('0.5.0-alpha.1', {}, keyA)];
        const installA = await runPsScript(
          shell,
          `& ${psQuote(LAUNCHER_PATH)} -CacheRoot ${psQuote(cacheRoot)} -ReleasesApiUrl ${psQuote(apiUrl)} -Mode exit ${multiKeyArgs}`,
        );
        expect(installA.exitCode, installA.stderr).toBe(0);
        expect(existsSync(path.join(cacheRoot, 'releases', '0.5.0-alpha.1'))).toBe(true);

        // 3. -OfflineOnly with verified cache succeeds.
        const offlineHit = await runPsScript(
          shell,
          `& ${psQuote(LAUNCHER_PATH)} -CacheRoot ${psQuote(cacheRoot)} -ReleasesApiUrl ${psQuote(apiUrl)} -Mode exit -OfflineOnly ${multiKeyArgs}`,
        );
        expect(offlineHit.exitCode, offlineHit.stderr).toBe(0);
        expect(offlineHit.stdout).toContain('Using verified cached version 0.5.0-alpha.1');

        // 4. Failed update signed by revoked key B preserves previously cached version signed by trusted key A.
        releasesHandler = () => [buildValidSignedRelease('0.5.0-alpha.2', {}, keyB)];
        const revokeBUpdate = await runPsScript(
          shell,
          `& ${psQuote(LAUNCHER_PATH)} -CacheRoot ${psQuote(cacheRoot)} -ReleasesApiUrl ${psQuote(apiUrl)} -Mode exit -TestRevokedKeyIds @('alpha-key-b') ${multiKeyArgs}`,
        );
        expect(revokeBUpdate.exitCode, revokeBUpdate.stderr).toBe(0);
        expect(revokeBUpdate.stdout).toContain('Using verified cached version 0.5.0-alpha.1');
        expect(existsSync(path.join(cacheRoot, 'releases', '0.5.0-alpha.2'))).toBe(false);

        // 5. Revoking key A rejects the previously cached release offline (fails closed).
        const revokeACached = await runPsScript(
          shell,
          `& ${psQuote(LAUNCHER_PATH)} -CacheRoot ${psQuote(cacheRoot)} -ReleasesApiUrl ${psQuote(apiUrl)} -Mode exit -OfflineOnly -TestRevokedKeyIds @('alpha-key-a') ${multiKeyArgs}`,
        );
        expect(revokeACached.exitCode).not.toBe(0);
        expect(`${revokeACached.stdout}\n${revokeACached.stderr}`).toMatch(/no verified cached/i);

        // 6. Key rotation: with only key A revoked, new release signed by active key B installs cleanly.
        const rotateToB = await runPsScript(
          shell,
          `& ${psQuote(LAUNCHER_PATH)} -CacheRoot ${psQuote(cacheRoot)} -ReleasesApiUrl ${psQuote(apiUrl)} -Mode exit -TestRevokedKeyIds @('alpha-key-a') ${multiKeyArgs}`,
        );
        expect(rotateToB.exitCode, rotateToB.stderr).toBe(0);
        expect(existsSync(path.join(cacheRoot, 'releases', '0.5.0-alpha.2'))).toBe(true);

        // 7. All configured keys revoked fails closed immediately.
        const allRevoked = await runPsScript(
          shell,
          `& ${psQuote(LAUNCHER_PATH)} -CacheRoot ${psQuote(cacheRoot)} -ReleasesApiUrl ${psQuote(apiUrl)} -Mode exit -TestRevokedKeyIds @('alpha-key-a','alpha-key-b') ${multiKeyArgs}`,
        );
        expect(allRevoked.exitCode).not.toBe(0);
        expect(`${allRevoked.stdout}\n${allRevoked.stderr}`).toMatch(
          /All configured trusted release signing keys are revoked/i,
        );
      });

      it('handles concurrent launcher invocations safely without corrupting the cache', async () => {
        const cacheRoot = path.join(workRoot, `concurrent-${shell.version}-${Date.now()}`);
        const apiUrl = `${baseUrl}/repos/theoo-dev/InitScope/releases`;
        const keyArgs = `-TestPublicKeyModulusBase64Url ${psQuote(keyPair.publicKeyJwk.n)} -TestPublicKeyExponentBase64Url ${psQuote(keyPair.publicKeyJwk.e)} -AllowLoopbackForTesting`;
        releasesHandler = () => [buildValidSignedRelease('0.3.0-alpha.1')];

        const cmd = `& ${psQuote(LAUNCHER_PATH)} -CacheRoot ${psQuote(cacheRoot)} -ReleasesApiUrl ${psQuote(apiUrl)} -Mode exit ${keyArgs}`;
        const [r1, r2] = await Promise.all([runPsScript(shell, cmd), runPsScript(shell, cmd)]);

        expect(r1.exitCode, r1.stderr).toBe(0);
        expect(r2.exitCode, r2.stderr).toBe(0);
        expect(
          existsSync(
            path.join(cacheRoot, 'releases', '0.3.0-alpha.1', 'payload', 'app', 'initscope.cjs'),
          ),
        ).toBe(true);
        const stagingEntries = await readdir(path.join(cacheRoot, 'staging'));
        expect(stagingEntries).toEqual([]);
      });

      it('supports mode selector, Interactive invocation, Raw CLI forwarding, conflict check, unload, iex isolation, and zero permanent edits', async () => {
        const cacheRoot = path.join(workRoot, `modes ${shell.version} 日本語`);
        const appData = path.join(workRoot, `appdata-${shell.version}-${Date.now()}`);
        await mkdir(appData, { recursive: true });
        const apiUrl = `${baseUrl}/repos/theoo-dev/InitScope/releases`;
        const keyArgs = `-TestPublicKeyModulusBase64Url ${psQuote(keyPair.publicKeyJwk.n)} -TestPublicKeyExponentBase64Url ${psQuote(keyPair.publicKeyJwk.e)} -AllowLoopbackForTesting`;
        releasesHandler = () => [buildValidSignedRelease('0.4.0-alpha.1')];

        // Snapshot $PROFILE before running the launcher so step 8 compares before vs after accurately.
        const profileInfoScript = `$exists = Test-Path -LiteralPath $PROFILE; Write-Output ('PROFILE_EXISTS=' + $exists); if ($exists) { Write-Output ('PROFILE_HASH=' + (Get-FileHash -LiteralPath $PROFILE -Algorithm SHA256).Hash) }`;
        const profileBefore = await runPsScript(shell, profileInfoScript);
        expect(profileBefore.exitCode).toBe(0);
        const profileBeforeExists = profileBefore.stdout.match(/PROFILE_EXISTS=(True|False)/)?.[1];
        const profileBeforeHash = profileBefore.stdout.match(/PROFILE_HASH=([A-F0-9]+)/)?.[1];
        expect(profileBeforeExists).toBeDefined();

        // 0. Invoke-Expression (`irm | iex` simulation) does not mutate caller session state or leak helpers.
        const iexCacheRoot = path.join(workRoot, `iex-nokey-${shell.version}-${Date.now()}`);
        const iexScript = [
          `$ErrorActionPreference = 'Continue'`,
          `$rawLauncher = Get-Content -LiteralPath ${psQuote(LAUNCHER_PATH)} -Raw`,
          `try { Invoke-Expression ("& { " + $rawLauncher + " } -CacheRoot ${psQuote(iexCacheRoot)} -ReleasesApiUrl ${psQuote(apiUrl)} -TestTrustedKeysJson '{}' -AllowLoopbackForTesting") } catch { Write-Output ('IEX_ERR=' + $_.Exception.Message) }`,
          `Write-Output ('IEX_EAP=' + $ErrorActionPreference)`,
          `Write-Output ('IEX_LEAK_FN=' + (Test-Path 'Function:\\Show-ModeSelector'))`,
          `Write-Output ('IEX_LEAK_HTTP=' + (Test-Path 'Function:\\Invoke-InitScopeHttpDownload'))`,
          `Write-Output ('IEX_LEAK_INITSCOPE=' + (Test-Path 'Function:\\global:initscope'))`,
        ].join('; ');
        const iexRun = await runPsScript(shell, iexScript);
        expect(iexRun.exitCode, iexRun.stderr).toBe(0);
        expect(iexRun.stdout).toMatch(/IEX_ERR=.*public key is not configured/i);
        expect(iexRun.stdout).toContain('IEX_EAP=Continue');
        expect(iexRun.stdout).toContain('IEX_LEAK_FN=False');
        expect(iexRun.stdout).toContain('IEX_LEAK_HTTP=False');
        expect(iexRun.stdout).toContain('IEX_LEAK_INITSCOPE=False');

        // 0b. Scriptblock invocation with explicit [3] Exit also leaves zero internal helpers behind.
        const iexExitScript = [
          `$ErrorActionPreference = 'Continue'`,
          `& ([scriptblock]::Create((Get-Content -LiteralPath ${psQuote(LAUNCHER_PATH)} -Raw))) -CacheRoot ${psQuote(cacheRoot)} -ReleasesApiUrl ${psQuote(apiUrl)} -Mode exit ${keyArgs}`,
          `Write-Output ('SB_EAP=' + $ErrorActionPreference)`,
          `Write-Output ('SB_LEAK_FN=' + (Test-Path 'Function:\\Show-ModeSelector'))`,
          `Write-Output ('SB_LEAK_INITSCOPE=' + (Test-Path 'Function:\\global:initscope'))`,
        ].join('; ');
        const iexExitRun = await runPsScript(shell, iexExitScript);
        expect(iexExitRun.exitCode, iexExitRun.stderr).toBe(0);
        expect(iexExitRun.stdout).toContain('SB_EAP=Continue');
        expect(iexExitRun.stdout).toContain('SB_LEAK_FN=False');
        expect(iexExitRun.stdout).toContain('SB_LEAK_INITSCOPE=False');

        // 1. Mode selector rejects invalid input then accepts [3] Exit without leaving global functions.
        const exitChoice = await runPsScript(
          shell,
          `& ${psQuote(LAUNCHER_PATH)} -CacheRoot ${psQuote(cacheRoot)} -ReleasesApiUrl ${psQuote(apiUrl)} ${keyArgs}; Write-Output ('HAS_FN=' + (Test-Path 'Function:\\global:initscope'))`,
          { stdin: '9\n3\n' },
        );
        expect(exitChoice.exitCode, exitChoice.stderr).toBe(0);
        expect(exitChoice.stdout).toContain("Invalid selection '9'");
        expect(exitChoice.stdout).toContain('HAS_FN=False');

        // 2. Interactive Mode invokes real app with --interactive (returns non-TTY exit code 2 cleanly).
        const interactiveRun = await runPsScript(
          shell,
          `& ${psQuote(LAUNCHER_PATH)} -CacheRoot ${psQuote(cacheRoot)} -ReleasesApiUrl ${psQuote(apiUrl)} -Mode interactive ${keyArgs}; Write-Output ('INT_EXIT=' + $LASTEXITCODE)`,
        );
        expect(interactiveRun.stdout).toContain('INT_EXIT=2');
        expect(interactiveRun.stderr).toContain('INTERACTIVE_NOT_AVAILABLE');

        // 3. Raw CLI Mode registers temporary global function, preserves args/spaces/Unicode/cwd/exit codes,
        // allows multiple sequential commands, and initscope-unload removes it cleanly.
        const pathBefore = process.env['PATH'] ?? '';
        const unicodeOutputPath = path.join(workRoot, `raw out ${shell.version} 日本語.json`);
        const rawConfigDir = path.join(workRoot, `raw cfg ${shell.version}`);
        await mkdir(rawConfigDir, { recursive: true });
        const rawScript = [
          `$env:LOCALAPPDATA = ${psQuote(appData)}`,
          `$env:NO_COLOR = '1'`,
          `$beforePolicy = Get-ExecutionPolicy -Scope CurrentUser`,
          `$beforeUserPath = [Environment]::GetEnvironmentVariable('PATH', 'User')`,
          `& ${psQuote(LAUNCHER_PATH)} -CacheRoot ${psQuote(cacheRoot)} -ReleasesApiUrl ${psQuote(apiUrl)} -Mode raw ${keyArgs}`,
          `Write-Output ('VER=' + (initscope --version))`,
          `Write-Output ('VER_EXIT=' + $LASTEXITCODE)`,
          `Set-Location -LiteralPath ${psQuote(fixtureDir)}`,
          `$scanJson = initscope scan . --format json | Out-String`,
          `Write-Output ('SCAN_EXIT=' + $LASTEXITCODE)`,
          `Write-Output ('JSON_PURE=' + ($scanJson.TrimStart().StartsWith('{')))`,
          `Write-Output ('HAS_SCHEMA_11=' + ($scanJson -match '"schemaVersion": "1\\.1"'))`,
          `initscope scan . --format json --output ${psQuote(unicodeOutputPath)}`,
          `Write-Output ('OUT_EXIT=' + $LASTEXITCODE)`,
          `Write-Output ('OUT_EXISTS=' + (Test-Path -LiteralPath ${psQuote(unicodeOutputPath)}))`,
          `$histOut = initscope history | Out-String`,
          `Write-Output ('HIST_EXIT=' + $LASTEXITCODE)`,
          `Write-Output ('HIST_HAS_FIXTURE=' + (($histOut -replace '\\s+', '').Contains('fixturespace日本語')))`,
          `initscope config init ${psQuote(rawConfigDir)} | Out-Null`,
          `Write-Output ('CFG_EXIT=' + $LASTEXITCODE)`,
          `Write-Output ('CFG_EXISTS=' + (Test-Path -LiteralPath ${psQuote(path.join(rawConfigDir, 'initscope.config.json'))}))`,
          `initscope scan ${psQuote(warnFixtureDir)} --format json --fail-on warning | Out-Null`,
          `Write-Output ('WARN_EXIT=' + $LASTEXITCODE)`,
          `initscope scan --bogus 2>$null | Out-Null`,
          `Write-Output ('BAD_EXIT=' + $LASTEXITCODE)`,
          `initscope-unload`,
          `Write-Output ('AFTER_UNLOAD_FN=' + (Test-Path 'Function:\\global:initscope'))`,
          `Write-Output ('AFTER_UNLOAD_HELPER=' + (Test-Path 'Function:\\global:initscope-unload'))`,
          `$afterPolicy = Get-ExecutionPolicy -Scope CurrentUser`,
          `$afterUserPath = [Environment]::GetEnvironmentVariable('PATH', 'User')`,
          `Write-Output ('POLICY_SAME=' + ($beforePolicy -eq $afterPolicy))`,
          `Write-Output ('USER_PATH_SAME=' + ($beforeUserPath -eq $afterUserPath))`,
        ].join('; ');

        const rawRun = await runPsScript(shell, rawScript);
        expect(rawRun.exitCode, rawRun.stderr).toBe(0);
        expect(rawRun.stdout).toContain(`VER=${PACKAGE_VERSION}`);
        expect(rawRun.stdout).toContain('VER_EXIT=0');
        expect(rawRun.stdout).toContain('SCAN_EXIT=0');
        expect(rawRun.stdout).toContain('JSON_PURE=True');
        expect(rawRun.stdout).toContain('HAS_SCHEMA_11=True');
        expect(rawRun.stdout).toContain('OUT_EXIT=0');
        expect(rawRun.stdout).toContain('OUT_EXISTS=True');
        expect(rawRun.stdout).toContain('HIST_EXIT=0');
        expect(rawRun.stdout).toContain('HIST_HAS_FIXTURE=True');
        expect(rawRun.stdout).toContain('CFG_EXIT=0');
        expect(rawRun.stdout).toContain('CFG_EXISTS=True');
        expect(rawRun.stdout).toContain('WARN_EXIT=1');
        expect(rawRun.stdout).toContain('BAD_EXIT=2');
        expect(rawRun.stdout).toContain('AFTER_UNLOAD_FN=False');
        expect(rawRun.stdout).toContain('AFTER_UNLOAD_HELPER=False');
        expect(rawRun.stdout).toContain('POLICY_SAME=True');
        expect(rawRun.stdout).toContain('USER_PATH_SAME=True');
        expect(process.env['PATH'] ?? '').toBe(pathBefore);

        // 4. Fresh session does not retain temporary function.
        const freshCheck = await runPsScript(
          shell,
          `Write-Output ('FRESH_HAS_FN=' + (Test-Path 'Function:\\global:initscope'))`,
        );
        expect(freshCheck.stdout).toContain('FRESH_HAS_FN=False');

        // 5. Existing initscope command conflict: 'n' preserves existing, 'y' replaces for current session only.
        const conflictScript = [
          `function global:initscope { Write-Output 'CUSTOM_EXISTING_CMD' }`,
          `& ${psQuote(LAUNCHER_PATH)} -CacheRoot ${psQuote(cacheRoot)} -ReleasesApiUrl ${psQuote(apiUrl)} -Mode raw ${keyArgs}`,
          `Write-Output ('STILL_CUSTOM=' + (initscope))`,
        ].join('; ');
        const conflictDecline = await runPsScript(shell, conflictScript, { stdin: 'n\n' });
        expect(conflictDecline.stdout).toContain("existing 'initscope' command was detected");
        expect(conflictDecline.stdout).toContain('STILL_CUSTOM=CUSTOM_EXISTING_CMD');

        const conflictAcceptScript = [
          `function global:initscope { Write-Output 'CUSTOM_EXISTING_CMD' }`,
          `& ${psQuote(LAUNCHER_PATH)} -CacheRoot ${psQuote(cacheRoot)} -ReleasesApiUrl ${psQuote(apiUrl)} -Mode raw ${keyArgs}`,
          `Write-Output ('REPLACED_VER=' + (initscope --version))`,
        ].join('; ');
        const conflictAccept = await runPsScript(shell, conflictAcceptScript, { stdin: 'y\n' });
        expect(conflictAccept.stdout).toContain(`REPLACED_VER=${PACKAGE_VERSION}`);

        // 5b. Redefining global:initscope after Raw CLI registration still triggers the conflict guard.
        const redefineConflictScript = [
          `& ${psQuote(LAUNCHER_PATH)} -CacheRoot ${psQuote(cacheRoot)} -ReleasesApiUrl ${psQuote(apiUrl)} -Mode raw ${keyArgs}`,
          `function global:initscope { Write-Output 'USER_REDEFINED_CMD' }`,
          `& ${psQuote(LAUNCHER_PATH)} -CacheRoot ${psQuote(cacheRoot)} -ReleasesApiUrl ${psQuote(apiUrl)} -Mode raw ${keyArgs}`,
          `Write-Output ('KEPT_REDEFINED=' + (initscope))`,
        ].join('; ');
        const redefineConflict = await runPsScript(shell, redefineConflictScript, { stdin: 'n\n' });
        expect(redefineConflict.stdout).toContain("existing 'initscope' command was detected");
        expect(redefineConflict.stdout).toContain('KEPT_REDEFINED=USER_REDEFINED_CMD');

        // 6. Tampered extracted payload/app/initscope.cjs is rejected (never executed).
        const cachedEntryPath = path.join(
          cacheRoot,
          'releases',
          '0.4.0-alpha.1',
          'payload',
          'app',
          'initscope.cjs',
        );
        const originalEntry = await readFile(cachedEntryPath, 'utf8');
        await writeFile(
          cachedEntryPath,
          'console.log("TAMPERED_PAYLOAD_EXECUTED"); process.exit(0);\n',
          'utf8',
        );
        const offlineTampered = await runPsScript(
          shell,
          `& ${psQuote(LAUNCHER_PATH)} -CacheRoot ${psQuote(cacheRoot)} -ReleasesApiUrl 'http://127.0.0.1:1/releases' -Mode interactive ${keyArgs}`,
        );
        expect(offlineTampered.exitCode).not.toBe(0);
        expect(offlineTampered.stdout).not.toContain('TAMPERED_PAYLOAD_EXECUTED');
        // Online launch quarantines the tampered cache directory and re-acquires the verified release.
        const repairedRun = await runPsScript(
          shell,
          `& ${psQuote(LAUNCHER_PATH)} -CacheRoot ${psQuote(cacheRoot)} -ReleasesApiUrl ${psQuote(apiUrl)} -Mode raw ${keyArgs}; Write-Output ('REPAIRED_VER=' + (initscope --version))`,
        );
        expect(repairedRun.exitCode, repairedRun.stderr).toBe(0);
        expect(repairedRun.stdout).not.toContain('TAMPERED_PAYLOAD_EXECUTED');
        expect(repairedRun.stdout).toContain(`REPAIRED_VER=${PACKAGE_VERSION}`);
        expect(await readFile(cachedEntryPath, 'utf8')).toBe(originalEntry);

        // 6b. Same-length 1-byte tamper of cached payload/runtime/node.exe is rejected offline and repaired online.
        const cachedNodePath = path.join(
          cacheRoot,
          'releases',
          '0.4.0-alpha.1',
          'payload',
          'runtime',
          'node.exe',
        );
        const originalNodeBytes = await readFile(cachedNodePath);
        const tamperedNodeBytes = Buffer.from(originalNodeBytes);
        const flipIndex = tamperedNodeBytes.length - 1;
        tamperedNodeBytes[flipIndex] = (tamperedNodeBytes[flipIndex] ?? 0) ^ 0xff;
        await writeFile(cachedNodePath, tamperedNodeBytes);
        const offlineNodeTampered = await runPsScript(
          shell,
          `& ${psQuote(LAUNCHER_PATH)} -CacheRoot ${psQuote(cacheRoot)} -ReleasesApiUrl 'http://127.0.0.1:1/releases' -Mode interactive ${keyArgs}`,
        );
        expect(offlineNodeTampered.exitCode).not.toBe(0);
        const repairedNodeRun = await runPsScript(
          shell,
          `& ${psQuote(LAUNCHER_PATH)} -CacheRoot ${psQuote(cacheRoot)} -ReleasesApiUrl ${psQuote(apiUrl)} -Mode raw ${keyArgs}; Write-Output ('REPAIRED_NODE_VER=' + (initscope --version))`,
        );
        expect(repairedNodeRun.exitCode, repairedNodeRun.stderr).toBe(0);
        expect(repairedNodeRun.stdout).toContain(`REPAIRED_NODE_VER=${PACKAGE_VERSION}`);

        // 7. Real Win32 ConPTY Ctrl+C (0x03) interrupts active InitScope (--interactive) and a
        // cooked-mode child process, preserves idle-prompt Ctrl+C behavior, and leaves the parent
        // PowerShell session usable for subsequent `initscope --version` calls.
        const conptyRun = await runPsScript(
          shell,
          `& ${psQuote(CONPTY_HELPER_PATH)} -ShellCommand ${psQuote(`${shell.command} -NoProfile -NoLogo`)} -LauncherPath ${psQuote(LAUNCHER_PATH)} -CacheRoot ${psQuote(cacheRoot)} -ReleasesApiUrl ${psQuote(apiUrl)} -Modulus ${psQuote(keyPair.publicKeyJwk.n)} -Exponent ${psQuote(keyPair.publicKeyJwk.e)}`,
          { timeoutMs: 90_000 },
        );
        expect(conptyRun.exitCode, conptyRun.stderr).toBe(0);
        const conptyResult = JSON.parse(conptyRun.stdout.trim()) as {
          RawRegistered: boolean;
          InteractiveStarted: boolean;
          InteractiveExited: boolean;
          InteractiveCtrlCExit: number;
          PostInteractiveVersion: string;
          PostInteractiveExit: number;
          CookedStarted: boolean;
          CookedAlive: boolean;
          CookedVersion: string;
          CookedExit: number;
          IdleAlive: boolean;
          IdleVersion: string;
          IdleExit: number;
          ShellExited: boolean;
          ReaderNote: string;
          RawTail: string;
        };
        const conptyDiag = `${conptyResult.ReaderNote ? `[${conptyResult.ReaderNote}] ` : ''}${conptyResult.RawTail}`;
        expect(conptyResult.RawRegistered, conptyDiag).toBe(true);
        expect(conptyResult.InteractiveStarted, conptyDiag).toBe(true);
        expect(conptyResult.InteractiveExited, conptyDiag).toBe(true);
        expect(conptyResult.InteractiveCtrlCExit, conptyDiag).toBe(130);
        expect(conptyResult.PostInteractiveVersion, conptyDiag).toBe(PACKAGE_VERSION);
        expect(conptyResult.PostInteractiveExit, conptyDiag).toBe(0);
        expect(conptyResult.CookedStarted, conptyDiag).toBe(true);
        expect(conptyResult.CookedAlive, conptyDiag).toBe(true);
        expect(conptyResult.CookedVersion, conptyDiag).toBe(PACKAGE_VERSION);
        expect(conptyResult.CookedExit, conptyDiag).toBe(0);
        expect(conptyResult.IdleAlive, conptyDiag).toBe(true);
        expect(conptyResult.IdleVersion, conptyDiag).toBe(PACKAGE_VERSION);
        expect(conptyResult.IdleExit, conptyDiag).toBe(0);
        expect(conptyResult.ShellExited, conptyDiag).toBe(true);
        expect(conptyResult.ReaderNote).toBe('');

        // 8. Verify launcher did not create or modify $PROFILE compared to step 0 baseline.
        const profileAfter = await runPsScript(shell, profileInfoScript);
        expect(profileAfter.exitCode).toBe(0);
        const profileAfterExists = profileAfter.stdout.match(/PROFILE_EXISTS=(True|False)/)?.[1];
        const profileAfterHash = profileAfter.stdout.match(/PROFILE_HASH=([A-F0-9]+)/)?.[1];
        expect(profileAfterExists).toBe(profileBeforeExists);
        expect(profileAfterHash).toBe(profileBeforeHash);
      });
    });
  }
});
