import { createHash, createPrivateKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { closeSync, openSync, readSync, statSync } from 'node:fs';
import path from 'node:path';

export const ALPHA_VERSION_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)-alpha(?:\.(0|[1-9]\d*))?$/;
export const COMMIT_SHA_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
export const SHA256_PATTERN = /^[0-9a-f]{64}$/;
export const KEY_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{1,63}$/;
export const ARTIFACT_FILENAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*\.(?:exe|zip)$/;
export const ENTRY_RELATIVE_PATH_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]*\.(?:exe|cjs)$/;
export const DEFAULT_PRIVATE_KEY_ENV_VAR = 'INITSCOPE_RELEASE_PRIVATE_KEY_BASE64';
export const MIN_RSA_MODULUS_BITS = 2048;

const HASH_CHUNK_BYTES = 64 * 1024;

export function sha256FileHex(filePath) {
  const hash = createHash('sha256');
  const fd = openSync(filePath, 'r');
  try {
    const buffer = Buffer.allocUnsafe(HASH_CHUNK_BYTES);
    while (true) {
      const bytesRead = readSync(fd, buffer, 0, buffer.length, null);
      if (bytesRead === 0) {
        break;
      }
      hash.update(bytesRead === buffer.length ? buffer : buffer.subarray(0, bytesRead));
    }
    return hash.digest('hex');
  } finally {
    closeSync(fd);
  }
}

export function createReleaseManifest({
  version,
  commit,
  artifactPath,
  artifactFilename,
  kind,
  entryRelativePath,
  signingKeyId,
  platform = 'win32',
  arch = 'x64',
}) {
  // Validate all metadata before touching disk.
  if (typeof version !== 'string' || !ALPHA_VERSION_PATTERN.test(version)) {
    throw new Error(`Invalid alpha release version: ${String(version)}`);
  }
  if (typeof commit !== 'string' || !COMMIT_SHA_PATTERN.test(commit)) {
    throw new Error(
      `Invalid commit SHA (expected 40-char SHA-1 or 64-char SHA-256 lowercase hex): ${String(commit)}`,
    );
  }
  if (platform !== 'win32') {
    throw new Error(`Unsupported release platform: ${String(platform)}`);
  }
  if (arch !== 'x64') {
    throw new Error(`Unsupported release architecture: ${String(arch)}`);
  }
  if (typeof signingKeyId !== 'string' || !KEY_ID_PATTERN.test(signingKeyId)) {
    throw new Error(`Invalid signingKeyId: ${String(signingKeyId)}`);
  }
  if (typeof artifactPath !== 'string' || artifactPath.length === 0) {
    throw new Error('artifactPath is required.');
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
    throw new Error(`Unsupported artifact kind: ${String(kind)}`);
  }
  if (kind === 'exe' && !filename.endsWith('.exe')) {
    throw new Error(`Executable artifact filename must end with .exe: ${filename}`);
  }
  if (kind === 'zip' && !filename.endsWith('.zip')) {
    throw new Error(`ZIP artifact filename must end with .zip: ${filename}`);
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

  const stat = statSync(artifactPath);
  if (stat.size <= 0) {
    throw new Error(`Artifact file is empty: ${artifactPath}`);
  }

  const artifact =
    kind === 'zip'
      ? {
          filename,
          kind,
          entryRelativePath,
          size: stat.size,
          sha256: sha256FileHex(artifactPath),
        }
      : {
          filename,
          kind,
          size: stat.size,
          sha256: sha256FileHex(artifactPath),
        };

  return {
    schemaVersion: '1.0',
    version,
    channel: 'alpha',
    commit,
    platform,
    arch,
    signingKeyId,
    artifact,
  };
}

/**
 * Canonical serialization for release-manifest.json:
 * - UTF-8 without BOM
 * - Explicit fixed property order
 * - 2-space indentation
 * - LF (\n) line endings with a single trailing newline
 *
 * The exact byte sequence returned here is the exact byte sequence signed and distributed.
 */
export function serializeReleaseManifest(manifest) {
  const canonicalArtifact =
    manifest.artifact.kind === 'zip'
      ? {
          filename: manifest.artifact.filename,
          kind: manifest.artifact.kind,
          entryRelativePath: manifest.artifact.entryRelativePath,
          size: manifest.artifact.size,
          sha256: manifest.artifact.sha256,
        }
      : {
          filename: manifest.artifact.filename,
          kind: manifest.artifact.kind,
          size: manifest.artifact.size,
          sha256: manifest.artifact.sha256,
        };

  const canonical = {
    schemaVersion: manifest.schemaVersion,
    version: manifest.version,
    channel: manifest.channel,
    commit: manifest.commit,
    platform: manifest.platform,
    arch: manifest.arch,
    signingKeyId: manifest.signingKeyId,
    artifact: canonicalArtifact,
  };

  return `${JSON.stringify(canonical, null, 2).replaceAll('\r\n', '\n')}\n`;
}

/**
 * Formats a human-readable SHA256SUMS.txt file in standard sha256sum format:
 * `<64-char-lowercase-sha256>  <filename>\n`, ordinally sorted by filename, UTF-8 LF.
 * Checksums detect corruption only and do not authenticate the publisher by themselves.
 */
export function formatSha256Checksums(entries) {
  const seen = new Set();
  const normalized = entries.map((entry) => {
    if (
      typeof entry.filename !== 'string' ||
      entry.filename.length === 0 ||
      entry.filename.includes('/') ||
      entry.filename.includes('\\') ||
      entry.filename.includes('\r') ||
      entry.filename.includes('\n') ||
      entry.filename.includes('..')
    ) {
      throw new Error(`Invalid checksum filename: ${String(entry.filename)}`);
    }
    if (seen.has(entry.filename)) {
      throw new Error(`Duplicate checksum filename: ${entry.filename}`);
    }
    seen.add(entry.filename);
    if (typeof entry.sha256 !== 'string' || !SHA256_PATTERN.test(entry.sha256)) {
      throw new Error(`Invalid SHA-256 digest for ${entry.filename}`);
    }
    return { filename: entry.filename, sha256: entry.sha256 };
  });

  normalized.sort((a, b) => (a.filename === b.filename ? 0 : a.filename < b.filename ? -1 : 1));
  return normalized.map((entry) => `${entry.sha256}  ${entry.filename}\n`).join('');
}

export function exportPublicKeyJwk(keyObject) {
  const jwk = keyObject.export({ format: 'jwk' });
  if (typeof jwk.n !== 'string' || typeof jwk.e !== 'string') {
    throw new Error('Expected RSA key exporting JWK modulus (n) and exponent (e).');
  }
  return { n: jwk.n, e: jwk.e };
}

/**
 * Loads a base64-encoded PKCS#8 PEM RSA private key from an environment variable.
 * Never logs or includes raw key material in error messages.
 */
export function loadPrivateKeyFromEnv(envVarName = DEFAULT_PRIVATE_KEY_ENV_VAR, env = process.env) {
  const encoded = env[envVarName];
  if (typeof encoded !== 'string' || encoded.trim().length === 0) {
    throw new Error(`Missing required signing key environment variable: ${envVarName}`);
  }

  const sanitized = encoded.replaceAll(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]+=*$/.test(sanitized)) {
    throw new Error(`Environment variable ${envVarName} is not valid base64.`);
  }

  let pem;
  try {
    pem = Buffer.from(sanitized, 'base64').toString('utf8');
  } catch {
    throw new Error(`Failed to decode base64 signing key from ${envVarName}.`);
  }

  let privateKey;
  try {
    privateKey = createPrivateKey({ key: pem, format: 'pem' });
  } catch {
    throw new Error(
      `Failed to parse PEM private key from ${envVarName}. Expected unencrypted RSA private key PEM.`,
    );
  }

  if (privateKey.asymmetricKeyType !== 'rsa') {
    throw new Error(`Unsupported signing key algorithm in ${envVarName}: expected RSA.`);
  }

  const modulusLength = privateKey.asymmetricKeyDetails?.modulusLength ?? 0;
  if (modulusLength < MIN_RSA_MODULUS_BITS) {
    throw new Error(
      `RSA signing key in ${envVarName} is too weak (${modulusLength} bits; minimum ${MIN_RSA_MODULUS_BITS}).`,
    );
  }

  return privateKey;
}

/**
 * Generates an ephemeral RSA-2048 keypair intended ONLY for automated tests and local fixtures.
 * Production signing keys are established exclusively by the owner outside source control.
 */
export function generateTestSigningKeyPair(keyId = 'test-alpha-key-1') {
  if (!KEY_ID_PATTERN.test(keyId)) {
    throw new Error(`Invalid test keyId: ${keyId}`);
  }
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  return {
    keyId,
    publicKey,
    privateKey,
    publicKeyJwk: exportPublicKeyJwk(publicKey),
  };
}

export function signManifestBytes(manifestBytes, privateKey) {
  return sign('sha256', manifestBytes, privateKey).toString('base64');
}

export function verifyManifestBytes(manifestBytes, signatureBase64, publicKey) {
  if (typeof signatureBase64 !== 'string') {
    return false;
  }
  const trimmed = signatureBase64.trim();
  if (trimmed.length === 0 || !/^[A-Za-z0-9+/]+=*$/.test(trimmed)) {
    return false;
  }
  const sigBuffer = Buffer.from(trimmed, 'base64');
  if (sigBuffer.length === 0) {
    return false;
  }
  return verify('sha256', manifestBytes, publicKey, sigBuffer);
}
