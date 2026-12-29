import readline from 'node:readline';

import { ANSI, normalizeWidth, wrapSegment } from '../../core/reports/terminal-format.js';
import { shouldUseTerminalColor } from '../../core/reports/index.js';
import type { InteractiveTerminal, LineReadResult } from './types.js';

export interface NodeInteractiveTerminalOptions {
  readonly stdin?: NodeJS.ReadStream;
  readonly stdout?: (chunk: string) => void;
  readonly isTTY?: boolean;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly width?: number;
  readonly getColumns?: () => number | undefined;
}

interface KeypressEvent {
  readonly name?: string;
  readonly ctrl?: boolean;
  readonly meta?: boolean;
  readonly sequence?: string;
}

function isPrintableSequence(seq: string): boolean {
  if (seq.length === 0) {
    return false;
  }
  for (const ch of seq) {
    const code = ch.codePointAt(0);
    if (code === undefined || code < 0x20 || code === 0x7f) {
      return false;
    }
  }
  return true;
}

function stripControlChars(segment: string): string {
  const withoutOscAndAnsi = segment
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/(?:\u001b\[|\u009b)[0-9;?]*[ -/]*[@-~]|\u001b[@-Z\\-_]/g, '');
  let result = '';
  for (const ch of withoutOscAndAnsi) {
    const code = ch.codePointAt(0);
    if (code !== undefined && code >= 0x20 && code !== 0x7f && (code < 0x80 || code > 0x9f)) {
      result += ch;
    }
  }
  return result;
}

function appendWrapped(lines: string[], text: string, indent: string, width: number): void {
  const avail = Math.max(10, width - indent.length);
  for (const wrapped of wrapSegment(text, avail)) {
    lines.push(`${indent}${wrapped}`);
  }
}

export function styleText(color: boolean, code: string, text: string): string {
  return color ? `${code}${text}${ANSI.reset}` : text;
}

export function renderDivider(terminal: InteractiveTerminal, char = '-'): string {
  const line = char.repeat(terminal.getWidth());
  return `${styleText(terminal.color, ANSI.dim, line)}\n`;
}

export function renderBanner(
  terminal: InteractiveTerminal,
  title: string,
  subtitle?: string,
): string {
  const width = terminal.getWidth();
  const bar = '='.repeat(width);
  const lines: string[] = [styleText(terminal.color, ANSI.cyan, bar)];

  const center = (value: string): string => {
    if (value.length >= width) {
      return wrapSegment(value, width).join('\n');
    }
    const pad = Math.floor((width - value.length) / 2);
    return `${' '.repeat(pad)}${value}`;
  };

  lines.push(styleText(terminal.color, ANSI.bold, center(title)));
  if (subtitle !== undefined) {
    lines.push(styleText(terminal.color, ANSI.dim, center(subtitle)));
  }
  lines.push(styleText(terminal.color, ANSI.cyan, bar));
  return `\n${lines.join('\n')}\n`;
}

export function renderSectionHeader(terminal: InteractiveTerminal, title: string): string {
  const width = terminal.getWidth();
  const lines: string[] = [];
  appendWrapped(lines, title, '', width);
  return `\n${lines.map((line) => styleText(terminal.color, ANSI.bold, line)).join('\n')}\n`;
}

export function renderWrappedParagraph(
  terminal: InteractiveTerminal,
  text: string,
  indent = '  ',
  colorCode?: string,
): string {
  const width = terminal.getWidth();
  const lines: string[] = [];
  for (const paragraph of text.split(/\r?\n/)) {
    if (paragraph.length === 0) {
      lines.push('');
      continue;
    }
    appendWrapped(lines, paragraph, indent, width);
  }
  const rendered = lines.join('\n');
  return colorCode !== undefined
    ? `${styleText(terminal.color, colorCode, rendered)}\n`
    : `${rendered}\n`;
}

export function renderNotice(
  terminal: InteractiveTerminal,
  kind: 'info' | 'success' | 'warning' | 'error',
  message: string,
  hint?: string,
): string {
  const colorCode =
    kind === 'error'
      ? ANSI.red
      : kind === 'warning'
        ? ANSI.yellow
        : kind === 'success'
          ? ANSI.green
          : ANSI.cyan;
  let out = renderWrappedParagraph(terminal, message, '  ', colorCode);
  if (hint !== undefined) {
    out += renderWrappedParagraph(terminal, `Hint: ${hint}`, '  ', ANSI.dim);
  }
  return out;
}

export function renderMenuItem(
  terminal: InteractiveTerminal,
  number: number,
  label: string,
  description?: string,
): string {
  const width = terminal.getWidth();
  const prefix = `[${number}] `;
  const indent = '  ';
  const lines: string[] = [];
  const firstAvail = Math.max(10, width - indent.length - prefix.length);
  const contIndent = ' '.repeat(indent.length + prefix.length);
  const contAvail = Math.max(10, width - contIndent.length);

  const wrappedLabel = wrapSegment(label, firstAvail, contAvail);
  lines.push(
    `${indent}${styleText(terminal.color, ANSI.bold, prefix.trimEnd())} ${wrappedLabel[0] ?? ''}`,
  );
  for (let i = 1; i < wrappedLabel.length; i += 1) {
    lines.push(`${contIndent}${wrappedLabel[i] ?? ''}`);
  }

  if (description !== undefined) {
    const descLines: string[] = [];
    appendWrapped(descLines, description, contIndent, width);
    for (const dLine of descLines) {
      lines.push(styleText(terminal.color, ANSI.dim, dLine));
    }
  }

  return `${lines.join('\n')}\n`;
}

/**
 * Creates a Node.js-backed `InteractiveTerminal` using built-in `readline` and
 * `process.stdin` / `process.stdout` with zero external UI dependencies.
 *
 * Raw mode and `SIGINT` listeners are strictly scoped to active reads / active
 * operations and are always restored on completion, cancellation, or cleanup.
 */
export function createNodeInteractiveTerminal(
  options: NodeInteractiveTerminalOptions = {},
): InteractiveTerminal {
  const stdin = options.stdin ?? process.stdin;
  const write = options.stdout ?? ((chunk: string) => process.stdout.write(chunk));
  const isTTY = options.isTTY ?? Boolean(stdin.isTTY && process.stdout.isTTY);
  const color = shouldUseTerminalColor({
    isTTY,
    env: options.env ?? process.env,
  });
  const getColumns = options.getColumns ?? (() => process.stdout.columns);

  let cleanedUp = false;
  let rawModeEnabledByUs = false;
  let activeSigintListener: (() => void) | undefined;
  let activeReadCancel: (() => void) | undefined;

  const restoreRawMode = (): void => {
    if (rawModeEnabledByUs && typeof stdin.setRawMode === 'function') {
      try {
        stdin.setRawMode(false);
      } catch {
        // Best-effort terminal restoration.
      }
      rawModeEnabledByUs = false;
    }
  };

  const removeActiveInterrupt = (): void => {
    if (activeSigintListener !== undefined) {
      process.off('SIGINT', activeSigintListener);
      activeSigintListener = undefined;
    }
  };

  const registerScopedInterrupt = (handler: () => void): (() => void) => {
    removeActiveInterrupt();
    const listener = (): void => {
      handler();
    };
    activeSigintListener = listener;
    process.on('SIGINT', listener);

    return () => {
      if (activeSigintListener === listener) {
        process.off('SIGINT', listener);
        activeSigintListener = undefined;
      }
    };
  };

  const readLineRaw = async (promptText: string): Promise<LineReadResult> => {
    readline.emitKeypressEvents(stdin);
    write(promptText);

    const bufferChars: string[] = [];
    const supportsRaw = typeof stdin.setRawMode === 'function';
    if (supportsRaw) {
      try {
        stdin.setRawMode(true);
        rawModeEnabledByUs = true;
      } catch {
        // Fall back to cooked keypress input with an explicit scoped SIGINT handler below.
      }
    }

    if (typeof stdin.resume === 'function') {
      stdin.resume();
    }

    return new Promise<LineReadResult>((resolve) => {
      let settled = false;
      let disposeFallbackSigint: (() => void) | undefined;

      const finish = (result: LineReadResult, echoNewline: boolean): void => {
        if (settled) {
          return;
        }
        settled = true;
        activeReadCancel = undefined;
        disposeFallbackSigint?.();
        disposeFallbackSigint = undefined;
        stdin.off('keypress', onKeypress);
        stdin.off('end', onEnd);
        stdin.off('close', onEnd);
        restoreRawMode();
        if (echoNewline) {
          write('\n');
        }
        resolve(result);
      };

      const onEnd = (): void => {
        finish({ kind: 'interrupt' }, true);
      };

      const onKeypress = (str: string | undefined, key: KeypressEvent | undefined): void => {
        const sequence = key?.sequence ?? str ?? '';

        if ((key?.ctrl === true && key.name === 'c') || sequence === '\u0003') {
          finish({ kind: 'interrupt' }, true);
          return;
        }

        if (key?.name === 'escape' || sequence === '\u001b') {
          finish({ kind: 'cancel' }, true);
          return;
        }

        const textToInsert = str ?? sequence;

        // Ignore other control/meta key combinations (including meta+return '\x1b\r', meta+enter '\x1b\n', ctrl+return).
        if (key?.ctrl === true || key?.meta === true) {
          return;
        }

        if (
          key?.name === 'return' ||
          key?.name === 'enter' ||
          sequence === '\r' ||
          sequence === '\n'
        ) {
          finish({ kind: 'value', value: bufferChars.join('') }, true);
          return;
        }

        if (key?.name === 'backspace' || sequence === '\u0008' || sequence === '\u007f') {
          if (bufferChars.length > 0) {
            bufferChars.pop();
            write('\b \b');
          }
          return;
        }

        // Handle multi-character paste chunks containing line breaks without concatenating lines.
        if (
          textToInsert.length > 1 &&
          (textToInsert.includes('\r') || textToInsert.includes('\n'))
        ) {
          const cleanedSegments = textToInsert.split(/\r\n|\r|\n/).map(stripControlChars);
          if (cleanedSegments.slice(1).some((part) => part.trim().length > 0)) {
            finish(
              {
                kind: 'value',
                value: `${bufferChars.join('')}${cleanedSegments.join('\n')}`,
              },
              true,
            );
            return;
          }
          const firstSegment = cleanedSegments[0] ?? '';
          if (firstSegment.length > 0) {
            bufferChars.push(...Array.from(firstSegment));
            write(firstSegment);
          }
          finish({ kind: 'value', value: bufferChars.join('') }, true);
          return;
        }

        if (textToInsert.length === 0) {
          return;
        }

        // Support single-line Windows PowerShell multi-character paste chunks safely.
        if (isPrintableSequence(textToInsert)) {
          const chars = Array.from(textToInsert);
          bufferChars.push(...chars);
          write(textToInsert);
        }
      };

      if (!rawModeEnabledByUs) {
        disposeFallbackSigint = registerScopedInterrupt(() => {
          finish({ kind: 'interrupt' }, true);
        });
      }

      activeReadCancel = () => {
        finish({ kind: 'interrupt' }, false);
      };
      stdin.on('keypress', onKeypress);
      stdin.once('end', onEnd);
      stdin.once('close', onEnd);
    });
  };

  const readLineFallback = async (promptText: string): Promise<LineReadResult> => {
    const rl = readline.createInterface({
      input: stdin,
      terminal: false,
    });
    write(promptText);

    return new Promise<LineReadResult>((resolve) => {
      let settled = false;
      const disposeSigint = registerScopedInterrupt(() => {
        finish({ kind: 'interrupt' });
      });

      const finish = (result: LineReadResult): void => {
        if (settled) {
          return;
        }
        settled = true;
        activeReadCancel = undefined;
        disposeSigint();
        rl.removeAllListeners('line');
        rl.removeAllListeners('close');
        rl.removeAllListeners('SIGINT');
        rl.close();
        resolve(result);
      };

      activeReadCancel = () => {
        finish({ kind: 'interrupt' });
      };
      rl.once('SIGINT', () => finish({ kind: 'interrupt' }));
      rl.once('line', (line: string) => {
        if (line === '\u001b') {
          finish({ kind: 'cancel' });
          return;
        }
        finish({ kind: 'value', value: line });
      });
      rl.once('close', () => finish({ kind: 'interrupt' }));
    });
  };

  return {
    isTTY,
    color,

    getWidth(): number {
      return normalizeWidth(options.width ?? getColumns());
    },

    write,

    async readLine(promptText: string): Promise<LineReadResult> {
      if (isTTY && typeof stdin.setRawMode === 'function') {
        return readLineRaw(promptText);
      }
      return readLineFallback(promptText);
    },

    onInterrupt(handler: () => void): () => void {
      return registerScopedInterrupt(handler);
    },

    cleanup(): void {
      if (cleanedUp) {
        return;
      }
      cleanedUp = true;
      activeReadCancel?.();
      activeReadCancel = undefined;
      removeActiveInterrupt();
      restoreRawMode();
      if (typeof stdin.pause === 'function') {
        stdin.pause();
      }
    },
  };
}
