import path from 'node:path';

import { readRepositoryTextFile, type DiscoveryResult } from '../core/discovery/index.js';
import { fingerprintRepository, type FingerprintResult } from '../core/fingerprint/index.js';
import { refineProjectClassification } from './classification.js';
import {
  compareByDepthThenOrdinal,
  compareOrdinal,
  createNullProtoRecord,
  directoryOf,
  validateParserLimits,
} from './helpers.js';
import { parseGradleBuild } from './java-gradle.js';
import { parseMavenPom } from './java-maven.js';
import { parseMarkdownDocument } from './markdown.js';
import { parseNodeRuntimeFile, parsePackageJson } from './node.js';
import { parseComposerJson, parsePhpRuntimeFile } from './php.js';
import type {
  JavaGradleProjectMetadata,
  JavaMavenProjectMetadata,
  JavaWrapperMetadata,
  MarkdownDocumentKind,
  MarkdownDocumentMetadata,
  NodeLockfileRecord,
  NodeLockfileType,
  NodeProjectMetadata,
  ParseMetadataOptions,
  ParserDiagnostic,
  ParserTruncationReason,
  PhpLockfileRecord,
  PhpProjectMetadata,
  RepositoryMetadataResult,
  RuntimeDeclarationRecord,
} from './types.js';
import { parseWrapperProperties } from './wrappers.js';

const REPOSITORY_RELATIVE_POSIX_PATTERN =
  /^(?!\/)(?![A-Za-z]:)(?!.*\\)(?!\.\/)(?!.*(?:\/\.(?:\/|$)|\/\/|\/$))(?!.*(?:^|\/)\.\.(?:\/|$))(?!\.$)(?!\s*$).+$/;

const NODE_LOCKFILE_TYPES: Readonly<Record<string, NodeLockfileType>> = Object.assign(
  createNullProtoRecord<NodeLockfileType>(),
  {
    'package-lock.json': 'npm',
    'npm-shrinkwrap.json': 'npm-shrinkwrap',
    'pnpm-lock.yaml': 'pnpm',
    'yarn.lock': 'yarn',
  },
);

const README_FILENAMES = new Set(['readme', 'readme.md', 'readme.markdown']);

const CONTRIBUTING_FILENAMES = new Set([
  'contributing',
  'contributing.md',
  'contributing.markdown',
]);

function isValidPath(posixPath: string): boolean {
  return !posixPath.includes('\0') && REPOSITORY_RELATIVE_POSIX_PATTERN.test(posixPath);
}

function endsWithPathSuffix(lowerPath: string, suffix: string): boolean {
  return lowerPath === suffix || lowerPath.endsWith(`/${suffix}`);
}

function wrapperRootDirectory(posixPath: string, tool: 'maven' | 'gradle'): string {
  const lower = posixPath.toLowerCase();
  if (tool === 'maven') {
    const suffix = '.mvn/wrapper/maven-wrapper.properties';
    if (lower === suffix) {
      return '';
    }
    if (lower.endsWith(`/${suffix}`)) {
      return posixPath.slice(0, posixPath.length - suffix.length - 1);
    }
    return directoryOf(posixPath);
  }
  const suffix = 'gradle/wrapper/gradle-wrapper.properties';
  if (lower === suffix) {
    return '';
  }
  if (lower.endsWith(`/${suffix}`)) {
    return posixPath.slice(0, posixPath.length - suffix.length - 1);
  }
  return directoryOf(posixPath);
}

function markdownKindOf(baseLower: string): MarkdownDocumentKind | undefined {
  if (README_FILENAMES.has(baseLower)) {
    return 'readme';
  }
  if (CONTRIBUTING_FILENAMES.has(baseLower)) {
    return 'contributing';
  }
  return undefined;
}

/**
 * Orchestrates read-only, bounded metadata parsing over a Phase 3 `DiscoveryResult`.
 * Every file content read passes strictly through `readRepositoryTextFile`.
 * Lockfile contents, wrapper scripts, and `.env`/credential files are never read.
 */
export async function parseRepositoryMetadata(
  discovery: DiscoveryResult,
  fingerprint?: FingerprintResult,
  options: ParseMetadataOptions = {},
): Promise<RepositoryMetadataResult> {
  const limits = validateParserLimits(options.limits);
  const effectiveFingerprint = fingerprint ?? fingerprintRepository(discovery);

  const diagnostics: ParserDiagnostic[] = [];
  const truncatedReasonSet = new Set<ParserTruncationReason>();
  const limitations: string[] = [];
  let diagnosticsSuppressed = 0;

  const recordDiagnostic = (diagnostic: ParserDiagnostic): void => {
    if (diagnostics.length >= limits.maxDiagnostics) {
      diagnosticsSuppressed += 1;
      return;
    }
    diagnostics.push(diagnostic);
  };

  const recordTruncation = (
    reason: ParserTruncationReason,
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

  // Deduplicate, reject symlinks and malformed paths
  const seenPaths = new Set<string>();
  const validFiles: Array<{ readonly path: string; readonly sizeBytes: number }> = [];
  for (const item of discovery.files) {
    if (item.isSymlink || !isValidPath(item.path) || seenPaths.has(item.path)) {
      continue;
    }
    seenPaths.add(item.path);
    validFiles.push({ path: item.path, sizeBytes: item.sizeBytes });
  }
  validFiles.sort((a, b) => compareByDepthThenOrdinal(a.path, b.path));

  // Inventory-only tracking (lockfiles & wrapper scripts are never opened)
  const nodeLockfiles: NodeLockfileRecord[] = [];
  const phpLockfiles: PhpLockfileRecord[] = [];
  const wrapperScriptsByKey = createNullProtoRecord<{
    readonly wrapperDir: string;
    readonly scripts: string[];
  }>();
  const wrapperPropsByKey = createNullProtoRecord<{
    readonly wrapperDir: string;
    readonly propsPath: string;
  }>();

  const recordWrapperScript = (
    tool: 'maven' | 'gradle',
    wrapperDir: string,
    posixPath: string,
  ): void => {
    const key = `${tool}:${wrapperDir.toLowerCase()}`;
    const existing = Object.hasOwn(wrapperScriptsByKey, key) ? wrapperScriptsByKey[key] : undefined;
    if (existing !== undefined) {
      existing.scripts.push(posixPath);
    } else {
      wrapperScriptsByKey[key] = { wrapperDir, scripts: [posixPath] };
    }
  };

  type MetadataTask =
    | { readonly kind: 'package_json'; readonly path: string; readonly sizeBytes: number }
    | {
        readonly kind: 'node_runtime';
        readonly path: string;
        readonly sizeBytes: number;
        readonly runtimeKind: 'nvmrc' | 'node-version';
      }
    | { readonly kind: 'composer_json'; readonly path: string; readonly sizeBytes: number }
    | { readonly kind: 'php_runtime'; readonly path: string; readonly sizeBytes: number }
    | { readonly kind: 'maven_pom'; readonly path: string; readonly sizeBytes: number }
    | {
        readonly kind: 'gradle_build';
        readonly path: string;
        readonly sizeBytes: number;
        readonly dsl: 'groovy' | 'kotlin';
      }
    | {
        readonly kind: 'wrapper_props';
        readonly path: string;
        readonly sizeBytes: number;
        readonly tool: 'maven' | 'gradle';
        readonly wrapperDir: string;
      };

  const metadataTasks: MetadataTask[] = [];
  const markdownTasks: Array<{
    readonly path: string;
    readonly sizeBytes: number;
    readonly docKind: MarkdownDocumentKind;
  }> = [];

  for (const file of validFiles) {
    const posixPath = file.path;
    const lowerPath = posixPath.toLowerCase();
    const baseLower = path.posix.basename(posixPath).toLowerCase();
    const dir = directoryOf(posixPath);

    if (Object.hasOwn(NODE_LOCKFILE_TYPES, baseLower)) {
      const lockType = NODE_LOCKFILE_TYPES[baseLower];
      if (lockType !== undefined) {
        nodeLockfiles.push({ type: lockType, sourcePath: posixPath, directory: dir });
      }
      continue;
    }

    if (baseLower === 'composer.lock') {
      phpLockfiles.push({ sourcePath: posixPath, directory: dir });
      continue;
    }

    if (baseLower === 'mvnw' || baseLower === 'mvnw.cmd') {
      recordWrapperScript('maven', dir, posixPath);
      continue;
    }
    if (baseLower === 'gradlew' || baseLower === 'gradlew.bat') {
      recordWrapperScript('gradle', dir, posixPath);
      continue;
    }

    if (endsWithPathSuffix(lowerPath, '.mvn/wrapper/maven-wrapper.properties')) {
      const wrapperDir = wrapperRootDirectory(posixPath, 'maven');
      wrapperPropsByKey[`maven:${wrapperDir.toLowerCase()}`] = { wrapperDir, propsPath: posixPath };
      metadataTasks.push({
        kind: 'wrapper_props',
        path: posixPath,
        sizeBytes: file.sizeBytes,
        tool: 'maven',
        wrapperDir,
      });
      continue;
    }

    if (endsWithPathSuffix(lowerPath, 'gradle/wrapper/gradle-wrapper.properties')) {
      const wrapperDir = wrapperRootDirectory(posixPath, 'gradle');
      wrapperPropsByKey[`gradle:${wrapperDir.toLowerCase()}`] = {
        wrapperDir,
        propsPath: posixPath,
      };
      metadataTasks.push({
        kind: 'wrapper_props',
        path: posixPath,
        sizeBytes: file.sizeBytes,
        tool: 'gradle',
        wrapperDir,
      });
      continue;
    }

    if (baseLower === 'package.json') {
      metadataTasks.push({ kind: 'package_json', path: posixPath, sizeBytes: file.sizeBytes });
    } else if (baseLower === '.nvmrc' || baseLower === '.node-version') {
      metadataTasks.push({
        kind: 'node_runtime',
        path: posixPath,
        sizeBytes: file.sizeBytes,
        runtimeKind: baseLower === '.nvmrc' ? 'nvmrc' : 'node-version',
      });
    } else if (baseLower === 'composer.json') {
      metadataTasks.push({ kind: 'composer_json', path: posixPath, sizeBytes: file.sizeBytes });
    } else if (baseLower === '.php-version') {
      metadataTasks.push({ kind: 'php_runtime', path: posixPath, sizeBytes: file.sizeBytes });
    } else if (baseLower === 'pom.xml') {
      metadataTasks.push({ kind: 'maven_pom', path: posixPath, sizeBytes: file.sizeBytes });
    } else if (baseLower === 'build.gradle') {
      metadataTasks.push({
        kind: 'gradle_build',
        path: posixPath,
        sizeBytes: file.sizeBytes,
        dsl: 'groovy',
      });
    } else if (baseLower === 'build.gradle.kts') {
      metadataTasks.push({
        kind: 'gradle_build',
        path: posixPath,
        sizeBytes: file.sizeBytes,
        dsl: 'kotlin',
      });
    } else {
      const docKind = markdownKindOf(baseLower);
      if (docKind !== undefined) {
        markdownTasks.push({ path: posixPath, sizeBytes: file.sizeBytes, docKind });
      }
    }
  }

  let aggregateBytesRead = 0;
  let metadataFilesParsed = 0;
  let markdownDocumentsParsed = 0;

  const safeRead = async (
    sourcePath: string,
    estimatedSize: number,
  ): Promise<string | undefined> => {
    if (aggregateBytesRead + estimatedSize > limits.maxAggregateBytes) {
      recordTruncation(
        'max_aggregate_bytes',
        `Aggregate parser byte budget (${limits.maxAggregateBytes} bytes) reached.`,
        sourcePath,
      );
      return undefined;
    }

    const readResult = await readRepositoryTextFile(discovery, sourcePath, {
      maxFileSizeBytes: limits.maxFileSizeBytes,
      ...(options.fs !== undefined ? { fs: options.fs } : {}),
    });

    if (!readResult.ok) {
      recordDiagnostic({
        code: 'SAFE_READ_FAILED',
        message: `${readResult.reason}: ${readResult.diagnostic.message}`,
        source: sourcePath,
      });
      return undefined;
    }

    if (aggregateBytesRead + readResult.sizeBytes > limits.maxAggregateBytes) {
      recordTruncation(
        'max_aggregate_bytes',
        `Aggregate parser byte budget (${limits.maxAggregateBytes} bytes) reached.`,
        sourcePath,
      );
      return undefined;
    }

    aggregateBytesRead += readResult.sizeBytes;
    return readResult.content;
  };

  const applyParseOutcome = <
    T extends {
      readonly diagnostics: readonly ParserDiagnostic[];
      readonly truncated?: boolean;
    },
  >(
    res: T,
  ): T => {
    res.diagnostics.forEach(recordDiagnostic);
    if (res.truncated === true) {
      truncatedReasonSet.add('max_entries_per_document');
    }
    return res;
  };

  const rawNodeProjects: NodeProjectMetadata[] = [];
  const nodeRuntimeFiles: RuntimeDeclarationRecord[] = [];
  const rawPhpProjects: PhpProjectMetadata[] = [];
  const phpRuntimeFiles: RuntimeDeclarationRecord[] = [];
  const rawMavenProjects: JavaMavenProjectMetadata[] = [];
  const rawGradleProjects: JavaGradleProjectMetadata[] = [];
  const wrapperByKey = createNullProtoRecord<JavaWrapperMetadata>();
  const attemptedWrapperProps = new Set<string>();

  for (const task of metadataTasks) {
    if (metadataFilesParsed >= limits.maxMetadataFiles) {
      recordTruncation(
        'max_metadata_files',
        `Metadata file limit (${limits.maxMetadataFiles}) reached.`,
        task.path,
      );
      break;
    }

    const content = await safeRead(task.path, task.sizeBytes);
    if (content === undefined) {
      if (truncatedReasonSet.has('max_aggregate_bytes')) {
        break;
      }
      if (task.kind === 'wrapper_props') {
        attemptedWrapperProps.add(`${task.tool}:${task.wrapperDir.toLowerCase()}`);
      }
      continue;
    }

    metadataFilesParsed += 1;

    switch (task.kind) {
      case 'package_json': {
        const res = applyParseOutcome(
          parsePackageJson(content, task.path, {
            maxEntriesPerDocument: limits.maxEntriesPerDocument,
          }),
        );
        rawNodeProjects.push(res.metadata);
        break;
      }
      case 'node_runtime': {
        const res = applyParseOutcome(parseNodeRuntimeFile(content, task.path, task.runtimeKind));
        nodeRuntimeFiles.push(res.record);
        break;
      }
      case 'composer_json': {
        const res = applyParseOutcome(
          parseComposerJson(content, task.path, {
            maxEntriesPerDocument: limits.maxEntriesPerDocument,
          }),
        );
        rawPhpProjects.push(res.metadata);
        break;
      }
      case 'php_runtime': {
        const res = applyParseOutcome(parsePhpRuntimeFile(content, task.path));
        phpRuntimeFiles.push(res.record);
        break;
      }
      case 'maven_pom': {
        const res = applyParseOutcome(
          parseMavenPom(content, task.path, {
            maxEntriesPerDocument: limits.maxEntriesPerDocument,
          }),
        );
        rawMavenProjects.push(res.metadata);
        break;
      }
      case 'gradle_build': {
        const res = applyParseOutcome(
          parseGradleBuild(content, task.path, task.dsl, {
            maxEntriesPerDocument: limits.maxEntriesPerDocument,
          }),
        );
        rawGradleProjects.push(res.metadata);
        break;
      }
      case 'wrapper_props': {
        const key = `${task.tool}:${task.wrapperDir.toLowerCase()}`;
        attemptedWrapperProps.add(key);
        const scriptEntry = Object.hasOwn(wrapperScriptsByKey, key)
          ? wrapperScriptsByKey[key]
          : undefined;
        const scripts = [...(scriptEntry?.scripts ?? [])].sort(compareOrdinal);
        const res = applyParseOutcome(parseWrapperProperties(task.tool, content, task.path));
        wrapperByKey[key] = {
          tool: task.tool,
          directory: task.wrapperDir,
          scriptPaths: scripts,
          propertiesPath: task.path,
          ...(res.distributionUrl !== undefined ? { distributionUrl: res.distributionUrl } : {}),
          ...(res.distributionVersion !== undefined
            ? { distributionVersion: res.distributionVersion }
            : {}),
          status: res.status,
        };
        break;
      }
    }
  }

  // Record wrappers whose scripts exist without parsed properties
  const allWrapperKeys = new Set([
    ...Object.keys(wrapperScriptsByKey),
    ...Object.keys(wrapperPropsByKey),
  ]);
  for (const key of [...allWrapperKeys].sort(compareOrdinal)) {
    if (Object.hasOwn(wrapperByKey, key)) {
      continue;
    }
    const colon = key.indexOf(':');
    const tool = key.slice(0, colon) === 'maven' ? 'maven' : 'gradle';
    const propEntry = Object.hasOwn(wrapperPropsByKey, key) ? wrapperPropsByKey[key] : undefined;
    const scriptEntry = Object.hasOwn(wrapperScriptsByKey, key)
      ? wrapperScriptsByKey[key]
      : undefined;
    const wrapperDir = propEntry?.wrapperDir ?? scriptEntry?.wrapperDir ?? key.slice(colon + 1);
    const propsPath = propEntry?.propsPath;
    const scripts = [...(scriptEntry?.scripts ?? [])].sort(compareOrdinal);
    const status =
      propsPath === undefined
        ? 'missing_properties'
        : attemptedWrapperProps.has(key)
          ? 'unreadable_properties'
          : 'skipped_due_to_limit';
    wrapperByKey[key] = {
      tool,
      directory: wrapperDir,
      scriptPaths: scripts,
      ...(propsPath !== undefined ? { propertiesPath: propsPath } : {}),
      status,
    };
  }

  const markdownDocuments: MarkdownDocumentMetadata[] = [];
  if (!truncatedReasonSet.has('max_aggregate_bytes')) {
    for (const task of markdownTasks) {
      if (markdownDocumentsParsed >= limits.maxMarkdownDocuments) {
        recordTruncation(
          'max_markdown_documents',
          `Markdown document limit (${limits.maxMarkdownDocuments}) reached.`,
          task.path,
        );
        break;
      }

      const content = await safeRead(task.path, task.sizeBytes);
      if (content === undefined) {
        if (truncatedReasonSet.has('max_aggregate_bytes')) {
          break;
        }
        continue;
      }

      markdownDocumentsParsed += 1;
      const res = applyParseOutcome(
        parseMarkdownDocument(content, task.path, task.docKind, {
          maxEntriesPerDocument: limits.maxEntriesPerDocument,
        }),
      );
      markdownDocuments.push(res.metadata);
    }
  }

  // Sort collections deterministically
  nodeLockfiles.sort((a, b) => compareOrdinal(a.sourcePath, b.sourcePath));
  phpLockfiles.sort((a, b) => compareOrdinal(a.sourcePath, b.sourcePath));
  nodeRuntimeFiles.sort((a, b) => compareOrdinal(a.sourcePath, b.sourcePath));
  phpRuntimeFiles.sort((a, b) => compareOrdinal(a.sourcePath, b.sourcePath));
  markdownDocuments.sort((a, b) => compareOrdinal(a.sourcePath, b.sourcePath));

  const javaWrappers = Object.keys(wrapperByKey)
    .sort(compareOrdinal)
    .map((key) => wrapperByKey[key])
    .filter((w): w is JavaWrapperMetadata => w !== undefined);

  const nodeProjects = rawNodeProjects
    .map((project) => {
      const dirLower = project.directory.toLowerCase();
      return {
        ...project,
        lockfiles: nodeLockfiles.filter((lock) => lock.directory.toLowerCase() === dirLower),
        runtimeFiles: nodeRuntimeFiles.filter((rt) => rt.directory.toLowerCase() === dirLower),
      };
    })
    .sort((a, b) => compareOrdinal(a.sourcePath, b.sourcePath));

  const phpProjects = rawPhpProjects
    .map((project) => {
      const dirLower = project.directory.toLowerCase();
      const lockfile = phpLockfiles.find((lock) => lock.directory.toLowerCase() === dirLower);
      return {
        ...project,
        ...(lockfile !== undefined ? { lockfile } : {}),
        runtimeFiles: phpRuntimeFiles.filter((rt) => rt.directory.toLowerCase() === dirLower),
      };
    })
    .sort((a, b) => compareOrdinal(a.sourcePath, b.sourcePath));

  const mavenProjects = rawMavenProjects
    .map((project) => {
      const key = `maven:${project.directory.toLowerCase()}`;
      const wrapper = Object.hasOwn(wrapperByKey, key) ? wrapperByKey[key] : undefined;
      return {
        ...project,
        ...(wrapper !== undefined ? { wrapper } : {}),
      };
    })
    .sort((a, b) => compareOrdinal(a.sourcePath, b.sourcePath));

  const gradleProjects = rawGradleProjects
    .map((project) => {
      const key = `gradle:${project.directory.toLowerCase()}`;
      const wrapper = Object.hasOwn(wrapperByKey, key) ? wrapperByKey[key] : undefined;
      return {
        ...project,
        ...(wrapper !== undefined ? { wrapper } : {}),
      };
    })
    .sort((a, b) => compareOrdinal(a.sourcePath, b.sourcePath));

  const refined = refineProjectClassification(effectiveFingerprint, {
    nodeProjects,
    phpProjects,
    mavenProjects,
    gradleProjects,
  });

  const truncatedReasons = [...truncatedReasonSet].sort(compareOrdinal);
  if (truncatedReasons.length > 0) {
    limitations.push(
      `Metadata parsing was truncated (${truncatedReasons.join(', ')}); some metadata may be incomplete.`,
    );
  }
  if (!discovery.complete) {
    limitations.push(
      'Repository discovery was incomplete; metadata parsing covers discovered files only.',
    );
  }
  if (diagnosticsSuppressed > 0) {
    limitations.push(
      `Suppressed ${diagnosticsSuppressed} additional parser ${diagnosticsSuppressed === 1 ? 'diagnostic' : 'diagnostics'} due to maxDiagnostics limit.`,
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
  const ambiguities = [...refined.ambiguities].sort(compareOrdinal);

  return {
    nodeProjects,
    nodeLockfiles,
    nodeRuntimeFiles,
    phpProjects,
    phpLockfiles,
    phpRuntimeFiles,
    mavenProjects,
    gradleProjects,
    javaWrappers,
    markdownDocuments,
    refinedProjectClassification: refined.classification,
    limits,
    stats: {
      metadataFilesConsidered: metadataTasks.length + markdownTasks.length,
      metadataFilesParsed,
      markdownDocumentsParsed,
      aggregateBytesRead,
      diagnosticsRecorded: diagnostics.length,
      diagnosticsSuppressed,
    },
    truncated: truncatedReasons.length > 0,
    truncatedReasons,
    diagnostics,
    limitations,
    ambiguities,
  };
}
