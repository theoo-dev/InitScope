import path from 'node:path';

import type { ResolvedScanSource } from '../types.js';

/**
 * Resolves a local repository directory into the shared `ResolvedScanSource`
 * contract without owning or cleaning up the caller's directory.
 */
export function resolveLocalScanSource(localScanRoot: string): ResolvedScanSource {
  const name = path.basename(localScanRoot) || localScanRoot;
  return {
    kind: 'local',
    localScanRoot,
    provenance: { kind: 'local' },
    repositoryIdentity: {
      name,
      rootPath: localScanRoot,
    },
    ownsTemporaryWorkspace: false,
    cleanup: async () => ({ cleaned: true }),
  };
}
