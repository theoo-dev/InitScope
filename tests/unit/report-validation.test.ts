import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';

import { createScanReport, type Finding, type ScanReport } from '../../src/core/domain/index.js';
import { loadReportSchema, validateScanReport } from '../../src/core/reports/validation.js';

function makeValidReport(findings: readonly Finding[] = []): ScanReport {
  return createScanReport({
    tool: { name: 'InitScope', version: '0.0.0' },
    project: { name: 'acme-web-portal', commit: 'a1b2c3d', branch: 'main' },
    profiles: ['node', 'full-stack'],
    timestamp: '2026-12-26T16:00:00.000Z',
    ruleSetVersion: '0.1.0',
    findings,
  });
}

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

describe('loadReportSchema', () => {
  it('loads the Draft 2020-12 canonical report schema independently of cwd and returns a clone', () => {
    const originalCwd = process.cwd();
    try {
      process.chdir(tmpdir());
      const schema = loadReportSchema();
      expect(schema.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
      schema.$schema = 'mutated';
      expect(loadReportSchema().$schema).toBe('https://json-schema.org/draft/2020-12/schema');
    } finally {
      process.chdir(originalCwd);
    }
  });
});

describe('validateScanReport', () => {
  it('accepts a valid report with findings across multiple statuses', () => {
    const report = makeValidReport([
      makeFinding({ status: 'error', severity: 'error' }),
      makeFinding({
        ruleId: 'RNT001',
        category: 'runtime',
        status: 'pass',
        severity: 'error',
        file: '.nvmrc',
        line: 1,
      }),
      makeFinding({
        ruleId: 'ENV002',
        status: 'not_checked',
        severity: 'warning',
        file: 'src/config.ts',
        line: undefined,
        confidence: 'low',
      }),
    ]);

    const result = validateScanReport(report);
    expect(result.valid).toBe(true);
    if (result.valid) {
      expect(result.issues).toEqual([]);
      expect(result.report.schemaVersion).toBe('1.1');
      expect(result.report.source).toEqual({ kind: 'local' });
    }
  });

  it('remains backward compatible with legacy schema 1.0 reports without source and rejects invalid 1.0/1.1 combinations', () => {
    const legacyReport = createScanReport({
      schemaVersion: '1.0',
      tool: { name: 'InitScope', version: '0.0.0' },
      project: { name: 'acme-web-portal', commit: 'a1b2c3d', branch: 'main' },
      profiles: ['node'],
      timestamp: '2026-12-26T16:00:00.000Z',
      ruleSetVersion: '0.1.0',
      findings: [],
    });
    expect(legacyReport.schemaVersion).toBe('1.0');
    expect('source' in legacyReport).toBe(false);
    expect(validateScanReport(legacyReport).valid).toBe(true);

    // schema 1.0 must reject source
    expect(validateScanReport({ ...legacyReport, source: { kind: 'local' } }).valid).toBe(false);

    // schema 1.1 must require source
    const v11Base = makeValidReport();
    const { source: _omit, ...withoutSource } = v11Base;
    expect(validateScanReport(withoutSource).valid).toBe(false);

    // valid GitHub provenance
    const githubReport = createScanReport({
      tool: { name: 'InitScope', version: '0.0.0' },
      project: { name: 'demo', commit: 'a'.repeat(40), branch: 'main' },
      source: {
        kind: 'github',
        repository: 'octocat/demo',
        repositoryUrl: 'https://github.com/octocat/demo',
        requestedRef: 'main',
        resolvedCommit: 'a'.repeat(40),
      },
      profiles: ['node'],
      timestamp: '2026-12-29T10:00:00.000Z',
      ruleSetVersion: '0.1.0',
      findings: [],
    });
    expect(validateScanReport(githubReport).valid).toBe(true);

    // invalid GitHub provenance values
    expect(
      validateScanReport({
        ...githubReport,
        source: {
          ...githubReport.source,
          resolvedCommit: 'shortsha',
        },
      }).valid,
    ).toBe(false);
    expect(
      validateScanReport({
        ...githubReport,
        source: {
          ...githubReport.source,
          repositoryUrl: 'http://github.com/octocat/demo',
        },
      }).valid,
    ).toBe(false);
    expect(
      validateScanReport({
        ...githubReport,
        source: { kind: 'local', extra: true },
      }).valid,
    ).toBe(false);
    expect(
      validateScanReport({
        ...githubReport,
        source: {
          ...githubReport.source,
          repository: 'octocat/..',
          repositoryUrl: 'https://github.com/octocat/..',
        },
      }).valid,
    ).toBe(false);
    expect(
      validateScanReport({
        ...githubReport,
        source: {
          ...githubReport.source,
          repository: 'octocat/demo.git',
          repositoryUrl: 'https://github.com/octocat/demo.git',
        },
      }).valid,
    ).toBe(false);
    expect(
      validateScanReport({
        ...githubReport,
        source: {
          ...githubReport.source,
          repositoryUrl: 'https://github.com/other/repo',
        },
      }).valid,
    ).toBe(false);
  });

  it('rejects missing required top-level properties', () => {
    const report = makeValidReport() as unknown as Record<string, unknown>;
    const { timestamp: _omit, ...withoutTimestamp } = report;

    const result = validateScanReport(withoutTimestamp);
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.issues.some((issue) => issue.message.includes('timestamp'))).toBe(true);
    }
  });

  it('rejects unsupported status, severity, confidence, category, and deferred containerized profile', () => {
    const base = makeValidReport([makeFinding()]);

    const badStatus = {
      ...base,
      findings: [{ ...base.findings[0], status: 'failed' }],
    };
    const badSeverity = {
      ...base,
      findings: [{ ...base.findings[0], severity: 'critical' }],
    };
    const badConfidence = {
      ...base,
      findings: [{ ...base.findings[0], confidence: 'certain' }],
    };
    const badCategory = {
      ...base,
      findings: [{ ...base.findings[0], category: 'docker' }],
    };
    const deferredProfile = {
      ...base,
      profiles: ['node', 'containerized'],
    };

    for (const candidate of [badStatus, badSeverity, badConfidence, badCategory, deferredProfile]) {
      expect(validateScanReport(candidate).valid).toBe(false);
    }
  });

  it('rejects malformed rule IDs, reserved DKR namespace, and ruleId/category mismatches', () => {
    const base = makeValidReport([makeFinding()]);

    for (const badRuleId of ['DKR001', 'ENV000', 'ENV1', 'env001', 'UNKNOWN001']) {
      const candidate = {
        ...base,
        findings: [{ ...base.findings[0], ruleId: badRuleId }],
      };
      expect(validateScanReport(candidate).valid).toBe(false);
    }

    const mismatched = {
      ...base,
      findings: [{ ...base.findings[0], ruleId: 'ENV001', category: 'documentation' }],
    };
    expect(validateScanReport(mismatched).valid).toBe(false);
  });

  it('rejects duplicate findings via uniqueItems', () => {
    const finding = makeFinding();
    const base = makeValidReport([finding]);
    const withDuplicate = {
      ...base,
      summary: {
        ...base.summary,
        total: 2,
        errors: 2,
      },
      findings: [finding, { ...finding }],
    };
    expect(validateScanReport(withDuplicate).valid).toBe(false);
  });

  it('accepts SemVer 2.0.0 build metadata and rejects leading zeros', () => {
    const base = makeValidReport();
    expect(
      validateScanReport({
        ...base,
        ruleSetVersion: '1.0.0+build.42',
      }).valid,
    ).toBe(true);
    expect(
      validateScanReport({
        ...base,
        tool: { ...base.tool, version: '01.02.03' },
      }).valid,
    ).toBe(false);
  });

  it('rejects path traversal, path-like, drive-letter, null-byte, and whitespace-only values in project.name', () => {
    const base = makeValidReport();
    for (const badName of [
      '../repo',
      'foo/../bar',
      'foo/..',
      '..',
      '.',
      'foo/bar',
      './repo',
      'C:\\Users\\alice\\repo',
      '/home/alice/repo',
      '   ',
      'bad\0name',
    ]) {
      expect(
        validateScanReport({
          ...base,
          project: { ...base.project, name: badName },
        }).valid,
      ).toBe(false);
    }
  });

  it('accepts legitimate project.name values', () => {
    const base = makeValidReport();
    for (const validName of [
      'acme-web-portal',
      'inventory-management',
      'my.project',
      'frontend_v2',
    ]) {
      expect(
        validateScanReport({
          ...base,
          project: { ...base.project, name: validName },
        }).valid,
      ).toBe(true);
    }
  });

  it('rejects malformed timestamps', () => {
    const base = makeValidReport();

    for (const badTimestamp of ['2026-12-26', 'not-a-timestamp', '2026-13-99T00:00:00Z']) {
      const result = validateScanReport({ ...base, timestamp: badTimestamp });
      expect(result.valid).toBe(false);
    }
  });

  it('rejects invalid line numbers and line without file', () => {
    const base = makeValidReport([makeFinding()]);

    for (const badLine of [0, -1, 1.5, '12']) {
      const candidate = {
        ...base,
        findings: [{ ...base.findings[0], line: badLine }],
      };
      expect(validateScanReport(candidate).valid).toBe(false);
    }

    const [firstFinding] = base.findings;
    expect(firstFinding).toBeDefined();
    if (firstFinding === undefined) {
      return;
    }
    const { file: _omitFile, ...withoutFile } = firstFinding;
    const lineWithoutFile = {
      ...base,
      findings: [withoutFile],
    };
    expect(validateScanReport(lineWithoutFile).valid).toBe(false);
  });

  it('rejects absolute, non-canonical, backslash, null-byte, whitespace, and traversal paths in finding.file', () => {
    const base = makeValidReport([makeFinding()]);

    for (const badFile of [
      'C:\\Projects\\InitScope\\src\\index.ts',
      'C:/Projects/InitScope/src/index.ts',
      '/etc/passwd',
      'src\\db\\client.ts',
      '../secret.env',
      'src/../../outside.ts',
      './src/index.ts',
      'src/./index.ts',
      'src/.',
      'src//index.ts',
      'src/',
      '.',
      '   ',
      'src/a.ts\0b',
    ]) {
      const candidate = {
        ...base,
        findings: [{ ...base.findings[0], file: badFile }],
      };
      expect(validateScanReport(candidate).valid).toBe(false);
    }
  });

  it('rejects whitespace-only strings on branch and required finding text fields', () => {
    const base = makeValidReport([makeFinding()]);

    expect(
      validateScanReport({
        ...base,
        project: { ...base.project, branch: '   ' },
      }).valid,
    ).toBe(false);

    for (const field of ['title', 'message', 'evidence', 'recommendation'] as const) {
      expect(
        validateScanReport({
          ...base,
          findings: [{ ...base.findings[0], [field]: '   ' }],
        }).valid,
      ).toBe(false);
    }
  });

  it('rejects invalid nested objects and unknown properties (additionalProperties: false)', () => {
    const base = makeValidReport([makeFinding()]);

    const badTool = { ...base, tool: { name: 'OtherTool', version: '0.0.0' } };
    const extraRootProp = { ...base, unexpected: true };
    const extraProjectProp = { ...base, project: { ...base.project, rootPath: 'C:\\secret' } };
    const extraFindingProp = {
      ...base,
      findings: [{ ...base.findings[0], rawValue: 'secret' }],
    };

    for (const candidate of [badTool, extraRootProp, extraProjectProp, extraFindingProp]) {
      expect(validateScanReport(candidate).valid).toBe(false);
    }
  });

  it('rejects reports whose summary counts disagree with findings', () => {
    const base = makeValidReport([makeFinding({ status: 'error' })]);
    const tampered = {
      ...base,
      summary: {
        ...base.summary,
        errors: 0,
        passed: 1,
      },
    };

    const result = validateScanReport(tampered);
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.issues.some((issue) => issue.keyword === 'summaryConsistency')).toBe(true);
    }
  });
});
