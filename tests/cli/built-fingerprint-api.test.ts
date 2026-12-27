import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);

describe('compiled fingerprint API', () => {
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), 'initscope-built-fingerprint-'));
    await writeFile(path.join(tempRoot, 'package.json'), '{"name":"demo"}\n', 'utf8');
    await writeFile(path.join(tempRoot, 'composer.json'), '{"name":"demo/api"}\n', 'utf8');
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it('exports fingerprinting and profile helpers from dist/index.js and executes from an unrelated cwd', async () => {
    const indexUrl = pathToFileURL(path.resolve('dist/index.js')).href;

    const script = [
      `import { discoverRepository, fingerprintRepository, listProfiles, selectProfiles } from ${JSON.stringify(indexUrl)};`,
      `const discovery = await discoverRepository(${JSON.stringify(tempRoot)});`,
      'const fp = fingerprintRepository(discovery);',
      'const sel = selectProfiles(fp);',
      'console.log(JSON.stringify({',
      '  profileCount: listProfiles().length,',
      '  detected: fp.detectedEcosystems,',
      '  primary: sel.primaryProfile,',
      '  selected: sel.selectedProfiles,',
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
      profileCount: 7,
      detected: ['node', 'php'],
      primary: 'full-stack',
      selected: ['node', 'php', 'full-stack'],
    });
  });
});
