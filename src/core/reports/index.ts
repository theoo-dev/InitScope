export {
  REPORT_SCHEMA_URL,
  ReportValidationError,
  loadReportSchema,
  validateScanReport,
  type ReportValidationIssue,
  type ReportValidationResult,
} from './validation.js';

export { serializeScanReport } from './serialization.js';
