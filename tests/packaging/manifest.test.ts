import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  createReleaseManifest,
  generateTestSigningKeyPair,
  serializeReleaseManifest,
  signManifestBytes,
  verifyManifestBytes,
} from '../../packaging/manifest.mjs';

const manifestSchema = JSON.parse(
  readFileSync(path.resolve('schemas/release-manifest.schema.json'), 'utf8'),
) as Record<string, unknown>;

describe('release manifest schema and signing helpers', () => {
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  const validateManifest = ajv.compile(manifestSchema);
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

  it('produces schema-valid manifests for both portable ZIP and SEA EXE artifacts', () => {
    const commit = '28ebe6d72a52b2870abf82b75a8da56d8b166d9f';

    const zipManifest = createReleaseManifest({
      version: '0.1.0-alpha.1',
      commit,
      artifactPath: zipArtifactPath,
      kind: 'zip',
      entryRelativePath: 'app/initscope.cjs',
    });
    expect(validateManifest(zipManifest)).toBe(true);

    const exeManifest = createReleaseManifest({
      version: '0.1.0-alpha.1',
      commit,
      artifactPath: exeArtifactPath,
      kind: 'exe',
    });
    expect(validateManifest(exeManifest)).toBe(true);
  });

  it('signs and verifies canonical manifest bytes with RSA-SHA256 and rejects tampering or wrong keys', () => {
    const commit = '28ebe6d72a52b2870abf82b75a8da56d8b166d9f';
    const manifest = createReleaseManifest({
      version: '0.1.0-alpha.2',
      commit,
      artifactPath: zipArtifactPath,
      kind: 'zip',
      entryRelativePath: 'app/initscope.cjs',
    });

    const bytes = Buffer.from(serializeReleaseManifest(manifest), 'utf8');
    const keyPair = generateTestSigningKeyPair();
    const wrongKeyPair = generateTestSigningKeyPair();
    const signature = signManifestBytes(bytes, keyPair.privateKey);

    expect(verifyManifestBytes(bytes, signature, keyPair.publicKey)).toBe(true);
    expect(verifyManifestBytes(bytes, signature, wrongKeyPair.publicKey)).toBe(false);

    const tampered = Buffer.from(
      serializeReleaseManifest({ ...manifest, version: '0.1.0-alpha.3' }),
      'utf8',
    );
    expect(verifyManifestBytes(tampered, signature, keyPair.publicKey)).toBe(false);
    expect(verifyManifestBytes(bytes, '', keyPair.publicKey)).toBe(false);
  });

  it('rejects non-alpha versions, invalid commits, unsafe filenames, and missing entryRelativePath', () => {
    const commit = '28ebe6d72a52b2870abf82b75a8da56d8b166d9f';

    expect(() =>
      createReleaseManifest({
        version: '1.0.0',
        commit,
        artifactPath: zipArtifactPath,
        kind: 'zip',
        entryRelativePath: 'app/initscope.cjs',
      }),
    ).toThrow(/alpha/i);

    expect(() =>
      createReleaseManifest({
        version: '0.1.0-alpha.1',
        commit: 'short',
        artifactPath: zipArtifactPath,
        kind: 'zip',
        entryRelativePath: 'app/initscope.cjs',
      }),
    ).toThrow(/commit/i);

    expect(() =>
      createReleaseManifest({
        version: '0.1.0-alpha.1',
        commit,
        artifactPath: zipArtifactPath,
        artifactFilename: '../evil.zip',
        kind: 'zip',
        entryRelativePath: 'app/initscope.cjs',
      }),
    ).toThrow(/filename/i);

    expect(
      validateManifest({
        schemaVersion: '1.0',
        version: '0.1.0-alpha.1',
        channel: 'alpha',
        commit,
        platform: 'win32',
        arch: 'x64',
        artifact: {
          filename: 'initscope-win-x64.zip',
          kind: 'zip',
          size: 123,
          sha256: 'a'.repeat(64),
        },
      }),
    ).toBe(false);
  });
});
