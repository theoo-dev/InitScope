export {
  PROFILE_IDS,
  normalizeProfiles,
  type FileInventoryItem,
  type FingerprintSignal,
  type FingerprintSignalKind,
  type Profile,
  type ProfileId,
  type RepositoryIdentity,
  type ScanContext,
} from './types.js';

export {
  ACTIVE_RULE_NAMESPACES,
  FINDING_CATEGORIES,
  RESERVED_RULE_NAMESPACES,
  RULE_ID_PATTERN,
  RULE_NAMESPACE_BY_CATEGORY,
  isValidRuleId,
  type ActiveRuleNamespace,
  type FindingCategory,
  type ReservedRuleNamespace,
  type Rule,
  type RuleSupportLevel,
} from './rules.js';

export {
  FINDING_CONFIDENCE_LEVELS,
  FINDING_SEVERITIES,
  FINDING_STATUSES,
  compareFindings,
  deduplicateFindings,
  normalizeFindings,
  toCanonicalFinding,
  type Finding,
  type FindingConfidence,
  type FindingSeverity,
  type FindingStatus,
} from './findings.js';

export {
  REPORT_SCHEMA_VERSION,
  RULE_SET_VERSION,
  SUPPORTED_REPORT_SCHEMA_VERSIONS,
  createScanReport,
  deriveScanSummary,
  type CreateScanReportInput,
  type GitHubScanReportSource,
  type LocalScanReportSource,
  type ReportSchemaVersion,
  type RuleSetVersion,
  type ScanReport,
  type ScanReportProject,
  type ScanReportSource,
  type ScanReportTool,
  type ScanSummary,
} from './reports.js';
