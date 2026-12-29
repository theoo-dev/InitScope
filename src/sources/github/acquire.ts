import {
  DEFAULT_ARCHIVE_LIMITS,
  type AcquisitionProgressStageId,
  type GitHubAcquisitionOptions,
  type ResolvedScanSource,
  type WorkspaceCleanupResult,
} from '../types.js';
import { assertNotAborted } from './abort.js';
import { extractInspectedTarGzArchive, inspectTarGzArchive } from './archive.js';
import { downloadGitHubArchive, resolveGitHubReference } from './client.js';
import { parseGitHubRef, parseGitHubRepositoryInput } from './input.js';
import { createTemporaryWorkspace, type TemporaryWorkspace } from './workspace.js';

export interface AcquireGitHubSourceInput {
  readonly repository: string;
  readonly ref?: string;
}

/**
 * Acquires a public GitHub repository snapshot into an isolated temporary
 * workspace:
 * 1. Validate repository URL or `owner/repo` shorthand (and optional ref).
 * 2. Resolve the requested ref (or default branch) to an immutable 40-char SHA.
 * 3. Download the `.tar.gz` archive over HTTPS from allowlisted GitHub hosts.
 * 4. Inspect archive entries and limits without writing files.
 * 5. Safely extract regular files into an isolated workspace.
 *
 * Cleans up the temporary workspace automatically if any acquisition step fails
 * or is cancelled. On success, the caller MUST invoke `source.cleanup()` in a
 * `finally` block after scanning and persisting history.
 */
export async function acquireGitHubScanSource(
  input: AcquireGitHubSourceInput,
  options: GitHubAcquisitionOptions = {},
): Promise<ResolvedScanSource> {
  const signal = options.signal;
  const emit = (
    stage: AcquisitionProgressStageId,
    label: string,
    status: 'started' | 'completed',
  ): void => {
    options.onProgress?.({ stage, label, status });
  };
  const limits = { ...DEFAULT_ARCHIVE_LIMITS, ...options.archiveLimits };

  assertNotAborted(signal);
  emit('validate_repo', 'Validating GitHub repository input', 'started');
  const parsedRepo = parseGitHubRepositoryInput(input.repository);
  const validatedRef = input.ref !== undefined ? parseGitHubRef(input.ref) : undefined;
  emit('validate_repo', 'Validating GitHub repository input', 'completed');

  assertNotAborted(signal);
  emit('resolve_ref', 'Resolving repository reference', 'started');
  const resolvedRef = await resolveGitHubReference(parsedRepo, validatedRef, options);
  emit('resolve_ref', 'Resolving repository reference', 'completed');

  assertNotAborted(signal);
  const workspace: TemporaryWorkspace = await createTemporaryWorkspace({
    tempBaseDir: options.tempBaseDir,
    env: options.env,
    historyDir: options.historyDir,
    excludeRoots: options.excludeRoots,
  });

  try {
    assertNotAborted(signal);
    emit('download_archive', 'Downloading repository archive', 'started');
    await downloadGitHubArchive(resolvedRef, workspace.archivePath, {
      ...options,
      limits,
    });
    emit('download_archive', 'Downloading repository archive', 'completed');

    assertNotAborted(signal);
    emit('inspect_archive', 'Inspecting archive safety and limits', 'started');
    await inspectTarGzArchive(workspace.archivePath, limits, signal);
    emit('inspect_archive', 'Inspecting archive safety and limits', 'completed');

    assertNotAborted(signal);
    emit('extract_archive', 'Extracting repository snapshot', 'started');
    const extracted = await extractInspectedTarGzArchive(
      workspace.archivePath,
      workspace.extractRootDir,
      limits,
      signal,
    );
    emit('extract_archive', 'Extracting repository snapshot', 'completed');

    return {
      kind: 'github',
      localScanRoot: extracted.extractedRootPath,
      provenance: {
        kind: 'github',
        repository: resolvedRef.repository,
        repositoryUrl: resolvedRef.repositoryUrl,
        requestedRef: resolvedRef.requestedRef,
        resolvedCommit: resolvedRef.resolvedCommit,
      },
      repositoryIdentity: {
        name: resolvedRef.repo,
        remoteUrl: resolvedRef.repositoryUrl,
        commit: resolvedRef.resolvedCommit,
        ...(resolvedRef.branch !== undefined ? { branch: resolvedRef.branch } : {}),
      },
      projectMetadata: {
        name: resolvedRef.repo,
        commit: resolvedRef.resolvedCommit,
        ...(resolvedRef.branch !== undefined ? { branch: resolvedRef.branch } : {}),
      },
      ownsTemporaryWorkspace: true,
      cleanup: async (): Promise<WorkspaceCleanupResult> => {
        emit('cleanup_workspace', 'Cleaning temporary files', 'started');
        const result = await workspace.cleanup();
        emit('cleanup_workspace', 'Cleaning temporary files', 'completed');
        return result;
      },
    };
  } catch (error) {
    const cleanupResult = await workspace.cleanup();
    if (!cleanupResult.cleaned) {
      options.onCleanupWarning?.(cleanupResult.warning);
    }
    throw error;
  }
}
