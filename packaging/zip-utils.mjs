import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { deflateRawSync } from 'node:zlib';

const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let bit = 0; bit < 8; bit += 1) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// Fixed DOS timestamp: 1980-01-01 00:00:00 UTC for bit-for-bit reproducible archives.
const FIXED_DOS_TIME = 0x0000;
const FIXED_DOS_DATE = 0x0021;

/**
 * Creates a deterministic ZIP archive from an ordered list of `{ entryName, filePath }`.
 * All timestamps are fixed and entries are sorted ordinally by POSIX path.
 */
export function writeDeterministicZip(entries, outputZipPath) {
  const normalizedEntries = entries.map((entry) => ({
    ...entry,
    normalizedName: entry.entryName.replaceAll('\\', '/'),
  }));
  const sorted = [...normalizedEntries].sort((a, b) =>
    a.normalizedName === b.normalizedName ? 0 : a.normalizedName < b.normalizedName ? -1 : 1,
  );
  const seenNames = new Set();

  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of sorted) {
    const normalizedName = entry.normalizedName;
    const segments = normalizedName.split('/');
    if (
      normalizedName.length === 0 ||
      normalizedName.startsWith('/') ||
      normalizedName.endsWith('/') ||
      normalizedName.includes(':') ||
      segments.some((seg) => seg.length === 0 || seg === '.' || seg === '..')
    ) {
      throw new Error(`Invalid ZIP entry name: ${entry.entryName}`);
    }
    const collisionKey = normalizedName.toLowerCase();
    if (seenNames.has(collisionKey)) {
      throw new Error(`Duplicate or case-colliding ZIP entry name: ${entry.entryName}`);
    }
    seenNames.add(collisionKey);

    const nameBuffer = Buffer.from(normalizedName, 'utf8');
    const rawData = readFileSync(entry.filePath);
    const compressed = deflateRawSync(rawData, { level: 6 });
    const useDeflate = compressed.length < rawData.length;
    const payload = useDeflate ? compressed : rawData;
    const method = useDeflate ? 8 : 0;
    const checksum = crc32(rawData);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // local file header signature
    localHeader.writeUInt16LE(20, 4); // version needed to extract (2.0)
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(FIXED_DOS_TIME, 10);
    localHeader.writeUInt16LE(FIXED_DOS_DATE, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(rawData.length, 22);
    localHeader.writeUInt16LE(nameBuffer.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra field length

    localParts.push(localHeader, nameBuffer, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // central directory signature
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 filename flag
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(FIXED_DOS_TIME, 12);
    centralHeader.writeUInt16LE(FIXED_DOS_DATE, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(rawData.length, 24);
    centralHeader.writeUInt16LE(nameBuffer.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra field length
    centralHeader.writeUInt16LE(0, 32); // file comment length
    centralHeader.writeUInt16LE(0, 34); // disk number start
    centralHeader.writeUInt16LE(0, 36); // internal file attrs
    centralHeader.writeUInt32LE(0, 38); // external file attrs
    centralHeader.writeUInt32LE(offset, 42); // relative offset of local header

    centralParts.push(centralHeader, nameBuffer);
    offset += localHeader.length + nameBuffer.length + payload.length;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // end of central directory signature
  eocd.writeUInt16LE(0, 4); // disk number
  eocd.writeUInt16LE(0, 6); // start disk
  eocd.writeUInt16LE(sorted.length, 8);
  eocd.writeUInt16LE(sorted.length, 10);
  eocd.writeUInt32LE(centralDirectory.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20); // comment length

  const archive = Buffer.concat([...localParts, centralDirectory, eocd]);
  writeFileSync(outputZipPath, archive);
  return {
    outputZipPath: path.resolve(outputZipPath),
    entryCount: sorted.length,
    byteSize: archive.length,
  };
}
