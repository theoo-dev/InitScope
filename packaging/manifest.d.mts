import type { KeyObject } from 'node:crypto';

export interface ReleaseManifestArtifact {
  readonly filename: string;
  readonly kind: 'exe' | 'zip';
  readonly entryRelativePath?: string;
  readonly size: number;
  readonly sha256: string;
}

export interface ReleaseManifest {
  readonly schemaVersion: '1.0';
  readonly version: string;
  readonly channel: 'alpha';
  /** Exact Git commit object ID (40-char lowercase SHA-1 or 64-char lowercase SHA-256). */
  readonly commit: string;
  readonly platform: 'win32';
  readonly arch: 'x64';
  readonly signingKeyId: string;
  readonly artifact: ReleaseManifestArtifact;
}

export interface CreateReleaseManifestInput {
  readonly version: string;
  /** Exact Git commit object ID (40-char lowercase SHA-1 or 64-char lowercase SHA-256). */
  readonly commit: string;
  readonly artifactPath: string;
  readonly artifactFilename?: string;
  readonly kind: 'exe' | 'zip';
  readonly entryRelativePath?: string;
  readonly signingKeyId: string;
  readonly platform?: 'win32';
  readonly arch?: 'x64';
}

export interface PublicKeyJwk {
  readonly n: string;
  readonly e: string;
}

export interface TestSigningKeyPair {
  readonly keyId: string;
  readonly publicKey: KeyObject;
  readonly privateKey: KeyObject;
  readonly publicKeyJwk: PublicKeyJwk;
}

export interface ChecksumEntry {
  readonly filename: string;
  readonly sha256: string;
}

export const ALPHA_VERSION_PATTERN: RegExp;
/** Matches exact lowercase Git commit object IDs (40-char SHA-1 or 64-char SHA-256). */
export const COMMIT_SHA_PATTERN: RegExp;
export const SHA256_PATTERN: RegExp;
export const KEY_ID_PATTERN: RegExp;
export const ARTIFACT_FILENAME_PATTERN: RegExp;
export const ENTRY_RELATIVE_PATH_PATTERN: RegExp;
export const DEFAULT_PRIVATE_KEY_ENV_VAR: string;
export const MIN_RSA_MODULUS_BITS: number;

export function sha256FileHex(filePath: string): string;
export function createReleaseManifest(input: CreateReleaseManifestInput): ReleaseManifest;
export function serializeReleaseManifest(manifest: ReleaseManifest): string;
export function formatSha256Checksums(entries: readonly ChecksumEntry[]): string;
export function exportPublicKeyJwk(keyObject: KeyObject): PublicKeyJwk;
export function loadPrivateKeyFromEnv(
  envVarName?: string,
  env?: Readonly<Record<string, string | undefined>>,
): KeyObject;
export function generateTestSigningKeyPair(keyId?: string): TestSigningKeyPair;
export function signManifestBytes(manifestBytes: Buffer, privateKey: KeyObject): string;
export function verifyManifestBytes(
  manifestBytes: Buffer,
  signatureBase64: string,
  publicKey: KeyObject,
): boolean;
