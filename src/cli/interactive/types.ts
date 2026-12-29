import type { DiscoveryFsAdapter } from '../../core/discovery/index.js';
import type { HistoryFsAdapter } from '../../core/history/index.js';
import type { ReportOutputFsAdapter } from '../../core/reports/index.js';
import type { GitHubAcquisitionOptions } from '../../sources/index.js';
import type { FailOnOption, ProfileOption } from '../options.js';
import type { PathAccessAdapter } from '../path-validator.js';

export type LineReadResult =
  | { readonly kind: 'value'; readonly value: string }
  | { readonly kind: 'cancel' }
  | { readonly kind: 'interrupt' };

/**
 * Narrow terminal adapter used by Interactive Mode so prompts, navigation,
 * cancellation, and cleanup stay testable without relying on a live OS TTY.
 */
export interface InteractiveTerminal {
  readonly isTTY: boolean;
  readonly color: boolean;
  getWidth(): number;
  write(text: string): void;
  readLine(promptText: string): Promise<LineReadResult>;
  /**
   * Registers a scoped Ctrl+C handler for the duration of an active operation
   * (such as scanning). Call the returned function to unregister it.
   */
  onInterrupt(handler: () => void): () => void;
  /**
   * Idempotently restores terminal mode, listeners, and stdin state.
   */
  cleanup(): void;
}

export type InteractiveConfigMode = 'auto' | 'explicit' | 'disabled';

export interface InteractiveSessionPreferences {
  profile: ProfileOption;
  profileOverridden: boolean;
  failOn: FailOnOption;
  failOnOverridden: boolean;
  noHistory: boolean;
}

export interface InteractiveScanSettings {
  targetPath: string;
  profile: ProfileOption;
  profileOverridden: boolean;
  configMode: InteractiveConfigMode;
  explicitConfigPath?: string;
  failOn: FailOnOption;
  failOnOverridden: boolean;
  noHistory: boolean;
}

export interface InteractiveAppContext {
  readonly cwd?: string;
  readonly version?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly isTTY?: boolean;
  readonly terminalWidth?: number;
  readonly now?: () => string;
  readonly fsAccess?: PathAccessAdapter;
  readonly fs?: DiscoveryFsAdapter;
  readonly reportOutputFs?: ReportOutputFsAdapter;
  readonly historyDir?: string;
  readonly historyFs?: HistoryFsAdapter;
  readonly historyIdFactory?: () => string;
  readonly githubAcquisition?: GitHubAcquisitionOptions;
  readonly terminal?: InteractiveTerminal;
  readonly stdout?: (chunk: string) => void;
  readonly stderr?: (chunk: string) => void;
}
