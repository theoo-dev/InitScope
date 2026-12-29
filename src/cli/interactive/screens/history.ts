import { DEFAULT_HISTORY_LIMIT, type HistoryFsAdapter } from '../../../core/history/index.js';
import {
  formatHistoryProjectLabel,
  type ReportOutputFsAdapter,
} from '../../../core/reports/index.js';
import { CliError } from '../../errors.js';
import { loadHistoryApplication } from '../../handlers.js';
import { promptMenuChoice, promptPause } from '../prompts.js';
import {
  renderBanner,
  renderDivider,
  renderMenuItem,
  renderNotice,
  renderWrappedParagraph,
} from '../terminal.js';
import type { InteractiveTerminal } from '../types.js';
import { showScanResultsScreen } from './scan-results.js';

export interface HistoryScreenOptions {
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly historyDir?: string;
  readonly historyFs?: HistoryFsAdapter;
  readonly reportOutputFs?: ReportOutputFsAdapter;
}

export async function showHistoryScreen(
  terminal: InteractiveTerminal,
  options: HistoryScreenOptions,
): Promise<'main_menu' | 'interrupt'> {
  let result;
  try {
    result = await loadHistoryApplication(
      { options: { limit: DEFAULT_HISTORY_LIMIT } },
      {
        env: options.env,
        historyDir: options.historyDir,
        historyFs: options.historyFs,
      },
    );
  } catch (error) {
    terminal.write(renderBanner(terminal, 'Scan History'));
    terminal.write('\n');
    if (error instanceof CliError) {
      terminal.write(renderNotice(terminal, 'error', error.message, error.hint));
    } else {
      terminal.write(renderNotice(terminal, 'error', 'Unable to read local scan history.'));
    }
    terminal.write('\n');
    terminal.write(renderDivider(terminal));
    const pause = await promptPause(terminal, '  Press Enter to return to the main menu: ');
    return pause === 'interrupt' ? 'interrupt' : 'main_menu';
  }

  while (true) {
    terminal.write(renderBanner(terminal, 'Scan History'));
    terminal.write('\n');

    if (result.skippedCount > 0) {
      const noun = result.skippedCount === 1 ? 'record' : 'records';
      terminal.write(
        renderNotice(
          terminal,
          'warning',
          `Skipped ${result.skippedCount} corrupted or unreadable history ${noun}.`,
        ),
      );
      terminal.write('\n');
    }

    if (result.entries.length === 0) {
      terminal.write(
        renderNotice(
          terminal,
          'info',
          'No local scan history records found yet.',
          'Run a local project or GitHub repository scan to save your first report.',
        ),
      );
      terminal.write('\n');
      terminal.write(renderDivider(terminal));
      const pause = await promptPause(terminal, '  Press Enter to return to the main menu: ');
      return pause === 'interrupt' ? 'interrupt' : 'main_menu';
    }

    terminal.write(
      renderWrappedParagraph(
        terminal,
        `Showing ${result.entries.length} of ${result.totalValidCount} saved scans (newest first).`,
      ),
    );
    terminal.write('\n');

    for (let i = 0; i < result.entries.length; i += 1) {
      const entry = result.entries[i];
      if (entry === undefined) {
        continue;
      }
      const { report } = entry;
      const s = report.summary;
      const label = `${formatHistoryProjectLabel(report)} (${report.timestamp})`;
      const desc = `Profiles: ${report.profiles.join(', ')} | E:${s.errors} W:${s.warnings} I:${s.info} NC:${s.notChecked} P:${s.passed} NA:${s.notApplicable}`;
      terminal.write(renderMenuItem(terminal, i + 1, label, desc));
    }

    const backOption = result.entries.length + 1;
    terminal.write('\n');
    terminal.write(renderMenuItem(terminal, backOption, 'Return to Main Menu'));
    terminal.write('\n');
    terminal.write(renderDivider(terminal));

    const choice = await promptMenuChoice(
      terminal,
      `  Select a scan to inspect [1-${backOption}]: `,
      backOption,
    );
    if (choice.kind === 'interrupt') {
      return 'interrupt';
    }
    if (choice.kind === 'cancel' || choice.choice === backOption) {
      return 'main_menu';
    }

    const selected = result.entries[choice.choice - 1];
    if (selected !== undefined) {
      const action = await showScanResultsScreen(terminal, selected.report, {
        mode: 'history',
        cwd: options.cwd,
        reportOutputFs: options.reportOutputFs,
      });
      if (action === 'interrupt') {
        return 'interrupt';
      }
      if (action === 'main_menu') {
        return 'main_menu';
      }
    }
  }
}
