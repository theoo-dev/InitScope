import {
  parsePastedPathInput,
  promptFailOnSelection,
  promptMenuChoice,
  promptProfileSelection,
  promptTextInput,
} from '../prompts.js';
import {
  renderBanner,
  renderDivider,
  renderMenuItem,
  renderNotice,
  renderWrappedParagraph,
} from '../terminal.js';
import type {
  InteractiveConfigMode,
  InteractiveScanSettings,
  InteractiveTerminal,
} from '../types.js';

export type ScanConfigurationResult =
  | { readonly kind: 'start'; readonly settings: InteractiveScanSettings }
  | { readonly kind: 'back' }
  | { readonly kind: 'interrupt' };

function formatConfigModeLabel(mode: InteractiveConfigMode, explicitPath?: string): string {
  if (mode === 'disabled') {
    return 'Disabled (--no-config)';
  }
  if (mode === 'explicit') {
    return `Explicit (${explicitPath ?? 'unset'})`;
  }
  return 'Auto-discover root initscope.config.json';
}

export async function showScanConfigurationScreen(
  terminal: InteractiveTerminal,
  initialSettings: InteractiveScanSettings,
): Promise<ScanConfigurationResult> {
  const settings: InteractiveScanSettings = { ...initialSettings };

  while (true) {
    terminal.write(renderBanner(terminal, 'Scan Configuration'));
    terminal.write('\n');
    terminal.write(renderWrappedParagraph(terminal, `Project: ${settings.targetPath}`));
    terminal.write(
      renderWrappedParagraph(
        terminal,
        `Profile: ${settings.profile}${settings.profileOverridden ? ' (CLI override)' : ' (default)'}`,
      ),
    );
    terminal.write(
      renderWrappedParagraph(
        terminal,
        `Config: ${formatConfigModeLabel(settings.configMode, settings.explicitConfigPath)}`,
      ),
    );
    terminal.write(
      renderWrappedParagraph(
        terminal,
        `Fail on: ${settings.failOn}${settings.failOnOverridden ? ' (CLI override)' : ' (default)'}`,
      ),
    );
    terminal.write(
      renderWrappedParagraph(terminal, `History: ${settings.noHistory ? 'Off' : 'Save scan'}`),
    );
    terminal.write('\n');
    terminal.write(
      renderMenuItem(terminal, 1, 'Start Scan', 'Run read-only validation with these settings.'),
    );
    terminal.write(renderMenuItem(terminal, 2, 'Select Profile'));
    terminal.write(renderMenuItem(terminal, 3, 'Configuration Mode'));
    terminal.write(renderMenuItem(terminal, 4, 'Failure Threshold'));
    terminal.write(
      renderMenuItem(
        terminal,
        5,
        `Toggle Scan History (currently ${settings.noHistory ? 'Off' : 'On'})`,
      ),
    );
    terminal.write(renderMenuItem(terminal, 6, 'Back'));
    terminal.write('\n');
    terminal.write(renderDivider(terminal));

    const choice = await promptMenuChoice(
      terminal,
      '  Select an option [1-6] (Enter starts scan): ',
      6,
      { defaultChoice: 1 },
    );
    if (choice.kind === 'interrupt') {
      return { kind: 'interrupt' };
    }
    if (choice.kind === 'cancel' || choice.choice === 6) {
      return { kind: 'back' };
    }

    if (choice.choice === 1) {
      return { kind: 'start', settings };
    }

    if (choice.choice === 2) {
      const profileChoice = await promptProfileSelection(
        terminal,
        'Select a validation profile:',
        'Profile',
      );
      if (profileChoice.kind === 'interrupt') {
        return { kind: 'interrupt' };
      }
      if (profileChoice.kind === 'selected') {
        settings.profile = profileChoice.value;
        settings.profileOverridden = true;
      }
      continue;
    }

    if (choice.choice === 3) {
      terminal.write('\n');
      terminal.write(
        renderNotice(
          terminal,
          'info',
          'Configuration files are optional. InitScope will never create or modify initscope.config.json during a scan.',
        ),
      );
      terminal.write(
        renderMenuItem(terminal, 1, 'Auto-discover root initscope.config.json (default)'),
      );
      terminal.write(renderMenuItem(terminal, 2, 'Use explicit configuration file path'));
      terminal.write(renderMenuItem(terminal, 3, 'Disable configuration discovery (--no-config)'));
      terminal.write(renderMenuItem(terminal, 4, 'Cancel'));
      const cfgChoice = await promptMenuChoice(terminal, '  Config mode [1-4]: ', 4);
      if (cfgChoice.kind === 'interrupt') {
        return { kind: 'interrupt' };
      }
      if (cfgChoice.kind === 'selected') {
        if (cfgChoice.choice === 1) {
          settings.configMode = 'auto';
          delete settings.explicitConfigPath;
        } else if (cfgChoice.choice === 2) {
          const pathInput = await promptTextInput(
            terminal,
            '  Config path (inside project root): ',
          );
          if (pathInput.kind === 'interrupt') {
            return { kind: 'interrupt' };
          }
          if (pathInput.kind === 'value') {
            const parsed = parsePastedPathInput(pathInput.value);
            if (parsed.isMultiline) {
              terminal.write(
                renderNotice(
                  terminal,
                  'warning',
                  'Multiline input is not allowed for a configuration file path. Keeping previous setting.',
                ),
              );
            } else if (parsed.normalized.length === 0 || parsed.normalized.includes('\0')) {
              terminal.write(
                renderNotice(
                  terminal,
                  'warning',
                  'Configuration path cannot be empty or invalid. Keeping previous setting.',
                ),
              );
            } else {
              settings.configMode = 'explicit';
              settings.explicitConfigPath = parsed.normalized;
            }
          }
        } else if (cfgChoice.choice === 3) {
          settings.configMode = 'disabled';
          delete settings.explicitConfigPath;
        }
      }
      continue;
    }

    if (choice.choice === 4) {
      const failChoice = await promptFailOnSelection(
        terminal,
        'Select failure threshold:',
        'Threshold',
      );
      if (failChoice.kind === 'interrupt') {
        return { kind: 'interrupt' };
      }
      if (failChoice.kind === 'selected') {
        settings.failOn = failChoice.value;
        settings.failOnOverridden = true;
      }
      continue;
    }

    if (choice.choice === 5) {
      settings.noHistory = !settings.noHistory;
    }
  }
}
