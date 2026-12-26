import type { FindingCategory } from './rules.js';

export const FINDING_STATUSES = [
  'pass',
  'warning',
  'error',
  'info',
  'not_applicable',
  'not_checked',
] as const;

export type FindingStatus = (typeof FINDING_STATUSES)[number];

export const FINDING_SEVERITIES = ['error', 'warning', 'info'] as const;

export type FindingSeverity = (typeof FINDING_SEVERITIES)[number];

export const FINDING_CONFIDENCE_LEVELS = ['high', 'medium', 'low'] as const;

export type FindingConfidence = (typeof FINDING_CONFIDENCE_LEVELS)[number];

export interface Finding {
  readonly ruleId: string;
  readonly category: FindingCategory;
  readonly status: FindingStatus;
  readonly severity: FindingSeverity;
  readonly title: string;
  readonly message: string;
  readonly evidence: string;
  readonly file?: string;
  readonly line?: number;
  readonly recommendation: string;
  readonly confidence?: FindingConfidence;
}

const STATUS_ORDER: Readonly<Record<FindingStatus, number>> = {
  error: 0,
  warning: 1,
  info: 2,
  not_checked: 3,
  pass: 4,
  not_applicable: 5,
};

const SEVERITY_ORDER: Readonly<Record<FindingSeverity, number>> = {
  error: 0,
  warning: 1,
  info: 2,
};

const CONFIDENCE_ORDER: Readonly<Record<FindingConfidence, number>> = {
  high: 0,
  medium: 1,
  low: 2,
};

function compareOrdinal(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
}

function compareOptionalString(a: string | undefined, b: string | undefined): number {
  if (a === b) {
    return 0;
  }
  if (a === undefined) {
    return 1;
  }
  if (b === undefined) {
    return -1;
  }
  return compareOrdinal(a, b);
}

function compareOptionalNumber(a: number | undefined, b: number | undefined): number {
  if (a === b) {
    return 0;
  }
  if (a === undefined) {
    return 1;
  }
  if (b === undefined) {
    return -1;
  }
  return a - b;
}

function compareOptionalConfidence(
  a: FindingConfidence | undefined,
  b: FindingConfidence | undefined,
): number {
  if (a === b) {
    return 0;
  }
  if (a === undefined) {
    return 1;
  }
  if (b === undefined) {
    return -1;
  }
  return CONFIDENCE_ORDER[a] - CONFIDENCE_ORDER[b];
}

export function compareFindings(a: Finding, b: Finding): number {
  const statusDiff = STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
  if (statusDiff !== 0) {
    return statusDiff;
  }

  const severityDiff = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
  if (severityDiff !== 0) {
    return severityDiff;
  }

  const ruleDiff = compareOrdinal(a.ruleId, b.ruleId);
  if (ruleDiff !== 0) {
    return ruleDiff;
  }

  const categoryDiff = compareOrdinal(a.category, b.category);
  if (categoryDiff !== 0) {
    return categoryDiff;
  }

  const fileDiff = compareOptionalString(a.file, b.file);
  if (fileDiff !== 0) {
    return fileDiff;
  }

  const lineDiff = compareOptionalNumber(a.line, b.line);
  if (lineDiff !== 0) {
    return lineDiff;
  }

  const titleDiff = compareOrdinal(a.title, b.title);
  if (titleDiff !== 0) {
    return titleDiff;
  }

  const messageDiff = compareOrdinal(a.message, b.message);
  if (messageDiff !== 0) {
    return messageDiff;
  }

  const evidenceDiff = compareOrdinal(a.evidence, b.evidence);
  if (evidenceDiff !== 0) {
    return evidenceDiff;
  }

  const recommendationDiff = compareOrdinal(a.recommendation, b.recommendation);
  if (recommendationDiff !== 0) {
    return recommendationDiff;
  }

  return compareOptionalConfidence(a.confidence, b.confidence);
}

function getFindingIdentityKey(finding: Finding): string {
  return JSON.stringify([
    finding.ruleId,
    finding.category,
    finding.status,
    finding.severity,
    finding.file ?? null,
    finding.line ?? null,
    finding.title,
    finding.message,
    finding.evidence,
    finding.recommendation,
    finding.confidence ?? null,
  ]);
}

export function toCanonicalFinding(finding: Finding): Finding {
  return {
    ruleId: finding.ruleId,
    category: finding.category,
    status: finding.status,
    severity: finding.severity,
    title: finding.title,
    message: finding.message,
    evidence: finding.evidence,
    ...(finding.file !== undefined ? { file: finding.file } : {}),
    ...(finding.line !== undefined ? { line: finding.line } : {}),
    recommendation: finding.recommendation,
    ...(finding.confidence !== undefined ? { confidence: finding.confidence } : {}),
  };
}

export function deduplicateFindings(findings: readonly Finding[]): Finding[] {
  const seen = new Set<string>();
  const unique: Finding[] = [];

  for (const finding of findings) {
    const key = getFindingIdentityKey(finding);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    unique.push(toCanonicalFinding(finding));
  }

  return unique;
}

export function normalizeFindings(findings: readonly Finding[]): Finding[] {
  return deduplicateFindings(findings).sort(compareFindings);
}
