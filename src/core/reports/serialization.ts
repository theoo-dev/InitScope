import { createScanReport, type ScanReport } from '../domain/index.js';
import { ReportValidationError, validateScanReport } from './validation.js';

export function serializeScanReport(report: ScanReport): string {
  const validation = validateScanReport(report);
  if (!validation.valid) {
    throw new ReportValidationError(validation.issues);
  }

  const canonical = createScanReport({
    tool: validation.report.tool,
    project: validation.report.project,
    profiles: validation.report.profiles,
    timestamp: validation.report.timestamp,
    ruleSetVersion: validation.report.ruleSetVersion,
    findings: validation.report.findings,
  });

  return `${JSON.stringify(canonical, null, 2)}\n`;
}
