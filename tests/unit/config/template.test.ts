import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  CONFIG_FILENAME,
  createStarterConfigTemplate,
  serializeStarterConfigTemplate,
  validateRepositoryConfig,
  writeStarterConfigFile,
} from '../../../src/index.js';

describe('starter configuration template', () => {
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), 'initscope-config-tpl-'));
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it('produces a deterministic, schema-valid starter JSON template with no secrets or deferred keys', () => {
    const template = createStarterConfigTemplate();
    const validation = validateRepositoryConfig(template);
    expect(validation.valid).toBe(true);

    const serialized = serializeStarterConfigTemplate();
    expect(serialized.endsWith('\n')).toBe(true);
    expect(JSON.parse(serialized)).toEqual(template);
    expect(serialized).not.toMatch(/docker|containerized|html/i);
  });

  it('writes initscope.config.json and refuses to overwrite existing files (including case variants)', async () => {
    const created = await writeStarterConfigFile(tempRoot);
    expect(created.configFile).toBe(CONFIG_FILENAME);

    const diskContent = await readFile(path.join(tempRoot, CONFIG_FILENAME), 'utf8');
    expect(diskContent).toBe(serializeStarterConfigTemplate());

    await expect(writeStarterConfigFile(tempRoot)).rejects.toMatchObject({
      code: 'CONFIG_ALREADY_EXISTS',
    });

    const caseRoot = await mkdtemp(path.join(tmpdir(), 'initscope-config-tpl-case-'));
    try {
      await writeFile(path.join(caseRoot, 'InitScope.Config.JSON'), '{"version":1}\n', 'utf8');
      await expect(
        writeStarterConfigFile(caseRoot, { caseInsensitive: true }),
      ).rejects.toMatchObject({
        code: 'CONFIG_ALREADY_EXISTS',
      });
    } finally {
      await rm(caseRoot, { recursive: true, force: true });
    }
  });

  it('rejects missing or non-directory targets with INVALID_CONFIG_PATH', async () => {
    const missingDir = path.join(tempRoot, 'missing');
    await expect(writeStarterConfigFile(missingDir)).rejects.toMatchObject({
      code: 'INVALID_CONFIG_PATH',
    });

    const filePath = path.join(tempRoot, 'README.md');
    await writeFile(filePath, '# demo\n', 'utf8');
    await expect(writeStarterConfigFile(filePath)).rejects.toMatchObject({
      code: 'INVALID_CONFIG_PATH',
    });
  });
});
