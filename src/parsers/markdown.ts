import { directoryOf, sanitizeInlineText } from './helpers.js';
import {
  DEFAULT_PARSER_LIMITS,
  type MarkdownCodeBlock,
  type MarkdownDocumentKind,
  type MarkdownDocumentMetadata,
  type MarkdownHeading,
  type ParserDiagnostic,
} from './types.js';

export interface MarkdownParseResult {
  readonly metadata: MarkdownDocumentMetadata;
  readonly diagnostics: readonly ParserDiagnostic[];
  readonly truncated: boolean;
}

const FENCE_OPEN_PATTERN = /^\s{0,3}(`{3,}|~{3,})([^\r\n]*)$/;
const ATX_HEADING_PATTERN = /^\s{0,3}(#{1,6})(?:\s+(.*?))?(?:\s+#+\s*)?$/;

/**
 * Bounded structural Markdown parser for README and CONTRIBUTING documents.
 * Does not store raw document contents or interpret/execute commands.
 */
export function parseMarkdownDocument(
  content: string,
  sourcePath: string,
  kind: MarkdownDocumentKind,
  options: { readonly maxEntriesPerDocument?: number } = {},
): MarkdownParseResult {
  const maxEntries = options.maxEntriesPerDocument ?? DEFAULT_PARSER_LIMITS.maxEntriesPerDocument;
  const directory = directoryOf(sourcePath);
  const id = `markdown:${sourcePath}`;
  const diagnostics: ParserDiagnostic[] = [];

  const normalized = content.startsWith('\uFEFF') ? content.slice(1) : content;
  if (normalized.length === 0) {
    return {
      metadata: {
        id,
        sourcePath,
        directory,
        kind,
        headings: [],
        codeBlocks: [],
        lineCount: 0,
        truncated: false,
      },
      diagnostics,
      truncated: false,
    };
  }

  const trimmedTrailingEol = normalized.replace(/\r?\n$/, '');
  const lines = trimmedTrailingEol.split(/\r?\n/);

  const headings: MarkdownHeading[] = [];
  const codeBlocks: MarkdownCodeBlock[] = [];
  let title: string | undefined;
  let truncated = false;
  let headingLimitRecorded = false;
  let codeBlockLimitRecorded = false;

  let activeFence:
    | {
        readonly char: '`' | '~';
        readonly closePattern: RegExp;
        readonly startLine: number;
        readonly language?: string;
      }
    | undefined;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const lineNum = idx + 1;
    const line = lines[idx] ?? '';

    if (activeFence !== undefined) {
      if (activeFence.closePattern.test(line)) {
        const innerLineCount = Math.max(0, lineNum - activeFence.startLine - 1);
        if (codeBlocks.length < maxEntries) {
          codeBlocks.push({
            ...(activeFence.language !== undefined ? { language: activeFence.language } : {}),
            fenceChar: activeFence.char,
            startLine: activeFence.startLine,
            endLine: lineNum,
            lineCount: innerLineCount,
            unclosed: false,
          });
        } else if (!codeBlockLimitRecorded) {
          truncated = true;
          codeBlockLimitRecorded = true;
          diagnostics.push({
            code: 'LIMIT_REACHED',
            message: `Truncated Markdown code blocks to ${maxEntries} entries.`,
            source: sourcePath,
            line: activeFence.startLine,
          });
        }
        activeFence = undefined;
      }
      continue;
    }

    const fenceMatch = FENCE_OPEN_PATTERN.exec(line);
    if (fenceMatch?.[1] !== undefined) {
      const marker = fenceMatch[1];
      const fenceChar: '`' | '~' = marker[0] === '~' ? '~' : '`';
      const rawInfo = fenceMatch[2] ?? '';
      // Backtick info strings may not contain backticks per CommonMark (check raw text before truncation)
      if (fenceChar === '`' && rawInfo.includes('`')) {
        continue;
      }
      const info = sanitizeInlineText(rawInfo, 64);
      const languageToken = info.split(' ')[0];
      const language =
        languageToken !== undefined && languageToken.length > 0
          ? languageToken.toLowerCase()
          : undefined;
      activeFence = {
        char: fenceChar,
        closePattern: new RegExp(`^\\s{0,3}${fenceChar}{${marker.length},}\\s*$`),
        startLine: lineNum,
        ...(language !== undefined ? { language } : {}),
      };
      continue;
    }

    const headingMatch = ATX_HEADING_PATTERN.exec(line);
    if (headingMatch?.[1] !== undefined) {
      const level = headingMatch[1].length as 1 | 2 | 3 | 4 | 5 | 6;
      const text = sanitizeInlineText(headingMatch[2] ?? '', 200);
      if (title === undefined && level === 1 && text.length > 0) {
        title = text;
      }
      if (headings.length < maxEntries) {
        headings.push({ level, text, line: lineNum });
      } else if (!headingLimitRecorded) {
        truncated = true;
        headingLimitRecorded = true;
        diagnostics.push({
          code: 'LIMIT_REACHED',
          message: `Truncated Markdown headings to ${maxEntries} entries.`,
          source: sourcePath,
          line: lineNum,
        });
      }
    }
  }

  if (activeFence !== undefined) {
    diagnostics.push({
      code: 'UNCLOSED_CODE_FENCE',
      message: `Unclosed fenced code block opened at line ${activeFence.startLine}.`,
      source: sourcePath,
      line: activeFence.startLine,
    });
    if (codeBlocks.length < maxEntries) {
      codeBlocks.push({
        ...(activeFence.language !== undefined ? { language: activeFence.language } : {}),
        fenceChar: activeFence.char,
        startLine: activeFence.startLine,
        lineCount: Math.max(0, lines.length - activeFence.startLine),
        unclosed: true,
      });
    } else if (!codeBlockLimitRecorded) {
      truncated = true;
      diagnostics.push({
        code: 'LIMIT_REACHED',
        message: `Truncated Markdown code blocks to ${maxEntries} entries.`,
        source: sourcePath,
        line: activeFence.startLine,
      });
    }
  }

  return {
    metadata: {
      id,
      sourcePath,
      directory,
      kind,
      ...(title !== undefined ? { title } : {}),
      headings,
      codeBlocks,
      lineCount: lines.length,
      truncated,
    },
    diagnostics,
    truncated,
  };
}
