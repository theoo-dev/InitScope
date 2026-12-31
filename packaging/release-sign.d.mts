import type { ReleaseManifest } from './manifest.mjs';

export interface GenerateAndSignReleaseAssetsInput {
  readonly version: string;
  /** Exact Git commit object ID (40-char lowercase SHA-1 or 64-char lowercase SHA-256). */
  readonly commit: string;
  readonly artifactPath: string;
  readonly artifactFilename?: string;
  readonly kind?: 'exe' | 'zip';
  readonly entryRelativePath?: string;
  readonly signingKeyId: string;
  readonly outputDir: string;
  readonly privateKeyEnvVar?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

export interface SignedReleaseAssetsResult {
  readonly manifest: ReleaseManifest;
  readonly manifestPath: string;
  readonly signaturePath: string;
  readonly checksumsPath: string;
}

export function generateAndSignReleaseAssets(
  input: GenerateAndSignReleaseAssetsInput,
): SignedReleaseAssetsResult;
