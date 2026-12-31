export const EXPECTED_REPOSITORY: string;
export const EXPECTED_SIGNER_WORKFLOW: string;
export const EXPECTED_PREDICATE_TYPE: string;

export interface BuildAttestationVerifyArgsInput {
  readonly artifactPath: string;
  readonly repository?: string;
  readonly signerWorkflow?: string;
  readonly sourceRef: string;
  readonly sourceDigest: string;
  readonly predicateType?: string;
}

export interface ValidateAttestationPayloadInput {
  readonly expectedFilename: string;
  readonly expectedSha256: string;
  readonly repository?: string;
  readonly signerWorkflow?: string;
  readonly sourceRef: string;
  readonly sourceDigest: string;
  readonly predicateType?: string;
}

export interface ValidatedAttestationResult {
  readonly verified: true;
  readonly subjectName: string;
  readonly subjectSha256: string;
  readonly repository: string;
  readonly signerWorkflow: string;
  readonly sourceRef: string;
  readonly sourceDigest: string;
}

export function buildAttestationVerifyArgs(input: BuildAttestationVerifyArgsInput): string[];
export function validateAttestationVerificationPayload(
  payload: unknown,
  input: ValidateAttestationPayloadInput,
): ValidatedAttestationResult;
