import { describe, expect, it } from 'vitest';

import { CliError, EXIT_CODES, formatCliError, mapErrorToExitCode } from '../../src/cli/errors.js';

describe('EXIT_CODES', () => {
  it('defines the approved CLI exit code contract', () => {
    expect(EXIT_CODES).toEqual({
      SUCCESS: 0,
      THRESHOLD_EXCEEDED: 1,
      ERROR: 2,
      INTERRUPTED: 130,
    });
  });
});

describe('CliError', () => {
  it('defaults exitCode to ERROR (2) and preserves code, message, and hint', () => {
    const error = new CliError('INVALID_ARGUMENT', 'Invalid profile "foo".', {
      hint: 'Use --profile node.',
    });

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('CliError');
    expect(error.code).toBe('INVALID_ARGUMENT');
    expect(error.message).toBe('Invalid profile "foo".');
    expect(error.hint).toBe('Use --profile node.');
    expect(error.exitCode).toBe(EXIT_CODES.ERROR);
  });

  it('supports an explicit exitCode when provided', () => {
    const error = new CliError('INTERNAL_ERROR', 'Threshold reached.', {
      exitCode: EXIT_CODES.THRESHOLD_EXCEEDED,
    });

    expect(error.exitCode).toBe(1);
  });
});

describe('formatCliError', () => {
  it('formats a CliError with code and message without exposing a stack trace', () => {
    const error = new CliError('INVALID_PATH', 'Target path does not exist: "C:\\missing".');
    const output = formatCliError(error);

    expect(output).toBe('Error [INVALID_PATH]: Target path does not exist: "C:\\missing".');
    expect(output).not.toContain('at ');
  });

  it('appends the hint on a new line when provided', () => {
    const error = new CliError('UNKNOWN_COMMAND', 'Unknown command "foo".', {
      hint: 'Run "initscope --help" to see available commands.',
    });

    expect(formatCliError(error)).toBe(
      'Error [UNKNOWN_COMMAND]: Unknown command "foo".\nHint: Run "initscope --help" to see available commands.',
    );
  });

  it('redacts unexpected non-CliError exceptions to a generic internal error message', () => {
    const unexpected = new Error('Sensitive internal failure details');
    const output = formatCliError(unexpected);

    expect(output).toBe('Error [INTERNAL_ERROR]: An unexpected internal error occurred.');
    expect(output).not.toContain('Sensitive internal failure details');
    expect(output).not.toContain('at ');
  });

  it('formats non-Error thrown values safely', () => {
    expect(formatCliError('raw string failure')).toBe(
      'Error [INTERNAL_ERROR]: An unexpected internal error occurred.',
    );
  });
});

describe('mapErrorToExitCode', () => {
  it('returns the exitCode of a CliError', () => {
    const error = new CliError('NOT_IMPLEMENTED', 'Not implemented yet.');
    expect(mapErrorToExitCode(error)).toBe(EXIT_CODES.ERROR);
  });

  it('returns ERROR (2) for unexpected errors', () => {
    expect(mapErrorToExitCode(new Error('boom'))).toBe(EXIT_CODES.ERROR);
    expect(mapErrorToExitCode('boom')).toBe(EXIT_CODES.ERROR);
  });
});
