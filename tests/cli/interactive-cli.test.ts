import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { EXIT_CODES } from '../../src/cli/errors.js';
import type { InteractiveTerminal, LineReadResult } from '../../src/cli/interactive/types.js';
import { normalizePastedPath } from '../../src/cli/interactive/prompts.js';
import { formatProgressLine } from '../../src/cli/interactive/progress.js';
import { runCli } from '../../src/cli/program.js';
import {
  defaultDiscoveryFs,
  listHistoryEntries,
  validateScanReport,
  type DiscoveryFsAdapter,
  type GitHubFetchLike,
} from '../../src/index.js';
import { buildTarGzBuffer } from '../helpers/tar-utils.js';

interface ScriptedTerminalOptions {
  readonly inputs: readonly LineReadResult[];
  readonly color?: boolean;
  readonly width?: number;
  readonly isTTY?: boolean;
  readonly triggerInterruptOnWrite?: RegExp;
}

class ScriptedTerminal implements InteractiveTerminal {
  public readonly isTTY: boolean;
  public readonly color: boolean;
  public output = '';
  public cleanupCalls = 0;
  public interruptHandlersRegistered = 0;
  public interruptHandlersDisposed = 0;
  private readonly width: number;
  private readonly queue: LineReadResult[];
  private readonly triggerInterruptOnWrite?: RegExp;
  private interruptHandler?: () => void;
  private triggeredInterrupt = false;

  constructor(options: ScriptedTerminalOptions) {
    this.isTTY = options.isTTY ?? true;
    this.color = options.color ?? false;
    this.width = options.width ?? 80;
    this.queue = [...options.inputs];
    this.triggerInterruptOnWrite = options.triggerInterruptOnWrite;
  }

  public getWidth(): number {
    return this.width;
  }

  public write(text: string): void {
    this.output += text;
    if (
      !this.triggeredInterrupt &&
      this.triggerInterruptOnWrite !== undefined &&
      this.interruptHandler !== undefined &&
      this.triggerInterruptOnWrite.test(this.output)
    ) {
      this.triggeredInterrupt = true;
      this.interruptHandler();
    }
  }

  public async readLine(promptText: string): Promise<LineReadResult> {
    this.write(promptText);
    const next = this.queue.shift();
    if (next === undefined) {
      return { kind: 'interrupt' };
    }
    if (next.kind === 'value') {
      this.write(`${next.value}\n`);
    }
    return next;
  }

  public onInterrupt(handler: () => void): () => void {
    this.interruptHandlersRegistered += 1;
    this.interruptHandler = handler;
    return () => {
      if (this.interruptHandler === handler) {
        this.interruptHandler = undefined;
      }
      this.interruptHandlersDisposed += 1;
    };
  }

  public cleanup(): void {
    this.cleanupCalls += 1;
  }
}

const val = (value: string): LineReadResult => ({ kind: 'value', value });
const cancel = (): LineReadResult => ({ kind: 'cancel' });
const interrupt = (): LineReadResult => ({ kind: 'interrupt' });

function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-9;]*m/g, '');
}

async function seedInconsistentNodeRepo(dir: string): Promise<void> {
  await mkdir(path.join(dir, 'src'), { recursive: true });
  await writeFile(path.join(dir, '.env'), 'API_SECRET=INTERACTIVE_SECRET_SENTINEL\n', 'utf8');
  await writeFile(
    path.join(dir, 'package.json'),
    JSON.stringify({
      name: 'interactive-fixture',
      engines: { node: '>=24.0.0' },
      scripts: { test: 'node --test' },
    }),
    'utf8',
  );
  await writeFile(path.join(dir, '.nvmrc'), '18.0.0\n', 'utf8');
  await writeFile(path.join(dir, '.env.example'), 'PORT=\n', 'utf8');
  await writeFile(
    path.join(dir, 'src', 'app.js'),
    'export const secret = process.env.API_SECRET;\n',
    'utf8',
  );
  await writeFile(
    path.join(dir, 'README.md'),
    '```bash\nnpm run nonexistent-script\n```\n',
    'utf8',
  );
}

describe('Interactive CLI and unified command experience', () => {
  let tempRoot: string;
  let repoDir: string;
  let historyDir: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), 'initscope-interactive-'));
    repoDir = path.join(tempRoot, 'café project 日本語');
    historyDir = path.join(tempRoot, 'history-v1');
    await seedInconsistentNodeRepo(repoDir);
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  describe('entry routing and backward compatibility', () => {
    it('launches Interactive Mode with no arguments when a TTY is available', async () => {
      const terminal = new ScriptedTerminal({ inputs: [val('5')] });
      const exitCode = await runCli([], {
        cwd: repoDir,
        historyDir,
        interactiveTerminal: terminal,
      });

      expect(exitCode).toBe(EXIT_CODES.SUCCESS);
      expect(terminal.output).toContain('InitScope');
      expect(terminal.output).toContain('Scan a Local Project');
      expect(terminal.output).toContain('Goodbye.');
      expect(terminal.cleanupCalls).toBe(1);
    });

    it('launches Interactive Mode with explicit --interactive when a TTY is available', async () => {
      const terminal = new ScriptedTerminal({ inputs: [val('5')] });
      const exitCode = await runCli(['--interactive'], {
        cwd: repoDir,
        historyDir,
        interactiveTerminal: terminal,
      });

      expect(exitCode).toBe(EXIT_CODES.SUCCESS);
      expect(terminal.output).toContain('Repository Readiness Scanner');
      expect(terminal.cleanupCalls).toBe(1);
    });

    it('does not hang on no arguments without TTY and prints help + guidance', async () => {
      let stdout = '';
      let stderr = '';
      const exitCode = await runCli([], {
        isTTY: false,
        isInputTTY: false,
        stdout: (c) => {
          stdout += c;
        },
        stderr: (c) => {
          stderr += c;
        },
      });

      expect(exitCode).toBe(EXIT_CODES.SUCCESS);
      expect(stdout).toContain('Usage: initscope');
      expect(stdout).toContain('Interactive Mode requires an interactive terminal');
      expect(stderr).toBe('');
    });

    it('returns INTERACTIVE_NOT_AVAILABLE (exit 2) for --interactive without TTY', async () => {
      let stdout = '';
      let stderr = '';
      const exitCode = await runCli(['--interactive'], {
        isTTY: false,
        isInputTTY: false,
        stdout: (c) => {
          stdout += c;
        },
        stderr: (c) => {
          stderr += c;
        },
      });

      expect(exitCode).toBe(EXIT_CODES.ERROR);
      expect(stderr).toContain('INTERACTIVE_NOT_AVAILABLE');
      expect(stdout).toBe('');
    });

    it('rejects combining --interactive with commands or other options (including subcommand --help)', async () => {
      let stderr = '';
      const exitCode = await runCli(['--interactive', 'scan', '.'], {
        stderr: (c) => {
          stderr += c;
        },
      });
      expect(exitCode).toBe(EXIT_CODES.ERROR);
      expect(stderr).toContain('INVALID_ARGUMENT');
      expect(stderr).toContain('--interactive');

      let subHelpStderr = '';
      const subHelpExit = await runCli(['scan', '.', '--interactive', '--help'], {
        stderr: (c) => {
          subHelpStderr += c;
        },
      });
      expect(subHelpExit).toBe(EXIT_CODES.ERROR);
      expect(subHelpStderr).toContain('INVALID_ARGUMENT');
    });

    it('treats mixed TTY streams (isInputTTY: true, isTTY: false) as non-interactive', async () => {
      let stderr = '';
      const exitCode = await runCli(['--interactive'], {
        isInputTTY: true,
        isTTY: false,
        stderr: (c) => {
          stderr += c;
        },
      });
      expect(exitCode).toBe(EXIT_CODES.ERROR);
      expect(stderr).toContain('INTERACTIVE_NOT_AVAILABLE');
    });

    it('documents --interactive in --help and keeps Raw CLI JSON stdout clean', async () => {
      let helpOut = '';
      const helpCode = await runCli(['--help'], {
        stdout: (c) => {
          helpOut += c;
        },
      });
      expect(helpCode).toBe(EXIT_CODES.SUCCESS);
      expect(helpOut).toContain('--interactive');

      let jsonOut = '';
      let jsonErr = '';
      const scanCode = await runCli(['scan', repoDir, '--format', 'json'], {
        historyDir,
        stdout: (c) => {
          jsonOut += c;
        },
        stderr: (c) => {
          jsonErr += c;
        },
      });
      expect(scanCode).toBe(EXIT_CODES.SUCCESS);
      expect(jsonErr).toBe('');
      expect(jsonOut).not.toContain('Discovering repository files');
      expect(jsonOut).not.toContain('\u001b[');
      const parsed = JSON.parse(jsonOut) as unknown;
      expect(validateScanReport(parsed).valid).toBe(true);
    });
  });

  describe('main menu navigation and GitHub repository scan', () => {
    it('handles invalid menu choices, Esc from GitHub screen, and Exit', async () => {
      const terminal = new ScriptedTerminal({
        inputs: [
          val('9'), // invalid
          val('abc'), // invalid
          val('2'), // GitHub scan
          cancel(), // Esc returns to main menu
          val('5'), // Exit
        ],
      });

      const exitCode = await runCli(['--interactive'], {
        cwd: repoDir,
        historyDir,
        interactiveTerminal: terminal,
      });

      expect(exitCode).toBe(EXIT_CODES.SUCCESS);
      expect(terminal.output).toContain('Invalid selection "9"');
      expect(terminal.output).toContain('Invalid selection "abc"');
      expect(terminal.output).toContain('Enter a public GitHub repository:');
      expect(terminal.output).toContain('Goodbye.');
    });

    it('completes a guided GitHub scan, shows acquisition stages and provenance, exports JSON, saves history, and cleans up temp files', async () => {
      const sha = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
      const workspaceBase = path.join(tempRoot, 'gh-workspaces');
      const exportPath = path.join(tempRoot, 'gh-export.json');
      const tar = buildTarGzBuffer([
        { name: 'octocat-demo-a1b2c3d/', typeFlag: '5' },
        {
          name: 'octocat-demo-a1b2c3d/package.json',
          typeFlag: '0',
          content: JSON.stringify({ name: 'demo', engines: { node: '^24.0.0' } }),
        },
      ]);
      const fetchImpl: GitHubFetchLike = async (url) => {
        if (url === 'https://api.github.com/repos/octocat/demo') {
          return new Response(
            JSON.stringify({ full_name: 'octocat/demo', default_branch: 'main', private: false }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (url === 'https://api.github.com/repos/octocat/demo/commits/v1.0.0') {
          return new Response(JSON.stringify({ sha }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (url === `https://api.github.com/repos/octocat/demo/tarball/${sha}`) {
          return new Response(new Uint8Array(tar), { status: 200 });
        }
        throw new Error(`Unexpected URL: ${url}`);
      };

      const terminal = new ScriptedTerminal({
        inputs: [
          val('2'), // GitHub scan
          val('https://github.com/invalid/path/pull/1'), // rejected, re-prompts
          val('octocat/demo'), // valid repo
          val('v1.0.0'), // explicit ref
          val('1'), // Start scan
          val('7'), // Export JSON
          val(exportPath),
          val(''), // Pause after export
          val('9'), // Return to main menu
          val('3'), // View Scan History
          val('1'), // Inspect saved GitHub scan
          cancel(), // Back to History
          cancel(), // Back to Main Menu
          val('5'), // Exit
        ],
      });

      const exitCode = await runCli(['--interactive'], {
        cwd: repoDir,
        historyDir,
        interactiveTerminal: terminal,
        githubAcquisition: {
          fetch: fetchImpl,
          tempBaseDir: workspaceBase,
        },
      });

      expect(exitCode).toBe(EXIT_CODES.SUCCESS);
      expect(terminal.output).toContain('Validating GitHub repository input');
      expect(terminal.output).toContain('Resolving repository reference');
      expect(terminal.output).toContain('Downloading repository archive');
      expect(terminal.output).toContain('Inspecting archive safety and limits');
      expect(terminal.output).toContain('Extracting repository snapshot');
      expect(terminal.output).toContain('GitHub (octocat/demo | ref: v1.0.0');
      expect(terminal.output).toContain('https://github.com/octocat/demo');
      expect(terminal.output).toContain('Scan completed.');

      const exported = JSON.parse(await readFile(exportPath, 'utf8')) as {
        schemaVersion: string;
        source: { kind: string; repository: string; requestedRef: string; resolvedCommit: string };
      };
      expect(exported.schemaVersion).toBe('1.1');
      expect(exported.source).toEqual({
        kind: 'github',
        repository: 'octocat/demo',
        repositoryUrl: 'https://github.com/octocat/demo',
        requestedRef: 'v1.0.0',
        resolvedCommit: sha,
      });

      const history = await listHistoryEntries({ storageDir: historyDir });
      expect(history.entries).toHaveLength(1);
      expect(history.entries[0]?.report.source).toEqual(exported.source);
      expect(await readdir(workspaceBase)).toEqual([]);
    });

    it('normalizes Windows Explorer quoted pasted paths', () => {
      expect(normalizePastedPath('  "C:\\My Projects\\App"  ')).toBe('C:\\My Projects\\App');
      expect(normalizePastedPath('C:\\Plain Path')).toBe('C:\\Plain Path');
      expect(normalizePastedPath('""')).toBe('');
    });
  });

  describe('local scan workflow, results, export, and history', () => {
    it('completes a guided scan with cwd default, real 6-stage progress, finding detail, canonical JSON export, and history recording', async () => {
      const exportPath = path.join(tempRoot, 'exported-report.json');
      const existingPath = path.join(tempRoot, 'already-exists.json');
      await writeFile(existingPath, '{"keep":true}\n', 'utf8');

      const terminal = new ScriptedTerminal({
        inputs: [
          val('1'), // Main menu -> Scan a Local Project
          val(''), // Accept default cwd (repoDir with spaces + Unicode)
          val('2'), // Scan config -> Select Profile
          val('2'), // node (index 2 in ALLOWED_PROFILES)
          val('4'), // Scan config -> Failure Threshold
          val('2'), // warning
          val('1'), // Start Scan
          // Scan results:
          val('2'), // View Warnings
          val('1'), // Open first warning detail
          val(''), // Back to Warnings
          cancel(), // Back to Results
          val('7'), // Export Report (JSON) -> try existing file first
          val(existingPath),
          val(''), // Acknowledge overwrite error
          val('7'), // Export Report (JSON) -> new file
          val(`"${exportPath}"`),
          val(''), // Acknowledge export success
          val('9'), // Return to Main Menu
          val('3'), // Scan History
          val('1'), // Open saved scan report
          val('6'), // View All Findings
          cancel(), // Back to saved report results
          cancel(), // Esc from saved report returns to Scan History (not Main Menu)
          val('2'), // Return to Main Menu from Scan History (option 2 when 1 entry exists)
          val('5'), // Exit
        ],
      });

      const exitCode = await runCli(['--interactive'], {
        cwd: repoDir,
        historyDir,
        now: () => '2026-12-29T08:00:00.000Z',
        interactiveTerminal: terminal,
      });

      expect(exitCode).toBe(EXIT_CODES.SUCCESS);
      // Real 6-stage progress shown
      expect(terminal.output).toContain('[1/6] Discovering repository files...');
      expect(terminal.output).toContain('[2/6] Identifying project technologies...');
      expect(terminal.output).toContain('[3/6] Parsing project metadata...');
      expect(terminal.output).toContain('[4/6] Checking environment consistency...');
      expect(terminal.output).toContain('[5/6] Checking documentation and configuration...');
      expect(terminal.output).toContain('[6/6] Generating scan report...');
      expect(terminal.output).toContain('Scan completed.');
      expect(terminal.output).toContain('Threshold exceeded (fail-on: warning)');
      expect(terminal.output).not.toContain('containerized');
      expect(terminal.output).not.toContain('INTERACTIVE_SECRET_SENTINEL');

      // Finding detail displays canonical fields
      expect(terminal.output).toContain('Rule ID:');
      expect(terminal.output).toContain('Evidence:');
      expect(terminal.output).toContain('Recommendation:');

      // Overwrite safeguard preserved
      expect(await readFile(existingPath, 'utf8')).toBe('{"keep":true}\n');
      expect(terminal.output).toContain('already exists');

      // Exported JSON matches canonical report schema and history record verbatim
      expect(existsSync(exportPath)).toBe(true);
      const exportedRaw = JSON.parse(await readFile(exportPath, 'utf8')) as unknown;
      const exportedValidation = validateScanReport(exportedRaw);
      expect(exportedValidation.valid).toBe(true);
      if (!exportedValidation.valid) {
        expect.unreachable('Expected valid exported report');
      }

      const history = await listHistoryEntries({ storageDir: historyDir });
      expect(history.entries).toHaveLength(1);
      const savedReport = history.entries[0]?.report;
      expect(savedReport?.summary).toEqual(exportedValidation.report.summary);
      expect(terminal.output).toContain(
        `Warnings:       ${exportedValidation.report.summary.warnings}`,
      );
      expect(terminal.output).toContain(
        `Total:          ${exportedValidation.report.summary.total}`,
      );
      expect(terminal.output).toContain('Saved Scan Report');
      expect(terminal.output).toContain('I:');
      expect(terminal.output).toContain('NA:');
      expect(terminal.cleanupCalls).toBe(1);
    });

    it('recovers from invalid paths, cancels config cleanly, and honors explicit --config and --no-config without creating config files', async () => {
      const missingDir = path.join(tempRoot, 'does-not-exist');
      const cfgPath = path.join(repoDir, 'custom.config.json');
      await writeFile(
        cfgPath,
        JSON.stringify({
          version: 1,
          profile: 'node',
          checks: {
            environmentConsistency: false,
            documentationConsistency: false,
            configurationCrossValidation: false,
          },
        }),
        'utf8',
      );

      const terminal = new ScriptedTerminal({
        inputs: [
          val('1'), // Local scan
          val(missingDir), // invalid path -> re-prompt
          val(`"${repoDir}"`), // quoted valid spaced Unicode path
          val('3'), // Config mode
          val('2'), // Explicit path
          val('custom.config.json'),
          val('1'), // Start scan
          val('9'), // Return to main menu
          val('5'), // Exit
        ],
      });

      const exitCode = await runCli(['--interactive'], {
        cwd: tempRoot,
        historyDir,
        interactiveTerminal: terminal,
      });

      expect(exitCode).toBe(EXIT_CODES.SUCCESS);
      expect(terminal.output).toContain('Target path does not exist');
      expect(terminal.output).toContain('[4/6] Checking environment consistency (skipped)');
      expect(terminal.output).toContain('[5/6] Checking documentation and configuration (skipped)');
      expect(existsSync(path.join(repoDir, 'initscope.config.json'))).toBe(false);
    });

    it('updates session defaults in Help and Settings without creating files on disk', async () => {
      const terminal = new ScriptedTerminal({
        inputs: [
          val('4'), // Help and Settings
          val('1'), // Change default profile
          val('3'), // php
          val('2'), // Change default threshold
          val('2'), // warning
          val('3'), // Toggle default history off
          val('4'), // Return to Main Menu
          val('5'), // Exit
        ],
      });

      const exitCode = await runCli(['--interactive'], {
        cwd: repoDir,
        historyDir,
        interactiveTerminal: terminal,
      });

      expect(exitCode).toBe(EXIT_CODES.SUCCESS);
      expect(terminal.output).toContain('Default Profile: php (override)');
      expect(terminal.output).toContain('Default Fail-On: warning (override)');
      expect(terminal.output).toContain('Default History: Disabled');
      expect(existsSync(path.join(repoDir, 'initscope.config.json'))).toBe(false);
    });
  });

  describe('Ctrl+C cancellation, color, and narrow terminal widths', () => {
    it('exits 130 and cleans up when Ctrl+C is pressed during a prompt', async () => {
      const terminal = new ScriptedTerminal({ inputs: [interrupt()] });
      const exitCode = await runCli(['--interactive'], {
        cwd: repoDir,
        historyDir,
        interactiveTerminal: terminal,
      });

      expect(exitCode).toBe(EXIT_CODES.INTERRUPTED);
      expect(terminal.output).toContain('Operation interrupted');
      expect(terminal.cleanupCalls).toBe(1);
    });

    it('returns to Scan Configuration preserving complete settings (including explicit config mode and path, and disabled mode) after scan errors', async () => {
      const terminal = new ScriptedTerminal({
        inputs: [
          val('1'), // Local scan
          val(repoDir), // Valid dir
          val('2'), // Select Profile
          val('2'), // node
          val('4'), // Failure Threshold
          val('2'), // warning
          val('5'), // Toggle History Off
          val('3'), // Config mode
          val('2'), // Explicit config path
          val('missing.config.json'),
          val('1'), // Start scan -> fails CONFIG_NOT_FOUND
          val(''), // Enter -> return to Scan Configuration
          val('3'), // Config mode
          val('3'), // Disable configuration discovery (--no-config)
          val('1'), // Start scan -> succeeds
          val('9'), // Main Menu
          val('5'), // Exit
        ],
      });

      const exitCode = await runCli(['--interactive'], {
        cwd: tempRoot,
        historyDir,
        interactiveTerminal: terminal,
      });

      expect(exitCode).toBe(EXIT_CODES.SUCCESS);
      const afterError = terminal.output.slice(
        terminal.output.indexOf('adjust scan configuration'),
      );
      expect(afterError).toContain('Profile: node (CLI override)');
      expect(afterError).toContain('Config: Explicit (missing.config.json)');
      expect(afterError).toContain('Fail on: warning (CLI override)');
      expect(afterError).toContain('History: Off');
      expect(afterError).toContain('Config: Disabled (--no-config)');
      expect(afterError).toContain('Scan completed.');
      expect((await listHistoryEntries({ storageDir: historyDir })).entries).toHaveLength(0);
    });

    it('preserves disabled config mode after a scan error triggered by an inaccessible root', async () => {
      let failOnce = true;
      const failOnceAccessFs: DiscoveryFsAdapter = {
        ...defaultDiscoveryFs,
        access: async (targetPath, mode) => {
          if (failOnce && targetPath.toLowerCase() === repoDir.toLowerCase()) {
            failOnce = false;
            const err = new Error('temporary access denied') as NodeJS.ErrnoException;
            err.code = 'EACCES';
            throw err;
          }
          return defaultDiscoveryFs.access(targetPath, mode);
        },
      };

      const terminal = new ScriptedTerminal({
        inputs: [
          val('1'), // Local scan
          val(repoDir), // Valid dir
          val('3'), // Config mode
          val('3'), // Disable config (--no-config)
          val('1'), // Start scan -> fails with INACCESSIBLE_PATH
          val(''), // Enter -> return to Scan Configuration
          val('1'), // Start scan -> succeeds
          val('9'), // Main Menu
          val('5'), // Exit
        ],
      });

      const exitCode = await runCli(['--interactive'], {
        cwd: tempRoot,
        historyDir,
        fs: failOnceAccessFs,
        interactiveTerminal: terminal,
      });

      expect(exitCode).toBe(EXIT_CODES.SUCCESS);
      const afterError = terminal.output.slice(
        terminal.output.indexOf('adjust scan configuration'),
      );
      expect(afterError).toContain('Config: Disabled (--no-config)');
      expect(afterError).toContain('Scan completed.');
    });

    it('rejects multiline pasted input safely across local project, explicit config, and JSON export prompts without concatenating paths', async () => {
      const exportTarget = path.join(tempRoot, 'single-line-export.json');
      const terminal = new ScriptedTerminal({
        inputs: [
          val('1'), // Local scan
          val(`${repoDir}\n${tempRoot}`), // Multiline project path -> rejected
          val(repoDir), // Valid single-line path
          val('3'), // Config mode
          val('2'), // Explicit config path
          val('a.json\r\nb.json'), // Multiline config path -> rejected, keeps auto
          val('1'), // Start scan
          val('7'), // Export Report (JSON)
          val(`${exportTarget}\n${path.join(tempRoot, 'extra.json')}`), // Multiline export -> rejected
          val(''), // Pause after export error
          val('9'), // Main Menu
          val('5'), // Exit
        ],
      });

      const exitCode = await runCli(['--interactive'], {
        cwd: tempRoot,
        historyDir,
        interactiveTerminal: terminal,
      });

      expect(exitCode).toBe(EXIT_CODES.SUCCESS);
      const flatOutput = terminal.output.replace(/\s+/g, ' ');
      expect(flatOutput).toContain('Multiline input is not allowed for a project directory path.');
      expect(flatOutput).toContain(
        'Multiline input is not allowed for a configuration file path. Keeping previous setting.',
      );
      expect(flatOutput).toContain('Multiline input is not allowed for a report output path.');
      expect(terminal.output).toContain('Config: Auto-discover root initscope.config.json');
      expect(existsSync(exportTarget)).toBe(false);
    });

    it('aborts an active scan mid-discovery on Ctrl+C, skips saving history, restores listener/terminal, and exits 130', async () => {
      let readdirCount = 0;
      const terminal = new ScriptedTerminal({
        inputs: [
          val('1'), // Local scan
          val(''), // Default cwd
          val('1'), // Start scan immediately
        ],
      });
      let triggered = false;
      const origOnInterrupt = terminal.onInterrupt.bind(terminal);
      let activeAbort: (() => void) | undefined;
      terminal.onInterrupt = (handler) => {
        activeAbort = handler;
        return origOnInterrupt(handler);
      };

      const abortingFs: DiscoveryFsAdapter = {
        ...defaultDiscoveryFs,
        readdir: async (targetPath) => {
          readdirCount += 1;
          const entries = await defaultDiscoveryFs.readdir(targetPath);
          if (!triggered && activeAbort !== undefined) {
            triggered = true;
            activeAbort();
          }
          return entries;
        },
      };

      const exitCode = await runCli(['--interactive'], {
        cwd: repoDir,
        historyDir,
        fs: abortingFs,
        interactiveTerminal: terminal,
      });

      expect(readdirCount).toBeGreaterThan(0);
      expect(exitCode).toBe(EXIT_CODES.INTERRUPTED);
      expect(terminal.output).toContain('Scan cancelled');
      expect(terminal.interruptHandlersRegistered).toBe(1);
      expect(terminal.interruptHandlersDisposed).toBe(1);
      expect(terminal.cleanupCalls).toBe(1);

      const history = await listHistoryEntries({ storageDir: historyDir });
      expect(history.entries).toHaveLength(0);
    });

    it('wraps narrow terminal output cleanly (width 40) and emits zero ANSI codes when color is false', async () => {
      const noColorTerm = new ScriptedTerminal({
        inputs: [val('5')],
        color: false,
        width: 40,
      });
      await runCli(['--interactive'], {
        cwd: repoDir,
        historyDir,
        interactiveTerminal: noColorTerm,
      });

      expect(noColorTerm.output).not.toContain('\u001b[');
      for (const line of noColorTerm.output.split('\n')) {
        expect(line.length).toBeLessThanOrEqual(40);
      }

      const colorTerm = new ScriptedTerminal({
        inputs: [val('5')],
        color: true,
        width: 40,
      });
      await runCli(['--interactive'], {
        cwd: repoDir,
        historyDir,
        interactiveTerminal: colorTerm,
      });

      expect(colorTerm.output).toContain('\u001b[');
      for (const line of stripAnsi(colorTerm.output).split('\n')) {
        expect(line.length).toBeLessThanOrEqual(40);
      }

      const progressLine = formatProgressLine(
        {
          stage: 'cross_validation',
          step: 5,
          totalSteps: 6,
          label: 'Checking documentation and configuration',
          status: 'started',
        },
        { color: false, width: 40 },
      );
      expect(progressLine).not.toContain('\u001b[');
      for (const line of progressLine.trimEnd().split('\n')) {
        expect(line.length).toBeLessThanOrEqual(40);
      }
    });
  });
});
