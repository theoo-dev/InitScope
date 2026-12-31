export const DEFAULT_GITHUB_API_BASE_URL: string;
export const DEFAULT_REQUEST_TIMEOUT_MS: number;

export interface CheckReleaseTagAvailabilityInput {
  readonly repository: string | undefined;
  readonly tag: string | undefined;
  readonly token: string | undefined;
  readonly fetchImpl?: typeof globalThis.fetch;
  readonly apiBaseUrl?: string;
  readonly timeoutMs?: number;
}

export interface ReleaseTagAvailabilityResult {
  readonly available: true;
  readonly status: 404;
  readonly repository: string;
  readonly tag: string;
}

export interface CheckReleaseTagAvailabilityOptions {
  readonly fetchImpl?: typeof globalThis.fetch;
  readonly apiBaseUrl?: string;
  readonly timeoutMs?: number;
}

export function checkReleaseTagAvailability(
  input: CheckReleaseTagAvailabilityInput,
): Promise<ReleaseTagAvailabilityResult>;

export function checkReleaseTagAvailabilityFromEnv(
  env?: Readonly<Record<string, string | undefined>>,
  options?: CheckReleaseTagAvailabilityOptions,
): Promise<ReleaseTagAvailabilityResult>;
