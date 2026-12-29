import { promptFailOnSelection, promptMenuChoice, promptProfileSelection } from '../prompts.js';
import {
  renderBanner,
  renderDivider,
  renderMenuItem,
  renderNotice,
  renderSectionHeader,
  renderWrappedParagraph,
} from '../terminal.js';
import type { InteractiveSessionPreferences, InteractiveTerminal } from '../types.js';

export async function showHelpAndSettingsScreen(
  terminal: InteractiveTerminal,
  preferences: InteractiveSessionPreferences,
): Promise<'main_menu' | 'interrupt'> {
  while (true) {
    terminal.write(renderBanner(terminal, 'Help and Settings'));

    terminal.write(renderSectionHeader(terminal, '  Usage Modes'));
    terminal.write(
      renderWrappedParagraph(
        terminal,
        'Interactive Mode: Run "initscope" in a terminal or "initscope --interactive".',
      ),
    );
    terminal.write(
      renderWrappedParagraph(
        terminal,
        'Raw CLI Mode: Run direct commands such as "initscope scan .", "initscope scan . --format json", "initscope history", or "initscope config init".',
      ),
    );

    terminal.write(renderSectionHeader(terminal, '  Safety and Scope'));
    terminal.write(
      renderWrappedParagraph(
        terminal,
        'InitScope is static and read-only. It never executes target scripts, installs dependencies, or reads actual .env secret values.',
      ),
    );
    terminal.write(
      renderWrappedParagraph(
        terminal,
        'Supported ecosystems: Node.js/JS/TS, PHP (Composer), Java (Maven/Gradle), and generic repository documentation. Public GitHub scanning is planned for Phase 14.',
      ),
    );

    terminal.write(renderSectionHeader(terminal, '  Ctrl+C Behavior'));
    terminal.write(
      renderWrappedParagraph(
        terminal,
        'Interactive Mode: Ctrl+C cancels the active prompt or scan, cleans up terminal state, skips incomplete history writes, and exits with code 130.',
      ),
    );
    terminal.write(
      renderWrappedParagraph(
        terminal,
        'Raw CLI Mode (future PowerShell launcher): Ctrl+C interrupts only the active command and leaves your PowerShell session open.',
      ),
    );

    terminal.write(renderSectionHeader(terminal, '  Session Scan Defaults (in memory only)'));
    terminal.write(
      renderWrappedParagraph(
        terminal,
        `Default Profile: ${preferences.profile}${preferences.profileOverridden ? ' (override)' : ' (auto)'}`,
      ),
    );
    terminal.write(
      renderWrappedParagraph(
        terminal,
        `Default Fail-On: ${preferences.failOn}${preferences.failOnOverridden ? ' (override)' : ' (config/default)'}`,
      ),
    );
    terminal.write(
      renderWrappedParagraph(
        terminal,
        `Default History: ${preferences.noHistory ? 'Disabled' : 'Enabled'}`,
      ),
    );
    terminal.write('\n');
    terminal.write(renderMenuItem(terminal, 1, 'Change Default Profile'));
    terminal.write(renderMenuItem(terminal, 2, 'Change Default Failure Threshold'));
    terminal.write(
      renderMenuItem(
        terminal,
        3,
        `Toggle Default History Recording (${preferences.noHistory ? 'Off' : 'On'})`,
      ),
    );
    terminal.write(renderMenuItem(terminal, 4, 'Return to Main Menu'));
    terminal.write('\n');
    terminal.write(renderDivider(terminal));

    const choice = await promptMenuChoice(terminal, '  Select an option [1-4]: ', 4);
    if (choice.kind === 'interrupt') {
      return 'interrupt';
    }
    if (choice.kind === 'cancel' || choice.choice === 4) {
      return 'main_menu';
    }

    if (choice.choice === 1) {
      const pick = await promptProfileSelection(
        terminal,
        'Select default validation profile:',
        'Default profile',
      );
      if (pick.kind === 'interrupt') {
        return 'interrupt';
      }
      if (pick.kind === 'selected') {
        preferences.profile = pick.value;
        preferences.profileOverridden = true;
        terminal.write(
          renderNotice(terminal, 'success', `Session default profile set to "${pick.value}".`),
        );
      }
    } else if (choice.choice === 2) {
      const pick = await promptFailOnSelection(
        terminal,
        'Select default failure threshold:',
        'Default threshold',
      );
      if (pick.kind === 'interrupt') {
        return 'interrupt';
      }
      if (pick.kind === 'selected') {
        preferences.failOn = pick.value;
        preferences.failOnOverridden = true;
        terminal.write(
          renderNotice(
            terminal,
            'success',
            `Session default failure threshold set to "${pick.value}".`,
          ),
        );
      }
    } else if (choice.choice === 3) {
      preferences.noHistory = !preferences.noHistory;
    }
  }
}
