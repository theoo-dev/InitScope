import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);

describe('compiled environment API', () => {
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), 'initscope-built-env-'));
    await writeFile(
      path.join(tempRoot, 'package.json'),
      JSON.stringify({ name: 'env-demo' }),
      'utf8',
    );
    await writeFile(path.join(tempRoot, '.env.example'), 'PORT=\n', 'utf8');
    await writeFile(
      path.join(tempRoot, 'index.js'),
      'export const x = process.env.MISSING;\n',
      'utf8',
    );
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it('exports environment consistency helpers from dist/index.js and executes from an unrelated cwd', async () => {
    const indexUrl = pathToFileURL(path.resolve('dist/index.js')).href;

    const script = [
      `import { DEFAULT_ENVIRONMENT_LIMITS, discoverRepository, evaluateEnvironmentConsistency } from ${JSON.stringify(indexUrl)};`,
      `const discovery = await discoverRepository(${JSON.stringify(tempRoot)});`,
      'const result = await evaluateEnvironmentConsistency(discovery);',
      'console.log(JSON.stringify({',
      '  maxSourceFiles: DEFAULT_ENVIRONMENT_LIMITS.maxSourceFiles,',
      '  ruleIds: result.findings.map((f) => f.ruleId),',
      '}));',
    ].join(' ');

    const { stdout } = await execFileAsync(
      process.execPath,
      ['--input-type=module', '-e', script],
      { cwd: tmpdir() },
    );

    expect(JSON.parse(stdout.trim())).toEqual({
      maxSourceFiles: 500,
      ruleIds: ['ENV001', 'ENV002'],
    });
  });
});
