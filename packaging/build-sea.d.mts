export interface BuildSeaResult {
  readonly strategy: 'node-sea';
  readonly outputDir: string;
  readonly exePath: string;
  readonly seaConfigPath: string;
  readonly sizeBytes: number;
  readonly buildDurationMs: number;
  readonly nodeVersion: string;
  readonly version: string;
}

export interface BuildSeaOptions {
  readonly outputDir?: string;
}

export const SEA_OUTPUT_DIR: string;
export function supportsNativeBuildSea(nodeVersion?: string): boolean;
export function buildSeaPrototype(options?: BuildSeaOptions): Promise<BuildSeaResult>;
