export interface ValidateReleaseTagInput {
  readonly tagName: string;
  readonly packageVersion: string;
  readonly commitSha: string;
  readonly isAncestorOfMain: boolean;
  readonly embeddedVersion?: string;
  readonly cliVersionOutput?: string;
}

export interface ValidatedReleaseTag {
  readonly tagName: string;
  readonly version: string;
  readonly channel: 'alpha';
  readonly commitSha: string;
}

export function parseAlphaReleaseTag(tagName: string): string;
export function validateReleaseTag(input: ValidateReleaseTagInput): ValidatedReleaseTag;
