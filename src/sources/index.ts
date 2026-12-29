export {
  SourceAcquisitionError,
  type SourceAcquisitionErrorCode,
  type SourceAcquisitionErrorOptions,
} from './errors.js';

export {
  DEFAULT_ARCHIVE_LIMITS,
  DEFAULT_GITHUB_API_TIMEOUT_MS,
  DEFAULT_GITHUB_DOWNLOAD_TIMEOUT_MS,
  type AcquisitionProgressCallback,
  type AcquisitionProgressEvent,
  type AcquisitionProgressStageId,
  type AcquisitionProgressStatus,
  type ArchiveSafetyLimits,
  type GitHubAcquisitionOptions,
  type GitHubFetchLike,
  type ParsedGitHubRepository,
  type ResolvedGitHubReference,
  type ResolvedScanSource,
  type WorkspaceCleanupResult,
} from './types.js';

export { resolveLocalScanSource } from './local/index.js';

export { parseGitHubRef, parseGitHubRepositoryInput } from './github/input.js';

export {
  GITHUB_API_HOSTS,
  GITHUB_ARCHIVE_HOSTS,
  downloadGitHubArchive,
  resolveGitHubReference,
} from './github/client.js';

export {
  extractTarGzArchive,
  inspectTarGzArchive,
  type ArchiveExtractionResult,
  type ArchiveInspectionSummary,
} from './github/archive.js';

export {
  createTemporaryWorkspace,
  type CreateTemporaryWorkspaceOptions,
  type TemporaryWorkspace,
} from './github/workspace.js';

export { acquireGitHubScanSource, type AcquireGitHubSourceInput } from './github/acquire.js';
