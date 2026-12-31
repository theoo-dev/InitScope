import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { COMMIT_SHA_PATTERN, SHA256_PATTERN, sha256FileHex } from './manifest.mjs';

export const EXPECTED_REPOSITORY = 'theoo-dev/InitScope';
export const EXPECTED_SIGNER_WORKFLOW = 'theoo-dev/InitScope/.github/workflows/release-alpha.yml';
export const EXPECTED_PREDICATE_TYPE = 'https://slsa.dev/provenance/v1';

export function buildAttestationVerifyArgs({
  artifactPath,
  repository = EXPECTED_REPOSITORY,
  signerWorkflow = EXPECTED_SIGNER_WORKFLOW,
  sourceRef,
  sourceDigest,
  predicateType = EXPECTED_PREDICATE_TYPE,
}) {
  if (typeof artifactPath !== 'string' || artifactPath.length === 0) {
    throw new Error('artifactPath is required.');
  }
  if (typeof sourceRef !== 'string' || !sourceRef.startsWith('refs/tags/v')) {
    throw new Error(`sourceRef must be a release tag ref (refs/tags/v...): ${String(sourceRef)}`);
  }
  if (typeof sourceDigest !== 'string' || !COMMIT_SHA_PATTERN.test(sourceDigest)) {
    throw new Error(
      `sourceDigest must be a 40-char SHA-1 or 64-char SHA-256 lowercase commit SHA: ${String(sourceDigest)}`,
    );
  }

  return [
    'attestation',
    'verify',
    artifactPath,
    '--repo',
    repository,
    '--signer-workflow',
    signerWorkflow,
    '--source-ref',
    sourceRef,
    '--source-digest',
    sourceDigest,
    '--predicate-type',
    predicateType,
    '--deny-self-hosted-runners',
    '--digest-alg',
    'sha256',
    '--format',
    'json',
  ];
}

/**
 * Validates the JSON output returned by `gh attestation verify --format json`
 * against exact expected repository, workflow, ref, commit, subject name, and digest.
 */
export function validateAttestationVerificationPayload(
  payload,
  {
    expectedFilename,
    expectedSha256,
    repository = EXPECTED_REPOSITORY,
    signerWorkflow = EXPECTED_SIGNER_WORKFLOW,
    sourceRef,
    sourceDigest,
    predicateType = EXPECTED_PREDICATE_TYPE,
  },
) {
  if (!SHA256_PATTERN.test(expectedSha256)) {
    throw new Error(`Invalid expectedSha256: ${String(expectedSha256)}`);
  }
  if (typeof sourceDigest !== 'string' || !COMMIT_SHA_PATTERN.test(sourceDigest)) {
    throw new Error(
      `Invalid sourceDigest (expected 40-char SHA-1 or 64-char SHA-256 lowercase commit SHA): ${String(sourceDigest)}`,
    );
  }
  if (!Array.isArray(payload) || payload.length === 0) {
    throw new Error('Attestation verification returned no matching attestations.');
  }

  const expectedWorkflowPath = signerWorkflow.startsWith(`${repository}/`)
    ? signerWorkflow.slice(repository.length + 1)
    : signerWorkflow;

  for (const entry of payload) {
    const cert = entry?.verificationResult?.signature?.certificate;
    const stmt = entry?.verificationResult?.statement;
    if (cert === undefined || stmt === undefined) {
      continue;
    }

    if (stmt.predicateType !== predicateType) {
      continue;
    }
    if (cert.sourceRepositoryURI !== `https://github.com/${repository}`) {
      continue;
    }
    if (cert.sourceRepositoryRef !== sourceRef) {
      continue;
    }
    if (cert.sourceRepositoryDigest !== sourceDigest) {
      continue;
    }
    const san = typeof cert.subjectAlternativeName === 'string' ? cert.subjectAlternativeName : '';
    const expectedSan = `https://github.com/${repository}/${expectedWorkflowPath}@${sourceRef}`;
    if (san !== expectedSan) {
      continue;
    }

    const subjects = Array.isArray(stmt.subject) ? stmt.subject : [];
    const matchingSubject = subjects.find(
      (subj) => subj?.name === expectedFilename && subj?.digest?.sha256 === expectedSha256,
    );
    if (matchingSubject !== undefined) {
      return {
        verified: true,
        subjectName: matchingSubject.name,
        subjectSha256: matchingSubject.digest.sha256,
        repository,
        signerWorkflow,
        sourceRef,
        sourceDigest,
      };
    }
  }

  throw new Error(
    `No verified attestation matched repository=${repository}, workflow=${signerWorkflow}, ref=${sourceRef}, commit=${sourceDigest}, subject=${expectedFilename}, sha256=${expectedSha256}.`,
  );
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    const next = argv[i + 1];
    if (token === '--artifact' && next !== undefined) {
      args.artifactPath = next;
      i += 1;
    } else if (token === '--ref' && next !== undefined) {
      args.sourceRef = next;
      i += 1;
    } else if (token === '--commit' && next !== undefined) {
      args.sourceDigest = next;
      i += 1;
    } else if (token === '--sha256' && next !== undefined) {
      args.expectedSha256 = next;
      i += 1;
    } else {
      throw new Error(`Unknown or incomplete argument: ${token}`);
    }
  }
  return args;
}

const isDirectRun =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  try {
    const parsed = parseArgs(process.argv.slice(2));
    if (typeof parsed.artifactPath !== 'string' || parsed.artifactPath.length === 0) {
      throw new Error('Missing required --artifact argument.');
    }
    const verifyArgs = buildAttestationVerifyArgs({
      artifactPath: parsed.artifactPath,
      sourceRef: parsed.sourceRef,
      sourceDigest: parsed.sourceDigest,
    });
    const expectedSha256 = parsed.expectedSha256 ?? sha256FileHex(parsed.artifactPath);
    const run = spawnSync('gh', verifyArgs, { encoding: 'utf8' });
    if (run.status !== 0) {
      const detail = run.error ? run.error.message : run.stderr;
      throw new Error(`gh attestation verify failed (exit ${run.status}): ${detail}`);
    }
    const payload = JSON.parse(run.stdout);
    const validated = validateAttestationVerificationPayload(payload, {
      expectedFilename: path.basename(parsed.artifactPath),
      expectedSha256,
      sourceRef: parsed.sourceRef,
      sourceDigest: parsed.sourceDigest,
    });
    console.log(JSON.stringify(validated));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
