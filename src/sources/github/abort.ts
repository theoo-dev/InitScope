import { ScanCancelledError } from '../../core/scanner/types.js';

/**
 * Throws `ScanCancelledError` when the caller's cooperative `AbortSignal` has aborted.
 */
export function assertNotAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new ScanCancelledError(
      'Repository scan was cancelled.',
      signal.reason !== undefined ? { cause: signal.reason } : undefined,
    );
  }
}

/**
 * Writes the entire buffer slice to `handle`, looping on partial writes.
 */
export async function writeAllToHandle(
  handle: {
    write: (
      buffer: Uint8Array,
      offset: number,
      length: number,
    ) => Promise<{ bytesWritten: number }>;
  },
  chunk: Uint8Array,
): Promise<void> {
  let offset = 0;
  while (offset < chunk.byteLength) {
    const { bytesWritten } = await handle.write(chunk, offset, chunk.byteLength - offset);
    if (bytesWritten <= 0) {
      throw new Error('Write operation made no forward progress.');
    }
    offset += bytesWritten;
  }
}
