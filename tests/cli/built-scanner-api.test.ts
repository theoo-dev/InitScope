import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);

describe('compiled scanner and reporting API', () => {
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), 'initscope-built-scanner-'));
    await writeFile(
      path.join(tempRoot, 'package.json'),
      JSON.stringify({ name: 'built-scan', scripts: { test: 'vitest' } }),
      'utf8',
    );
    await writeFile(path.join(tempRoot, 'README.md'), '```bash\nnpm run missing\n```\n', 'utf8');
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it('exports runRepositoryScan, renderTerminalReport, evaluateFailureThreshold, RULE_SET_VERSION from dist/index.js', async () => {
    const indexUrl = pathToFileURL(path.resolve('dist/index.js')).href;

    const script = [
      `import { RULE_SET_VERSION, evaluateFailureThreshold, renderTerminalReport, runRepositoryScan, serializeScanReport } from ${JSON.stringify(indexUrl)};`,
      `const result = await runRepositoryScan({ targetPath: ${JSON.stringify(tempRoot)}, toolVersion: "0.0.0", now: () => "2026-12-28T13:00:00.000Z" });`,
      'const json = JSON.parse(serializeScanReport(result.report));',
      'const term = renderTerminalReport(result.report, { color: false, width: 80 });',
      'const warnThreshold = evaluateFailureThreshold(result.report, "warning");',
      'console.log(JSON.stringify({',
      '  ruleSetVersion: json.ruleSetVersion,',
      '  expectedRuleSetVersion: RULE_SET_VERSION,',
      '  defaultExit: result.threshold.exitCode,',
      '  warnExit: warnThreshold.exitCode,',
      '  hasDoc001: term.includes("DOC001"),',
      '}));',
    ].join(' ');

    const { stdout } = await execFileAsync(
      process.execPath,
      ['--input-type=module', '-e', script],
      { cwd: tmpdir() },
    );

    expect(JSON.parse(stdout.trim())).toEqual({
      ruleSetVersion: '0.1.0',
      expectedRuleSetVersion: '0.1.0',
      defaultExit: 0,
      warnExit: 1,
      hasDoc001: true,
    });
  });
});
