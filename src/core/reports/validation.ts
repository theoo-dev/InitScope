import { Ajv2020, type ErrorObject, type ValidateFunction } from 'ajv/dist/2020.js';
import addFormatsModule from 'ajv-formats';

import { readRuntimeTextAsset } from '../../runtime/assets.js';
import { deriveScanSummary, type ScanReport, type ScanSummary } from '../domain/index.js';

export const REPORT_SCHEMA_URL = new URL('../../../schemas/report.schema.json', import.meta.url);

export interface ReportValidationIssue {
  readonly path: string;
  readonly message: string;
  readonly keyword: string;
}

export type ReportValidationResult =
  | {
      readonly valid: true;
      readonly report: ScanReport;
      readonly issues: readonly [];
    }
  | {
      readonly valid: false;
      readonly issues: readonly ReportValidationIssue[];
    };

export class ReportValidationError extends Error {
  public readonly issues: readonly ReportValidationIssue[];

  constructor(issues: readonly ReportValidationIssue[]) {
    const summary = issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ');
    super(`Invalid scan report: ${summary}`);
    this.name = 'ReportValidationError';
    this.issues = issues;
  }
}

let cachedSchema: Record<string, unknown> | undefined;
let cachedValidator: ValidateFunction<ScanReport> | undefined;

export function loadReportSchema(): Record<string, unknown> {
  if (cachedSchema === undefined) {
    const raw = readRuntimeTextAsset('schemas/report.schema.json', REPORT_SCHEMA_URL);
    cachedSchema = JSON.parse(raw) as Record<string, unknown>;
  }
  return structuredClone(cachedSchema);
}

type FormatsPlugin = (ajv: Ajv2020) => Ajv2020;

function resolveAddFormats(mod: unknown): FormatsPlugin {
  if (typeof mod === 'function') {
    return mod as FormatsPlugin;
  }
  if (typeof mod === 'object' && mod !== null && 'default' in mod) {
    const candidate = (mod as { default?: unknown }).default;
    if (typeof candidate === 'function') {
      return candidate as FormatsPlugin;
    }
  }
  throw new Error('Unable to load ajv-formats plugin function.');
}

function getValidator(): ValidateFunction<ScanReport> {
  if (cachedValidator === undefined) {
    const ajv = new Ajv2020({ allErrors: true, strict: true });
    const addFormats = resolveAddFormats(addFormatsModule);
    addFormats(ajv);
    cachedValidator = ajv.compile<ScanReport>(loadReportSchema());
  }
  return cachedValidator;
}

function mapAjvError(error: ErrorObject): ReportValidationIssue {
  const path = error.instancePath.length > 0 ? error.instancePath : '/';
  const message = error.message ?? 'failed schema validation';
  return {
    path,
    message,
    keyword: error.keyword,
  };
}

function findSummaryMismatchIssues(
  actual: ScanSummary,
  expected: ScanSummary,
): ReportValidationIssue[] {
  const keys: readonly (keyof ScanSummary)[] = [
    'total',
    'passed',
    'warnings',
    'errors',
    'info',
    'notApplicable',
    'notChecked',
  ];

  const issues: ReportValidationIssue[] = [];
  for (const key of keys) {
    if (actual[key] !== expected[key]) {
      issues.push({
        path: `/summary/${key}`,
        message: `expected ${expected[key]} based on findings, got ${actual[key]}`,
        keyword: 'summaryConsistency',
      });
    }
  }
  return issues;
}

export function validateScanReport(input: unknown): ReportValidationResult {
  const validate = getValidator();
  if (!validate(input)) {
    const errors = validate.errors ?? [];
    return {
      valid: false,
      issues: errors.map(mapAjvError),
    };
  }

  const expectedSummary = deriveScanSummary(input.findings);
  const summaryIssues = findSummaryMismatchIssues(input.summary, expectedSummary);
  if (summaryIssues.length > 0) {
    return {
      valid: false,
      issues: summaryIssues,
    };
  }

  if (
    input.source?.kind === 'github' &&
    input.source.repositoryUrl !== `https://github.com/${input.source.repository}`
  ) {
    return {
      valid: false,
      issues: [
        {
          path: '/source/repositoryUrl',
          message: `must equal "https://github.com/${input.source.repository}"`,
          keyword: 'sourceConsistency',
        },
      ],
    };
  }

  return {
    valid: true,
    report: input,
    issues: [],
  };
}
