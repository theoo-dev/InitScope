import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  DEFAULT_ARCHIVE_LIMITS,
  extractTarGzArchive,
  inspectTarGzArchive,
} from '../../../src/sources/index.js';
import { buildPaxRecord, buildTarGzBuffer } from '../../helpers/tar-utils.js';

describe('safe tar.gz archive inspection and extraction', () => {
  let tempRoot: string;
  let outsideDir: string;
  let extractDir: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), 'initscope-archive-test-'));
    outsideDir = path.join(tempRoot, 'outside');
    extractDir = path.join(tempRoot, 'extract');
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  async function writeArchive(name: string, data: Buffer): Promise<string> {
    const filePath = path.join(tempRoot, name);
    await writeFile(filePath, data);
    return filePath;
  }

  it('inspects and extracts a valid GitHub-style archive with PAX global header and PAX long path', async () => {
    const paxGlobal = buildPaxRecord('comment', '0123456789abcdef0123456789abcdef01234567');
    const longRel = 'packages/nested/component/README.md';
    const paxLong = buildPaxRecord('path', `octocat-demo-0123456/${longRel}`);

    const archive = await writeArchive(
      'valid.tar.gz',
      buildTarGzBuffer([
        { name: 'pax_global_header', typeFlag: 'g', content: paxGlobal },
        { name: 'octocat-demo-0123456/', typeFlag: '5' },
        { name: 'octocat-demo-0123456/package.json', typeFlag: '0', content: '{"name":"demo"}\n' },
        { name: 'PaxHeaders.0/README.md', typeFlag: 'x', content: paxLong },
        { name: 'truncated-placeholder', typeFlag: '0', content: '# Demo\n' },
      ]),
    );

    const inspected = await inspectTarGzArchive(archive);
    expect(inspected.rootDirectory).toBe('octocat-demo-0123456');
    expect(inspected.fileCount).toBe(2);

    const extracted = await extractTarGzArchive(archive, extractDir);
    expect(await readFile(path.join(extracted.extractedRootPath, 'package.json'), 'utf8')).toBe(
      '{"name":"demo"}\n',
    );
    expect(await readFile(path.join(extracted.extractedRootPath, longRel), 'utf8')).toBe(
      '# Demo\n',
    );

    // GNU LongName ('L') extraction
    const gnuRel = 'deep/folder/name/gnu-file.txt';
    const gnuArchive = await writeArchive(
      'gnu-longname.tar.gz',
      buildTarGzBuffer([
        { name: 'repo/', typeFlag: '5' },
        { name: '././@LongLink', typeFlag: 'L', content: `repo/${gnuRel}\0` },
        { name: 'truncated', typeFlag: '0', content: 'gnu-ok' },
      ]),
    );
    const gnuExtracted = await extractTarGzArchive(gnuArchive, path.join(tempRoot, 'gnu-out'));
    expect(await readFile(path.join(gnuExtracted.extractedRootPath, gnuRel), 'utf8')).toBe(
      'gnu-ok',
    );
  });

  it('rejects malicious paths, symlinks, hardlinks, unsupported types, duplicates, and case collisions without writing outside', async () => {
    const cases: Array<{ name: string; expectedCode: string; data: Buffer }> = [
      {
        name: 'traversal',
        expectedCode: 'ARCHIVE_SECURITY_VIOLATION',
        data: buildTarGzBuffer([
          { name: 'repo/', typeFlag: '5' },
          { name: 'repo/../../outside/pwn.txt', typeFlag: '0', content: 'bad' },
        ]),
      },
      {
        name: 'absolute',
        expectedCode: 'ARCHIVE_SECURITY_VIOLATION',
        data: buildTarGzBuffer([{ name: '/etc/passwd', typeFlag: '0', content: 'bad' }]),
      },
      {
        name: 'drive-letter',
        expectedCode: 'ARCHIVE_SECURITY_VIOLATION',
        data: buildTarGzBuffer([{ name: 'C:/temp/evil.txt', typeFlag: '0', content: 'bad' }]),
      },
      {
        name: 'unc',
        expectedCode: 'ARCHIVE_SECURITY_VIOLATION',
        data: buildTarGzBuffer([
          { name: '\\\\server\\share\\evil.txt', typeFlag: '0', content: 'bad' },
        ]),
      },
      {
        name: 'symlink',
        expectedCode: 'ARCHIVE_SECURITY_VIOLATION',
        data: buildTarGzBuffer([
          { name: 'repo/', typeFlag: '5' },
          { name: 'repo/link', typeFlag: '2', linkName: '/etc/passwd' },
        ]),
      },
      {
        name: 'hardlink',
        expectedCode: 'ARCHIVE_SECURITY_VIOLATION',
        data: buildTarGzBuffer([
          { name: 'repo/', typeFlag: '5' },
          { name: 'repo/file.txt', typeFlag: '0', content: 'ok' },
          { name: 'repo/hardlink', typeFlag: '1', linkName: 'repo/file.txt' },
        ]),
      },
      {
        name: 'fifo',
        expectedCode: 'ARCHIVE_SECURITY_VIOLATION',
        data: buildTarGzBuffer([
          { name: 'repo/', typeFlag: '5' },
          { name: 'repo/pipe', typeFlag: '6' },
        ]),
      },
      {
        name: 'duplicate',
        expectedCode: 'ARCHIVE_SECURITY_VIOLATION',
        data: buildTarGzBuffer([
          { name: 'repo/', typeFlag: '5' },
          { name: 'repo/a.txt', typeFlag: '0', content: '1' },
          { name: 'repo/a.txt', typeFlag: '0', content: '2' },
        ]),
      },
      {
        name: 'case-collision-file',
        expectedCode: 'ARCHIVE_SECURITY_VIOLATION',
        data: buildTarGzBuffer([
          { name: 'repo/', typeFlag: '5' },
          { name: 'repo/README.md', typeFlag: '0', content: '1' },
          { name: 'repo/readme.md', typeFlag: '0', content: '2' },
        ]),
      },
      {
        name: 'case-collision-dir',
        expectedCode: 'ARCHIVE_SECURITY_VIOLATION',
        data: buildTarGzBuffer([
          { name: 'repo/', typeFlag: '5' },
          { name: 'repo/Src/a.ts', typeFlag: '0', content: '1' },
          { name: 'repo/src/b.ts', typeFlag: '0', content: '2' },
        ]),
      },
      {
        name: 'reserved-windows-name',
        expectedCode: 'ARCHIVE_SECURITY_VIOLATION',
        data: buildTarGzBuffer([
          { name: 'repo/', typeFlag: '5' },
          { name: 'repo/CON.txt', typeFlag: '0', content: 'bad' },
        ]),
      },
      {
        name: 'multiple-roots',
        expectedCode: 'ARCHIVE_INVALID',
        data: buildTarGzBuffer([
          { name: 'repo-a/', typeFlag: '5' },
          { name: 'repo-b/file.txt', typeFlag: '0', content: 'bad' },
        ]),
      },
      {
        name: 'root-level-file',
        expectedCode: 'ARCHIVE_INVALID',
        data: buildTarGzBuffer([{ name: 'loose.txt', typeFlag: '0', content: 'bad' }]),
      },
      {
        name: 'bad-checksum',
        expectedCode: 'ARCHIVE_INVALID',
        data: buildTarGzBuffer([{ name: 'repo/', typeFlag: '5', corruptChecksum: true }]),
      },
      {
        name: 'truncated-eof',
        expectedCode: 'ARCHIVE_INVALID',
        data: buildTarGzBuffer([{ name: 'repo/', typeFlag: '5' }], { omitEof: true }),
      },
      {
        name: 'trailing-garbage',
        expectedCode: 'ARCHIVE_INVALID',
        data: buildTarGzBuffer([{ name: 'repo/', typeFlag: '5' }], {
          trailingGarbage: Buffer.from('garbage'),
        }),
      },
      {
        name: 'duplicate-root',
        expectedCode: 'ARCHIVE_SECURITY_VIOLATION',
        data: buildTarGzBuffer([
          { name: 'repo/', typeFlag: '5' },
          { name: 'repo/', typeFlag: '5' },
        ]),
      },
      {
        name: 'mixed-pax-and-gnu-longname',
        expectedCode: 'ARCHIVE_INVALID',
        data: buildTarGzBuffer([
          { name: 'repo/', typeFlag: '5' },
          { name: 'PaxHeaders.0/x', typeFlag: 'x', content: buildPaxRecord('size', '99') },
          { name: '././@LongLink', typeFlag: 'L', content: 'repo/a.txt\0' },
          { name: 'repo/a.txt', typeFlag: '0', content: 'bad' },
        ]),
      },
      {
        name: 'empty-gnu-longname',
        expectedCode: 'ARCHIVE_INVALID',
        data: buildTarGzBuffer([
          { name: 'repo/', typeFlag: '5' },
          { name: '././@LongLink', typeFlag: 'L', content: '' },
        ]),
      },
      {
        name: 'global-pax-path-override',
        expectedCode: 'ARCHIVE_SECURITY_VIOLATION',
        data: buildTarGzBuffer([
          {
            name: 'pax_global_header',
            typeFlag: 'g',
            content: buildPaxRecord('path', 'repo/override.txt'),
          },
          { name: 'repo/', typeFlag: '5' },
          { name: 'repo/file.txt', typeFlag: '0', content: 'data' },
        ]),
      },
      {
        name: 'global-pax-size-override',
        expectedCode: 'ARCHIVE_SECURITY_VIOLATION',
        data: buildTarGzBuffer([
          {
            name: 'pax_global_header',
            typeFlag: 'g',
            content: buildPaxRecord('size', '4'),
          },
          { name: 'repo/', typeFlag: '5' },
          { name: 'repo/file.txt', typeFlag: '0', content: 'data' },
        ]),
      },
      {
        name: 'global-pax-linkpath-override',
        expectedCode: 'ARCHIVE_SECURITY_VIOLATION',
        data: buildTarGzBuffer([
          {
            name: 'pax_global_header',
            typeFlag: 'g',
            content: buildPaxRecord('linkpath', '/etc/passwd'),
          },
          { name: 'repo/', typeFlag: '5' },
        ]),
      },
      {
        name: 'global-pax-disallowed-key',
        expectedCode: 'ARCHIVE_SECURITY_VIOLATION',
        data: buildTarGzBuffer([
          {
            name: 'pax_global_header',
            typeFlag: 'g',
            content: buildPaxRecord('mtime', '1700000000'),
          },
          { name: 'repo/', typeFlag: '5' },
        ]),
      },
      {
        name: 'global-pax-control-char-comment',
        expectedCode: 'ARCHIVE_SECURITY_VIOLATION',
        data: buildTarGzBuffer([
          {
            name: 'pax_global_header',
            typeFlag: 'g',
            content: buildPaxRecord('comment', 'abc\u0000def'),
          },
          { name: 'repo/', typeFlag: '5' },
        ]),
      },
      {
        name: 'global-pax-multiple-records',
        expectedCode: 'ARCHIVE_INVALID',
        data: buildTarGzBuffer([
          {
            name: 'pax_global_header',
            typeFlag: 'g',
            content: Buffer.concat([
              buildPaxRecord('comment', '0123456789abcdef0123456789abcdef01234567'),
              buildPaxRecord('path', 'repo/override.txt'),
            ]),
          },
          { name: 'repo/', typeFlag: '5' },
        ]),
      },
      {
        name: 'global-pax-empty',
        expectedCode: 'ARCHIVE_INVALID',
        data: buildTarGzBuffer([
          { name: 'pax_global_header', typeFlag: 'g', content: '' },
          { name: 'repo/', typeFlag: '5' },
        ]),
      },
      {
        name: 'global-pax-malformed',
        expectedCode: 'ARCHIVE_INVALID',
        data: buildTarGzBuffer([
          { name: 'pax_global_header', typeFlag: 'g', content: 'not-valid-pax' },
          { name: 'repo/', typeFlag: '5' },
        ]),
      },
      {
        name: 'global-pax-duplicate',
        expectedCode: 'ARCHIVE_INVALID',
        data: buildTarGzBuffer([
          {
            name: 'pax_global_header',
            typeFlag: 'g',
            content: buildPaxRecord('comment', '0123456789abcdef0123456789abcdef01234567'),
          },
          {
            name: 'pax_global_header',
            typeFlag: 'g',
            content: buildPaxRecord('comment', '0123456789abcdef0123456789abcdef01234567'),
          },
          { name: 'repo/', typeFlag: '5' },
        ]),
      },
      {
        name: 'global-pax-mid-archive',
        expectedCode: 'ARCHIVE_INVALID',
        data: buildTarGzBuffer([
          { name: 'repo/', typeFlag: '5' },
          { name: 'repo/a.txt', typeFlag: '0', content: 'ok' },
          {
            name: 'pax_global_header',
            typeFlag: 'g',
            content: buildPaxRecord('comment', '0123456789abcdef0123456789abcdef01234567'),
          },
        ]),
      },
      {
        name: 'global-pax-oversized',
        expectedCode: 'ARCHIVE_LIMIT_EXCEEDED',
        data: buildTarGzBuffer([
          {
            name: 'pax_global_header',
            typeFlag: 'g',
            content: buildPaxRecord('comment', 'a'.repeat(1200)),
          },
          { name: 'repo/', typeFlag: '5' },
        ]),
      },
    ];

    for (const tc of cases) {
      const archive = await writeArchive(`${tc.name}.tar.gz`, tc.data);
      const caseExtractDir = path.join(extractDir, tc.name);
      await expect(inspectTarGzArchive(archive), tc.name).rejects.toMatchObject({
        code: tc.expectedCode,
      });
      await expect(extractTarGzArchive(archive, caseExtractDir), tc.name).rejects.toMatchObject({
        code: tc.expectedCode,
      });
      if (tc.name.startsWith('global-pax-')) {
        expect(existsSync(caseExtractDir), `${tc.name} created extract dir`).toBe(false);
      }
      expect(existsSync(outsideDir), `${tc.name} wrote outside`).toBe(false);
    }

    // Also test completely invalid gzip
    const corrupt = await writeArchive('corrupt.tar.gz', Buffer.from('not gzip data'));
    const corruptExtractDir = path.join(extractDir, 'corrupt');
    await expect(inspectTarGzArchive(corrupt)).rejects.toMatchObject({ code: 'ARCHIVE_INVALID' });
    await expect(extractTarGzArchive(corrupt, corruptExtractDir)).rejects.toMatchObject({
      code: 'ARCHIVE_INVALID',
    });
    expect(existsSync(corruptExtractDir)).toBe(false);
  });

  it('enforces expanded size, individual file size, entry count, path length, and decompressed stream limits', async () => {
    const bigFile = await writeArchive(
      'big-file.tar.gz',
      buildTarGzBuffer([
        { name: 'repo/', typeFlag: '5' },
        { name: 'repo/big.txt', typeFlag: '0', content: 'x'.repeat(200) },
      ]),
    );
    await expect(
      inspectTarGzArchive(bigFile, { ...DEFAULT_ARCHIVE_LIMITS, maxFileBytes: 100 }),
    ).rejects.toMatchObject({ code: 'ARCHIVE_LIMIT_EXCEEDED' });

    const expanded = await writeArchive(
      'expanded.tar.gz',
      buildTarGzBuffer([
        { name: 'repo/', typeFlag: '5' },
        { name: 'repo/a.txt', typeFlag: '0', content: 'x'.repeat(80) },
        { name: 'repo/b.txt', typeFlag: '0', content: 'y'.repeat(80) },
      ]),
    );
    await expect(
      inspectTarGzArchive(expanded, { ...DEFAULT_ARCHIVE_LIMITS, maxExpandedBytes: 100 }),
    ).rejects.toMatchObject({ code: 'ARCHIVE_LIMIT_EXCEEDED' });

    await expect(
      inspectTarGzArchive(expanded, { ...DEFAULT_ARCHIVE_LIMITS, maxEntryCount: 1 }),
    ).rejects.toMatchObject({ code: 'ARCHIVE_LIMIT_EXCEEDED' });

    await expect(
      inspectTarGzArchive(expanded, { ...DEFAULT_ARCHIVE_LIMITS, maxPathLength: 4 }),
    ).rejects.toMatchObject({ code: 'ARCHIVE_LIMIT_EXCEEDED' });

    const deepArchive = await writeArchive(
      'deep.tar.gz',
      buildTarGzBuffer([
        { name: 'repo/', typeFlag: '5' },
        { name: 'repo/a/b/c.txt', typeFlag: '0', content: 'hi' },
      ]),
    );
    await expect(
      inspectTarGzArchive(deepArchive, { ...DEFAULT_ARCHIVE_LIMITS, maxPathDepth: 2 }),
    ).rejects.toMatchObject({ code: 'ARCHIVE_LIMIT_EXCEEDED' });

    await expect(
      inspectTarGzArchive(bigFile, { ...DEFAULT_ARCHIVE_LIMITS, maxDecompressedStreamBytes: 512 }),
    ).rejects.toMatchObject({ code: 'ARCHIVE_LIMIT_EXCEEDED' });
  });
});
