import {
  ALLOWED_FAIL_ON,
  ALLOWED_PROFILES,
  type FailOnOption,
  type ProfileOption,
} from '../options.js';
import { renderMenuItem, renderNotice, renderWrappedParagraph } from './terminal.js';
import type { InteractiveTerminal, LineReadResult } from './types.js';

export type MenuChoiceResult =
  | { readonly kind: 'selected'; readonly choice: number }
  | { readonly kind: 'cancel' }
  | { readonly kind: 'interrupt' };

export interface PromptMenuChoiceOptions {
  readonly defaultChoice?: number;
}

export interface PastedPathParseResult {
  readonly normalized: string;
  readonly isExplicitlyEmptyQuoted: boolean;
  readonly isMultiline: boolean;
}

export type SelectionResult<T> =
  | { readonly kind: 'selected'; readonly value: T }
  | { readonly kind: 'cancel' }
  | { readonly kind: 'interrupt' };

const POSITIVE_INT_PATTERN = /^[1-9]\d*$/;

/**
 * Parses a pasted directory or file path by normalizing line endings, trimming
 * surrounding whitespace, rejecting multiline input (without concatenating lines),
 * stripping matching outer double quotes (as produced by Windows Explorer
 * "Copy as path"), and distinguishing explicitly empty quotes (`""`) from
 * blank Enter input.
 */
export function parsePastedPathInput(raw: string): PastedPathParseResult {
  const trimmed = raw.replace(/\r\n?/g, '\n').trim();
  if (trimmed.includes('\n')) {
    return {
      normalized: '',
      isExplicitlyEmptyQuoted: false,
      isMultiline: true,
    };
  }
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    const inner = trimmed.slice(1, -1).trim();
    return {
      normalized: inner,
      isExplicitlyEmptyQuoted: inner.length === 0,
      isMultiline: false,
    };
  }
  return {
    normalized: trimmed,
    isExplicitlyEmptyQuoted: false,
    isMultiline: false,
  };
}

/**
 * Normalizes a pasted directory or file path by trimming surrounding whitespace
 * and removing matching outer double quotes.
 */
export function normalizePastedPath(raw: string): string {
  return parsePastedPathInput(raw).normalized;
}

export async function promptMenuChoice(
  terminal: InteractiveTerminal,
  promptLabel: string,
  maxOption: number,
  options: PromptMenuChoiceOptions = {},
): Promise<MenuChoiceResult> {
  while (true) {
    const response = await terminal.readLine(promptLabel);
    if (response.kind === 'cancel') {
      return { kind: 'cancel' };
    }
    if (response.kind === 'interrupt') {
      return { kind: 'interrupt' };
    }

    const trimmed = response.value.trim();
    if (trimmed.length === 0 && options.defaultChoice !== undefined) {
      return { kind: 'selected', choice: options.defaultChoice };
    }

    if (POSITIVE_INT_PATTERN.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= maxOption) {
        return { kind: 'selected', choice: parsed };
      }
    }

    terminal.write(
      renderNotice(
        terminal,
        'warning',
        `Invalid selection "${trimmed}". Please enter a number from 1 to ${maxOption}.`,
      ),
    );
  }
}

export async function promptTextInput(
  terminal: InteractiveTerminal,
  promptLabel: string,
): Promise<LineReadResult> {
  return terminal.readLine(promptLabel);
}

export async function promptPause(
  terminal: InteractiveTerminal,
  message = '  Press Enter to continue (Esc to go back): ',
): Promise<'continue' | 'cancel' | 'interrupt'> {
  const response = await terminal.readLine(message);
  if (response.kind === 'interrupt') {
    return 'interrupt';
  }
  if (response.kind === 'cancel') {
    return 'cancel';
  }
  return 'continue';
}

export async function promptProfileSelection(
  terminal: InteractiveTerminal,
  heading: string,
  promptPrefix: string,
): Promise<SelectionResult<ProfileOption>> {
  terminal.write('\n');
  terminal.write(renderWrappedParagraph(terminal, heading));
  for (let i = 0; i < ALLOWED_PROFILES.length; i += 1) {
    const name = ALLOWED_PROFILES[i] ?? 'auto';
    const suffix = name === 'auto' ? ' (automatic detection)' : '';
    terminal.write(renderMenuItem(terminal, i + 1, `${name}${suffix}`));
  }
  const cancelOption = ALLOWED_PROFILES.length + 1;
  terminal.write(renderMenuItem(terminal, cancelOption, 'Cancel'));

  const pick = await promptMenuChoice(
    terminal,
    `  ${promptPrefix} [1-${cancelOption}]: `,
    cancelOption,
  );
  if (pick.kind === 'interrupt') {
    return { kind: 'interrupt' };
  }
  if (pick.kind === 'cancel' || pick.choice === cancelOption) {
    return { kind: 'cancel' };
  }
  return { kind: 'selected', value: ALLOWED_PROFILES[pick.choice - 1] ?? 'auto' };
}

export async function promptFailOnSelection(
  terminal: InteractiveTerminal,
  heading: string,
  promptPrefix: string,
): Promise<SelectionResult<FailOnOption>> {
  terminal.write('\n');
  terminal.write(renderWrappedParagraph(terminal, heading));
  for (let i = 0; i < ALLOWED_FAIL_ON.length; i += 1) {
    terminal.write(renderMenuItem(terminal, i + 1, ALLOWED_FAIL_ON[i] ?? 'error'));
  }
  const cancelOption = ALLOWED_FAIL_ON.length + 1;
  terminal.write(renderMenuItem(terminal, cancelOption, 'Cancel'));

  const pick = await promptMenuChoice(
    terminal,
    `  ${promptPrefix} [1-${cancelOption}]: `,
    cancelOption,
  );
  if (pick.kind === 'interrupt') {
    return { kind: 'interrupt' };
  }
  if (pick.kind === 'cancel' || pick.choice === cancelOption) {
    return { kind: 'cancel' };
  }
  return { kind: 'selected', value: ALLOWED_FAIL_ON[pick.choice - 1] ?? 'error' };
}
