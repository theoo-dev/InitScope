import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';

import { createNodeInteractiveTerminal } from '../../../src/cli/interactive/terminal.js';

interface MockTtyStream extends PassThrough {
  isTTY: boolean;
  setRawMode: (mode: boolean) => MockTtyStream;
}

function createMockTtyStream(options: { throwOnRawMode?: boolean } = {}): {
  stream: MockTtyStream;
  rawModeCalls: boolean[];
} {
  const rawModeCalls: boolean[] = [];
  const stream = new PassThrough() as MockTtyStream;
  stream.isTTY = true;
  stream.setRawMode = (mode: boolean) => {
    rawModeCalls.push(mode);
    if (options.throwOnRawMode === true && mode) {
      throw new Error('raw mode refused');
    }
    return stream;
  };
  return { stream, rawModeCalls };
}

describe('createNodeInteractiveTerminal', () => {
  it('enters and restores raw mode, supports paste chunks, Unicode backspace, and Enter', async () => {
    const { stream, rawModeCalls } = createMockTtyStream();
    let out = '';
    const terminal = createNodeInteractiveTerminal({
      stdin: stream as unknown as NodeJS.ReadStream,
      stdout: (chunk) => {
        out += chunk;
      },
      isTTY: true,
      env: { NO_COLOR: '1' },
      width: 60,
    });

    expect(terminal.color).toBe(false);
    expect(terminal.getWidth()).toBe(60);

    const promise = terminal.readLine('Prompt: ');
    stream.write('café!');
    stream.write('\u007f'); // Backspace deletes '!'
    stream.write('\r');

    const result = await promise;
    expect(result).toEqual({ kind: 'value', value: 'café' });
    expect(out).toContain('Prompt: ');
    expect(rawModeCalls).toEqual([true, false]);

    terminal.cleanup();
    terminal.cleanup(); // idempotent
    expect(rawModeCalls).toEqual([true, false]);
  });

  it('returns cancel on Escape and interrupt on Ctrl+C in raw mode', async () => {
    const { stream, rawModeCalls } = createMockTtyStream();
    const terminal = createNodeInteractiveTerminal({
      stdin: stream as unknown as NodeJS.ReadStream,
      stdout: () => {},
      isTTY: true,
      env: {},
    });

    const escPromise = terminal.readLine('Esc: ');
    stream.write('\u001b');
    expect(await escPromise).toEqual({ kind: 'cancel' });

    const ctrlCPromise = terminal.readLine('CtrlC: ');
    stream.write('\u0003');
    expect(await ctrlCPromise).toEqual({ kind: 'interrupt' });

    expect(rawModeCalls).toEqual([true, false, true, false]);
    terminal.cleanup();
  });

  it('catches process SIGINT when setRawMode(true) throws during readLineRaw', async () => {
    const { stream } = createMockTtyStream({ throwOnRawMode: true });
    const terminal = createNodeInteractiveTerminal({
      stdin: stream as unknown as NodeJS.ReadStream,
      stdout: () => {},
      isTTY: true,
      env: {},
    });

    const beforeCount = process.listenerCount('SIGINT');
    const promise = terminal.readLine('Prompt: ');
    expect(process.listenerCount('SIGINT')).toBe(beforeCount + 1);

    process.emit('SIGINT');
    expect(await promise).toEqual({ kind: 'interrupt' });
    expect(process.listenerCount('SIGINT')).toBe(beforeCount);
    terminal.cleanup();
  });

  it('catches process SIGINT in readLineFallback when terminal is non-raw', async () => {
    const stream = new PassThrough();
    const terminal = createNodeInteractiveTerminal({
      stdin: stream as unknown as NodeJS.ReadStream,
      stdout: () => {},
      isTTY: false,
      env: { TERM: 'dumb' },
    });

    expect(terminal.color).toBe(false);
    const beforeCount = process.listenerCount('SIGINT');
    const promise = terminal.readLine('Prompt: ');
    expect(process.listenerCount('SIGINT')).toBe(beforeCount + 1);

    process.emit('SIGINT');
    expect(await promise).toEqual({ kind: 'interrupt' });
    expect(process.listenerCount('SIGINT')).toBe(beforeCount);
    terminal.cleanup();
  });

  it('settles pending read and removes listeners when cleanup() runs mid-read', async () => {
    const { stream, rawModeCalls } = createMockTtyStream();
    const terminal = createNodeInteractiveTerminal({
      stdin: stream as unknown as NodeJS.ReadStream,
      stdout: () => {},
      isTTY: true,
      env: {},
    });

    const promise = terminal.readLine('MidRead: ');
    terminal.cleanup();
    expect(await promise).toEqual({ kind: 'interrupt' });
    expect(rawModeCalls).toEqual([true, false]);
  });

  it('registers and disposes scoped SIGINT handlers via onInterrupt without leaking listeners', () => {
    const { stream } = createMockTtyStream();
    const terminal = createNodeInteractiveTerminal({
      stdin: stream as unknown as NodeJS.ReadStream,
      stdout: () => {},
      isTTY: true,
      env: {},
    });

    const beforeCount = process.listenerCount('SIGINT');
    let called = 0;
    const dispose = terminal.onInterrupt(() => {
      called += 1;
    });
    expect(process.listenerCount('SIGINT')).toBe(beforeCount + 1);

    process.emit('SIGINT');
    expect(called).toBe(1);

    dispose();
    expect(process.listenerCount('SIGINT')).toBe(beforeCount);
    terminal.cleanup();
  });
});
