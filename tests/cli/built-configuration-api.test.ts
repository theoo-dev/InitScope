import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);

describe('compiled configuration cross-validation API', () => {
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), 'initscope-built-cfg-'));
    await writeFile(
      path.join(tempRoot, 'package.json'),
      JSON.stringify({
        name: 'cfg-demo',
        engines: { node: '>=22' },
        packageManager: 'pnpm@9.0.0',
      }),
      'utf8',
    );
    await writeFile(path.join(tempRoot, 'package-lock.json'), '{}', 'utf8');
    await writeFile(path.join(tempRoot, '.nvmrc'), '18.20.0\n', 'utf8');
    await writeFile(path.join(tempRoot, 'README.md'), 'Requires Node.js 18.\n', 'utf8');
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it('exports configuration cross-validation helpers from dist/index.js and executes from an unrelated cwd', async () => {
    const indexUrl = pathToFileURL(path.resolve('dist/index.js')).href;

    const script = [
      `import { DEFAULT_CONFIGURATION_LIMITS, createScanReport, discoverRepository, evaluateConfigurationCrossValidation, parseRepositoryMetadata, validateScanReport } from ${JSON.stringify(indexUrl)};`,
      `const discovery = await discoverRepository(${JSON.stringify(tempRoot)});`,
      'const metadata = await parseRepositoryMetadata(discovery);',
      'const result = await evaluateConfigurationCrossValidation(discovery, metadata);',
      'const report = createScanReport({ tool: { name: "InitScope", version: "0.0.0" }, ruleSetVersion: "1.0.0", project: { name: "cfg-demo" }, profiles: ["node"], timestamp: "2026-12-28T06:00:00.000Z", findings: result.findings });',
      'const validation = validateScanReport(report);',
      'console.log(JSON.stringify({',
      '  maxFindings: DEFAULT_CONFIGURATION_LIMITS.maxFindings,',
      '  ruleIds: result.findings.map((f) => f.ruleId),',
      '  validReport: validation.valid,',
      '}));',
    ].join(' ');

    const { stdout } = await execFileAsync(
      process.execPath,
      ['--input-type=module', '-e', script],
      { cwd: tmpdir() },
    );

    expect(JSON.parse(stdout.trim())).toEqual({
      maxFindings: 500,
      ruleIds: ['CFG001', 'RNT001'],
      validReport: true,
    });
  });
});
