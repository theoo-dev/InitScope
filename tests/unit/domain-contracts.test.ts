import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import {
  ACTIVE_RULE_NAMESPACES,
  FINDING_CATEGORIES,
  FINDING_CONFIDENCE_LEVELS,
  FINDING_SEVERITIES,
  FINDING_STATUSES,
  PROFILE_IDS,
  REPORT_SCHEMA_VERSION,
  RESERVED_RULE_NAMESPACES,
  RULE_ID_PATTERN,
  RULE_NAMESPACE_BY_CATEGORY,
  createScanReport,
  deduplicateFindings,
  deriveScanSummary,
  isValidRuleId,
  normalizeFindings,
  type FileInventoryItem,
  type Finding,
  type FingerprintSignal,
  type Profile,
  type RepositoryIdentity,
  type Rule,
  type ScanContext,
} from '../../src/core/domain/index.js';
import { validateScanReport } from '../../src/core/reports/index.js';

const REPORT_SCHEMA = JSON.parse(
  readFileSync(new URL('../../schemas/report.schema.json', import.meta.url), 'utf8'),
) as {
  $defs: {
    profileId: { enum: string[] };
    finding: {
      allOf: Array<{
        if: { required: string[]; properties: { category: { const: string } } };
        then: { properties: { ruleId: { type: string; pattern: string } } };
      }>;
      properties: {
        ruleId: { pattern: string };
        category: { enum: string[] };
        status: { enum: string[] };
        severity: { enum: string[] };
        confidence: { enum: string[] };
      };
    };
  };
};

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

describe('core domain constants and type contracts', () => {
  it('defines the approved finding statuses separately from severities and confidence levels', () => {
    expect(FINDING_STATUSES).toEqual([
      'pass',
      'warning',
      'error',
      'info',
      'not_applicable',
      'not_checked',
    ]);
    expect(FINDING_SEVERITIES).toEqual(['error', 'warning', 'info']);
    expect(FINDING_CONFIDENCE_LEVELS).toEqual(['high', 'medium', 'low']);
  });

  it('defines the approved initial profile IDs without deferred containerized profile', () => {
    expect(PROFILE_IDS).toEqual([
      'auto',
      'node',
      'php',
      'java',
      'full-stack',
      'library',
      'generic',
    ]);
    expect(PROFILE_IDS).not.toContain('containerized');
  });

  it('maps each initial category to its active rule namespace and reserves DKR', () => {
    expect(FINDING_CATEGORIES).toEqual([
      'fingerprinting',
      'environment',
      'documentation',
      'runtime',
      'configuration',
    ]);
    expect(ACTIVE_RULE_NAMESPACES).toEqual(['FPR', 'ENV', 'DOC', 'RNT', 'CFG']);
    expect(RESERVED_RULE_NAMESPACES).toEqual(['DKR']);
    expect(RULE_NAMESPACE_BY_CATEGORY).toEqual({
      fingerprinting: 'FPR',
      environment: 'ENV',
      documentation: 'DOC',
      runtime: 'RNT',
      configuration: 'CFG',
    });
  });

  it('validates active rule IDs and rejects malformed or reserved DKR rule IDs', () => {
    expect(isValidRuleId('FPR001')).toBe(true);
    expect(isValidRuleId('ENV001')).toBe(true);
    expect(isValidRuleId('DOC012')).toBe(true);
    expect(isValidRuleId('RNT100')).toBe(true);
    expect(isValidRuleId('CFG999')).toBe(true);

    expect(isValidRuleId('FPR001', 'fingerprinting')).toBe(true);
    expect(isValidRuleId('ENV001', 'environment')).toBe(true);
    expect(isValidRuleId('ENV001', 'documentation')).toBe(false);
    expect(isValidRuleId('DOC012', 'documentation')).toBe(true);
    expect(isValidRuleId('RNT100', 'runtime')).toBe(true);
    expect(isValidRuleId('CFG999', 'configuration')).toBe(true);

    expect(isValidRuleId('DKR001')).toBe(false);
    expect(isValidRuleId('ENV000')).toBe(false);
    expect(isValidRuleId('ENV1')).toBe(false);
    expect(isValidRuleId('ENV1000')).toBe(false);
    expect(isValidRuleId('env001')).toBe(false);
    expect(isValidRuleId('SEC001')).toBe(false);
    expect(isValidRuleId('')).toBe(false);
  });

  it('keeps domain enum constants in sync with schemas/report.schema.json', () => {
    expect([...PROFILE_IDS]).toEqual(REPORT_SCHEMA.$defs.profileId.enum);
    expect([...FINDING_CATEGORIES]).toEqual(REPORT_SCHEMA.$defs.finding.properties.category.enum);
    expect([...FINDING_STATUSES]).toEqual(REPORT_SCHEMA.$defs.finding.properties.status.enum);
    expect([...FINDING_SEVERITIES]).toEqual(REPORT_SCHEMA.$defs.finding.properties.severity.enum);
    expect([...FINDING_CONFIDENCE_LEVELS]).toEqual(
      REPORT_SCHEMA.$defs.finding.properties.confidence.enum,
    );
  });

  it('enforces required fields and readonly immutability at compile time', () => {
    const finding = makeFinding();
    // @ts-expect-error ruleId is readonly
    finding.ruleId = 'DOC001';
    // @ts-expect-error missing required fields on Finding
    const incompleteFinding: Finding = { ruleId: 'ENV001' };
    expect(incompleteFinding.ruleId).toBe('ENV001');
  });

  it('supports strongly typed ScanContext, Profile, Rule, RepositoryIdentity, FileInventoryItem, and FingerprintSignal', () => {
    const repository: RepositoryIdentity = {
      name: 'acme-web-portal',
      branch: 'main',
      commit: 'a1b2c3d',
    };
    const file: FileInventoryItem = {
      path: 'package.json',
      extension: '.json',
      sizeBytes: 512,
      isSymlink: false,
    };
    const signal: FingerprintSignal = {
      kind: 'manifest',
      value: 'package.json',
      source: 'package.json',
      confidence: 'high',
    };
    const profile: Profile = {
      id: 'node',
      name: 'Node.js',
      description: 'Node.js application or package checks',
      categories: ['fingerprinting', 'environment', 'documentation', 'runtime', 'configuration'],
    };
    const rule: Rule = {
      id: 'ENV001',
      category: 'environment',
      title: 'Undocumented environment variable',
      description: 'Compares referenced variable names against example env files.',
      defaultSeverity: 'error',
      applicableProfiles: ['node', 'full-stack'],
      requiredInputs: ['sourceEnvRefs', 'envExamples'],
      supportLevel: 'stable',
    };
    const context: ScanContext = {
      repository,
      files: [file],
      signals: [signal],
      selectedProfiles: ['node'],
      timestamp: '2026-12-26T16:00:00.000Z',
      toolVersion: '0.0.0',
      ruleSetVersion: '0.1.0',
    };

    expect(context.repository.name).toBe('acme-web-portal');
    expect(profile.id).toBe('node');
    expect(rule.id).toBe('ENV001');
    expect(REPORT_SCHEMA_VERSION).toBe('1.1');
  });

  it('keeps status and severity independent (e.g. pass with severity error)', () => {
    const passedHighImpact = makeFinding({
      status: 'pass',
      severity: 'error',
      title: 'Runtime version matches',
    });

    expect(passedHighImpact.status).toBe('pass');
    expect(passedHighImpact.severity).toBe('error');
  });
});

describe('rule-ID TypeScript and JSON Schema consistency', () => {
  function makeReportForFinding(finding: Finding) {
    return createScanReport({
      tool: { name: 'InitScope', version: '0.0.0' },
      project: { name: 'acme-web-portal' },
      profiles: ['node'],
      timestamp: '2026-12-26T16:00:00.000Z',
      ruleSetVersion: '0.1.0',
      findings: [finding],
    });
  }

  it('keeps RULE_ID_PATTERN and allOf category mappings in exact 1:1 parity with report.schema.json', () => {
    const schemaRuleIdPattern = REPORT_SCHEMA.$defs.finding.properties.ruleId.pattern;
    expect(RULE_ID_PATTERN.source).toBe(schemaRuleIdPattern);

    const allOf = REPORT_SCHEMA.$defs.finding.allOf;
    expect(allOf).toHaveLength(FINDING_CATEGORIES.length);
    expect(allOf).toHaveLength(ACTIVE_RULE_NAMESPACES.length);

    const schemaMappings = Object.fromEntries(
      allOf.map((entry) => [
        entry.if.properties.category.const,
        entry.then.properties.ruleId.pattern,
      ]),
    );

    for (const category of FINDING_CATEGORIES) {
      const expectedPrefix = RULE_NAMESPACE_BY_CATEGORY[category];
      expect(ACTIVE_RULE_NAMESPACES).toContain(expectedPrefix);
      expect(schemaMappings[category]).toBe(`^${expectedPrefix}`);
    }
  });

  it('accepts valid boundary rule IDs for every active namespace in both TypeScript and JSON Schema', () => {
    for (const category of FINDING_CATEGORIES) {
      const prefix = RULE_NAMESPACE_BY_CATEGORY[category];
      for (const num of ['001', '010', '999']) {
        const ruleId = `${prefix}${num}`;
        expect(isValidRuleId(ruleId)).toBe(true);
        expect(isValidRuleId(ruleId, category)).toBe(true);
        expect(
          validateScanReport(makeReportForFinding(makeFinding({ ruleId, category }))).valid,
        ).toBe(true);
      }
    }
  });

  it('rejects reserved DKR namespace in both TypeScript and JSON Schema across all active categories', () => {
    const schemaRegex = new RegExp(REPORT_SCHEMA.$defs.finding.properties.ruleId.pattern);

    for (const reserved of RESERVED_RULE_NAMESPACES) {
      for (const num of ['001', '999']) {
        const ruleId = `${reserved}${num}`;
        expect(isValidRuleId(ruleId)).toBe(false);
        expect(schemaRegex.test(ruleId)).toBe(false);
        for (const category of FINDING_CATEGORIES) {
          expect(isValidRuleId(ruleId, category)).toBe(false);
          expect(
            validateScanReport(makeReportForFinding(makeFinding({ ruleId, category }))).valid,
          ).toBe(false);
        }
      }
    }
  });

  it('rejects invalid numbering and formatting in both TypeScript and JSON Schema', () => {
    const invalidIds = [
      'ENV000',
      'ENV1',
      'ENV01',
      'ENV1000',
      'env001',
      'ENV-001',
      'EN001',
      'ENVA01',
      'SEC001',
      '',
    ];

    for (const ruleId of invalidIds) {
      expect(isValidRuleId(ruleId)).toBe(false);
      expect(
        validateScanReport(makeReportForFinding(makeFinding({ ruleId, category: 'environment' })))
          .valid,
      ).toBe(false);
    }
  });

  it('rejects every cross-category rule-ID mismatch in both TypeScript and JSON Schema', () => {
    for (const category of FINDING_CATEGORIES) {
      for (const otherCategory of FINDING_CATEGORIES) {
        if (category === otherCategory) {
          continue;
        }
        const mismatchedRuleId = `${RULE_NAMESPACE_BY_CATEGORY[otherCategory]}001`;
        expect(isValidRuleId(mismatchedRuleId, category)).toBe(false);
        expect(
          validateScanReport(
            makeReportForFinding(makeFinding({ ruleId: mismatchedRuleId, category })),
          ).valid,
        ).toBe(false);
      }
    }
  });
});

describe('deterministic ordering and duplicate handling', () => {
  it('orders findings deterministically regardless of input order', () => {
    const errorA = makeFinding({
      ruleId: 'ENV001',
      status: 'error',
      severity: 'error',
      file: 'src/a.ts',
      line: 5,
    });
    const errorB = makeFinding({
      ruleId: 'ENV001',
      status: 'error',
      severity: 'error',
      file: 'src/a.ts',
      line: 12,
    });
    const errorNoFile = makeFinding({
      ruleId: 'ENV001',
      status: 'error',
      severity: 'error',
      file: undefined,
      line: undefined,
    });
    const warning = makeFinding({
      ruleId: 'DOC001',
      category: 'documentation',
      status: 'warning',
      severity: 'warning',
      file: 'README.md',
      line: 10,
    });
    const info = makeFinding({
      ruleId: 'FPR001',
      category: 'fingerprinting',
      status: 'info',
      severity: 'info',
      file: 'package.json',
      line: 1,
    });
    const notChecked = makeFinding({
      ruleId: 'ENV002',
      status: 'not_checked',
      severity: 'warning',
      confidence: 'low',
    });
    const passed = makeFinding({
      ruleId: 'RNT001',
      category: 'runtime',
      status: 'pass',
      severity: 'error',
      file: '.nvmrc',
      line: 1,
    });
    const notApplicable = makeFinding({
      ruleId: 'CFG001',
      category: 'configuration',
      status: 'not_applicable',
      severity: 'info',
      file: undefined,
      line: undefined,
    });

    const first = normalizeFindings([
      notApplicable,
      passed,
      errorNoFile,
      warning,
      errorB,
      info,
      notChecked,
      errorA,
    ]);
    const second = normalizeFindings([
      info,
      errorB,
      notChecked,
      notApplicable,
      errorA,
      passed,
      errorNoFile,
      warning,
    ]);

    expect(first).toEqual([
      errorA,
      errorB,
      errorNoFile,
      warning,
      info,
      notChecked,
      passed,
      notApplicable,
    ]);
    expect(second).toEqual(first);
  });

  it('breaks ties by category when status, severity, and ruleId match', () => {
    const docFinding = makeFinding({ category: 'documentation' });
    const envFinding = makeFinding({ category: 'environment' });

    expect(normalizeFindings([envFinding, docFinding])).toEqual([docFinding, envFinding]);
    expect(normalizeFindings([docFinding, envFinding])).toEqual([docFinding, envFinding]);
  });

  it('collapses only genuinely identical duplicate findings while keeping same ruleId on different files/lines distinct', () => {
    const a = makeFinding({ file: 'src/a.ts', line: 10 });
    const exactDuplicate = makeFinding({ file: 'src/a.ts', line: 10 });
    const differentLine = makeFinding({ file: 'src/a.ts', line: 20 });
    const differentFile = makeFinding({ file: 'src/b.ts', line: 10 });
    const differentMessage = makeFinding({
      file: 'src/a.ts',
      line: 10,
      message: 'API_KEY is referenced in source code but missing from .env.example.',
    });

    const deduped = deduplicateFindings([
      a,
      exactDuplicate,
      differentLine,
      differentFile,
      differentMessage,
    ]);

    expect(deduped).toHaveLength(4);
    expect(deduped).toEqual([a, differentLine, differentFile, differentMessage]);
  });

  it('does not mutate the caller input array', () => {
    const input = [
      makeFinding({ status: 'pass', ruleId: 'RNT001' }),
      makeFinding({ status: 'error', ruleId: 'ENV001' }),
    ];
    const snapshot = [...input];

    normalizeFindings(input);

    expect(input).toEqual(snapshot);
  });

  it('derives accurate ScanSummary counts matching normalized findings', () => {
    const findings: Finding[] = [
      makeFinding({ status: 'pass' }),
      makeFinding({ status: 'pass', file: 'src/other.ts' }),
      makeFinding({ status: 'warning' }),
      makeFinding({ status: 'error' }),
      makeFinding({ status: 'info' }),
      makeFinding({ status: 'not_applicable' }),
      makeFinding({ status: 'not_checked' }),
    ];

    expect(deriveScanSummary(findings)).toEqual({
      total: 7,
      passed: 2,
      warnings: 1,
      errors: 1,
      info: 1,
      notApplicable: 1,
      notChecked: 1,
    });
  });

  it('createScanReport normalizes findings, deduplicates/orders profiles, and derives summary', () => {
    const duplicate = makeFinding({ status: 'error', file: 'src/a.ts', line: 3 });
    const warning = makeFinding({
      ruleId: 'DOC001',
      category: 'documentation',
      status: 'warning',
      severity: 'warning',
      file: 'README.md',
      line: 4,
    });

    const report = createScanReport({
      tool: { name: 'InitScope', version: '0.0.0' },
      project: { name: 'acme-web-portal', commit: 'a1b2c3d', branch: 'main' },
      profiles: ['full-stack', 'node', 'node'],
      timestamp: '2026-12-26T16:00:00.000Z',
      ruleSetVersion: '0.1.0',
      findings: [warning, duplicate, duplicate],
    });

    expect(report.schemaVersion).toBe('1.1');
    expect(report.source).toEqual({ kind: 'local' });
    expect(report.profiles).toEqual(['node', 'full-stack']);
    expect(report.findings).toEqual([duplicate, warning]);
    expect(report.summary).toEqual({
      total: 2,
      passed: 0,
      warnings: 1,
      errors: 1,
      info: 0,
      notApplicable: 0,
      notChecked: 0,
    });
  });
});
