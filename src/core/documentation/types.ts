import type { DiscoveryFsAdapter } from '../discovery/index.js';
import type { Finding, Rule } from '../domain/index.js';

export const DOCUMENTED_COMMAND_FAMILIES = ['node', 'composer', 'maven', 'gradle'] as const;

export type DocumentedCommandFamily = (typeof DOCUMENTED_COMMAND_FAMILIES)[number];

export const DOCUMENTED_COMMAND_RUNNERS = [
  'npm',
  'pnpm',
  'yarn',
  'composer',
  'mvn',
  'mvnw',
  'gradle',
  'gradlew',
] as const;

export type DocumentedCommandRunner = (typeof DOCUMENTED_COMMAND_RUNNERS)[number];

export type DocumentedCommandKind = 'package_script' | 'composer_script' | 'build_entry';

export type DocumentedCommandSource = 'code_fence' | 'inline_code';

export type DocumentedCommandUncertaintyReason =
  | 'unsupported_syntax'
  | 'variable_reference'
  | 'custom_workspace_or_path_flag'
  | 'unclosed_code_fence';

/**
 * Normalized metadata for a recognizable command extracted from Markdown documentation.
 * Raw command lines and full source snippets are intentionally never retained.
 */
export interface ExtractedDocumentCommand {
  readonly family: DocumentedCommandFamily;
  readonly runner: DocumentedCommandRunner;
  readonly kind: DocumentedCommandKind;
  readonly target?: string;
  readonly isWrapper?: boolean;
  readonly supported: boolean;
  readonly uncertainReason?: DocumentedCommandUncertaintyReason;
  readonly file: string;
  readonly line: number;
  readonly source: DocumentedCommandSource;
}

export type InstallCommandManager = 'npm' | 'pnpm' | 'yarn' | 'bun';

/**
 * Normalized package-manager installation command extracted from Markdown documentation.
 * Raw command lines are intentionally never retained.
 */
export interface ExtractedInstallCommand {
  readonly manager: InstallCommandManager;
  readonly supported: boolean;
  readonly file: string;
  readonly line: number;
  readonly source: DocumentedCommandSource;
}

export type DocumentRuntimeEcosystem = 'node' | 'php' | 'java';

export type DocumentRuntimeRole = 'unspecified' | 'build_jdk' | 'runtime';

/**
 * Normalized runtime version mention extracted from Markdown documentation prose.
 * Only the concise version expression is retained (never the full Markdown line).
 */
export interface ExtractedDocumentRuntimeMention {
  readonly ecosystem: DocumentRuntimeEcosystem;
  readonly rawVersion: string;
  /** Semantic role inferred conservatively for Java mentions; omitted for Node/PHP mentions. */
  readonly role?: DocumentRuntimeRole;
  readonly file: string;
  readonly line: number;
}

export type FileReferenceKind = 'markdown_link' | 'inline_code';

/**
 * Normalized setup or configuration file reference resolved relative to its Markdown document.
 */
export interface ExtractedFileReference {
  readonly referenceKind: FileReferenceKind;
  readonly resolvedPath: string;
  readonly file: string;
  readonly line: number;
}

export interface DocumentationLimits {
  readonly maxDocuments: number;
  readonly maxFileSizeBytes: number;
  readonly maxAggregateBytes: number;
  readonly maxCommandsPerDocument: number;
  readonly maxTotalCommands: number;
  readonly maxFileReferencesPerDocument: number;
  readonly maxTotalFileReferences: number;
  readonly maxFindings: number;
  readonly maxDiagnostics: number;
}

/**
 * Conservative resource limits protecting memory and runtime on large repositories.
 */
export const DEFAULT_DOCUMENTATION_LIMITS: DocumentationLimits = Object.freeze({
  maxDocuments: 25,
  maxFileSizeBytes: 524_288,
  maxAggregateBytes: 4_194_304,
  maxCommandsPerDocument: 100,
  maxTotalCommands: 500,
  maxFileReferencesPerDocument: 100,
  maxTotalFileReferences: 500,
  maxFindings: 500,
  maxDiagnostics: 500,
});

export function validateDocumentationLimits(
  overrides?: Partial<DocumentationLimits>,
): DocumentationLimits {
  const merged: DocumentationLimits = Object.freeze({
    maxDocuments: overrides?.maxDocuments ?? DEFAULT_DOCUMENTATION_LIMITS.maxDocuments,
    maxFileSizeBytes: overrides?.maxFileSizeBytes ?? DEFAULT_DOCUMENTATION_LIMITS.maxFileSizeBytes,
    maxAggregateBytes:
      overrides?.maxAggregateBytes ?? DEFAULT_DOCUMENTATION_LIMITS.maxAggregateBytes,
    maxCommandsPerDocument:
      overrides?.maxCommandsPerDocument ?? DEFAULT_DOCUMENTATION_LIMITS.maxCommandsPerDocument,
    maxTotalCommands: overrides?.maxTotalCommands ?? DEFAULT_DOCUMENTATION_LIMITS.maxTotalCommands,
    maxFileReferencesPerDocument:
      overrides?.maxFileReferencesPerDocument ??
      DEFAULT_DOCUMENTATION_LIMITS.maxFileReferencesPerDocument,
    maxTotalFileReferences:
      overrides?.maxTotalFileReferences ?? DEFAULT_DOCUMENTATION_LIMITS.maxTotalFileReferences,
    maxFindings: overrides?.maxFindings ?? DEFAULT_DOCUMENTATION_LIMITS.maxFindings,
    maxDiagnostics: overrides?.maxDiagnostics ?? DEFAULT_DOCUMENTATION_LIMITS.maxDiagnostics,
  });

  for (const [key, value] of Object.entries(merged) as Array<[keyof DocumentationLimits, number]>) {
    if (!Number.isInteger(value) || value < 0 || (key !== 'maxDiagnostics' && value === 0)) {
      throw new RangeError(`Invalid documentation limit "${key}": ${value}.`);
    }
  }

  return merged;
}

export type DocumentationTruncationReason =
  | 'max_documents'
  | 'max_aggregate_bytes'
  | 'max_commands_per_document'
  | 'max_total_commands'
  | 'max_file_references_per_document'
  | 'max_total_file_references'
  | 'max_findings';

export type DocumentationDiagnosticCode =
  | 'SAFE_READ_FAILED'
  | 'LIMIT_REACHED'
  | 'UNCLOSED_CODE_FENCE'
  | 'INVALID_FILE_REFERENCE'
  | 'UNSUPPORTED_COMMAND_SYNTAX'
  | 'METADATA_INCOMPLETE'
  | 'DISCOVERY_INCOMPLETE';

export interface DocumentationDiagnostic {
  readonly code: DocumentationDiagnosticCode;
  readonly message: string;
  readonly source?: string;
  readonly line?: number;
}

export interface DocumentationEvaluationOptions {
  readonly limits?: Partial<DocumentationLimits>;
  /** Forwarded solely to Phase 3 `readRepositoryTextFile`. */
  readonly fs?: DiscoveryFsAdapter;
}

export interface DocumentationStats {
  readonly documentsConsidered: number;
  readonly documentsRead: number;
  readonly documentsSkippedOrFailed: number;
  readonly commandsExtracted: number;
  readonly fileReferencesExtracted: number;
  readonly findingsEmitted: number;
  readonly findingsSuppressed: number;
  readonly aggregateBytesRead: number;
  readonly diagnosticsRecorded: number;
  readonly diagnosticsSuppressed: number;
}

export interface DocumentationEvaluationResult {
  readonly rules: readonly Rule[];
  readonly findings: readonly Finding[];
  readonly documentsAnalyzed: readonly string[];
  readonly extractedCommands: readonly ExtractedDocumentCommand[];
  readonly extractedInstallCommands: readonly ExtractedInstallCommand[];
  readonly extractedRuntimeMentions: readonly ExtractedDocumentRuntimeMention[];
  readonly extractedFileReferences: readonly ExtractedFileReference[];
  readonly limits: DocumentationLimits;
  readonly stats: DocumentationStats;
  readonly truncated: boolean;
  readonly truncatedReasons: readonly DocumentationTruncationReason[];
  readonly diagnostics: readonly DocumentationDiagnostic[];
  readonly limitations: readonly string[];
}
