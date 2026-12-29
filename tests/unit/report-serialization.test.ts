import { describe, expect, it } from 'vitest';

import { createScanReport, type Finding, type ScanReport } from '../../src/core/domain/index.js';
import { ReportValidationError, serializeScanReport } from '../../src/core/reports/index.js';

function makeFinding(overrides: Partial<Finding> = {}): Finding {
  return {
    ruleId: 'ENV001',
    category: 'environment',
    status: 'error',
    severity: 'error',
    title: 'Missing environment variable in example file',
    message: 'DATABASE_URL is referenced in source code but missing from .env.example.',
    evidence: 'Referenced symbol DATABASE_URL absent from .env.example',
    file: 'src/db/client.ts',
    line: 12,
    recommendation: 'Add DATABASE_URL= to .env.example without a real secret value.',
    confidence: 'high',
    ...overrides,
  };
}

function makeReport(findings: readonly Finding[]): ScanReport {
  return createScanReport({
    tool: { name: 'InitScope', version: '0.0.0' },
    project: { name: 'acme-web-portal', commit: 'a1b2c3d', branch: 'main' },
    profiles: ['full-stack', 'node'],
    timestamp: '2026-12-26T16:00:00.000Z',
    ruleSetVersion: '0.1.0',
    findings,
  });
}

describe('serializeScanReport', () => {
  it('serializes a valid report with canonical key order and trailing newline', () => {
    const report = makeReport([makeFinding()]);
    const json = serializeScanReport(report);

    expect(json.endsWith('\n')).toBe(true);
    expect(json).toBe(
      `{
  "schemaVersion": "1.1",
  "tool": {
    "name": "InitScope",
    "version": "0.0.0"
  },
  "project": {
    "name": "acme-web-portal",
    "commit": "a1b2c3d",
    "branch": "main"
  },
  "source": {
    "kind": "local"
  },
  "profiles": [
    "node",
    "full-stack"
  ],
  "timestamp": "2026-12-26T16:00:00.000Z",
  "ruleSetVersion": "0.1.0",
  "summary": {
    "total": 1,
    "passed": 0,
    "warnings": 0,
    "errors": 1,
    "info": 0,
    "notApplicable": 0,
    "notChecked": 0
  },
  "findings": [
    {
      "ruleId": "ENV001",
      "category": "environment",
      "status": "error",
      "severity": "error",
      "title": "Missing environment variable in example file",
      "message": "DATABASE_URL is referenced in source code but missing from .env.example.",
      "evidence": "Referenced symbol DATABASE_URL absent from .env.example",
      "file": "src/db/client.ts",
      "line": 12,
      "recommendation": "Add DATABASE_URL= to .env.example without a real secret value.",
      "confidence": "high"
    }
  ]
}
`,
    );
  });

  it('produces identical output across repeated serializations and reordered input findings', () => {
    const firstFinding = makeFinding({ ruleId: 'ENV001', file: 'src/a.ts', line: 4 });
    const secondFinding = makeFinding({
      ruleId: 'DOC001',
      category: 'documentation',
      status: 'warning',
      severity: 'warning',
      file: 'README.md',
      line: 10,
      title: 'Missing documented npm script',
      message: 'README.md references "npm run deploy" which is not defined in package.json.',
      evidence: 'Script "deploy" absent from package.json scripts',
      recommendation: 'Update README.md or add the script to package.json.',
    });

    const reportA = makeReport([secondFinding, firstFinding, firstFinding]);
    const reportB = makeReport([firstFinding, secondFinding]);

    const jsonA1 = serializeScanReport(reportA);
    const jsonA2 = serializeScanReport(reportA);
    const jsonB = serializeScanReport(reportB);

    expect(jsonA1).toBe(jsonA2);
    expect(jsonA1).toBe(jsonB);
  });

  it('preserves distinct findings with the same ruleId on different files or lines and keeps summary consistent', () => {
    const f1 = makeFinding({ file: 'src/a.ts', line: 10 });
    const f2 = makeFinding({ file: 'src/a.ts', line: 20 });
    const f3 = makeFinding({ file: 'src/b.ts', line: 10 });

    const parsed = JSON.parse(serializeScanReport(makeReport([f3, f1, f2, f1]))) as ScanReport;
    expect(parsed.findings).toHaveLength(3);
    expect(parsed.summary.total).toBe(3);
    expect(parsed.summary.errors).toBe(3);
  });

  it('preserves schemaVersion 1.0 without adding source when re-serializing a legacy report', () => {
    const legacy = createScanReport({
      schemaVersion: '1.0',
      tool: { name: 'InitScope', version: '0.0.0' },
      project: { name: 'acme-web-portal' },
      profiles: ['node'],
      timestamp: '2026-12-26T16:00:00.000Z',
      ruleSetVersion: '0.1.0',
      findings: [],
    });
    const parsed = JSON.parse(serializeScanReport(legacy)) as Record<string, unknown>;
    expect(parsed['schemaVersion']).toBe('1.0');
    expect('source' in parsed).toBe(false);
  });

  it('throws ReportValidationError when attempting to serialize an invalid report', () => {
    const invalid = {
      ...makeReport([]),
      timestamp: 'not-a-timestamp',
    };

    expect(() => serializeScanReport(invalid)).toThrow(ReportValidationError);
  });
});
