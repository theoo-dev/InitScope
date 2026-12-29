import type { ScanReport, ScanReportSource } from '../domain/index.js';

export const DEFAULT_TERMINAL_WIDTH = 80;
export const MIN_TERMINAL_WIDTH = 40;

/**
 * Formats canonical report source provenance for terminal and interactive display.
 */
export function formatReportSourceSummary(source: ScanReportSource | undefined): string {
  if (source?.kind === 'github') {
    return `GitHub (${source.repository} | ref: ${source.requestedRef} | commit: ${source.resolvedCommit.slice(0, 12)})`;
  }
  if (source?.kind === 'local') {
    return 'Local';
  }
  return 'Legacy (schema 1.0)';
}

/**
 * Formats a compact project/source label for scan history listings.
 */
export function formatHistoryProjectLabel(report: Pick<ScanReport, 'project' | 'source'>): string {
  const { source, project } = report;
  if (source?.kind === 'github') {
    return `${source.repository} (${source.requestedRef}@${source.resolvedCommit.slice(0, 7)})`;
  }
  return project.name;
}

export const ANSI = {
  reset: '\u001b[0m',
  bold: '\u001b[1m',
  dim: '\u001b[2m',
  red: '\u001b[31m',
  yellow: '\u001b[33m',
  cyan: '\u001b[36m',
  green: '\u001b[32m',
  gray: '\u001b[90m',
} as const;

export function normalizeWidth(rawWidth: number | undefined): number {
  if (rawWidth === undefined || !Number.isFinite(rawWidth)) {
    return DEFAULT_TERMINAL_WIDTH;
  }
  return Math.max(MIN_TERMINAL_WIDTH, Math.floor(rawWidth));
}

export function wrapSegment(
  text: string,
  firstLineWidth: number,
  continuationWidth: number = firstLineWidth,
): string[] {
  const effectiveFirstWidth = Math.max(1, firstLineWidth);
  const effectiveContinuationWidth = Math.max(1, continuationWidth);
  if (text.length === 0) {
    return [''];
  }

  const lines: string[] = [];
  const words = text.split(/\s+/).filter((word) => word.length > 0);
  if (words.length === 0) {
    return [''];
  }

  const activeLimit = () => (lines.length === 0 ? effectiveFirstWidth : effectiveContinuationWidth);

  let current = '';
  for (const word of words) {
    const limit = activeLimit();
    if (word.length > limit) {
      if (current.length > 0) {
        lines.push(current);
        current = '';
      }

      let offset = 0;
      while (offset < word.length) {
        const lineLimit = activeLimit();
        const remaining = word.length - offset;
        if (remaining <= lineLimit) {
          current = word.slice(offset);
          break;
        }
        lines.push(word.slice(offset, offset + lineLimit));
        offset += lineLimit;
      }
      continue;
    }

    if (current.length === 0) {
      current = word;
    } else if (current.length + 1 + word.length <= limit) {
      current = `${current} ${word}`;
    } else {
      lines.push(current);
      current = word;
    }
  }

  if (current.length > 0) {
    lines.push(current);
  }

  return lines;
}

export function formatWrappedField(
  label: string,
  value: string,
  indent: string,
  width: number,
  colorizeLabel: (text: string) => string,
): string[] {
  const prefixPlain = `${indent}${label}: `;
  const hangingIndent = ' '.repeat(indent.length + 2);
  const firstLineAvail = Math.max(1, width - prefixPlain.length);
  const continuationAvail = Math.max(1, width - hangingIndent.length);

  const output: string[] = [];
  const paragraphs = value.split(/\r?\n/);

  for (let p = 0; p < paragraphs.length; p += 1) {
    const paragraph = paragraphs[p] ?? '';
    if (p === 0) {
      const wrapped = wrapSegment(paragraph, firstLineAvail, continuationAvail);
      const firstLine = wrapped[0] ?? '';
      output.push(
        firstLine.length > 0
          ? `${indent}${colorizeLabel(`${label}:`)} ${firstLine}`
          : `${indent}${colorizeLabel(`${label}:`)}`,
      );
      for (let i = 1; i < wrapped.length; i += 1) {
        const piece = wrapped[i] ?? '';
        output.push(piece.length > 0 ? `${hangingIndent}${piece}` : '');
      }
    } else {
      const wrapped = wrapSegment(paragraph, continuationAvail);
      for (const piece of wrapped) {
        output.push(piece.length > 0 ? `${hangingIndent}${piece}` : '');
      }
    }
  }

  return output;
}
