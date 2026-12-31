import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  DEFAULT_PRIVATE_KEY_ENV_VAR,
  generateTestSigningKeyPair,
  sha256FileHex,
} from '../../packaging/manifest.mjs';
import { generateAndSignReleaseAssets } from '../../packaging/release-sign.mjs';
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
const VALID_COMMIT_SHA1 = '69f845a6dabe5f6b3c8dbb679c3004747b805d88';
const VALID_COMMIT_SHA256 = '6f8773f7ea3809850dfa3cbddb29a9db0ed2fdc5db8f2a79afd174bf94490b2a';
const VALID_SHA256 = 'e45bfa092db09e77fc14aafbad4c41cf2bf773cbaefadba0ea9ce30f41f48128';
const INVALID_COMMITS = [
  { label: '39-char hex', value: 'a'.repeat(39) },
  { label: '41-char hex', value: 'a'.repeat(41) },
  { label: '63-char hex', value: 'a'.repeat(63) },
  { label: '65-char hex', value: 'a'.repeat(65) },
  { label: 'uppercase 40-char', value: VALID_COMMIT_SHA1.toUpperCase() },
  { label: 'uppercase 64-char', value: VALID_COMMIT_SHA256.toUpperCase() },
  { label: 'non-hex 40-char', value: `${'a'.repeat(39)}g` },
  { label: 'non-hex 64-char', value: `${'a'.repeat(63)}z` },
];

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
  const digest = overrides.digest ?? VALID_COMMIT_SHA1;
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

  it('accepts valid alpha tags matching package.json, embedded version, and main ancestry for both SHA-1 and SHA-256 commits', () => {
    expect(parseAlphaReleaseTag('v0.1.0-alpha')).toBe('0.1.0-alpha');
    expect(parseAlphaReleaseTag('v0.1.0-alpha.1')).toBe('0.1.0-alpha.1');

    for (const commitSha of [VALID_COMMIT_SHA1, VALID_COMMIT_SHA256]) {
      const res = validateReleaseTag({
        tagName: 'v0.1.0-alpha.1',
        packageVersion: '0.1.0-alpha.1',
        commitSha,
        isAncestorOfMain: true,
        embeddedVersion: '0.1.0-alpha.1',
        cliVersionOutput: '0.1.0-alpha.1\n',
      });
      expect(res).toEqual({
        tagName: 'v0.1.0-alpha.1',
        version: '0.1.0-alpha.1',
        channel: 'alpha',
        commitSha,
      });
    }
  });

  it('rejects invalid tags, malformed commit IDs, version mismatches (including 0.0.0), and commits not on main', () => {
    expect(() => parseAlphaReleaseTag('0.1.0-alpha.1')).toThrow(/start with 'v'/i);
    expect(() => parseAlphaReleaseTag('v0.1.0')).toThrow(/alpha/i);
    expect(() => parseAlphaReleaseTag('v0.1.0-beta.1')).toThrow(/alpha/i);
    expect(() => parseAlphaReleaseTag('v0.1.0-rc.1')).toThrow(/alpha/i);

    for (const invalid of INVALID_COMMITS) {
      expect(
        () =>
          validateReleaseTag({
            tagName: 'v0.1.0-alpha.1',
            packageVersion: '0.1.0-alpha.1',
            commitSha: invalid.value,
            isAncestorOfMain: true,
          }),
        `validateReleaseTag should reject ${invalid.label}`,
      ).toThrow(/commit SHA/i);
    }

    expect(() =>
      validateReleaseTag({
        tagName: 'v0.1.0-alpha.1',
        packageVersion: '0.0.0',
        commitSha: VALID_COMMIT_SHA1,
        isAncestorOfMain: true,
      }),
    ).toThrow(/does not match package\.json/i);

    expect(() =>
      validateReleaseTag({
        tagName: 'v0.1.0-alpha.1',
        packageVersion: '0.1.0-alpha.1',
        commitSha: VALID_COMMIT_SHA1,
        isAncestorOfMain: false,
      }),
    ).toThrow(/ancestor/i);

    expect(() =>
      validateReleaseTag({
        tagName: 'v0.1.0-alpha.1',
        packageVersion: '0.1.0-alpha.1',
        commitSha: VALID_COMMIT_SHA1,
        isAncestorOfMain: true,
        embeddedVersion: '0.1.0-alpha.2',
      }),
    ).toThrow(/embedded|app\/package\.json/i);

    expect(() =>
      validateReleaseTag({
        tagName: 'v0.1.0-alpha.1',
        packageVersion: '0.1.0-alpha.1',
        commitSha: VALID_COMMIT_SHA1,
        isAncestorOfMain: true,
        cliVersionOutput: '0.0.0',
      }),
    ).toThrow(/--version/i);
  });

  it('verifies real git main-branch ancestry via CLI invocation for both SHA-1 and SHA-256 repositories', async () => {
    const scriptPath = path.resolve('packaging/validate-release-tag.mjs');

    for (const format of [
      { objectFormat: 'sha1', expectedLength: 40 },
      { objectFormat: 'sha256', expectedLength: 64 },
    ] as const) {
      const formatRepo = await mkdtemp(
        path.join(tmpdir(), `initscope-reltag-${format.objectFormat}-`),
      );
      try {
        execFileSync('git', ['init', `--object-format=${format.objectFormat}`, '-b', 'main'], {
          cwd: formatRepo,
        });
        execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: formatRepo });
        execFileSync('git', ['config', 'user.name', 'Test'], { cwd: formatRepo });
        await writeFile(path.join(formatRepo, 'file.txt'), 'main');
        execFileSync('git', ['add', '.'], { cwd: formatRepo });
        execFileSync('git', ['commit', '-m', 'main commit'], { cwd: formatRepo });
        const mainSha = execFileSync('git', ['rev-parse', 'HEAD'], {
          cwd: formatRepo,
          encoding: 'utf8',
        }).trim();
        expect(mainSha).toHaveLength(format.expectedLength);

        execFileSync('git', ['checkout', '-b', 'side'], { cwd: formatRepo });
        execFileSync('git', ['commit', '--allow-empty', '-m', 'side commit'], { cwd: formatRepo });
        const sideSha = execFileSync('git', ['rev-parse', 'HEAD'], {
          cwd: formatRepo,
          encoding: 'utf8',
        }).trim();

        const pkgPath = path.join(formatRepo, 'package.json');
        await writeFile(pkgPath, JSON.stringify({ version: '0.1.0-alpha.1' }));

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
          { cwd: formatRepo, encoding: 'utf8' },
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
            { cwd: formatRepo, encoding: 'utf8', stdio: 'pipe' },
          ),
        ).toThrow();

        // End-to-end SHA-256 metadata flow without truncation:
        // validate-release-tag -> generateAndSignReleaseAssets -> buildAttestationVerifyArgs -> validateAttestationVerificationPayload
        if (format.objectFormat === 'sha256') {
          const artifactPath = path.join(formatRepo, 'initscope-win-x64.zip');
          await writeFile(artifactPath, Buffer.from('PK-sha256-e2e-artifact'));
          const keyPair = generateTestSigningKeyPair('e2e-sha256-key');
          const pem = keyPair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
          const signed = generateAndSignReleaseAssets({
            version: '0.1.0-alpha.1',
            commit: (JSON.parse(okOut) as { commitSha: string }).commitSha,
            artifactPath,
            signingKeyId: keyPair.keyId,
            outputDir: path.join(formatRepo, 'out'),
            env: {
              [DEFAULT_PRIVATE_KEY_ENV_VAR]: Buffer.from(pem, 'utf8').toString('base64'),
            },
          });
          const writtenManifest = JSON.parse(readFileSync(signed.manifestPath, 'utf8')) as {
            commit: string;
          };
          expect(writtenManifest.commit).toBe(mainSha);
          expect(writtenManifest.commit).toHaveLength(64);

          const artifactSha256 = sha256FileHex(artifactPath);
          const verifyArgs = buildAttestationVerifyArgs({
            artifactPath,
            sourceRef: 'refs/tags/v0.1.0-alpha.1',
            sourceDigest: writtenManifest.commit,
          });
          expect(verifyArgs).toContain(mainSha);
          const attestationRes = validateAttestationVerificationPayload(
            makeValidAttestationPayload({
              digest: mainSha,
              subjectSha256: artifactSha256,
            }),
            {
              expectedFilename: 'initscope-win-x64.zip',
              expectedSha256: artifactSha256,
              sourceRef: 'refs/tags/v0.1.0-alpha.1',
              sourceDigest: writtenManifest.commit,
            },
          );
          expect(attestationRes.sourceDigest).toBe(mainSha);
        }
      } finally {
        await rm(formatRepo, { recursive: true, force: true });
      }
    }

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
          VALID_COMMIT_SHA1,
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

    // Exact GITHUB_SHA must propagate verbatim across validation, metadata, attestation, signing, and draft release creation.
    expect(buildSection).toContain('--commit "$env:GITHUB_SHA"');
    expect(buildSection).toContain('"commit=$($parsed.commitSha)" >> $env:GITHUB_OUTPUT');
    expect(buildSection).toContain('RELEASE_COMMIT: ${{ steps.tag.outputs.commit }}');
    expect(buildSection).toContain('commit   = $env:RELEASE_COMMIT');
    expect(attestSection).toContain('RELEASE_COMMIT: ${{ needs.build.outputs.commit }}');
    expect(attestSection).toContain('--commit "$env:RELEASE_COMMIT"');
    expect(signSection).toContain('RELEASE_COMMIT: ${{ needs.build.outputs.commit }}');
    expect(signSection).toContain('--commit "$env:RELEASE_COMMIT"');
    expect(signSection).toContain('--target "$commit"');
    expect(signSection).toContain('--source-digest $commit');
    expect(WORKFLOW_TEXT).not.toMatch(/\.Substring\s*\(/i);

    // Release-existence check must use the REST API script after signing and before release creation.
    expect(signSection).not.toContain('gh release view');
    const signScriptIdx = signSection.indexOf('node packaging/release-sign.mjs');
    const checkScriptIdx = signSection.indexOf('node packaging/check-release-tag-availability.mjs');
    const createReleaseIdx = signSection.indexOf('gh release create "$tag"');
    expect(signScriptIdx).toBeGreaterThan(-1);
    expect(checkScriptIdx).toBeGreaterThan(signScriptIdx);
    expect(createReleaseIdx).toBeGreaterThan(checkScriptIdx);

    // No `run:` block may directly interpolate `${{ ... }}` expressions; pass via step `env:`.
    const runBlocks = [...WORKFLOW_TEXT.matchAll(/^\s*run:\s*\|?\r?\n((?:\s{10,}.*\r?\n?)*)/gm)];
    for (const match of runBlocks) {
      expect(match[1] ?? '').not.toContain('${{');
    }
  });
});

describe('attestation verification constraints', () => {
  it('builds strictly constrained gh attestation verify flags for both SHA-1 and SHA-256 commits', () => {
    for (const sourceDigest of [VALID_COMMIT_SHA1, VALID_COMMIT_SHA256]) {
      const args = buildAttestationVerifyArgs({
        artifactPath: 'release-input/initscope-win-x64.zip',
        sourceRef: 'refs/tags/v0.1.0-alpha.1',
        sourceDigest,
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
        sourceDigest,
        '--predicate-type',
        EXPECTED_PREDICATE_TYPE,
        '--deny-self-hosted-runners',
        '--digest-alg',
        'sha256',
        '--format',
        'json',
      ]);
    }

    for (const invalid of INVALID_COMMITS) {
      expect(
        () =>
          buildAttestationVerifyArgs({
            artifactPath: 'release-input/initscope-win-x64.zip',
            sourceRef: 'refs/tags/v0.1.0-alpha.1',
            sourceDigest: invalid.value,
          }),
        `buildAttestationVerifyArgs should reject ${invalid.label}`,
      ).toThrow(/sourceDigest/i);
    }
  });

  it('accepts matching attestations for both SHA-1 and SHA-256 commits and rejects mismatched or malformed digests', () => {
    const expected = {
      expectedFilename: 'initscope-win-x64.zip',
      expectedSha256: VALID_SHA256,
      sourceRef: 'refs/tags/v0.1.0-alpha.1',
      sourceDigest: VALID_COMMIT_SHA1,
    };

    expect(
      validateAttestationVerificationPayload(makeValidAttestationPayload(), expected),
    ).toMatchObject({
      verified: true,
      subjectSha256: VALID_SHA256,
      sourceDigest: VALID_COMMIT_SHA1,
    });

    const expectedSha256 = { ...expected, sourceDigest: VALID_COMMIT_SHA256 };
    expect(
      validateAttestationVerificationPayload(
        makeValidAttestationPayload({ digest: VALID_COMMIT_SHA256 }),
        expectedSha256,
      ),
    ).toMatchObject({
      verified: true,
      subjectSha256: VALID_SHA256,
      sourceDigest: VALID_COMMIT_SHA256,
    });

    for (const invalid of INVALID_COMMITS) {
      expect(
        () =>
          validateAttestationVerificationPayload(makeValidAttestationPayload(), {
            ...expected,
            sourceDigest: invalid.value,
          }),
        `validateAttestationVerificationPayload should reject ${invalid.label}`,
      ).toThrow(/sourceDigest/i);
    }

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
        makeValidAttestationPayload({ digest: 'a'.repeat(64) }),
        expectedSha256,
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
