import type { Finding, FindingStatus, ScanReport } from '../../../core/domain/index.js';
import type {
  ReportOutputFsAdapter,
  ThresholdEvaluationResult,
} from '../../../core/reports/index.js';
import {
  ANSI,
  formatReportSourceSummary,
  formatWrappedField,
  wrapSegment,
} from '../../../core/reports/terminal-format.js';
import { CliError } from '../../errors.js';
import { exportJsonReportApplication } from '../../handlers.js';
import {
  parsePastedPathInput,
  promptMenuChoice,
  promptPause,
  promptTextInput,
} from '../prompts.js';
import {
  renderBanner,
  renderDivider,
  renderMenuItem,
  renderNotice,
  renderSectionHeader,
  renderWrappedParagraph,
  styleText,
} from '../terminal.js';
import type { InteractiveTerminal } from '../types.js';
import { showFindingDetailScreen } from './finding-detail.js';

export type ScanResultsAction = 'scan_another' | 'back_to_history' | 'main_menu' | 'interrupt';

export interface ScanResultsScreenOptions {
  readonly mode: 'scan' | 'history';
  readonly cwd: string;
  readonly threshold?: ThresholdEvaluationResult;
  readonly historyWarning?: string;
  readonly cleanupWarning?: string;
  readonly reportOutputFs?: ReportOutputFsAdapter;
}

const STATUS_META: Readonly<
  Record<FindingStatus, { readonly badge: string; readonly color: string }>
> = {
  error: { badge: 'ERROR', color: ANSI.red },
  warning: { badge: 'WARN', color: ANSI.yellow },
  info: { badge: 'INFO', color: ANSI.cyan },
  not_checked: { badge: 'NOT_CHECKED', color: ANSI.gray },
  pass: { badge: 'PASS', color: ANSI.green },
  not_applicable: { badge: 'N/A', color: ANSI.dim },
};

const FINDING_VIEW_OPTIONS: readonly {
  readonly heading: (report: ScanReport) => string;
  readonly filter: (finding: Finding) => boolean;
}[] = [
  { heading: (r) => `Errors (${r.summary.errors})`, filter: (f) => f.status === 'error' },
  { heading: (r) => `Warnings (${r.summary.warnings})`, filter: (f) => f.status === 'warning' },
  { heading: (r) => `Informational (${r.summary.info})`, filter: (f) => f.status === 'info' },
  {
    heading: (r) => `Not Checked (${r.summary.notChecked})`,
    filter: (f) => f.status === 'not_checked',
  },
  {
    heading: (r) => `Passed & N/A (${r.summary.passed + r.summary.notApplicable})`,
    filter: (f) => f.status === 'pass' || f.status === 'not_applicable',
  },
  { heading: (r) => `All Findings (${r.summary.total})`, filter: () => true },
];

async function showFindingsGroup(
  terminal: InteractiveTerminal,
  heading: string,
  findings: readonly Finding[],
): Promise<'back' | 'interrupt'> {
  while (true) {
    terminal.write(renderBanner(terminal, heading));
    terminal.write('\n');

    if (findings.length === 0) {
      terminal.write(renderNotice(terminal, 'info', 'No findings in this category.'));
      terminal.write('\n');
      terminal.write(renderDivider(terminal));
      const pause = await promptPause(terminal, '  Press Enter to return to results: ');
      return pause === 'interrupt' ? 'interrupt' : 'back';
    }

    const width = terminal.getWidth();
    for (let i = 0; i < findings.length; i += 1) {
      const finding = findings[i];
      if (finding === undefined) {
        continue;
      }
      const meta = STATUS_META[finding.status];
      const badgeToken = `[${meta.badge}]`;
      const badge = styleText(terminal.color, meta.color, badgeToken);
      const locationSuffix =
        finding.file !== undefined
          ? ` (${finding.file}${finding.line !== undefined ? `:${finding.line}` : ''})`
          : '';
      const prefix = `[${i + 1}] `;
      const contIndent = ' '.repeat(2 + prefix.length);
      const firstAvail = Math.max(10, width - 2 - prefix.length);
      const contAvail = Math.max(10, width - contIndent.length);

      const plainHeader = `${badgeToken} ${finding.ruleId} ${finding.title}${locationSuffix}`;
      const wrapped = wrapSegment(plainHeader, firstAvail, contAvail);
      const rawFirst = wrapped[0] ?? '';
      const firstLine = rawFirst.startsWith(badgeToken)
        ? `${badge}${rawFirst.slice(badgeToken.length)}`
        : rawFirst;
      terminal.write(`  ${styleText(terminal.color, ANSI.bold, prefix.trimEnd())} ${firstLine}\n`);
      for (let j = 1; j < wrapped.length; j += 1) {
        terminal.write(`${contIndent}${wrapped[j] ?? ''}\n`);
      }
    }

    const backOption = findings.length + 1;
    terminal.write('\n');
    terminal.write(renderMenuItem(terminal, backOption, 'Back to Results'));
    terminal.write('\n');
    terminal.write(renderDivider(terminal));

    const choice = await promptMenuChoice(
      terminal,
      `  Select a finding [1-${backOption}]: `,
      backOption,
    );
    if (choice.kind === 'interrupt') {
      return 'interrupt';
    }
    if (choice.kind === 'cancel' || choice.choice === backOption) {
      return 'back';
    }

    const selected = findings[choice.choice - 1];
    if (selected !== undefined) {
      const detailResult = await showFindingDetailScreen(terminal, selected);
      if (detailResult === 'interrupt') {
        return 'interrupt';
      }
    }
  }
}

async function handleExportReport(
  terminal: InteractiveTerminal,
  report: ScanReport,
  options: ScanResultsScreenOptions,
): Promise<'back' | 'interrupt'> {
  terminal.write(renderSectionHeader(terminal, 'Export Canonical JSON Report'));
  terminal.write(
    renderWrappedParagraph(
      terminal,
      'Enter a destination file path. Existing files are never overwritten.',
    ),
  );
  terminal.write(renderWrappedParagraph(terminal, '[Esc] Cancel export'));
  const input = await promptTextInput(terminal, '  Output file path: ');
  if (input.kind === 'interrupt') {
    return 'interrupt';
  }
  if (input.kind === 'cancel') {
    return 'back';
  }

  const parsed = parsePastedPathInput(input.value);
  if (parsed.isMultiline) {
    terminal.write(
      renderNotice(
        terminal,
        'error',
        'Multiline input is not allowed for a report output path.',
        'Provide a single destination path such as .\\report.json.',
      ),
    );
    const pause = await promptPause(terminal);
    return pause === 'interrupt' ? 'interrupt' : 'back';
  }

  const outputPath = parsed.normalized;
  if (outputPath.length === 0 || outputPath.includes('\0')) {
    terminal.write(
      renderNotice(
        terminal,
        'error',
        'Report output path cannot be empty or invalid.',
        'Provide a valid destination path such as .\\report.json.',
      ),
    );
    const pause = await promptPause(terminal);
    return pause === 'interrupt' ? 'interrupt' : 'back';
  }

  try {
    await exportJsonReportApplication(report, outputPath, {
      cwd: options.cwd,
      reportOutputFs: options.reportOutputFs,
    });
    terminal.write(
      renderNotice(terminal, 'success', `Canonical JSON report exported to "${outputPath}".`),
    );
  } catch (error) {
    if (error instanceof CliError) {
      terminal.write(renderNotice(terminal, 'error', error.message, error.hint));
    } else {
      terminal.write(renderNotice(terminal, 'error', 'Failed to export JSON report.'));
    }
  }

  const pause = await promptPause(terminal);
  return pause === 'interrupt' ? 'interrupt' : 'back';
}

export async function showScanResultsScreen(
  terminal: InteractiveTerminal,
  report: ScanReport,
  options: ScanResultsScreenOptions,
): Promise<ScanResultsAction> {
  const width = terminal.getWidth();
  const labelStyle = (text: string): string => styleText(terminal.color, ANSI.bold, text);
  const summary = report.summary;

  while (true) {
    const title = options.mode === 'history' ? 'Saved Scan Report' : 'Scan Completed';
    terminal.write(renderBanner(terminal, title));
    terminal.write('\n');

    const projectDetails = [report.project.name];
    if (report.project.branch !== undefined) {
      projectDetails.push(`branch: ${report.project.branch}`);
    }
    if (report.project.commit !== undefined) {
      projectDetails.push(`commit: ${report.project.commit.slice(0, 12)}`);
    }

    const headerLines = [
      ...formatWrappedField('Project', projectDetails.join(' | '), '  ', width, labelStyle),
      ...formatWrappedField(
        'Source',
        formatReportSourceSummary(report.source),
        '  ',
        width,
        labelStyle,
      ),
      ...(report.source?.kind === 'github'
        ? formatWrappedField('Repository', report.source.repositoryUrl, '  ', width, labelStyle)
        : []),
      ...formatWrappedField('Profiles', report.profiles.join(', '), '  ', width, labelStyle),
      ...formatWrappedField('Timestamp', report.timestamp, '  ', width, labelStyle),
    ];
    terminal.write(`${headerLines.join('\n')}\n`);

    if (options.threshold !== undefined) {
      const outcomeText = options.threshold.exceeded
        ? `Threshold exceeded (fail-on: ${options.threshold.threshold})`
        : `Passed threshold (fail-on: ${options.threshold.threshold})`;
      terminal.write(
        renderNotice(terminal, options.threshold.exceeded ? 'warning' : 'success', outcomeText),
      );
    }

    if (options.historyWarning !== undefined) {
      terminal.write(renderNotice(terminal, 'warning', `History: ${options.historyWarning}`));
    }
    if (options.cleanupWarning !== undefined) {
      terminal.write(renderNotice(terminal, 'warning', `Cleanup: ${options.cleanupWarning}`));
    }

    // Consume canonical `report.summary` verbatim — never recalculate counters.
    terminal.write(renderSectionHeader(terminal, '  Summary'));
    terminal.write(`  Errors:         ${summary.errors}\n`);
    terminal.write(`  Warnings:       ${summary.warnings}\n`);
    terminal.write(`  Informational:  ${summary.info}\n`);
    terminal.write(`  Not Checked:    ${summary.notChecked}\n`);
    terminal.write(`  Passed:         ${summary.passed}\n`);
    terminal.write(`  Not Applicable: ${summary.notApplicable}\n`);
    terminal.write(`  Total:          ${summary.total}\n`);
    terminal.write('\n');
    terminal.write(renderDivider(terminal));

    const passedAndNaCount = summary.passed + summary.notApplicable;
    terminal.write(renderMenuItem(terminal, 1, `View Errors (${summary.errors})`));
    terminal.write(renderMenuItem(terminal, 2, `View Warnings (${summary.warnings})`));
    terminal.write(renderMenuItem(terminal, 3, `View Informational (${summary.info})`));
    terminal.write(renderMenuItem(terminal, 4, `View Not Checked (${summary.notChecked})`));
    terminal.write(renderMenuItem(terminal, 5, `View Passed & N/A (${passedAndNaCount})`));
    terminal.write(renderMenuItem(terminal, 6, `View All Findings (${summary.total})`));
    terminal.write(renderMenuItem(terminal, 7, 'Export Report (JSON)'));
    terminal.write(
      renderMenuItem(
        terminal,
        8,
        options.mode === 'history' ? 'Back to Scan History' : 'Scan Another Project',
      ),
    );
    terminal.write(renderMenuItem(terminal, 9, 'Return to Main Menu'));
    terminal.write('\n');
    terminal.write(renderDivider(terminal, '='));

    const choice = await promptMenuChoice(terminal, '  Select an option [1-9]: ', 9);
    if (choice.kind === 'interrupt') {
      return 'interrupt';
    }
    if (choice.kind === 'cancel') {
      return options.mode === 'history' ? 'back_to_history' : 'main_menu';
    }
    if (choice.choice === 9) {
      return 'main_menu';
    }

    const viewOption = FINDING_VIEW_OPTIONS[choice.choice - 1];
    if (viewOption !== undefined) {
      const res = await showFindingsGroup(
        terminal,
        viewOption.heading(report),
        report.findings.filter(viewOption.filter),
      );
      if (res === 'interrupt') {
        return 'interrupt';
      }
    } else if (choice.choice === 7) {
      const res = await handleExportReport(terminal, report, options);
      if (res === 'interrupt') return 'interrupt';
    } else if (choice.choice === 8) {
      return options.mode === 'history' ? 'back_to_history' : 'scan_another';
    }
  }
}
