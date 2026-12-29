import { CliError } from '../../errors.js';
import { validateTargetDirectory, type PathAccessAdapter } from '../../path-validator.js';
import { parsePastedPathInput, promptTextInput } from '../prompts.js';
import { renderBanner, renderDivider, renderNotice, renderWrappedParagraph } from '../terminal.js';
import type { InteractiveTerminal } from '../types.js';

export type LocalProjectPromptResult =
  | { readonly kind: 'selected'; readonly targetPath: string }
  | { readonly kind: 'cancel' }
  | { readonly kind: 'interrupt' };

export interface LocalProjectScreenOptions {
  readonly cwd: string;
  readonly fsAccess?: PathAccessAdapter;
}

export async function showLocalProjectScreen(
  terminal: InteractiveTerminal,
  options: LocalProjectScreenOptions,
): Promise<LocalProjectPromptResult> {
  terminal.write(renderBanner(terminal, 'Local Project Scan'));
  terminal.write('\n');
  terminal.write(
    renderWrappedParagraph(
      terminal,
      'Enter or paste a local project directory path. Press Enter to use the current directory.',
    ),
  );
  terminal.write(renderWrappedParagraph(terminal, `Default: ${options.cwd}`, '  '));
  terminal.write(renderWrappedParagraph(terminal, '[Enter] Continue   [Esc] Cancel', '  '));
  terminal.write('\n');
  terminal.write(renderDivider(terminal));

  while (true) {
    const input = await promptTextInput(terminal, '  Project Directory: ');
    if (input.kind === 'cancel') {
      return { kind: 'cancel' };
    }
    if (input.kind === 'interrupt') {
      return { kind: 'interrupt' };
    }

    const parsed = parsePastedPathInput(input.value);
    if (parsed.isMultiline) {
      terminal.write(
        renderNotice(
          terminal,
          'error',
          'Multiline input is not allowed for a project directory path.',
          'Paste or enter a single directory path on one line.',
        ),
      );
      terminal.write('\n');
      continue;
    }

    const candidate = parsed.isExplicitlyEmptyQuoted
      ? ''
      : parsed.normalized.length === 0
        ? undefined
        : parsed.normalized;

    try {
      const targetPath = await validateTargetDirectory(candidate, {
        cwd: options.cwd,
        fsAccess: options.fsAccess,
      });
      return { kind: 'selected', targetPath };
    } catch (error) {
      if (error instanceof CliError) {
        terminal.write(renderNotice(terminal, 'error', error.message, error.hint));
      } else {
        terminal.write(
          renderNotice(
            terminal,
            'error',
            'Unable to validate the supplied directory path.',
            'Check the path and read permissions, then try again.',
          ),
        );
      }
      terminal.write('\n');
    }
  }
}
