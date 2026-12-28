import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

import {
  assertTarballContents,
  getNpmInvocation,
  type NpmPackOutput,
} from '../helpers/package-utils.js';

const execFileAsync = promisify(execFile);

describe('compiled package contents', () => {
  const pkg = JSON.parse(readFileSync(path.resolve('package.json'), 'utf8')) as {
    name: string;
    version: string;
  };

  it('includes compiled entry points, runtime schemas, and Node.js shebang on bin.js', () => {
    for (const asset of [
      'dist/index.js',
      'dist/index.d.ts',
      'dist/cli/bin.js',
      'schemas/report.schema.json',
      'schemas/config.schema.json',
    ]) {
      expect(existsSync(path.resolve(asset)), `Missing built asset: ${asset}`).toBe(true);
    }

    const binSource = readFileSync(path.resolve('dist/cli/bin.js'), 'utf8');
    expect(binSource.startsWith('#!/usr/bin/env node')).toBe(true);
  });

  it('packs only runtime assets, README, LICENSE, and package.json', async () => {
    const invocation = getNpmInvocation(['pack', '--dry-run', '--json', '--ignore-scripts']);
    const { stdout } = await execFileAsync(invocation.command, invocation.args, {
      cwd: process.cwd(),
      maxBuffer: 10 * 1024 * 1024,
      timeout: 30_000,
    });

    const parsed = JSON.parse(stdout) as NpmPackOutput[];
    const packInfo = parsed[0];
    if (packInfo === undefined) {
      expect.unreachable('Expected npm pack JSON entry');
    }

    assertTarballContents(packInfo, pkg.name, pkg.version);
  }, 30_000);
});
