import { promptMenuChoice, promptPause } from '../prompts.js';
import {
  renderBanner,
  renderDivider,
  renderMenuItem,
  renderNotice,
  renderWrappedParagraph,
} from '../terminal.js';
import type { InteractiveTerminal } from '../types.js';

export type MainMenuAction =
  'local_scan' | 'github_scan' | 'history' | 'help_settings' | 'exit' | 'interrupt';

export async function showMainMenuScreen(terminal: InteractiveTerminal): Promise<MainMenuAction> {
  terminal.write(renderBanner(terminal, 'InitScope', 'Repository Readiness Scanner'));
  terminal.write('\n');
  terminal.write(renderWrappedParagraph(terminal, 'What would you like to do?'));
  terminal.write('\n');
  terminal.write(
    renderMenuItem(
      terminal,
      1,
      'Scan a Local Project',
      'Analyze a project directory on this machine.',
    ),
  );
  terminal.write(
    renderMenuItem(
      terminal,
      2,
      'Scan a GitHub Repository',
      'Public GitHub repository scanning (not yet available).',
    ),
  );
  terminal.write(
    renderMenuItem(terminal, 3, 'Scan History', 'View your previous local repository scans.'),
  );
  terminal.write(
    renderMenuItem(
      terminal,
      4,
      'Help and Settings',
      'View usage information and session scan defaults.',
    ),
  );
  terminal.write(renderMenuItem(terminal, 5, 'Exit', 'Close InitScope.'));
  terminal.write('\n');
  terminal.write(renderDivider(terminal, '='));

  const choice = await promptMenuChoice(terminal, '  Select an option [1-5]: ', 5);
  if (choice.kind === 'interrupt') {
    return 'interrupt';
  }
  if (choice.kind === 'cancel') {
    return 'exit';
  }

  switch (choice.choice) {
    case 1:
      return 'local_scan';
    case 2:
      return 'github_scan';
    case 3:
      return 'history';
    case 4:
      return 'help_settings';
    default:
      return 'exit';
  }
}

export async function showGitHubNotAvailableScreen(
  terminal: InteractiveTerminal,
): Promise<'back' | 'interrupt'> {
  terminal.write(renderBanner(terminal, 'GitHub Repository Scan'));
  terminal.write('\n');
  terminal.write(
    renderNotice(
      terminal,
      'info',
      'Public GitHub repository scanning is not yet available in this version.',
      'Remote repository acquisition is planned for Phase 14. Use "Scan a Local Project" for local directories.',
    ),
  );
  terminal.write('\n');
  terminal.write(renderDivider(terminal));

  const pause = await promptPause(terminal, '  Press Enter to return to the main menu: ');
  return pause === 'interrupt' ? 'interrupt' : 'back';
}
