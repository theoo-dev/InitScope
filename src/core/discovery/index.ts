export {
  DEFAULT_DISCOVERY_LIMITS,
  defaultDiscoveryClock,
  defaultDiscoveryFs,
  type DiscoveryClock,
  type DiscoveryDiagnostic,
  type DiscoveryDiagnosticCode,
  type DiscoveryDirentLike,
  type DiscoveryFileHandle,
  type DiscoveryFileSnapshot,
  type DiscoveryFsAdapter,
  type DiscoveryLimits,
  type DiscoveryLstatLike,
  type DiscoveryOptions,
  type DiscoveryResult,
  type DiscoveryStatLike,
  type DiscoveryStats,
  type DiscoveryTruncationReason,
  type SafeReadFailureReason,
  type SafeReadOptions,
  type SafeReadResult,
} from './types.js';

export {
  DiscoveryError,
  assertPathWithinRoot,
  getNodeErrorCode,
  isPathWithinRoot,
  normalizeExtension,
  resolveRepositoryRoot,
  toRepositoryRelativePosixPath,
  type DiscoveryErrorCode,
  type ResolveRepositoryRootOptions,
} from './root.js';

export {
  DEFAULT_EXCLUDED_DIRECTORIES,
  createConfigExclusionMatcher,
  createGitignoreLayer,
  isDefaultExcludedDirectory,
  isExcludedByConfig,
  isIgnoredByGitignoreLayers,
  isSensitiveFilePath,
  normalizeExcludePattern,
  type ConfigExclusionMatcher,
  type GitignoreLayer,
  type SensitiveFileCheck,
} from './exclusions.js';

export { discoverRepository } from './walker.js';

export {
  isBinaryBuffer,
  readBoundedUtf8File,
  readRepositoryTextFile,
  type BoundedUtf8ReadResult,
} from './safe-reader.js';
