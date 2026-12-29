export interface BuildPortableRuntimeResult {
  readonly strategy: 'portable-runtime';
  readonly outputDir: string;
  readonly packageDir: string;
  readonly nodeExePath: string;
  readonly appEntryPath: string;
  readonly cmdShimPath: string;
  readonly zipPath: string;
  readonly unpackedSizeBytes: number;
  readonly zipSizeBytes: number;
  readonly entryCount: number;
  readonly buildDurationMs: number;
  readonly nodeVersion: string;
  readonly version: string;
}

export interface BuildPortableOptions {
  readonly outputDir?: string;
}

export const PORTABLE_OUTPUT_DIR: string;
export function buildPortableArtifact(
  options?: BuildPortableOptions,
): Promise<BuildPortableRuntimeResult>;
