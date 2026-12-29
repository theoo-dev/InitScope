import type { BuildPortableOptions, BuildPortableRuntimeResult } from './build-portable.mjs';

export const PORTABLE_RUNTIME_DIR: string;
export function buildPortableRuntimePrototype(
  options?: BuildPortableOptions,
): Promise<BuildPortableRuntimeResult>;
