import { ANSI, wrapSegment } from '../../core/reports/terminal-format.js';
import type { ScanProgressCallback, ScanProgressEvent } from '../../core/scanner/index.js';
import { styleText } from './terminal.js';
import type { InteractiveTerminal } from './types.js';

export interface FormatProgressOptions {
  readonly color: boolean;
  readonly width: number;
}

/**
 * Formats a real scanner stage transition for interactive terminal display.
 * Wraps safely within `options.width` and emits zero ANSI codes when `color` is false.
 */
export function formatProgressLine(
  event: ScanProgressEvent,
  options: FormatProgressOptions,
): string {
  const prefixPlain = `[${event.step}/${event.totalSteps}] `;
  const suffix = event.status === 'skipped' ? ' (skipped)' : '...';
  const bodyPlain = `${event.label}${suffix}`;

  const firstAvail = Math.max(10, options.width - 2 - prefixPlain.length);
  const contIndent = ' '.repeat(2 + prefixPlain.length);
  const contAvail = Math.max(10, options.width - contIndent.length);

  const wrapped = wrapSegment(bodyPlain, firstAvail, contAvail);
  const prefixStyled = styleText(
    options.color,
    event.status === 'skipped' ? ANSI.dim : ANSI.cyan,
    prefixPlain.trimEnd(),
  );
  const firstBody =
    event.status === 'skipped'
      ? styleText(options.color, ANSI.dim, wrapped[0] ?? '')
      : (wrapped[0] ?? '');

  const lines = [`  ${prefixStyled} ${firstBody}`];
  for (let i = 1; i < wrapped.length; i += 1) {
    const piece = wrapped[i] ?? '';
    lines.push(
      `${contIndent}${event.status === 'skipped' ? styleText(options.color, ANSI.dim, piece) : piece}`,
    );
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Creates a `ScanProgressCallback` bound to an `InteractiveTerminal`.
 * Emits one line when each real pipeline stage starts or is skipped.
 */
export function createInteractiveProgressCallback(
  terminal: InteractiveTerminal,
): ScanProgressCallback {
  return (event: ScanProgressEvent): void => {
    if (event.status === 'completed') {
      return;
    }
    terminal.write(
      formatProgressLine(event, {
        color: terminal.color,
        width: terminal.getWidth(),
      }),
    );
  };
}
