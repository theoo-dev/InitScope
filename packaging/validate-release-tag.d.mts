export interface ValidateReleaseTagInput {
  readonly tagName: string;
  readonly packageVersion: string;
  /** Exact Git commit object ID (40-char lowercase SHA-1 or 64-char lowercase SHA-256). */
  readonly commitSha: string;
  readonly isAncestorOfMain: boolean;
  readonly embeddedVersion?: string;
  readonly cliVersionOutput?: string;
}

export interface ValidatedReleaseTag {
  readonly tagName: string;
  readonly version: string;
  readonly channel: 'alpha';
  /** Exact Git commit object ID (40-char lowercase SHA-1 or 64-char lowercase SHA-256). */
  readonly commitSha: string;
}

export function parseAlphaReleaseTag(tagName: string): string;
export function validateReleaseTag(input: ValidateReleaseTagInput): ValidatedReleaseTag;
