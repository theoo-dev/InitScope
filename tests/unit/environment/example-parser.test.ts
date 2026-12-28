import { describe, expect, it } from 'vitest';

import {
  getExampleEnvFileKind,
  isSafeExampleEnvFilename,
  parseExampleEnvFile,
} from '../../../src/core/environment/index.js';

describe('isSafeExampleEnvFilename / getExampleEnvFileKind', () => {
  it('accepts ONLY .env.example, .env.sample, and .env.template (case-insensitively)', () => {
    expect(getExampleEnvFileKind('.env.example')).toBe('example');
    expect(getExampleEnvFileKind('apps/api/.ENV.SAMPLE')).toBe('sample');
    expect(getExampleEnvFileKind('sub/.env.template')).toBe('template');
    expect(isSafeExampleEnvFilename('.env.example')).toBe(true);

    const blocked = [
      '.env',
      '.env.local',
      '.env.production',
      '.env.development',
      '.env.test',
      '.env.staging',
      '.env.production.example',
      '.envrc',
      'secrets.env',
      'config.json',
    ];
    for (const file of blocked) {
      expect(getExampleEnvFileKind(file), `expected blocked: ${file}`).toBeUndefined();
      expect(isSafeExampleEnvFilename(file), `expected blocked: ${file}`).toBe(false);
    }
  });
});

describe('parseExampleEnvFile', () => {
  it('extracts variable names only from valid syntax without retaining values', () => {
    const sentinel1 = 'SENTINEL_DB_PASS_9f8a7b';
    const sentinel2 = 'SENTINEL_JWT_KEY_4c3d2e';
    const sentinel3 = 'SENTINEL_MULTI_LINE_112233';
    const content = [
      '\uFEFF# Database settings',
      '',
      '   ',
      `DATABASE_URL=postgres://user:${sentinel1}@db.local/app?sslmode=require&pool=5`,
      `  API_KEY = "quoted-${sentinel2}"`,
      `SINGLE_QUOTED='val=with=equals-${sentinel2}'`,
      'export EXPORTED_VAR=true',
      'EMPTY_VAR=',
      'MULTILINE_CERT="line1',
      `secret-${sentinel3}`,
      'line3"',
      'TRAILING_VAR=after-multiline',
    ].join('\r\n');

    const result = parseExampleEnvFile(content, 'apps/api/.env.example');
    expect(result.truncated).toBe(false);
    expect(result.diagnostics).toEqual([]);
    expect(result.record).toEqual({
      file: 'apps/api/.env.example',
      directory: 'apps/api',
      kind: 'example',
      variableNames: [
        'API_KEY',
        'DATABASE_URL',
        'EMPTY_VAR',
        'EXPORTED_VAR',
        'MULTILINE_CERT',
        'SINGLE_QUOTED',
        'TRAILING_VAR',
      ],
      declarations: [
        { name: 'DATABASE_URL', file: 'apps/api/.env.example', line: 4 },
        { name: 'API_KEY', file: 'apps/api/.env.example', line: 5 },
        { name: 'SINGLE_QUOTED', file: 'apps/api/.env.example', line: 6 },
        { name: 'EXPORTED_VAR', file: 'apps/api/.env.example', line: 7 },
        { name: 'EMPTY_VAR', file: 'apps/api/.env.example', line: 8 },
        { name: 'MULTILINE_CERT', file: 'apps/api/.env.example', line: 9 },
        { name: 'TRAILING_VAR', file: 'apps/api/.env.example', line: 12 },
      ],
      duplicateNames: [],
      malformedLineCount: 0,
    });

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(sentinel1);
    expect(serialized).not.toContain(sentinel2);
    expect(serialized).not.toContain(sentinel3);
    expect(serialized).not.toContain('postgres://');
  });

  it('handles empty files, duplicates, malformed lines, unclosed quotes, and variable limits safely', () => {
    const empty = parseExampleEnvFile('', '.env.sample');
    expect(empty.record.kind).toBe('sample');
    expect(empty.record.variableNames).toEqual([]);
    expect(empty.record.malformedLineCount).toBe(0);
    expect(empty.diagnostics).toEqual([]);

    const sentinelBad = 'BAD_SECRET_VALUE_778899';
    const messy = [
      'GOOD_VAR=ok',
      'GOOD_VAR=duplicate',
      `NO_EQUALS_${sentinelBad}`,
      `1INVALID=nope-${sentinelBad}`,
      `=missing-key-${sentinelBad}`,
      `UNCLOSED="start-${sentinelBad}`,
    ].join('\n');

    const parsed = parseExampleEnvFile(messy, '.env.template');
    expect(parsed.record.kind).toBe('template');
    expect(parsed.record.variableNames).toEqual(['GOOD_VAR']);
    expect(parsed.record.duplicateNames).toEqual(['GOOD_VAR']);
    expect(parsed.record.malformedLineCount).toBe(4);
    expect(parsed.diagnostics.some((d) => d.code === 'DUPLICATE_EXAMPLE_VARIABLE')).toBe(true);
    expect(parsed.diagnostics.filter((d) => d.code === 'MALFORMED_EXAMPLE_LINE')).toHaveLength(4);
    expect(JSON.stringify(parsed)).not.toContain(sentinelBad);

    const capped = parseExampleEnvFile('A=1\nB=2\nC=3\nD=4\n', '.env.example', {
      maxDistinctVariables: 2,
    });
    expect(capped.truncated).toBe(true);
    expect(capped.record.variableNames).toEqual(['A', 'B']);
    expect(capped.diagnostics.some((d) => d.code === 'LIMIT_REACHED')).toBe(true);
  });

  it('refuses to parse non-example environment filenames directly', () => {
    expect(() => parseExampleEnvFile('SECRET=1', '.env')).toThrow(RangeError);
    expect(() => parseExampleEnvFile('SECRET=1', '.env.local')).toThrow(RangeError);
    expect(() => parseExampleEnvFile('SECRET=1', '.env.production')).toThrow(RangeError);
  });
});
