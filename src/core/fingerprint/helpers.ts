import type { FindingConfidence } from '../domain/index.js';
import { PRIMARY_ECOSYSTEMS, type PrimaryEcosystem } from './types.js';

export function compareOrdinal(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
}

export function confidenceRank(confidence: FindingConfidence): number {
  switch (confidence) {
    case 'high':
      return 3;
    case 'medium':
      return 2;
    case 'low':
      return 1;
  }
}

export function minConfidence(a: FindingConfidence, b: FindingConfidence): FindingConfidence {
  return confidenceRank(a) <= confidenceRank(b) ? a : b;
}

export function isPrimaryEcosystem(value: string): value is PrimaryEcosystem {
  return (PRIMARY_ECOSYSTEMS as readonly string[]).includes(value);
}

export function formatEcosystemLabel(ecosystem: PrimaryEcosystem): string {
  switch (ecosystem) {
    case 'node':
      return 'Node.js';
    case 'php':
      return 'PHP';
    case 'java':
      return 'Java';
  }
}

export function formatEcosystemList(ecosystems: readonly PrimaryEcosystem[]): string {
  return ecosystems.map(formatEcosystemLabel).join(', ');
}
