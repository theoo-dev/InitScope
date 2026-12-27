import type { FingerprintResult, ProjectClassification } from '../core/fingerprint/index.js';
import type {
  JavaGradleProjectMetadata,
  JavaMavenProjectMetadata,
  NodeProjectMetadata,
  PhpProjectMetadata,
} from './types.js';

export interface ClassificationMetadataSlice {
  readonly nodeProjects: readonly NodeProjectMetadata[];
  readonly phpProjects: readonly PhpProjectMetadata[];
  readonly mavenProjects: readonly JavaMavenProjectMetadata[];
  readonly gradleProjects: readonly JavaGradleProjectMetadata[];
}

export interface RefinedClassificationResult {
  readonly classification: ProjectClassification;
  readonly ambiguities: readonly string[];
}

const GRADLE_APP_PLUGINS = new Set([
  'application',
  'org.springframework.boot',
  'io.quarkus',
  'io.micronaut.application',
]);

const MAVEN_APP_PACKAGINGS = new Set(['war', 'ear']);

function detectManifestRole(
  singleEcosystem: 'node' | 'php' | 'java',
  metadata: ClassificationMetadataSlice,
): { readonly library: boolean; readonly application: boolean; readonly reasons: string[] } {
  let library = false;
  let application = false;
  const reasons: string[] = [];

  if (singleEcosystem === 'node') {
    for (const project of metadata.nodeProjects) {
      if (!project.valid) {
        continue;
      }
      const ep = project.entryPoints;
      const hasLibSurface =
        ep.hasExports || ep.types !== undefined || ep.main !== undefined || ep.module !== undefined;
      const hasBin = ep.binNames.length > 0;

      if (hasLibSurface) {
        library = true;
        reasons.push(
          `Node.js manifest "${project.sourcePath}" declares package entry-point metadata (exports/main/module/types).`,
        );
      }
      if (hasBin) {
        application = true;
        reasons.push(
          `Node.js manifest "${project.sourcePath}" declares executable bin entry-point(s).`,
        );
      }
    }
  } else if (singleEcosystem === 'php') {
    for (const project of metadata.phpProjects) {
      if (!project.valid || project.packageType === undefined) {
        continue;
      }
      const typeLower = project.packageType.toLowerCase();
      if (typeLower === 'library') {
        library = true;
        reasons.push(`Composer manifest "${project.sourcePath}" declares type "library".`);
      } else if (typeLower === 'project') {
        application = true;
        reasons.push(`Composer manifest "${project.sourcePath}" declares type "project".`);
      }
    }
  } else if (singleEcosystem === 'java') {
    for (const project of metadata.mavenProjects) {
      if (!project.valid || project.packaging === undefined) {
        continue;
      }
      if (MAVEN_APP_PACKAGINGS.has(project.packaging.toLowerCase())) {
        application = true;
        reasons.push(
          `Maven POM "${project.sourcePath}" declares application packaging "${project.packaging}".`,
        );
      }
    }
    for (const project of metadata.gradleProjects) {
      if (!project.valid) {
        continue;
      }
      if (project.plugins.includes('java-library')) {
        library = true;
        reasons.push(`Gradle build "${project.sourcePath}" applies the "java-library" plugin.`);
      }
      if (project.plugins.some((plugin) => GRADLE_APP_PLUGINS.has(plugin))) {
        application = true;
        reasons.push(`Gradle build "${project.sourcePath}" applies an application plugin.`);
      }
    }
  }

  return { library, application, reasons };
}

/**
 * Conservatively refines Phase 4's `projectClassification` using Phase 5 manifest metadata.
 * Never mutates the input `FingerprintResult` or invents certainty from ambiguous fields.
 */
export function refineProjectClassification(
  fingerprint: FingerprintResult,
  metadata: ClassificationMetadataSlice,
): RefinedClassificationResult {
  const base = fingerprint.projectClassification;
  const ambiguities: string[] = [];

  if (base.projectType === 'full-stack' || fingerprint.detectedEcosystems.length !== 1) {
    return { classification: base, ambiguities };
  }

  const single = fingerprint.detectedEcosystems[0];
  if (single === undefined) {
    return { classification: base, ambiguities };
  }

  const manifestRole = detectManifestRole(single, metadata);

  // If manifest provides both library and application evidence -> ambiguous unknown
  if (manifestRole.library && manifestRole.application) {
    const note =
      'Manifest metadata declares both library distribution and application indicators; project type left as unknown.';
    ambiguities.push(note);
    return {
      classification: {
        projectType: 'unknown',
        confidence: 'low',
        ambiguous: true,
        reasons: [...manifestRole.reasons, note],
      },
      ambiguities,
    };
  }

  // Conflict between Phase 4 inventory classification and Phase 5 manifest role
  if (
    (base.projectType === 'library' && manifestRole.application) ||
    (base.projectType === 'application' && manifestRole.library)
  ) {
    const note = `Phase 4 inventory classified project as "${base.projectType}", but parsed manifest metadata indicates "${manifestRole.library ? 'library' : 'application'}"; leaving classification ambiguous.`;
    ambiguities.push(note);
    return {
      classification: {
        projectType: 'unknown',
        confidence: 'low',
        ambiguous: true,
        reasons: [...base.reasons, ...manifestRole.reasons, note],
      },
      ambiguities,
    };
  }

  if (manifestRole.library) {
    return {
      classification: {
        projectType: 'library',
        confidence: fingerprint.discoveryIncomplete ? 'low' : 'medium',
        ambiguous: false,
        reasons: manifestRole.reasons,
      },
      ambiguities,
    };
  }

  if (manifestRole.application) {
    return {
      classification: {
        projectType: 'application',
        confidence: fingerprint.discoveryIncomplete ? 'low' : 'medium',
        ambiguous: false,
        reasons: manifestRole.reasons,
      },
      ambiguities,
    };
  }

  return { classification: base, ambiguities };
}
