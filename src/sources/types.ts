import type {
  RepositoryIdentity,
  ScanReportProject,
  ScanReportSource,
} from '../core/domain/index.js';

export type AcquisitionProgressStageId =
  | 'validate_repo'
  | 'resolve_ref'
  | 'download_archive'
  | 'inspect_archive'
  | 'extract_archive'
  | 'cleanup_workspace';

export type AcquisitionProgressStatus = 'started' | 'completed';

export interface AcquisitionProgressEvent {
  readonly stage: AcquisitionProgressStageId;
  readonly label: string;
  readonly status: AcquisitionProgressStatus;
}

export type AcquisitionProgressCallback = (event: AcquisitionProgressEvent) => void;

export type WorkspaceCleanupResult =
  | { readonly cleaned: true }
  | {
      readonly cleaned: false;
      readonly warning: string;
      readonly cause?: unknown;
    };

/**
 * Reusable source-resolution contract shared by local directory scans and
 * public GitHub repository snapshot scans.
 */
export interface ResolvedScanSource {
  readonly kind: ScanReportSource['kind'];
  readonly localScanRoot: string;
  readonly provenance: ScanReportSource;
  readonly repositoryIdentity: RepositoryIdentity;
  /** Optional explicit report project metadata (used for remote scans to avoid exposing temp dir names). */
  readonly projectMetadata?: ScanReportProject;
  readonly ownsTemporaryWorkspace: boolean;
  /** Idempotently releases any temporary workspace owned by this source. */
  cleanup(): Promise<WorkspaceCleanupResult>;
}

/**
 * Safety limits enforced during GitHub archive download, inspection, and extraction.
 */
export interface ArchiveSafetyLimits {
  /** Maximum compressed `.tar.gz` download size in bytes. */
  readonly maxCompressedBytes: number;
  /** Maximum total expanded bytes across all regular files. */
  readonly maxExpandedBytes: number;
  /** Maximum size of any single extracted regular file in bytes. */
  readonly maxFileBytes: number;
  /** Maximum total number of archive file and directory entries. */
  readonly maxEntryCount: number;
  /** Maximum length of a repository-relative extracted POSIX path. */
  readonly maxPathLength: number;
  /** Maximum directory depth of a repository-relative extracted path. */
  readonly maxPathDepth: number;
  /** Maximum total decompressed tar byte stream length (defeats gzip bombs). */
  readonly maxDecompressedStreamBytes: number;
}

export const DEFAULT_ARCHIVE_LIMITS: ArchiveSafetyLimits = {
  maxCompressedBytes: 50 * 1024 * 1024, // 50 MiB
  maxExpandedBytes: 200 * 1024 * 1024, // 200 MiB
  maxFileBytes: 10 * 1024 * 1024, // 10 MiB
  maxEntryCount: 20_000,
  maxPathLength: 240,
  maxPathDepth: 40,
  maxDecompressedStreamBytes: 256 * 1024 * 1024, // 256 MiB
};

export const DEFAULT_GITHUB_API_TIMEOUT_MS = 15_000;
export const DEFAULT_GITHUB_DOWNLOAD_TIMEOUT_MS = 60_000;

export type GitHubFetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface GitHubAcquisitionOptions {
  readonly fetch?: GitHubFetchLike;
  readonly tempBaseDir?: string;
  readonly archiveLimits?: Partial<ArchiveSafetyLimits>;
  readonly apiTimeoutMs?: number;
  readonly downloadTimeoutMs?: number;
  readonly toolVersion?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly historyDir?: string;
  readonly excludeRoots?: readonly string[];
  readonly onProgress?: AcquisitionProgressCallback;
  /** Invoked safely when acquisition fails and temporary workspace cleanup also fails. */
  readonly onCleanupWarning?: (warning: string) => void;
  readonly signal?: AbortSignal;
}

export interface ParsedGitHubRepository {
  readonly owner: string;
  readonly repo: string;
  readonly fullName: string;
  readonly repositoryUrl: string;
}

export interface ResolvedGitHubReference {
  readonly owner: string;
  readonly repo: string;
  readonly repository: string;
  readonly repositoryUrl: string;
  readonly defaultBranch: string;
  readonly requestedRef: string;
  readonly resolvedCommit: string;
  readonly branch?: string;
}
