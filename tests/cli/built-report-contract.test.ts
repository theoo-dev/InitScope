import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);

describe('compiled report contract', () => {
  it('loads report.schema.json and validates examples/report.example.json from an unrelated cwd', async () => {
    const validationUrl = pathToFileURL(path.resolve('dist/core/reports/validation.js')).href;
    const examplePath = path.resolve('examples/report.example.json');

    const script = [
      "import { readFileSync } from 'node:fs';",
      `import { validateScanReport } from ${JSON.stringify(validationUrl)};`,
      `const report = JSON.parse(readFileSync(${JSON.stringify(examplePath)}, 'utf8'));`,
      'const result = validateScanReport(report);',
      'if (!result.valid) { console.error(result.issues); process.exit(1); }',
      'console.log(result.report.schemaVersion, result.report.summary.total);',
    ].join(' ');

    const { stdout } = await execFileAsync(
      process.execPath,
      ['--input-type=module', '-e', script],
      {
        cwd: tmpdir(),
      },
    );

    expect(stdout.trim()).toBe('1.0 6');
  });
});
