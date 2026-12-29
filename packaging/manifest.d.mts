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
  readonly commit: string;
  readonly platform: string;
  readonly arch: string;
  readonly artifact: ReleaseManifestArtifact;
}

export interface CreateReleaseManifestInput {
  readonly version: string;
  readonly commit: string;
  readonly artifactPath: string;
  readonly artifactFilename?: string;
  readonly kind: 'exe' | 'zip';
  readonly entryRelativePath?: string;
  readonly platform?: string;
  readonly arch?: string;
}

export interface TestSigningKeyPair {
  readonly publicKey: KeyObject;
  readonly privateKey: KeyObject;
  readonly publicKeyJwk: {
    readonly n: string;
    readonly e: string;
  };
}

export const ALPHA_VERSION_PATTERN: RegExp;
export const COMMIT_SHA_PATTERN: RegExp;
export const SHA256_PATTERN: RegExp;
export const ARTIFACT_FILENAME_PATTERN: RegExp;
export const ENTRY_RELATIVE_PATH_PATTERN: RegExp;

export function sha256FileHex(filePath: string): string;
export function createReleaseManifest(input: CreateReleaseManifestInput): ReleaseManifest;
export function serializeReleaseManifest(manifest: ReleaseManifest): string;
export function generateTestSigningKeyPair(): TestSigningKeyPair;
export function signManifestBytes(manifestBytes: Buffer, privateKey: KeyObject): string;
export function verifyManifestBytes(
  manifestBytes: Buffer,
  signatureBase64: string,
  publicKey: KeyObject,
): boolean;
