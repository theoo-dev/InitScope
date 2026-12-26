import type { FindingSeverity } from './findings.js';
import type { ProfileId } from './types.js';

export const FINDING_CATEGORIES = [
  'fingerprinting',
  'environment',
  'documentation',
  'runtime',
  'configuration',
] as const;

export type FindingCategory = (typeof FINDING_CATEGORIES)[number];

export const ACTIVE_RULE_NAMESPACES = ['FPR', 'ENV', 'DOC', 'RNT', 'CFG'] as const;

export type ActiveRuleNamespace = (typeof ACTIVE_RULE_NAMESPACES)[number];

/**
 * Reserved namespace for deferred requirements (FR-009 Docker relationship checks).
 * Not valid in canonical v1.0 reports.
 */
export const RESERVED_RULE_NAMESPACES = ['DKR'] as const;

export type ReservedRuleNamespace = (typeof RESERVED_RULE_NAMESPACES)[number];

export const RULE_NAMESPACE_BY_CATEGORY: Readonly<Record<FindingCategory, ActiveRuleNamespace>> = {
  fingerprinting: 'FPR',
  environment: 'ENV',
  documentation: 'DOC',
  runtime: 'RNT',
  configuration: 'CFG',
};

export const RULE_ID_PATTERN = /^(FPR|ENV|DOC|RNT|CFG)(00[1-9]|0[1-9][0-9]|[1-9][0-9]{2})$/;

export function isValidRuleId(ruleId: string, category?: FindingCategory): boolean {
  if (!RULE_ID_PATTERN.test(ruleId)) {
    return false;
  }

  if (category !== undefined) {
    return ruleId.startsWith(RULE_NAMESPACE_BY_CATEGORY[category]);
  }

  return true;
}

export type RuleSupportLevel = 'stable' | 'heuristic';

export interface Rule {
  readonly id: string;
  readonly category: FindingCategory;
  readonly title: string;
  readonly description: string;
  readonly defaultSeverity: FindingSeverity;
  readonly applicableProfiles: readonly ProfileId[];
  readonly requiredInputs: readonly string[];
  readonly supportLevel: RuleSupportLevel;
}
