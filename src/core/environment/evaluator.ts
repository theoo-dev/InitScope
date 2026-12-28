import path from 'node:path';

import { readRepositoryTextFile, type DiscoveryResult } from '../discovery/index.js';
import { normalizeFindings, type Finding } from '../domain/index.js';
import { parseExampleEnvFile, isSafeExampleEnvFilename } from './example-parser.js';
import {
  compareByDepthThenOrdinal,
  compareOrdinal,
  directoryOf,
  isValidRepoRelativePosixPath,
  pathDepth,
  truncateText,
} from './helpers.js';
import { ENVIRONMENT_RULES, isValidEnvironmentVariableName } from './rules.js';
import { extractEnvironmentReferences, getEnvironmentSourceLanguage } from './source-extractor.js';
import {
  validateEnvironmentLimits,
  type DynamicEnvironmentAccess,
  type DynamicEnvironmentAccessPattern,
  type EnvironmentDiagnostic,
  type EnvironmentEvaluationOptions,
  type EnvironmentEvaluationResult,
  type EnvironmentProjectScope,
  type EnvironmentSourceLanguage,
  type EnvironmentTruncationReason,
  type ExampleEnvDeclaration,
  type ExampleEnvFileRecord,
  type StaticEnvironmentReference,
} from './types.js';

const PROJECT_MANIFEST_NAMES = new Set([
  'package.json',
  'composer.json',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
]);

function isInDirectoryOrChild(fileDirLower: string, scopeDirLower: string): boolean {
  if (scopeDirLower === '') {
    return true;
  }
  return fileDirLower === scopeDirLower || fileDirLower.startsWith(`${scopeDirLower}/`);
}

function describeDynamicPattern(pattern: DynamicEnvironmentAccessPattern): string {
  switch (pattern) {
    case 'js_process_env_dynamic':
      return 'process.env[<dynamic>]';
    case 'php_getenv_dynamic':
      return 'getenv(<dynamic>)';
    case 'php_superglobal_env_dynamic':
      return '$_ENV[<dynamic>]';
    case 'php_superglobal_server_dynamic':
      return '$_SERVER[<dynamic>]';
    case 'java_system_getenv_dynamic':
      return 'System.getenv(<dynamic>)';
    case 'java_system_getenv_map':
      return 'System.getenv()';
  }
}

function truncateEvidence(text: string): string {
  return truncateText(text, 500);
}

const MAX_TITLE_LENGTH = 200;
const MAX_MESSAGE_LENGTH = 2000;
const MAX_RECOMMENDATION_LENGTH = 1000;

interface FileCandidate {
  readonly path: string;
  readonly sizeBytes: number;
}

interface InternalScope {
  readonly id: string;
  readonly directory: string;
  readonly dirLower: string;
  readonly exampleFiles: ExampleEnvFileRecord[];
  readonly sourceFiles: string[];
  readonly declarationsByName: Map<string, ExampleEnvDeclaration[]>;
  readonly staticRefsByName: Map<string, StaticEnvironmentReference[]>;
  readonly dynamicAccesses: DynamicEnvironmentAccess[];
  readonly explicitRequired: Set<string>;
  hasFailedExampleRead: boolean;
}

function isScopeDiscoveryUnreadable(scopeDirLower: string, discovery: DiscoveryResult): boolean {
  return discovery.diagnostics.some((diag) => {
    if (diag.code !== 'UNREADABLE_DIRECTORY') {
      return false;
    }
    const diagDirLower = (diag.path ?? '').toLowerCase();
    return diagDirLower === '' || isInDirectoryOrChild(diagDirLower, scopeDirLower);
  });
}

type Env001Outcome =
  | { readonly kind: 'ambiguous_root' }
  | { readonly kind: 'incomplete_example_set' }
  | { readonly kind: 'incomplete_discovery' }
  | { readonly kind: 'missing'; readonly confidence: 'high' | 'medium' };

function getEnv001Outcome(
  scope: InternalScope,
  discovery: DiscoveryResult,
  globalExampleTruncated: boolean,
  hasAmbiguousRootExample: boolean,
  hasUnassociatedFailedExampleRead: boolean,
): Env001Outcome {
  if (scope.hasFailedExampleRead || globalExampleTruncated) {
    return { kind: 'incomplete_example_set' };
  }
  if (scope.exampleFiles.length === 0 && hasUnassociatedFailedExampleRead) {
    return { kind: 'incomplete_example_set' };
  }
  if (scope.exampleFiles.length === 0 && hasAmbiguousRootExample) {
    return { kind: 'ambiguous_root' };
  }
  const scopeDiscoveryIncomplete =
    !discovery.complete || isScopeDiscoveryUnreadable(scope.dirLower, discovery);
  if (scope.exampleFiles.length === 0 && scopeDiscoveryIncomplete) {
    return { kind: 'incomplete_discovery' };
  }
  return {
    kind: 'missing',
    confidence: scope.exampleFiles.length > 0 && scopeDiscoveryIncomplete ? 'medium' : 'high',
  };
}

function deriveProjectDirectories(
  validPaths: readonly string[],
  options: EnvironmentEvaluationOptions,
): readonly string[] {
  const byLower = new Map<string, string>();
  const register = (dir: string): void => {
    const key = dir.toLowerCase();
    if (!byLower.has(key)) {
      byLower.set(key, dir);
    }
  };

  if (options.metadata !== undefined) {
    for (const p of options.metadata.nodeProjects) {
      register(p.directory);
    }
    for (const p of options.metadata.phpProjects) {
      register(p.directory);
    }
    for (const p of options.metadata.mavenProjects) {
      register(p.directory);
    }
    for (const p of options.metadata.gradleProjects) {
      register(p.directory);
    }
  } else {
    for (const posixPath of validPaths) {
      const baseLower = path.posix.basename(posixPath).toLowerCase();
      if (PROJECT_MANIFEST_NAMES.has(baseLower)) {
        register(directoryOf(posixPath));
      }
    }
  }

  if (byLower.size === 0) {
    return [''];
  }

  return [...byLower.values()].sort(
    (a, b) => (a === '' ? -1 : b === '' ? 1 : pathDepth(b) - pathDepth(a)) || compareOrdinal(a, b),
  );
}

function findOwningScope(
  fileDirLower: string,
  scopesBySpecificity: readonly InternalScope[],
): InternalScope | undefined {
  for (const scope of scopesBySpecificity) {
    if (isInDirectoryOrChild(fileDirLower, scope.dirLower)) {
      return scope;
    }
  }
  return undefined;
}

/**
 * Evaluates environment-variable consistency over a Phase 3 `DiscoveryResult`.
 *
 * Security invariants:
 * - Only `.env.example`, `.env.sample`, `.env.template` and supported source files are queued.
 * - Actual `.env`, `.env.local`, `.env.production`, and credential files are NEVER opened or read.
 * - Every permitted file read goes strictly through Phase 3 `readRepositoryTextFile`.
 * - Variable names and locations only — never assignment values or raw source snippets.
 */
export async function evaluateEnvironmentConsistency(
  discovery: DiscoveryResult,
  options: EnvironmentEvaluationOptions = {},
): Promise<EnvironmentEvaluationResult> {
  const limits = validateEnvironmentLimits(options.limits);
  const checkUnused = options.checkUnusedExampleVariables ?? true;
  const checkDynamic = options.checkDynamicAccess ?? true;

  const diagnostics: EnvironmentDiagnostic[] = [];
  const truncatedReasonSet = new Set<EnvironmentTruncationReason>();
  const limitations: string[] = [];
  let diagnosticsSuppressed = 0;

  const recordDiagnostic = (diagnostic: EnvironmentDiagnostic): void => {
    if (diagnostics.length >= limits.maxDiagnostics) {
      diagnosticsSuppressed += 1;
      return;
    }
    diagnostics.push(diagnostic);
  };

  const recordTruncation = (
    reason: EnvironmentTruncationReason,
    message: string,
    file?: string,
  ): void => {
    if (!truncatedReasonSet.has(reason)) {
      truncatedReasonSet.add(reason);
      recordDiagnostic({
        code: 'LIMIT_REACHED',
        message,
        ...(file !== undefined ? { file } : {}),
      });
    }
  };

  // Deduplicate, reject symlinks and malformed paths
  const seenPaths = new Set<string>();
  const validFiles: FileCandidate[] = [];
  for (const item of discovery.files) {
    if (item.isSymlink || !isValidRepoRelativePosixPath(item.path) || seenPaths.has(item.path)) {
      continue;
    }
    seenPaths.add(item.path);
    validFiles.push({ path: item.path, sizeBytes: item.sizeBytes });
  }
  validFiles.sort((a, b) => compareByDepthThenOrdinal(a.path, b.path));

  // Partition strictly into safe example env files and supported source files
  const exampleCandidates: FileCandidate[] = [];
  const sourceCandidates: Array<FileCandidate & { readonly language: EnvironmentSourceLanguage }> =
    [];

  for (const file of validFiles) {
    if (isSafeExampleEnvFilename(file.path)) {
      exampleCandidates.push(file);
      continue;
    }
    const language = getEnvironmentSourceLanguage(file.path);
    if (language !== undefined) {
      sourceCandidates.push({ path: file.path, sizeBytes: file.sizeBytes, language });
    }
  }

  let aggregateBytesRead = 0;
  const safeRead = async (filePath: string, estimatedSize: number): Promise<string | undefined> => {
    if (aggregateBytesRead + estimatedSize > limits.maxAggregateBytes) {
      recordTruncation(
        'max_aggregate_bytes',
        `Aggregate environment byte budget (${limits.maxAggregateBytes} bytes) reached.`,
        filePath,
      );
      return undefined;
    }

    const res = await readRepositoryTextFile(discovery, filePath, {
      maxFileSizeBytes: limits.maxFileSizeBytes,
      ...(options.fs !== undefined ? { fs: options.fs } : {}),
    });
    if (!res.ok) {
      recordDiagnostic({
        code: 'SAFE_READ_FAILED',
        message: `${res.reason}: ${res.diagnostic.message}`,
        file: filePath,
      });
      return undefined;
    }

    if (aggregateBytesRead + res.sizeBytes > limits.maxAggregateBytes) {
      recordTruncation(
        'max_aggregate_bytes',
        `Aggregate environment byte budget (${limits.maxAggregateBytes} bytes) reached.`,
        filePath,
      );
      return undefined;
    }

    aggregateBytesRead += res.sizeBytes;
    return res.content;
  };

  // 1. Parse safe example environment files (names only)
  const exampleFiles: ExampleEnvFileRecord[] = [];
  const failedExamplePaths: string[] = [];
  let exampleFilesParsed = 0;
  let globalExampleTruncated = false;
  const globalDistinctDeclared = new Set<string>();

  for (const candidate of exampleCandidates) {
    if (exampleFilesParsed >= limits.maxExampleFiles) {
      globalExampleTruncated = true;
      recordTruncation(
        'max_example_files',
        `Example environment file limit (${limits.maxExampleFiles}) reached.`,
        candidate.path,
      );
      break;
    }

    const content = await safeRead(candidate.path, candidate.sizeBytes);
    if (content === undefined) {
      if (truncatedReasonSet.has('max_aggregate_bytes')) {
        globalExampleTruncated = true;
        break;
      }
      failedExamplePaths.push(candidate.path);
      continue;
    }

    exampleFilesParsed += 1;
    const parsed = parseExampleEnvFile(content, candidate.path, {
      maxDistinctVariables: limits.maxDistinctVariables,
    });
    // Enforce global distinct variable budget across multiple example files
    const keptDeclarations: ExampleEnvDeclaration[] = [];
    const keptNames: string[] = [];
    for (const decl of parsed.record.declarations) {
      if (!globalDistinctDeclared.has(decl.name)) {
        if (globalDistinctDeclared.size >= limits.maxDistinctVariables) {
          globalExampleTruncated = true;
          recordTruncation(
            'max_distinct_variables',
            `Distinct environment variable limit (${limits.maxDistinctVariables}) reached.`,
            candidate.path,
          );
          continue;
        }
        globalDistinctDeclared.add(decl.name);
      }
      keptDeclarations.push(decl);
      keptNames.push(decl.name);
    }

    parsed.diagnostics.forEach(recordDiagnostic);
    if (parsed.truncated) {
      globalExampleTruncated = true;
      truncatedReasonSet.add('max_distinct_variables');
    }

    exampleFiles.push({
      ...parsed.record,
      variableNames: [...new Set(keptNames)].sort(compareOrdinal),
      declarations: keptDeclarations,
    });
  }

  // 2. Scan supported source files (static + dynamic references, no snippets)
  const references: StaticEnvironmentReference[] = [];
  const dynamicAccesses: DynamicEnvironmentAccess[] = [];
  let sourceFilesScanned = 0;
  let totalReferencesCollected = 0;
  let sourceScanTruncated = false;
  let sourceReadFailed = false;

  if (!truncatedReasonSet.has('max_aggregate_bytes')) {
    for (const candidate of sourceCandidates) {
      if (sourceFilesScanned >= limits.maxSourceFiles) {
        sourceScanTruncated = true;
        recordTruncation(
          'max_source_files',
          `Source file limit (${limits.maxSourceFiles}) reached.`,
          candidate.path,
        );
        break;
      }
      if (totalReferencesCollected >= limits.maxReferences) {
        sourceScanTruncated = true;
        recordTruncation(
          'max_references',
          `Environment reference limit (${limits.maxReferences}) reached.`,
          candidate.path,
        );
        break;
      }

      const content = await safeRead(candidate.path, candidate.sizeBytes);
      if (content === undefined) {
        if (truncatedReasonSet.has('max_aggregate_bytes')) {
          sourceScanTruncated = true;
          break;
        }
        sourceReadFailed = true;
        continue;
      }

      sourceFilesScanned += 1;
      const extracted = extractEnvironmentReferences(content, candidate.path, candidate.language, {
        maxReferences: Math.max(1, limits.maxReferences - totalReferencesCollected),
      });
      extracted.diagnostics.forEach(recordDiagnostic);
      if (extracted.truncated) {
        sourceScanTruncated = true;
        truncatedReasonSet.add('max_references');
      }

      references.push(...extracted.references);
      dynamicAccesses.push(...extracted.dynamicAccesses);
      totalReferencesCollected += extracted.references.length + extracted.dynamicAccesses.length;
    }
  } else {
    sourceScanTruncated = sourceCandidates.length > 0;
  }

  // 3. Establish conservative project/subproject scopes (sibling subprojects strictly isolated)
  const projectDirs = deriveProjectDirectories(
    validFiles.map((f) => f.path),
    options,
  );
  const scopesBySpecificity: InternalScope[] = projectDirs
    .map((dir) => ({
      id: dir === '' ? 'root' : dir,
      directory: dir,
      dirLower: dir.toLowerCase(),
      exampleFiles: [],
      sourceFiles: [],
      declarationsByName: new Map<string, ExampleEnvDeclaration[]>(),
      staticRefsByName: new Map<string, StaticEnvironmentReference[]>(),
      dynamicAccesses: [],
      explicitRequired: new Set<string>(),
      hasFailedExampleRead: false,
    }))
    .sort(
      (a, b) =>
        pathDepth(b.directory) - pathDepth(a.directory) || compareOrdinal(b.directory, a.directory),
    );

  const rootScope = scopesBySpecificity.find((s) => s.directory === '');
  // Ensure root scope sorts last when assigning nested files
  const assignmentOrder = [
    ...scopesBySpecificity.filter((s) => s.directory !== ''),
    ...(rootScope !== undefined ? [rootScope] : []),
  ];

  const unassociatedExampleFiles: ExampleEnvFileRecord[] = [];
  for (const ex of exampleFiles) {
    const owner = findOwningScope(ex.directory.toLowerCase(), assignmentOrder);
    if (owner === undefined) {
      unassociatedExampleFiles.push(ex);
      recordDiagnostic({
        code: 'AMBIGUOUS_PROJECT_ASSOCIATION',
        message: `Example environment file "${ex.file}" cannot be confidently associated with a single subproject.`,
        file: ex.file,
      });
      continue;
    }
    owner.exampleFiles.push(ex);
    for (const decl of ex.declarations) {
      const list = owner.declarationsByName.get(decl.name) ?? [];
      list.push(decl);
      owner.declarationsByName.set(decl.name, list);
    }
  }

  let hasUnassociatedFailedExampleRead = false;
  for (const failedPath of failedExamplePaths) {
    const owner = findOwningScope(directoryOf(failedPath).toLowerCase(), assignmentOrder);
    if (owner !== undefined) {
      owner.hasFailedExampleRead = true;
    } else {
      hasUnassociatedFailedExampleRead = true;
    }
  }

  const unassociatedSourceFiles = new Set<string>();
  const scopeBySourceFile = new Map<string, InternalScope>();
  for (const candidate of sourceCandidates) {
    const owner = findOwningScope(directoryOf(candidate.path).toLowerCase(), assignmentOrder);
    if (owner === undefined) {
      unassociatedSourceFiles.add(candidate.path);
      continue;
    }
    owner.sourceFiles.push(candidate.path);
    scopeBySourceFile.set(candidate.path, owner);
  }

  const distinctReferencedGlobal = new Set<string>();
  for (const ref of references) {
    distinctReferencedGlobal.add(ref.name);
    const owner = scopeBySourceFile.get(ref.file);
    if (owner === undefined) {
      continue;
    }
    const list = owner.staticRefsByName.get(ref.name) ?? [];
    list.push(ref);
    owner.staticRefsByName.set(ref.name, list);
  }

  for (const dyn of dynamicAccesses) {
    const owner = scopeBySourceFile.get(dyn.file);
    if (owner !== undefined) {
      owner.dynamicAccesses.push(dyn);
    }
  }

  // Handle explicit requiredVariables (future Phase 9 config seam)
  const validRequiredVars = new Set<string>();
  const globalMissingRequired: string[] = [];
  if (options.requiredVariables !== undefined) {
    for (const rawName of options.requiredVariables) {
      const name = rawName.trim();
      if (!isValidEnvironmentVariableName(name)) {
        recordDiagnostic({
          code: 'INVALID_REQUIRED_VARIABLE',
          message: 'Ignoring invalid required environment variable name.',
        });
        continue;
      }
      validRequiredVars.add(name);
    }

    const sortedRequired = [...validRequiredVars].sort(compareOrdinal);
    if (rootScope !== undefined) {
      for (const name of sortedRequired) {
        rootScope.explicitRequired.add(name);
      }
    } else if (assignmentOrder.length === 1 && assignmentOrder[0] !== undefined) {
      for (const name of sortedRequired) {
        assignmentOrder[0].explicitRequired.add(name);
      }
    } else if (sortedRequired.length > 0) {
      // Multiple subprojects without a root manifest: check against union of declared vars
      // rather than falsely warning every sibling subproject.
      limitations.push(
        'Repository has multiple subprojects without a root manifest; explicit requiredVariables were checked against the union of discovered example files.',
      );
      for (const name of sortedRequired) {
        for (const scope of assignmentOrder) {
          if (scope.declarationsByName.has(name)) {
            scope.explicitRequired.add(name);
          }
        }
        if (!globalDistinctDeclared.has(name)) {
          globalMissingRequired.push(name);
        }
      }
    }
  }

  const hasAmbiguousRootExample = unassociatedExampleFiles.some((ex) => ex.directory === '');
  if (unassociatedExampleFiles.length > 0) {
    limitations.push(
      'One or more example environment files could not be confidently associated with a single project scope; sibling projects remain isolated.',
    );
  }
  if (unassociatedSourceFiles.size > 0) {
    limitations.push(
      'One or more source files reside outside detected project directories and were not evaluated against unrelated subproject example files (recognizable dynamic accesses are still surfaced via ENV003).',
    );
  }
  const anyExampleReadFailed = failedExamplePaths.length > 0;
  if (globalExampleTruncated || anyExampleReadFailed) {
    limitations.push(
      'One or more example environment files were unreadable or truncated; affected missing-variable (ENV001) findings are reported as not_checked.',
    );
  }

  // 4. Emit ENV001, ENV002, ENV003 findings
  const rawFindings: Finding[] = [];
  const sourceScanIncomplete = sourceScanTruncated || sourceReadFailed || !discovery.complete;
  let downgradedEnv001ForIncompleteDiscovery = false;

  const scopesSorted = [...assignmentOrder].sort((a, b) => compareOrdinal(a.id, b.id));
  for (const scope of scopesSorted) {
    const exampleListText =
      scope.exampleFiles.length > 0
        ? scope.exampleFiles
            .map((f) => f.file)
            .sort(compareOrdinal)
            .join(', ')
        : 'any applicable example environment file';

    const outcome = getEnv001Outcome(
      scope,
      discovery,
      globalExampleTruncated,
      hasAmbiguousRootExample,
      hasUnassociatedFailedExampleRead,
    );

    // ENV001 — referenced variable not documented
    for (const varName of [...scope.staticRefsByName.keys()].sort(compareOrdinal)) {
      if (scope.declarationsByName.has(varName)) {
        continue;
      }
      const refs = [...(scope.staticRefsByName.get(varName) ?? [])].sort(
        (a, b) => compareOrdinal(a.file, b.file) || a.line - b.line,
      );
      const firstRef = refs[0];
      if (firstRef === undefined) {
        continue;
      }

      if (outcome.kind === 'ambiguous_root') {
        const discoveryNote = discovery.complete
          ? ''
          : ' Repository discovery was also incomplete.';
        rawFindings.push({
          ruleId: 'ENV001',
          category: 'environment',
          status: 'not_checked',
          severity: 'warning',
          title: truncateText(
            'Environment variable documentation cannot be verified for subproject',
            MAX_TITLE_LENGTH,
          ),
          message: truncateText(
            `${varName} is referenced in project "${scope.id}", which has no local example environment file while a root-level example file cannot be confidently associated.${discoveryNote}`,
            MAX_MESSAGE_LENGTH,
          ),
          evidence: truncateEvidence(
            `Symbol ${varName} referenced ${refs.length}x (first: ${firstRef.file}:${firstRef.line}); no local example file in "${scope.id}"${discovery.complete ? '' : ' (discovery incomplete)'}`,
          ),
          file: firstRef.file,
          line: firstRef.line,
          recommendation: truncateText(
            `Add a .env.example inside "${scope.directory}" documenting ${varName}= without real secret values.`,
            MAX_RECOMMENDATION_LENGTH,
          ),
          confidence: 'low',
        });
        continue;
      }

      if (outcome.kind === 'incomplete_example_set') {
        rawFindings.push({
          ruleId: 'ENV001',
          category: 'environment',
          status: 'not_checked',
          severity: 'warning',
          title: truncateText(
            'Environment variable documentation could not be fully verified',
            MAX_TITLE_LENGTH,
          ),
          message: truncateText(
            `${varName} is referenced in source code (${refs.length} ${refs.length === 1 ? 'occurrence' : 'occurrences'}), and was not found in parsed declarations, but example environment file reading was incomplete.`,
            MAX_MESSAGE_LENGTH,
          ),
          evidence: truncateEvidence(
            `Symbol ${varName} referenced via ${firstRef.pattern} (${refs.length}x); example file set incomplete`,
          ),
          file: firstRef.file,
          line: firstRef.line,
          recommendation: truncateText(
            `Resolve unreadable or truncated example environment files and confirm ${varName}= is declared.`,
            MAX_RECOMMENDATION_LENGTH,
          ),
          confidence: 'low',
        });
        continue;
      }

      if (outcome.kind === 'incomplete_discovery') {
        downgradedEnv001ForIncompleteDiscovery = true;
        rawFindings.push({
          ruleId: 'ENV001',
          category: 'environment',
          status: 'not_checked',
          severity: 'warning',
          title: truncateText(
            'Environment variable documentation could not be verified due to incomplete discovery',
            MAX_TITLE_LENGTH,
          ),
          message: truncateText(
            `${varName} is referenced in source code (${refs.length} ${refs.length === 1 ? 'occurrence' : 'occurrences'}), and no applicable example environment file was discovered, but repository discovery was incomplete.`,
            MAX_MESSAGE_LENGTH,
          ),
          evidence: truncateEvidence(
            `Symbol ${varName} referenced via ${firstRef.pattern} (${refs.length}x); discovery incomplete and no example file found`,
          ),
          file: firstRef.file,
          line: firstRef.line,
          recommendation: truncateText(
            `Complete repository discovery (or review exclusions/limits) and verify ${varName}= is documented in .env.example.`,
            MAX_RECOMMENDATION_LENGTH,
          ),
          confidence: 'low',
        });
        continue;
      }

      rawFindings.push({
        ruleId: 'ENV001',
        category: 'environment',
        status: 'warning',
        severity: 'warning',
        title: truncateText(
          'Referenced environment variable not documented in example file',
          MAX_TITLE_LENGTH,
        ),
        message: truncateText(
          `${varName} is referenced in source code (${refs.length} ${refs.length === 1 ? 'occurrence' : 'occurrences'}) but is not declared in ${exampleListText}.`,
          MAX_MESSAGE_LENGTH,
        ),
        evidence: truncateEvidence(
          `Symbol ${varName} referenced via ${firstRef.pattern} (${refs.length}x); absent from ${exampleListText}`,
        ),
        file: firstRef.file,
        line: firstRef.line,
        recommendation: truncateText(
          `Declare ${varName}= in .env.example (or .env.sample / .env.template) using an empty or redacted placeholder.`,
          MAX_RECOMMENDATION_LENGTH,
        ),
        confidence: outcome.confidence,
      });
    }

    // ENV001 — explicitly required variable not documented
    for (const varName of [...scope.explicitRequired].sort(compareOrdinal)) {
      if (scope.declarationsByName.has(varName)) {
        continue;
      }
      if (scope.staticRefsByName.has(varName)) {
        continue; // Already reported above for this scope
      }
      const isIncomplete = outcome.kind !== 'missing';
      if (outcome.kind === 'incomplete_discovery') {
        downgradedEnv001ForIncompleteDiscovery = true;
      }
      const reasonText =
        outcome.kind === 'incomplete_example_set'
          ? 'example environment file reading was incomplete'
          : outcome.kind === 'incomplete_discovery'
            ? 'repository discovery was incomplete and no applicable example file was found'
            : outcome.kind === 'ambiguous_root'
              ? 'no local example file exists and a root-level example file cannot be confidently associated'
              : `is not declared in ${exampleListText}`;
      rawFindings.push({
        ruleId: 'ENV001',
        category: 'environment',
        status: isIncomplete ? 'not_checked' : 'warning',
        severity: 'warning',
        title: truncateText(
          'Explicitly required environment variable not documented in example file',
          MAX_TITLE_LENGTH,
        ),
        message: truncateText(
          isIncomplete
            ? `${varName} is listed as explicitly required for project "${scope.id}", but ${reasonText}.`
            : `${varName} is listed as explicitly required for project "${scope.id}" but ${reasonText}.`,
          MAX_MESSAGE_LENGTH,
        ),
        evidence: truncateEvidence(
          `Required symbol ${varName} (explicit configuration input); ${isIncomplete ? 'example coverage unverified' : `absent from ${exampleListText}`}`,
        ),
        recommendation: truncateText(
          `Declare ${varName}= in .env.example (or .env.sample / .env.template) using an empty or redacted placeholder.`,
          MAX_RECOMMENDATION_LENGTH,
        ),
        confidence: outcome.kind === 'missing' ? outcome.confidence : 'low',
      });
    }

    // ENV002 — documented variable appears unused (suppressed if source scanning incomplete)
    if (checkUnused && !sourceScanIncomplete) {
      for (const varName of [...scope.declarationsByName.keys()].sort(compareOrdinal)) {
        if (scope.staticRefsByName.has(varName) || scope.explicitRequired.has(varName)) {
          continue;
        }
        const decls = [...(scope.declarationsByName.get(varName) ?? [])].sort(
          (a, b) => compareOrdinal(a.file, b.file) || a.line - b.line,
        );
        const firstDecl = decls[0];
        if (firstDecl === undefined) {
          continue;
        }
        rawFindings.push({
          ruleId: 'ENV002',
          category: 'environment',
          status: 'info',
          severity: 'info',
          title: truncateText(
            'Documented environment variable appears unused in static checks',
            MAX_TITLE_LENGTH,
          ),
          message: truncateText(
            `${varName} is declared in ${firstDecl.file} but no matching statically recognized reference was found in supported source files for project "${scope.id}". Dynamic or unsupported access patterns may still consume it.`,
            MAX_MESSAGE_LENGTH,
          ),
          evidence: truncateEvidence(
            `Symbol ${varName} declared in ${firstDecl.file}:${firstDecl.line}; no static reference in scope "${scope.id}"`,
          ),
          file: firstDecl.file,
          line: firstDecl.line,
          recommendation: truncateText(
            `Confirm whether ${varName} is still required (including dynamic or external runtime access) before removing it from ${firstDecl.file}.`,
            MAX_RECOMMENDATION_LENGTH,
          ),
          confidence: 'low',
        });
      }
    }
  }

  // ENV003 — dynamic / whole-map environment access across ALL scanned source files
  // (including unscoped/shared files outside detected project directories), aggregated per file + pattern.
  if (checkDynamic) {
    const grouped = new Map<
      string,
      Map<DynamicEnvironmentAccessPattern, DynamicEnvironmentAccess[]>
    >();
    for (const dyn of dynamicAccesses) {
      let byPattern = grouped.get(dyn.file);
      if (byPattern === undefined) {
        byPattern = new Map<DynamicEnvironmentAccessPattern, DynamicEnvironmentAccess[]>();
        grouped.set(dyn.file, byPattern);
      }
      const list = byPattern.get(dyn.pattern) ?? [];
      list.push(dyn);
      byPattern.set(dyn.pattern, list);
    }

    for (const file of [...grouped.keys()].sort(compareOrdinal)) {
      const byPattern = grouped.get(file);
      if (byPattern === undefined) {
        continue;
      }
      for (const pattern of [...byPattern.keys()].sort(compareOrdinal)) {
        const list = [...(byPattern.get(pattern) ?? [])].sort((a, b) => a.line - b.line);
        const first = list[0];
        if (first === undefined) {
          continue;
        }
        const label = describeDynamicPattern(first.pattern);
        const isUnscoped = unassociatedSourceFiles.has(first.file);
        rawFindings.push({
          ruleId: 'ENV003',
          category: 'environment',
          status: 'not_checked',
          severity: 'info',
          title: truncateText(
            'Dynamic environment access cannot be verified statically',
            MAX_TITLE_LENGTH,
          ),
          message: truncateText(
            `${first.file} performs ${list.length} ${list.length === 1 ? 'access' : 'accesses'} using ${label}, whose variable name cannot be determined statically. No variable name was guessed.${isUnscoped ? ' This file resides outside detected project directories and was not associated with any subproject example file.' : ''}`,
            MAX_MESSAGE_LENGTH,
          ),
          evidence: truncateEvidence(
            `${label} observed ${list.length}x in ${first.file} (first: line ${first.line})`,
          ),
          file: first.file,
          line: first.line,
          recommendation:
            'Document dynamically accessed variable names explicitly in .env.example (or future initscope.config.json required list).',
          confidence: 'low',
        });
      }
    }
  }

  const globalExampleIncomplete = globalExampleTruncated || anyExampleReadFailed;
  const hasAnyUnreadableDirectory = discovery.diagnostics.some(
    (diag) => diag.code === 'UNREADABLE_DIRECTORY',
  );
  const globalDiscoveryUnverified = !discovery.complete || hasAnyUnreadableDirectory;
  const globalIncompleteDiscoveryWithoutExamples =
    globalDiscoveryUnverified && exampleCandidates.length === 0;
  if (globalIncompleteDiscoveryWithoutExamples && globalMissingRequired.length > 0) {
    downgradedEnv001ForIncompleteDiscovery = true;
  }
  const globalRequiredNotChecked =
    globalExampleIncomplete || globalIncompleteDiscoveryWithoutExamples;
  for (const varName of globalMissingRequired) {
    const reasonText = globalExampleIncomplete
      ? 'example environment file reading was incomplete'
      : globalIncompleteDiscoveryWithoutExamples
        ? 'repository discovery was incomplete and no example environment file was found'
        : 'is not declared in any discovered example environment file';
    rawFindings.push({
      ruleId: 'ENV001',
      category: 'environment',
      status: globalRequiredNotChecked ? 'not_checked' : 'warning',
      severity: 'warning',
      title: truncateText(
        'Explicitly required environment variable not documented in any example file',
        MAX_TITLE_LENGTH,
      ),
      message: truncateText(
        globalRequiredNotChecked
          ? `${varName} is listed as explicitly required, but ${reasonText}.`
          : `${varName} is listed as explicitly required but ${reasonText}.`,
        MAX_MESSAGE_LENGTH,
      ),
      evidence: truncateEvidence(
        `Required symbol ${varName} (explicit configuration input); ${globalRequiredNotChecked ? 'example coverage unverified' : 'absent from all example files'}`,
      ),
      recommendation: truncateText(
        `Declare ${varName}= in the appropriate project .env.example (or .env.sample / .env.template) using an empty or redacted placeholder.`,
        MAX_RECOMMENDATION_LENGTH,
      ),
      confidence: globalRequiredNotChecked
        ? 'low'
        : exampleCandidates.length > 0 && globalDiscoveryUnverified
          ? 'medium'
          : 'high',
    });
  }
  if (downgradedEnv001ForIncompleteDiscovery) {
    limitations.push(
      'Repository discovery was incomplete and no applicable example environment file could be established; affected ENV001 findings were reported as not_checked.',
    );
  }

  // Normalize & bound findings deterministically
  const normalizedAll = normalizeFindings(rawFindings);
  let findings = normalizedAll;
  let findingsSuppressed = 0;
  if (normalizedAll.length > limits.maxFindings) {
    findingsSuppressed = normalizedAll.length - limits.maxFindings;
    findings = normalizedAll.slice(0, limits.maxFindings);
    recordTruncation(
      'max_findings',
      `Environment findings limit (${limits.maxFindings}) reached; suppressed ${findingsSuppressed}.`,
    );
  }

  const truncatedReasons = [...truncatedReasonSet].sort(compareOrdinal);
  if (truncatedReasons.length > 0) {
    limitations.push(
      `Environment analysis was truncated (${truncatedReasons.join(', ')}); results may be incomplete.`,
    );
  }
  if (!discovery.complete) {
    limitations.push(
      'Repository discovery was incomplete; unused-variable (ENV002) checks were suppressed.',
    );
  } else if (sourceScanTruncated && checkUnused) {
    limitations.push(
      'Source scanning was truncated; unused-variable (ENV002) checks were suppressed to avoid false positives.',
    );
  } else if (sourceReadFailed && checkUnused) {
    limitations.push(
      'One or more source files failed safe reading; unused-variable (ENV002) checks were suppressed to avoid false positives.',
    );
  }
  if (diagnosticsSuppressed > 0) {
    limitations.push(
      `Suppressed ${diagnosticsSuppressed} additional environment ${diagnosticsSuppressed === 1 ? 'diagnostic' : 'diagnostics'} due to maxDiagnostics limit.`,
    );
  }

  const scopes: EnvironmentProjectScope[] = scopesSorted.map((scope) => ({
    id: scope.id,
    directory: scope.directory,
    exampleFiles: scope.exampleFiles.map((f) => f.file).sort(compareOrdinal),
    sourceFiles: [...scope.sourceFiles].sort(compareOrdinal),
    declaredVariables: [...scope.declarationsByName.keys()].sort(compareOrdinal),
    referencedVariables: [...scope.staticRefsByName.keys()].sort(compareOrdinal),
    dynamicAccessCount: scope.dynamicAccesses.length,
    explicitRequiredVariables: [...scope.explicitRequired].sort(compareOrdinal),
  }));

  exampleFiles.sort((a, b) => compareOrdinal(a.file, b.file));
  references.sort(
    (a, b) =>
      compareOrdinal(a.file, b.file) ||
      a.line - b.line ||
      compareOrdinal(a.name, b.name) ||
      compareOrdinal(a.pattern, b.pattern),
  );
  dynamicAccesses.sort(
    (a, b) =>
      compareOrdinal(a.file, b.file) || a.line - b.line || compareOrdinal(a.pattern, b.pattern),
  );
  diagnostics.sort(
    (a, b) =>
      compareOrdinal(a.file ?? '', b.file ?? '') ||
      compareOrdinal(a.code, b.code) ||
      (a.line ?? 0) - (b.line ?? 0) ||
      compareOrdinal(a.message, b.message),
  );
  limitations.sort(compareOrdinal);

  return {
    rules: ENVIRONMENT_RULES,
    findings,
    exampleFiles,
    references,
    dynamicAccesses,
    scopes,
    limits,
    stats: {
      exampleFilesConsidered: exampleCandidates.length,
      exampleFilesParsed,
      sourceFilesConsidered: sourceCandidates.length,
      sourceFilesScanned,
      aggregateBytesRead,
      staticReferencesFound: references.length,
      dynamicAccessesFound: dynamicAccesses.length,
      distinctDeclaredVariables: globalDistinctDeclared.size,
      distinctReferencedVariables: distinctReferencedGlobal.size,
      findingsEmitted: findings.length,
      findingsSuppressed,
      diagnosticsRecorded: diagnostics.length,
      diagnosticsSuppressed,
    },
    truncated: truncatedReasons.length > 0,
    truncatedReasons,
    diagnostics,
    limitations,
  };
}
