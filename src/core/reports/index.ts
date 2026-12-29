export {
  REPORT_SCHEMA_URL,
  ReportValidationError,
  loadReportSchema,
  validateScanReport,
  type ReportValidationIssue,
  type ReportValidationResult,
} from './validation.js';

export { serializeScanReport } from './serialization.js';

export {
  evaluateFailureThreshold,
  type ReportFailureThreshold,
  type ThresholdEvaluationResult,
} from './threshold.js';

export {
  renderTerminalReport,
  shouldUseTerminalColor,
  type RenderTerminalReportOptions,
  type TerminalColorEnvOptions,
} from './terminal.js';

export { formatHistoryProjectLabel, formatReportSourceSummary } from './terminal-format.js';

export {
  ReportOutputError,
  defaultReportOutputFs,
  writeJsonReportFile,
  type ReportOutputErrorCode,
  type ReportOutputErrorOptions,
  type ReportOutputFsAdapter,
  type ReportWriteHandle,
  type WriteJsonReportOptions,
  type WriteJsonReportResult,
} from './file-writer.js';
