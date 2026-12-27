import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);

describe('compiled parsers API', () => {
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), 'initscope-built-parsers-'));
    await writeFile(
      path.join(tempRoot, 'package.json'),
      JSON.stringify({ name: 'demo-lib', exports: { '.': './dist/index.js' } }),
      'utf8',
    );
    await writeFile(path.join(tempRoot, 'README.md'), '# Demo Lib\n', 'utf8');
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it('exports metadata parser helpers from dist/index.js and executes from an unrelated cwd', async () => {
    const indexUrl = pathToFileURL(path.resolve('dist/index.js')).href;

    const script = [
      `import { DEFAULT_PARSER_LIMITS, discoverRepository, fingerprintRepository, parseRepositoryMetadata } from ${JSON.stringify(indexUrl)};`,
      `const discovery = await discoverRepository(${JSON.stringify(tempRoot)});`,
      'const fp = fingerprintRepository(discovery);',
      'const meta = await parseRepositoryMetadata(discovery, fp);',
      'console.log(JSON.stringify({',
      '  maxFiles: DEFAULT_PARSER_LIMITS.maxMetadataFiles,',
      '  nodeCount: meta.nodeProjects.length,',
      '  mdTitle: meta.markdownDocuments[0]?.title,',
      '  projectType: meta.refinedProjectClassification.projectType,',
      '}));',
    ].join(' ');

    const { stdout } = await execFileAsync(
      process.execPath,
      ['--input-type=module', '-e', script],
      { cwd: tmpdir() },
    );

    expect(JSON.parse(stdout.trim())).toEqual({
      maxFiles: 100,
      nodeCount: 1,
      mdTitle: 'Demo Lib',
      projectType: 'library',
    });
  });
});
