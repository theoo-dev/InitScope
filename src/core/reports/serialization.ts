import { createScanReport, type ScanReport } from '../domain/index.js';
import { ReportValidationError, validateScanReport } from './validation.js';

export function serializeScanReport(report: ScanReport): string {
  const validation = validateScanReport(report);
  if (!validation.valid) {
    throw new ReportValidationError(validation.issues);
  }

  const canonical = createScanReport({
    schemaVersion: validation.report.schemaVersion,
    tool: validation.report.tool,
    project: validation.report.project,
    ...(validation.report.source !== undefined ? { source: validation.report.source } : {}),
    profiles: validation.report.profiles,
    timestamp: validation.report.timestamp,
    ruleSetVersion: validation.report.ruleSetVersion,
    findings: validation.report.findings,
  });

  return `${JSON.stringify(canonical, null, 2)}\n`;
}
