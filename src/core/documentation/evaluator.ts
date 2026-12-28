import path from 'node:path';

import { readRepositoryTextFile, type DiscoveryResult } from '../discovery/index.js';
import { normalizeFindings, type FileInventoryItem, type Finding } from '../domain/index.js';
import type {
  JavaGradleProjectMetadata,
  JavaMavenProjectMetadata,
  JavaWrapperMetadata,
  MarkdownDocumentMetadata,
  NodeProjectMetadata,
  RepositoryMetadataResult,
} from '../../parsers/index.js';
import { extractDocumentationSignals } from './extractor.js';
import {
  compareByDepthThenOrdinal,
  compareOrdinal,
  directoryOf,
  hasExcludedDirectorySegment,
  isAncestorDirectory,
  isValidRepoRelativePosixPath,
  truncateText,
} from './helpers.js';
import { DOCUMENTATION_RULES } from './rules.js';
import {
  validateDocumentationLimits,
  type DocumentationDiagnostic,
  type DocumentationEvaluationOptions,
  type DocumentationEvaluationResult,
  type DocumentationTruncationReason,
  type ExtractedDocumentCommand,
  type ExtractedDocumentRuntimeMention,
  type ExtractedFileReference,
  type ExtractedInstallCommand,
} from './types.js';

const SUPPORTED_DOC_BASENAMES: ReadonlySet<string> = new Set([
  'readme',
  'readme.md',
  'readme.markdown',
  'contributing',
  'contributing.md',
  'contributing.markdown',
]);

type ScopeResolution<T> =
  | { readonly status: 'matched'; readonly project: T }
  | { readonly status: 'ambiguous' }
  | { readonly status: 'none' };

type PackageManagerCorroboration = 'corroborated' | 'missing_evidence' | 'conflicting';

function isSupportedDocumentationPath(posixPath: string): boolean {
  return SUPPORTED_DOC_BASENAMES.has(path.posix.basename(posixPath).toLowerCase());
}

function makeFinding(params: {
  readonly ruleId: Finding['ruleId'];
  readonly status: Finding['status'];
  readonly severity: Finding['severity'];
  readonly title: string;
  readonly message: string;
  readonly evidence: string;
  readonly file: string;
  readonly line?: number;
  readonly recommendation: string;
  readonly confidence: NonNullable<Finding['confidence']>;
}): Finding {
  return {
    ruleId: params.ruleId,
    category: 'documentation',
    status: params.status,
    severity: params.severity,
    title: truncateText(params.title, 200),
    message: truncateText(params.message, 2000),
    evidence: truncateText(params.evidence, 500),
    file: params.file,
    ...(params.line !== undefined ? { line: params.line } : {}),
    recommendation: truncateText(params.recommendation, 1000),
    confidence: params.confidence,
  };
}

function resolveProjectScope<T extends { readonly directory: string }>(
  docDir: string,
  ecosystemProjects: readonly T[],
  allProjectDirsLower: ReadonlySet<string>,
): ScopeResolution<T> {
  const docDirLower = docDir.toLowerCase();

  // 1. Exact directory match
  const exact = ecosystemProjects.find((p) => p.directory.toLowerCase() === docDirLower);
  if (exact !== undefined) {
    return { status: 'matched', project: exact };
  }

  // 2. Walk strict ancestors upward, stopping if another ecosystem's project owns an ancestor.
  if (docDir !== '') {
    const segments = docDir.split('/');
    for (let len = segments.length - 1; len >= 0; len -= 1) {
      const ancestor = segments.slice(0, len).join('/');
      const ancestorLower = ancestor.toLowerCase();
      const ancestorMatch = ecosystemProjects.find(
        (p) => p.directory.toLowerCase() === ancestorLower,
      );
      if (ancestorMatch !== undefined) {
        return { status: 'matched', project: ancestorMatch };
      }
      if (allProjectDirsLower.has(ancestorLower)) {
        break;
      }
    }
  }

  // 3. No exact or ancestor match: detect descendant ecosystem projects or multi-project root ambiguity.
  const hasDescendantEcosystemProject = ecosystemProjects.some(
    (p) => p.directory.toLowerCase() !== docDirLower && isAncestorDirectory(docDir, p.directory),
  );
  if (hasDescendantEcosystemProject) {
    return { status: 'ambiguous' };
  }

  if (docDir === '') {
    const hasRootProject = allProjectDirsLower.has('');
    if (!hasRootProject && allProjectDirsLower.size > 0) {
      return { status: 'ambiguous' };
    }
  }

  return { status: 'none' };
}

function assessNodePackageManager(
  runner: 'npm' | 'pnpm' | 'yarn',
  project: NodeProjectMetadata,
): { readonly state: PackageManagerCorroboration; readonly summary: string } {
  const lockManagers = new Set<'npm' | 'pnpm' | 'yarn'>();
  for (const lockfile of project.lockfiles) {
    if (lockfile.type === 'npm' || lockfile.type === 'npm-shrinkwrap') {
      lockManagers.add('npm');
    } else {
      lockManagers.add(lockfile.type);
    }
  }

  const declaredPm = project.packageManager?.name;
  const knownDeclaredPm =
    declaredPm === 'npm' || declaredPm === 'pnpm' || declaredPm === 'yarn' ? declaredPm : undefined;

  const lockList = [...lockManagers].sort(compareOrdinal);
  const evidenceParts: string[] = [];
  if (lockList.length > 0) {
    evidenceParts.push(`lockfiles=[${lockList.join(',')}]`);
  }
  if (knownDeclaredPm !== undefined) {
    evidenceParts.push(`packageManager=${knownDeclaredPm}`);
  } else if (project.packageManager !== undefined) {
    evidenceParts.push('packageManager=unrecognized');
  }
  const summary =
    evidenceParts.length > 0 ? evidenceParts.join('; ') : 'no lockfile or packageManager';

  const hasOtherLockfile = lockList.some((m) => m !== runner);
  const hasConflictingDeclaredPm = knownDeclaredPm !== undefined && knownDeclaredPm !== runner;

  if (hasOtherLockfile || hasConflictingDeclaredPm) {
    return { state: 'conflicting', summary };
  }

  if (runner === 'pnpm' || runner === 'yarn') {
    const hasMatchingEvidence = lockManagers.has(runner) || knownDeclaredPm === runner;
    if (!hasMatchingEvidence) {
      return { state: 'missing_evidence', summary };
    }
  }

  return { state: 'corroborated', summary };
}

function describeUncertaintyReason(reason: ExtractedDocumentCommand['uncertainReason']): string {
  switch (reason) {
    case 'variable_reference':
      return 'contains environment or shell variable expansion';
    case 'custom_workspace_or_path_flag':
      return 'uses workspace, filter, or custom directory flags';
    case 'unclosed_code_fence':
      return 'appears inside an unclosed fenced code block';
    case 'unsupported_syntax':
    default:
      return 'uses unsupported shell chaining, placeholder, or argument syntax';
  }
}

function findWrapperForProject(
  tool: 'maven' | 'gradle',
  project: JavaMavenProjectMetadata | JavaGradleProjectMetadata,
  javaWrappers: readonly JavaWrapperMetadata[],
): JavaWrapperMetadata | undefined {
  if (project.wrapper !== undefined) {
    return project.wrapper;
  }
  const dirLower = project.directory.toLowerCase();
  return javaWrappers.find((w) => w.tool === tool && w.directory.toLowerCase() === dirLower);
}

/**
 * Evaluates documentation consistency across supported README and CONTRIBUTING files.
 * Strictly read-only: reads Markdown files only via Phase 3 `readRepositoryTextFile`,
 * checks file references against `discovery.files` inventory without opening them,
 * and never executes any documented command.
 */
export async function evaluateDocumentationConsistency(
  discovery: DiscoveryResult,
  metadata: RepositoryMetadataResult,
  options: DocumentationEvaluationOptions = {},
): Promise<DocumentationEvaluationResult> {
  const limits = validateDocumentationLimits(options.limits);

  const diagnostics: DocumentationDiagnostic[] = [];
  const truncatedReasonSet = new Set<DocumentationTruncationReason>();
  const limitations: string[] = [];
  const rawFindings: Finding[] = [];
  const seenFindingKeys = new Set<string>();
  let diagnosticsSuppressed = 0;
  let extraFindingsSuppressed = 0;

  const pushFinding = (finding: Finding): void => {
    const dedupKey = JSON.stringify([
      finding.ruleId,
      finding.category,
      finding.status,
      finding.severity,
      finding.file ?? null,
      finding.line ?? null,
      finding.title,
      finding.message,
      finding.evidence,
      finding.recommendation,
      finding.confidence ?? null,
    ]);
    if (seenFindingKeys.has(dedupKey)) {
      return;
    }
    seenFindingKeys.add(dedupKey);
    if (rawFindings.length >= limits.maxFindings) {
      extraFindingsSuppressed += 1;
      return;
    }
    rawFindings.push(finding);
  };

  const recordDiagnostic = (diagnostic: DocumentationDiagnostic): void => {
    if (diagnostics.length >= limits.maxDiagnostics) {
      diagnosticsSuppressed += 1;
      return;
    }
    diagnostics.push(diagnostic);
  };

  const recordTruncation = (
    reason: DocumentationTruncationReason,
    message: string,
    source?: string,
  ): void => {
    if (!truncatedReasonSet.has(reason)) {
      truncatedReasonSet.add(reason);
      recordDiagnostic({
        code: 'LIMIT_REACHED',
        message,
        ...(source !== undefined ? { source } : {}),
      });
    }
  };

  // Build canonical inventory maps (never opening referenced files)
  const inventoryExact = new Map<string, FileInventoryItem>();
  const inventoryLower = new Map<string, FileInventoryItem>();
  const symlinkPaths: string[] = [];
  const discoveredDocPaths = new Set<string>();

  for (const item of discovery.files) {
    if (!isValidRepoRelativePosixPath(item.path)) {
      continue;
    }
    if (!inventoryExact.has(item.path)) {
      inventoryExact.set(item.path, item);
    }
    const lower = item.path.toLowerCase();
    if (!inventoryLower.has(lower)) {
      inventoryLower.set(lower, item);
    }
    if (item.isSymlink) {
      symlinkPaths.push(item.path);
    } else if (isSupportedDocumentationPath(item.path)) {
      discoveredDocPaths.add(item.path);
    }
  }

  const unreadableDirs = discovery.diagnostics
    .filter((d) => d.code === 'UNREADABLE_DIRECTORY')
    .map((d) => {
      if (d.path === undefined || d.path === '') {
        return '';
      }
      const normalized = d.path
        .replace(/\\/g, '/')
        .replace(/^(?:\.\/)+/, '')
        .replace(/\/+$/, '');
      return normalized === '.' ? '' : normalized;
    });

  const isPathAffectedByIncompleteDiscovery = (targetPath: string): boolean => {
    if (!discovery.complete) {
      return true;
    }
    return unreadableDirs.some((dir) => isAncestorDirectory(dir, targetPath));
  };

  if (!discovery.complete) {
    recordDiagnostic({
      code: 'DISCOVERY_INCOMPLETE',
      message:
        'Repository discovery was incomplete; missing file or build entry checks will be marked not_checked.',
    });
    limitations.push(
      'Repository discovery was incomplete; missing documentation targets are reported conservatively as not_checked.',
    );
  }

  const metadataDocsSorted: MarkdownDocumentMetadata[] = [...metadata.markdownDocuments]
    .filter(
      (doc) =>
        isValidRepoRelativePosixPath(doc.sourcePath) &&
        isSupportedDocumentationPath(doc.sourcePath),
    )
    .sort((a, b) => compareByDepthThenOrdinal(a.sourcePath, b.sourcePath));

  const metadataDocLowerSet = new Set(
    metadataDocsSorted.map((doc) => doc.sourcePath.toLowerCase()),
  );

  // Surface any supported Markdown document discovered by Phase 3 but missing from Phase 5 metadata
  const missingFromMetadata = [...discoveredDocPaths]
    .filter((docPath) => !metadataDocLowerSet.has(docPath.toLowerCase()))
    .sort(compareByDepthThenOrdinal);

  for (const docPath of missingFromMetadata) {
    recordDiagnostic({
      code: 'METADATA_INCOMPLETE',
      message: `Supported Markdown document "${docPath}" was absent from Phase 5 metadata and could not be checked completely.`,
      source: docPath,
    });
    pushFinding(
      makeFinding({
        ruleId: 'DOC005',
        status: 'not_checked',
        severity: 'info',
        title: 'Supported documentation file could not be analyzed completely',
        message: `Documentation file "${docPath}" was discovered but skipped or unreadable during metadata parsing.`,
        evidence: `doc=${docPath}; reason=missing_from_metadata`,
        file: docPath,
        recommendation:
          'Ensure the Markdown document is readable UTF-8 text within configured parser limits and re-run the scan.',
        confidence: 'low',
      }),
    );
  }

  const metadataTruncated = metadata.truncated;
  const metadataEntriesTruncated = metadata.truncatedReasons.includes('max_entries_per_document');

  if (metadataTruncated) {
    limitations.push(
      `Phase 5 metadata parsing was truncated (${metadata.truncatedReasons.join(', ')}); some script or build checks may be marked not_checked.`,
    );
  }

  const allDocuments = metadataDocsSorted;
  const documentsAnalyzed: string[] = [];
  const extractedCommands: ExtractedDocumentCommand[] = [];
  const extractedInstallCommands: ExtractedInstallCommand[] = [];
  const extractedRuntimeMentions: ExtractedDocumentRuntimeMention[] = [];
  const extractedFileReferences: ExtractedFileReference[] = [];

  let aggregateBytesRead = 0;
  let documentsRead = 0;
  let documentsSkippedOrFailed = missingFromMetadata.length;

  for (const doc of allDocuments) {
    if (documentsRead >= limits.maxDocuments) {
      recordTruncation(
        'max_documents',
        `Documentation file limit (${limits.maxDocuments}) reached.`,
        doc.sourcePath,
      );
      documentsSkippedOrFailed += 1;
      pushFinding(
        makeFinding({
          ruleId: 'DOC005',
          status: 'not_checked',
          severity: 'info',
          title: 'Documentation file skipped due to document limit',
          message: `Documentation file "${doc.sourcePath}" was not analyzed because maxDocuments (${limits.maxDocuments}) was reached.`,
          evidence: `doc=${doc.sourcePath}; reason=max_documents`,
          file: doc.sourcePath,
          recommendation:
            'Increase the documentation file limit if you need all README and CONTRIBUTING files checked.',
          confidence: 'low',
        }),
      );
      continue;
    }

    if (truncatedReasonSet.has('max_aggregate_bytes')) {
      documentsSkippedOrFailed += 1;
      pushFinding(
        makeFinding({
          ruleId: 'DOC005',
          status: 'not_checked',
          severity: 'info',
          title: 'Documentation file skipped due to byte budget',
          message: `Documentation file "${doc.sourcePath}" was not analyzed because maxAggregateBytes (${limits.maxAggregateBytes}) was already reached.`,
          evidence: `doc=${doc.sourcePath}; reason=max_aggregate_bytes`,
          file: doc.sourcePath,
          recommendation:
            'Reduce documentation size or raise maxAggregateBytes if full documentation inspection is required.',
          confidence: 'low',
        }),
      );
      continue;
    }

    const invEntry =
      inventoryExact.get(doc.sourcePath) ?? inventoryLower.get(doc.sourcePath.toLowerCase());
    if (invEntry !== undefined && invEntry.isSymlink) {
      documentsSkippedOrFailed += 1;
      pushFinding(
        makeFinding({
          ruleId: 'DOC005',
          status: 'not_checked',
          severity: 'info',
          title: 'Symlinked documentation file was not read',
          message: `Documentation file "${doc.sourcePath}" is a symbolic link and was skipped under read-only symlink safety policy.`,
          evidence: `doc=${doc.sourcePath}; reason=symlink`,
          file: doc.sourcePath,
          recommendation:
            'Replace symlinked documentation with a regular file inside the repository.',
          confidence: 'low',
        }),
      );
      continue;
    }

    const estimatedSize = invEntry?.sizeBytes ?? 0;
    if (aggregateBytesRead + estimatedSize > limits.maxAggregateBytes) {
      recordTruncation(
        'max_aggregate_bytes',
        `Aggregate documentation byte budget (${limits.maxAggregateBytes} bytes) reached.`,
        doc.sourcePath,
      );
      documentsSkippedOrFailed += 1;
      pushFinding(
        makeFinding({
          ruleId: 'DOC005',
          status: 'not_checked',
          severity: 'info',
          title: 'Documentation file skipped due to byte budget',
          message: `Documentation file "${doc.sourcePath}" was not read because maxAggregateBytes (${limits.maxAggregateBytes}) was reached.`,
          evidence: `doc=${doc.sourcePath}; reason=max_aggregate_bytes`,
          file: doc.sourcePath,
          recommendation:
            'Reduce documentation size or raise maxAggregateBytes if full documentation inspection is required.',
          confidence: 'low',
        }),
      );
      continue;
    }

    const readResult = await readRepositoryTextFile(discovery, doc.sourcePath, {
      maxFileSizeBytes: limits.maxFileSizeBytes,
      ...(options.fs !== undefined ? { fs: options.fs } : {}),
    });

    if (!readResult.ok) {
      documentsSkippedOrFailed += 1;
      recordDiagnostic({
        code: 'SAFE_READ_FAILED',
        message: `${readResult.reason}: ${readResult.diagnostic.message}`,
        source: doc.sourcePath,
      });
      pushFinding(
        makeFinding({
          ruleId: 'DOC005',
          status: 'not_checked',
          severity: 'info',
          title: 'Documentation file could not be read safely',
          message: `Documentation file "${doc.sourcePath}" could not be read (${readResult.reason}).`,
          evidence: `doc=${doc.sourcePath}; reason=${readResult.reason}`,
          file: doc.sourcePath,
          recommendation:
            'Ensure the documentation file is readable UTF-8 text within maxFileSizeBytes and re-run the scan.',
          confidence: 'low',
        }),
      );
      continue;
    }

    if (aggregateBytesRead + readResult.sizeBytes > limits.maxAggregateBytes) {
      recordTruncation(
        'max_aggregate_bytes',
        `Aggregate documentation byte budget (${limits.maxAggregateBytes} bytes) reached.`,
        doc.sourcePath,
      );
      documentsSkippedOrFailed += 1;
      pushFinding(
        makeFinding({
          ruleId: 'DOC005',
          status: 'not_checked',
          severity: 'info',
          title: 'Documentation file skipped due to byte budget',
          message: `Documentation file "${doc.sourcePath}" exceeded the remaining maxAggregateBytes (${limits.maxAggregateBytes}) budget.`,
          evidence: `doc=${doc.sourcePath}; reason=max_aggregate_bytes`,
          file: doc.sourcePath,
          recommendation:
            'Reduce documentation size or raise maxAggregateBytes if full documentation inspection is required.',
          confidence: 'low',
        }),
      );
      continue;
    }

    aggregateBytesRead += readResult.sizeBytes;
    documentsRead += 1;
    documentsAnalyzed.push(doc.sourcePath);

    if (doc.truncated) {
      recordDiagnostic({
        code: 'METADATA_INCOMPLETE',
        message: `Phase 5 Markdown metadata for "${doc.sourcePath}" was truncated.`,
        source: doc.sourcePath,
      });
      pushFinding(
        makeFinding({
          ruleId: 'DOC005',
          status: 'not_checked',
          severity: 'info',
          title: 'Documentation metadata was truncated during parsing',
          message: `Phase 5 metadata for "${doc.sourcePath}" was marked truncated; coverage may be incomplete.`,
          evidence: `doc=${doc.sourcePath}; reason=markdown_metadata_truncated`,
          file: doc.sourcePath,
          recommendation:
            'Split very large documentation files or raise parser entry limits for fuller coverage.',
          confidence: 'low',
        }),
      );
    }

    const remainingCommands = Math.max(0, limits.maxTotalCommands - extractedCommands.length);
    const remainingInstallCommands = Math.max(
      0,
      limits.maxTotalCommands - extractedInstallCommands.length,
    );
    const remainingRuntimeMentions = Math.max(
      0,
      limits.maxTotalCommands - extractedRuntimeMentions.length,
    );
    const remainingRefs = Math.max(
      0,
      limits.maxTotalFileReferences - extractedFileReferences.length,
    );

    const perDocCommandCap = Math.min(limits.maxCommandsPerDocument, remainingCommands);
    const perDocInstallCap = Math.min(limits.maxCommandsPerDocument, remainingInstallCommands);
    const perDocRuntimeCap = Math.min(limits.maxCommandsPerDocument, remainingRuntimeMentions);
    const perDocRefCap = Math.min(limits.maxFileReferencesPerDocument, remainingRefs);

    const extracted = extractDocumentationSignals(readResult.content, doc.sourcePath, {
      maxCommands: perDocCommandCap,
      maxInstallCommands: perDocInstallCap,
      maxRuntimeMentions: perDocRuntimeCap,
      maxFileReferences: perDocRefCap,
    });

    extracted.diagnostics.forEach(recordDiagnostic);

    if (extracted.commandsTruncated) {
      const reason: DocumentationTruncationReason =
        remainingCommands < limits.maxCommandsPerDocument
          ? 'max_total_commands'
          : 'max_commands_per_document';
      recordTruncation(
        reason,
        `Documentation command extraction limit (${reason}) reached.`,
        doc.sourcePath,
      );
    }
    if (extracted.installCommandsTruncated) {
      const reason: DocumentationTruncationReason =
        remainingInstallCommands < limits.maxCommandsPerDocument
          ? 'max_total_commands'
          : 'max_commands_per_document';
      recordTruncation(
        reason,
        `Documentation install command extraction limit (${reason}) reached.`,
        doc.sourcePath,
      );
    }
    if (extracted.runtimeMentionsTruncated) {
      const reason: DocumentationTruncationReason =
        remainingRuntimeMentions < limits.maxCommandsPerDocument
          ? 'max_total_commands'
          : 'max_commands_per_document';
      recordTruncation(
        reason,
        `Documentation runtime mention extraction limit (${reason}) reached.`,
        doc.sourcePath,
      );
    }
    if (extracted.fileReferencesTruncated) {
      const reason: DocumentationTruncationReason =
        remainingRefs < limits.maxFileReferencesPerDocument
          ? 'max_total_file_references'
          : 'max_file_references_per_document';
      recordTruncation(
        reason,
        `Documentation file reference limit (${reason}) reached.`,
        doc.sourcePath,
      );
    }

    if (extracted.hasUnclosedCodeFence) {
      const fenceDiag = extracted.diagnostics.find((d) => d.code === 'UNCLOSED_CODE_FENCE');
      pushFinding(
        makeFinding({
          ruleId: 'DOC005',
          status: 'not_checked',
          severity: 'info',
          title: 'Documentation contains an unclosed fenced code block',
          message: `An unclosed fenced code block was found in "${doc.sourcePath}"; commands inside it were not verified as active setup instructions.`,
          evidence: `doc=${doc.sourcePath}; reason=unclosed_code_fence`,
          file: doc.sourcePath,
          ...(fenceDiag?.line !== undefined ? { line: fenceDiag.line } : {}),
          recommendation:
            'Close the Markdown code fence so documented commands can be parsed reliably.',
          confidence: 'low',
        }),
      );
    }

    extractedCommands.push(...extracted.commands);
    extractedInstallCommands.push(...extracted.installCommands);
    extractedRuntimeMentions.push(...extracted.runtimeMentions);
    extractedFileReferences.push(...extracted.fileReferences);
  }

  // Deterministic ordering of extracted items
  extractedCommands.sort(
    (a, b) =>
      compareOrdinal(a.file, b.file) ||
      a.line - b.line ||
      compareOrdinal(a.family, b.family) ||
      compareOrdinal(a.runner, b.runner) ||
      compareOrdinal(a.target ?? '', b.target ?? ''),
  );
  extractedInstallCommands.sort(
    (a, b) =>
      compareOrdinal(a.file, b.file) ||
      a.line - b.line ||
      compareOrdinal(a.manager, b.manager) ||
      compareOrdinal(a.source, b.source),
  );
  extractedRuntimeMentions.sort(
    (a, b) =>
      compareOrdinal(a.file, b.file) ||
      a.line - b.line ||
      compareOrdinal(a.ecosystem, b.ecosystem) ||
      compareOrdinal(a.rawVersion, b.rawVersion) ||
      compareOrdinal(a.role ?? '', b.role ?? ''),
  );
  extractedFileReferences.sort(
    (a, b) =>
      compareOrdinal(a.file, b.file) ||
      a.line - b.line ||
      compareOrdinal(a.resolvedPath, b.resolvedPath) ||
      compareOrdinal(a.referenceKind, b.referenceKind),
  );

  // Build project directory index across all ecosystems
  const allProjectDirsLower = new Set<string>();
  for (const p of metadata.nodeProjects) {
    allProjectDirsLower.add(p.directory.toLowerCase());
  }
  for (const p of metadata.phpProjects) {
    allProjectDirsLower.add(p.directory.toLowerCase());
  }
  for (const p of metadata.mavenProjects) {
    allProjectDirsLower.add(p.directory.toLowerCase());
  }
  for (const p of metadata.gradleProjects) {
    allProjectDirsLower.add(p.directory.toLowerCase());
  }

  // Evaluate extracted commands
  for (const cmd of extractedCommands) {
    const docDir = directoryOf(cmd.file);

    if (!cmd.supported) {
      const reasonText = describeUncertaintyReason(cmd.uncertainReason);
      recordDiagnostic({
        code: 'UNSUPPORTED_COMMAND_SYNTAX',
        message: `Skipped ${cmd.runner} command at line ${cmd.line} in ${cmd.file}: ${reasonText}.`,
        source: cmd.file,
        line: cmd.line,
      });
      pushFinding(
        makeFinding({
          ruleId: 'DOC005',
          status: 'not_checked',
          severity: 'info',
          title: 'Recognizable documented command could not be checked reliably',
          message: `A documented ${cmd.runner} command in "${cmd.file}" ${reasonText} and was not checked against project metadata.`,
          evidence: `family=${cmd.family}; runner=${cmd.runner}; reason=${cmd.uncertainReason ?? 'unsupported_syntax'}`,
          file: cmd.file,
          line: cmd.line,
          recommendation:
            'Simplify the documented command example or verify it manually against the intended project directory.',
          confidence: 'low',
        }),
      );
      continue;
    }

    if (cmd.family === 'node') {
      const scope = resolveProjectScope(docDir, metadata.nodeProjects, allProjectDirsLower);
      if (scope.status === 'ambiguous') {
        pushFinding(
          makeFinding({
            ruleId: 'DOC005',
            status: 'not_checked',
            severity: 'info',
            title: 'Documented Node command has ambiguous project scope',
            message: `Could not unambiguously associate "${cmd.runner}" script "${cmd.target ?? ''}" in "${cmd.file}" with a single package.json manifest.`,
            evidence: `family=node; runner=${cmd.runner}; target=${cmd.target ?? 'unknown'}; reason=ambiguous_project_scope`,
            file: cmd.file,
            line: cmd.line,
            recommendation:
              'Document subproject commands in that subproject README or clarify which package directory the command targets.',
            confidence: 'low',
          }),
        );
        continue;
      }
      if (scope.status === 'none') {
        pushFinding(
          makeFinding({
            ruleId: 'DOC005',
            status: 'not_checked',
            severity: 'info',
            title: 'Documented Node command has no associated package.json',
            message: `No associated package.json was found in scope for documented "${cmd.runner}" script "${cmd.target ?? ''}" in "${cmd.file}".`,
            evidence: `family=node; runner=${cmd.runner}; target=${cmd.target ?? 'unknown'}; reason=no_node_project`,
            file: cmd.file,
            line: cmd.line,
            recommendation:
              'Verify that the documented Node.js command belongs to this repository and has an associated package.json.',
            confidence: 'low',
          }),
        );
        continue;
      }

      const project = scope.project;
      if (!project.valid) {
        pushFinding(
          makeFinding({
            ruleId: 'DOC005',
            status: 'not_checked',
            severity: 'info',
            title: 'Documented Node command could not be checked due to invalid package.json',
            message: `Associated manifest "${project.sourcePath}" could not be parsed cleanly, so "${cmd.runner}" script "${cmd.target ?? ''}" was not verified.`,
            evidence: `family=node; runner=${cmd.runner}; target=${cmd.target ?? 'unknown'}; manifest=${project.sourcePath}; reason=invalid_manifest`,
            file: cmd.file,
            line: cmd.line,
            recommendation: 'Fix JSON syntax issues in package.json and re-run the scan.',
            confidence: 'low',
          }),
        );
        continue;
      }

      const runner = cmd.runner === 'pnpm' || cmd.runner === 'yarn' ? cmd.runner : 'npm';
      const pmCheck = assessNodePackageManager(runner, project);
      const scriptName = cmd.target ?? '';
      const hasScript = scriptName !== '' && project.scriptNames.includes(scriptName);

      if (!hasScript) {
        if (metadataEntriesTruncated) {
          pushFinding(
            makeFinding({
              ruleId: 'DOC005',
              status: 'not_checked',
              severity: 'info',
              title: 'Documented Node script check skipped due to truncated metadata',
              message: `Metadata entries were truncated during parsing, so absence of script "${scriptName}" in "${project.sourcePath}" cannot be confirmed.`,
              evidence: `family=node; runner=${runner}; target=${scriptName}; manifest=${project.sourcePath}; reason=metadata_truncated`,
              file: cmd.file,
              line: cmd.line,
              recommendation:
                'Raise parser entry limits and re-run the scan to verify all scripts.',
              confidence: 'low',
            }),
          );
        } else {
          pushFinding(
            makeFinding({
              ruleId: 'DOC001',
              status: 'warning',
              severity: 'warning',
              title: 'Documented Node package script is missing',
              message: `Documentation references "${runner}" script "${scriptName}", which is not declared in "${project.sourcePath}".`,
              evidence: `runner=${runner}; script=${scriptName}; manifest=${project.sourcePath}; pm=${pmCheck.state}`,
              file: cmd.file,
              line: cmd.line,
              recommendation: `Add the "${scriptName}" script to "${project.sourcePath}" or update the documentation in "${cmd.file}".`,
              confidence: pmCheck.state === 'corroborated' ? 'high' : 'medium',
            }),
          );
        }
      }

      if (pmCheck.state === 'missing_evidence' || pmCheck.state === 'conflicting') {
        pushFinding(
          makeFinding({
            ruleId: 'DOC005',
            status: 'not_checked',
            severity: 'info',
            title:
              pmCheck.state === 'conflicting'
                ? 'Documented package manager conflicts with project metadata'
                : 'Documented package manager lacks corroborating repository evidence',
            message:
              pmCheck.state === 'conflicting'
                ? `Documentation uses "${runner}", which conflicts with lockfile or packageManager signals in "${project.sourcePath}" (${pmCheck.summary}).`
                : `Documentation uses "${runner}", but no corroborating lockfile or packageManager field was found in "${project.sourcePath}" (${pmCheck.summary}).`,
            evidence: `family=node; runner=${runner}; manifest=${project.sourcePath}; pm=${pmCheck.state}; ${pmCheck.summary}`,
            file: cmd.file,
            line: cmd.line,
            recommendation:
              pmCheck.state === 'conflicting'
                ? 'Align the documented package manager with the repository lockfile and packageManager declaration.'
                : `Commit the expected ${runner} lockfile or declare packageManager in "${project.sourcePath}" if ${runner} is the intended manager.`,
            confidence: 'low',
          }),
        );
      }
      continue;
    }

    if (cmd.family === 'composer') {
      const scope = resolveProjectScope(docDir, metadata.phpProjects, allProjectDirsLower);
      if (scope.status === 'ambiguous') {
        pushFinding(
          makeFinding({
            ruleId: 'DOC005',
            status: 'not_checked',
            severity: 'info',
            title: 'Documented Composer command has ambiguous project scope',
            message: `Could not unambiguously associate Composer script "${cmd.target ?? ''}" in "${cmd.file}" with a single composer.json manifest.`,
            evidence: `family=composer; target=${cmd.target ?? 'unknown'}; reason=ambiguous_project_scope`,
            file: cmd.file,
            line: cmd.line,
            recommendation:
              'Document subproject Composer scripts in that subproject README or clarify which directory contains composer.json.',
            confidence: 'low',
          }),
        );
        continue;
      }
      if (scope.status === 'none') {
        pushFinding(
          makeFinding({
            ruleId: 'DOC005',
            status: 'not_checked',
            severity: 'info',
            title: 'Documented Composer command has no associated composer.json',
            message: `No associated composer.json was found in scope for documented Composer script "${cmd.target ?? ''}" in "${cmd.file}".`,
            evidence: `family=composer; target=${cmd.target ?? 'unknown'}; reason=no_php_project`,
            file: cmd.file,
            line: cmd.line,
            recommendation:
              'Verify that the documented Composer command belongs to this repository and has an associated composer.json.',
            confidence: 'low',
          }),
        );
        continue;
      }

      const project = scope.project;
      if (!project.valid) {
        pushFinding(
          makeFinding({
            ruleId: 'DOC005',
            status: 'not_checked',
            severity: 'info',
            title: 'Documented Composer command could not be checked due to invalid composer.json',
            message: `Associated manifest "${project.sourcePath}" could not be parsed cleanly, so Composer script "${cmd.target ?? ''}" was not verified.`,
            evidence: `family=composer; target=${cmd.target ?? 'unknown'}; manifest=${project.sourcePath}; reason=invalid_manifest`,
            file: cmd.file,
            line: cmd.line,
            recommendation: 'Fix JSON syntax issues in composer.json and re-run the scan.',
            confidence: 'low',
          }),
        );
        continue;
      }

      const scriptName = cmd.target ?? '';
      if (scriptName !== '' && !project.scriptNames.includes(scriptName)) {
        if (metadataEntriesTruncated) {
          pushFinding(
            makeFinding({
              ruleId: 'DOC005',
              status: 'not_checked',
              severity: 'info',
              title: 'Documented Composer script check skipped due to truncated metadata',
              message: `Metadata entries were truncated during parsing, so absence of Composer script "${scriptName}" in "${project.sourcePath}" cannot be confirmed.`,
              evidence: `family=composer; target=${scriptName}; manifest=${project.sourcePath}; reason=metadata_truncated`,
              file: cmd.file,
              line: cmd.line,
              recommendation:
                'Raise parser entry limits and re-run the scan to verify all scripts.',
              confidence: 'low',
            }),
          );
        } else {
          pushFinding(
            makeFinding({
              ruleId: 'DOC002',
              status: 'warning',
              severity: 'warning',
              title: 'Documented Composer script is missing',
              message: `Documentation references custom Composer script "${scriptName}", which is not declared in "${project.sourcePath}".`,
              evidence: `runner=composer; script=${scriptName}; manifest=${project.sourcePath}`,
              file: cmd.file,
              line: cmd.line,
              recommendation: `Add the "${scriptName}" script to "${project.sourcePath}" or update the documentation in "${cmd.file}".`,
              confidence: 'high',
            }),
          );
        }
      }
      continue;
    }

    // Maven or Gradle
    const isMaven = cmd.family === 'maven';
    const expectedBuildFile = isMaven ? 'pom.xml' : 'build.gradle or build.gradle.kts';
    const expectedBuildPath =
      docDir === ''
        ? isMaven
          ? 'pom.xml'
          : 'build.gradle'
        : `${docDir}/${isMaven ? 'pom.xml' : 'build.gradle'}`;
    const ecosystemProjects: readonly (JavaMavenProjectMetadata | JavaGradleProjectMetadata)[] =
      isMaven ? metadata.mavenProjects : metadata.gradleProjects;
    const scope = resolveProjectScope(docDir, ecosystemProjects, allProjectDirsLower);

    if (scope.status === 'ambiguous') {
      pushFinding(
        makeFinding({
          ruleId: 'DOC005',
          status: 'not_checked',
          severity: 'info',
          title: `Documented ${isMaven ? 'Maven' : 'Gradle'} command has ambiguous project scope`,
          message: `Could not unambiguously associate "${cmd.runner}" in "${cmd.file}" with a single ${isMaven ? 'Maven' : 'Gradle'} project directory.`,
          evidence: `family=${cmd.family}; runner=${cmd.runner}; reason=ambiguous_project_scope`,
          file: cmd.file,
          line: cmd.line,
          recommendation: `Document ${isMaven ? 'Maven' : 'Gradle'} build commands in the owning subproject README or clarify the working directory.`,
          confidence: 'low',
        }),
      );
      continue;
    }

    if (scope.status === 'none') {
      if (isPathAffectedByIncompleteDiscovery(expectedBuildPath) || metadataTruncated) {
        pushFinding(
          makeFinding({
            ruleId: 'DOC005',
            status: 'not_checked',
            severity: 'info',
            title: `Documented ${isMaven ? 'Maven' : 'Gradle'} build entry point could not be verified`,
            message: `Repository discovery or metadata parsing was incomplete, so absence of ${expectedBuildFile} for "${cmd.runner}" in "${cmd.file}" cannot be confirmed.`,
            evidence: `family=${cmd.family}; runner=${cmd.runner}; expected=${expectedBuildFile}; reason=incomplete_analysis`,
            file: cmd.file,
            line: cmd.line,
            recommendation:
              'Re-run the scan with complete discovery and metadata limits to confirm build entry point presence.',
            confidence: 'low',
          }),
        );
      } else {
        pushFinding(
          makeFinding({
            ruleId: 'DOC003',
            status: 'warning',
            severity: 'warning',
            title: `Documented ${isMaven ? 'Maven' : 'Gradle'} build entry point is missing`,
            message: `Documentation references "${cmd.runner}", but no ${expectedBuildFile} was found in scope for "${cmd.file}".`,
            evidence: `family=${cmd.family}; runner=${cmd.runner}; expected=${expectedBuildFile}; wrapper=${cmd.isWrapper === true}`,
            file: cmd.file,
            line: cmd.line,
            recommendation: `Add ${expectedBuildFile} in the documented project directory or update "${cmd.file}".`,
            confidence: 'high',
          }),
        );
      }
      continue;
    }

    // Matched build project exists; for explicit wrapper commands verify the wrapper script itself.
    if (cmd.isWrapper === true) {
      const project = scope.project;
      const expectedScript = cmd.target ?? (isMaven ? 'mvnw' : 'gradlew');
      const wrapper = findWrapperForProject(cmd.family, project, metadata.javaWrappers);
      const expectedWrapperPath =
        project.directory === '' ? expectedScript : `${project.directory}/${expectedScript}`;

      const invWrapperEntry =
        inventoryExact.get(expectedWrapperPath) ??
        inventoryLower.get(expectedWrapperPath.toLowerCase());
      const wrapperIsSymlink = invWrapperEntry?.isSymlink === true;
      const hasRegularWrapperScript =
        wrapper?.scriptPaths.some(
          (scriptPath) =>
            path.posix.basename(scriptPath).toLowerCase() === expectedScript.toLowerCase(),
        ) === true ||
        (invWrapperEntry !== undefined && !wrapperIsSymlink);

      if (wrapperIsSymlink) {
        pushFinding(
          makeFinding({
            ruleId: 'DOC005',
            status: 'not_checked',
            severity: 'info',
            title: 'Documented wrapper script resolves to a symbolic link',
            message: `Wrapper script "${expectedWrapperPath}" referenced in "${cmd.file}" is a symbolic link and cannot be verified as a regular file.`,
            evidence: `family=${cmd.family}; runner=${cmd.runner}; expected=${expectedWrapperPath}; reason=symlink`,
            file: cmd.file,
            line: cmd.line,
            recommendation:
              'Replace the symlinked wrapper script with a regular committed file inside the project directory.',
            confidence: 'low',
          }),
        );
      } else if (!hasRegularWrapperScript) {
        if (isPathAffectedByIncompleteDiscovery(expectedWrapperPath)) {
          pushFinding(
            makeFinding({
              ruleId: 'DOC005',
              status: 'not_checked',
              severity: 'info',
              title: 'Documented wrapper script could not be verified',
              message: `Discovery was incomplete, so absence of wrapper script "${expectedWrapperPath}" referenced in "${cmd.file}" cannot be confirmed.`,
              evidence: `family=${cmd.family}; runner=${cmd.runner}; expected=${expectedWrapperPath}; reason=discovery_incomplete`,
              file: cmd.file,
              line: cmd.line,
              recommendation:
                'Re-run with complete discovery to confirm whether the wrapper script exists.',
              confidence: 'low',
            }),
          );
        } else {
          pushFinding(
            makeFinding({
              ruleId: 'DOC003',
              status: 'warning',
              severity: 'warning',
              title: `Documented ${isMaven ? 'Maven' : 'Gradle'} wrapper script is missing`,
              message: `Documentation explicitly invokes wrapper "${cmd.runner}", and although "${project.sourcePath}" exists, "${expectedWrapperPath}" was not found.`,
              evidence: `family=${cmd.family}; runner=${cmd.runner}; expected=${expectedWrapperPath}; buildFile=${project.sourcePath}`,
              file: cmd.file,
              line: cmd.line,
              recommendation: `Add the ${isMaven ? 'Maven' : 'Gradle'} wrapper script "${expectedWrapperPath}" or update "${cmd.file}" to match the repository entry point.`,
              confidence: 'high',
            }),
          );
        }
      }
    }
  }

  // Evaluate extracted file references strictly against Phase 3 discovery inventory
  for (const ref of extractedFileReferences) {
    if (hasExcludedDirectorySegment(ref.resolvedPath)) {
      pushFinding(
        makeFinding({
          ruleId: 'DOC004',
          status: 'not_checked',
          severity: 'info',
          title: 'Documented file reference points inside an excluded directory',
          message: `Reference "${ref.resolvedPath}" in "${ref.file}" resides inside a default-excluded directory and was not verified.`,
          evidence: `ref=${ref.resolvedPath}; kind=${ref.referenceKind}; reason=excluded_directory`,
          file: ref.file,
          line: ref.line,
          recommendation:
            'Confirm manually whether this generated or excluded path is produced by the setup steps.',
          confidence: 'low',
        }),
      );
      continue;
    }

    const entry =
      inventoryExact.get(ref.resolvedPath) ?? inventoryLower.get(ref.resolvedPath.toLowerCase());

    if (entry !== undefined) {
      if (entry.isSymlink) {
        pushFinding(
          makeFinding({
            ruleId: 'DOC004',
            status: 'not_checked',
            severity: 'info',
            title: 'Documented file reference resolves to a symbolic link',
            message: `Reference "${ref.resolvedPath}" in "${ref.file}" resolves to a symbolic link and cannot be verified as a regular repository file.`,
            evidence: `ref=${ref.resolvedPath}; kind=${ref.referenceKind}; reason=symlink`,
            file: ref.file,
            line: ref.line,
            recommendation:
              'Verify symlink targets manually or replace the link with a regular committed file where appropriate.',
            confidence: 'low',
          }),
        );
      }
      continue;
    }

    if (symlinkPaths.some((symPath) => isAncestorDirectory(symPath, ref.resolvedPath))) {
      pushFinding(
        makeFinding({
          ruleId: 'DOC004',
          status: 'not_checked',
          severity: 'info',
          title: 'Documented file reference traverses a symbolic link directory',
          message: `Reference "${ref.resolvedPath}" in "${ref.file}" passes through a symbolic link directory that was skipped during discovery.`,
          evidence: `ref=${ref.resolvedPath}; kind=${ref.referenceKind}; reason=symlink_ancestor`,
          file: ref.file,
          line: ref.line,
          recommendation:
            'Verify the target manually or replace the symlinked directory with regular repository contents.',
          confidence: 'low',
        }),
      );
      continue;
    }

    if (isPathAffectedByIncompleteDiscovery(ref.resolvedPath)) {
      pushFinding(
        makeFinding({
          ruleId: 'DOC004',
          status: 'not_checked',
          severity: 'info',
          title: 'Documented file reference could not be verified due to incomplete discovery',
          message: `Reference "${ref.resolvedPath}" in "${ref.file}" was not found, but repository discovery was incomplete so absence cannot be confirmed.`,
          evidence: `ref=${ref.resolvedPath}; kind=${ref.referenceKind}; reason=discovery_incomplete`,
          file: ref.file,
          line: ref.line,
          recommendation:
            'Resolve discovery limitations or unreadable directories and re-run the scan to confirm file existence.',
          confidence: 'low',
        }),
      );
    } else {
      pushFinding(
        makeFinding({
          ruleId: 'DOC004',
          status: 'warning',
          severity: 'warning',
          title: 'Documented setup or configuration file is missing',
          message: `Documentation references "${ref.resolvedPath}", which was not found in the discovered repository inventory.`,
          evidence: `ref=${ref.resolvedPath}; kind=${ref.referenceKind}`,
          file: ref.file,
          line: ref.line,
          recommendation: `Add "${ref.resolvedPath}" to the repository or update the reference in "${ref.file}".`,
          confidence: 'high',
        }),
      );
    }
  }

  // Normalize, deduplicate, and bound findings deterministically
  const normalizedFindings = normalizeFindings(rawFindings);
  let findingsSuppressed = extraFindingsSuppressed;
  let findings = normalizedFindings;
  if (normalizedFindings.length > limits.maxFindings) {
    findingsSuppressed += normalizedFindings.length - limits.maxFindings;
    findings = normalizedFindings.slice(0, limits.maxFindings);
  }
  if (findingsSuppressed > 0) {
    recordTruncation(
      'max_findings',
      `Documentation finding limit (${limits.maxFindings}) reached; ${findingsSuppressed} findings suppressed.`,
    );
  }

  const truncatedReasons = [...truncatedReasonSet].sort(compareOrdinal);
  if (truncatedReasons.length > 0) {
    limitations.push(
      `Documentation consistency analysis was truncated (${truncatedReasons.join(', ')}); some checks may be incomplete.`,
    );
  }
  if (diagnosticsSuppressed > 0) {
    limitations.push(
      `Suppressed ${diagnosticsSuppressed} additional documentation ${diagnosticsSuppressed === 1 ? 'diagnostic' : 'diagnostics'} due to maxDiagnostics limit.`,
    );
  }

  documentsAnalyzed.sort(compareOrdinal);
  diagnostics.sort(
    (a, b) =>
      compareOrdinal(a.source ?? '', b.source ?? '') ||
      compareOrdinal(a.code, b.code) ||
      (a.line ?? 0) - (b.line ?? 0) ||
      compareOrdinal(a.message, b.message),
  );
  limitations.sort(compareOrdinal);

  return {
    rules: DOCUMENTATION_RULES,
    findings,
    documentsAnalyzed,
    extractedCommands,
    extractedInstallCommands,
    extractedRuntimeMentions,
    extractedFileReferences,
    limits,
    stats: {
      documentsConsidered: allDocuments.length + missingFromMetadata.length,
      documentsRead,
      documentsSkippedOrFailed,
      commandsExtracted: extractedCommands.length,
      fileReferencesExtracted: extractedFileReferences.length,
      findingsEmitted: findings.length,
      findingsSuppressed,
      aggregateBytesRead,
      diagnosticsRecorded: diagnostics.length,
      diagnosticsSuppressed,
    },
    truncated: truncatedReasons.length > 0,
    truncatedReasons,
    diagnostics,
    limitations,
  };
}
