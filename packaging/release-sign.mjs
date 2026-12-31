import { createPublicKey } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';

import {
  DEFAULT_PRIVATE_KEY_ENV_VAR,
  KEY_ID_PATTERN,
  createReleaseManifest,
  formatSha256Checksums,
  loadPrivateKeyFromEnv,
  serializeReleaseManifest,
  sha256FileHex,
  signManifestBytes,
  verifyManifestBytes,
} from './manifest.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST_SCHEMA_PATH = path.join(REPO_ROOT, 'schemas', 'release-manifest.schema.json');

/**
 * Generates canonical release-manifest.json, detached release-manifest.json.sig,
 * and SHA256SUMS.txt from the final built artifact, then self-verifies the outputs.
 *
 * The private key is read strictly from environment (never CLI arguments or logs).
 */
export function generateAndSignReleaseAssets({
  version,
  commit,
  artifactPath,
  artifactFilename,
  kind = 'zip',
  entryRelativePath = 'app/initscope.cjs',
  signingKeyId,
  outputDir,
  privateKeyEnvVar = DEFAULT_PRIVATE_KEY_ENV_VAR,
  env = process.env,
}) {
  if (typeof signingKeyId !== 'string' || !KEY_ID_PATTERN.test(signingKeyId)) {
    throw new Error(
      `Invalid or missing signingKeyId (${String(signingKeyId)}). Provide --key-id or INITSCOPE_RELEASE_KEY_ID.`,
    );
  }
  if (typeof outputDir !== 'string' || outputDir.length === 0) {
    throw new Error('outputDir is required.');
  }

  const privateKey = loadPrivateKeyFromEnv(privateKeyEnvVar, env);
  const publicKey = createPublicKey(privateKey);

  const manifest = createReleaseManifest({
    version,
    commit,
    artifactPath,
    artifactFilename,
    kind,
    entryRelativePath: kind === 'zip' ? entryRelativePath : undefined,
    signingKeyId,
  });

  const manifestText = serializeReleaseManifest(manifest);
  const manifestBytes = Buffer.from(manifestText, 'utf8');

  const schema = JSON.parse(readFileSync(MANIFEST_SCHEMA_PATH, 'utf8'));
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  const validate = ajv.compile(schema);
  if (!validate(JSON.parse(manifestText))) {
    const details = (validate.errors ?? [])
      .map((e) => `${e.instancePath}: ${e.message}`)
      .join('; ');
    throw new Error(`Generated release manifest failed schema validation: ${details}`);
  }

  const signatureBase64 = signManifestBytes(manifestBytes, privateKey);

  const resolvedOutDir = path.resolve(outputDir);
  mkdirSync(resolvedOutDir, { recursive: true });

  const manifestPath = path.join(resolvedOutDir, 'release-manifest.json');
  const signaturePath = path.join(resolvedOutDir, 'release-manifest.json.sig');
  const checksumsPath = path.join(resolvedOutDir, 'SHA256SUMS.txt');

  try {
    writeFileSync(manifestPath, manifestBytes);
    writeFileSync(signaturePath, `${signatureBase64}\n`, 'utf8');

    // Self-verify exact bytes written to disk.
    const writtenManifestBytes = readFileSync(manifestPath);
    const writtenSignature = readFileSync(signaturePath, 'utf8');
    if (!verifyManifestBytes(writtenManifestBytes, writtenSignature, publicKey)) {
      throw new Error('Post-write signature self-verification failed.');
    }
    const artifactDigest = sha256FileHex(artifactPath);
    if (artifactDigest !== manifest.artifact.sha256) {
      throw new Error('Artifact digest changed during manifest generation.');
    }

    const checksumsText = formatSha256Checksums([
      { filename: manifest.artifact.filename, sha256: manifest.artifact.sha256 },
      { filename: 'release-manifest.json', sha256: sha256FileHex(manifestPath) },
      { filename: 'release-manifest.json.sig', sha256: sha256FileHex(signaturePath) },
    ]);
    writeFileSync(checksumsPath, checksumsText, 'utf8');
  } catch (error) {
    rmSync(manifestPath, { force: true });
    rmSync(signaturePath, { force: true });
    rmSync(checksumsPath, { force: true });
    throw error;
  }

  return {
    manifest,
    manifestPath,
    signaturePath,
    checksumsPath,
  };
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.toLowerCase().includes('private-key') || token.toLowerCase().includes('secret')) {
      const flagName = token.split('=')[0];
      throw new Error(
        `Refusing to accept key material via CLI argument '${flagName}'. Use ${DEFAULT_PRIVATE_KEY_ENV_VAR}.`,
      );
    }
    const next = argv[i + 1];
    if (token === '--version' && next !== undefined) {
      args.version = next;
      i += 1;
    } else if (token === '--commit' && next !== undefined) {
      args.commit = next;
      i += 1;
    } else if (token === '--artifact' && next !== undefined) {
      args.artifactPath = next;
      i += 1;
    } else if (token === '--key-id' && next !== undefined) {
      args.signingKeyId = next;
      i += 1;
    } else if (token === '--out-dir' && next !== undefined) {
      args.outputDir = next;
      i += 1;
    } else if (token === '--kind' && next !== undefined) {
      args.kind = next;
      i += 1;
    } else if (token === '--entry' && next !== undefined) {
      args.entryRelativePath = next;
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
    const signingKeyId = parsed.signingKeyId ?? process.env.INITSCOPE_RELEASE_KEY_ID;
    const result = generateAndSignReleaseAssets({
      version: parsed.version,
      commit: parsed.commit,
      artifactPath: parsed.artifactPath,
      kind: parsed.kind ?? 'zip',
      entryRelativePath: parsed.entryRelativePath ?? 'app/initscope.cjs',
      signingKeyId,
      outputDir: parsed.outputDir,
    });
    console.log(
      `Signed release manifest for ${result.manifest.version} (keyId=${result.manifest.signingKeyId}, sha256=${result.manifest.artifact.sha256}).`,
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
