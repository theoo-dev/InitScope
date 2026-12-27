import type { DiscoveryFsAdapter } from '../core/discovery/index.js';
import type { ProjectClassification } from '../core/fingerprint/index.js';

export interface ParserLimits {
  readonly maxMetadataFiles: number;
  readonly maxAggregateBytes: number;
  readonly maxFileSizeBytes: number;
  readonly maxMarkdownDocuments: number;
  readonly maxEntriesPerDocument: number;
  readonly maxDiagnostics: number;
}

/**
 * Conservative internal parser resource bounds preventing unbounded memory usage on large monorepos.
 */
export const DEFAULT_PARSER_LIMITS: ParserLimits = Object.freeze({
  maxMetadataFiles: 100,
  maxAggregateBytes: 4_194_304,
  maxFileSizeBytes: 524_288,
  maxMarkdownDocuments: 25,
  maxEntriesPerDocument: 200,
  maxDiagnostics: 500,
});

export type ParserDiagnosticCode =
  | 'SAFE_READ_FAILED'
  | 'MALFORMED_JSON'
  | 'INVALID_FIELD_TYPE'
  | 'MALFORMED_XML'
  | 'XML_UNSAFE_CONSTRUCT'
  | 'UNSUPPORTED_SYNTAX'
  | 'DYNAMIC_DECLARATION'
  | 'INVALID_RUNTIME_DECLARATION'
  | 'MALFORMED_PROPERTIES'
  | 'UNCLOSED_CODE_FENCE'
  | 'LIMIT_REACHED';

export type ParserTruncationReason =
  | 'max_metadata_files'
  | 'max_aggregate_bytes'
  | 'max_markdown_documents'
  | 'max_entries_per_document';

export interface ParserDiagnostic {
  readonly code: ParserDiagnosticCode;
  readonly message: string;
  readonly source?: string;
  readonly line?: number;
}

export interface RuntimeDeclarationRecord {
  readonly ecosystem: 'node' | 'php';
  readonly kind: 'nvmrc' | 'node-version' | 'php-version';
  readonly sourcePath: string;
  readonly directory: string;
  readonly raw: string;
  readonly normalizedVersion?: string;
  readonly alias?: string;
  readonly resolved: boolean;
}

export type NodeLockfileType = 'npm' | 'npm-shrinkwrap' | 'pnpm' | 'yarn';

export interface NodeLockfileRecord {
  readonly type: NodeLockfileType;
  readonly sourcePath: string;
  readonly directory: string;
}

export interface NodePackageManagerDeclaration {
  readonly raw: string;
  readonly name?: string;
  readonly version?: string;
  readonly resolved: boolean;
}

export interface NodeEntryPointsMetadata {
  readonly main?: string;
  readonly module?: string;
  readonly types?: string;
  readonly hasExports: boolean;
  readonly exportKeys: readonly string[];
  readonly binNames: readonly string[];
  readonly hasFilesField: boolean;
  readonly hasPublishConfig: boolean;
}

export interface NodeProjectMetadata {
  readonly id: string;
  readonly sourcePath: string;
  readonly directory: string;
  readonly valid: boolean;
  readonly name?: string;
  readonly version?: string;
  readonly description?: string;
  readonly packageType?: 'module' | 'commonjs';
  readonly private?: boolean;
  readonly enginesNode?: string;
  readonly packageManager?: NodePackageManagerDeclaration;
  /** Script names only — raw command strings are intentionally excluded. */
  readonly scriptNames: readonly string[];
  readonly entryPoints: NodeEntryPointsMetadata;
  readonly lockfiles: readonly NodeLockfileRecord[];
  readonly runtimeFiles: readonly RuntimeDeclarationRecord[];
}

export interface PhpLockfileRecord {
  readonly sourcePath: string;
  readonly directory: string;
}

export interface PhpProjectMetadata {
  readonly id: string;
  readonly sourcePath: string;
  readonly directory: string;
  readonly valid: boolean;
  readonly name?: string;
  readonly packageType?: string;
  readonly description?: string;
  readonly requirePhp?: string;
  readonly platformPhp?: string;
  /** Script names only — raw command strings are intentionally excluded. */
  readonly scriptNames: readonly string[];
  readonly autoloadNamespaces: readonly string[];
  readonly hasBin: boolean;
  readonly lockfile?: PhpLockfileRecord;
  readonly runtimeFiles: readonly RuntimeDeclarationRecord[];
}

export type JavaDeclarationKind =
  | 'maven_property'
  | 'maven_compiler_release'
  | 'maven_compiler_source'
  | 'maven_compiler_target'
  | 'maven_toolchain_jdk'
  | 'gradle_source_compatibility'
  | 'gradle_target_compatibility'
  | 'gradle_compiler_release'
  | 'gradle_toolchain_language_version';

export interface JavaVersionDeclaration {
  readonly kind: JavaDeclarationKind;
  readonly raw: string;
  readonly normalizedVersion?: string;
  readonly resolved: boolean;
  readonly sourceProperty?: string;
}

export type WrapperStatus =
  | 'ok'
  | 'missing_properties'
  | 'malformed_properties'
  | 'unsupported_distribution'
  | 'unreadable_properties'
  | 'skipped_due_to_limit';

export interface JavaWrapperMetadata {
  readonly tool: 'maven' | 'gradle';
  readonly directory: string;
  readonly scriptPaths: readonly string[];
  readonly propertiesPath?: string;
  readonly distributionUrl?: string;
  readonly distributionVersion?: string;
  readonly status: WrapperStatus;
}

export interface JavaMavenProjectMetadata {
  readonly id: string;
  readonly sourcePath: string;
  readonly directory: string;
  readonly valid: boolean;
  readonly groupId?: string;
  readonly artifactId?: string;
  readonly version?: string;
  readonly packaging?: string;
  readonly name?: string;
  readonly modules: readonly string[];
  readonly properties: Readonly<Record<string, string>>;
  readonly javaDeclarations: readonly JavaVersionDeclaration[];
  readonly wrapper?: JavaWrapperMetadata;
}

export interface JavaGradleProjectMetadata {
  readonly id: string;
  readonly sourcePath: string;
  readonly directory: string;
  readonly dsl: 'groovy' | 'kotlin';
  readonly valid: boolean;
  readonly plugins: readonly string[];
  readonly javaDeclarations: readonly JavaVersionDeclaration[];
  readonly wrapper?: JavaWrapperMetadata;
}

export type MarkdownDocumentKind = 'readme' | 'contributing';

export interface MarkdownHeading {
  readonly level: 1 | 2 | 3 | 4 | 5 | 6;
  readonly text: string;
  readonly line: number;
}

export interface MarkdownCodeBlock {
  readonly language?: string;
  readonly fenceChar: '`' | '~';
  readonly startLine: number;
  readonly endLine?: number;
  readonly lineCount: number;
  readonly unclosed: boolean;
}

export interface MarkdownDocumentMetadata {
  readonly id: string;
  readonly sourcePath: string;
  readonly directory: string;
  readonly kind: MarkdownDocumentKind;
  readonly title?: string;
  readonly headings: readonly MarkdownHeading[];
  readonly codeBlocks: readonly MarkdownCodeBlock[];
  readonly lineCount: number;
  readonly truncated: boolean;
}

export interface ParserStats {
  readonly metadataFilesConsidered: number;
  readonly metadataFilesParsed: number;
  readonly markdownDocumentsParsed: number;
  readonly aggregateBytesRead: number;
  readonly diagnosticsRecorded: number;
  readonly diagnosticsSuppressed: number;
}

export interface ParseMetadataOptions {
  readonly limits?: Partial<ParserLimits>;
  /** Forwarded solely to Phase 3 `readRepositoryTextFile`. */
  readonly fs?: DiscoveryFsAdapter;
}

export interface RepositoryMetadataResult {
  readonly nodeProjects: readonly NodeProjectMetadata[];
  readonly nodeLockfiles: readonly NodeLockfileRecord[];
  readonly nodeRuntimeFiles: readonly RuntimeDeclarationRecord[];
  readonly phpProjects: readonly PhpProjectMetadata[];
  readonly phpLockfiles: readonly PhpLockfileRecord[];
  readonly phpRuntimeFiles: readonly RuntimeDeclarationRecord[];
  readonly mavenProjects: readonly JavaMavenProjectMetadata[];
  readonly gradleProjects: readonly JavaGradleProjectMetadata[];
  readonly javaWrappers: readonly JavaWrapperMetadata[];
  readonly markdownDocuments: readonly MarkdownDocumentMetadata[];
  readonly refinedProjectClassification: ProjectClassification;
  readonly limits: ParserLimits;
  readonly stats: ParserStats;
  readonly truncated: boolean;
  readonly truncatedReasons: readonly ParserTruncationReason[];
  readonly diagnostics: readonly ParserDiagnostic[];
  readonly limitations: readonly string[];
  readonly ambiguities: readonly string[];
}
