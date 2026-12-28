import type { ScanReport } from '../domain/index.js';

export type ReportFailureThreshold = 'error' | 'warning';

export interface ThresholdEvaluationResult {
  readonly threshold: ReportFailureThreshold;
  readonly exceeded: boolean;
  readonly matchingFindingCount: number;
  readonly exitCode: 0 | 1;
}

/**
 * Evaluates a canonical `ScanReport` against the effective failure threshold.
 *
 * Strictly evaluates finding **status** (`report.summary.errors` / `report.summary.warnings`),
 * never `severity` alone. Therefore, a `pass` finding with `severity: "error"` or a
 * `not_checked` finding with `severity: "warning"` does not fail the scan.
 */
export function evaluateFailureThreshold(
  report: ScanReport,
  threshold: ReportFailureThreshold,
): ThresholdEvaluationResult {
  const matchingFindingCount =
    threshold === 'warning'
      ? report.summary.errors + report.summary.warnings
      : report.summary.errors;
  const exceeded = matchingFindingCount > 0;

  return {
    threshold,
    exceeded,
    matchingFindingCount,
    exitCode: exceeded ? 1 : 0,
  };
}
