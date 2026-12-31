import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { parseAlphaReleaseTag, validateReleaseTag } from '../../packaging/validate-release-tag.mjs';
import {
  EXPECTED_PREDICATE_TYPE,
  EXPECTED_REPOSITORY,
  EXPECTED_SIGNER_WORKFLOW,
  buildAttestationVerifyArgs,
  validateAttestationVerificationPayload,
} from '../../packaging/verify-attestation.mjs';

const WORKFLOW_PATH = path.resolve('.github/workflows/release-alpha.yml');
const WORKFLOW_TEXT = readFileSync(WORKFLOW_PATH, 'utf8').replaceAll('\r\n', '\n');
const VALID_COMMIT = '69f845a6dabe5f6b3c8dbb679c3004747b805d88';
const VALID_SHA256 = 'e45bfa092db09e77fc14aafbad4c41cf2bf773cbaefadba0ea9ce30f41f48128';

function makeValidAttestationPayload(
  overrides: {
    readonly repository?: string;
    readonly workflowPath?: string;
    readonly ref?: string;
    readonly digest?: string;
    readonly predicateType?: string;
    readonly subjectName?: string;
    readonly subjectSha256?: string;
  } = {},
) {
  const repository = overrides.repository ?? EXPECTED_REPOSITORY;
  const workflowPath = overrides.workflowPath ?? '.github/workflows/release-alpha.yml';
  const ref = overrides.ref ?? 'refs/tags/v0.1.0-alpha.1';
  const digest = overrides.digest ?? VALID_COMMIT;
  return [
    {
      verificationResult: {
        signature: {
          certificate: {
            sourceRepositoryURI: `https://github.com/${repository}`,
            sourceRepositoryRef: ref,
            sourceRepositoryDigest: digest,
            subjectAlternativeName: `https://github.com/${repository}/${workflowPath}@${ref}`,
          },
        },
        statement: {
          predicateType: overrides.predicateType ?? EXPECTED_PREDICATE_TYPE,
          subject: [
            {
              name: overrides.subjectName ?? 'initscope-win-x64.zip',
              digest: { sha256: overrides.subjectSha256 ?? VALID_SHA256 },
            },
          ],
        },
      },
    },
  ];
}

describe('release tag validation', () => {
  let repoDir: string;

  beforeAll(async () => {
    repoDir = await mkdtemp(path.join(tmpdir(), 'initscope-reltag-'));
    execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });
    await writeFile(path.join(repoDir, 'file.txt'), 'main');
    execFileSync('git', ['add', '.'], { cwd: repoDir });
    execFileSync('git', ['commit', '-m', 'main commit'], { cwd: repoDir });
  });

  afterAll(async () => {
    await rm(repoDir, { recursive: true, force: true });
  });

  it('accepts valid alpha tags matching package.json, embedded version, and main ancestry', () => {
    expect(parseAlphaReleaseTag('v0.1.0-alpha')).toBe('0.1.0-alpha');
    expect(parseAlphaReleaseTag('v0.1.0-alpha.1')).toBe('0.1.0-alpha.1');

    const res = validateReleaseTag({
      tagName: 'v0.1.0-alpha.1',
      packageVersion: '0.1.0-alpha.1',
      commitSha: VALID_COMMIT,
      isAncestorOfMain: true,
      embeddedVersion: '0.1.0-alpha.1',
      cliVersionOutput: '0.1.0-alpha.1\n',
    });
    expect(res).toEqual({
      tagName: 'v0.1.0-alpha.1',
      version: '0.1.0-alpha.1',
      channel: 'alpha',
      commitSha: VALID_COMMIT,
    });
  });

  it('rejects invalid tags, version mismatches (including 0.0.0), and commits not on main', () => {
    expect(() => parseAlphaReleaseTag('0.1.0-alpha.1')).toThrow(/start with 'v'/i);
    expect(() => parseAlphaReleaseTag('v0.1.0')).toThrow(/alpha/i);
    expect(() => parseAlphaReleaseTag('v0.1.0-beta.1')).toThrow(/alpha/i);
    expect(() => parseAlphaReleaseTag('v0.1.0-rc.1')).toThrow(/alpha/i);

    expect(() =>
      validateReleaseTag({
        tagName: 'v0.1.0-alpha.1',
        packageVersion: '0.0.0',
        commitSha: VALID_COMMIT,
        isAncestorOfMain: true,
      }),
    ).toThrow(/does not match package\.json/i);

    expect(() =>
      validateReleaseTag({
        tagName: 'v0.1.0-alpha.1',
        packageVersion: '0.1.0-alpha.1',
        commitSha: VALID_COMMIT,
        isAncestorOfMain: false,
      }),
    ).toThrow(/ancestor/i);

    expect(() =>
      validateReleaseTag({
        tagName: 'v0.1.0-alpha.1',
        packageVersion: '0.1.0-alpha.1',
        commitSha: VALID_COMMIT,
        isAncestorOfMain: true,
        embeddedVersion: '0.1.0-alpha.2',
      }),
    ).toThrow(/embedded|app\/package\.json/i);

    expect(() =>
      validateReleaseTag({
        tagName: 'v0.1.0-alpha.1',
        packageVersion: '0.1.0-alpha.1',
        commitSha: VALID_COMMIT,
        isAncestorOfMain: true,
        cliVersionOutput: '0.0.0',
      }),
    ).toThrow(/--version/i);
  });

  it('verifies real git main-branch ancestry via CLI invocation', () => {
    const mainSha = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: repoDir,
      encoding: 'utf8',
    }).trim();
    execFileSync('git', ['checkout', '-b', 'side'], { cwd: repoDir });
    execFileSync('git', ['commit', '--allow-empty', '-m', 'side commit'], { cwd: repoDir });
    const sideSha = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: repoDir,
      encoding: 'utf8',
    }).trim();

    const pkgPath = path.join(repoDir, 'package.json');
    execFileSync(
      process.execPath,
      [
        '-e',
        `require('node:fs').writeFileSync(${JSON.stringify(pkgPath)}, JSON.stringify({ version: '0.1.0-alpha.1' }))`,
      ],
      { cwd: repoDir },
    );

    const scriptPath = path.resolve('packaging/validate-release-tag.mjs');
    const okOut = execFileSync(
      process.execPath,
      [
        scriptPath,
        '--tag',
        'v0.1.0-alpha.1',
        '--commit',
        mainSha,
        '--main-ref',
        'main',
        '--package-json',
        pkgPath,
      ],
      { cwd: repoDir, encoding: 'utf8' },
    );
    expect(JSON.parse(okOut)).toMatchObject({ version: '0.1.0-alpha.1', commitSha: mainSha });

    expect(() =>
      execFileSync(
        process.execPath,
        [
          scriptPath,
          '--tag',
          'v0.1.0-alpha.1',
          '--commit',
          sideSha,
          '--main-ref',
          'main',
          '--package-json',
          pkgPath,
        ],
        { cwd: repoDir, encoding: 'utf8', stdio: 'pipe' },
      ),
    ).toThrow();

    // Invalid tag or commit SHA must fail before attempting to read package.json.
    const missingPkgPath = path.join(repoDir, 'does-not-exist-package.json');
    expect(() =>
      execFileSync(
        process.execPath,
        [
          scriptPath,
          '--tag',
          'v0.1.0-beta.1',
          '--commit',
          mainSha,
          '--main-ref',
          'main',
          '--package-json',
          missingPkgPath,
        ],
        { cwd: repoDir, encoding: 'utf8', stdio: 'pipe' },
      ),
    ).toThrow(/alpha/i);

    expect(() =>
      execFileSync(
        process.execPath,
        [
          scriptPath,
          '--tag',
          'v0.1.0-alpha.1',
          '--commit',
          'not-a-sha',
          '--main-ref',
          'main',
          '--package-json',
          missingPkgPath,
        ],
        { cwd: repoDir, encoding: 'utf8', stdio: 'pipe' },
      ),
    ).toThrow(/commit SHA/i);
  });
});

describe('release-alpha.yml security and job-separation contract', () => {
  it('triggers only on alpha tags, denies default permissions, serializes runs, and pins all actions to full SHAs', () => {
    expect(WORKFLOW_TEXT).toContain("tags:\n      - 'v*-alpha'\n      - 'v*-alpha.*'");
    expect(WORKFLOW_TEXT).not.toMatch(/^\s*pull_request(_target)?:/m);
    expect(WORKFLOW_TEXT).toMatch(/^permissions:\s*\{\}/m);
    expect(WORKFLOW_TEXT).toMatch(/concurrency:\s*\n\s*group:\s*release-alpha-/);
    expect(WORKFLOW_TEXT).toContain('cancel-in-progress: false');

    const usesLines = [...WORKFLOW_TEXT.matchAll(/uses:\s*([^\s#]+)/g)].map((m) => m[1] ?? '');
    expect(usesLines.length).toBeGreaterThanOrEqual(5);
    for (const ref of usesLines) {
      expect(ref, `Action must be pinned to full 40-char commit SHA: ${ref}`).toMatch(
        /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+@[0-9a-f]{40}$/,
      );
    }
    expect(usesLines).toContain('actions/attest@1e69f48acb82d1966a394da916b4c1698aa569d6');
  });

  it('isolates secrets strictly inside the protected release-alpha signing job and creates a draft prerelease', () => {
    const buildIdx = WORKFLOW_TEXT.indexOf('  build:');
    const attestIdx = WORKFLOW_TEXT.indexOf('  attest:');
    const signIdx = WORKFLOW_TEXT.indexOf('  sign-and-draft-release:');
    expect(buildIdx).toBeGreaterThan(0);
    expect(attestIdx).toBeGreaterThan(buildIdx);
    expect(signIdx).toBeGreaterThan(attestIdx);

    const buildSection = WORKFLOW_TEXT.slice(buildIdx, attestIdx);
    const attestSection = WORKFLOW_TEXT.slice(attestIdx, signIdx);
    const signSection = WORKFLOW_TEXT.slice(signIdx);

    expect(buildSection).not.toContain('secrets.');
    expect(buildSection).not.toContain('environment:');
    expect(attestSection).not.toContain('secrets.');
    expect(attestSection).not.toContain('environment:');
    expect(attestSection).toContain('id-token: write');
    expect(attestSection).toContain('attestations: write');
    expect(attestSection).toContain('verify-attestation.mjs');

    expect(signSection).toContain('environment: release-alpha');
    expect(signSection).toContain('contents: write');
    expect(signSection).toContain('secrets.INITSCOPE_RELEASE_PRIVATE_KEY_BASE64');
    expect(signSection).toContain('vars.INITSCOPE_RELEASE_KEY_ID');
    expect(signSection).toContain('--draft');
    expect(signSection).toContain('--prerelease');
    expect(signSection).toContain('release-assets/release-manifest.json');
    expect(signSection).toContain('release-assets/release-manifest.json.sig');
    expect(signSection).toContain('release-assets/SHA256SUMS.txt');
    expect(signSection).toContain('launcher/launcher.ps1');
    // Secret must never appear in a shell `run:` command line argument.
    expect(signSection).not.toMatch(/--private-key/i);
    // Fenced code blocks in PowerShell release notes must use single-quoted triple backticks.
    expect(signSection).toContain("'```powershell'");
    expect(signSection).toContain("'```'");

    // No `run:` block may directly interpolate `${{ ... }}` expressions; pass via step `env:`.
    const runBlocks = [...WORKFLOW_TEXT.matchAll(/^\s*run:\s*\|?\r?\n((?:\s{10,}.*\r?\n?)*)/gm)];
    for (const match of runBlocks) {
      expect(match[1] ?? '').not.toContain('${{');
    }
  });
});

describe('attestation verification constraints', () => {
  it('builds strictly constrained gh attestation verify flags', () => {
    const args = buildAttestationVerifyArgs({
      artifactPath: 'release-input/initscope-win-x64.zip',
      sourceRef: 'refs/tags/v0.1.0-alpha.1',
      sourceDigest: VALID_COMMIT,
    });
    expect(args).toEqual([
      'attestation',
      'verify',
      'release-input/initscope-win-x64.zip',
      '--repo',
      EXPECTED_REPOSITORY,
      '--signer-workflow',
      EXPECTED_SIGNER_WORKFLOW,
      '--source-ref',
      'refs/tags/v0.1.0-alpha.1',
      '--source-digest',
      VALID_COMMIT,
      '--predicate-type',
      EXPECTED_PREDICATE_TYPE,
      '--deny-self-hosted-runners',
      '--digest-alg',
      'sha256',
      '--format',
      'json',
    ]);
  });

  it('accepts matching attestations and rejects mismatched repo, workflow, ref, commit, predicate, or digest', () => {
    const expected = {
      expectedFilename: 'initscope-win-x64.zip',
      expectedSha256: VALID_SHA256,
      sourceRef: 'refs/tags/v0.1.0-alpha.1',
      sourceDigest: VALID_COMMIT,
    };

    expect(
      validateAttestationVerificationPayload(makeValidAttestationPayload(), expected),
    ).toMatchObject({ verified: true, subjectSha256: VALID_SHA256 });

    expect(() =>
      validateAttestationVerificationPayload(
        makeValidAttestationPayload({ repository: 'evil/fork' }),
        expected,
      ),
    ).toThrow(/No verified attestation/);

    expect(() =>
      validateAttestationVerificationPayload(
        makeValidAttestationPayload({ workflowPath: '.github/workflows/ci.yml' }),
        expected,
      ),
    ).toThrow(/No verified attestation/);

    expect(() =>
      validateAttestationVerificationPayload(
        makeValidAttestationPayload({ ref: 'refs/tags/v0.1.0-alpha.2' }),
        expected,
      ),
    ).toThrow(/No verified attestation/);

    expect(() =>
      validateAttestationVerificationPayload(
        makeValidAttestationPayload({ digest: 'a'.repeat(40) }),
        expected,
      ),
    ).toThrow(/No verified attestation/);

    expect(() =>
      validateAttestationVerificationPayload(
        makeValidAttestationPayload({ predicateType: 'https://example.com/fake' }),
        expected,
      ),
    ).toThrow(/No verified attestation/);

    expect(() =>
      validateAttestationVerificationPayload(
        makeValidAttestationPayload({ subjectSha256: 'b'.repeat(64) }),
        expected,
      ),
    ).toThrow(/No verified attestation/);

    expect(() => validateAttestationVerificationPayload([], expected)).toThrow(/no matching/i);

    // Reject crafted subjectAlternativeName containing extra segments between '@' delimiters.
    const craftedSanPayload = makeValidAttestationPayload();
    const craftedEntry = craftedSanPayload[0];
    expect(craftedEntry).toBeDefined();
    if (craftedEntry !== undefined) {
      craftedEntry.verificationResult.signature.certificate.subjectAlternativeName = `https://github.com/${EXPECTED_REPOSITORY}/.github/workflows/release-alpha.yml@evil@refs/tags/v0.1.0-alpha.1`;
    }
    expect(() => validateAttestationVerificationPayload(craftedSanPayload, expected)).toThrow(
      /No verified attestation/,
    );
  });
});
