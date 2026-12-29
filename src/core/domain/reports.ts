import { normalizeFindings, type Finding } from './findings.js';
import { normalizeProfiles, type ProfileId } from './types.js';

export const SUPPORTED_REPORT_SCHEMA_VERSIONS = ['1.0', '1.1'] as const;

export const REPORT_SCHEMA_VERSION = '1.1' as const;

export type ReportSchemaVersion = (typeof SUPPORTED_REPORT_SCHEMA_VERSIONS)[number];

/**
 * Semantic version of the implemented InitScope rule catalogue.
 * Deliberately versioned independently from `REPORT_SCHEMA_VERSION` and CLI `tool.version`.
 */
export const RULE_SET_VERSION = '0.1.0' as const;

export type RuleSetVersion = typeof RULE_SET_VERSION;

export interface ScanReportTool {
  readonly name: 'InitScope';
  readonly version: string;
}

export interface ScanReportProject {
  readonly name: string;
  readonly commit?: string;
  readonly branch?: string;
}

export interface LocalScanReportSource {
  readonly kind: 'local';
}

export interface GitHubScanReportSource {
  readonly kind: 'github';
  readonly repository: string;
  readonly repositoryUrl: string;
  readonly requestedRef: string;
  readonly resolvedCommit: string;
}

export type ScanReportSource = LocalScanReportSource | GitHubScanReportSource;

export interface ScanSummary {
  readonly total: number;
  readonly passed: number;
  readonly warnings: number;
  readonly errors: number;
  readonly info: number;
  readonly notApplicable: number;
  readonly notChecked: number;
}

export interface ScanReport {
  readonly schemaVersion: ReportSchemaVersion;
  readonly tool: ScanReportTool;
  readonly project: ScanReportProject;
  /** Source provenance descriptor (required in schema 1.1, absent in legacy schema 1.0). */
  readonly source?: ScanReportSource;
  readonly profiles: readonly ProfileId[];
  readonly timestamp: string;
  readonly ruleSetVersion: string;
  readonly summary: ScanSummary;
  readonly findings: readonly Finding[];
}

export interface CreateScanReportInput {
  readonly schemaVersion?: ReportSchemaVersion;
  readonly tool: ScanReportTool;
  readonly project: ScanReportProject;
  readonly source?: ScanReportSource;
  readonly profiles: readonly ProfileId[];
  readonly timestamp: string;
  readonly ruleSetVersion: string;
  readonly findings: readonly Finding[];
}

export function deriveScanSummary(findings: readonly Finding[]): ScanSummary {
  let passed = 0;
  let warnings = 0;
  let errors = 0;
  let info = 0;
  let notApplicable = 0;
  let notChecked = 0;

  for (const finding of findings) {
    switch (finding.status) {
      case 'pass':
        passed += 1;
        break;
      case 'warning':
        warnings += 1;
        break;
      case 'error':
        errors += 1;
        break;
      case 'info':
        info += 1;
        break;
      case 'not_applicable':
        notApplicable += 1;
        break;
      case 'not_checked':
        notChecked += 1;
        break;
    }
  }

  return {
    total: findings.length,
    passed,
    warnings,
    errors,
    info,
    notApplicable,
    notChecked,
  };
}

function toCanonicalSource(source: ScanReportSource): ScanReportSource {
  if (source.kind === 'github') {
    return {
      kind: 'github',
      repository: source.repository,
      repositoryUrl: source.repositoryUrl,
      requestedRef: source.requestedRef,
      resolvedCommit: source.resolvedCommit,
    };
  }
  return { kind: 'local' };
}

export function createScanReport(input: CreateScanReportInput): ScanReport {
  const schemaVersion = input.schemaVersion ?? REPORT_SCHEMA_VERSION;
  const findings = normalizeFindings(input.findings);
  const profiles = normalizeProfiles(input.profiles);
  const summary = deriveScanSummary(findings);

  const canonicalSource: ScanReportSource | undefined =
    schemaVersion === '1.0' ? undefined : toCanonicalSource(input.source ?? { kind: 'local' });

  return {
    schemaVersion,
    tool: {
      name: input.tool.name,
      version: input.tool.version,
    },
    project: {
      name: input.project.name,
      ...(input.project.commit !== undefined ? { commit: input.project.commit } : {}),
      ...(input.project.branch !== undefined ? { branch: input.project.branch } : {}),
    },
    ...(canonicalSource !== undefined ? { source: canonicalSource } : {}),
    profiles,
    timestamp: input.timestamp,
    ruleSetVersion: input.ruleSetVersion,
    summary,
    findings,
  };
}
