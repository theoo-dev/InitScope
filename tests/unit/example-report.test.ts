import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { FINDING_STATUSES, type ScanReport } from '../../src/core/domain/index.js';
import { serializeScanReport, validateScanReport } from '../../src/core/reports/index.js';

const EXAMPLE_REPORT_URL = new URL('../../examples/report.example.json', import.meta.url);

describe('examples/report.example.json', () => {
  const raw = readFileSync(EXAMPLE_REPORT_URL, 'utf8');
  const parsed: unknown = JSON.parse(raw);

  it('validates against schemas/report.schema.json and summary consistency checks', () => {
    const result = validateScanReport(parsed);
    expect(result.valid).toBe(true);
  });

  it('matches canonical serializeScanReport output byte-for-byte', () => {
    const report = parsed as ScanReport;
    expect(serializeScanReport(report)).toBe(raw.replaceAll('\r\n', '\n'));
  });

  it('demonstrates all six finding statuses with severity distinct from status', () => {
    const report = parsed as ScanReport;
    const statuses = new Set(report.findings.map((finding) => finding.status));
    for (const status of FINDING_STATUSES) {
      expect(statuses.has(status)).toBe(true);
    }

    const passedErrorSeverity = report.findings.find(
      (finding) => finding.status === 'pass' && finding.severity === 'error',
    );
    expect(passedErrorSeverity).toBeDefined();
  });

  it('contains no raw secrets, credentials, env assignments, or absolute local paths', () => {
    expect(raw).not.toMatch(/[A-Za-z]:\\\\/);
    expect(raw).not.toMatch(/\/Users\//);
    expect(raw).not.toMatch(/\/home\//);
    expect(raw).not.toMatch(/\b(PASSWORD|API_KEY|TOKEN|JWT_SECRET)\s*=\s*\S+/i);
    expect(raw).not.toMatch(/postgres(ql)?:\/\//i);

    const report = parsed as ScanReport;
    for (const finding of report.findings) {
      if (finding.file !== undefined) {
        expect(finding.file.startsWith('/')).toBe(false);
        expect(finding.file).not.toMatch(/^[A-Za-z]:/);
        expect(finding.file).not.toContain('\\');
      }
    }
  });
});
