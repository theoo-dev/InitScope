import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  DEFAULT_PRIVATE_KEY_ENV_VAR,
  createReleaseManifest,
  formatSha256Checksums,
  generateTestSigningKeyPair,
  loadPrivateKeyFromEnv,
  serializeReleaseManifest,
  sha256FileHex,
  signManifestBytes,
  verifyManifestBytes,
} from '../../packaging/manifest.mjs';
import { generateAndSignReleaseAssets } from '../../packaging/release-sign.mjs';

const manifestSchema = JSON.parse(
  readFileSync(path.resolve('schemas/release-manifest.schema.json'), 'utf8'),
) as Record<string, unknown>;

describe('release manifest schema, canonical format, and signing helpers', () => {
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  const validateManifest = ajv.compile(manifestSchema);
  const commitSha1 = '69f845a6dabe5f6b3c8dbb679c3004747b805d88';
  const commitSha256 = '6f8773f7ea3809850dfa3cbddb29a9db0ed2fdc5db8f2a79afd174bf94490b2a';
  let tempDir: string;
  let zipArtifactPath: string;
  let exeArtifactPath: string;

  beforeAll(async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), 'initscope-manifest-'));
    zipArtifactPath = path.join(tempDir, 'initscope-win-x64.zip');
    exeArtifactPath = path.join(tempDir, 'initscope.exe');
    await writeFile(zipArtifactPath, Buffer.from('PK-dummy-portable-zip-bytes'));
    await writeFile(exeArtifactPath, Buffer.from('MZ-dummy-sea-exe-bytes'));
  });

  afterAll(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it('produces schema-valid canonical manifests for both ZIP and EXE artifacts with deterministic bytes', () => {
    const zipManifest = createReleaseManifest({
      version: '0.1.0-alpha.1',
      commit: commitSha1,
      artifactPath: zipArtifactPath,
      kind: 'zip',
      entryRelativePath: 'app/initscope.cjs',
      signingKeyId: 'alpha-key-2026',
    });
    expect(validateManifest(zipManifest)).toBe(true);
    expect(zipManifest.commit).toBe(commitSha1);

    const sha256Manifest = createReleaseManifest({
      version: '0.1.0-alpha.1',
      commit: commitSha256,
      artifactPath: zipArtifactPath,
      kind: 'zip',
      entryRelativePath: 'app/initscope.cjs',
      signingKeyId: 'alpha-key-2026',
    });
    expect(validateManifest(sha256Manifest)).toBe(true);
    expect(sha256Manifest.commit).toBe(commitSha256);
    expect(sha256Manifest.commit).toHaveLength(64);
    expect(JSON.parse(serializeReleaseManifest(sha256Manifest)).commit).toBe(commitSha256);

    const bytesA = Buffer.from(serializeReleaseManifest(zipManifest), 'utf8');
    // Reconstruct with shuffled property insertion order and verify byte-for-byte identity.
    const shuffled = {
      artifact: {
        sha256: zipManifest.artifact.sha256,
        size: zipManifest.artifact.size,
        kind: zipManifest.artifact.kind,
        filename: zipManifest.artifact.filename,
        entryRelativePath: zipManifest.artifact.entryRelativePath,
      },
      signingKeyId: zipManifest.signingKeyId,
      arch: zipManifest.arch,
      platform: zipManifest.platform,
      commit: zipManifest.commit,
      channel: zipManifest.channel,
      version: zipManifest.version,
      schemaVersion: zipManifest.schemaVersion,
    };
    const bytesB = Buffer.from(serializeReleaseManifest(shuffled as typeof zipManifest), 'utf8');
    expect(bytesA.equals(bytesB)).toBe(true);
    // No UTF-8 BOM, LF only, single trailing newline.
    expect(bytesA.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(false);
    expect(bytesA.toString('utf8')).not.toContain('\r\n');
    expect(bytesA.toString('utf8').endsWith('\n')).toBe(true);
    expect(bytesA.toString('utf8').endsWith('\n\n')).toBe(false);

    const exeManifest = createReleaseManifest({
      version: '0.1.0-alpha.1',
      commit: commitSha1,
      artifactPath: exeArtifactPath,
      kind: 'exe',
      signingKeyId: 'alpha-key-2026',
    });
    expect(validateManifest(exeManifest)).toBe(true);
  });

  it('signs and verifies canonical manifest bytes with RSA-SHA256 and rejects tampering or wrong keys', () => {
    const keyPair = generateTestSigningKeyPair('test-key-1');
    const wrongKeyPair = generateTestSigningKeyPair('test-key-2');

    for (const commit of [commitSha1, commitSha256]) {
      const manifest = createReleaseManifest({
        version: '0.1.0-alpha.2',
        commit,
        artifactPath: zipArtifactPath,
        kind: 'zip',
        entryRelativePath: 'app/initscope.cjs',
        signingKeyId: 'test-key-1',
      });

      const bytes = Buffer.from(serializeReleaseManifest(manifest), 'utf8');
      const signature = signManifestBytes(bytes, keyPair.privateKey);

      expect(verifyManifestBytes(bytes, signature, keyPair.publicKey)).toBe(true);
      expect(verifyManifestBytes(bytes, signature, wrongKeyPair.publicKey)).toBe(false);

      const tampered = Buffer.from(
        serializeReleaseManifest({ ...manifest, version: '0.1.0-alpha.3' }),
        'utf8',
      );
      expect(verifyManifestBytes(tampered, signature, keyPair.publicKey)).toBe(false);
      expect(verifyManifestBytes(bytes, '', keyPair.publicKey)).toBe(false);
      expect(verifyManifestBytes(bytes, '!!!not-base64!!!', keyPair.publicKey)).toBe(false);
    }
  });

  it('rejects non-alpha versions, invalid commits, bad keyIds, unsafe filenames, and missing entryRelativePath', () => {
    expect(() =>
      createReleaseManifest({
        version: '1.0.0',
        commit: commitSha1,
        artifactPath: zipArtifactPath,
        kind: 'zip',
        entryRelativePath: 'app/initscope.cjs',
        signingKeyId: 'alpha-key-1',
      }),
    ).toThrow(/alpha/i);

    const invalidCommits = [
      { label: '39-char hex', value: 'a'.repeat(39) },
      { label: '41-char hex', value: 'a'.repeat(41) },
      { label: '63-char hex', value: 'a'.repeat(63) },
      { label: '65-char hex', value: 'a'.repeat(65) },
      { label: 'uppercase 40-char', value: commitSha1.toUpperCase() },
      { label: 'uppercase 64-char', value: commitSha256.toUpperCase() },
      { label: 'non-hex 40-char', value: `${'a'.repeat(39)}g` },
      { label: 'non-hex 64-char', value: `${'a'.repeat(63)}z` },
      { label: 'short', value: 'short' },
    ];
    for (const invalid of invalidCommits) {
      expect(
        () =>
          createReleaseManifest({
            version: '0.1.0-alpha.1',
            commit: invalid.value,
            artifactPath: zipArtifactPath,
            kind: 'zip',
            entryRelativePath: 'app/initscope.cjs',
            signingKeyId: 'alpha-key-1',
          }),
        `createReleaseManifest should reject ${invalid.label}`,
      ).toThrow(/commit/i);

      expect(
        validateManifest({
          schemaVersion: '1.0',
          version: '0.1.0-alpha.1',
          channel: 'alpha',
          commit: invalid.value,
          platform: 'win32',
          arch: 'x64',
          signingKeyId: 'alpha-key-1',
          artifact: {
            filename: 'initscope-win-x64.zip',
            kind: 'zip',
            entryRelativePath: 'app/initscope.cjs',
            size: 123,
            sha256: 'a'.repeat(64),
          },
        }),
        `schema should reject ${invalid.label}`,
      ).toBe(false);
    }

    expect(() =>
      createReleaseManifest({
        version: '0.1.0-alpha.1',
        commit: commitSha1,
        artifactPath: zipArtifactPath,
        kind: 'zip',
        entryRelativePath: 'app/initscope.cjs',
        signingKeyId: undefined as unknown as string,
      }),
    ).toThrow(/signingKeyId/i);

    expect(() =>
      createReleaseManifest({
        version: '0.1.0-alpha.1',
        commit: commitSha1,
        artifactPath: zipArtifactPath,
        kind: 'zip',
        entryRelativePath: 'app/initscope.cjs',
        signingKeyId: 'UPPERCASE_BAD',
      }),
    ).toThrow(/signingKeyId/i);

    expect(() =>
      createReleaseManifest({
        version: '0.1.0-alpha.1',
        commit: commitSha1,
        artifactPath: zipArtifactPath,
        artifactFilename: '../evil.zip',
        kind: 'zip',
        entryRelativePath: 'app/initscope.cjs',
        signingKeyId: 'alpha-key-1',
      }),
    ).toThrow(/filename/i);

    expect(() =>
      createReleaseManifest({
        version: '0.1.0-alpha.1',
        commit: commitSha1,
        artifactPath: exeArtifactPath,
        kind: 'exe',
        entryRelativePath: 'app/initscope.cjs',
        signingKeyId: 'alpha-key-1',
      }),
    ).toThrow(/not permitted/i);

    expect(
      validateManifest({
        schemaVersion: '1.0',
        version: '0.1.0-alpha.1',
        channel: 'alpha',
        commit: commitSha1,
        platform: 'win32',
        arch: 'x64',
        signingKeyId: 'test-key-1',
        artifact: {
          filename: 'initscope-win-x64.zip',
          kind: 'zip',
          size: 123,
          sha256: 'a'.repeat(64),
        },
      }),
    ).toBe(false);
  });

  it('loads RSA private keys strictly from env and rejects missing, invalid, non-RSA, and weak keys', () => {
    expect(() => loadPrivateKeyFromEnv(DEFAULT_PRIVATE_KEY_ENV_VAR, {})).toThrow(/Missing/i);
    expect(() =>
      loadPrivateKeyFromEnv(DEFAULT_PRIVATE_KEY_ENV_VAR, {
        [DEFAULT_PRIVATE_KEY_ENV_VAR]: '!!!not-base64!!!',
      }),
    ).toThrow(/base64/i);

    const ecKey = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const ecBase64 = Buffer.from(
      ecKey.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      'utf8',
    ).toString('base64');
    expect(() =>
      loadPrivateKeyFromEnv(DEFAULT_PRIVATE_KEY_ENV_VAR, {
        [DEFAULT_PRIVATE_KEY_ENV_VAR]: ecBase64,
      }),
    ).toThrow(/RSA/i);

    const weakRsa = generateKeyPairSync('rsa', { modulusLength: 1024 });
    const weakBase64 = Buffer.from(
      weakRsa.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      'utf8',
    ).toString('base64');
    expect(() =>
      loadPrivateKeyFromEnv(DEFAULT_PRIVATE_KEY_ENV_VAR, {
        [DEFAULT_PRIVATE_KEY_ENV_VAR]: weakBase64,
      }),
    ).toThrow(/too weak/i);
  });

  it('formats sorted SHA256SUMS.txt and signs release assets end-to-end with zero key leakage', async () => {
    const keyPair = generateTestSigningKeyPair('ephemeral-2026-01');
    const pem = keyPair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const envKey = Buffer.from(pem, 'utf8').toString('base64');

    const outDir = path.join(tempDir, 'signed-out');
    const result = generateAndSignReleaseAssets({
      version: '0.1.0-alpha.1',
      commit: commitSha256,
      artifactPath: zipArtifactPath,
      signingKeyId: keyPair.keyId,
      outputDir: outDir,
      env: { [DEFAULT_PRIVATE_KEY_ENV_VAR]: envKey },
    });

    const manifestBytes = await readFile(result.manifestPath);
    const sigText = await readFile(result.signaturePath, 'utf8');
    const checksums = await readFile(result.checksumsPath, 'utf8');

    expect(verifyManifestBytes(manifestBytes, sigText, keyPair.publicKey)).toBe(true);
    expect((JSON.parse(manifestBytes.toString('utf8')) as { commit: string }).commit).toBe(
      commitSha256,
    );
    expect(checksums).toContain(`${sha256FileHex(zipArtifactPath)}  initscope-win-x64.zip\n`);
    expect(checksums).toContain(`${sha256FileHex(result.manifestPath)}  release-manifest.json\n`);
    expect(checksums).toContain(
      `${sha256FileHex(result.signaturePath)}  release-manifest.json.sig\n`,
    );
    expect(checksums).not.toContain('PRIVATE KEY');
    expect(manifestBytes.toString('utf8')).not.toContain('PRIVATE KEY');
    expect(sigText).not.toContain('PRIVATE KEY');

    expect(() =>
      generateAndSignReleaseAssets({
        version: '0.1.0-alpha.1',
        commit: commitSha1,
        artifactPath: zipArtifactPath,
        signingKeyId: undefined as unknown as string,
        outputDir: path.join(tempDir, 'missing-key-id-out'),
        env: { [DEFAULT_PRIVATE_KEY_ENV_VAR]: envKey },
      }),
    ).toThrow(/signingKeyId/i);

    const signScriptPath = path.resolve('packaging/release-sign.mjs');
    const cliEnv = { ...process.env, [DEFAULT_PRIVATE_KEY_ENV_VAR]: envKey };
    delete cliEnv.INITSCOPE_RELEASE_KEY_ID;
    expect(() =>
      execFileSync(
        process.execPath,
        [
          signScriptPath,
          '--version',
          '0.1.0-alpha.1',
          '--commit',
          commitSha1,
          '--artifact',
          zipArtifactPath,
          '--out-dir',
          path.join(tempDir, 'missing-key-id-cli'),
        ],
        { env: cliEnv, encoding: 'utf8', stdio: 'pipe' },
      ),
    ).toThrow(/signingKeyId/i);

    let secretArgErr = '';
    try {
      execFileSync(process.execPath, [signScriptPath, '--private-key=SUPER_SECRET_SENTINEL'], {
        env: cliEnv,
        encoding: 'utf8',
        stdio: 'pipe',
      });
    } catch (error) {
      const err = error as { stderr?: string };
      secretArgErr = err.stderr ?? '';
    }
    expect(secretArgErr).toMatch(/Refusing to accept key material/);
    expect(secretArgErr).not.toContain('SUPER_SECRET_SENTINEL');

    const sorted = formatSha256Checksums([
      { filename: 'z.txt', sha256: 'b'.repeat(64) },
      { filename: 'a.txt', sha256: 'a'.repeat(64) },
    ]);
    expect(sorted).toBe(`${'a'.repeat(64)}  a.txt\n${'b'.repeat(64)}  z.txt\n`);

    expect(() =>
      formatSha256Checksums([
        { filename: 'dup.txt', sha256: 'a'.repeat(64) },
        { filename: 'dup.txt', sha256: 'b'.repeat(64) },
      ]),
    ).toThrow(/Duplicate checksum filename/i);
  });
});
