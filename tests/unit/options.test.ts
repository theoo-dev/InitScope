import { describe, expect, it } from 'vitest';

import {
  ALLOWED_FAIL_ON,
  ALLOWED_FORMATS,
  ALLOWED_PROFILES,
  validateHistoryOptions,
  validateScanOptions,
} from '../../src/cli/options.js';

describe('allowed option constants', () => {
  it('exposes the approved initial profiles, formats, and fail-on thresholds', () => {
    expect(ALLOWED_PROFILES).toEqual([
      'auto',
      'node',
      'php',
      'java',
      'full-stack',
      'library',
      'generic',
    ]);
    expect(ALLOWED_FORMATS).toEqual(['terminal', 'json']);
    expect(ALLOWED_FAIL_ON).toEqual(['error', 'warning']);
  });
});

describe('validateScanOptions', () => {
  it('returns default values when no options are provided', () => {
    expect(validateScanOptions({})).toEqual({
      profile: 'auto',
      format: 'terminal',
      noConfig: false,
      noHistory: false,
      failOn: 'error',
    });
  });

  it.each(ALLOWED_PROFILES)('accepts valid profile %s', (profile) => {
    expect(validateScanOptions({ profile }).profile).toBe(profile);
  });

  it('rejects the deferred containerized profile with an explanatory INVALID_ARGUMENT error', () => {
    expect(() => validateScanOptions({ profile: 'containerized' })).toThrowError(
      /containerized.*FR-009/i,
    );
  });

  it('rejects unknown profile values with INVALID_ARGUMENT', () => {
    expect(() => validateScanOptions({ profile: 'python' })).toThrowError(
      expect.objectContaining({ code: 'INVALID_ARGUMENT', exitCode: 2 }),
    );
  });

  it.each(ALLOWED_FORMATS)('accepts valid format %s', (format) => {
    expect(validateScanOptions({ format }).format).toBe(format);
  });

  it('rejects the deferred html format with an explanatory INVALID_ARGUMENT error', () => {
    expect(() => validateScanOptions({ format: 'html' })).toThrowError(/html.*FR-012/i);
  });

  it('rejects unknown format values with INVALID_ARGUMENT', () => {
    expect(() => validateScanOptions({ format: 'xml' })).toThrowError(
      expect.objectContaining({ code: 'INVALID_ARGUMENT', exitCode: 2 }),
    );
  });

  it.each(ALLOWED_FAIL_ON)('accepts valid fail-on threshold %s', (failOn) => {
    expect(validateScanOptions({ failOn }).failOn).toBe(failOn);
  });

  it('rejects invalid fail-on threshold values with INVALID_ARGUMENT', () => {
    expect(() => validateScanOptions({ failOn: 'critical' })).toThrowError(
      expect.objectContaining({ code: 'INVALID_ARGUMENT', exitCode: 2 }),
    );
  });

  it('accepts an explicit --config path when --no-config is not set', () => {
    expect(validateScanOptions({ explicitConfigPath: 'config/initscope.config.json' })).toEqual({
      profile: 'auto',
      format: 'terminal',
      configPath: 'config/initscope.config.json',
      noConfig: false,
      noHistory: false,
      failOn: 'error',
    });
  });

  it('accepts --no-config when --config is not set', () => {
    expect(validateScanOptions({ hasNoConfigFlag: true })).toEqual({
      profile: 'auto',
      format: 'terminal',
      noConfig: true,
      noHistory: false,
      failOn: 'error',
    });
  });

  it('accepts --no-history flag', () => {
    expect(validateScanOptions({ hasNoHistoryFlag: true }).noHistory).toBe(true);
  });

  it('rejects combining --config and --no-config', () => {
    expect(() =>
      validateScanOptions({
        explicitConfigPath: 'initscope.config.json',
        hasNoConfigFlag: true,
      }),
    ).toThrowError(expect.objectContaining({ code: 'INVALID_ARGUMENT', exitCode: 2 }));
  });

  it.each(['', '   ', 'bad\0config.json'])(
    'rejects empty, whitespace, or null-byte --config path %j',
    (badConfig) => {
      expect(() => validateScanOptions({ explicitConfigPath: badConfig })).toThrowError(
        expect.objectContaining({ code: 'INVALID_ARGUMENT', exitCode: 2 }),
      );
    },
  );

  it('accepts --output with --format json and rejects invalid --output combinations', () => {
    expect(validateScanOptions({ format: 'json', outputPath: 'reports/out.json' })).toEqual({
      profile: 'auto',
      format: 'json',
      outputPath: 'reports/out.json',
      noConfig: false,
      noHistory: false,
      failOn: 'error',
    });

    expect(() => validateScanOptions({ outputPath: 'out.json' })).toThrowError(
      expect.objectContaining({ code: 'INVALID_ARGUMENT', exitCode: 2 }),
    );
    expect(() => validateScanOptions({ format: 'terminal', outputPath: 'out.json' })).toThrowError(
      expect.objectContaining({ code: 'INVALID_ARGUMENT', exitCode: 2 }),
    );
    for (const badOutput of ['', '   ', 'bad\0out.json']) {
      expect(() => validateScanOptions({ format: 'json', outputPath: badOutput })).toThrowError(
        expect.objectContaining({ code: 'INVALID_ARGUMENT', exitCode: 2 }),
      );
    }
  });
});

describe('validateHistoryOptions', () => {
  it('defaults limit to 20 and accepts integers from 1 through 100', () => {
    expect(validateHistoryOptions({})).toEqual({ limit: 20 });
    expect(validateHistoryOptions({ limit: '1' })).toEqual({ limit: 1 });
    expect(validateHistoryOptions({ limit: '100' })).toEqual({ limit: 100 });
  });

  it.each(['0', '-1', '1.5', 'abc', '101', '', '   ', ' 5 ', '05'])(
    'rejects invalid --limit value %j with INVALID_ARGUMENT',
    (badLimit) => {
      expect(() => validateHistoryOptions({ limit: badLimit })).toThrowError(
        expect.objectContaining({ code: 'INVALID_ARGUMENT', exitCode: 2 }),
      );
    },
  );
});
