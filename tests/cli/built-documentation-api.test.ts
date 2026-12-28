import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);

describe('compiled documentation API', () => {
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), 'initscope-built-doc-'));
    await writeFile(
      path.join(tempRoot, 'package.json'),
      JSON.stringify({ name: 'doc-demo', scripts: { build: 'tsc' } }),
      'utf8',
    );
    await writeFile(path.join(tempRoot, 'package-lock.json'), '{}', 'utf8');
    await writeFile(
      path.join(tempRoot, 'README.md'),
      'Run `npm run build` and `npm run missing`. Copy `.env.example`.\n',
      'utf8',
    );
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it('exports documentation consistency helpers from dist/index.js and executes from an unrelated cwd', async () => {
    const indexUrl = pathToFileURL(path.resolve('dist/index.js')).href;

    const script = [
      `import { DEFAULT_DOCUMENTATION_LIMITS, createScanReport, discoverRepository, evaluateDocumentationConsistency, parseRepositoryMetadata, validateScanReport } from ${JSON.stringify(indexUrl)};`,
      `const discovery = await discoverRepository(${JSON.stringify(tempRoot)});`,
      'const metadata = await parseRepositoryMetadata(discovery);',
      'const result = await evaluateDocumentationConsistency(discovery, metadata);',
      'const report = createScanReport({ tool: { name: "InitScope", version: "0.0.0" }, ruleSetVersion: "1.0.0", project: { name: "doc-demo" }, profiles: ["node"], timestamp: "2026-12-28T05:30:00.000Z", findings: result.findings });',
      'const validation = validateScanReport(report);',
      'console.log(JSON.stringify({',
      '  maxDocuments: DEFAULT_DOCUMENTATION_LIMITS.maxDocuments,',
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
      maxDocuments: 25,
      ruleIds: ['DOC001', 'DOC004'],
      validReport: true,
    });
  });
});
