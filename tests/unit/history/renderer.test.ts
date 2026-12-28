import { describe, expect, it } from 'vitest';

import {
  RULE_SET_VERSION,
  createScanReport,
  renderHistoryList,
  type ListHistoryResult,
} from '../../../src/index.js';

function stripAnsi(value: string): string {
  return value
    .replaceAll('\u001b[0m', '')
    .replaceAll('\u001b[1m', '')
    .replaceAll('\u001b[2m', '')
    .replaceAll('\u001b[31m', '')
    .replaceAll('\u001b[32m', '')
    .replaceAll('\u001b[33m', '')
    .replaceAll('\u001b[36m', '')
    .replaceAll('\u001b[90m', '');
}

function makeSampleList(): ListHistoryResult {
  return {
    entries: [
      {
        id: '20261228T133639000Z_550e8400-e29b-41d4-a716-446655440000',
        report: createScanReport({
          tool: { name: 'InitScope', version: '0.0.0' },
          project: { name: 'acme-very-long-frontend-portal' },
          profiles: ['node', 'full-stack'],
          timestamp: '2026-12-28T13:36:39.000Z',
          ruleSetVersion: RULE_SET_VERSION,
          findings: [
            {
              ruleId: 'ENV001',
              category: 'environment',
              status: 'warning',
              severity: 'warning',
              title: 'Missing var',
              message: 'Missing var.',
              evidence: 'ref=API_URL',
              recommendation: 'Add it.',
            },
            {
              ruleId: 'CFG001',
              category: 'configuration',
              status: 'error',
              severity: 'error',
              title: 'Conflict',
              message: 'Conflict.',
              evidence: 'conflict=true',
              recommendation: 'Fix it.',
            },
          ],
        }),
      },
    ],
    totalValidCount: 3,
    skippedCount: 0,
    diagnostics: [],
    diagnosticsSuppressed: 0,
  };
}

describe('renderHistoryList', () => {
  it('renders a friendly empty message without ANSI codes', () => {
    const empty: ListHistoryResult = {
      entries: [],
      totalValidCount: 0,
      skippedCount: 0,
      diagnostics: [],
      diagnosticsSuppressed: 0,
    };

    const output = renderHistoryList(empty, { color: false, width: 80 });
    expect(output).toContain('Local Scan History');
    expect(output).toContain('No local scan history found.');
    expect(output).not.toContain('\u001b[');
  });

  it.each([40, 60, 80, 100])(
    'renders compact entries cleanly at width %d with and without ANSI color',
    (width) => {
      const sample = makeSampleList();
      const plain = renderHistoryList(sample, { color: false, width });
      const colored = renderHistoryList(sample, { color: true, width });

      expect(plain).not.toContain('\u001b[');
      expect(colored).toContain('\u001b[');
      expect(stripAnsi(colored)).toBe(plain);

      const normalized = plain.replace(/\s+/g, ' ');
      expect(normalized).toContain('showing 1 of 3');
      expect(plain).toContain('550e8400');
      expect(plain).toContain('2026-12-28T13:36:39.000Z');
      if (width >= 80) {
        const plainLines = plain.split('\n');
        const headerLine = plainLines[2] ?? '';
        const rows = plain.trimEnd().split('\n').slice(4);
        const colStart = headerLine.indexOf('Project');
        const colEnd = headerLine.indexOf('Profiles');
        const projectText = rows.map((row) => row.slice(colStart, colEnd).trim()).join('');
        expect(projectText).toBe('acme-very-long-frontend-portal');
      } else {
        expect(plain.replace(/\s+/g, '')).toContain('acme-very-long-frontend-portal');
      }
      expect(plain).toContain('full-stack');
      expect(plain).toContain('1');

      for (const line of plain.split('\n')) {
        expect(line.length).toBeLessThanOrEqual(width);
      }
    },
  );

  it('adapts table column widths for RFC 3339 offset timestamps and large counts without overflow', () => {
    const sample = makeSampleList();
    const first = sample.entries[0];
    if (first === undefined) {
      expect.unreachable('Expected sample entry');
    }
    const offsetTimestamp = '2026-12-28T13:36:39.000+05:30';
    const adapted: ListHistoryResult = {
      ...sample,
      entries: [
        {
          id: first.id,
          report: {
            ...first.report,
            timestamp: offsetTimestamp,
            summary: {
              ...first.report.summary,
              errors: 1234,
              warnings: 12345,
            },
          },
        },
      ],
    };

    for (const width of [80, 100]) {
      const output = renderHistoryList(adapted, { color: false, width });
      expect(output).toContain(offsetTimestamp);
      expect(output).toContain('1234');
      expect(output).toContain('12345');
      for (const line of output.split('\n')) {
        expect(line.length).toBeLessThanOrEqual(width);
      }
    }
  });
});
