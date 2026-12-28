import type { DiscoveryResult } from '../discovery/index.js';
import {
  evaluateDocumentationConsistency,
  type DocumentationEvaluationResult,
  type ExtractedDocumentRuntimeMention,
} from '../documentation/index.js';
import { normalizeFindings, type Finding, type Rule } from '../domain/index.js';
import {
  evaluateEnvironmentConsistency,
  type EnvironmentEvaluationResult,
} from '../environment/index.js';
import type {
  JavaGradleProjectMetadata,
  JavaMavenProjectMetadata,
  JavaVersionDeclaration,
  NodeLockfileRecord,
  RepositoryMetadataResult,
  RuntimeDeclarationRecord,
} from '../../parsers/index.js';
import {
  compareOrdinal,
  directoryOf,
  isAncestorDirectory,
  isValidRepoRelativePosixPath,
  resolveProjectScope,
  truncateText,
} from './helpers.js';
import { CONFIGURATION_RULES } from './rules.js';
import {
  validateConfigurationLimits,
  type ConfigurationCrossValidationOptions,
  type ConfigurationCrossValidationResult,
  type ConfigurationDiagnostic,
  type ConfigurationTruncationReason,
} from './types.js';
import {
  parseJavaConstraint,
  parseNodeConstraint,
  parsePhpConstraint,
  rangesIntersect,
  type ParsedVersionConstraint,
} from './versions.js';

type SupportedPackageManager = 'npm' | 'pnpm' | 'yarn';

interface ScopedRuntimeDeclaration {
  readonly sourcePath: string;
  readonly line?: number;
  readonly label: string;
  readonly raw: string;
  readonly fromDoc: boolean;
  readonly role: 'constraint' | 'runtime_file' | 'platform' | 'doc';
  readonly parsed: ParsedVersionConstraint;
}

function makeFinding(params: {
  readonly ruleId: Finding['ruleId'];
  readonly category: Finding['category'];
  readonly status: Finding['status'];
  readonly severity: Finding['severity'];
  readonly title: string;
  readonly message: string;
  readonly evidence: string;
  readonly file?: string;
  readonly line?: number;
  readonly recommendation: string;
  readonly confidence: NonNullable<Finding['confidence']>;
}): Finding {
  const validFile =
    params.file !== undefined && isValidRepoRelativePosixPath(params.file)
      ? params.file
      : undefined;
  return {
    ruleId: params.ruleId,
    category: params.category,
    status: params.status,
    severity: params.severity,
    title: truncateText(params.title, 200),
    message: truncateText(params.message, 2000),
    evidence: truncateText(params.evidence, 500),
    ...(validFile !== undefined ? { file: validFile } : {}),
    ...(validFile !== undefined && params.line !== undefined ? { line: params.line } : {}),
    recommendation: truncateText(params.recommendation, 1000),
    confidence: params.confidence,
  };
}

function normalizeLockfileManager(lockfile: NodeLockfileRecord): SupportedPackageManager {
  return lockfile.type === 'npm-shrinkwrap' ? 'npm' : lockfile.type;
}

function isSupportedPackageManager(name: string | undefined): name is SupportedPackageManager {
  return name === 'npm' || name === 'pnpm' || name === 'yarn';
}

function formatDecl(decl: ScopedRuntimeDeclaration): string {
  const loc = decl.line !== undefined ? `${decl.sourcePath}:${decl.line}` : decl.sourcePath;
  const val = decl.parsed.supported ? decl.parsed.normalized : decl.raw;
  return `${decl.label}(${loc})="${val}"`;
}

function deduplicateRules(ruleLists: ReadonlyArray<readonly Rule[]>): readonly Rule[] {
  const byId = new Map<string, Rule>();
  for (const list of ruleLists) {
    for (const rule of list) {
      if (!byId.has(rule.id)) {
        byId.set(rule.id, rule);
      }
    }
  }
  return [...byId.values()].sort((a, b) => compareOrdinal(a.id, b.id));
}

function javaMajorOf(decl: JavaVersionDeclaration): number | undefined {
  if (!decl.resolved || decl.normalizedVersion === undefined) {
    return undefined;
  }
  const num = Number(decl.normalizedVersion);
  return Number.isInteger(num) && num >= 1 && num <= 99 ? num : undefined;
}

function distinctSortedNumbers(values: readonly number[]): readonly number[] {
  return [...new Set(values)].sort((a, b) => a - b);
}

/**
 * Performs normalized, read-only configuration cross-validation across runtime declarations,
 * package managers, build entry points, documentation, and environment consistency.
 *
 * Reuses Phase 3 discovery, Phase 5 normalized metadata, Phase 6 environment evaluation,
 * and Phase 7 documentation evaluation without duplicating findings or executing target code.
 * Dockerfile/Compose relationship checks (FR-009) remain explicitly deferred.
 */
export async function evaluateConfigurationCrossValidation(
  discovery: DiscoveryResult,
  metadata: RepositoryMetadataResult,
  options: ConfigurationCrossValidationOptions = {},
): Promise<ConfigurationCrossValidationResult> {
  const limits = validateConfigurationLimits(options.limits);
  const includeDocumentation = options.includeDocumentation !== false;
  const includeEnvironment = options.includeEnvironment !== false;

  const diagnostics: ConfigurationDiagnostic[] = [];
  const truncatedReasonSet = new Set<ConfigurationTruncationReason>();
  const limitations: string[] = [];
  const rawFindings: Finding[] = [];
  let diagnosticsSuppressed = 0;

  const recordDiagnostic = (diagnostic: ConfigurationDiagnostic): void => {
    if (diagnostics.length >= limits.maxDiagnostics) {
      diagnosticsSuppressed += 1;
      return;
    }
    diagnostics.push(diagnostic);
  };

  const recordTruncation = (
    reason: ConfigurationTruncationReason,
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

  const pushFinding = (finding: Finding): void => {
    rawFindings.push(finding);
  };

  const emitAmbiguousDocMentions = (
    ruleId: 'RNT001' | 'RNT002' | 'RNT003',
    ecosystem: 'node' | 'php' | 'java',
    label: string,
    manifestName: string,
    mentions: readonly ExtractedDocumentRuntimeMention[],
  ): void => {
    const byFile = new Map<string, ExtractedDocumentRuntimeMention[]>();
    for (const mention of mentions) {
      const bucket = byFile.get(mention.file) ?? [];
      bucket.push(mention);
      byFile.set(mention.file, bucket);
    }
    for (const [file, fileMentions] of [...byFile.entries()].sort((a, b) =>
      compareOrdinal(a[0], b[0]),
    )) {
      const first = fileMentions[0];
      if (first === undefined) {
        continue;
      }
      recordDiagnostic({
        code: 'AMBIGUOUS_PROJECT_SCOPE',
        message: `Documented ${label} version mention in "${file}" cannot be mapped unambiguously to a single ${manifestName}.`,
        source: file,
        line: first.line,
      });
      pushFinding(
        makeFinding({
          ruleId,
          category: 'runtime',
          status: 'not_checked',
          severity: 'info',
          title: `Documented ${label} version has ambiguous project scope`,
          message: `Documented ${label} version mention(s) in "${file}" could not be associated with a single ${label} project in this multi-project repository.`,
          evidence: `ecosystem=${ecosystem}; file=${file}; versions=${fileMentions.map((m) => m.rawVersion).join(',')}`,
          file,
          line: first.line,
          recommendation: `Document per-project ${label} version requirements in each subproject README to enable exact cross-validation.`,
          confidence: 'low',
        }),
      );
    }
  };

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
        'Repository discovery was incomplete; cross-validation covers discovered files only and may downgrade missing-signal checks.',
    });
    limitations.push(
      'Repository discovery was incomplete; configuration cross-validation results cover discovered files only.',
    );
  }

  if (metadata.truncated) {
    recordDiagnostic({
      code: 'METADATA_INCOMPLETE',
      message: `Phase 5 metadata parsing was truncated (${metadata.truncatedReasons.join(', ')}); some cross-file comparisons may be incomplete.`,
    });
    limitations.push(
      `Phase 5 metadata parsing was truncated (${metadata.truncatedReasons.join(', ')}); some cross-file checks may be incomplete.`,
    );
  }

  // Reuse or invoke Phase 7 (documentation) and Phase 6 (environment)
  let documentationResult: DocumentationEvaluationResult | undefined = options.documentationResult;
  if (documentationResult === undefined && includeDocumentation) {
    documentationResult = await evaluateDocumentationConsistency(discovery, metadata, {
      ...options.documentationOptions,
      ...(options.fs !== undefined ? { fs: options.fs } : {}),
    });
  }

  let environmentResult: EnvironmentEvaluationResult | undefined = options.environmentResult;
  if (environmentResult === undefined && includeEnvironment) {
    environmentResult = await evaluateEnvironmentConsistency(discovery, {
      ...options.environmentOptions,
      metadata,
      ...(options.fs !== undefined ? { fs: options.fs } : {}),
    });
  }

  // Build project directory index across all ecosystems for conservative scoping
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

  const runtimeMentions: readonly ExtractedDocumentRuntimeMention[] =
    documentationResult?.extractedRuntimeMentions ?? [];

  const capDeclarations = <T>(items: readonly T[], source: string): readonly T[] => {
    if (items.length <= limits.maxDeclarationsPerProject) {
      return items;
    }
    recordTruncation(
      'max_declarations_per_project',
      `Declaration limit (${limits.maxDeclarationsPerProject}) reached for "${source}".`,
      source,
    );
    return items.slice(0, limits.maxDeclarationsPerProject);
  };

  // =========================================================================
  // 1A. Node.js runtime version consistency (RNT001)
  // =========================================================================
  const nodeDocMentionsByDir = new Map<string, ExtractedDocumentRuntimeMention[]>();
  const ambiguousNodeDocMentions: ExtractedDocumentRuntimeMention[] = [];
  for (const mention of runtimeMentions) {
    if (mention.ecosystem !== 'node') {
      continue;
    }
    const scope = resolveProjectScope(
      directoryOf(mention.file),
      metadata.nodeProjects,
      allProjectDirsLower,
    );
    if (scope.status === 'matched') {
      const key = scope.project.directory.toLowerCase();
      const bucket = nodeDocMentionsByDir.get(key) ?? [];
      bucket.push(mention);
      nodeDocMentionsByDir.set(key, bucket);
    } else if (scope.status === 'ambiguous') {
      ambiguousNodeDocMentions.push(mention);
    }
  }

  const checkedNodeRuntimeDirs = new Set<string>();
  const evaluateNodeRuntimeDecls = (
    primaryFile: string,
    rawDecls: readonly ScopedRuntimeDeclaration[],
  ): void => {
    const decls = capDeclarations(rawDecls, primaryFile);
    const resolved = decls.filter((d) => d.parsed.supported);
    const unresolved = decls.filter((d) => !d.parsed.supported);

    for (const u of unresolved) {
      recordDiagnostic({
        code: u.role === 'runtime_file' ? 'UNRESOLVED_DECLARATION' : 'UNSUPPORTED_VERSION_SYNTAX',
        message: `Unable to normalize Node.js runtime declaration "${u.raw}" in ${u.sourcePath}.`,
        source: u.sourcePath,
        ...(u.line !== undefined ? { line: u.line } : {}),
      });
    }

    const conflictingPairs: Array<readonly [ScopedRuntimeDeclaration, ScopedRuntimeDeclaration]> =
      [];
    for (let i = 0; i < resolved.length; i += 1) {
      const a = resolved[i];
      if (a === undefined || !a.parsed.supported) {
        continue;
      }
      for (let j = i + 1; j < resolved.length; j += 1) {
        const b = resolved[j];
        if (b === undefined || !b.parsed.supported) {
          continue;
        }
        if (!rangesIntersect(a.parsed.intervals, b.parsed.intervals)) {
          conflictingPairs.push([a, b]);
        }
      }
    }

    if (conflictingPairs.length > 0) {
      const involved = new Set<ScopedRuntimeDeclaration>();
      for (const [a, b] of conflictingPairs) {
        involved.add(a);
        involved.add(b);
      }
      const involvedSorted = [...involved].sort(
        (a, b) => compareOrdinal(a.sourcePath, b.sourcePath) || (a.line ?? 0) - (b.line ?? 0),
      );
      const onlyDocConflict = conflictingPairs.every(([a, b]) => a.fromDoc || b.fromDoc);
      const formatted = involvedSorted.map(formatDecl).join(', ');
      pushFinding(
        makeFinding({
          ruleId: 'RNT001',
          category: 'runtime',
          status: 'warning',
          severity: 'warning',
          title: 'Node.js runtime version declarations conflict',
          message: `Incompatible Node.js runtime declarations found in project scope: ${formatted}.`,
          evidence: `ecosystem=node; declarations=${formatted}`,
          file: primaryFile,
          recommendation:
            'Align engines.node, runtime version files (.nvmrc / .node-version), and documented Node.js versions so they describe compatible versions.',
          confidence: onlyDocConflict ? 'medium' : 'high',
        }),
      );
    }

    if (unresolved.length > 0) {
      const formatted = unresolved.map(formatDecl).join(', ');
      pushFinding(
        makeFinding({
          ruleId: 'RNT001',
          category: 'runtime',
          status: 'not_checked',
          severity: 'info',
          title: 'Node.js runtime declaration could not be resolved statically',
          message: `One or more Node.js runtime declarations could not be compared statically: ${formatted}.`,
          evidence: `ecosystem=node; unresolved=${formatted}`,
          file: primaryFile,
          recommendation:
            'Use explicit numeric versions or standard SemVer ranges when static runtime consistency validation is desired.',
          confidence: 'low',
        }),
      );
    }
  };

  for (const project of metadata.nodeProjects) {
    const dirKey = project.directory.toLowerCase();
    checkedNodeRuntimeDirs.add(dirKey);
    const decls: ScopedRuntimeDeclaration[] = [];

    if (project.valid && project.enginesNode !== undefined) {
      decls.push({
        sourcePath: project.sourcePath,
        label: 'engines.node',
        raw: project.enginesNode,
        fromDoc: false,
        role: 'constraint',
        parsed: parseNodeConstraint(project.enginesNode),
      });
    }

    for (const rt of project.runtimeFiles) {
      decls.push({
        sourcePath: rt.sourcePath,
        label: rt.kind,
        raw: rt.alias ?? rt.raw,
        fromDoc: false,
        role: 'runtime_file',
        parsed:
          rt.resolved && rt.normalizedVersion !== undefined
            ? parseNodeConstraint(rt.normalizedVersion)
            : {
                supported: false,
                reason: rt.alias !== undefined ? 'runtime_alias' : 'invalid_runtime_file',
                raw: rt.alias ?? rt.raw,
              },
      });
    }

    for (const mention of nodeDocMentionsByDir.get(dirKey) ?? []) {
      decls.push({
        sourcePath: mention.file,
        line: mention.line,
        label: 'doc',
        raw: mention.rawVersion,
        fromDoc: true,
        role: 'doc',
        parsed: parseNodeConstraint(mention.rawVersion),
      });
    }

    if (decls.length > 0) {
      evaluateNodeRuntimeDecls(project.sourcePath, decls);
    }
  }

  // Standalone Node runtime files without an owning package.json in the same directory
  const orphanNodeRuntimeByDir = new Map<string, RuntimeDeclarationRecord[]>();
  for (const rt of metadata.nodeRuntimeFiles) {
    const dirKey = rt.directory.toLowerCase();
    if (checkedNodeRuntimeDirs.has(dirKey)) {
      continue;
    }
    const bucket = orphanNodeRuntimeByDir.get(dirKey) ?? [];
    bucket.push(rt);
    orphanNodeRuntimeByDir.set(dirKey, bucket);
  }
  for (const [, files] of [...orphanNodeRuntimeByDir.entries()].sort((a, b) =>
    compareOrdinal(a[0], b[0]),
  )) {
    const first = files[0];
    if (first === undefined) {
      continue;
    }
    const decls: ScopedRuntimeDeclaration[] = files.map((rt) => ({
      sourcePath: rt.sourcePath,
      label: rt.kind,
      raw: rt.alias ?? rt.raw,
      fromDoc: false,
      role: 'runtime_file',
      parsed:
        rt.resolved && rt.normalizedVersion !== undefined
          ? parseNodeConstraint(rt.normalizedVersion)
          : {
              supported: false,
              reason: rt.alias !== undefined ? 'runtime_alias' : 'invalid_runtime_file',
              raw: rt.alias ?? rt.raw,
            },
    }));
    evaluateNodeRuntimeDecls(first.sourcePath, decls);
  }

  emitAmbiguousDocMentions('RNT001', 'node', 'Node.js', 'package.json', ambiguousNodeDocMentions);

  // =========================================================================
  // 1B. PHP runtime version consistency (RNT002)
  // =========================================================================
  const phpDocMentionsByDir = new Map<string, ExtractedDocumentRuntimeMention[]>();
  const ambiguousPhpDocMentions: ExtractedDocumentRuntimeMention[] = [];
  for (const mention of runtimeMentions) {
    if (mention.ecosystem !== 'php') {
      continue;
    }
    const scope = resolveProjectScope(
      directoryOf(mention.file),
      metadata.phpProjects,
      allProjectDirsLower,
    );
    if (scope.status === 'matched') {
      const key = scope.project.directory.toLowerCase();
      const bucket = phpDocMentionsByDir.get(key) ?? [];
      bucket.push(mention);
      phpDocMentionsByDir.set(key, bucket);
    } else if (scope.status === 'ambiguous') {
      ambiguousPhpDocMentions.push(mention);
    }
  }

  const checkedPhpDirs = new Set<string>();
  const evaluatePhpProject = (
    primaryFile: string,
    rawDecls: readonly ScopedRuntimeDeclaration[],
  ): void => {
    const decls = capDeclarations(rawDecls, primaryFile);
    const resolved = decls.filter((d) => d.parsed.supported);
    const unresolved = decls.filter((d) => !d.parsed.supported);

    for (const u of unresolved) {
      recordDiagnostic({
        code: u.role === 'runtime_file' ? 'UNRESOLVED_DECLARATION' : 'UNSUPPORTED_VERSION_SYNTAX',
        message: `Unable to normalize PHP runtime declaration "${u.raw}" in ${u.sourcePath}.`,
        source: u.sourcePath,
        ...(u.line !== undefined ? { line: u.line } : {}),
      });
    }

    const requireDecls = resolved.filter((d) => d.role === 'constraint');
    const platformDecls = resolved.filter((d) => d.role === 'platform');
    const runtimeAndDocDecls = resolved.filter(
      (d) => d.role === 'runtime_file' || d.role === 'doc',
    );

    const definiteConflicts = new Set<ScopedRuntimeDeclaration>();
    let onlyDocConflict = true;

    // require.php vs runtime files / docs / platform.php
    for (const req of requireDecls) {
      if (!req.parsed.supported) {
        continue;
      }
      for (const other of [...runtimeAndDocDecls, ...platformDecls]) {
        if (!other.parsed.supported) {
          continue;
        }
        if (!rangesIntersect(req.parsed.intervals, other.parsed.intervals)) {
          definiteConflicts.add(req);
          definiteConflicts.add(other);
          if (!other.fromDoc) {
            onlyDocConflict = false;
          }
        }
      }
    }

    // runtime files vs docs / runtime files
    for (let i = 0; i < runtimeAndDocDecls.length; i += 1) {
      const a = runtimeAndDocDecls[i];
      if (a === undefined || !a.parsed.supported) {
        continue;
      }
      for (let j = i + 1; j < runtimeAndDocDecls.length; j += 1) {
        const b = runtimeAndDocDecls[j];
        if (b === undefined || !b.parsed.supported) {
          continue;
        }
        if (!rangesIntersect(a.parsed.intervals, b.parsed.intervals)) {
          definiteConflicts.add(a);
          definiteConflicts.add(b);
          if (!a.fromDoc && !b.fromDoc) {
            onlyDocConflict = false;
          }
        }
      }
    }

    if (definiteConflicts.size > 0) {
      const sorted = [...definiteConflicts].sort(
        (a, b) => compareOrdinal(a.sourcePath, b.sourcePath) || (a.line ?? 0) - (b.line ?? 0),
      );
      const formatted = sorted.map(formatDecl).join(', ');
      const includesPlatform = sorted.some((d) => d.role === 'platform');
      const platformNote = includesPlatform
        ? ' Note: config.platform.php defines a simulated Composer platform version rather than the installed runtime.'
        : '';
      pushFinding(
        makeFinding({
          ruleId: 'RNT002',
          category: 'runtime',
          status: 'warning',
          severity: 'warning',
          title: 'PHP runtime version declarations conflict',
          message: `Incompatible PHP version declarations found in project scope: ${formatted}.${platformNote}`,
          evidence: `ecosystem=php; declarations=${formatted}`,
          file: primaryFile,
          recommendation:
            'Align composer.json require.php, config.platform.php (if used), .php-version, and documented PHP versions.',
          confidence: onlyDocConflict ? 'medium' : 'high',
        }),
      );
    }

    // Soft informational check: config.platform.php differs from .php-version/doc while NOT violating require.php
    const platformRuntimeDiffs: string[] = [];
    for (const plat of platformDecls) {
      if (!plat.parsed.supported || definiteConflicts.has(plat)) {
        continue;
      }
      for (const rt of runtimeAndDocDecls) {
        if (!rt.parsed.supported || definiteConflicts.has(rt)) {
          continue;
        }
        if (!rangesIntersect(plat.parsed.intervals, rt.parsed.intervals)) {
          platformRuntimeDiffs.push(`${formatDecl(plat)} vs ${formatDecl(rt)}`);
        }
      }
    }
    if (platformRuntimeDiffs.length > 0) {
      pushFinding(
        makeFinding({
          ruleId: 'RNT002',
          category: 'runtime',
          status: 'not_checked',
          severity: 'info',
          title: 'Composer config.platform.php differs from declared PHP runtime',
          message: `config.platform.php simulates a Composer platform version that differs from another PHP declaration (${platformRuntimeDiffs.join('; ')}). This is not automatically an error because platform.php overrides Composer dependency resolution rather than the local runtime.`,
          evidence: `ecosystem=php; platformSimulation=${platformRuntimeDiffs.join('; ')}`,
          file: primaryFile,
          recommendation:
            'Confirm that config.platform.php intentionally targets a different PHP version than your local or documented runtime.',
          confidence: 'low',
        }),
      );
    }

    if (unresolved.length > 0) {
      const formatted = unresolved.map(formatDecl).join(', ');
      pushFinding(
        makeFinding({
          ruleId: 'RNT002',
          category: 'runtime',
          status: 'not_checked',
          severity: 'info',
          title: 'PHP runtime declaration could not be resolved statically',
          message: `One or more PHP version declarations could not be compared statically: ${formatted}.`,
          evidence: `ecosystem=php; unresolved=${formatted}`,
          file: primaryFile,
          recommendation:
            'Verify complex Composer constraints or malformed .php-version entries manually.',
          confidence: 'low',
        }),
      );
    }
  };

  for (const project of metadata.phpProjects) {
    const dirKey = project.directory.toLowerCase();
    checkedPhpDirs.add(dirKey);
    const decls: ScopedRuntimeDeclaration[] = [];

    if (project.valid && project.requirePhp !== undefined) {
      decls.push({
        sourcePath: project.sourcePath,
        label: 'require.php',
        raw: project.requirePhp,
        fromDoc: false,
        role: 'constraint',
        parsed: parsePhpConstraint(project.requirePhp),
      });
    }

    if (project.valid && project.platformPhp !== undefined) {
      decls.push({
        sourcePath: project.sourcePath,
        label: 'config.platform.php',
        raw: project.platformPhp,
        fromDoc: false,
        role: 'platform',
        parsed: parsePhpConstraint(project.platformPhp),
      });
    }

    for (const rt of project.runtimeFiles) {
      decls.push({
        sourcePath: rt.sourcePath,
        label: rt.kind,
        raw: rt.raw,
        fromDoc: false,
        role: 'runtime_file',
        parsed:
          rt.resolved && rt.normalizedVersion !== undefined
            ? parsePhpConstraint(rt.normalizedVersion)
            : { supported: false, reason: 'invalid_runtime_file', raw: rt.raw },
      });
    }

    for (const mention of phpDocMentionsByDir.get(dirKey) ?? []) {
      decls.push({
        sourcePath: mention.file,
        line: mention.line,
        label: 'doc',
        raw: mention.rawVersion,
        fromDoc: true,
        role: 'doc',
        parsed: parsePhpConstraint(mention.rawVersion),
      });
    }

    if (decls.length > 0) {
      evaluatePhpProject(project.sourcePath, decls);
    }
  }

  // Standalone .php-version files
  const orphanPhpRuntimeByDir = new Map<string, RuntimeDeclarationRecord[]>();
  for (const rt of metadata.phpRuntimeFiles) {
    const dirKey = rt.directory.toLowerCase();
    if (checkedPhpDirs.has(dirKey)) {
      continue;
    }
    const bucket = orphanPhpRuntimeByDir.get(dirKey) ?? [];
    bucket.push(rt);
    orphanPhpRuntimeByDir.set(dirKey, bucket);
  }
  for (const [, files] of [...orphanPhpRuntimeByDir.entries()].sort((a, b) =>
    compareOrdinal(a[0], b[0]),
  )) {
    const first = files[0];
    if (first === undefined) {
      continue;
    }
    evaluatePhpProject(
      first.sourcePath,
      files.map((rt) => ({
        sourcePath: rt.sourcePath,
        label: rt.kind,
        raw: rt.raw,
        fromDoc: false,
        role: 'runtime_file',
        parsed:
          rt.resolved && rt.normalizedVersion !== undefined
            ? parsePhpConstraint(rt.normalizedVersion)
            : { supported: false, reason: 'invalid_runtime_file', raw: rt.raw },
      })),
    );
  }

  emitAmbiguousDocMentions('RNT002', 'php', 'PHP', 'composer.json', ambiguousPhpDocMentions);

  // =========================================================================
  // 1C. Java runtime & compiler version consistency (RNT003)
  // =========================================================================
  const allJavaProjects: ReadonlyArray<JavaMavenProjectMetadata | JavaGradleProjectMetadata> = [
    ...metadata.mavenProjects,
    ...metadata.gradleProjects,
  ];
  const javaDocMentionsByDir = new Map<string, ExtractedDocumentRuntimeMention[]>();
  const ambiguousJavaDocMentions: ExtractedDocumentRuntimeMention[] = [];
  for (const mention of runtimeMentions) {
    if (mention.ecosystem !== 'java') {
      continue;
    }
    const scope = resolveProjectScope(
      directoryOf(mention.file),
      allJavaProjects,
      allProjectDirsLower,
    );
    if (scope.status === 'matched') {
      const key = scope.project.directory.toLowerCase();
      const bucket = javaDocMentionsByDir.get(key) ?? [];
      bucket.push(mention);
      javaDocMentionsByDir.set(key, bucket);
    } else if (scope.status === 'ambiguous') {
      ambiguousJavaDocMentions.push(mention);
    }
  }

  for (const project of allJavaProjects) {
    if (!project.valid) {
      continue;
    }
    const decls = capDeclarations(project.javaDeclarations, project.sourcePath);
    const directReleases: number[] = [];
    const directSources: number[] = [];
    const directTargets: number[] = [];
    const directProperties: number[] = [];
    const directToolchains: number[] = [];
    const managedDecls: JavaVersionDeclaration[] = [];
    const unresolvedDecls: JavaVersionDeclaration[] = [];

    for (const d of decls) {
      if (!d.resolved) {
        unresolvedDecls.push(d);
        recordDiagnostic({
          code: 'UNRESOLVED_DECLARATION',
          message: `Unresolved Java version declaration "${d.raw}" (${d.kind}) in ${project.sourcePath}.`,
          source: project.sourcePath,
        });
        continue;
      }
      if (d.sourceProperty === 'pluginManagement') {
        managedDecls.push(d);
        continue;
      }
      const major = javaMajorOf(d);
      if (major === undefined) {
        unresolvedDecls.push(d);
        continue;
      }
      switch (d.kind) {
        case 'maven_compiler_release':
        case 'gradle_compiler_release':
          directReleases.push(major);
          break;
        case 'maven_compiler_source':
        case 'gradle_source_compatibility':
          directSources.push(major);
          break;
        case 'maven_compiler_target':
        case 'gradle_target_compatibility':
          directTargets.push(major);
          break;
        case 'maven_property':
          directProperties.push(major);
          break;
        case 'maven_toolchain_jdk':
        case 'gradle_toolchain_language_version':
          directToolchains.push(major);
          break;
      }
    }

    const releases = distinctSortedNumbers(directReleases);
    const sources = distinctSortedNumbers(directSources);
    const targets = distinctSortedNumbers(directTargets);
    const properties = distinctSortedNumbers(directProperties);
    const toolchains = distinctSortedNumbers(directToolchains);

    const conflictReasons: string[] = [];
    if (releases.length > 1) {
      conflictReasons.push(`conflicting release versions [${releases.join(', ')}]`);
    }
    if (sources.length > 1) {
      conflictReasons.push(`conflicting source versions [${sources.join(', ')}]`);
    }
    if (targets.length > 1) {
      conflictReasons.push(`conflicting target versions [${targets.join(', ')}]`);
    }
    if (toolchains.length > 1) {
      conflictReasons.push(`conflicting toolchain JDK versions [${toolchains.join(', ')}]`);
    }

    for (const s of sources) {
      for (const t of targets) {
        if (s > t) {
          conflictReasons.push(`source (${s}) is newer than target (${t})`);
        }
      }
    }

    for (const r of releases) {
      for (const s of sources) {
        if (r !== s) {
          conflictReasons.push(`release (${r}) differs from source (${s})`);
        }
      }
      for (const t of targets) {
        if (r !== t) {
          conflictReasons.push(`release (${r}) differs from target (${t})`);
        }
      }
    }

    for (const prop of properties) {
      for (const r of releases) {
        if (prop !== r) {
          conflictReasons.push(`java.version property (${prop}) differs from release (${r})`);
        }
      }
      for (const s of sources) {
        if (prop !== s) {
          conflictReasons.push(`java.version property (${prop}) differs from source (${s})`);
        }
      }
      for (const t of targets) {
        if (prop !== t) {
          conflictReasons.push(`java.version property (${prop}) differs from target (${t})`);
        }
      }
    }

    // Newer JDK toolchain compiling older target/source/release is valid; only older toolchain < required is a conflict.
    const requiredBytecode = [...releases, ...targets, ...sources];
    for (const tc of toolchains) {
      for (const req of requiredBytecode) {
        if (tc < req) {
          conflictReasons.push(
            `JDK toolchain (${tc}) is older than required compiler/bytecode level (${req})`,
          );
        }
      }
    }

    // Role-aware comparison of documented Java mentions against toolchain vs bytecode declarations
    const docMentions = javaDocMentionsByDir.get(project.directory.toLowerCase()) ?? [];
    let onlyDocConflict = conflictReasons.length === 0;
    const effectiveBuildMajors = distinctSortedNumbers([
      ...releases,
      ...targets,
      ...sources,
      ...properties,
    ]);
    const docConflictEntries: string[] = [];
    const docUncertainEntries: string[] = [];
    const docUnsupportedEntries: string[] = [];
    let hasBytecodeMatchUncertain = false;
    let hasExplicitRuntimeUncertain = false;
    let hasUnmatchedUnspecifiedUncertain = false;

    const formatJavaDocMention = (
      mention: { readonly file: string; readonly line: number },
      value: string,
      role?: string,
    ): string => {
      const roleSuffix = role !== undefined && role !== 'unspecified' ? `, role=${role}` : '';
      return `doc(${mention.file}:${mention.line}${roleSuffix})="${value}"`;
    };

    const bytecodeIntervals = effectiveBuildMajors.flatMap((m) => {
      const parsed = parseJavaConstraint(String(m));
      return parsed.supported ? [parsed.intervals] : [];
    });
    const toolchainIntervals = toolchains.flatMap((tc) => {
      const parsed = parseJavaConstraint(String(tc));
      return parsed.supported ? [parsed.intervals] : [];
    });
    const minRequiredBytecodeRange =
      effectiveBuildMajors.length > 0
        ? [
            {
              min: [Math.max(...effectiveBuildMajors), 0, 0] as const,
              minInclusive: true,
              max: null,
              maxInclusive: true,
            },
          ]
        : undefined;

    for (const mention of docMentions) {
      const parsedDoc = parseJavaConstraint(mention.rawVersion);
      if (!parsedDoc.supported) {
        recordDiagnostic({
          code: 'UNSUPPORTED_VERSION_SYNTAX',
          message: `Unable to normalize documented Java version "${mention.rawVersion}" in ${mention.file}.`,
          source: mention.file,
          line: mention.line,
        });
        docUnsupportedEntries.push(formatJavaDocMention(mention, mention.rawVersion));
        continue;
      }

      if (effectiveBuildMajors.length === 0 && toolchains.length === 0) {
        continue;
      }

      // Unambiguous bytecode incompatibility: even a newer/generic runtime cannot satisfy a lower exact max than target/source/release.
      if (
        minRequiredBytecodeRange !== undefined &&
        !rangesIntersect(parsedDoc.intervals, minRequiredBytecodeRange)
      ) {
        docConflictEntries.push(formatJavaDocMention(mention, parsedDoc.normalized));
        continue;
      }

      const role = mention.role ?? 'unspecified';
      const matchesToolchain = toolchainIntervals.some((intervals) =>
        rangesIntersect(parsedDoc.intervals, intervals),
      );

      // Explicit build/compiler JDK mentions compare directly against declared JDK toolchains.
      if (role === 'build_jdk' && toolchains.length > 0) {
        if (!matchesToolchain) {
          docConflictEntries.push(formatJavaDocMention(mention, parsedDoc.normalized, role));
        }
        continue;
      }

      const matchesBytecode = bytecodeIntervals.some((intervals) =>
        rangesIntersect(parsedDoc.intervals, intervals),
      );

      // Generic or runtime mentions are not assumed to describe the compiler JDK toolchain.
      if (toolchains.length > 0) {
        if (!matchesToolchain) {
          docUncertainEntries.push(formatJavaDocMention(mention, parsedDoc.normalized, role));
          if (matchesBytecode) {
            hasBytecodeMatchUncertain = true;
          }
          if (role === 'runtime') {
            hasExplicitRuntimeUncertain = true;
          } else if (!matchesBytecode) {
            hasUnmatchedUnspecifiedUncertain = true;
          }
        }
        continue;
      }

      // No JDK toolchain declared: compatible bytecode or newer-allowing requirements do not warn.
      if (!matchesBytecode) {
        docUncertainEntries.push(formatJavaDocMention(mention, parsedDoc.normalized, role));
      }
    }

    if (docConflictEntries.length > 0) {
      const buildDesc = [
        ...(effectiveBuildMajors.length > 0 ? [`bytecode=${effectiveBuildMajors.join('/')}`] : []),
        ...(toolchains.length > 0 ? [`toolchain=${toolchains.join('/')}`] : []),
      ].join(', ');
      conflictReasons.push(
        `documented Java version (${docConflictEntries.join(', ')}) conflicts with ${project.sourcePath} (${buildDesc})`,
      );
    } else {
      onlyDocConflict = false;
    }

    if (docUnsupportedEntries.length > 0) {
      pushFinding(
        makeFinding({
          ruleId: 'RNT003',
          category: 'runtime',
          status: 'not_checked',
          severity: 'info',
          title: 'Documented Java version syntax could not be normalized',
          message: `One or more documented Java version mentions (${docUnsupportedEntries.join(', ')}) use unsupported syntax and were not compared against "${project.sourcePath}".`,
          evidence: `ecosystem=java; manifest=${project.sourcePath}; unsupported=${docUnsupportedEntries.join(', ')}`,
          file: project.sourcePath,
          recommendation:
            'Use a standard Java major version expression (for example "Java 17", "Java 21+", or "Java 21 or newer") if automated comparison is desired.',
          confidence: 'low',
        }),
      );
    }

    if (docUncertainEntries.length > 0) {
      const onlyExplicitRuntime =
        toolchains.length > 0 &&
        hasExplicitRuntimeUncertain &&
        !hasBytecodeMatchUncertain &&
        !hasUnmatchedUnspecifiedUncertain;
      let roleDesc: string;
      if (toolchains.length > 0) {
        if (onlyExplicitRuntime) {
          roleDesc = `explicitly describe a runtime requirement that differs from the declared JDK toolchain (${toolchains.join('/')})`;
        } else if (
          hasBytecodeMatchUncertain &&
          !hasUnmatchedUnspecifiedUncertain &&
          !hasExplicitRuntimeUncertain
        ) {
          roleDesc = `match declared bytecode level(s) (${effectiveBuildMajors.join('/')}) while the declared JDK toolchain is (${toolchains.join('/')})`;
        } else if (hasBytecodeMatchUncertain) {
          roleDesc = `differ from the declared JDK toolchain (${toolchains.join('/')}) while matching or exceeding declared bytecode level(s) (${effectiveBuildMajors.join('/')}) and may describe a separate runtime requirement rather than the compiler JDK`;
        } else if (hasExplicitRuntimeUncertain) {
          roleDesc = `differ from the declared JDK toolchain (${toolchains.join('/')}) and include explicit or unspecified runtime requirements rather than clearly specifying the compiler JDK`;
        } else {
          roleDesc = `differ from the declared JDK toolchain (${toolchains.join('/')}) without specifying whether the requirement applies to the compiler JDK or a runtime environment`;
        }
      } else {
        roleDesc = `differ from the declared bytecode level(s) (${effectiveBuildMajors.join('/')}) with no JDK toolchain declared (runtime and compiler JDK versions may legitimately be newer than the bytecode target)`;
      }
      pushFinding(
        makeFinding({
          ruleId: 'RNT003',
          category: 'runtime',
          status: 'not_checked',
          severity: 'info',
          title: onlyExplicitRuntime
            ? 'Documented Java runtime requirement differs from compiler JDK toolchain'
            : 'Documented Java version could not be mapped to a single semantic role',
          message: `Documented Java requirement(s) (${docUncertainEntries.join(', ')}) ${roleDesc} in "${project.sourcePath}". Because runtime, toolchain, and bytecode target roles can legitimately differ, this is not treated as a definite conflict.`,
          evidence: `ecosystem=java; manifest=${project.sourcePath}; bytecode=${effectiveBuildMajors.join('/') || 'none'}; toolchain=${toolchains.join('/') || 'none'}; doc=${docUncertainEntries.join(', ')}`,
          file: project.sourcePath,
          recommendation:
            'Clarify in documentation whether the stated Java version refers to the build JDK toolchain or the runtime/bytecode target.',
          confidence: 'low',
        }),
      );
    }

    if (conflictReasons.length > 0) {
      const uniqueReasons = [...new Set(conflictReasons)];
      pushFinding(
        makeFinding({
          ruleId: 'RNT003',
          category: 'runtime',
          status: 'warning',
          severity: 'warning',
          title: 'Java runtime or compiler version declarations conflict',
          message: `Incompatible Java declarations in "${project.sourcePath}": ${uniqueReasons.join('; ')}.`,
          evidence: `ecosystem=java; manifest=${project.sourcePath}; conflicts=${uniqueReasons.join('; ')}`,
          file: project.sourcePath,
          recommendation:
            'Align Java release/source/target levels, JDK toolchain versions (toolchain must be >= target), and documented Java requirements.',
          confidence: onlyDocConflict ? 'medium' : 'high',
        }),
      );
    }

    if (unresolvedDecls.length > 0 || managedDecls.length > 0) {
      const parts: string[] = [];
      if (unresolvedDecls.length > 0) {
        parts.push(`unresolved=[${unresolvedDecls.map((d) => `${d.kind}:${d.raw}`).join(', ')}]`);
      }
      if (managedDecls.length > 0) {
        parts.push(
          `pluginManagement=[${managedDecls.map((d) => `${d.kind}:${d.normalizedVersion ?? d.raw}`).join(', ')}]`,
        );
      }
      pushFinding(
        makeFinding({
          ruleId: 'RNT003',
          category: 'runtime',
          status: 'not_checked',
          severity: 'info',
          title: 'Java version declaration requires manual verification',
          message: `Some Java version declarations in "${project.sourcePath}" are dynamic or defined in pluginManagement and were not treated as definite conflicts (${parts.join('; ')}).`,
          evidence: `ecosystem=java; manifest=${project.sourcePath}; ${parts.join('; ')}`,
          file: project.sourcePath,
          recommendation:
            'Verify effective inherited Maven/Gradle compiler and toolchain settings if exact verification is required.',
          confidence: 'low',
        }),
      );
    }
  }

  emitAmbiguousDocMentions('RNT003', 'java', 'Java', 'Java project', ambiguousJavaDocMentions);

  // =========================================================================
  // 2A. Package manager metadata & lockfile consistency (CFG001)
  // =========================================================================
  type RootWorkspaceState =
    | { readonly kind: 'none' }
    | { readonly kind: 'single'; readonly manager: SupportedPackageManager }
    | { readonly kind: 'conflicting'; readonly summary: string }
    | { readonly kind: 'unsupported'; readonly raw: string; readonly summary: string };

  const rootNodeProject = metadata.nodeProjects.find((p) => p.directory === '');
  const rootLockfiles = metadata.nodeLockfiles.filter((l) => l.directory === '');
  const rootLockManagers = [...new Set(rootLockfiles.map(normalizeLockfileManager))].sort(
    compareOrdinal,
  );
  const rootPmDecl = rootNodeProject?.valid ? rootNodeProject.packageManager : undefined;
  const rootDeclaredPm =
    rootPmDecl?.resolved && isSupportedPackageManager(rootPmDecl.name)
      ? rootPmDecl.name
      : undefined;
  const rootHasUnsupportedPm =
    rootPmDecl !== undefined &&
    (!rootPmDecl.resolved || !isSupportedPackageManager(rootPmDecl.name));

  let rootWorkspaceState: RootWorkspaceState;
  if (rootLockManagers.length > 1) {
    rootWorkspaceState = {
      kind: 'conflicting',
      summary: `lockfiles=[${rootLockfiles.map((l) => l.sourcePath).join(',')}]`,
    };
  } else if (
    rootDeclaredPm !== undefined &&
    rootLockManagers.length === 1 &&
    rootLockManagers[0] !== rootDeclaredPm
  ) {
    rootWorkspaceState = {
      kind: 'conflicting',
      summary: `packageManager="${rootDeclaredPm}" vs ${rootLockfiles[0]?.sourcePath ?? ''}`,
    };
  } else if (rootHasUnsupportedPm && rootPmDecl !== undefined) {
    rootWorkspaceState = {
      kind: 'unsupported',
      raw: rootPmDecl.raw,
      summary: `packageManager="${rootPmDecl.raw}"${rootLockManagers.length === 1 ? ` with lockfile=[${rootLockfiles[0]?.sourcePath ?? ''}]` : ''}`,
    };
  } else if (rootLockManagers.length === 1 && rootLockManagers[0] !== undefined) {
    rootWorkspaceState = { kind: 'single', manager: rootLockManagers[0] };
  } else if (rootDeclaredPm !== undefined) {
    rootWorkspaceState = { kind: 'single', manager: rootDeclaredPm };
  } else {
    rootWorkspaceState = { kind: 'none' };
  }

  const checkedLockfileDirs = new Set<string>();
  for (const project of metadata.nodeProjects) {
    checkedLockfileDirs.add(project.directory.toLowerCase());
    if (!project.valid) {
      continue;
    }

    const localManagers = [...new Set(project.lockfiles.map(normalizeLockfileManager))].sort(
      compareOrdinal,
    );
    const pm = project.packageManager;

    if (pm !== undefined && (!pm.resolved || !isSupportedPackageManager(pm.name))) {
      recordDiagnostic({
        code: 'UNSUPPORTED_PACKAGE_MANAGER',
        message: `Unsupported or unresolved packageManager declaration "${pm.raw}" in ${project.sourcePath}.`,
        source: project.sourcePath,
      });
      pushFinding(
        makeFinding({
          ruleId: 'CFG001',
          category: 'configuration',
          status: 'not_checked',
          severity: 'info',
          title: 'Unsupported or unresolved packageManager declaration',
          message: `packageManager "${pm.raw}" in "${project.sourcePath}" is not supported for lockfile cross-validation (supported: npm, pnpm, yarn).`,
          evidence: `manifest=${project.sourcePath}; packageManager=${pm.raw}`,
          file: project.sourcePath,
          recommendation:
            'Verify this package manager configuration manually; Bun and custom managers are not cross-validated in Phase 8.',
          confidence: 'low',
        }),
      );
    }

    const declaredPm = pm !== undefined && isSupportedPackageManager(pm.name) ? pm.name : undefined;
    const conflictParts: string[] = [];

    if (localManagers.length > 1) {
      conflictParts.push(
        `multiple lockfiles in same directory: ${project.lockfiles.map((l) => l.sourcePath).join(', ')}`,
      );
    }

    if (declaredPm !== undefined && localManagers.length > 0) {
      const mismatching = project.lockfiles.filter(
        (l) => normalizeLockfileManager(l) !== declaredPm,
      );
      if (mismatching.length > 0) {
        conflictParts.push(
          `packageManager="${declaredPm}" conflicts with ${mismatching.map((l) => l.sourcePath).join(', ')}`,
        );
      }
    }

    if (conflictParts.length > 0) {
      pushFinding(
        makeFinding({
          ruleId: 'CFG001',
          category: 'configuration',
          status: 'warning',
          severity: 'warning',
          title: 'Node.js package-manager metadata and lockfiles conflict',
          message: `Package-manager conflict detected for "${project.sourcePath}": ${conflictParts.join('; ')}.`,
          evidence: `manifest=${project.sourcePath}; declared=${declaredPm ?? 'none'}; lockfiles=[${localManagers.join(',')}]`,
          file: project.sourcePath,
          recommendation:
            'Keep a single lockfile matching package.json packageManager in this project directory.',
          confidence: 'high',
        }),
      );
      continue;
    }

    // Workspace check: nested package with NO local lockfile against root workspace state
    if (project.directory !== '' && localManagers.length === 0) {
      if (rootWorkspaceState.kind === 'conflicting' || rootWorkspaceState.kind === 'unsupported') {
        recordDiagnostic({
          code: 'AMBIGUOUS_PROJECT_SCOPE',
          message: `Nested package "${project.sourcePath}" has no local lockfile and repository root workspace evidence is ${rootWorkspaceState.kind} (${rootWorkspaceState.summary}).`,
          source: project.sourcePath,
        });
        pushFinding(
          makeFinding({
            ruleId: 'CFG001',
            category: 'configuration',
            status: 'not_checked',
            severity: 'info',
            title: `Nested package relies on ${rootWorkspaceState.kind} root workspace evidence`,
            message: `Nested package "${project.sourcePath}" has no local lockfile, and repository root package-manager evidence is ${rootWorkspaceState.kind} (${rootWorkspaceState.summary}), so workspace inheritance cannot be verified reliably.`,
            evidence: `manifest=${project.sourcePath}; declared=${declaredPm ?? 'none'}; rootState=${rootWorkspaceState.kind}; ${rootWorkspaceState.summary}`,
            file: project.sourcePath,
            recommendation:
              'Resolve the conflicting or unsupported root package-manager declaration or lockfiles.',
            confidence: 'low',
          }),
        );
      } else if (
        rootWorkspaceState.kind === 'single' &&
        declaredPm !== undefined &&
        declaredPm !== rootWorkspaceState.manager
      ) {
        recordDiagnostic({
          code: 'AMBIGUOUS_PROJECT_SCOPE',
          message: `Nested package "${project.sourcePath}" declares packageManager="${declaredPm}", which differs from root workspace manager "${rootWorkspaceState.manager}".`,
          source: project.sourcePath,
        });
        pushFinding(
          makeFinding({
            ruleId: 'CFG001',
            category: 'configuration',
            status: 'not_checked',
            severity: 'info',
            title: 'Nested packageManager differs from root workspace evidence',
            message: `Nested package "${project.sourcePath}" declares packageManager="${declaredPm}" without a local lockfile, while the repository root indicates "${rootWorkspaceState.manager}".`,
            evidence: `manifest=${project.sourcePath}; declared=${declaredPm}; rootWorkspace=${rootWorkspaceState.manager}`,
            file: project.sourcePath,
            recommendation:
              'Confirm whether this nested package is intentionally standalone or part of the root workspace.',
            confidence: 'low',
          }),
        );
      }
    }
  }

  // Orphan directories containing multiple conflicting Node lockfiles without a package.json
  const orphanLockfilesByDir = new Map<string, NodeLockfileRecord[]>();
  for (const lockfile of metadata.nodeLockfiles) {
    const dirKey = lockfile.directory.toLowerCase();
    if (checkedLockfileDirs.has(dirKey)) {
      continue;
    }
    const bucket = orphanLockfilesByDir.get(dirKey) ?? [];
    bucket.push(lockfile);
    orphanLockfilesByDir.set(dirKey, bucket);
  }
  for (const [, lockfiles] of [...orphanLockfilesByDir.entries()].sort((a, b) =>
    compareOrdinal(a[0], b[0]),
  )) {
    const managers = [...new Set(lockfiles.map(normalizeLockfileManager))].sort(compareOrdinal);
    const first = lockfiles[0];
    if (managers.length > 1 && first !== undefined) {
      pushFinding(
        makeFinding({
          ruleId: 'CFG001',
          category: 'configuration',
          status: 'warning',
          severity: 'warning',
          title: 'Multiple conflicting Node.js lockfiles in the same directory',
          message: `Found multiple Node.js lockfiles representing different package managers: ${lockfiles.map((l) => l.sourcePath).join(', ')}.`,
          evidence: `lockfiles=[${lockfiles.map((l) => l.sourcePath).join(',')}]`,
          file: first.sourcePath,
          recommendation:
            'Remove obsolete lockfiles so contributors and CI use a single package manager.',
          confidence: 'high',
        }),
      );
    }
  }

  // =========================================================================
  // 2B. Documented package-manager install commands (CFG002)
  // =========================================================================
  const installCommands = documentationResult?.extractedInstallCommands ?? [];
  for (const cmd of installCommands) {
    if (!cmd.supported || !isSupportedPackageManager(cmd.manager)) {
      recordDiagnostic({
        code: 'UNSUPPORTED_PACKAGE_MANAGER',
        message: `Documented install command for "${cmd.manager}" at ${cmd.file}:${cmd.line} is unsupported or inside an unclosed code block.`,
        source: cmd.file,
        line: cmd.line,
      });
      pushFinding(
        makeFinding({
          ruleId: 'CFG002',
          category: 'configuration',
          status: 'not_checked',
          severity: 'info',
          title: 'Documented package-manager install command could not be verified',
          message: `Documented "${cmd.manager}" install command in "${cmd.file}" is unsupported (for example Bun or unclosed fence) and was not cross-validated.`,
          evidence: `manager=${cmd.manager}; file=${cmd.file}; reason=unsupported_or_unclosed`,
          file: cmd.file,
          line: cmd.line,
          recommendation:
            'Verify this install command manually against the repository package-manager setup.',
          confidence: 'low',
        }),
      );
      continue;
    }

    const scope = resolveProjectScope(
      directoryOf(cmd.file),
      metadata.nodeProjects,
      allProjectDirsLower,
    );
    if (scope.status !== 'matched') {
      if (scope.status === 'ambiguous') {
        recordDiagnostic({
          code: 'AMBIGUOUS_PROJECT_SCOPE',
          message: `Documented "${cmd.manager}" install command in "${cmd.file}" cannot be mapped unambiguously to a single package.json.`,
          source: cmd.file,
          line: cmd.line,
        });
      }
      pushFinding(
        makeFinding({
          ruleId: 'CFG002',
          category: 'configuration',
          status: 'not_checked',
          severity: 'info',
          title: 'Documented install command cannot be mapped to a single project',
          message: `Documented "${cmd.manager}" install command in "${cmd.file}" has ${scope.status === 'ambiguous' ? 'an ambiguous multi-project scope' : 'no associated package.json'}.`,
          evidence: `manager=${cmd.manager}; scope=${scope.status}`,
          file: cmd.file,
          line: cmd.line,
          recommendation:
            'Clarify which project directory the install command targets or document it in that subproject README.',
          confidence: 'low',
        }),
      );
      continue;
    }

    const project = scope.project;
    if (!project.valid) {
      continue;
    }

    const localLockManagers = [...new Set(project.lockfiles.map(normalizeLockfileManager))].sort(
      compareOrdinal,
    );
    const localPm =
      project.packageManager?.resolved && isSupportedPackageManager(project.packageManager.name)
        ? project.packageManager.name
        : undefined;

    if (localLockManagers.length === 0 && localPm === undefined) {
      // Nested package with no local evidence: preserve distinction between absent, single, conflicting, and unsupported root state.
      if (project.directory !== '' && rootWorkspaceState.kind === 'single') {
        if (rootWorkspaceState.manager !== cmd.manager) {
          recordDiagnostic({
            code: 'AMBIGUOUS_PROJECT_SCOPE',
            message: `Documented install command "${cmd.manager}" in "${cmd.file}" differs from root workspace manager "${rootWorkspaceState.manager}".`,
            source: cmd.file,
            line: cmd.line,
          });
          pushFinding(
            makeFinding({
              ruleId: 'CFG002',
              category: 'configuration',
              status: 'not_checked',
              severity: 'info',
              title: 'Documented install command differs from root workspace manager',
              message: `Documentation in "${cmd.file}" uses "${cmd.manager}", while the repository root workspace indicates "${rootWorkspaceState.manager}" and "${project.sourcePath}" has no local lockfile or packageManager.`,
              evidence: `docManager=${cmd.manager}; rootWorkspace=${rootWorkspaceState.manager}; manifest=${project.sourcePath}`,
              file: cmd.file,
              line: cmd.line,
              recommendation:
                'Confirm whether contributors should install dependencies from the workspace root or using a different manager.',
              confidence: 'low',
            }),
          );
        }
      } else if (
        project.directory !== '' &&
        (rootWorkspaceState.kind === 'conflicting' || rootWorkspaceState.kind === 'unsupported')
      ) {
        recordDiagnostic({
          code: 'AMBIGUOUS_PROJECT_SCOPE',
          message: `Documented install command "${cmd.manager}" in "${cmd.file}" cannot be validated because root workspace evidence is ${rootWorkspaceState.kind} (${rootWorkspaceState.summary}).`,
          source: cmd.file,
          line: cmd.line,
        });
        pushFinding(
          makeFinding({
            ruleId: 'CFG002',
            category: 'configuration',
            status: 'not_checked',
            severity: 'info',
            title: `Documented install command relies on ${rootWorkspaceState.kind} root workspace evidence`,
            message: `Documentation in "${cmd.file}" uses "${cmd.manager}", and "${project.sourcePath}" has no local lockfile or packageManager, while repository root evidence is ${rootWorkspaceState.kind} (${rootWorkspaceState.summary}).`,
            evidence: `docManager=${cmd.manager}; manifest=${project.sourcePath}; reason=root_workspace_${rootWorkspaceState.kind}; ${rootWorkspaceState.summary}`,
            file: cmd.file,
            line: cmd.line,
            recommendation:
              'Resolve the conflicting or unsupported package-manager evidence at the repository root before verifying nested install instructions.',
            confidence: 'low',
          }),
        );
      } else {
        pushFinding(
          makeFinding({
            ruleId: 'CFG002',
            category: 'configuration',
            status: 'not_checked',
            severity: 'info',
            title: 'Documented install command lacks corroborating repository evidence',
            message: `Documentation in "${cmd.file}" uses "${cmd.manager}", but "${project.sourcePath}" has no lockfile or packageManager field to confirm it.`,
            evidence: `docManager=${cmd.manager}; manifest=${project.sourcePath}; reason=no_local_evidence`,
            file: cmd.file,
            line: cmd.line,
            recommendation:
              'Commit the expected lockfile or declare packageManager in package.json to make the expected manager explicit.',
            confidence: 'low',
          }),
        );
      }
      continue;
    }

    const conflictsWithPm = localPm !== undefined && localPm !== cmd.manager;
    const conflictsWithLockfile =
      localLockManagers.length > 0 && !localLockManagers.includes(cmd.manager);
    const matchesAnyEvidence = localPm === cmd.manager || localLockManagers.includes(cmd.manager);

    if (conflictsWithPm || conflictsWithLockfile) {
      const evidenceSources: string[] = [];
      if (localPm !== undefined && localPm !== cmd.manager) {
        evidenceSources.push(`${project.sourcePath} packageManager="${localPm}"`);
      }
      for (const l of project.lockfiles) {
        if (normalizeLockfileManager(l) !== cmd.manager) {
          evidenceSources.push(l.sourcePath);
        }
      }
      pushFinding(
        makeFinding({
          ruleId: 'CFG002',
          category: 'configuration',
          status: 'warning',
          severity: 'warning',
          title: 'Documented install command conflicts with project package-manager evidence',
          message: `Documentation in "${cmd.file}" instructs contributors to install with "${cmd.manager}", which conflicts with ${evidenceSources.join(', ')}.`,
          evidence: `docManager=${cmd.manager}; manifest=${project.sourcePath}; declared=${localPm ?? 'none'}; lockfiles=[${localLockManagers.join(',')}]`,
          file: cmd.file,
          line: cmd.line,
          recommendation: `Update "${cmd.file}" to match the repository package manager, or align package.json and lockfiles.`,
          confidence: matchesAnyEvidence ? 'medium' : 'high',
        }),
      );
    }
  }

  // =========================================================================
  // 3. Java build & wrapper cross-file configuration (CFG003)
  //    (Missing documented scripts/build files/wrappers remain DOC001–DOC003!)
  // =========================================================================
  const mavenByDir = new Map<string, JavaMavenProjectMetadata>();
  for (const m of metadata.mavenProjects) {
    mavenByDir.set(m.directory.toLowerCase(), m);
  }
  for (const g of metadata.gradleProjects) {
    const m = mavenByDir.get(g.directory.toLowerCase());
    if (m !== undefined) {
      pushFinding(
        makeFinding({
          ruleId: 'CFG003',
          category: 'configuration',
          status: 'warning',
          severity: 'warning',
          title: 'Both Maven and Gradle build files exist in the same directory',
          message: `Found both Maven ("${m.sourcePath}") and Gradle ("${g.sourcePath}") build definitions in the same project directory.`,
          evidence: `maven=${m.sourcePath}; gradle=${g.sourcePath}`,
          file: m.sourcePath,
          recommendation:
            'Keep a single authoritative build system per directory or document clearly which build tool is active.',
          confidence: 'high',
        }),
      );
    }
  }

  for (const wrapper of metadata.javaWrappers) {
    const primaryWrapperFile = wrapper.propertiesPath ?? wrapper.scriptPaths[0];
    if (wrapper.status === 'missing_properties' && wrapper.scriptPaths.length > 0) {
      const propsSuffix =
        wrapper.tool === 'maven'
          ? '.mvn/wrapper/maven-wrapper.properties'
          : 'gradle/wrapper/gradle-wrapper.properties';
      const expectedPropsPath =
        wrapper.directory === '' ? propsSuffix : `${wrapper.directory}/${propsSuffix}`;
      const uncertainAbsence =
        isPathAffectedByIncompleteDiscovery(expectedPropsPath) || metadata.truncated;
      pushFinding(
        makeFinding({
          ruleId: 'CFG003',
          category: 'configuration',
          status: uncertainAbsence ? 'not_checked' : 'warning',
          severity: uncertainAbsence ? 'info' : 'warning',
          title: `${wrapper.tool === 'maven' ? 'Maven' : 'Gradle'} wrapper properties file is missing`,
          message: uncertainAbsence
            ? `Wrapper script(s) (${wrapper.scriptPaths.join(', ')}) exist without an observed properties file, but discovery or metadata parsing was incomplete so absence cannot be confirmed.`
            : `Wrapper script(s) (${wrapper.scriptPaths.join(', ')}) exist without the corresponding wrapper properties file.`,
          evidence: `tool=${wrapper.tool}; status=missing_properties; scripts=[${wrapper.scriptPaths.join(',')}]${uncertainAbsence ? '; reason=incomplete_analysis' : ''}`,
          ...(primaryWrapperFile !== undefined ? { file: primaryWrapperFile } : {}),
          recommendation: uncertainAbsence
            ? 'Re-run with complete discovery and metadata parsing limits to verify wrapper properties presence.'
            : `Restore the missing ${wrapper.tool} wrapper properties file or regenerate the wrapper.`,
          confidence: uncertainAbsence ? 'low' : 'high',
        }),
      );
    } else if (wrapper.status === 'malformed_properties') {
      pushFinding(
        makeFinding({
          ruleId: 'CFG003',
          category: 'configuration',
          status: 'warning',
          severity: 'warning',
          title: `${wrapper.tool === 'maven' ? 'Maven' : 'Gradle'} wrapper properties file is malformed`,
          message: `Wrapper properties file "${wrapper.propertiesPath ?? ''}" could not be parsed cleanly.`,
          evidence: `tool=${wrapper.tool}; status=malformed_properties`,
          ...(primaryWrapperFile !== undefined ? { file: primaryWrapperFile } : {}),
          recommendation: `Fix syntax errors in the ${wrapper.tool} wrapper properties file.`,
          confidence: 'high',
        }),
      );
    } else if (
      wrapper.status === 'unreadable_properties' ||
      wrapper.status === 'skipped_due_to_limit' ||
      wrapper.status === 'unsupported_distribution'
    ) {
      pushFinding(
        makeFinding({
          ruleId: 'CFG003',
          category: 'configuration',
          status: 'not_checked',
          severity: 'info',
          title: `${wrapper.tool === 'maven' ? 'Maven' : 'Gradle'} wrapper could not be verified`,
          message: `Wrapper metadata in "${primaryWrapperFile ?? wrapper.directory}" reported status "${wrapper.status}".`,
          evidence: `tool=${wrapper.tool}; status=${wrapper.status}`,
          ...(primaryWrapperFile !== undefined ? { file: primaryWrapperFile } : {}),
          recommendation:
            'Inspect the wrapper properties file manually to ensure it references a valid distribution.',
          confidence: 'low',
        }),
      );
    } else if (wrapper.propertiesPath !== undefined && wrapper.scriptPaths.length === 0) {
      const uncertainAbsence =
        isPathAffectedByIncompleteDiscovery(wrapper.directory) || metadata.truncated;
      pushFinding(
        makeFinding({
          ruleId: 'CFG003',
          category: 'configuration',
          status: uncertainAbsence ? 'not_checked' : 'warning',
          severity: uncertainAbsence ? 'info' : 'warning',
          title: `${wrapper.tool === 'maven' ? 'Maven' : 'Gradle'} wrapper scripts are missing`,
          message: uncertainAbsence
            ? `Wrapper properties file "${wrapper.propertiesPath}" exists without observed wrapper scripts, but discovery or metadata parsing was incomplete so absence cannot be confirmed.`
            : `Wrapper properties file "${wrapper.propertiesPath}" exists without accompanying wrapper scripts.`,
          evidence: `tool=${wrapper.tool}; status=missing_scripts; properties=${wrapper.propertiesPath}${uncertainAbsence ? '; reason=incomplete_analysis' : ''}`,
          file: wrapper.propertiesPath,
          recommendation: uncertainAbsence
            ? 'Re-run with complete discovery and metadata parsing limits to verify wrapper script presence.'
            : `Restore the ${wrapper.tool} wrapper scripts or remove the orphaned wrapper properties file.`,
          confidence: uncertainAbsence ? 'low' : 'high',
        }),
      );
    }
  }

  // Reuse Phase 7 (DOC*) and Phase 6 (ENV*) findings directly without duplication
  const docFindings = includeDocumentation ? (documentationResult?.findings ?? []) : [];
  const envFindings = includeEnvironment ? (environmentResult?.findings ?? []) : [];
  for (const f of docFindings) {
    pushFinding(f);
  }
  for (const f of envFindings) {
    pushFinding(f);
  }

  // Normalize and deduplicate BEFORE slicing so canonical severity ordering is preserved.
  const normalizedFindings = normalizeFindings(rawFindings);
  let findingsSuppressed = 0;
  let findings = normalizedFindings;
  if (normalizedFindings.length > limits.maxFindings) {
    findingsSuppressed = normalizedFindings.length - limits.maxFindings;
    findings = normalizedFindings.slice(0, limits.maxFindings);
    recordTruncation(
      'max_findings',
      `Configuration cross-validation finding limit (${limits.maxFindings}) reached; ${findingsSuppressed} findings suppressed.`,
    );
  }

  // Derive accurate category/reused counts from the final retained findings.
  let runtimeFindingsCount = 0;
  let configurationFindingsCount = 0;
  let documentationFindingsReused = 0;
  let environmentFindingsReused = 0;
  for (const f of findings) {
    if (f.category === 'runtime') {
      runtimeFindingsCount += 1;
    } else if (f.category === 'configuration') {
      configurationFindingsCount += 1;
    } else if (f.category === 'documentation') {
      documentationFindingsReused += 1;
    } else if (f.category === 'environment') {
      environmentFindingsReused += 1;
    }
  }

  const truncatedReasons = [...truncatedReasonSet].sort(compareOrdinal);
  if (truncatedReasons.length > 0) {
    limitations.push(
      `Configuration cross-validation was truncated (${truncatedReasons.join(', ')}); some comparisons may be incomplete.`,
    );
  }
  if (diagnosticsSuppressed > 0) {
    limitations.push(
      `Suppressed ${diagnosticsSuppressed} additional configuration ${diagnosticsSuppressed === 1 ? 'diagnostic' : 'diagnostics'} due to maxDiagnostics limit.`,
    );
  }

  diagnostics.sort(
    (a, b) =>
      compareOrdinal(a.source ?? '', b.source ?? '') ||
      compareOrdinal(a.code, b.code) ||
      (a.line ?? 0) - (b.line ?? 0) ||
      compareOrdinal(a.message, b.message),
  );
  limitations.sort(compareOrdinal);

  const rules = deduplicateRules([
    CONFIGURATION_RULES,
    ...(includeDocumentation && documentationResult !== undefined
      ? [documentationResult.rules]
      : []),
    ...(includeEnvironment && environmentResult !== undefined ? [environmentResult.rules] : []),
  ]);

  return {
    rules,
    findings,
    ...(documentationResult !== undefined ? { documentationResult } : {}),
    ...(environmentResult !== undefined ? { environmentResult } : {}),
    limits,
    stats: {
      nodeProjectsChecked: metadata.nodeProjects.length,
      phpProjectsChecked: metadata.phpProjects.length,
      javaProjectsChecked: allJavaProjects.length,
      runtimeFindingsCount,
      configurationFindingsCount,
      documentationFindingsReused,
      environmentFindingsReused,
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
