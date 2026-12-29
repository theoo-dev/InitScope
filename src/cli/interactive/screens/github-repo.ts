import {
  SourceAcquisitionError,
  parseGitHubRef,
  parseGitHubRepositoryInput,
} from '../../../sources/index.js';
import { parsePastedPathInput, promptTextInput } from '../prompts.js';
import { renderBanner, renderDivider, renderNotice, renderWrappedParagraph } from '../terminal.js';
import type { InteractiveTerminal } from '../types.js';

export type GitHubRepoPromptResult =
  | { readonly kind: 'selected'; readonly repository: string; readonly ref?: string }
  | { readonly kind: 'cancel' }
  | { readonly kind: 'interrupt' };

export async function showGitHubRepoScreen(
  terminal: InteractiveTerminal,
): Promise<GitHubRepoPromptResult> {
  terminal.write(renderBanner(terminal, 'GitHub Repository Scan'));
  terminal.write('\n');
  terminal.write(renderWrappedParagraph(terminal, 'Enter a public GitHub repository:'));
  terminal.write(
    renderWrappedParagraph(
      terminal,
      'Formats: owner/repository or https://github.com/owner/repository',
      '  ',
    ),
  );
  terminal.write(
    renderWrappedParagraph(terminal, 'Leave reference empty to use the default branch.', '  '),
  );
  terminal.write(renderWrappedParagraph(terminal, '[Enter] Continue   [Esc] Cancel', '  '));
  terminal.write('\n');
  terminal.write(renderDivider(terminal));

  let repository: string;
  while (true) {
    const repoInput = await promptTextInput(terminal, '  Repository: ');
    if (repoInput.kind === 'cancel') {
      return { kind: 'cancel' };
    }
    if (repoInput.kind === 'interrupt') {
      return { kind: 'interrupt' };
    }

    const parsed = parsePastedPathInput(repoInput.value);
    if (parsed.isMultiline) {
      terminal.write(
        renderNotice(
          terminal,
          'error',
          'Multiline input is not allowed for a repository identifier.',
          'Paste or enter a single GitHub repository URL or owner/repository.',
        ),
      );
      terminal.write('\n');
      continue;
    }

    try {
      repository = parseGitHubRepositoryInput(parsed.normalized).fullName;
      break;
    } catch (error) {
      if (error instanceof SourceAcquisitionError) {
        terminal.write(renderNotice(terminal, 'error', error.message, error.hint));
      } else {
        terminal.write(renderNotice(terminal, 'error', 'Invalid GitHub repository input.'));
      }
      terminal.write('\n');
    }
  }

  while (true) {
    const refInput = await promptTextInput(terminal, '  Reference (optional): ');
    if (refInput.kind === 'cancel') {
      return { kind: 'cancel' };
    }
    if (refInput.kind === 'interrupt') {
      return { kind: 'interrupt' };
    }

    const parsed = parsePastedPathInput(refInput.value);
    if (parsed.isMultiline) {
      terminal.write(
        renderNotice(
          terminal,
          'error',
          'Multiline input is not allowed for a Git reference.',
          'Enter a single branch, tag, or commit SHA, or press Enter for default branch.',
        ),
      );
      terminal.write('\n');
      continue;
    }

    if (parsed.normalized.length === 0 && !parsed.isExplicitlyEmptyQuoted) {
      return { kind: 'selected', repository };
    }

    try {
      const ref = parseGitHubRef(parsed.normalized);
      return { kind: 'selected', repository, ref };
    } catch (error) {
      if (error instanceof SourceAcquisitionError) {
        terminal.write(renderNotice(terminal, 'error', error.message, error.hint));
      } else {
        terminal.write(renderNotice(terminal, 'error', 'Invalid Git reference.'));
      }
      terminal.write('\n');
    }
  }
}
