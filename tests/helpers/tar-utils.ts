import { gzipSync } from 'node:zlib';

export interface TarFixtureEntry {
  readonly name: string;
  readonly content?: string | Buffer;
  /** POSIX type flag char: '0' file, '5' dir, '2' symlink, '1' hardlink, '6' fifo, 'g' pax global, 'x' pax, 'L' gnu longname. */
  readonly typeFlag?: string;
  readonly sizeOverride?: number;
  readonly corruptChecksum?: boolean;
  readonly linkName?: string;
  readonly prefix?: string;
  readonly rawHeaderMutator?: (header: Buffer) => void;
}

function writeOctal(buf: Buffer, offset: number, length: number, value: number): void {
  const oct = value.toString(8).padStart(length - 1, '0');
  buf.write(oct, offset, length - 1, 'ascii');
  buf[offset + length - 1] = 0;
}

function buildHeader(entry: TarFixtureEntry, payloadLength: number): Buffer {
  const header = Buffer.alloc(512, 0);
  const nameBuf = Buffer.from(entry.name, 'utf8');
  nameBuf.subarray(0, 100).copy(header, 0);

  writeOctal(header, 100, 8, entry.typeFlag === '5' ? 0o755 : 0o644);
  writeOctal(header, 108, 8, 0);
  writeOctal(header, 116, 8, 0);
  writeOctal(header, 124, 12, entry.sizeOverride ?? payloadLength);
  writeOctal(header, 136, 12, 0);
  // Checksum placeholder spaces
  header.fill(0x20, 148, 156);
  header[156] = (entry.typeFlag ?? '0').charCodeAt(0);
  if (entry.linkName !== undefined) {
    Buffer.from(entry.linkName, 'utf8').subarray(0, 100).copy(header, 157);
  }
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  if (entry.prefix !== undefined) {
    Buffer.from(entry.prefix, 'utf8').subarray(0, 155).copy(header, 345);
  }

  if (entry.rawHeaderMutator !== undefined) {
    entry.rawHeaderMutator(header);
  }

  let checksum = 0;
  for (let i = 0; i < 512; i += 1) {
    checksum += header[i] ?? 0;
  }
  if (entry.corruptChecksum) {
    checksum = (checksum + 7) & 0xffff;
  }
  const chkStr = checksum.toString(8).padStart(6, '0');
  header.write(chkStr, 148, 6, 'ascii');
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

export function buildPaxRecord(key: string, value: string): Buffer {
  const rest = ` ${key}=${value}\n`;
  let len = Buffer.byteLength(rest, 'utf8') + 2;
  while (Buffer.byteLength(`${len}${rest}`, 'utf8') !== len) {
    len = Buffer.byteLength(`${len}${rest}`, 'utf8');
  }
  return Buffer.from(`${len}${rest}`, 'utf8');
}

export function buildTarBuffer(
  entries: readonly TarFixtureEntry[],
  options: { readonly omitEof?: boolean; readonly trailingGarbage?: Buffer } = {},
): Buffer {
  const parts: Buffer[] = [];
  for (const entry of entries) {
    const payload =
      entry.content === undefined
        ? Buffer.alloc(0)
        : Buffer.isBuffer(entry.content)
          ? entry.content
          : Buffer.from(entry.content, 'utf8');
    parts.push(buildHeader(entry, payload.byteLength));
    if (payload.byteLength > 0) {
      parts.push(payload);
      const rem = payload.byteLength % 512;
      if (rem > 0) {
        parts.push(Buffer.alloc(512 - rem, 0));
      }
    }
  }
  if (!options.omitEof) {
    parts.push(Buffer.alloc(1024, 0));
  }
  if (options.trailingGarbage !== undefined) {
    parts.push(options.trailingGarbage);
  }
  return Buffer.concat(parts);
}

export function buildTarGzBuffer(
  entries: readonly TarFixtureEntry[],
  options: { readonly omitEof?: boolean; readonly trailingGarbage?: Buffer } = {},
): Buffer {
  return gzipSync(buildTarBuffer(entries, options));
}
