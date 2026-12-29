import {
  ANSI,
  formatHistoryProjectLabel,
  formatWrappedField,
  normalizeWidth,
  wrapSegment,
} from '../reports/terminal-format.js';
import { formatShortHistoryId } from './storage.js';
import type { ListHistoryResult, RenderHistoryListOptions } from './types.js';

const TABLE_MIN_WIDTH = 80;

/**
 * Pure terminal renderer for local scan history listings.
 * Always wraps plain text before applying ANSI styles and never prints local paths.
 */
export function renderHistoryList(
  result: ListHistoryResult,
  options: RenderHistoryListOptions = {},
): string {
  const useColor = options.color === true;
  const width = normalizeWidth(options.width);
  const style = (code: string, text: string): string =>
    useColor ? `${code}${text}${ANSI.reset}` : text;

  const divider = style(ANSI.dim, '-'.repeat(width));
  const lines: string[] = [];

  if (result.entries.length === 0) {
    lines.push(
      ...wrapSegment('InitScope — Local Scan History', width).map((l) => style(ANSI.bold, l)),
    );
    lines.push(divider);
    lines.push(
      ...wrapSegment(
        'No local scan history found. Run "initscope scan [path]" or "initscope scan --repo <owner/repo>" to record a scan.',
        width,
      ),
    );
    return `${lines.join('\n')}\n`;
  }

  const title = `InitScope — Local Scan History (showing ${result.entries.length} of ${result.totalValidCount})`;
  lines.push(...wrapSegment(title, width).map((l) => style(ANSI.bold, l)));
  lines.push(divider);

  if (width >= TABLE_MIN_WIDTH) {
    const idWidth = 8;
    const timestampWidth = Math.max(
      24,
      ...result.entries.map((entry) => entry.report.timestamp.length),
    );
    const errWidth = Math.max(
      3,
      ...result.entries.map((entry) => String(entry.report.summary.errors).length),
    );
    const warnWidth = Math.max(
      4,
      ...result.entries.map((entry) => String(entry.report.summary.warnings).length),
    );
    const gap = '  ';
    const fixedWidth = idWidth + timestampWidth + errWidth + warnWidth + gap.length * 5;
    const remaining = Math.max(20, width - fixedWidth);
    const projectWidth = Math.max(12, Math.floor(remaining * 0.6));
    const profilesWidth = Math.max(8, remaining - projectWidth);

    const headerPlain = [
      'ID'.padEnd(idWidth),
      'Timestamp'.padEnd(timestampWidth),
      'Project'.padEnd(projectWidth),
      'Profiles'.padEnd(profilesWidth),
      'Err'.padStart(errWidth),
      'Warn'.padStart(warnWidth),
    ].join(gap);
    lines.push(style(ANSI.bold, headerPlain));
    lines.push(divider);

    for (const entry of result.entries) {
      const shortId = formatShortHistoryId(entry.id).slice(0, idWidth);
      const timestamp = entry.report.timestamp;
      const projectLines = wrapSegment(formatHistoryProjectLabel(entry.report), projectWidth);
      const profileLines = wrapSegment(entry.report.profiles.join(', '), profilesWidth);
      const rowCount = Math.max(projectLines.length, profileLines.length);
      const errCount = String(entry.report.summary.errors);
      const warnCount = String(entry.report.summary.warnings);

      for (let row = 0; row < rowCount; row += 1) {
        const idCol = row === 0 ? shortId.padEnd(idWidth) : ' '.repeat(idWidth);
        const tsCol = row === 0 ? timestamp.padEnd(timestampWidth) : ' '.repeat(timestampWidth);
        const projCol = (projectLines[row] ?? '').padEnd(projectWidth);
        const profCol = (profileLines[row] ?? '').padEnd(profilesWidth);
        const errPlain = row === 0 ? errCount.padStart(errWidth) : ' '.repeat(errWidth);
        const warnPlain = row === 0 ? warnCount.padStart(warnWidth) : ' '.repeat(warnWidth);

        const idStyled = row === 0 ? style(ANSI.cyan, idCol) : idCol;
        const errStyled =
          row === 0 && entry.report.summary.errors > 0 ? style(ANSI.red, errPlain) : errPlain;
        const warnStyled =
          row === 0 && entry.report.summary.warnings > 0
            ? style(ANSI.yellow, warnPlain)
            : warnPlain;

        lines.push([idStyled, tsCol, projCol, profCol, errStyled, warnStyled].join(gap));
      }
    }
  } else {
    for (const [i, entry] of result.entries.entries()) {
      if (i > 0) {
        lines.push('');
      }
      const shortId = formatShortHistoryId(entry.id);
      const headerPlain = `[${shortId}] ${entry.report.timestamp}`;
      if (headerPlain.length <= width) {
        lines.push(`${style(ANSI.cyan, `[${shortId}]`)} ${entry.report.timestamp}`);
      } else {
        lines.push(style(ANSI.cyan, `[${shortId}]`));
        lines.push(...wrapSegment(entry.report.timestamp, width - 2).map((l) => `  ${l}`));
      }

      lines.push(
        ...formatWrappedField(
          'Project',
          formatHistoryProjectLabel(entry.report),
          '  ',
          width,
          (t) => style(ANSI.dim, t),
        ),
      );
      lines.push(
        ...formatWrappedField('Profiles', entry.report.profiles.join(', '), '  ', width, (t) =>
          style(ANSI.dim, t),
        ),
      );
      const counts = `Errors: ${entry.report.summary.errors}  |  Warnings: ${entry.report.summary.warnings}`;
      lines.push(...wrapSegment(counts, width - 2).map((l) => `  ${l}`));
    }
  }

  return `${lines.join('\n')}\n`;
}
