import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);

describe('compiled discovery API', () => {
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), 'initscope-built-discovery-'));
    await writeFile(path.join(tempRoot, 'README.md'), '# Demo\n', 'utf8');
    await writeFile(path.join(tempRoot, '.env'), 'SECRET=nope\n', 'utf8');
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it('exports discovery helpers from dist/index.js and executes safely from an unrelated cwd', async () => {
    const indexUrl = pathToFileURL(path.resolve('dist/index.js')).href;

    const script = [
      `import { DEFAULT_DISCOVERY_LIMITS, DEFAULT_EXCLUDED_DIRECTORIES, discoverRepository, readRepositoryTextFile, resolveRepositoryRoot } from ${JSON.stringify(indexUrl)};`,
      `const root = await resolveRepositoryRoot(${JSON.stringify(tempRoot)});`,
      'const discovery = await discoverRepository(root);',
      'const readme = await readRepositoryTextFile(discovery, "README.md");',
      'const envFile = await readRepositoryTextFile(discovery, ".env");',
      'console.log(JSON.stringify({',
      '  defaults: DEFAULT_DISCOVERY_LIMITS.maxFiles,',
      '  excluded: DEFAULT_EXCLUDED_DIRECTORIES.length,',
      '  paths: discovery.files.map((f) => f.path),',
      '  readmeOk: readme.ok,',
      '  envReason: envFile.ok ? null : envFile.reason,',
      '}));',
    ].join(' ');

    const { stdout } = await execFileAsync(
      process.execPath,
      ['--input-type=module', '-e', script],
      {
        cwd: tmpdir(),
      },
    );

    expect(JSON.parse(stdout.trim())).toEqual({
      defaults: 10_000,
      excluded: 6,
      paths: ['.env', 'README.md'],
      readmeOk: true,
      envReason: 'SENSITIVE_FILE_BLOCKED',
    });
  });
});
