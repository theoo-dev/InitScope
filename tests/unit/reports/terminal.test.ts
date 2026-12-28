import { describe, expect, it } from 'vitest';

import {
  RULE_SET_VERSION,
  createScanReport,
  renderTerminalReport,
  shouldUseTerminalColor,
  type Finding,
} from '../../../src/index.js';

function makeBaseReport(findings: readonly Finding[]) {
  return createScanReport({
    tool: { name: 'InitScope', version: '0.0.0' },
    project: {
      name: 'demo-repo',
      branch: 'main',
      commit: '0123456789abcdef0123456789abcdef01234567',
    },
    profiles: ['node'],
    timestamp: '2026-12-28T13:00:00.000Z',
    ruleSetVersion: RULE_SET_VERSION,
    findings,
  });
}

describe('shouldUseTerminalColor', () => {
  it('enables color only for interactive TTY when NO_COLOR is unset and TERM is not dumb', () => {
    expect(shouldUseTerminalColor({ isTTY: true, env: {} })).toBe(true);
    expect(shouldUseTerminalColor({ isTTY: true, env: { NO_COLOR: '' } })).toBe(true);
    expect(shouldUseTerminalColor({ isTTY: true, env: { NO_COLOR: '1' } })).toBe(false);
    expect(shouldUseTerminalColor({ isTTY: true, env: { TERM: 'dumb' } })).toBe(false);
    expect(shouldUseTerminalColor({ isTTY: false, env: {} })).toBe(false);
    expect(shouldUseTerminalColor({ env: {} })).toBe(false);
  });
});

describe('renderTerminalReport', () => {
  it('renders a clear summary when no findings are reported without ANSI codes', () => {
    const output = renderTerminalReport(makeBaseReport([]), { color: false, width: 80 });

    expect(output).toContain('InitScope v0.0.0');
    expect(output).toContain('demo-repo');
    expect(output).toContain('branch: main');
    expect(output).toContain('commit: 0123456789ab');
    expect(output).toContain('node');
    expect(output).toContain(`rule-set ${RULE_SET_VERSION}`);
    expect(output).toContain('Total: 0');
    expect(output).toContain('No findings reported.');
    expect(output).not.toContain('\u001b[');
  });

  it('renders error, warning, info, not_checked, pass, and not_applicable groups with all details', () => {
    const findings: Finding[] = [
      {
        ruleId: 'ENV001',
        category: 'environment',
        status: 'error',
        severity: 'error',
        title: 'Critical variable missing',
        message: 'DATABASE_URL is referenced but undocumented.',
        evidence: 'ref=DATABASE_URL',
        file: 'src/db.ts',
        line: 12,
        recommendation: 'Add DATABASE_URL to .env.example.',
        confidence: 'high',
      },
      {
        ruleId: 'DOC001',
        category: 'documentation',
        status: 'warning',
        severity: 'warning',
        title: 'Documented script missing',
        message: 'npm run deploy is missing from package.json.',
        evidence: 'runner=npm; script=deploy',
        file: 'README.md',
        line: 5,
        recommendation: 'Add deploy script or update README.md.',
        confidence: 'high',
      },
      {
        ruleId: 'ENV002',
        category: 'environment',
        status: 'info',
        severity: 'info',
        title: 'Unused example variable',
        message: 'LEGACY_FLAG appears unused.',
        evidence: 'var=LEGACY_FLAG',
        file: '.env.example',
        line: 3,
        recommendation: 'Remove if unused.',
        confidence: 'low',
      },
      {
        ruleId: 'ENV003',
        category: 'environment',
        status: 'not_checked',
        severity: 'info',
        title: 'Dynamic env lookup',
        message: 'Dynamic lookup cannot be checked statically.',
        evidence: 'pattern=process.env[<dynamic>]',
        file: 'src/env.ts',
        line: 9,
        recommendation: 'Document dynamic keys manually.',
        confidence: 'medium',
      },
      {
        ruleId: 'CFG001',
        category: 'configuration',
        status: 'pass',
        severity: 'error',
        title: 'Package manager aligned',
        message: 'Lockfile matches packageManager.',
        evidence: 'pm=npm',
        recommendation: 'No action needed.',
      },
      {
        ruleId: 'RNT002',
        category: 'runtime',
        status: 'not_applicable',
        severity: 'info',
        title: 'PHP not present',
        message: 'No PHP manifest found.',
        evidence: 'ecosystem=php',
        recommendation: 'No action needed.',
      },
    ];

    const report = makeBaseReport(findings);
    const plain = renderTerminalReport(report, { color: false, width: 90 });

    expect(plain).toContain('Errors (1)');
    expect(plain).toContain('Warnings (1)');
    expect(plain).toContain('Informational (1)');
    expect(plain).toContain('Not Checked (1)');
    expect(plain).toContain('Passed (1)');
    expect(plain).toContain('Not Applicable (1)');
    expect(plain).toContain('Location: src/db.ts:12');
    expect(plain).toContain('Confidence: high');
    expect(plain).toContain('Evidence: ref=DATABASE_URL');
    expect(plain).toContain('Recommendation: Add DATABASE_URL to .env.example.');
    expect(plain).not.toContain('\u001b[');

    const colored = renderTerminalReport(report, { color: true, width: 90 });
    expect(colored).toContain('\u001b[');
  });

  it('wraps long paths and messages cleanly at narrow console widths without overflow', () => {
    const longPath =
      'packages/very-long-workspace-folder-name/services/authentication/src/configuration/environment.ts';
    const longMsg =
      'This is an intentionally long diagnostic message describing a configuration mismatch across multiple repository files without overflowing narrow terminals.';

    const report = makeBaseReport([
      {
        ruleId: 'CFG001',
        category: 'configuration',
        status: 'warning',
        severity: 'warning',
        title: 'Package manager mismatch detected across workspace configuration',
        message: longMsg,
        evidence: 'lockfile=pnpm-lock.yaml; packageManager=npm@10.0.0',
        file: longPath,
        line: 42,
        recommendation: 'Align packageManager and lockfile across the repository.',
        confidence: 'high',
      },
    ]);

    const output = renderTerminalReport(report, { color: false, width: 40 });
    for (const line of output.split('\n')) {
      expect(line.length).toBeLessThanOrEqual(40);
    }
    expect(output).toContain('Location:');
    expect(output).toContain(':42');
  });

  it('uses report.summary directly without recalculating summary counters', () => {
    const base = makeBaseReport([]);
    const overridden = {
      ...base,
      summary: {
        total: 7,
        passed: 2,
        warnings: 3,
        errors: 1,
        info: 1,
        notApplicable: 0,
        notChecked: 0,
      },
    };

    const output = renderTerminalReport(overridden, { color: false, width: 100 });
    expect(output).toContain('Total: 7');
    expect(output).toContain('Errors: 1');
    expect(output).toContain('Warnings: 3');
  });

  it('wraps ANSI-colored lines and long not_checked headers cleanly at width 40', () => {
    const stripAnsi = (value: string) =>
      value
        .replaceAll('\u001b[0m', '')
        .replaceAll('\u001b[1m', '')
        .replaceAll('\u001b[2m', '')
        .replaceAll('\u001b[31m', '')
        .replaceAll('\u001b[32m', '')
        .replaceAll('\u001b[33m', '')
        .replaceAll('\u001b[36m', '')
        .replaceAll('\u001b[90m', '');

    const report = makeBaseReport([
      {
        ruleId: 'ENV003',
        category: 'environment',
        status: 'not_checked',
        severity: 'warning',
        title: 'Dynamic environment lookup cannot be checked statically',
        message: 'Could not determine key name statically.',
        evidence: 'pattern=process.env[<dynamic>]',
        file: 'src/env.ts',
        line: 3,
        recommendation: 'Document dynamic variable names manually.',
      },
    ]);

    const plain = renderTerminalReport(report, { color: false, width: 40 });
    for (const line of plain.split('\n')) {
      expect(line.length).toBeLessThanOrEqual(40);
    }

    const colored = renderTerminalReport(report, { color: true, width: 40 });
    expect(colored).toContain('\u001b[');
    for (const line of colored.split('\n')) {
      expect(stripAnsi(line).length).toBeLessThanOrEqual(40);
    }

    const noErrWarnColored = renderTerminalReport(report, { color: true, width: 40 });
    expect(noErrWarnColored).toContain('No error or warning findings detected.');
    // Ensure green phrase fits on a single line (not prematurely wrapped by ANSI byte length)
    expect(
      noErrWarnColored
        .split('\n')
        .some((line) => stripAnsi(line) === 'No error or warning findings detected.'),
    ).toBe(true);
  });

  it.each([40, 60, 80])(
    'wraps long message, evidence, recommendation, paths, and multiline values at full continuation width (%d)',
    (width) => {
      const stripAnsi = (value: string) =>
        value
          .replaceAll('\u001b[0m', '')
          .replaceAll('\u001b[1m', '')
          .replaceAll('\u001b[2m', '')
          .replaceAll('\u001b[31m', '')
          .replaceAll('\u001b[32m', '')
          .replaceAll('\u001b[33m', '')
          .replaceAll('\u001b[36m', '')
          .replaceAll('\u001b[90m', '');

      const unbreakableWord = 'ABCDEFGHIJKLMNOPQRSTUVWXY'; // 25 chars: > firstLineAvail (20) at width 40, < continuationAvail (34)
      const longMessage =
        'First line text here with detail about configuration consistency across nested packages and environment files.\r\n\r\nSecond paragraph explains why every check remains read-only and deterministic across repeated runs.';
      const longEvidence =
        'files=apps/web/package.json,packages/shared/src/config/environment-loader.ts; declared=node@24.0.0; expected=node@26.0.0';
      const longRecommendation = `Update value ${unbreakableWord} to align settings across every workspace package and rerun InitScope afterwards.`;

      const report = makeBaseReport([
        {
          ruleId: 'CFG002',
          category: 'configuration',
          status: 'warning',
          severity: 'warning',
          title: 'Configuration mismatch across packages',
          message: longMessage,
          evidence: longEvidence,
          file: 'packages/very-long-package-name/src/settings/runtime-config.ts',
          line: 18,
          recommendation: longRecommendation,
          confidence: 'medium',
        },
      ]);

      const plain = renderTerminalReport(report, { color: false, width });
      const colored = renderTerminalReport(report, { color: true, width });

      expect(colored).toContain('\u001b[');
      expect(stripAnsi(colored)).toBe(plain);

      const lines = plain.split('\n');
      for (const line of lines) {
        expect(line.length).toBeLessThanOrEqual(width);
      }

      if (width === 40) {
        // Recommendation continuation line must keep the 25-char word intact and fill beyond firstLineAvail (20)
        const recIndex = lines.findIndex((line) => line.startsWith('    Recommendation:'));
        expect(recIndex).toBeGreaterThan(-1);
        const recBlock: string[] = [];
        for (let i = recIndex; i < lines.length; i += 1) {
          const currentLine = lines[i] ?? '';
          if (i > recIndex && !currentLine.startsWith('      ')) {
            break;
          }
          recBlock.push(currentLine);
        }
        expect(recBlock.some((line) => line.includes(unbreakableWord))).toBe(true);
        const continuationLines = recBlock.slice(1);
        expect(continuationLines.every((line) => line.startsWith('      '))).toBe(true);
        expect(continuationLines.some((line) => line.length > 26)).toBe(true);

        // Blank multiline paragraph must not emit trailing indentation whitespace
        expect(lines.some((line) => line === '      ')).toBe(false);
        expect(lines.some((line) => line.startsWith('      Second paragraph'))).toBe(true);
      }
    },
  );
});
