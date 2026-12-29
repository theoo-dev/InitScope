import { createHash, generateKeyPairSync, sign, verify } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';

export const ALPHA_VERSION_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)-alpha(?:\.(0|[1-9]\d*))?$/;
export const COMMIT_SHA_PATTERN = /^[0-9a-f]{40}$/;
export const SHA256_PATTERN = /^[0-9a-f]{64}$/;
export const ARTIFACT_FILENAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*\.(?:exe|zip)$/;
export const ENTRY_RELATIVE_PATH_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]*\.(?:exe|cjs)$/;

export function sha256FileHex(filePath) {
  const hash = createHash('sha256');
  hash.update(readFileSync(filePath));
  return hash.digest('hex');
}

export function createReleaseManifest({
  version,
  commit,
  artifactPath,
  artifactFilename,
  kind,
  entryRelativePath,
  platform = 'win32',
  arch = 'x64',
}) {
  if (!ALPHA_VERSION_PATTERN.test(version)) {
    throw new Error(`Invalid alpha release version: ${version}`);
  }
  if (!COMMIT_SHA_PATTERN.test(commit)) {
    throw new Error(`Invalid commit SHA (expected 40 lowercase hex chars): ${commit}`);
  }
  const filename = artifactFilename ?? path.basename(artifactPath);
  if (
    !ARTIFACT_FILENAME_PATTERN.test(filename) ||
    filename.includes('..') ||
    filename.includes('/') ||
    filename.includes('\\')
  ) {
    throw new Error(`Invalid artifact filename: ${filename}`);
  }
  if (kind !== 'exe' && kind !== 'zip') {
    throw new Error(`Unsupported artifact kind: ${kind}`);
  }
  if (kind === 'exe' && !filename.endsWith('.exe')) {
    throw new Error(`Executable artifact filename must end with .exe: ${filename}`);
  }
  if (kind === 'zip' && !filename.endsWith('.zip')) {
    throw new Error(`ZIP artifact filename must end with .zip: ${filename}`);
  }

  const stat = statSync(artifactPath);
  if (stat.size <= 0) {
    throw new Error(`Artifact file is empty: ${artifactPath}`);
  }

  const artifact = {
    filename,
    kind,
    ...(kind === 'zip' ? { entryRelativePath } : {}),
    size: stat.size,
    sha256: sha256FileHex(artifactPath),
  };

  if (platform !== 'win32') {
    throw new Error(`Unsupported release platform: ${platform}`);
  }
  if (arch !== 'x64') {
    throw new Error(`Unsupported release architecture: ${arch}`);
  }
  if (kind === 'zip') {
    if (
      typeof entryRelativePath !== 'string' ||
      !ENTRY_RELATIVE_PATH_PATTERN.test(entryRelativePath) ||
      entryRelativePath.includes('..') ||
      entryRelativePath.includes('\\') ||
      entryRelativePath.startsWith('/')
    ) {
      throw new Error(`Invalid entryRelativePath for ZIP artifact: ${String(entryRelativePath)}`);
    }
  } else if (entryRelativePath !== undefined) {
    throw new Error('entryRelativePath is not permitted for exe artifacts.');
  }

  return {
    schemaVersion: '1.0',
    version,
    channel: 'alpha',
    commit,
    platform,
    arch,
    artifact,
  };
}

export function serializeReleaseManifest(manifest) {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

/**
 * Generates an ephemeral RSA-2048 keypair intended ONLY for automated tests and local fixtures.
 * Production signing keys are established exclusively in Phase 16 outside source control.
 */
export function generateTestSigningKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = publicKey.export({ format: 'jwk' });
  return {
    publicKey,
    privateKey,
    publicKeyJwk: {
      n: String(jwk.n),
      e: String(jwk.e),
    },
  };
}

export function signManifestBytes(manifestBytes, privateKey) {
  return sign('sha256', manifestBytes, privateKey).toString('base64');
}

export function verifyManifestBytes(manifestBytes, signatureBase64, publicKey) {
  if (typeof signatureBase64 !== 'string' || signatureBase64.trim().length === 0) {
    return false;
  }
  const sigBuffer = Buffer.from(signatureBase64.trim(), 'base64');
  return verify('sha256', manifestBytes, publicKey, sigBuffer);
}
