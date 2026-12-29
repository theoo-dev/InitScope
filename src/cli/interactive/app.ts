import { ScanCancelledError } from '../../core/scanner/index.js';
import { CliError, EXIT_CODES, type ExitCode } from '../errors.js';
import { executeScanApplication } from '../handlers.js';
import { createInteractiveProgressCallback } from './progress.js';
import { promptPause } from './prompts.js';
import { showHelpAndSettingsScreen } from './screens/help.js';
import { showHistoryScreen } from './screens/history.js';
import { showLocalProjectScreen } from './screens/local-project.js';
import { showGitHubNotAvailableScreen, showMainMenuScreen } from './screens/main-menu.js';
import { showScanConfigurationScreen } from './screens/scan-configuration.js';
import { showScanResultsScreen } from './screens/scan-results.js';
import {
  createNodeInteractiveTerminal,
  renderBanner,
  renderNotice,
  renderWrappedParagraph,
} from './terminal.js';
import type {
  InteractiveAppContext,
  InteractiveScanSettings,
  InteractiveSessionPreferences,
  InteractiveTerminal,
} from './types.js';

function exitInterrupted(terminal: InteractiveTerminal): ExitCode {
  terminal.write(renderNotice(terminal, 'warning', 'Operation interrupted. Exiting InitScope.'));
  return EXIT_CODES.INTERRUPTED;
}

async function runLocalScanFlow(
  terminal: InteractiveTerminal,
  preferences: InteractiveSessionPreferences,
  context: InteractiveAppContext,
  cwd: string,
): Promise<'main_menu' | 'interrupt'> {
  while (true) {
    const projectChoice = await showLocalProjectScreen(terminal, {
      cwd,
      fsAccess: context.fsAccess,
    });
    if (projectChoice.kind === 'interrupt') {
      return 'interrupt';
    }
    if (projectChoice.kind === 'cancel') {
      return 'main_menu';
    }

    let currentSettings: InteractiveScanSettings = {
      targetPath: projectChoice.targetPath,
      profile: preferences.profile,
      profileOverridden: preferences.profileOverridden,
      configMode: 'auto',
      failOn: preferences.failOn,
      failOnOverridden: preferences.failOnOverridden,
      noHistory: preferences.noHistory,
    };

    while (true) {
      const configChoice = await showScanConfigurationScreen(terminal, currentSettings);
      if (configChoice.kind === 'interrupt') {
        return 'interrupt';
      }
      if (configChoice.kind === 'back') {
        break;
      }

      const settings: InteractiveScanSettings = configChoice.settings;
      terminal.write(renderBanner(terminal, 'Scanning Repository'));
      terminal.write('\n');
      terminal.write(renderWrappedParagraph(terminal, 'Preparing scan...'));
      terminal.write('\n');

      const controller = new AbortController();
      const disposeInterrupt = terminal.onInterrupt(() => {
        controller.abort();
      });
      const onProgress = createInteractiveProgressCallback(terminal);

      let appResult;
      try {
        appResult = await executeScanApplication(
          {
            targetPath: settings.targetPath,
            options: {
              profile: settings.profile,
              format: 'terminal',
              ...(settings.configMode === 'explicit' && settings.explicitConfigPath !== undefined
                ? { configPath: settings.explicitConfigPath }
                : {}),
              noConfig: settings.configMode === 'disabled',
              noHistory: settings.noHistory,
              failOn: settings.failOn,
            },
          },
          {
            cliOverrides: {
              ...(settings.profileOverridden ? { profile: settings.profile } : {}),
              ...(settings.failOnOverridden ? { failOn: settings.failOn } : {}),
            },
            cwd,
            version: context.version,
            env: context.env,
            now: context.now,
            fs: context.fs,
            historyDir: context.historyDir,
            historyFs: context.historyFs,
            historyIdFactory: context.historyIdFactory,
            onProgress,
            signal: controller.signal,
          },
        );
      } catch (error) {
        if (error instanceof ScanCancelledError || controller.signal.aborted) {
          terminal.write('\n');
          terminal.write(
            renderNotice(
              terminal,
              'warning',
              'Scan cancelled. No incomplete scan history record was saved.',
            ),
          );
          return 'interrupt';
        }

        terminal.write('\n');
        if (error instanceof CliError) {
          terminal.write(renderNotice(terminal, 'error', error.message, error.hint));
        } else {
          terminal.write(
            renderNotice(
              terminal,
              'error',
              'An unexpected error occurred while scanning the repository.',
            ),
          );
        }
        const pause = await promptPause(
          terminal,
          '  Press Enter to adjust scan configuration (Esc for main menu): ',
        );
        if (pause === 'interrupt') {
          return 'interrupt';
        }
        if (pause === 'cancel') {
          return 'main_menu';
        }
        // Preserve the complete scan configuration (including configMode and explicitConfigPath)
        // when returning to Scan Configuration after a scan error.
        currentSettings = { ...settings };
        continue;
      } finally {
        disposeInterrupt();
      }

      terminal.write('\n');
      terminal.write(renderNotice(terminal, 'success', 'Scan completed.'));

      const resultsAction = await showScanResultsScreen(terminal, appResult.scanResult.report, {
        mode: 'scan',
        cwd,
        threshold: appResult.scanResult.threshold,
        historyWarning: appResult.historyWarning,
        reportOutputFs: context.reportOutputFs,
      });
      if (resultsAction === 'interrupt') {
        return 'interrupt';
      }
      if (resultsAction === 'main_menu') {
        return 'main_menu';
      }
      break;
    }
  }
}

/**
 * Runs InitScope's guided Interactive CLI over the existing shared application
 * handlers and canonical report/history contracts.
 *
 * Always restores terminal state on normal exit, cancellation, or error.
 */
export async function runInteractiveApp(context: InteractiveAppContext = {}): Promise<ExitCode> {
  const cwd = context.cwd ?? process.cwd();
  const terminal =
    context.terminal ??
    createNodeInteractiveTerminal({
      stdout: context.stdout,
      isTTY: context.isTTY,
      env: context.env,
      width: context.terminalWidth,
    });

  const preferences: InteractiveSessionPreferences = {
    profile: 'auto',
    profileOverridden: false,
    failOn: 'error',
    failOnOverridden: false,
    noHistory: false,
  };

  try {
    while (true) {
      const action = await showMainMenuScreen(terminal);
      if (action === 'interrupt') {
        return exitInterrupted(terminal);
      }
      if (action === 'exit') {
        terminal.write(renderWrappedParagraph(terminal, 'Goodbye.'));
        return EXIT_CODES.SUCCESS;
      }

      if (action === 'github_scan') {
        const res = await showGitHubNotAvailableScreen(terminal);
        if (res === 'interrupt') {
          return exitInterrupted(terminal);
        }
        continue;
      }

      if (action === 'local_scan') {
        const res = await runLocalScanFlow(terminal, preferences, context, cwd);
        if (res === 'interrupt') {
          return exitInterrupted(terminal);
        }
        continue;
      }

      if (action === 'history') {
        const res = await showHistoryScreen(terminal, {
          cwd,
          env: context.env,
          historyDir: context.historyDir,
          historyFs: context.historyFs,
          reportOutputFs: context.reportOutputFs,
        });
        if (res === 'interrupt') {
          return exitInterrupted(terminal);
        }
        continue;
      }

      if (action === 'help_settings') {
        const res = await showHelpAndSettingsScreen(terminal, preferences);
        if (res === 'interrupt') {
          return exitInterrupted(terminal);
        }
      }
    }
  } finally {
    terminal.cleanup();
  }
}
