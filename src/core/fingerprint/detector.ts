import path from 'node:path';

import type { DiscoveryResult } from '../discovery/index.js';
import type {
  FileInventoryItem,
  FindingConfidence,
  FingerprintSignalKind,
} from '../domain/index.js';
import { compareOrdinal, confidenceRank, formatEcosystemLabel } from './helpers.js';
import {
  PRIMARY_ECOSYSTEMS,
  type EcosystemEvidenceSummary,
  type EvidenceStrength,
  type FingerprintEcosystem,
  type FingerprintResult,
  type PrimaryEcosystem,
  type RepositoryFingerprintSignal,
} from './types.js';

const REPOSITORY_RELATIVE_POSIX_PATTERN =
  /^(?!\/)(?![A-Za-z]:)(?!.*\\)(?!\.\/)(?!.*(?:\/\.(?:\/|$)|\/\/|\/$))(?!.*(?:^|\/)\.\.(?:\/|$))(?!\.$)(?!\s*$).+$/;

const NODE_LOCKFILES: Readonly<Record<string, string>> = Object.assign(
  Object.create(null) as Record<string, string>,
  {
    'package-lock.json': 'npm-lockfile',
    'npm-shrinkwrap.json': 'npm-shrinkwrap',
    'pnpm-lock.yaml': 'pnpm-lockfile',
    'yarn.lock': 'yarn-lockfile',
  },
);

const NODE_RUNTIME_FILES = new Set(['.nvmrc', '.node-version']);

const NODE_FRAMEWORK_MARKERS = new Set([
  'next.config.js',
  'next.config.mjs',
  'next.config.cjs',
  'next.config.ts',
  'nuxt.config.js',
  'nuxt.config.mjs',
  'nuxt.config.cjs',
  'nuxt.config.ts',
  'vite.config.js',
  'vite.config.mjs',
  'vite.config.cjs',
  'vite.config.ts',
  'vite.config.mts',
  'vite.config.cts',
  'angular.json',
  'nest-cli.json',
  'svelte.config.js',
  'svelte.config.mjs',
  'svelte.config.cjs',
  'svelte.config.ts',
  'astro.config.js',
  'astro.config.mjs',
  'astro.config.cjs',
  'astro.config.ts',
  'gatsby-config.js',
  'gatsby-config.ts',
  'remix.config.js',
  'remix.config.mjs',
  'remix.config.cjs',
  'remix.config.ts',
]);

const NODE_SOURCE_EXTENSIONS = new Set([
  '.js',
  '.mjs',
  '.cjs',
  '.jsx',
  '.ts',
  '.mts',
  '.cts',
  '.tsx',
]);

const GENERIC_DOC_FILES = new Set([
  'readme',
  'readme.md',
  'readme.txt',
  'readme.rst',
  'contributing',
  'contributing.md',
  'contributing.txt',
]);

const DOCKER_COMPOSE_EXACT = new Set([
  'docker-compose.yml',
  'docker-compose.yaml',
  'compose.yml',
  'compose.yaml',
]);

const DOCKER_COMPOSE_VARIANT_PATTERN = /^(?:docker-)?compose\.[a-z0-9._-]+\.(?:yml|yaml)$/i;
const DOCKERFILE_PATTERN = /^(?:dockerfile(?:\.[a-z0-9._-]+)?|[a-z0-9._-]+\.dockerfile)$/i;
const DOCKERFILE_EXCLUDED_EXTENSIONS = new Set([
  '.txt',
  '.md',
  '.rst',
  '.markdown',
  '.bak',
  '.old',
  '.yml',
  '.yaml',
  '.json',
]);

const DOCKER_DEFERRED_NOTE =
  'Presence-only signal; Dockerfile and Docker Compose relationship checks are deferred (FR-009).';

function isValidInventoryPath(posixPath: string): boolean {
  return !posixPath.includes('\0') && REPOSITORY_RELATIVE_POSIX_PATTERN.test(posixPath);
}

function endsWithPathSuffix(lowerPath: string, suffix: string): boolean {
  return lowerPath === suffix || lowerPath.endsWith(`/${suffix}`);
}

function directoryKeyOf(posixPath: string): string {
  const dir = path.posix.dirname(posixPath);
  return dir === '.' ? '' : dir.toLowerCase();
}

function displayDirectory(dirKey: string): string {
  return dirKey === '' ? 'repository root' : `"${dirKey}"`;
}

function confidenceForStrength(
  strength: EvidenceStrength,
  discoveryIncomplete: boolean,
): FindingConfidence {
  if (strength === 'strong') {
    return discoveryIncomplete ? 'medium' : 'high';
  }
  if (strength === 'moderate') {
    return 'medium';
  }
  return 'low';
}

function classifyDockerFile(baseNameLower: string): 'dockerfile' | 'compose-file' | undefined {
  if (DOCKERFILE_PATTERN.test(baseNameLower)) {
    const ext = path.posix.extname(baseNameLower);
    if (ext !== '.dockerfile' && DOCKERFILE_EXCLUDED_EXTENSIONS.has(ext)) {
      return undefined;
    }
    return 'dockerfile';
  }
  if (
    DOCKER_COMPOSE_EXACT.has(baseNameLower) ||
    DOCKER_COMPOSE_VARIANT_PATTERN.test(baseNameLower)
  ) {
    return 'compose-file';
  }
  return undefined;
}

function createSignal(params: {
  ecosystem: FingerprintEcosystem;
  kind: FingerprintSignalKind;
  value: string;
  source: string;
  strength: EvidenceStrength;
  explanation: string;
  discoveryIncomplete: boolean;
  notes?: string;
}): RepositoryFingerprintSignal {
  const confidence = confidenceForStrength(params.strength, params.discoveryIncomplete);
  const id = `${params.ecosystem}:${params.kind}:${params.value}:${params.source}`;
  return {
    id,
    ecosystem: params.ecosystem,
    kind: params.kind,
    value: params.value,
    source: params.source,
    strength: params.strength,
    confidence,
    explanation: params.explanation,
    ...(params.notes !== undefined ? { notes: params.notes } : {}),
  };
}

function addToStringSetMap(record: Record<string, Set<string>>, key: string, value: string): void {
  let set = Object.hasOwn(record, key) ? record[key] : undefined;
  if (set === undefined) {
    set = new Set<string>();
    record[key] = set;
  }
  set.add(value);
}

function getOrEmptyStringSet(
  record: Record<string, Set<string>>,
  key: string,
): ReadonlySet<string> {
  return Object.hasOwn(record, key) ? (record[key] ?? new Set<string>()) : new Set<string>();
}

function aggregateSourceFiles(
  ecosystem: PrimaryEcosystem,
  paths: readonly string[],
  label: string,
  discoveryIncomplete: boolean,
): RepositoryFingerprintSignal | undefined {
  if (paths.length === 0) {
    return undefined;
  }
  const sorted = [...paths].sort(compareOrdinal);
  const first = sorted[0];
  if (first === undefined) {
    return undefined;
  }
  const count = sorted.length;
  return createSignal({
    ecosystem,
    kind: 'source_file',
    value: `${ecosystem}-source-files`,
    source: first,
    strength: 'weak',
    explanation: `Observed ${count} ${label} source ${count === 1 ? 'file' : 'files'} (first: ${first}).`,
    discoveryIncomplete,
    notes: 'Aggregated source-file presence is weak evidence on its own.',
  });
}

function sanitizeInventory(files: readonly FileInventoryItem[]): {
  readonly items: readonly FileInventoryItem[];
  readonly symlinkEntriesIgnored: number;
  readonly malformedEntriesIgnored: number;
} {
  const seen = new Set<string>();
  const valid: FileInventoryItem[] = [];
  let symlinkEntriesIgnored = 0;
  let malformedEntriesIgnored = 0;

  for (const item of files) {
    if (item.isSymlink) {
      symlinkEntriesIgnored += 1;
      continue;
    }
    if (!isValidInventoryPath(item.path)) {
      malformedEntriesIgnored += 1;
      continue;
    }
    if (seen.has(item.path)) {
      continue;
    }
    seen.add(item.path);
    valid.push(item);
  }

  valid.sort((a, b) => compareOrdinal(a.path, b.path));
  return { items: valid, symlinkEntriesIgnored, malformedEntriesIgnored };
}

/**
 * Classifies a repository solely from its Phase 3 `DiscoveryResult` inventory.
 * Performs no direct filesystem reads, no manifest content parsing, and no target execution.
 */
export function fingerprintRepository(discovery: DiscoveryResult): FingerprintResult {
  const discoveryIncomplete = !discovery.complete;
  const { items, symlinkEntriesIgnored, malformedEntriesIgnored } = sanitizeInventory(
    discovery.files,
  );

  const composerDirs = new Set<string>();
  for (const item of items) {
    if (path.posix.basename(item.path).toLowerCase() === 'composer.json') {
      composerDirs.add(directoryKeyOf(item.path));
    }
  }

  const signalsById = new Map<string, RepositoryFingerprintSignal>();
  const addSignal = (signal: RepositoryFingerprintSignal): void => {
    if (!signalsById.has(signal.id)) {
      signalsById.set(signal.id, signal);
    }
  };

  const nodeLockfilesByDir = Object.create(null) as Record<string, Set<string>>;
  const javaBuildToolsByDir = Object.create(null) as Record<string, Set<string>>;
  const nodeSourcePaths: string[] = [];
  const phpSourcePaths: string[] = [];
  const javaSourcePaths: string[] = [];

  for (const item of items) {
    const posixPath = item.path;
    const lowerPath = posixPath.toLowerCase();
    const baseLower = path.posix.basename(posixPath).toLowerCase();
    const dirKey = directoryKeyOf(posixPath);
    const extLower = path.posix.extname(baseLower);

    // Node.js indicators
    if (baseLower === 'package.json') {
      addSignal(
        createSignal({
          ecosystem: 'node',
          kind: 'manifest',
          value: 'package-json',
          source: posixPath,
          strength: 'strong',
          explanation: `Found Node.js package manifest at ${posixPath}.`,
          discoveryIncomplete,
        }),
      );
    } else if (Object.hasOwn(NODE_LOCKFILES, baseLower)) {
      const lockValue = NODE_LOCKFILES[baseLower] ?? 'node-lockfile';
      addToStringSetMap(nodeLockfilesByDir, dirKey, lockValue);
      addSignal(
        createSignal({
          ecosystem: 'node',
          kind: 'lockfile',
          value: lockValue,
          source: posixPath,
          strength: 'strong',
          explanation: `Found Node.js lockfile (${baseLower}) at ${posixPath}.`,
          discoveryIncomplete,
        }),
      );
    } else if (NODE_RUNTIME_FILES.has(baseLower)) {
      addSignal(
        createSignal({
          ecosystem: 'node',
          kind: 'runtime_declaration',
          value: baseLower === '.nvmrc' ? 'nvmrc' : 'node-version',
          source: posixPath,
          strength: 'moderate',
          explanation: `Found Node.js runtime declaration file at ${posixPath}.`,
          discoveryIncomplete,
        }),
      );
    } else if (NODE_FRAMEWORK_MARKERS.has(baseLower)) {
      addSignal(
        createSignal({
          ecosystem: 'node',
          kind: 'framework_marker',
          value: baseLower,
          source: posixPath,
          strength: 'moderate',
          explanation: `Found JavaScript/TypeScript framework configuration marker at ${posixPath}.`,
          discoveryIncomplete,
        }),
      );
    } else if (baseLower === 'tsconfig.json') {
      addSignal(
        createSignal({
          ecosystem: 'node',
          kind: 'build_file',
          value: 'tsconfig',
          source: posixPath,
          strength: 'weak',
          explanation: `Found TypeScript configuration file at ${posixPath}.`,
          discoveryIncomplete,
        }),
      );
    } else if (NODE_SOURCE_EXTENSIONS.has(extLower)) {
      nodeSourcePaths.push(posixPath);
    }

    // PHP indicators
    if (baseLower === 'composer.json') {
      addSignal(
        createSignal({
          ecosystem: 'php',
          kind: 'manifest',
          value: 'composer-json',
          source: posixPath,
          strength: 'strong',
          explanation: `Found Composer manifest at ${posixPath}.`,
          discoveryIncomplete,
        }),
      );
    } else if (baseLower === 'composer.lock') {
      addSignal(
        createSignal({
          ecosystem: 'php',
          kind: 'lockfile',
          value: 'composer-lock',
          source: posixPath,
          strength: 'strong',
          explanation: `Found Composer lockfile at ${posixPath}.`,
          discoveryIncomplete,
        }),
      );
    } else if (baseLower === '.php-version') {
      addSignal(
        createSignal({
          ecosystem: 'php',
          kind: 'runtime_declaration',
          value: 'php-version',
          source: posixPath,
          strength: 'moderate',
          explanation: `Found PHP version file at ${posixPath}.`,
          discoveryIncomplete,
        }),
      );
    } else if (baseLower === 'symfony.lock') {
      addSignal(
        createSignal({
          ecosystem: 'php',
          kind: 'framework_marker',
          value: 'symfony-lock',
          source: posixPath,
          strength: 'moderate',
          explanation: `Found Symfony lockfile marker at ${posixPath}.`,
          discoveryIncomplete,
        }),
      );
    } else if (baseLower === 'wp-config-sample.php') {
      addSignal(
        createSignal({
          ecosystem: 'php',
          kind: 'framework_marker',
          value: 'wordpress-config-sample',
          source: posixPath,
          strength: 'moderate',
          explanation: `Found WordPress configuration sample marker at ${posixPath}.`,
          discoveryIncomplete,
        }),
      );
    } else if (baseLower === 'artisan') {
      const hasCompanionComposer = composerDirs.has(dirKey);
      addSignal(
        createSignal({
          ecosystem: 'php',
          kind: 'framework_marker',
          value: 'laravel-artisan',
          source: posixPath,
          strength: hasCompanionComposer ? 'moderate' : 'weak',
          explanation: hasCompanionComposer
            ? `Found Laravel artisan entry point alongside composer.json at ${posixPath}.`
            : `Found isolated artisan file without companion composer.json at ${posixPath}.`,
          discoveryIncomplete,
          ...(hasCompanionComposer
            ? {}
            : { notes: 'Single incidental file is treated as weak evidence.' }),
        }),
      );
    } else if (extLower === '.php') {
      phpSourcePaths.push(posixPath);
    }

    // Java indicators
    if (baseLower === 'pom.xml') {
      addToStringSetMap(javaBuildToolsByDir, dirKey, 'maven');
      addSignal(
        createSignal({
          ecosystem: 'java',
          kind: 'build_file',
          value: 'maven-pom',
          source: posixPath,
          strength: 'strong',
          explanation: `Found Maven build file at ${posixPath}.`,
          discoveryIncomplete,
        }),
      );
    } else if (baseLower === 'build.gradle' || baseLower === 'build.gradle.kts') {
      addToStringSetMap(javaBuildToolsByDir, dirKey, 'gradle');
      addSignal(
        createSignal({
          ecosystem: 'java',
          kind: 'build_file',
          value: 'gradle-build',
          source: posixPath,
          strength: 'strong',
          explanation: `Found Gradle build file at ${posixPath}.`,
          discoveryIncomplete,
        }),
      );
    } else if (baseLower === 'settings.gradle' || baseLower === 'settings.gradle.kts') {
      addSignal(
        createSignal({
          ecosystem: 'java',
          kind: 'build_file',
          value: 'gradle-settings',
          source: posixPath,
          strength: 'moderate',
          explanation: `Found Gradle settings file at ${posixPath}.`,
          discoveryIncomplete,
        }),
      );
    } else if (
      baseLower === 'mvnw' ||
      baseLower === 'mvnw.cmd' ||
      endsWithPathSuffix(lowerPath, '.mvn/wrapper/maven-wrapper.properties')
    ) {
      addSignal(
        createSignal({
          ecosystem: 'java',
          kind: 'wrapper',
          value: 'maven-wrapper',
          source: posixPath,
          strength: 'moderate',
          explanation: `Found Maven wrapper file at ${posixPath}.`,
          discoveryIncomplete,
        }),
      );
    } else if (
      baseLower === 'gradlew' ||
      baseLower === 'gradlew.bat' ||
      endsWithPathSuffix(lowerPath, 'gradle/wrapper/gradle-wrapper.properties')
    ) {
      addSignal(
        createSignal({
          ecosystem: 'java',
          kind: 'wrapper',
          value: 'gradle-wrapper',
          source: posixPath,
          strength: 'moderate',
          explanation: `Found Gradle wrapper file at ${posixPath}.`,
          discoveryIncomplete,
        }),
      );
    }

    if (extLower === '.java') {
      javaSourcePaths.push(posixPath);
    }

    // Docker presence-only signals (FR-009 deferred)
    const dockerKind = classifyDockerFile(baseLower);
    if (dockerKind !== undefined) {
      addSignal(
        createSignal({
          ecosystem: 'docker',
          kind: 'container_file',
          value: dockerKind,
          source: posixPath,
          strength: 'moderate',
          explanation: `Found container configuration file at ${posixPath}.`,
          discoveryIncomplete,
          notes: DOCKER_DEFERRED_NOTE,
        }),
      );
    }

    // Generic documentation signals
    if (GENERIC_DOC_FILES.has(baseLower)) {
      addSignal(
        createSignal({
          ecosystem: 'generic',
          kind: 'documentation',
          value: baseLower.startsWith('contributing') ? 'contributing' : 'readme',
          source: posixPath,
          strength: 'weak',
          explanation: `Found repository documentation file at ${posixPath}.`,
          discoveryIncomplete,
        }),
      );
    }
  }

  for (const aggregated of [
    aggregateSourceFiles('node', nodeSourcePaths, 'JavaScript/TypeScript', discoveryIncomplete),
    aggregateSourceFiles('php', phpSourcePaths, 'PHP', discoveryIncomplete),
    aggregateSourceFiles('java', javaSourcePaths, 'Java', discoveryIncomplete),
  ]) {
    if (aggregated !== undefined) {
      addSignal(aggregated);
    }
  }

  const signals = [...signalsById.values()].sort(
    (a, b) =>
      compareOrdinal(a.ecosystem, b.ecosystem) ||
      compareOrdinal(a.kind, b.kind) ||
      compareOrdinal(a.value, b.value) ||
      compareOrdinal(a.source, b.source),
  );

  const ambiguities: string[] = [];
  const limitations: string[] = [];

  const ecosystems: EcosystemEvidenceSummary[] = PRIMARY_ECOSYSTEMS.map((ecosystem) => {
    const ecoSignals = signals.filter((signal) => signal.ecosystem === ecosystem);
    let strongSignalCount = 0;
    let moderateSignalCount = 0;
    let weakSignalCount = 0;
    let bestConfidence: FindingConfidence = 'low';
    const pathSet = new Set<string>();

    for (const signal of ecoSignals) {
      pathSet.add(signal.source);
      if (signal.strength === 'strong') {
        strongSignalCount += 1;
      } else if (signal.strength === 'moderate') {
        moderateSignalCount += 1;
      } else {
        weakSignalCount += 1;
      }
      if (confidenceRank(signal.confidence) > confidenceRank(bestConfidence)) {
        bestConfidence = signal.confidence;
      }
    }

    const detected = strongSignalCount >= 1 || moderateSignalCount >= 2;
    const ambiguous = !detected && (moderateSignalCount > 0 || weakSignalCount > 0);
    if (ambiguous) {
      ambiguities.push(
        `Insufficient ${formatEcosystemLabel(ecosystem)} evidence to confirm ecosystem (${moderateSignalCount} moderate, ${weakSignalCount} weak).`,
      );
    }

    return {
      ecosystem,
      detected,
      ambiguous,
      confidence: ecoSignals.length === 0 ? 'low' : bestConfidence,
      strongSignalCount,
      moderateSignalCount,
      weakSignalCount,
      evidencePaths: [...pathSet].sort(compareOrdinal),
    };
  });

  for (const dirKey of Object.keys(nodeLockfilesByDir).sort(compareOrdinal)) {
    const lockfiles = [...getOrEmptyStringSet(nodeLockfilesByDir, dirKey)].sort(compareOrdinal);
    if (lockfiles.length > 1) {
      ambiguities.push(
        `Multiple Node.js lockfiles detected in ${displayDirectory(dirKey)}: ${lockfiles.join(', ')}.`,
      );
    }
  }

  for (const dirKey of Object.keys(javaBuildToolsByDir).sort(compareOrdinal)) {
    const tools = [...getOrEmptyStringSet(javaBuildToolsByDir, dirKey)].sort(compareOrdinal);
    if (tools.includes('maven') && tools.includes('gradle')) {
      ambiguities.push(
        `Both Maven and Gradle build files detected in ${displayDirectory(dirKey)}.`,
      );
    }
  }

  if (discoveryIncomplete) {
    const reasonText =
      discovery.truncatedReasons.length > 0 ? discovery.truncatedReasons.join(', ') : 'unknown';
    limitations.push(
      `Repository discovery was incomplete (${reasonText}); fingerprint confidence is capped at medium.`,
    );
  }

  if (symlinkEntriesIgnored > 0 || discovery.stats.symlinksSkipped > 0) {
    limitations.push(
      'Symbolic link entries were ignored during fingerprinting and did not contribute ecosystem evidence.',
    );
  }

  if (malformedEntriesIgnored > 0) {
    limitations.push(
      `Ignored ${malformedEntriesIgnored} malformed inventory ${malformedEntriesIgnored === 1 ? 'entry' : 'entries'} with invalid repository-relative paths.`,
    );
  }

  const unreadableCount = discovery.diagnostics.filter(
    (d) => d.code === 'UNREADABLE_DIRECTORY' || d.code === 'UNREADABLE_FILE',
  ).length;
  if (unreadableCount > 0) {
    limitations.push(
      `Discovery recorded ${unreadableCount} unreadable path ${unreadableCount === 1 ? 'diagnostic' : 'diagnostics'}; some ecosystem evidence may be missing.`,
    );
  }

  if (discovery.stats.diagnosticsSuppressed > 0) {
    limitations.push(
      `Discovery suppressed ${discovery.stats.diagnosticsSuppressed} additional ${discovery.stats.diagnosticsSuppressed === 1 ? 'diagnostic' : 'diagnostics'} due to the diagnostic limit; some limitations may not be listed.`,
    );
  }

  const detectedEcosystems = ecosystems
    .filter((summary) => summary.detected)
    .map((summary) => summary.ecosystem);

  const hasContainerSignals = signals.some((signal) => signal.ecosystem === 'docker');

  ambiguities.sort(compareOrdinal);
  limitations.sort(compareOrdinal);

  return {
    signals,
    ecosystems,
    detectedEcosystems,
    hasContainerSignals,
    discoveryIncomplete,
    truncatedReasons: [...discovery.truncatedReasons].sort(compareOrdinal),
    discoveryDiagnostics: [...discovery.diagnostics],
    ambiguities,
    limitations,
  };
}
