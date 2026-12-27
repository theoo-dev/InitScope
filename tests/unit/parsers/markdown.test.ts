import { describe, expect, it } from 'vitest';

import { parseMarkdownDocument } from '../../../src/parsers/markdown.js';

describe('parseMarkdownDocument', () => {
  it('extracts title, nested ATX headings, and fenced code blocks while ignoring headings inside fences', () => {
    const md = [
      '# InitScope Demo',
      '',
      'Some intro text with secret=DO_NOT_STORE',
      '',
      '## Setup',
      '',
      '```bash',
      '# Not a heading',
      'npm ci',
      '```',
      '',
      '### Advanced',
      '',
      '~~~json',
      '{"ok": true}',
      '~~~',
    ].join('\n');

    const result = parseMarkdownDocument(md, 'README.md', 'readme');
    expect(result.metadata).toEqual({
      id: 'markdown:README.md',
      sourcePath: 'README.md',
      directory: '',
      kind: 'readme',
      title: 'InitScope Demo',
      headings: [
        { level: 1, text: 'InitScope Demo', line: 1 },
        { level: 2, text: 'Setup', line: 5 },
        { level: 3, text: 'Advanced', line: 12 },
      ],
      codeBlocks: [
        {
          language: 'bash',
          fenceChar: '`',
          startLine: 7,
          endLine: 10,
          lineCount: 2,
          unclosed: false,
        },
        {
          language: 'json',
          fenceChar: '~',
          startLine: 14,
          endLine: 16,
          lineCount: 1,
          unclosed: false,
        },
      ],
      lineCount: 16,
      truncated: false,
    });
    expect(JSON.stringify(result)).not.toContain('DO_NOT_STORE');
    expect(result.diagnostics).toEqual([]);
  });

  it('handles empty files, missing headings, unclosed code fences, and entry limits safely', () => {
    const empty = parseMarkdownDocument('', 'CONTRIBUTING.md', 'contributing');
    expect(empty.metadata.title).toBeUndefined();
    expect(empty.metadata.headings).toEqual([]);
    expect(empty.metadata.codeBlocks).toEqual([]);
    expect(empty.metadata.lineCount).toBe(0);

    const unclosed = parseMarkdownDocument('# Title\n```sh\necho hi\n', 'README.md', 'readme');
    expect(unclosed.metadata.codeBlocks).toEqual([
      { language: 'sh', fenceChar: '`', startLine: 2, lineCount: 1, unclosed: true },
    ]);
    expect(unclosed.diagnostics.some((d) => d.code === 'UNCLOSED_CODE_FENCE')).toBe(true);

    const manyHeadings = Array.from({ length: 10 }, (_, idx) => `## Section ${idx + 1}`).join('\n');
    const capped = parseMarkdownDocument(manyHeadings, 'README.md', 'readme', {
      maxEntriesPerDocument: 3,
    });
    expect(capped.metadata.headings).toHaveLength(3);
    expect(capped.metadata.truncated).toBe(true);
    expect(capped.diagnostics.some((d) => d.code === 'LIMIT_REACHED')).toBe(true);
  });

  it('rejects backtick fence info strings containing a backtick past column 64', () => {
    const line = `\`\`\`${'a'.repeat(80)}\`oops`;
    const md = `# Title\n${line}\n# Real Heading\n`;
    const result = parseMarkdownDocument(md, 'README.md', 'readme');
    expect(result.metadata.codeBlocks).toEqual([]);
    expect(result.metadata.headings).toEqual([
      { level: 1, text: 'Title', line: 1 },
      { level: 1, text: 'Real Heading', line: 3 },
    ]);
  });
});
