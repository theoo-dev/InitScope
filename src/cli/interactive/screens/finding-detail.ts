import type { Finding } from '../../../core/domain/index.js';
import { ANSI, formatWrappedField } from '../../../core/reports/terminal-format.js';
import { promptPause } from '../prompts.js';
import { renderBanner, renderDivider, styleText } from '../terminal.js';
import type { InteractiveTerminal } from '../types.js';

export async function showFindingDetailScreen(
  terminal: InteractiveTerminal,
  finding: Finding,
): Promise<'back' | 'interrupt'> {
  const width = terminal.getWidth();
  const labelStyle = (text: string): string => styleText(terminal.color, ANSI.bold, text);

  terminal.write(renderBanner(terminal, `Finding: ${finding.ruleId}`));
  terminal.write('\n');

  const lines: string[] = [
    ...formatWrappedField('Rule ID', finding.ruleId, '  ', width, labelStyle),
    ...formatWrappedField('Title', finding.title, '  ', width, labelStyle),
    ...formatWrappedField('Category', finding.category, '  ', width, labelStyle),
    ...formatWrappedField('Status', finding.status, '  ', width, labelStyle),
    ...formatWrappedField('Severity', finding.severity, '  ', width, labelStyle),
  ];

  if (finding.file !== undefined) {
    const location = finding.line !== undefined ? `${finding.file}:${finding.line}` : finding.file;
    lines.push(...formatWrappedField('Location', location, '  ', width, labelStyle));
  }

  if (finding.confidence !== undefined) {
    lines.push(...formatWrappedField('Confidence', finding.confidence, '  ', width, labelStyle));
  }

  lines.push(
    '',
    ...formatWrappedField('Message', finding.message, '  ', width, labelStyle),
    '',
    ...formatWrappedField('Evidence', finding.evidence, '  ', width, labelStyle),
    '',
    ...formatWrappedField('Recommendation', finding.recommendation, '  ', width, labelStyle),
  );

  terminal.write(`${lines.join('\n')}\n\n`);
  terminal.write(renderDivider(terminal));

  const pause = await promptPause(terminal, '  Press Enter to return to findings: ');
  return pause === 'interrupt' ? 'interrupt' : 'back';
}
