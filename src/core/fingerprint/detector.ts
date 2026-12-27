import path from 'node:path';

import type { DiscoveryResult } from '../discovery/index.js';
import type {
  FileInventoryItem,
  FindingConfidence,
  FingerprintSignalKind,
} from '../domain/index.js';
import { compareOrdinal, confidenceRank, formatEcosystemLabel, minConfidence } from './helpers.js';
import {
  PRIMARY_ECOSYSTEMS,
  type EcosystemEvidenceSummary,
  type EvidenceStrength,
  type FingerprintEcosystem,
  type FingerprintResult,
  type PrimaryEcosystem,
  type ProjectClassification,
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

const NODE_LIBRARY_MARKERS = new Set([
  '.npmignore',
  'api-extractor.json',
  'jsr.json',
  'jsr.jsonc',
  'rollup.config.js',
  'rollup.config.mjs',
  'rollup.config.cjs',
  'rollup.config.ts',
  'tsup.config.js',
  'tsup.config.mjs',
  'tsup.config.cjs',
  'tsup.config.ts',
  'unbuild.config.js',
  'unbuild.config.mjs',
  'unbuild.config.cjs',
  'unbuild.config.ts',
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

const GENERIC_DOC_VALUES: Readonly<Record<string, string>> = Object.assign(
  Object.create(null) as Record<string, string>,
  {
    readme: 'readme',
    'readme.md': 'readme',
    'readme.markdown': 'readme',
    'readme.txt': 'readme',
    'readme.rst': 'readme',
    contributing: 'contributing',
    'contributing.md': 'contributing',
    'contributing.markdown': 'contributing',
    'contributing.txt': 'contributing',
    'contributing.rst': 'contributing',
    'changelog.md': 'changelog',
    license: 'license',
    'license.md': 'license',
    'license.txt': 'license',
  },
);

const GENERIC_MANIFEST_FILES = new Set([
  'makefile',
  'gnumakefile',
  'justfile',
  'taskfile.yml',
  'taskfile.yaml',
  'cmakelists.txt',
  'cargo.toml',
  'pyproject.toml',
  'go.mod',
  'gemfile',
  'initscope.config.json',
]);

const GENERIC_CONFIG_FILES = new Set([
  '.gitignore',
  '.gitattributes',
  '.editorconfig',
  '.env.example',
  '.env.sample',
  '.env.template',
  '.prettierrc',
  '.prettierrc.json',
  '.prettierrc.yml',
  '.prettierrc.yaml',
  '.prettierrc.js',
  '.prettierrc.cjs',
  '.prettierrc.mjs',
  'prettier.config.js',
  'prettier.config.cjs',
  'prettier.config.mjs',
  'prettier.config.ts',
  'eslint.config.js',
  'eslint.config.mjs',
  'eslint.config.cjs',
  'eslint.config.ts',
  '.eslintrc',
  '.eslintrc.json',
  '.eslintrc.js',
  '.eslintrc.cjs',
  '.eslintrc.mjs',
  '.eslintrc.yml',
  '.eslintrc.yaml',
  'biome.json',
  'biome.jsonc',
]);

const DEPLOYMENT_CONFIG_FILES = new Set([
  'procfile',
  'vercel.json',
  'netlify.toml',
  'fly.toml',
  'render.yaml',
  'serverless.yml',
  'serverless.yaml',
  'app.yaml',
]);

const SHARED_WEB_ENTRY_PATHS = new Set(['index.html', 'public/index.html']);
const PHP_WEB_ENTRY_PATHS = new Set(['public/index.php']);

const COMMON_TOP_LEVEL_DIRECTORIES = new Set([
  'src',
  'app',
  'apps',
  'lib',
  'packages',
  'services',
  'tests',
  'test',
  'docs',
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

interface ClassificationState {
  readonly discoveryIncomplete: boolean;
  readonly composerDirs: ReadonlySet<string>;
  readonly nodeLockfilesByDir: Record<string, Set<string>>;
  readonly javaBuildToolsByDir: Record<string, Set<string>>;
  readonly nodeSourcePaths: string[];
  readonly phpSourcePaths: string[];
  readonly javaSourcePaths: string[];
  readonly workflowPaths: string[];
  readonly commonDirs: Record<string, string[]>;
  readonly libraryEcosystems: Set<PrimaryEcosystem>;
  readonly appEcosystems: Set<PrimaryEcosystem>;
  hasSharedAppMarker: boolean;
  readonly addSignal: (signal: RepositoryFingerprintSignal) => void;
}

function classifyNodeItem(
  state: ClassificationState,
  posixPath: string,
  baseLower: string,
  dirKey: string,
  extLower: string,
): void {
  const { discoveryIncomplete, addSignal } = state;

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
    addToStringSetMap(state.nodeLockfilesByDir, dirKey, lockValue);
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
    state.appEcosystems.add('node');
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
  } else if (NODE_LIBRARY_MARKERS.has(baseLower)) {
    state.libraryEcosystems.add('node');
    addSignal(
      createSignal({
        ecosystem: 'node',
        kind: 'build_file',
        value: `library-marker:${baseLower}`,
        source: posixPath,
        strength: 'weak',
        explanation: `Found package/library distribution marker (${baseLower}) at ${posixPath}.`,
        discoveryIncomplete,
        notes: 'Library packaging marker is weak evidence for ecosystem confirmation on its own.',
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
  } else if (NODE_SOURCE_EXTENSIONS.has(extLower) && !GENERIC_CONFIG_FILES.has(baseLower)) {
    state.nodeSourcePaths.push(posixPath);
  }
}

function classifyPhpItem(
  state: ClassificationState,
  posixPath: string,
  baseLower: string,
  dirKey: string,
  extLower: string,
): void {
  const { discoveryIncomplete, addSignal } = state;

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
    state.appEcosystems.add('php');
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
    state.appEcosystems.add('php');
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
    const hasCompanionComposer = state.composerDirs.has(dirKey);
    if (hasCompanionComposer) {
      state.appEcosystems.add('php');
    }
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
    state.phpSourcePaths.push(posixPath);
  }
}

function classifyJavaItem(
  state: ClassificationState,
  posixPath: string,
  lowerPath: string,
  baseLower: string,
  dirKey: string,
  extLower: string,
): void {
  const { discoveryIncomplete, addSignal } = state;

  if (baseLower === 'pom.xml') {
    addToStringSetMap(state.javaBuildToolsByDir, dirKey, 'maven');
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
    addToStringSetMap(state.javaBuildToolsByDir, dirKey, 'gradle');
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
  } else if (extLower === '.java') {
    state.javaSourcePaths.push(posixPath);
  }
}

function classifyGenericItem(
  state: ClassificationState,
  posixPath: string,
  lowerPath: string,
  baseLower: string,
): void {
  const { discoveryIncomplete, addSignal } = state;

  if (Object.hasOwn(GENERIC_DOC_VALUES, baseLower)) {
    const value = GENERIC_DOC_VALUES[baseLower] ?? 'documentation';
    addSignal(
      createSignal({
        ecosystem: 'generic',
        kind: 'documentation',
        value,
        source: posixPath,
        strength: 'weak',
        explanation: `Found repository documentation file at ${posixPath}.`,
        discoveryIncomplete,
      }),
    );
  } else if (GENERIC_MANIFEST_FILES.has(baseLower)) {
    addSignal(
      createSignal({
        ecosystem: 'generic',
        kind: 'manifest',
        value: baseLower,
        source: posixPath,
        strength: 'weak',
        explanation: `Found generic project manifest (${baseLower}) at ${posixPath}.`,
        discoveryIncomplete,
        notes: 'Generic project manifests do not confirm Node.js, PHP, or Java.',
      }),
    );
  } else if (GENERIC_CONFIG_FILES.has(baseLower)) {
    addSignal(
      createSignal({
        ecosystem: 'generic',
        kind: 'config_file',
        value: baseLower,
        source: posixPath,
        strength: 'weak',
        explanation: `Found repository configuration file at ${posixPath}.`,
        discoveryIncomplete,
      }),
    );
  } else if (DEPLOYMENT_CONFIG_FILES.has(baseLower)) {
    state.hasSharedAppMarker = true;
    addSignal(
      createSignal({
        ecosystem: 'generic',
        kind: 'config_file',
        value: `deployment:${baseLower}`,
        source: posixPath,
        strength: 'weak',
        explanation: `Found deployment configuration file (${baseLower}) at ${posixPath}.`,
        discoveryIncomplete,
      }),
    );
  }

  if (SHARED_WEB_ENTRY_PATHS.has(lowerPath)) {
    state.hasSharedAppMarker = true;
  } else if (PHP_WEB_ENTRY_PATHS.has(lowerPath)) {
    state.appEcosystems.add('php');
  }

  const workflowPrefix = '.github/workflows/';
  if (
    lowerPath.startsWith(workflowPrefix) &&
    !lowerPath.slice(workflowPrefix.length).includes('/') &&
    (lowerPath.endsWith('.yml') || lowerPath.endsWith('.yaml'))
  ) {
    state.workflowPaths.push(posixPath);
  }

  const slashIndex = posixPath.indexOf('/');
  if (slashIndex > 0) {
    const topDirLower = posixPath.slice(0, slashIndex).toLowerCase();
    if (COMMON_TOP_LEVEL_DIRECTORIES.has(topDirLower)) {
      let bucket = Object.hasOwn(state.commonDirs, topDirLower)
        ? state.commonDirs[topDirLower]
        : undefined;
      if (bucket === undefined) {
        bucket = [];
        state.commonDirs[topDirLower] = bucket;
      }
      bucket.push(posixPath);
    }
  }
}

function classifyProjectType(params: {
  ecosystems: readonly EcosystemEvidenceSummary[];
  detectedEcosystems: readonly PrimaryEcosystem[];
  hasLibraryMarker: boolean;
  hasAppMarker: boolean;
  ambiguities: string[];
}): ProjectClassification {
  const { ecosystems, detectedEcosystems, hasLibraryMarker, hasAppMarker, ambiguities } = params;

  if (detectedEcosystems.length >= 2) {
    let lowest: FindingConfidence = 'high';
    for (const eco of detectedEcosystems) {
      const summary = ecosystems.find((entry) => entry.ecosystem === eco);
      if (summary !== undefined) {
        lowest = minConfidence(lowest, summary.confidence);
      }
    }
    return {
      projectType: 'full-stack',
      confidence: lowest,
      ambiguous: false,
      reasons: [
        `Multiple primary ecosystems confirmed (${detectedEcosystems.map(formatEcosystemLabel).join(', ')}).`,
      ],
    };
  }

  const single = detectedEcosystems[0];
  if (single === undefined) {
    return {
      projectType: 'unknown',
      confidence: 'low',
      ambiguous: false,
      reasons: ['No primary ecosystem was confirmed; project type cannot be determined.'],
    };
  }

  if (hasLibraryMarker && hasAppMarker) {
    ambiguities.push(
      'Conflicting library packaging and deployable application indicators were observed; project type left as unknown.',
    );
    return {
      projectType: 'unknown',
      confidence: 'low',
      ambiguous: true,
      reasons: [
        'Both library packaging and deployable application indicators were observed.',
        'Manifest content inspection (deferred to Phase 5) is required to disambiguate.',
      ],
    };
  }

  if (hasLibraryMarker) {
    return {
      projectType: 'library',
      confidence: 'medium',
      ambiguous: false,
      reasons: [
        'Detected package/library distribution marker(s) without deployable application indicators.',
        'Manifest metadata confirmation (exports, main, bin, private, composer type) is deferred to Phase 5.',
      ],
    };
  }

  if (hasAppMarker) {
    return {
      projectType: 'application',
      confidence: 'medium',
      ambiguous: false,
      reasons: ['Detected deployable application indicator(s) without library packaging markers.'],
    };
  }

  return {
    projectType: 'unknown',
    confidence: 'low',
    ambiguous: false,
    reasons: [
      'Inventory alone cannot distinguish a reusable library from a deployable application without manifest metadata parsing (deferred to Phase 5).',
    ],
  };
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
  const state: ClassificationState = {
    discoveryIncomplete,
    composerDirs,
    nodeLockfilesByDir: Object.create(null) as Record<string, Set<string>>,
    javaBuildToolsByDir: Object.create(null) as Record<string, Set<string>>,
    nodeSourcePaths: [],
    phpSourcePaths: [],
    javaSourcePaths: [],
    workflowPaths: [],
    commonDirs: Object.create(null) as Record<string, string[]>,
    libraryEcosystems: new Set<PrimaryEcosystem>(),
    appEcosystems: new Set<PrimaryEcosystem>(),
    hasSharedAppMarker: false,
    addSignal: (signal) => {
      if (!signalsById.has(signal.id)) {
        signalsById.set(signal.id, signal);
      }
    },
  };

  for (const item of items) {
    const posixPath = item.path;
    const lowerPath = posixPath.toLowerCase();
    const baseLower = path.posix.basename(posixPath).toLowerCase();
    const dirKey = directoryKeyOf(posixPath);
    const extLower = path.posix.extname(baseLower);

    classifyNodeItem(state, posixPath, baseLower, dirKey, extLower);
    classifyPhpItem(state, posixPath, baseLower, dirKey, extLower);
    classifyJavaItem(state, posixPath, lowerPath, baseLower, dirKey, extLower);

    const dockerKind = classifyDockerFile(baseLower);
    if (dockerKind !== undefined) {
      state.hasSharedAppMarker = true;
      state.addSignal(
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

    classifyGenericItem(state, posixPath, lowerPath, baseLower);
  }

  for (const aggregated of [
    aggregateSourceFiles(
      'node',
      state.nodeSourcePaths,
      'JavaScript/TypeScript',
      discoveryIncomplete,
    ),
    aggregateSourceFiles('php', state.phpSourcePaths, 'PHP', discoveryIncomplete),
    aggregateSourceFiles('java', state.javaSourcePaths, 'Java', discoveryIncomplete),
  ]) {
    if (aggregated !== undefined) {
      state.addSignal(aggregated);
    }
  }

  if (state.workflowPaths.length > 0) {
    const sortedWorkflows = [...state.workflowPaths].sort(compareOrdinal);
    const firstWorkflow = sortedWorkflows[0];
    if (firstWorkflow !== undefined) {
      state.addSignal(
        createSignal({
          ecosystem: 'generic',
          kind: 'config_file',
          value: 'github-workflows',
          source: firstWorkflow,
          strength: 'weak',
          explanation: `Found ${sortedWorkflows.length} GitHub Actions workflow ${sortedWorkflows.length === 1 ? 'file' : 'files'} (first: ${firstWorkflow}).`,
          discoveryIncomplete,
        }),
      );
    }
  }

  for (const dirName of Object.keys(state.commonDirs).sort(compareOrdinal)) {
    const entries = state.commonDirs[dirName];
    if (entries === undefined || entries.length === 0) {
      continue;
    }
    const sortedEntries = [...entries].sort(compareOrdinal);
    const firstEntry = sortedEntries[0];
    if (firstEntry === undefined) {
      continue;
    }
    state.addSignal(
      createSignal({
        ecosystem: 'generic',
        kind: 'directory_structure',
        value: `directory:${dirName}`,
        source: firstEntry,
        strength: 'weak',
        explanation: `Observed top-level directory "${dirName}/" (${sortedEntries.length} ${sortedEntries.length === 1 ? 'file' : 'files'}).`,
        discoveryIncomplete,
        notes: 'Common directory names contribute weak generic evidence only.',
      }),
    );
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

  let nodeHasLockfileConflict = false;
  for (const dirKey of Object.keys(state.nodeLockfilesByDir).sort(compareOrdinal)) {
    const lockfiles = [...getOrEmptyStringSet(state.nodeLockfilesByDir, dirKey)].sort(
      compareOrdinal,
    );
    if (lockfiles.length > 1) {
      nodeHasLockfileConflict = true;
      ambiguities.push(
        `Multiple Node.js lockfiles detected in ${displayDirectory(dirKey)}: ${lockfiles.join(', ')}.`,
      );
    }
  }

  let javaHasBuildToolConflict = false;
  for (const dirKey of Object.keys(state.javaBuildToolsByDir).sort(compareOrdinal)) {
    const tools = [...getOrEmptyStringSet(state.javaBuildToolsByDir, dirKey)].sort(compareOrdinal);
    if (tools.includes('maven') && tools.includes('gradle')) {
      javaHasBuildToolConflict = true;
      ambiguities.push(
        `Both Maven and Gradle build files detected in ${displayDirectory(dirKey)}.`,
      );
    }
  }

  const ecosystems: EcosystemEvidenceSummary[] = PRIMARY_ECOSYSTEMS.map((ecosystem) => {
    const ecoSignals = signals.filter((signal) => signal.ecosystem === ecosystem);
    let strongSignalCount = 0;
    let moderateSignalCount = 0;
    let weakSignalCount = 0;
    const moderateKinds = new Set<FingerprintSignalKind>();
    let bestConfidence: FindingConfidence = 'low';
    const pathSet = new Set<string>();

    for (const signal of ecoSignals) {
      pathSet.add(signal.source);
      if (signal.strength === 'strong') {
        strongSignalCount += 1;
      } else if (signal.strength === 'moderate') {
        moderateSignalCount += 1;
        moderateKinds.add(signal.kind);
      } else {
        weakSignalCount += 1;
      }
      if (confidenceRank(signal.confidence) > confidenceRank(bestConfidence)) {
        bestConfidence = signal.confidence;
      }
    }

    const moderateCategoryCount = moderateKinds.size;
    const detected = strongSignalCount >= 1 || moderateCategoryCount >= 2;
    const hasConflict =
      (ecosystem === 'node' && nodeHasLockfileConflict) ||
      (ecosystem === 'java' && javaHasBuildToolConflict);

    const insufficient = !detected && (moderateSignalCount > 0 || weakSignalCount > 0);
    if (insufficient) {
      ambiguities.push(
        `Insufficient ${formatEcosystemLabel(ecosystem)} evidence to confirm ecosystem (${moderateSignalCount} moderate across ${moderateCategoryCount} ${moderateCategoryCount === 1 ? 'category' : 'categories'}, ${weakSignalCount} weak).`,
      );
    }

    const confidence: FindingConfidence =
      ecoSignals.length === 0
        ? 'low'
        : hasConflict
          ? minConfidence(bestConfidence, 'medium')
          : bestConfidence;

    return {
      ecosystem,
      detected,
      ambiguous: insufficient || (detected && hasConflict),
      confidence,
      strongSignalCount,
      moderateSignalCount,
      moderateCategoryCount,
      weakSignalCount,
      evidencePaths: [...pathSet].sort(compareOrdinal),
    };
  });

  const detectedEcosystems = ecosystems
    .filter((summary) => summary.detected)
    .map((summary) => summary.ecosystem);

  const sortedTruncatedReasons = [...discovery.truncatedReasons].sort(compareOrdinal);
  const singleDetected = detectedEcosystems.length === 1 ? detectedEcosystems[0] : undefined;
  const projectClassification = classifyProjectType({
    ecosystems,
    detectedEcosystems,
    hasLibraryMarker: singleDetected !== undefined && state.libraryEcosystems.has(singleDetected),
    hasAppMarker:
      state.hasSharedAppMarker ||
      (singleDetected !== undefined && state.appEcosystems.has(singleDetected)),
    ambiguities,
  });

  if (discoveryIncomplete) {
    const reasonText =
      sortedTruncatedReasons.length > 0 ? sortedTruncatedReasons.join(', ') : 'unknown';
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

  const hasContainerSignals = signals.some((signal) => signal.ecosystem === 'docker');

  ambiguities.sort(compareOrdinal);
  limitations.sort(compareOrdinal);

  return {
    signals,
    ecosystems,
    detectedEcosystems,
    projectClassification,
    hasContainerSignals,
    discoveryIncomplete,
    truncatedReasons: sortedTruncatedReasons,
    discoveryDiagnostics: [...discovery.diagnostics],
    ambiguities,
    limitations,
  };
}
