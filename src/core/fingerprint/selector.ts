import { normalizeProfiles, type FindingConfidence } from '../domain/index.js';
import {
  compareOrdinal,
  formatEcosystemList,
  isPrimaryEcosystem,
  minConfidence,
} from './helpers.js';
import { isProfileId } from './profiles.js';
import type {
  ConcreteProfileId,
  FingerprintResult,
  PrimaryEcosystem,
  ProfileSelectionOptions,
  ProfileSelectionResult,
} from './types.js';

function toConcreteProfiles(profiles: readonly ConcreteProfileId[]): ConcreteProfileId[] {
  return normalizeProfiles(profiles).filter((id): id is ConcreteProfileId => id !== 'auto');
}

function confidenceForEcosystems(
  fingerprint: FingerprintResult,
  ecosystems: readonly PrimaryEcosystem[],
): FindingConfidence {
  let lowest: FindingConfidence = 'high';
  for (const eco of ecosystems) {
    const summary = fingerprint.ecosystems.find((entry) => entry.ecosystem === eco);
    if (summary !== undefined) {
      lowest = minConfidence(lowest, summary.confidence);
    }
  }
  return fingerprint.discoveryIncomplete ? minConfidence(lowest, 'medium') : lowest;
}

function appendConflictReasonIfAny(
  reasons: string[],
  fingerprint: FingerprintResult,
  ecosystems: readonly PrimaryEcosystem[],
): void {
  if (
    ecosystems.some(
      (eco) => fingerprint.ecosystems.find((entry) => entry.ecosystem === eco)?.ambiguous,
    )
  ) {
    reasons.push(
      'Conflicting package-manager or build-tool indicators reduced selection confidence.',
    );
  }
}

export function selectProfiles(
  fingerprint: FingerprintResult,
  options: ProfileSelectionOptions = {},
): ProfileSelectionResult {
  const requestedProfile = options.requestedProfile ?? 'auto';
  if (!isProfileId(requestedProfile)) {
    throw new RangeError(`Unsupported profile ID: ${JSON.stringify(requestedProfile)}.`);
  }

  const detected = [...fingerprint.detectedEcosystems];
  const ambiguities = [...fingerprint.ambiguities];
  const reasons: string[] = [];

  if (requestedProfile !== 'auto') {
    const explicitProfile: ConcreteProfileId = requestedProfile;
    reasons.push(`Profile "${explicitProfile}" was explicitly requested.`);

    if (detected.length > 0) {
      reasons.push(`Detected ecosystem evidence: ${formatEcosystemList(detected)}.`);
    } else {
      reasons.push('No primary ecosystem was confirmed from repository inventory.');
    }

    if (isPrimaryEcosystem(explicitProfile) && !detected.includes(explicitProfile)) {
      ambiguities.push(
        `Explicit profile "${explicitProfile}" was selected, but no confirmed ${explicitProfile} ecosystem evidence was detected.`,
      );
    } else if (explicitProfile === 'full-stack' && detected.length < 2) {
      ambiguities.push(
        `Explicit profile "full-stack" was selected, but fewer than two supported ecosystems were confirmed (${detected.length} detected).`,
      );
    } else if (explicitProfile === 'library') {
      reasons.push(
        'Honoring explicit "library" selection; manifest metadata confirmation (exports, main, bin, private, composer type) is deferred to Phase 5.',
      );
    }

    if (fingerprint.discoveryIncomplete) {
      reasons.push('Repository discovery was incomplete; detected evidence may be partial.');
    }

    const confidence: FindingConfidence = isPrimaryEcosystem(explicitProfile)
      ? detected.includes(explicitProfile)
        ? confidenceForEcosystems(fingerprint, [explicitProfile])
        : 'low'
      : explicitProfile === 'full-stack'
        ? detected.length >= 2
          ? confidenceForEcosystems(fingerprint, detected)
          : 'low'
        : fingerprint.discoveryIncomplete
          ? 'medium'
          : 'high';

    return {
      mode: 'explicit',
      requestedProfile,
      primaryProfile: explicitProfile,
      selectedProfiles: toConcreteProfiles([explicitProfile]),
      detectedEcosystems: detected,
      confidence,
      explanation: `Selected explicit profile "${explicitProfile}" without automatic override.`,
      reasons,
      ambiguities: [...new Set(ambiguities)].sort(compareOrdinal),
    };
  }

  // Automatic profile selection
  if (fingerprint.discoveryIncomplete) {
    reasons.push('Repository discovery was incomplete; selection confidence is capped at medium.');
  }

  if (detected.length === 0) {
    reasons.push('No supported ecosystem (Node.js, PHP, Java) reached confirmation threshold.');
    if (fingerprint.hasContainerSignals) {
      reasons.push(
        'Container files were observed as presence-only signals; the "containerized" profile is deferred (FR-009).',
      );
    }
    if (ambiguities.length > 0) {
      reasons.push('Weak or partial ecosystem evidence was recorded as ambiguous.');
    }

    return {
      mode: 'automatic',
      requestedProfile: 'auto',
      primaryProfile: 'generic',
      selectedProfiles: ['generic'],
      detectedEcosystems: [],
      confidence: 'low',
      explanation:
        'Selected fallback profile "generic" because no supported ecosystem was confirmed.',
      reasons,
      ambiguities: [...new Set(ambiguities)].sort(compareOrdinal),
    };
  }

  if (detected.length === 1) {
    const single = detected[0];
    if (single !== undefined) {
      const confidence = confidenceForEcosystems(fingerprint, [single]);
      reasons.push(`Confirmed single supported ecosystem: ${formatEcosystemList([single])}.`);
      appendConflictReasonIfAny(reasons, fingerprint, [single]);

      if (fingerprint.projectClassification.projectType === 'library') {
        const libConfidence = minConfidence(
          confidence,
          fingerprint.projectClassification.confidence,
        );
        reasons.push(...fingerprint.projectClassification.reasons);
        return {
          mode: 'automatic',
          requestedProfile: 'auto',
          primaryProfile: 'library',
          selectedProfiles: toConcreteProfiles([single, 'library']),
          detectedEcosystems: [single],
          confidence: libConfidence,
          explanation: `Automatically selected profile "library" alongside "${single}" based on inventory-only library packaging markers (manifest confirmation deferred to Phase 5).`,
          reasons,
          ambiguities: [...new Set(ambiguities)].sort(compareOrdinal),
        };
      }

      return {
        mode: 'automatic',
        requestedProfile: 'auto',
        primaryProfile: single,
        selectedProfiles: toConcreteProfiles([single]),
        detectedEcosystems: [single],
        confidence,
        explanation: `Automatically selected profile "${single}" based on confirmed ${formatEcosystemList([single])} evidence.`,
        reasons,
        ambiguities: [...new Set(ambiguities)].sort(compareOrdinal),
      };
    }
  }

  const confidence = confidenceForEcosystems(fingerprint, detected);
  reasons.push(
    `Confirmed multiple supported ecosystems (${formatEcosystemList(detected)}); applying "full-stack" alongside individual ecosystem profiles.`,
  );
  appendConflictReasonIfAny(reasons, fingerprint, detected);

  return {
    mode: 'automatic',
    requestedProfile: 'auto',
    primaryProfile: 'full-stack',
    selectedProfiles: toConcreteProfiles([...detected, 'full-stack']),
    detectedEcosystems: detected,
    confidence,
    explanation: `Automatically selected "full-stack" with ${formatEcosystemList(detected)} based on multi-ecosystem evidence.`,
    reasons,
    ambiguities: [...new Set(ambiguities)].sort(compareOrdinal),
  };
}
