import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);

describe('compiled repository configuration API', () => {
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), 'initscope-built-config-'));
    await writeFile(
      path.join(tempRoot, 'initscope.config.json'),
      JSON.stringify({
        version: 1,
        profile: 'node',
        environment: { required: ['API_KEY'] },
      }),
      'utf8',
    );
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it('exports config helpers from dist/index.js and loads config.schema.json from an unrelated cwd', async () => {
    const indexUrl = pathToFileURL(path.resolve('dist/index.js')).href;

    const script = [
      `import { CONFIG_FILENAME, createStarterConfigTemplate, loadRepositoryConfig, validateRepositoryConfig } from ${JSON.stringify(indexUrl)};`,
      `const resolved = await loadRepositoryConfig({ targetPath: ${JSON.stringify(tempRoot)} });`,
      'const starterValid = validateRepositoryConfig(createStarterConfigTemplate()).valid;',
      'console.log(JSON.stringify({',
      '  configFile: resolved.configFile,',
      '  expectedName: CONFIG_FILENAME,',
      '  source: resolved.source,',
      '  profile: resolved.config.profile,',
      '  required: resolved.config.environment.required,',
      '  starterValid,',
      '}));',
    ].join(' ');

    const { stdout } = await execFileAsync(
      process.execPath,
      ['--input-type=module', '-e', script],
      { cwd: tmpdir() },
    );

    expect(JSON.parse(stdout.trim())).toEqual({
      configFile: 'initscope.config.json',
      expectedName: 'initscope.config.json',
      source: 'auto_discovered',
      profile: 'node',
      required: ['API_KEY'],
      starterValid: true,
    });
  });
});
