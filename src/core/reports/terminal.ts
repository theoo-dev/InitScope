import type { Finding, FindingStatus, ScanReport } from '../domain/index.js';

export interface RenderTerminalReportOptions {
  /** Enable ANSI color codes (caller should derive via `shouldUseTerminalColor`). */
  readonly color?: boolean;
  /** Target console width in columns. Clamped to a minimum of 40 (default: 80). */
  readonly width?: number;
}

export interface TerminalColorEnvOptions {
  readonly isTTY?: boolean;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

const DEFAULT_TERMINAL_WIDTH = 80;
const MIN_TERMINAL_WIDTH = 40;

const ANSI = {
  reset: '\u001b[0m',
  bold: '\u001b[1m',
  dim: '\u001b[2m',
  red: '\u001b[31m',
  yellow: '\u001b[33m',
  cyan: '\u001b[36m',
  green: '\u001b[32m',
  gray: '\u001b[90m',
} as const;

/**
 * Determines whether ANSI colors should be emitted for terminal output.
 * Respects `NO_COLOR` (any non-empty value), `TERM=dumb`, and non-TTY streams.
 */
export function shouldUseTerminalColor(options: TerminalColorEnvOptions = {}): boolean {
  const isTTY = options.isTTY === true;
  if (!isTTY) {
    return false;
  }

  const env = options.env ?? process.env;
  const noColor = env['NO_COLOR'];
  if (noColor !== undefined && noColor !== '') {
    return false;
  }

  if (env['TERM'] === 'dumb') {
    return false;
  }

  return true;
}

function normalizeWidth(rawWidth: number | undefined): number {
  if (rawWidth === undefined || !Number.isFinite(rawWidth)) {
    return DEFAULT_TERMINAL_WIDTH;
  }
  return Math.max(MIN_TERMINAL_WIDTH, Math.floor(rawWidth));
}

function wrapSegment(
  text: string,
  firstLineWidth: number,
  continuationWidth: number = firstLineWidth,
): string[] {
  const effectiveFirstWidth = Math.max(1, firstLineWidth);
  const effectiveContinuationWidth = Math.max(1, continuationWidth);
  if (text.length === 0) {
    return [''];
  }

  const lines: string[] = [];
  const words = text.split(/\s+/).filter((word) => word.length > 0);
  if (words.length === 0) {
    return [''];
  }

  const activeLimit = () => (lines.length === 0 ? effectiveFirstWidth : effectiveContinuationWidth);

  let current = '';
  for (const word of words) {
    const limit = activeLimit();
    if (word.length > limit) {
      if (current.length > 0) {
        lines.push(current);
        current = '';
      }

      let offset = 0;
      while (offset < word.length) {
        const lineLimit = activeLimit();
        const remaining = word.length - offset;
        if (remaining <= lineLimit) {
          current = word.slice(offset);
          break;
        }
        lines.push(word.slice(offset, offset + lineLimit));
        offset += lineLimit;
      }
      continue;
    }

    if (current.length === 0) {
      current = word;
    } else if (current.length + 1 + word.length <= limit) {
      current = `${current} ${word}`;
    } else {
      lines.push(current);
      current = word;
    }
  }

  if (current.length > 0) {
    lines.push(current);
  }

  return lines;
}

function formatWrappedField(
  label: string,
  value: string,
  indent: string,
  width: number,
  colorizeLabel: (text: string) => string,
): string[] {
  const prefixPlain = `${indent}${label}: `;
  const hangingIndent = ' '.repeat(indent.length + 2);
  const firstLineAvail = Math.max(1, width - prefixPlain.length);
  const continuationAvail = Math.max(1, width - hangingIndent.length);

  const output: string[] = [];
  const paragraphs = value.split(/\r?\n/);

  for (let p = 0; p < paragraphs.length; p += 1) {
    const paragraph = paragraphs[p] ?? '';
    if (p === 0) {
      const wrapped = wrapSegment(paragraph, firstLineAvail, continuationAvail);
      const firstLine = wrapped[0] ?? '';
      output.push(
        firstLine.length > 0
          ? `${indent}${colorizeLabel(`${label}:`)} ${firstLine}`
          : `${indent}${colorizeLabel(`${label}:`)}`,
      );
      for (let i = 1; i < wrapped.length; i += 1) {
        const piece = wrapped[i] ?? '';
        output.push(piece.length > 0 ? `${hangingIndent}${piece}` : '');
      }
    } else {
      const wrapped = wrapSegment(paragraph, continuationAvail);
      for (const piece of wrapped) {
        output.push(piece.length > 0 ? `${hangingIndent}${piece}` : '');
      }
    }
  }

  return output;
}

function wrapPlain(text: string, indent: string, width: number): string[] {
  const avail = Math.max(10, width - indent.length);
  return wrapSegment(text, avail).map((line) => `${indent}${line}`);
}

const FINDING_GROUPS: readonly {
  readonly status: FindingStatus;
  readonly heading: string;
  readonly badge: string;
}[] = [
  { status: 'error', heading: 'Errors', badge: 'ERROR' },
  { status: 'warning', heading: 'Warnings', badge: 'WARN' },
  { status: 'info', heading: 'Informational', badge: 'INFO' },
  { status: 'not_checked', heading: 'Not Checked', badge: 'NOT_CHECKED' },
  { status: 'pass', heading: 'Passed', badge: 'PASS' },
  { status: 'not_applicable', heading: 'Not Applicable', badge: 'N/A' },
];

/**
 * Pure terminal report renderer consuming one canonical `ScanReport`.
 * Uses `report.summary` directly without recalculating counts or re-running checks.
 * Never includes ANSI codes when `color` is false.
 */
export function renderTerminalReport(
  report: ScanReport,
  options: RenderTerminalReportOptions = {},
): string {
  const useColor = options.color === true;
  const width = normalizeWidth(options.width);

  const style = (code: string, text: string): string =>
    useColor ? `${code}${text}${ANSI.reset}` : text;

  const badgeColor = (status: FindingStatus): string => {
    switch (status) {
      case 'error':
        return ANSI.red;
      case 'warning':
        return ANSI.yellow;
      case 'info':
        return ANSI.cyan;
      case 'not_checked':
        return ANSI.gray;
      case 'pass':
        return ANSI.green;
      case 'not_applicable':
        return ANSI.dim;
    }
  };

  const divider = style(ANSI.dim, '-'.repeat(width));
  const lines: string[] = [];

  lines.push(
    ...wrapPlain(`InitScope v${report.tool.version} — Readiness Report`, '', width).map((line) =>
      style(ANSI.bold, line),
    ),
  );
  lines.push(divider);

  // Project and metadata header
  const projectDetails: string[] = [report.project.name];
  if (report.project.branch !== undefined) {
    projectDetails.push(`branch: ${report.project.branch}`);
  }
  if (report.project.commit !== undefined) {
    projectDetails.push(`commit: ${report.project.commit.slice(0, 12)}`);
  }

  lines.push(
    ...formatWrappedField('Project', projectDetails.join(' | '), '', width, (t) =>
      style(ANSI.bold, t),
    ),
  );
  lines.push(
    ...formatWrappedField('Profiles', report.profiles.join(', '), '', width, (t) =>
      style(ANSI.bold, t),
    ),
  );
  lines.push(
    ...formatWrappedField(
      'Versions',
      `schema ${report.schemaVersion} | rule-set ${report.ruleSetVersion}`,
      '',
      width,
      (t) => style(ANSI.bold, t),
    ),
  );
  lines.push(
    ...formatWrappedField('Timestamp', report.timestamp, '', width, (t) => style(ANSI.bold, t)),
  );

  // Summary block directly from canonical report.summary
  lines.push('');
  lines.push(style(ANSI.bold, 'Summary'));
  const summary = report.summary;
  const summaryParts = [
    `Total: ${summary.total}`,
    `Errors: ${summary.errors}`,
    `Warnings: ${summary.warnings}`,
    `Info: ${summary.info}`,
    `Not Checked: ${summary.notChecked}`,
    `Passed: ${summary.passed}`,
    `N/A: ${summary.notApplicable}`,
  ];
  lines.push(...wrapPlain(summaryParts.join('  |  '), '  ', width));

  if (report.findings.length === 0) {
    lines.push('');
    lines.push(
      ...wrapPlain('No findings reported. All executed checks completed cleanly.', '', width).map(
        (line) => style(ANSI.green, line),
      ),
    );
    return `${lines.join('\n')}\n`;
  }

  if (summary.errors === 0 && summary.warnings === 0) {
    lines.push('');
    lines.push(
      ...wrapPlain('No error or warning findings detected.', '', width).map((line) =>
        style(ANSI.green, line),
      ),
    );
  }

  // Group findings by status while preserving canonical order within each group
  const byStatus = new Map<FindingStatus, Finding[]>();
  for (const finding of report.findings) {
    const existing = byStatus.get(finding.status);
    if (existing !== undefined) {
      existing.push(finding);
    } else {
      byStatus.set(finding.status, [finding]);
    }
  }

  for (const group of FINDING_GROUPS) {
    const items = byStatus.get(group.status);
    if (items === undefined || items.length === 0) {
      continue;
    }

    lines.push('');
    lines.push(
      style(`${ANSI.bold}${badgeColor(group.status)}`, `${group.heading} (${items.length})`),
    );

    for (const finding of items) {
      const badge = style(badgeColor(finding.status), `[${group.badge}]`);
      const headerPlain = `  [${group.badge}] ${finding.ruleId} (severity: ${finding.severity}) ${finding.title}`;
      const shortHeaderPlain = `  [${group.badge}] ${finding.ruleId} (severity: ${finding.severity})`;
      if (headerPlain.length <= width) {
        lines.push(
          `  ${badge} ${style(ANSI.bold, finding.ruleId)} ${style(ANSI.dim, `(severity: ${finding.severity})`)} ${finding.title}`,
        );
      } else if (shortHeaderPlain.length <= width) {
        lines.push(
          `  ${badge} ${style(ANSI.bold, finding.ruleId)} (severity: ${finding.severity})`,
        );
        lines.push(...wrapPlain(finding.title, '    ', width));
      } else {
        lines.push(`  ${badge} ${style(ANSI.bold, finding.ruleId)}`);
        lines.push(...wrapPlain(`(severity: ${finding.severity})`, '    ', width));
        lines.push(...wrapPlain(finding.title, '    ', width));
      }

      if (finding.file !== undefined) {
        const location =
          finding.line !== undefined ? `${finding.file}:${finding.line}` : finding.file;
        lines.push(
          ...formatWrappedField('Location', location, '    ', width, (t) => style(ANSI.dim, t)),
        );
      }
      if (finding.confidence !== undefined) {
        lines.push(
          ...formatWrappedField('Confidence', finding.confidence, '    ', width, (t) =>
            style(ANSI.dim, t),
          ),
        );
      }
      lines.push(
        ...formatWrappedField('Message', finding.message, '    ', width, (t) => style(ANSI.dim, t)),
      );
      lines.push(
        ...formatWrappedField('Evidence', finding.evidence, '    ', width, (t) =>
          style(ANSI.dim, t),
        ),
      );
      lines.push(
        ...formatWrappedField('Recommendation', finding.recommendation, '    ', width, (t) =>
          style(ANSI.dim, t),
        ),
      );
    }
  }

  return `${lines.join('\n')}\n`;
}
