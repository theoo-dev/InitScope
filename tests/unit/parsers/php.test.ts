import { describe, expect, it } from 'vitest';

import { parseComposerJson, parsePhpRuntimeFile } from '../../../src/parsers/php.js';

describe('parseComposerJson', () => {
  it('extracts normalized metadata, PHP constraints, script names, and autoload namespaces without command values', () => {
    const raw = JSON.stringify({
      name: 'acme/api',
      type: 'library',
      description: 'Shared API library',
      require: { php: '^8.2 || ^8.3', 'ext-json': '*' },
      config: { platform: { php: '8.3.1' } },
      scripts: { test: 'phpunit --secret=nope', lint: 'phpstan' },
      autoload: {
        'psr-4': { 'Acme\\Api\\': 'src/' },
        'psr-0': { Legacy_: 'legacy/' },
      },
      bin: ['bin/tool'],
    });

    const result = parseComposerJson(raw, 'services/api/composer.json');
    expect(result.metadata).toMatchObject({
      id: 'php:services/api/composer.json',
      sourcePath: 'services/api/composer.json',
      directory: 'services/api',
      valid: true,
      name: 'acme/api',
      packageType: 'library',
      description: 'Shared API library',
      requirePhp: '^8.2 || ^8.3',
      platformPhp: '8.3.1',
      scriptNames: ['lint', 'test'],
      autoloadNamespaces: ['Acme\\Api\\', 'Legacy_'],
      hasBin: true,
    });
    expect(JSON.stringify(result)).not.toContain('phpunit');
    expect(JSON.stringify(result)).not.toContain('phpstan');
    expect(JSON.stringify(result)).not.toContain('nope');
    expect(result.diagnostics).toEqual([]);
  });

  it('handles malformed JSON, invalid config/autoload/bin types, __proto__ safety, and entry caps', () => {
    const malformed = parseComposerJson('{nope', 'composer.json');
    expect(malformed.metadata.valid).toBe(false);
    expect(malformed.diagnostics.some((d) => d.code === 'MALFORMED_JSON')).toBe(true);

    const badTypes = parseComposerJson(
      JSON.stringify({
        name: 42,
        type: [],
        require: { php: 8 },
        scripts: 123,
        config: 'bad',
        autoload: { 'psr-4': 'bad', 'psr-0': 42 },
        bin: 'bin/cli',
      }),
      'composer.json',
    );
    expect(badTypes.metadata.valid).toBe(true);
    expect(badTypes.metadata.requirePhp).toBeUndefined();
    expect(badTypes.metadata.hasBin).toBe(false);
    expect(badTypes.diagnostics.filter((d) => d.code === 'INVALID_FIELD_TYPE').length).toBe(8);

    const badPlatform = parseComposerJson(
      JSON.stringify({ config: { platform: '8.3' }, autoload: 42 }),
      'composer.json',
    );
    expect(badPlatform.diagnostics.filter((d) => d.code === 'INVALID_FIELD_TYPE').length).toBe(2);

    const proto = parseComposerJson(
      '{"__proto__":{"polluted":true},"autoload":{"psr-4":{"App\\\\\\n\\u0007":"src/"}}}',
      'composer.json',
    );
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(proto.metadata.autoloadNamespaces).toEqual(['App\\']);

    const scripts: Record<string, string> = {};
    for (let i = 0; i < 6; i += 1) {
      scripts[`cmd${i}`] = 'echo x';
    }
    const capped = parseComposerJson(JSON.stringify({ scripts }), 'composer.json', {
      maxEntriesPerDocument: 2,
    });
    expect(capped.metadata.scriptNames).toEqual(['cmd0', 'cmd1']);
    expect(capped.truncated).toBe(true);
    expect(capped.diagnostics.some((d) => d.code === 'LIMIT_REACHED')).toBe(true);
  });
});

describe('parsePhpRuntimeFile', () => {
  it('normalizes literal PHP versions and reports invalid declarations', () => {
    expect(parsePhpRuntimeFile('8.3.14\n', '.php-version').record).toMatchObject({
      ecosystem: 'php',
      kind: 'php-version',
      raw: '8.3.14',
      normalizedVersion: '8.3.14',
      resolved: true,
    });
    expect(parsePhpRuntimeFile('php-8.2\n', '.php-version').record).toMatchObject({
      normalizedVersion: '8.2',
      resolved: true,
    });

    const invalid = parsePhpRuntimeFile('latest-nightly\n', '.php-version');
    expect(invalid.record.resolved).toBe(false);
    expect(invalid.diagnostics.some((d) => d.code === 'INVALID_RUNTIME_DECLARATION')).toBe(true);
  });
});
